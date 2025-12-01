import { EventEmitter } from 'events';
import { spawn, ChildProcess } from 'child_process';
import {
    ISTTService,
    STTConfig,
    STTEvent
} from '../../core/interfaces/ISTTService';

/**
 * Faster Whisper STT Service
 * Uses faster-whisper Python library for optimized Whisper inference
 * 
 * Latency: ~100-200ms for streaming transcription
 * 
 * Install: pip install faster-whisper
 */
export class FasterWhisperSTTService extends EventEmitter implements ISTTService {
    private config: STTConfig;
    private pythonProcess: ChildProcess | null = null;
    private scriptPath: string;

    constructor(options: {
        scriptPath?: string;
        config?: Partial<STTConfig>;
    } = {}) {
        super();
        this.scriptPath = options.scriptPath || './scripts/faster_whisper_server.py';
        this.config = {
            language: options.config?.language || 'en',
            model: options.config?.model || 'turbo',  // 'tiny', 'base', 'small', 'medium', 'large', 'turbo'
            vadEnabled: options.config?.vadEnabled ?? true,
            vadThreshold: options.config?.vadThreshold ?? 0.5,
            sampleRate: options.config?.sampleRate ?? 16000,
            timestamps: options.config?.timestamps ?? false,
            ...options.config
        };
    }

    async *transcribeStream(audioStream: AsyncIterable<Buffer>): AsyncIterable<string> {
        const startTime = performance.now();
        let isFirstResult = true;

        // Accumulate audio chunks for batch processing
        // For true streaming, use a WebSocket connection to a faster-whisper server
        const chunks: Buffer[] = [];

        for await (const chunk of audioStream) {
            chunks.push(chunk);
        }

        const fullAudio = Buffer.concat(chunks);
        const text = await this.transcribeBuffer(fullAudio);

        if (isFirstResult) {
            const latency = performance.now() - startTime;
            console.log(`[FasterWhisper] Transcription latency: ${latency.toFixed(0)}ms`);
            isFirstResult = false;
        }

        if (text) {
            yield text;
        }
    }

    async transcribe(audioStream: AsyncIterable<Buffer>): Promise<void> {
        for await (const text of this.transcribeStream(audioStream)) {
            this.emit('final', {
                type: 'final',
                text,
                isFinal: true,
                timestamp: Date.now()
            } as STTEvent);
        }
    }

    async transcribeBuffer(audio: Buffer): Promise<string> {
        return new Promise((resolve, reject) => {
            const startTime = performance.now();

            // Map our model names to faster-whisper model names
            const modelMap: Record<string, string> = {
                'tiny': 'tiny',
                'base': 'base',
                'small': 'small',
                'medium': 'medium',
                'large': 'large-v3',
                'turbo': 'large-v3-turbo',
                'distil': 'distil-large-v3'
            };

            const modelName = modelMap[this.config.model || 'turbo'] || 'large-v3-turbo';

            // Run faster-whisper via Python
            const python = spawn('python3', ['-c', `
import sys
from faster_whisper import WhisperModel
import numpy as np

# Load model (cached after first load)
model = WhisperModel("${modelName}", device="auto", compute_type="auto")

# Read audio from stdin
audio_bytes = sys.stdin.buffer.read()
audio = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0

# Transcribe
segments, info = model.transcribe(
    audio,
    language="${this.config.language}",
    vad_filter=${this.config.vadEnabled ? 'True' : 'False'},
    vad_parameters=dict(threshold=${this.config.vadThreshold})
)

# Output text
text = " ".join([segment.text for segment in segments])
print(text.strip())
`], {
                stdio: ['pipe', 'pipe', 'pipe']
            });

            let output = '';
            let errorOutput = '';

            python.stdout.on('data', (data) => {
                output += data.toString();
            });

            python.stderr.on('data', (data) => {
                errorOutput += data.toString();
            });

            // Write audio to stdin
            python.stdin.write(audio);
            python.stdin.end();

            python.on('close', (code) => {
                const latency = performance.now() - startTime;

                if (code !== 0) {
                    console.error(`[FasterWhisper] Error: ${errorOutput}`);
                    reject(new Error(`faster-whisper exited with code ${code}`));
                } else {
                    console.log(`[FasterWhisper] Transcription latency: ${latency.toFixed(0)}ms`);
                    this.emit('final', {
                        type: 'final',
                        text: output.trim(),
                        isFinal: true,
                        latencyMs: latency,
                        timestamp: Date.now()
                    } as STTEvent);
                    resolve(output.trim());
                }
            });
        });
    }

