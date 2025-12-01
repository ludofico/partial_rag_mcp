/**
 * AudioPreprocessor - Noise cancellation and audio enhancement
 * 
 * Handles:
 * - Noise reduction (spectral subtraction)
 * - Normalization and AGC (Automatic Gain Control)
 * - High-pass filtering to remove low-frequency noise
 * - Audio format conversion
 */

import { EventEmitter } from 'events';

// ═══════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════

export interface AudioPreprocessorConfig {
    sampleRate: number;
    enableNoiseReduction: boolean;
    noiseReductionStrength: number;  // 0.0 - 1.0
    enableNormalization: boolean;
    targetRMS: number;               // Target RMS level after normalization
    enableHighPassFilter: boolean;
    highPassCutoff: number;          // Hz
    enableAGC: boolean;
    agcTargetLevel: number;
}

export interface AudioStats {
    inputRMS: number;
    outputRMS: number;
    noiseFloor: number;
    peakLevel: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// AudioPreprocessor Implementation
// ═══════════════════════════════════════════════════════════════════════════

export class AudioPreprocessor extends EventEmitter {
    private config: AudioPreprocessorConfig;
    private noiseProfile: Float32Array | null = null;
    private noiseProfileFrames = 0;
    private readonly NOISE_PROFILE_FRAMES = 10;

    // High-pass filter state
    private hpPrevInput = 0;
    private hpPrevOutput = 0;
    private hpAlpha: number;

    // AGC state
    private agcGain = 1.0;
    private readonly AGC_ATTACK = 0.1;
    private readonly AGC_RELEASE = 0.01;

