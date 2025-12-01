/**
 * StreamingTTSProcessor - Progressive TTS with sentence chunking
 * 
 * Handles:
 * - Sentence boundary detection for natural speech
 * - Parallel TTS synthesis while LLM is still generating
 * - Audio buffer management for seamless playback
 * - Latency optimization with lookahead
 */

import { EventEmitter } from 'events';
import { ITTSService, TTSStreamOptions } from '../interfaces/ITTSService';

// ═══════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════

export interface StreamingTTSConfig {
    minSentenceLength: number;       // Min chars before sending to TTS
    maxBufferLength: number;         // Max chars to buffer before forcing TTS
    sentenceEndPatterns: RegExp;     // Patterns that end a sentence
    parallelSynthesis: boolean;      // Enable parallel TTS calls
    maxParallelCalls: number;        // Max concurrent TTS calls
}

export interface TTSChunk {
    text: string;
    audio: Buffer;
    latency: number;
    index: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// StreamingTTSProcessor Implementation
// ═══════════════════════════════════════════════════════════════════════════

export class StreamingTTSProcessor extends EventEmitter {
    private tts: ITTSService;
    private config: StreamingTTSConfig;
    private buffer: string = '';
    private chunkIndex: number = 0;
    private pendingSynthesis: Promise<TTSChunk>[] = [];
    private synthesizedChunks: TTSChunk[] = [];

    constructor(tts: ITTSService, config: Partial<StreamingTTSConfig> = {}) {
        super();
        this.tts = tts;
        this.config = {
            minSentenceLength: config.minSentenceLength ?? 20,
            maxBufferLength: config.maxBufferLength ?? 150,
            sentenceEndPatterns: config.sentenceEndPatterns ?? /[.!?;:]\s*$/,
            parallelSynthesis: config.parallelSynthesis ?? true,
            maxParallelCalls: config.maxParallelCalls ?? 3,
        };
    }

    /**
     * Process a stream of LLM tokens and emit TTS audio chunks
     */
    async *processTokenStream(tokenStream: AsyncIterable<string>): AsyncIterable<TTSChunk> {
        this.reset();

        for await (const token of tokenStream) {
            this.buffer += token;
            this.emit('token', token);

            // Check if we should synthesize
            const chunks = this.extractChunks();
            for (const text of chunks) {
                const chunk = await this.synthesizeChunk(text);
                if (chunk) {
                    yield chunk;
                }
            }
        }

        // Flush remaining buffer
        if (this.buffer.trim()) {
            const chunk = await this.synthesizeChunk(this.buffer.trim());
            if (chunk) {
                yield chunk;
            }
        }

        this.emit('complete', {
            totalChunks: this.chunkIndex,
            totalChars: this.synthesizedChunks.reduce((a, c) => a + c.text.length, 0),
        });
    }

    /**
     * Process tokens with parallel synthesis for lower latency
     */
    async *processTokenStreamParallel(tokenStream: AsyncIterable<string>): AsyncIterable<TTSChunk> {
        this.reset();
        const synthesisQueue: Array<{ text: string; promise: Promise<TTSChunk | null> }> = [];
        let nextYieldIndex = 0;

        for await (const token of tokenStream) {
            this.buffer += token;
            this.emit('token', token);

            // Check if we should start synthesis
            const chunks = this.extractChunks();
            for (const text of chunks) {
                // Start synthesis in background
                const promise = this.synthesizeChunk(text);
                synthesisQueue.push({ text, promise });
                this.emit('synthesis_started', { text, index: this.chunkIndex - 1 });
            }

            // Yield completed chunks in order
            while (synthesisQueue.length > 0) {
                const first = synthesisQueue[0];
                // Check if first is ready (non-blocking check using Promise.race with timeout)
                const timeoutPromise = new Promise<null>(r => setTimeout(() => r(null), 0));
                const result = await Promise.race([first.promise, timeoutPromise]);

                if (result !== null) {
                    synthesisQueue.shift();
                    yield result;
                    nextYieldIndex++;
                } else {
                    break; // First chunk not ready yet, continue receiving tokens
                }
            }
        }

        // Flush remaining buffer
        if (this.buffer.trim()) {
            const promise = this.synthesizeChunk(this.buffer.trim());
            synthesisQueue.push({ text: this.buffer.trim(), promise });
        }

        // Wait for all remaining synthesis to complete
        for (const item of synthesisQueue) {
            const chunk = await item.promise;
            if (chunk) {
                yield chunk;
            }
        }

        this.emit('complete', {
            totalChunks: this.chunkIndex,
            totalChars: this.synthesizedChunks.reduce((a, c) => a + c.text.length, 0),
        });
    }

