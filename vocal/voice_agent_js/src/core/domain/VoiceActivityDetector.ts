/**
 * VoiceActivityDetector (VAD) - Turn detection for voice input
 * 
 * Handles:
 * - Detecting when user starts/stops speaking
 * - Silence detection for end-of-turn
 * - Energy-based and zero-crossing rate VAD
 * - Configurable thresholds for different environments
 */

import { EventEmitter } from 'events';

// ═══════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════

export interface VADConfig {
    sampleRate: number;
    frameSize: number;              // Samples per frame (e.g., 480 for 30ms at 16kHz)
    energyThreshold: number;        // Minimum energy to consider as speech
    silenceThreshold: number;       // Energy below this is silence
    speechMinDuration: number;      // Min speech duration in ms to trigger start
    silenceMinDuration: number;     // Min silence duration in ms to trigger end
    preSpeechPadding: number;       // Include this much audio before speech starts (ms)
    postSpeechPadding: number;      // Wait this long after speech ends (ms)
}

export interface VADState {
    isSpeaking: boolean;
    speechStartTime: number | null;
    silenceStartTime: number | null;
    currentEnergy: number;
    averageEnergy: number;
}

export interface VADEvent {
    type: 'speech_start' | 'speech_end' | 'speech_continue' | 'silence';
    timestamp: number;
    duration?: number;
    energy?: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// VoiceActivityDetector Implementation
// ═══════════════════════════════════════════════════════════════════════════

export class VoiceActivityDetector extends EventEmitter {
    private config: VADConfig;
    private state: VADState;
    private energyHistory: number[] = [];
    private readonly ENERGY_HISTORY_SIZE = 50;
    private frameBuffer: Int16Array[] = [];
    private totalFramesProcessed = 0;

    constructor(config: Partial<VADConfig> = {}) {
        super();
        this.config = {
            sampleRate: config.sampleRate ?? 16000,
            frameSize: config.frameSize ?? 480,  // 30ms at 16kHz
            energyThreshold: config.energyThreshold ?? 0.02,
            silenceThreshold: config.silenceThreshold ?? 0.005,
            speechMinDuration: config.speechMinDuration ?? 200,    // 200ms
            silenceMinDuration: config.silenceMinDuration ?? 500,  // 500ms
            preSpeechPadding: config.preSpeechPadding ?? 100,     // 100ms
            postSpeechPadding: config.postSpeechPadding ?? 300,   // 300ms
        };

        this.state = {
            isSpeaking: false,
            speechStartTime: null,
            silenceStartTime: null,
            currentEnergy: 0,
            averageEnergy: 0,
        };

        console.log('[VAD] Initialized with config:', this.config);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Audio Processing
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Process an audio frame and detect voice activity
     */
    processFrame(samples: Int16Array | Float32Array): VADEvent | null {
        this.totalFramesProcessed++;

        // Convert to normalized float if needed
        let floatSamples: Float32Array;
        if (samples instanceof Int16Array) {
            floatSamples = new Float32Array(samples.length);
            for (let i = 0; i < samples.length; i++) {
                floatSamples[i] = samples[i] / 32768;
            }
        } else {
            floatSamples = samples;
        }

        // Calculate frame energy (RMS)
        const energy = this.calculateEnergy(floatSamples);
        this.state.currentEnergy = energy;

        // Update energy history and average
        this.energyHistory.push(energy);
        if (this.energyHistory.length > this.ENERGY_HISTORY_SIZE) {
            this.energyHistory.shift();
        }
        this.state.averageEnergy = this.energyHistory.reduce((a, b) => a + b, 0) / this.energyHistory.length;

        // Determine if this frame is speech or silence
        const isSpeech = energy > this.config.energyThreshold ||
            energy > this.state.averageEnergy * 2;
        const isSilence = energy < this.config.silenceThreshold;

        const now = Date.now();
        let event: VADEvent | null = null;

        if (isSpeech) {
            if (!this.state.isSpeaking) {
                // Potential speech start
                if (!this.state.speechStartTime) {
                    this.state.speechStartTime = now;
                    this.state.silenceStartTime = null;
                } else if (now - this.state.speechStartTime >= this.config.speechMinDuration) {
                    // Confirmed speech start
                    this.state.isSpeaking = true;
                    event = {
                        type: 'speech_start',
                        timestamp: this.state.speechStartTime,
                        energy,
                    };
                    this.emit('speech_start', event);
                }
            } else {
                // Speech continuing
                this.state.silenceStartTime = null;
                event = {
                    type: 'speech_continue',
                    timestamp: now,
                    energy,
                };
            }
        } else if (isSilence && this.state.isSpeaking) {
            // Potential speech end
            if (!this.state.silenceStartTime) {
                this.state.silenceStartTime = now;
            } else if (now - this.state.silenceStartTime >= this.config.silenceMinDuration) {
                // Confirmed speech end
                const duration = now - (this.state.speechStartTime || now);
                this.state.isSpeaking = false;
                this.state.speechStartTime = null;
                this.state.silenceStartTime = null;

                event = {
                    type: 'speech_end',
                    timestamp: now,
                    duration,
                    energy,
                };
                this.emit('speech_end', event);
            }
        } else if (!isSpeech && !this.state.isSpeaking) {
            // Reset speech start timer if we're not speaking and no speech detected
            this.state.speechStartTime = null;
            event = {
                type: 'silence',
                timestamp: now,
                energy,
            };
        }

        return event;
    }

    /**
     * Process a buffer of audio samples
     */
    processBuffer(buffer: Buffer, format: 'int16' | 'float32' = 'int16'): VADEvent[] {
        const events: VADEvent[] = [];

        let samples: Int16Array | Float32Array;
        if (format === 'int16') {
            samples = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length / 2);
        } else {
            samples = new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4);
        }

