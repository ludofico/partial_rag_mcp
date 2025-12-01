import { EventEmitter } from 'events';

/**
 * Voice Activity Detection (VAD) Service Interface
 * Critical for low-latency voice agents - detects when user starts/stops speaking
 */

export interface VADEvent {
    type: 'speech_start' | 'speech_end' | 'speech_probability';
    timestamp: number;
    probability?: number;  // Speech probability (0-1)
    duration?: number;     // Duration of speech segment in ms
}

export interface VADConfig {
    /** Silence duration threshold in ms before considering speech ended */
    silenceThreshold?: number;  // Default: 300ms for low-latency
    /** Minimum speech duration to trigger speech_start */
    minSpeechDuration?: number; // Default: 100ms
    /** Speech probability threshold */
    speechProbabilityThreshold?: number; // Default: 0.5
    /** Sample rate of input audio */
    sampleRate?: number; // Default: 16000
}

export interface IVADService extends EventEmitter {
    /**
     * Process audio chunks for voice activity detection
     * @param audioStream Async iterable of audio buffers (PCM)
     */
    processStream(audioStream: AsyncIterable<Buffer>): Promise<void>;

    /**
     * Process a single audio chunk
     * @param chunk Audio buffer (PCM)
     * @returns Speech probability (0-1)
     */
    processChunk(chunk: Buffer): Promise<number>;

    /**
     * Check if currently detecting speech
     */
    isSpeaking(): boolean;

    /**
     * Update VAD configuration
     */
    configure(config: Partial<VADConfig>): void;

    /**
     * Reset VAD state
     */
    reset(): void;

    // Events
    on(event: 'speech_start', listener: (data: VADEvent) => void): this;
    on(event: 'speech_end', listener: (data: VADEvent) => void): this;
    on(event: 'speech_probability', listener: (data: VADEvent) => void): this;
}
