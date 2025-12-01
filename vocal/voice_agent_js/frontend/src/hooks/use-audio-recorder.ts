'use client';

import { useRef, useState, useCallback } from 'react';
import { audioBufferToWav, blobToAudioBuffer } from '@/lib/audio-utils';

export interface UseAudioRecorderOptions {
    onAudioReady?: (wavBlob: Blob) => void;
    onError?: (error: Error) => void;
}

export interface UseAudioRecorderReturn {
    isRecording: boolean;
    startRecording: () => Promise<void>;
    stopRecording: () => Promise<Blob | null>;
    audioLevel: number;
}

export function useAudioRecorder(options: UseAudioRecorderOptions = {}): UseAudioRecorderReturn {
    const { onAudioReady, onError } = options;

    const [isRecording, setIsRecording] = useState(false);
    const [audioLevel, setAudioLevel] = useState(0);

    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);
    const animationFrameRef = useRef<number | null>(null);
    const chunksRef = useRef<Blob[]>([]);
    const streamRef = useRef<MediaStream | null>(null);
    const lastLevelUpdateRef = useRef<number>(0);

    const updateAudioLevel = useCallback(() => {
        if (!analyserRef.current) return;

        const dataArray = new Uint8Array(analyserRef.current.frequencyBinCount);
        analyserRef.current.getByteFrequencyData(dataArray);

        // Calculate RMS level
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i] * dataArray[i];
        }
        const rms = Math.sqrt(sum / dataArray.length);
        const level = Math.min(100, (rms / 128) * 100);

        // Throttle state updates to max 30fps to avoid render loop
        const now = Date.now();
        if (now - lastLevelUpdateRef.current > 33) {
            setAudioLevel(level);
            lastLevelUpdateRef.current = now;
        }
        animationFrameRef.current = requestAnimationFrame(updateAudioLevel);
    }, []);

    const startRecording = useCallback(async () => {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    sampleRate: 16000,
                    channelCount: 1,
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                },
            });

            streamRef.current = stream;
            chunksRef.current = [];

            // Setup audio context for level monitoring
            audioContextRef.current = new AudioContext();
            analyserRef.current = audioContextRef.current.createAnalyser();
            analyserRef.current.fftSize = 256;

            const source = audioContextRef.current.createMediaStreamSource(stream);
            source.connect(analyserRef.current);

            // Start level monitoring
            updateAudioLevel();

            // Create MediaRecorder
            // Try to use WAV/PCM if supported, otherwise fall back to webm
            let mimeType = 'audio/webm;codecs=opus';
            if (MediaRecorder.isTypeSupported('audio/wav')) {
                mimeType = 'audio/wav';
            } else if (MediaRecorder.isTypeSupported('audio/webm;codecs=pcm')) {
                mimeType = 'audio/webm;codecs=pcm';
            }

            mediaRecorderRef.current = new MediaRecorder(stream, { mimeType });

            mediaRecorderRef.current.ondataavailable = (e) => {
                if (e.data.size > 0) {
                    chunksRef.current.push(e.data);
                }
            };

            mediaRecorderRef.current.start(100);
            setIsRecording(true);

        } catch (error) {
            console.error('Failed to start recording:', error);
            onError?.(error as Error);
        }
    }, [updateAudioLevel, onError]);

    const stopRecording = useCallback(async (): Promise<Blob | null> => {
        return new Promise((resolve) => {
            if (!mediaRecorderRef.current || mediaRecorderRef.current.state === 'inactive') {
                resolve(null);
                return;
            }

            // Stop level monitoring
            if (animationFrameRef.current) {
                cancelAnimationFrame(animationFrameRef.current);
                animationFrameRef.current = null;
            }
            setAudioLevel(0);

            mediaRecorderRef.current.onstop = async () => {
                // Stop all tracks
                streamRef.current?.getTracks().forEach(track => track.stop());

                // Combine chunks
                const audioBlob = new Blob(chunksRef.current, {
                    type: mediaRecorderRef.current?.mimeType || 'audio/webm'
                });

                try {
                    // Convert to WAV format for Whisper
                    const audioContext = audioContextRef.current || new AudioContext();
                    const audioBuffer = await blobToAudioBuffer(audioBlob, audioContext);
                    const wavBlob = await audioBufferToWav(audioBuffer);

                    onAudioReady?.(wavBlob);
                    resolve(wavBlob);
                } catch (error) {
                    console.error('Failed to convert audio:', error);
                    // Fallback: send original blob
                    onAudioReady?.(audioBlob);
                    resolve(audioBlob);
                }

                // Cleanup
                audioContextRef.current?.close();
                audioContextRef.current = null;
                setIsRecording(false);
            };

            mediaRecorderRef.current.stop();
        });
    }, [onAudioReady]);

    return {
        isRecording,
        startRecording,
        stopRecording,
        audioLevel,
    };
}