    /**
     * Extract synthesizable chunks from buffer
     */
    private extractChunks(): string[] {
        const chunks: string[] = [];

        while (true) {
            // Check for sentence endings
            const match = this.buffer.match(this.config.sentenceEndPatterns);
            if (match && match.index !== undefined) {
                const endIndex = match.index + match[0].length;
                const sentence = this.buffer.slice(0, endIndex).trim();

                if (sentence.length >= this.config.minSentenceLength) {
                    chunks.push(sentence);
                    this.buffer = this.buffer.slice(endIndex);
                    continue;
                }
            }

            // Force synthesis if buffer is too long
            if (this.buffer.length >= this.config.maxBufferLength) {
                // Find a good break point (space, comma, etc.)
                const breakPoints = [', ', ' - ', '; ', ' '];
                let breakIndex = -1;

                for (const bp of breakPoints) {
                    const idx = this.buffer.lastIndexOf(bp, this.config.maxBufferLength);
                    if (idx > this.config.minSentenceLength) {
                        breakIndex = idx + bp.length;
                        break;
                    }
                }

                if (breakIndex > 0) {
                    const chunk = this.buffer.slice(0, breakIndex).trim();
                    if (chunk.length >= this.config.minSentenceLength) {
                        chunks.push(chunk);
                        this.buffer = this.buffer.slice(breakIndex);
                        continue;
                    }
                }
            }

            break;
        }

        return chunks;
    }

    /**
     * Synthesize a text chunk to audio
     */
    private async synthesizeChunk(text: string): Promise<TTSChunk | null> {
        if (!text.trim()) return null;

        const startTime = performance.now();
        const index = this.chunkIndex++;

        try {
            const audioBuffer = await this.tts.synthesize(text);
            const latency = performance.now() - startTime;

            const chunk: TTSChunk = {
                text,
                audio: audioBuffer,
                latency,
                index,
            };

            this.synthesizedChunks.push(chunk);
            this.emit('chunk_ready', chunk);

            console.log(`[StreamingTTS] Chunk ${index}: "${text.substring(0, 30)}..." (${latency.toFixed(0)}ms)`);
            return chunk;
        } catch (error) {
            console.error(`[StreamingTTS] Synthesis error for chunk ${index}:`, error);
            this.emit('synthesis_error', { index, text, error });
            return null;
        }
    }

    /**
     * Reset processor state
     */
    private reset(): void {
        this.buffer = '';
        this.chunkIndex = 0;
        this.pendingSynthesis = [];
        this.synthesizedChunks = [];
    }

    /**
     * Get statistics about the current/last processing
     */
    getStats(): { totalChunks: number; avgLatency: number; totalChars: number } {
        if (this.synthesizedChunks.length === 0) {
            return { totalChunks: 0, avgLatency: 0, totalChars: 0 };
        }

        const avgLatency = this.synthesizedChunks.reduce((a, c) => a + c.latency, 0) / this.synthesizedChunks.length;
        const totalChars = this.synthesizedChunks.reduce((a, c) => a + c.text.length, 0);

        return {
            totalChunks: this.synthesizedChunks.length,
            avgLatency: Math.round(avgLatency),
            totalChars,
        };
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Sentence Splitter Utility
// ═══════════════════════════════════════════════════════════════════════════

export class SentenceSplitter {
    private static readonly ABBREVIATIONS = new Set([
        'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'vs', 'etc', 'e.g', 'i.e',
        'oz', 'ml', 'cl', 'tbsp', 'tsp',
    ]);

    /**
     * Split text into sentences, handling abbreviations
     */
    static split(text: string): string[] {
        const sentences: string[] = [];
        let current = '';

        const tokens = text.split(/(\s+)/);
        for (const token of tokens) {
            current += token;

            // Check if this ends a sentence
            if (/[.!?]$/.test(token)) {
                const word = token.replace(/[.!?]+$/, '').toLowerCase();

                // Not an abbreviation and not a number
                if (!this.ABBREVIATIONS.has(word) && !/^\d+$/.test(word)) {
                    sentences.push(current.trim());
                    current = '';
                }
            }
        }

        if (current.trim()) {
            sentences.push(current.trim());
        }

        return sentences.filter(s => s.length > 0);
    }
}
