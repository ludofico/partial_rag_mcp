/**
 * Text-to-Speech Service Interface
 * Optimized for streaming synthesis with minimal latency
 */

export interface TTSVoice {
    id: string;
    name: string;
    language: string;
    gender?: 'male' | 'female' | 'neutral';
    style?: string;  // e.g., 'conversational', 'narrative', 'news'
}

export interface TTSConfig {
    /** Voice identifier */
    voice?: string;
    /** Speech rate multiplier (0.5-2.0) */
    speed?: number;
    /** Pitch adjustment (-1.0 to 1.0) */
    pitch?: number;
    /** Output sample rate */
    sampleRate?: number;
    /** Output audio format */
    format?: 'pcm_16' | 'pcm_f32' | 'mp3' | 'opus' | 'wav';
    /** Volume (0-1) */
    volume?: number;
    /** Enable SSML parsing */
    ssmlEnabled?: boolean;
}

export interface TTSStreamOptions {
    /** AbortSignal for cancellation */
    signal?: AbortSignal;
    /** Callback when first audio chunk is ready */
    onFirstChunk?: (latencyMs: number) => void;
    /** Override config for this request */
    configOverrides?: Partial<TTSConfig>;
}

export interface ITTSService {
    /**
     * Stream audio chunks from text - PRIMARY METHOD for low-latency
     * @param text Text to synthesize
     * @param options Streaming options
     */
    synthesizeStream(text: string, options?: TTSStreamOptions): AsyncIterable<Buffer>;

    /**
     * Stream audio from a text stream (sentence-by-sentence)
     * @param textStream Async iterable of text chunks
     * @param options Streaming options
     */
    synthesizeTextStream(
        textStream: AsyncIterable<string>,
        options?: TTSStreamOptions
    ): AsyncIterable<Buffer>;

    /**
     * Synthesize complete audio (batch mode)
     * @param text Text to synthesize
     */
    synthesize(text: string): Promise<Buffer>;

    /**
     * Pre-warm TTS with common phrases for faster first response
     * @param phrases Phrases to pre-cache
     */
    preload(phrases: string[]): Promise<void>;

    /**
     * Update TTS configuration
     */
    configure(config: Partial<TTSConfig>): void;

    /**
     * Get current configuration
     */
    getConfig(): TTSConfig;

    /**
     * Get available voices
     */
    getVoices(): Promise<TTSVoice[]>;

    /**
     * Get voice by ID
     */
    getVoice(id: string): Promise<TTSVoice | null>;
}
