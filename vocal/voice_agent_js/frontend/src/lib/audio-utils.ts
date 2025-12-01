/**
 * Audio utilities for converting browser audio formats to WAV
 * Whisper requires WAV format with specific parameters
 */

export interface WavConfig {
    sampleRate: number;
    numChannels: number;
    bitsPerSample: number;
}

const DEFAULT_CONFIG: WavConfig = {
    sampleRate: 16000,  // Whisper optimal sample rate
    numChannels: 1,     // Mono
    bitsPerSample: 16,  // 16-bit PCM
};

/**
 * Convert Float32Array audio data to WAV Blob
 */
export function float32ToWav(
    samples: Float32Array,
    config: WavConfig = DEFAULT_CONFIG
): Blob {
    const { sampleRate, numChannels, bitsPerSample } = config;
    const bytesPerSample = bitsPerSample / 8;
    const blockAlign = numChannels * bytesPerSample;

    const buffer = new ArrayBuffer(44 + samples.length * bytesPerSample);
    const view = new DataView(buffer);

    // WAV Header
    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + samples.length * bytesPerSample, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true); // Subchunk1Size (16 for PCM)
    view.setUint16(20, 1, true);  // AudioFormat (1 = PCM)
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true); // ByteRate
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeString(view, 36, 'data');
    view.setUint32(40, samples.length * bytesPerSample, true);

    // Audio Data
    const offset = 44;
    for (let i = 0; i < samples.length; i++) {
        const sample = Math.max(-1, Math.min(1, samples[i]));
        const intSample = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
        view.setInt16(offset + i * 2, intSample, true);
    }

    return new Blob([buffer], { type: 'audio/wav' });
}

function writeString(view: DataView, offset: number, str: string): void {
    for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
    }
}

/**
 * Resample audio to target sample rate
 */
export function resample(
    audioBuffer: AudioBuffer,
    targetSampleRate: number
): Float32Array {
    const sourceSampleRate = audioBuffer.sampleRate;
    const sourceData = audioBuffer.getChannelData(0);

    if (sourceSampleRate === targetSampleRate) {
        return sourceData;
    }

    const ratio = sourceSampleRate / targetSampleRate;
    const newLength = Math.round(sourceData.length / ratio);
    const result = new Float32Array(newLength);

    for (let i = 0; i < newLength; i++) {
        const sourceIndex = i * ratio;
        const index = Math.floor(sourceIndex);
        const fraction = sourceIndex - index;

        if (index + 1 < sourceData.length) {
            result[i] = sourceData[index] * (1 - fraction) + sourceData[index + 1] * fraction;
        } else {
            result[i] = sourceData[index];
        }
    }

    return result;
}

/**
 * Convert AudioBuffer to WAV Blob at 16kHz mono
 */
export async function audioBufferToWav(audioBuffer: AudioBuffer): Promise<Blob> {
    const resampled = resample(audioBuffer, 16000);
    return float32ToWav(resampled);
}

/**
 * Convert Blob to AudioBuffer using Web Audio API
 */
export async function blobToAudioBuffer(
    blob: Blob,
    audioContext: AudioContext
): Promise<AudioBuffer> {
    const arrayBuffer = await blob.arrayBuffer();
    return audioContext.decodeAudioData(arrayBuffer);
}
