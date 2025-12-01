/**
 * Supertonic TTS Service
 * Lightning-fast, on-device TTS using ONNX Runtime
 * https://huggingface.co/Supertone/supertonic
 */

import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import * as ort from 'onnxruntime-node';
import { ITTSService, TTSConfig, TTSVoice, TTSStreamOptions } from '../../core/interfaces/ITTSService';

// ═══════════════════════════════════════════════════════════════════════════
// Helper Classes (ported from supertonic/nodejs/helper.js)
// ═══════════════════════════════════════════════════════════════════════════

class UnicodeProcessor {
    private indexer: Record<number, number>;

    constructor(unicodeIndexerJsonPath: string) {
        this.indexer = JSON.parse(fs.readFileSync(unicodeIndexerJsonPath, 'utf8'));
    }

    private preprocessText(text: string): string {
        text = text.normalize('NFKD');

        // Remove emojis
        const emojiPattern = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;
        text = text.replace(emojiPattern, '');

        // Replace various dashes and symbols
        const replacements: [string, string][] = [
            ['–', '-'], ['‑', '-'], ['—', '-'], ['¯', ' '], ['_', ' '],
            ['"', '"'], ['"', '"'], ['\u2018', "'"], ['\u2019', "'"],
            ['´', "'"], ['`', "'"], ['[', ' '], [']', ' '], ['|', ' '],
            ['/', ' '], ['#', ' '], ['→', ' '], ['←', ' '],
        ];
        for (const [k, v] of replacements) {
            text = text.replaceAll(k, v);
        }

        // Remove combining diacritics
        text = text.replace(/[\u0302\u0303\u0304\u0305\u0306\u0307\u0308\u030A\u030B\u030C\u0327\u0328\u0329\u032A\u032B\u032C\u032D\u032E\u032F]/g, '');

        // Remove special symbols
        text = text.replace(/[♥☆♡©\\]/g, '');

        // Replace known expressions
        text = text.replaceAll('@', ' at ');
        text = text.replaceAll('e.g.,', 'for example, ');
        text = text.replaceAll('i.e.,', 'that is, ');

        // Fix spacing around punctuation
        text = text.replace(/ ,/g, ',').replace(/ \./g, '.').replace(/ !/g, '!')
            .replace(/ \?/g, '?').replace(/ ;/g, ';').replace(/ :/g, ':').replace(/ '/g, "'");

        // Remove extra spaces
        text = text.replace(/\s+/g, ' ').trim();

        // Add period if needed
        if (!/[.!?;:,'\"')\]}…。」』】〉》›»]$/.test(text)) {
            text += '.';
        }

        return text;
    }

    call(textList: string[]): { textIds: number[][], textMask: number[][] } {
        const processedTexts = textList.map(t => this.preprocessText(t));
        const textIdsLengths = processedTexts.map(t => t.length);
        const maxLen = Math.max(...textIdsLengths);

        const textIds: number[][] = [];
        for (const text of processedTexts) {
            const row = new Array(maxLen).fill(0);
            for (let j = 0; j < text.length; j++) {
                row[j] = this.indexer[text.charCodeAt(j)] || 0;
            }
            textIds.push(row);
        }

        const textMask = this.lengthToMask(textIdsLengths, maxLen);
        return { textIds, textMask };
    }

    private lengthToMask(lengths: number[], maxLen: number): number[][] {
        return lengths.map(len => {
            const mask = new Array(maxLen).fill(0);
            for (let i = 0; i < len; i++) mask[i] = 1;
            return mask;
        });
    }
}

class Style {
    constructor(public ttl: ort.Tensor, public dp: ort.Tensor) { }
}

interface TTSConfigs {
    ae: { sample_rate: number; base_chunk_size: number };
    ttl: { chunk_compress_factor: number; latent_dim: number };
}

// ═══════════════════════════════════════════════════════════════════════════
// TextToSpeech Engine
// ═══════════════════════════════════════════════════════════════════════════

class TextToSpeechEngine {
    public sampleRate: number;
    private baseChunkSize: number;
    private chunkCompressFactor: number;
    private ldim: number;