    configure(config: Partial<STTConfig>): void {
        this.config = { ...this.config, ...config };
    }

    getConfig(): STTConfig {
        return { ...this.config };
    }
}

/**
 * HTTP-based Faster Whisper client for use with whisper-asr-webservice
 * docker run -p 9000:9000 onerahmet/openai-whisper-asr-webservice:latest
 */
export class FasterWhisperHTTPService extends EventEmitter implements ISTTService {
    private config: STTConfig;
    private baseUrl: string;

    constructor(options: {
        baseUrl?: string;
        config?: Partial<STTConfig>;
    } = {}) {
        super();
        this.baseUrl = options.baseUrl || 'http://localhost:9000';
        this.config = {
            language: options.config?.language || 'en',
            model: options.config?.model || 'turbo',
            vadEnabled: options.config?.vadEnabled ?? true,
            sampleRate: options.config?.sampleRate ?? 16000,
            ...options.config
        };
    }

    async *transcribeStream(audioStream: AsyncIterable<Buffer>): AsyncIterable<string> {
        // Accumulate for HTTP request
        const chunks: Buffer[] = [];
        for await (const chunk of audioStream) {
            chunks.push(chunk);
        }

        const text = await this.transcribeBuffer(Buffer.concat(chunks));
        if (text) {
            yield text;
        }
    }

    async transcribe(audioStream: AsyncIterable<Buffer>): Promise<void> {
        for await (const text of this.transcribeStream(audioStream)) {
            this.emit('final', {
                type: 'final',
                text,
                isFinal: true,
                timestamp: Date.now()
            } as STTEvent);
        }
    }

    async transcribeBuffer(audio: Buffer): Promise<string> {
        const startTime = performance.now();

        // Convert PCM to WAV for the API
        const wavBuffer = this.pcmToWav(audio, this.config.sampleRate || 16000);

        const formData = new FormData();
        formData.append('audio_file', new Blob([wavBuffer], { type: 'audio/wav' }), 'audio.wav');

        const params = new URLSearchParams({
            language: this.config.language || 'en',
            output: 'txt'
        });

        const response = await fetch(`${this.baseUrl}/asr?${params}`, {
            method: 'POST',
            body: formData
        });

        if (!response.ok) {
            throw new Error(`Whisper API error: ${response.status}`);
        }

        const text = await response.text();
        const latency = performance.now() - startTime;

        console.log(`[FasterWhisperHTTP] Transcription latency: ${latency.toFixed(0)}ms`);

        return text.trim();
    }

    private pcmToWav(pcm: Buffer, sampleRate: number): Buffer {
        const numChannels = 1;
        const bitsPerSample = 16;
        const byteRate = sampleRate * numChannels * bitsPerSample / 8;
        const blockAlign = numChannels * bitsPerSample / 8;
        const dataSize = pcm.length;
        const headerSize = 44;

        const wav = Buffer.alloc(headerSize + dataSize);

        // RIFF header
        wav.write('RIFF', 0);
        wav.writeUInt32LE(36 + dataSize, 4);
        wav.write('WAVE', 8);

        // fmt chunk
        wav.write('fmt ', 12);
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20);  // PCM
        wav.writeUInt16LE(numChannels, 22);
        wav.writeUInt32LE(sampleRate, 24);
        wav.writeUInt32LE(byteRate, 28);
        wav.writeUInt16LE(blockAlign, 32);
        wav.writeUInt16LE(bitsPerSample, 34);

        // data chunk
        wav.write('data', 36);
        wav.writeUInt32LE(dataSize, 40);
        pcm.copy(wav, 44);

        return wav;
    }

    configure(config: Partial<STTConfig>): void {
        this.config = { ...this.config, ...config };
    }

    getConfig(): STTConfig {
        return { ...this.config };
    }
}
