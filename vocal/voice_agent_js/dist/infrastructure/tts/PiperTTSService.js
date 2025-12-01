"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PiperTTSService = void 0;
const child_process_1 = require("child_process");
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
class PiperTTSService {
    config;
    piperPath;
    modelsDir;
    preloadedAudio = new Map();
    constructor(options = {}) {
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
    async *synthesizeStream(text, options) {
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
        const piper = (0, child_process_1.spawn)(this.piperPath, [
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
            yield chunk;
        }
        // Handle errors
        let errorOutput = '';
        for await (const chunk of piper.stderr) {
            errorOutput += chunk.toString();
        }
        await new Promise((resolve, reject) => {
            piper.on('close', (code) => {
                if (code !== 0 && !signal?.aborted) {
                    reject(new Error(`Piper exited with code ${code}: ${errorOutput}`));
                }
                else {
                    resolve();
                }
            });
        });
    }
    async *synthesizeTextStream(textStream, options) {
        let sentenceBuffer = '';
        for await (const chunk of textStream) {
            if (options?.signal?.aborted)
                return;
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
    async synthesize(text) {
        const chunks = [];
        for await (const chunk of this.synthesizeStream(text)) {
            chunks.push(chunk);
        }
        return Buffer.concat(chunks);
    }
    async preload(phrases) {
        console.log(`[PiperTTS] Pre-loading ${phrases.length} phrases...`);
        await Promise.all(phrases.map(async (phrase) => {
            try {
                const audio = await this.synthesize(phrase);
                this.preloadedAudio.set(phrase, audio);
            }
            catch (error) {
                console.warn(`[PiperTTS] Failed to preload: ${phrase}`, error);
            }
        }));
        console.log(`[PiperTTS] Pre-loaded ${this.preloadedAudio.size} phrases`);
    }
    configure(config) {
        this.config = { ...this.config, ...config };
    }
    getConfig() {
        return { ...this.config };
    }
    async getVoices() {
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
    async getVoice(id) {
        const voices = await this.getVoices();
        return voices.find(v => v.id === id) || null;
    }
}
exports.PiperTTSService = PiperTTSService;
