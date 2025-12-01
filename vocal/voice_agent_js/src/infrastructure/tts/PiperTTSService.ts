import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import {
    ITTSService,
    TTSConfig,
    TTSVoice,
    TTSStreamOptions
} from '../../core/interfaces/ITTSService';

/**
 * Piper TTS Service - Ultra-fast neural TTS
 * Latency: <50ms to first audio chunk
 * 
 * Requirements:
 * - Piper binary installed (https://github.com/rhasspy/piper)
 * - Voice model files (.onnx + .json)
 * 
 * Install: pip install piper-tts
 * Or use Docker: docker run -p 5000:5000 rhasspy/piper
 */
export class PiperTTSService implements ITTSService {
    private config: TTSConfig;
    private piperPath: string;
    private modelsDir: string;
    private preloadedAudio: Map<string, Buffer> = new Map();

    constructor(options: {
        piperPath?: string;
        modelsDir?: string;
        config?: Partial<TTSConfig>;
    } = {}) {
        this.piperPath = options.piperPath || 'piper';
        this.modelsDir = options.modelsDir || './models/piper';
        this.config = {
            voice: options.config?.voice || 'en_US-lessac-medium',
            speed: options.config?.speed ?? 1.0,
            sampleRate: options.config?.sampleRate ?? 22050,
            format: options.config?.format ?? 'pcm_16',
            ...options.config
        };
    }

    async *synthesizeStream(text: string, options?: TTSStreamOptions): AsyncIterable<Buffer> {
        const startTime = performance.now();
        let isFirstChunk = true;
        const signal = options?.signal;

        // Check preloaded cache first
        const cached = this.preloadedAudio.get(text);
        if (cached) {
            const ttfc = performance.now() - startTime;
            options?.onFirstChunk?.(ttfc);
            yield cached;
            return;
        }

        const effectiveConfig = { ...this.config, ...options?.configOverrides };
        const modelPath = `${this.modelsDir}/${effectiveConfig.voice}.onnx`;

        const piper = spawn(this.piperPath, [
            '--model', modelPath,
            '--output-raw',
            '--length-scale', String(1.0 / (effectiveConfig.speed || 1.0)),
        ], {
            stdio: ['pipe', 'pipe', 'pipe']
        });

        // Handle abort signal
        if (signal) {
            signal.addEventListener('abort', () => {
                piper.kill('SIGTERM');
            });
        }

        // Write text to stdin
        piper.stdin.write(text);
        piper.stdin.end();

        // Stream audio chunks from stdout
        for await (const chunk of piper.stdout) {
            if (signal?.aborted) {
                piper.kill('SIGTERM');
                return;
            }

            if (isFirstChunk) {
                const ttfc = performance.now() - startTime;
                console.log(`[PiperTTS] Time to first chunk: ${ttfc.toFixed(0)}ms`);
                options?.onFirstChunk?.(ttfc);
                isFirstChunk = false;
            }

            yield chunk as Buffer;
        }

        // Handle errors
        let errorOutput = '';
        for await (const chunk of piper.stderr) {
            errorOutput += chunk.toString();
        }

        await new Promise<void>((resolve, reject) => {
            piper.on('close', (code) => {
                if (code !== 0 && !signal?.aborted) {
                    reject(new Error(`Piper exited with code ${code}: ${errorOutput}`));
                } else {
                    resolve();
                }
            });
        });
    }

    async *synthesizeTextStream(
        textStream: AsyncIterable<string>,
        options?: TTSStreamOptions
    ): AsyncIterable<Buffer> {
        let sentenceBuffer = '';

        for await (const chunk of textStream) {
            if (options?.signal?.aborted) return;

            sentenceBuffer += chunk;

            // Synthesize at sentence boundaries for natural speech
            const sentenceMatch = sentenceBuffer.match(/^(.*?[.!?])\s*/);
            if (sentenceMatch) {
                const sentence = sentenceMatch[1];
                sentenceBuffer = sentenceBuffer.slice(sentenceMatch[0].length);

                for await (const audioChunk of this.synthesizeStream(sentence, options)) {
                    yield audioChunk;
                }
            }
        }

        // Process remaining text
        if (sentenceBuffer.trim()) {
            for await (const audioChunk of this.synthesizeStream(sentenceBuffer.trim(), options)) {
                yield audioChunk;
            }
        }
    }

    async synthesize(text: string): Promise<Buffer> {
        const chunks: Buffer[] = [];
        for await (const chunk of this.synthesizeStream(text)) {
            chunks.push(chunk);
        }
        return Buffer.concat(chunks);
    }

    async preload(phrases: string[]): Promise<void> {
        console.log(`[PiperTTS] Pre-loading ${phrases.length} phrases...`);

        await Promise.all(phrases.map(async (phrase) => {
            try {
                const audio = await this.synthesize(phrase);
                this.preloadedAudio.set(phrase, audio);
            } catch (error) {
                console.warn(`[PiperTTS] Failed to preload: ${phrase}`, error);
            }
        }));

        console.log(`[PiperTTS] Pre-loaded ${this.preloadedAudio.size} phrases`);
    }

    configure(config: Partial<TTSConfig>): void {
        this.config = { ...this.config, ...config };
    }

    getConfig(): TTSConfig {
        return { ...this.config };
    }

    async getVoices(): Promise<TTSVoice[]> {
        // These are common Piper voices - actual availability depends on downloaded models
        return [
            { id: 'en_US-lessac-medium', name: 'Lessac (US)', language: 'en-US', gender: 'male' },
            { id: 'en_US-lessac-high', name: 'Lessac High (US)', language: 'en-US', gender: 'male' },
            { id: 'en_US-amy-medium', name: 'Amy (US)', language: 'en-US', gender: 'female' },
            { id: 'en_US-ryan-medium', name: 'Ryan (US)', language: 'en-US', gender: 'male' },
            { id: 'en_GB-alan-medium', name: 'Alan (UK)', language: 'en-GB', gender: 'male' },
            { id: 'en_GB-southern_english_female-low', name: 'Southern English', language: 'en-GB', gender: 'female' },
            { id: 'de_DE-thorsten-medium', name: 'Thorsten (DE)', language: 'de-DE', gender: 'male' },
            { id: 'es_ES-carlfm-x_low', name: 'Carlfm (ES)', language: 'es-ES', gender: 'male' },
            { id: 'fr_FR-siwis-medium', name: 'Siwis (FR)', language: 'fr-FR', gender: 'female' },
            { id: 'it_IT-riccardo-x_low', name: 'Riccardo (IT)', language: 'it-IT', gender: 'male' },
        ];
    }

    async getVoice(id: string): Promise<TTSVoice | null> {
        const voices = await this.getVoices();
        return voices.find(v => v.id === id) || null;
    }
}
