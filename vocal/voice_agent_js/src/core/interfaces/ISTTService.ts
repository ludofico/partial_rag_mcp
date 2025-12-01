import { EventEmitter } from 'events';

/**
 * Speech-to-Text Service Interface
 * Optimized for streaming with low latency
 */

export interface STTEvent {
    type: 'speech_start' | 'speech_end' | 'partial' | 'final';
    text?: string;
    isFinal?: boolean;
    confidence?: number;
    timestamp?: number;
    latencyMs?: number;  // Time from audio to transcription
}

export interface STTConfig {
    /** Language code (e.g., 'en', 'es', 'it') */
    language?: string;
    /** Model size/variant */
    model?: 'tiny' | 'base' | 'small' | 'medium' | 'large' | 'turbo' | 'distil';
    /** Enable built-in VAD */
    vadEnabled?: boolean;
    /** VAD sensitivity threshold (0-1) */
    vadThreshold?: number;
    /** Sample rate of input audio */
    sampleRate?: number;
    /** Whether to return timestamps */
    timestamps?: boolean;
}

export interface ISTTService extends EventEmitter {
    /**
     * Streaming transcription - yields text as it's recognized
     * Critical for low-latency: returns partial results
     * @param audioStream Async iterable of audio buffers (PCM 16-bit)
     */
    transcribeStream(audioStream: AsyncIterable<Buffer>): AsyncIterable<string>;

    /**
     * Legacy method: processes stream and emits events
     * @param audioStream Async iterable of audio buffers
     */
    transcribe(audioStream: AsyncIterable<Buffer>): Promise<void>;

    /**
     * Single audio buffer transcription (batch mode)
     * @param audio Complete audio buffer
     */
    transcribeBuffer(audio: Buffer): Promise<string>;

    /**
     * Update STT configuration
     */
    configure(config: Partial<STTConfig>): void;

    /**
     * Get current configuration
     */
    getConfig(): STTConfig;

    // Events
    on(event: 'partial', listener: (data: STTEvent) => void): this;
    on(event: 'final', listener: (data: STTEvent) => void): this;
    on(event: 'speech_start', listener: (data: STTEvent) => void): this;
    on(event: 'speech_end', listener: (data: STTEvent) => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
}