    constructor(config: Partial<AudioPreprocessorConfig> = {}) {
        super();
        this.config = {
            sampleRate: config.sampleRate ?? 16000,
            enableNoiseReduction: config.enableNoiseReduction ?? true,
            noiseReductionStrength: config.noiseReductionStrength ?? 0.5,
            enableNormalization: config.enableNormalization ?? true,
            targetRMS: config.targetRMS ?? 0.1,
            enableHighPassFilter: config.enableHighPassFilter ?? true,
            highPassCutoff: config.highPassCutoff ?? 80,
            enableAGC: config.enableAGC ?? true,
            agcTargetLevel: config.agcTargetLevel ?? 0.3,
        };

        // Calculate high-pass filter coefficient
        const rc = 1 / (2 * Math.PI * this.config.highPassCutoff);
        const dt = 1 / this.config.sampleRate;
        this.hpAlpha = rc / (rc + dt);

        console.log('[AudioPreprocessor] Initialized with config:', this.config);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Main Processing
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Process an audio buffer through the preprocessing pipeline
     */
    process(input: Buffer | Float32Array): Float32Array {
        // Convert to float32 if needed
        let samples: Float32Array;
        if (input instanceof Buffer) {
            samples = this.bufferToFloat32(input);
        } else {
            samples = new Float32Array(input);
        }

        // Collect input stats
        const inputRMS = this.calculateRMS(samples);

        // Apply processing pipeline
        if (this.config.enableHighPassFilter) {
            samples = this.applyHighPassFilter(samples);
        }

        if (this.config.enableNoiseReduction && this.noiseProfile) {
            samples = this.applyNoiseReduction(samples);
        }

        if (this.config.enableNormalization) {
            samples = this.applyNormalization(samples);
        }

        if (this.config.enableAGC) {
            samples = this.applyAGC(samples);
        }

        // Emit stats
        const outputRMS = this.calculateRMS(samples);
        this.emit('stats', {
            inputRMS,
            outputRMS,
            noiseFloor: this.getNoiseFloor(),
            peakLevel: this.calculatePeak(samples),
        } as AudioStats);

        return samples;
    }

    /**
     * Process and return as Buffer (int16)
     */
    processToBuffer(input: Buffer | Float32Array): Buffer {
        const processed = this.process(input);
        return this.float32ToBuffer(processed);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Noise Reduction
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Capture noise profile from initial silence
     */
    captureNoiseProfile(samples: Float32Array): void {
        if (!this.noiseProfile) {
            this.noiseProfile = new Float32Array(samples.length);
        }

        // Accumulate noise profile
        for (let i = 0; i < samples.length && i < this.noiseProfile.length; i++) {
            this.noiseProfile[i] = (this.noiseProfile[i] * this.noiseProfileFrames + Math.abs(samples[i])) /
                (this.noiseProfileFrames + 1);
        }
        this.noiseProfileFrames++;

        if (this.noiseProfileFrames >= this.NOISE_PROFILE_FRAMES) {
            console.log('[AudioPreprocessor] Noise profile captured');
            this.emit('noise_profile_ready');
        }
    }

    /**
     * Apply spectral subtraction noise reduction
     */
    private applyNoiseReduction(samples: Float32Array): Float32Array {
        if (!this.noiseProfile) return samples;

        const output = new Float32Array(samples.length);
        const strength = this.config.noiseReductionStrength;

        for (let i = 0; i < samples.length; i++) {
            const noiseEstimate = this.noiseProfile[i % this.noiseProfile.length] * strength;
            const magnitude = Math.abs(samples[i]);

            if (magnitude > noiseEstimate) {
                // Preserve sign while reducing magnitude
                output[i] = samples[i] * (1 - noiseEstimate / magnitude);
            } else {
                // Below noise floor - apply soft gating
                output[i] = samples[i] * 0.1;
            }
        }

        return output;
    }

    /**
     * Get estimated noise floor level
     */
    getNoiseFloor(): number {
        if (!this.noiseProfile) return 0;
        return this.noiseProfile.reduce((a, b) => a + b, 0) / this.noiseProfile.length;
    }

    /**
     * Reset noise profile
     */
    resetNoiseProfile(): void {
        this.noiseProfile = null;
        this.noiseProfileFrames = 0;
        console.log('[AudioPreprocessor] Noise profile reset');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // High-Pass Filter
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Apply high-pass filter to remove low-frequency noise
     */
    private applyHighPassFilter(samples: Float32Array): Float32Array {
        const output = new Float32Array(samples.length);

        for (let i = 0; i < samples.length; i++) {
            output[i] = this.hpAlpha * (this.hpPrevOutput + samples[i] - this.hpPrevInput);
            this.hpPrevInput = samples[i];
            this.hpPrevOutput = output[i];
        }

        return output;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Normalization
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Normalize audio to target RMS level
     */
    private applyNormalization(samples: Float32Array): Float32Array {
        const rms = this.calculateRMS(samples);
        if (rms < 0.0001) return samples; // Too quiet, skip

        const gain = this.config.targetRMS / rms;
        const output = new Float32Array(samples.length);

        // Apply gain with soft clipping
        for (let i = 0; i < samples.length; i++) {
            let sample = samples[i] * gain;
            // Soft clipping
            if (sample > 1.0) sample = 1.0 - Math.exp(1.0 - sample);
            else if (sample < -1.0) sample = -1.0 + Math.exp(-1.0 - sample);
            output[i] = sample;
        }

        return output;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Automatic Gain Control
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Apply AGC to maintain consistent output level
     */
    private applyAGC(samples: Float32Array): Float32Array {
        const output = new Float32Array(samples.length);

        for (let i = 0; i < samples.length; i++) {
            const inputLevel = Math.abs(samples[i]);

            // Calculate desired gain
            let desiredGain = 1.0;
            if (inputLevel > 0.0001) {
                desiredGain = this.config.agcTargetLevel / inputLevel;
                desiredGain = Math.min(desiredGain, 10.0); // Max 10x gain
                desiredGain = Math.max(desiredGain, 0.1);  // Min 0.1x gain
            }

            // Smooth gain changes
            if (desiredGain < this.agcGain) {
                // Attack (fast)
                this.agcGain = this.agcGain * (1 - this.AGC_ATTACK) + desiredGain * this.AGC_ATTACK;
            } else {
                // Release (slow)
                this.agcGain = this.agcGain * (1 - this.AGC_RELEASE) + desiredGain * this.AGC_RELEASE;
            }

            output[i] = samples[i] * this.agcGain;
        }

        return output;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Utility Functions
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Convert Buffer (int16) to Float32Array
     */
    private bufferToFloat32(buffer: Buffer): Float32Array {
        const int16 = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length / 2);
        const float32 = new Float32Array(int16.length);

        for (let i = 0; i < int16.length; i++) {
            float32[i] = int16[i] / 32768;
        }

        return float32;
    }

    /**
     * Convert Float32Array to Buffer (int16)
     */
    private float32ToBuffer(samples: Float32Array): Buffer {
        const int16 = new Int16Array(samples.length);

        for (let i = 0; i < samples.length; i++) {
            let sample = samples[i];
            // Clip
            sample = Math.max(-1, Math.min(1, sample));
            int16[i] = Math.round(sample * 32767);
        }

        return Buffer.from(int16.buffer);
    }

    /**
     * Calculate RMS of samples
     */
    private calculateRMS(samples: Float32Array): number {
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
            sum += samples[i] * samples[i];
        }
        return Math.sqrt(sum / samples.length);
    }

    /**
     * Calculate peak level
     */
    private calculatePeak(samples: Float32Array): number {
        let peak = 0;
        for (let i = 0; i < samples.length; i++) {
            peak = Math.max(peak, Math.abs(samples[i]));
        }
        return peak;
    }

    /**
     * Reset all state
     */
    reset(): void {
        this.hpPrevInput = 0;
        this.hpPrevOutput = 0;
        this.agcGain = 1.0;
        this.resetNoiseProfile();
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Simple Noise Gate
// ═══════════════════════════════════════════════════════════════════════════

export class NoiseGate {
    private threshold: number;
    private attackTime: number;
    private releaseTime: number;
    private sampleRate: number;
    private gateOpen = false;
    private gain = 0;

    constructor(threshold: number = 0.01, attackTime: number = 0.001, releaseTime: number = 0.1, sampleRate: number = 16000) {
        this.threshold = threshold;
        this.attackTime = attackTime;
        this.releaseTime = releaseTime;
        this.sampleRate = sampleRate;
    }

    process(samples: Float32Array): Float32Array {
        const output = new Float32Array(samples.length);
        const attackCoef = 1 - Math.exp(-1 / (this.attackTime * this.sampleRate));
        const releaseCoef = 1 - Math.exp(-1 / (this.releaseTime * this.sampleRate));

        for (let i = 0; i < samples.length; i++) {
            const inputLevel = Math.abs(samples[i]);

            if (inputLevel > this.threshold) {
                // Open gate
                this.gain = this.gain * (1 - attackCoef) + 1 * attackCoef;
            } else {
                // Close gate
                this.gain = this.gain * (1 - releaseCoef) + 0 * releaseCoef;
            }

            output[i] = samples[i] * this.gain;
        }

        return output;
    }

    reset(): void {
        this.gain = 0;
        this.gateOpen = false;
    }
}