    constructor(
        private cfgs: TTSConfigs,
        private textProcessor: UnicodeProcessor,
        private dpOrt: ort.InferenceSession,
        private textEncOrt: ort.InferenceSession,
        private vectorEstOrt: ort.InferenceSession,
        private vocoderOrt: ort.InferenceSession
    ) {
        this.sampleRate = cfgs.ae.sample_rate;
        this.baseChunkSize = cfgs.ae.base_chunk_size;
        this.chunkCompressFactor = cfgs.ttl.chunk_compress_factor;
        this.ldim = cfgs.ttl.latent_dim;
    }

    private sampleNoisyLatent(duration: number[]): { noisyLatent: number[][][], latentMask: number[][][] } {
        const wavLenMax = Math.max(...duration) * this.sampleRate;
        const wavLengths = duration.map(d => Math.floor(d * this.sampleRate));
        const chunkSize = this.baseChunkSize * this.chunkCompressFactor;
        const latentLen = Math.floor((wavLenMax + chunkSize - 1) / chunkSize);
        const latentDim = this.ldim * this.chunkCompressFactor;

        const noisyLatent: number[][][] = [];
        for (let b = 0; b < duration.length; b++) {
            const batch: number[][] = [];
            for (let d = 0; d < latentDim; d++) {
                const row: number[] = [];
                for (let t = 0; t < latentLen; t++) {
                    const eps = 1e-10;
                    const u1 = Math.max(eps, Math.random());
                    const u2 = Math.random();
                    row.push(Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2));
                }
                batch.push(row);
            }
            noisyLatent.push(batch);
        }

        const latentMask = this.getLatentMask(wavLengths, latentLen);

        // Apply mask
        for (let b = 0; b < noisyLatent.length; b++) {
            for (let d = 0; d < noisyLatent[b].length; d++) {
                for (let t = 0; t < noisyLatent[b][d].length; t++) {
                    noisyLatent[b][d][t] *= latentMask[b][0][t];
                }
            }
        }