        // Process in frames
        for (let i = 0; i < samples.length; i += this.config.frameSize) {
            const frameEnd = Math.min(i + this.config.frameSize, samples.length);
            const frame = samples.slice(i, frameEnd) as Int16Array | Float32Array;

            const event = this.processFrame(frame);
            if (event && (event.type === 'speech_start' || event.type === 'speech_end')) {
                events.push(event);
            }
        }

        return events;
    }

    /**
     * Calculate RMS energy of a frame
     */
    private calculateEnergy(samples: Float32Array): number {
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
            sum += samples[i] * samples[i];
        }
        return Math.sqrt(sum / samples.length);
    }

    /**
     * Calculate zero-crossing rate (useful for distinguishing speech from noise)
     */
    private calculateZCR(samples: Float32Array): number {
        let crossings = 0;
        for (let i = 1; i < samples.length; i++) {
            if ((samples[i] >= 0 && samples[i - 1] < 0) ||
                (samples[i] < 0 && samples[i - 1] >= 0)) {
                crossings++;
            }
        }
        return crossings / samples.length;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // State Management
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Get current VAD state
     */
    getState(): VADState {
        return { ...this.state };
    }

    /**
     * Check if currently speaking
     */
    isSpeaking(): boolean {
        return this.state.isSpeaking;
    }

    /**
     * Reset VAD state
     */
    reset(): void {
        this.state = {
            isSpeaking: false,
            speechStartTime: null,
            silenceStartTime: null,
            currentEnergy: 0,
            averageEnergy: 0,
        };
        this.energyHistory = [];
        this.frameBuffer = [];
        this.totalFramesProcessed = 0;
        console.log('[VAD] State reset');
    }

    /**
     * Update threshold based on ambient noise level
     */
    calibrate(ambientEnergy: number): void {
        // Set threshold to 2x ambient noise level
        this.config.energyThreshold = Math.max(ambientEnergy * 2, 0.01);
        this.config.silenceThreshold = Math.max(ambientEnergy * 0.5, 0.002);
        console.log(`[VAD] Calibrated - energy threshold: ${this.config.energyThreshold.toFixed(4)}, silence: ${this.config.silenceThreshold.toFixed(4)}`);
    }

    /**
     * Auto-calibrate based on recent history
     */
    autoCalibrate(): void {
        if (this.energyHistory.length < 10) {
            console.log('[VAD] Not enough data for auto-calibration');
            return;
        }

        // Use the lowest 20% of energy readings as ambient noise estimate
        const sorted = [...this.energyHistory].sort((a, b) => a - b);
        const ambientSamples = sorted.slice(0, Math.floor(sorted.length * 0.2));
        const ambientEnergy = ambientSamples.reduce((a, b) => a + b, 0) / ambientSamples.length;

        this.calibrate(ambientEnergy);
    }

    /**
     * Get stats for monitoring
     */
    getStats(): { framesProcessed: number; avgEnergy: number; currentEnergy: number; isSpeaking: boolean } {
        return {
            framesProcessed: this.totalFramesProcessed,
            avgEnergy: this.state.averageEnergy,
            currentEnergy: this.state.currentEnergy,
            isSpeaking: this.state.isSpeaking,
        };
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// WebRTC-style VAD (simpler energy-based approach)
// ═══════════════════════════════════════════════════════════════════════════

export class SimpleVAD {
    private energyThreshold: number;
    private consecutiveSpeechFrames = 0;
    private consecutiveSilenceFrames = 0;
    private readonly SPEECH_FRAMES_THRESHOLD = 3;
    private readonly SILENCE_FRAMES_THRESHOLD = 10;
    private isSpeaking = false;

    constructor(energyThreshold: number = 0.02) {
        this.energyThreshold = energyThreshold;
    }

    /**
     * Quick check if a frame contains speech
     */
    isSpeech(samples: Int16Array | Float32Array): boolean {
        const energy = this.calculateEnergy(samples);
        const speech = energy > this.energyThreshold;

        if (speech) {
            this.consecutiveSpeechFrames++;
            this.consecutiveSilenceFrames = 0;

            if (this.consecutiveSpeechFrames >= this.SPEECH_FRAMES_THRESHOLD) {
                this.isSpeaking = true;
            }
        } else {
            this.consecutiveSilenceFrames++;
            this.consecutiveSpeechFrames = 0;

            if (this.consecutiveSilenceFrames >= this.SILENCE_FRAMES_THRESHOLD) {
                this.isSpeaking = false;
            }
        }

        return this.isSpeaking;
    }

    private calculateEnergy(samples: Int16Array | Float32Array): number {
        let sum = 0;
        const len = samples.length;

        if (samples instanceof Int16Array) {
            for (let i = 0; i < len; i++) {
                const norm = samples[i] / 32768;
                sum += norm * norm;
            }
        } else {
            for (let i = 0; i < len; i++) {
                sum += samples[i] * samples[i];
            }
        }

        return Math.sqrt(sum / len);
    }

    reset(): void {
        this.consecutiveSpeechFrames = 0;
        this.consecutiveSilenceFrames = 0;
        this.isSpeaking = false;
    }
}