        return { noisyLatent, latentMask };
    }

    private getLatentMask(wavLengths: number[], latentLen: number): number[][][] {
        const chunkSize = this.baseChunkSize * this.chunkCompressFactor;
        return wavLengths.map(len => {
            const latLen = Math.floor((len + chunkSize - 1) / chunkSize);
            const mask = new Array(latentLen).fill(0);
            for (let i = 0; i < latLen; i++) mask[i] = 1;
            return [mask];
        });
    }

    async synthesize(text: string, style: Style, totalStep: number = 2, speed: number = 1.05): Promise<{ wav: Float32Array, duration: number[] }> {
        const textList = [text];
        const bsz = 1;

        const { textIds, textMask } = this.textProcessor.call(textList);
        const textIdsShape: [number, number] = [bsz, textIds[0].length];

        // Duration prediction
        const dpInputs = {
            text_ids: new ort.Tensor('int64', BigInt64Array.from(textIds.flat().map(x => BigInt(x))), textIdsShape),
            text_mask: new ort.Tensor('float32', Float32Array.from(textMask.flat()), textIdsShape),
            style: style.dp
        };
        const dpResults = await this.dpOrt.run(dpInputs);
        const durationData = dpResults['duration'].data as Float32Array;
        const duration = Array.from(durationData).map(d => d / speed);

        // Text encoding
        const textEncInputs = {
            text_ids: dpInputs.text_ids,
            text_mask: dpInputs.text_mask,
            style: style.ttl
        };
        const textEncResults = await this.textEncOrt.run(textEncInputs);
        const textEncoded = textEncResults['text_encoded'];

        // Sample noisy latent
        const { noisyLatent, latentMask } = this.sampleNoisyLatent(duration);
        const latentDim = this.ldim * this.chunkCompressFactor;
        const latentLen = noisyLatent[0][0].length;

        // Denoising steps
        let latent = noisyLatent;
        for (let step = 0; step < totalStep; step++) {
            const t = 1.0 - step / totalStep;
            const tTensor = new ort.Tensor('float32', Float32Array.from([t]), [bsz]);

            const vecEstInputs = {
                noisy_latent: new ort.Tensor('float32', Float32Array.from(latent.flat(Infinity) as number[]), [bsz, latentDim, latentLen]),
                latent_mask: new ort.Tensor('float32', Float32Array.from(latentMask.flat(Infinity) as number[]), [bsz, 1, latentLen]),
                text_encoded: textEncoded,
                text_mask: dpInputs.text_mask,
                t: tTensor
            };

            const vecEstResults = await this.vectorEstOrt.run(vecEstInputs);
            const vectorField = vecEstResults['vector_field'].data as Float32Array;

            // Euler step
            const dt = 1.0 / totalStep;
            for (let b = 0; b < bsz; b++) {
                for (let d = 0; d < latentDim; d++) {
                    for (let l = 0; l < latentLen; l++) {
                        const idx = b * latentDim * latentLen + d * latentLen + l;
                        latent[b][d][l] -= vectorField[idx] * dt;
                    }
                }
            }
        }

        // Vocoder
        const vocoderInputs = {
            latent: new ort.Tensor('float32', Float32Array.from(latent.flat(Infinity) as number[]), [bsz, latentDim, latentLen]),
            latent_mask: new ort.Tensor('float32', Float32Array.from(latentMask.flat(Infinity) as number[]), [bsz, 1, latentLen])
        };
        const vocoderResults = await this.vocoderOrt.run(vocoderInputs);
        const wav = vocoderResults['wav'].data as Float32Array;

        return { wav, duration };
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Supertonic TTS Service (implements ITTSService)
// ═══════════════════════════════════════════════════════════════════════════

export class SupertonicTTSService extends EventEmitter implements ITTSService {
    private engine: TextToSpeechEngine | null = null;
    private style: Style | null = null;
    private ttsConfig: TTSConfig = { voice: 'M1', sampleRate: 24000 };
    private assetsPath: string;
    private initialized: boolean = false;

    constructor(assetsPath: string) {
        super();
        this.assetsPath = assetsPath;
    }

    async initialize(): Promise<void> {
        if (this.initialized) return;

        console.log('[Supertonic] Initializing TTS engine...');
        const onnxDir = path.join(this.assetsPath, 'onnx');
        const voiceStylePath = path.join(this.assetsPath, 'voice_styles', `${this.ttsConfig.voice}.json`);

        // Load configs
        const cfgs = JSON.parse(fs.readFileSync(path.join(onnxDir, 'tts.json'), 'utf8')) as TTSConfigs;

        // Load ONNX models
        const opts: ort.InferenceSession.SessionOptions = {};
        const [dpOrt, textEncOrt, vectorEstOrt, vocoderOrt] = await Promise.all([
            ort.InferenceSession.create(path.join(onnxDir, 'duration_predictor.onnx'), opts),
            ort.InferenceSession.create(path.join(onnxDir, 'text_encoder.onnx'), opts),
            ort.InferenceSession.create(path.join(onnxDir, 'vector_estimator.onnx'), opts),
            ort.InferenceSession.create(path.join(onnxDir, 'vocoder.onnx'), opts),
        ]);

        // Load text processor
        const textProcessor = new UnicodeProcessor(path.join(onnxDir, 'unicode_indexer.json'));

        // Create engine
        this.engine = new TextToSpeechEngine(cfgs, textProcessor, dpOrt, textEncOrt, vectorEstOrt, vocoderOrt);
        this.ttsConfig.sampleRate = this.engine.sampleRate;

        // Load voice style
        await this.loadVoiceStyle(voiceStylePath);

        this.initialized = true;
        console.log(`[Supertonic] TTS engine ready (sample rate: ${this.engine.sampleRate}Hz)`);
    }

    private async loadVoiceStyle(stylePath: string): Promise<void> {
        const voiceStyle = JSON.parse(fs.readFileSync(stylePath, 'utf8'));

        const ttlData = voiceStyle.style_ttl.data.flat(Infinity) as number[];
        const ttlShape = voiceStyle.style_ttl.shape as number[];
        const dpData = voiceStyle.style_dp.data.flat(Infinity) as number[];
        const dpShape = voiceStyle.style_dp.shape as number[];

        this.style = new Style(
            new ort.Tensor('float32', Float32Array.from(ttlData), [1, ttlShape[0], ttlShape[1]]),
            new ort.Tensor('float32', Float32Array.from(dpData), [1, dpShape[0], dpShape[1]])
        );
    }

    async *synthesizeStream(text: string, options?: TTSStreamOptions): AsyncIterable<Buffer> {
        if (!text.trim()) return;

        await this.initialize();
        if (!this.engine || !this.style) {
            throw new Error('TTS engine not initialized');
        }

        const startTime = performance.now();
        console.log(`[Supertonic] Synthesizing: "${text.substring(0, 50)}${text.length > 50 ? '...' : ''}"`);

        try {
            // Use 2 steps for speed (can increase for quality)
            const { wav, duration } = await this.engine.synthesize(text, this.style, 2, 1.05);

            const ttft = performance.now() - startTime;
            console.log(`[Supertonic] Generated audio (TTFT: ${ttft.toFixed(0)}ms, duration: ${duration[0].toFixed(2)}s)`);

            options?.onFirstChunk?.(ttft);

            // Convert to WAV buffer
            const wavBuffer = this.float32ToWav(wav, this.engine.sampleRate);
            yield wavBuffer;
        } catch (error) {
            console.error('[Supertonic] Synthesis error:', error);
            yield Buffer.alloc(0);
        }
    }

    private float32ToWav(audioData: Float32Array, sampleRate: number): Buffer {
        const numChannels = 1;
        const bitsPerSample = 16;
        const byteRate = sampleRate * numChannels * bitsPerSample / 8;
        const blockAlign = numChannels * bitsPerSample / 8;
        const dataSize = audioData.length * bitsPerSample / 8;

        const buffer = Buffer.alloc(44 + dataSize);

        // RIFF header
        buffer.write('RIFF', 0);
        buffer.writeUInt32LE(36 + dataSize, 4);
        buffer.write('WAVE', 8);

        // fmt chunk
        buffer.write('fmt ', 12);
        buffer.writeUInt32LE(16, 16);
        buffer.writeUInt16LE(1, 20);
        buffer.writeUInt16LE(numChannels, 22);
        buffer.writeUInt32LE(sampleRate, 24);
        buffer.writeUInt32LE(byteRate, 28);
        buffer.writeUInt16LE(blockAlign, 32);
        buffer.writeUInt16LE(bitsPerSample, 34);

        // data chunk
        buffer.write('data', 36);
        buffer.writeUInt32LE(dataSize, 40);

        // Write audio data
        for (let i = 0; i < audioData.length; i++) {
            const sample = Math.max(-1, Math.min(1, audioData[i]));
            buffer.writeInt16LE(Math.floor(sample * 32767), 44 + i * 2);
        }

        return buffer;
    }

    async *synthesizeTextStream(textStream: AsyncIterable<string>, options?: TTSStreamOptions): AsyncIterable<Buffer> {
        let isFirst = true;
        for await (const text of textStream) {
            for await (const chunk of this.synthesizeStream(text, isFirst ? options : undefined)) {
                yield chunk;
            }
            isFirst = false;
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
        await this.initialize();
    }

    configure(cfg: Partial<TTSConfig>): void {
        if (cfg.voice && cfg.voice !== this.ttsConfig.voice) {
            this.ttsConfig.voice = cfg.voice;
            // Reload voice style
            const voiceStylePath = path.join(this.assetsPath, 'voice_styles', `${cfg.voice}.json`);
            if (fs.existsSync(voiceStylePath)) {
                this.loadVoiceStyle(voiceStylePath).catch(console.error);
            }
        }
        this.ttsConfig = { ...this.ttsConfig, ...cfg };
    }

    getConfig(): TTSConfig {
        return { ...this.ttsConfig };
    }

    async getVoices(): Promise<TTSVoice[]> {
        const voiceStylesDir = path.join(this.assetsPath, 'voice_styles');
        if (!fs.existsSync(voiceStylesDir)) return [];

        const files = fs.readdirSync(voiceStylesDir).filter(f => f.endsWith('.json'));
        return files.map(f => {
            const id = f.replace('.json', '');
            const isMale = id.startsWith('M');
            return {
                id,
                name: isMale ? `Male Voice ${id}` : `Female Voice ${id}`,
                language: 'en-US'
            };
        });
    }

    async getVoice(id: string): Promise<TTSVoice | null> {
        const voices = await this.getVoices();
        return voices.find(v => v.id === id) || null;
    }
}
