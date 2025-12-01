'use client';

import { useRef, useState, useCallback, useEffect } from 'react';
import { audioBufferToWav, blobToAudioBuffer } from '@/lib/audio-utils';

export interface UseVADRecorderOptions {
    enabled: boolean;
    onSpeechStart?: () => void;
    onSpeechEnd?: (wavBlob: Blob) => void;
    onError?: (error: Error) => void;
    // VAD thresholds
    speechThreshold?: number;      // Energy level to start speech (0-100)
    silenceDuration?: number;      // ms of silence before ending speech
    minSpeechDuration?: number;    // minimum ms of speech to be valid
    maxSpeechDuration?: number;    // maximum ms before forcing end
}

export interface UseVADRecorderReturn {
    isListening: boolean;
    isSpeaking: boolean;
    audioLevel: number;
    startListening: () => Promise<void>;
    stopListening: () => void;
}

export function useVADRecorder(options: UseVADRecorderOptions): UseVADRecorderReturn {
    const {
        enabled,
        onSpeechStart,
        onSpeechEnd,
        onError,
        speechThreshold = 20,         // Delta sopra il noise floor per iniziare (più alto = meno sensibile a rumori)
        silenceDuration = 300,       // 500ms di silenzio per terminare
        minSpeechDuration = 200,     // minimo 200ms
        maxSpeechDuration = 10000,   // max 10 secondi
    } = options;

    const [isListening, setIsListening] = useState(false);
    const [isSpeaking, setIsSpeaking] = useState(false);
    const [audioLevel, setAudioLevel] = useState(0);

    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const animationFrameRef = useRef<number | null>(null);

    // Speech chunks - collected ONLY during speech
    const speechChunksRef = useRef<Blob[]>([]);

    // VAD state
    const speechStartTimeRef = useRef<number>(0);
    const silenceStartTimeRef = useRef<number>(0);
    const isSpeakingRef = useRef(false);
    const isProcessingRef = useRef(false);
    const inSilenceRef = useRef(false);

    // Pre-speech confirmation: richiede che il suono sia sopra soglia per un po' prima di iniziare
    const preSpeechStartTimeRef = useRef<number>(0);
    const inPreSpeechRef = useRef(false);
    const PRE_SPEECH_DURATION = 100; // ms di suono continuo prima di confermare speech

    // Noise floor - captured at start, frozen during speech
    const noiseFloorRef = useRef<number>(5);
    const frozenNoiseFloorRef = useRef<number>(5);
    const levelHistoryRef = useRef<number[]>([]);

    // Moving average for speech detection (during speech)
    const recentLevelsRef = useRef<number[]>([]);

    // Send audio when speech ends
    const sendAudio = useCallback(async (chunks: Blob[]) => {
        if (chunks.length === 0 || isProcessingRef.current) {
            console.log('[VAD] No chunks to send or already processing');
            return;
        }

        isProcessingRef.current = true;

        const audioBlob = new Blob(chunks, {
            type: 'audio/webm;codecs=opus'
        });

        console.log(`[VAD] 📤 Processing ${chunks.length} chunks, ${audioBlob.size} bytes`);

        try {
            // Create fresh AudioContext for decoding
            const decodeContext = new AudioContext({ sampleRate: 16000 });
            const audioBuffer = await blobToAudioBuffer(audioBlob, decodeContext);
            const wavBlob = await audioBufferToWav(audioBuffer);
            decodeContext.close();

            console.log(`[VAD] ✅ Sending WAV: ${wavBlob.size} bytes`);
            onSpeechEnd?.(wavBlob);
        } catch (error) {
            console.error('[VAD] Failed to convert audio:', error);
            // Fallback: send raw blob
            onSpeechEnd?.(audioBlob);
        } finally {
            isProcessingRef.current = false;
        }
    }, [onSpeechEnd]);

    // End speech and process audio
    const endSpeech = useCallback((reason: string) => {
        if (!isSpeakingRef.current) return;

        // Stop recording first (requestData will flush pending chunks)
        // Keep isSpeakingRef true until after we copy chunks to allow ondataavailable to work
        if (mediaRecorderRef.current?.state === 'recording') {
            mediaRecorderRef.current.requestData();
            mediaRecorderRef.current.stop();
        }

        // Small delay to allow final ondataavailable to fire
        setTimeout(() => {
            const speechDuration = Date.now() - speechStartTimeRef.current;
            console.log(`[VAD] 🔇 Speech ended: ${reason} (duration: ${speechDuration}ms, chunks: ${speechChunksRef.current.length})`);

            // Now copy chunks and clear speaking state
            if (speechDuration >= minSpeechDuration && speechChunksRef.current.length > 0) {
                const chunksToSend = [...speechChunksRef.current];
                speechChunksRef.current = [];
                isSpeakingRef.current = false;
                setIsSpeaking(false);
                sendAudio(chunksToSend);
            } else {
                speechChunksRef.current = [];
                isSpeakingRef.current = false;
                setIsSpeaking(false);
                console.log('[VAD] Speech too short, discarding');
            }
        }, 100); // Wait 100ms for final chunks
    }, [minSpeechDuration, sendAudio]);

    // Start recording (called when speech begins)
    const startRecording = useCallback(() => {
        if (!streamRef.current || !mediaRecorderRef.current) return;

        speechChunksRef.current = [];

        if (mediaRecorderRef.current.state === 'inactive') {
            mediaRecorderRef.current.start(50); // 50ms chunks for responsiveness
            console.log('[VAD] 🔴 Recording started');
        }
    }, []);

    const updateAudioLevel = useCallback(() => {
        if (!analyserRef.current || !enabled) {
            animationFrameRef.current = requestAnimationFrame(updateAudioLevel);
            return;
        }

        const dataArray = new Uint8Array(analyserRef.current.frequencyBinCount);
        analyserRef.current.getByteFrequencyData(dataArray);

        // Calculate RMS level
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i] * dataArray[i];
        }
        const rms = Math.sqrt(sum / dataArray.length);
        const level = Math.min(100, (rms / 128) * 100);
        setAudioLevel(level);

        const now = Date.now();

        // Update noise floor ONLY when NOT speaking
        if (!isSpeakingRef.current && !isProcessingRef.current) {
            levelHistoryRef.current.push(level);
            if (levelHistoryRef.current.length > 50) {
                levelHistoryRef.current.shift();
            }
            // Noise floor = average of recent quiet levels
            if (levelHistoryRef.current.length >= 10) {
                const sorted = [...levelHistoryRef.current].sort((a, b) => a - b);
                // Use median of lower half (ignore peaks)
                const lowerHalf = sorted.slice(0, Math.floor(sorted.length / 2));
                noiseFloorRef.current = lowerHalf.reduce((a, b) => a + b, 0) / lowerHalf.length;
            }
        }

        // Thresholds
        const startThreshold = noiseFloorRef.current + speechThreshold;
        // Stop threshold: 
        // - Rumore di fondo: 7-9
        // - Parlato normale: 15-40+
        // - Soglia ottimale: 12-13 (sopra rumore, sotto parlato)
        const stopThreshold = Math.max(frozenNoiseFloorRef.current + 6, 18);

        // VAD logic
        if (!isSpeakingRef.current && !isProcessingRef.current) {
            // Not speaking - check if speech might be starting
            if (level >= startThreshold) {
                if (!inPreSpeechRef.current) {
                    // Start pre-speech confirmation period
                    inPreSpeechRef.current = true;
                    preSpeechStartTimeRef.current = now;
                } else {
                    // Check if we've been above threshold long enough
                    const preSpeechTime = now - preSpeechStartTimeRef.current;
                    if (preSpeechTime >= PRE_SPEECH_DURATION) {
                        // Confirmed speech - start recording
                        isSpeakingRef.current = true;
                        speechStartTimeRef.current = preSpeechStartTimeRef.current; // Include pre-speech time
                        silenceStartTimeRef.current = 0;
                        inSilenceRef.current = false;
                        inPreSpeechRef.current = false;
                        recentLevelsRef.current = [];
                        frozenNoiseFloorRef.current = noiseFloorRef.current;
                        setIsSpeaking(true);
                        onSpeechStart?.();
                        startRecording();
                        console.log(`[VAD] 🎙️ Speech confirmed (level: ${level.toFixed(1)}, startTh: ${startThreshold.toFixed(1)}, stopTh: ${stopThreshold.toFixed(1)}, noise: ${noiseFloorRef.current.toFixed(1)})`);
                    }
                }
            } else {
                // Level dropped below threshold - reset pre-speech
                if (inPreSpeechRef.current) {
                    inPreSpeechRef.current = false;
                    preSpeechStartTimeRef.current = 0;
                }
            }
        } else if (isSpeakingRef.current && !isProcessingRef.current) {
            // Speaking - track recent levels for moving average
            recentLevelsRef.current.push(level);
            if (recentLevelsRef.current.length > 6) {
                recentLevelsRef.current.shift();
            }

            // Calculate moving average of recent levels
            const avgLevel = recentLevelsRef.current.reduce((a, b) => a + b, 0) / recentLevelsRef.current.length;

            const speechDuration = now - speechStartTimeRef.current;

            // Check if in silence (average level below threshold)
            if (avgLevel < stopThreshold) {
                if (!inSilenceRef.current) {
                    // Just entered silence
                    inSilenceRef.current = true;
                    silenceStartTimeRef.current = now;
                    console.log(`[VAD] 📉 Silence detected (avg: ${avgLevel.toFixed(1)} < stopTh: ${stopThreshold.toFixed(1)})`);
                }

                const silenceTime = now - silenceStartTimeRef.current;

                // If silence long enough, end speech
                if (silenceTime >= silenceDuration) {
                    endSpeech(`silence (avg: ${avgLevel.toFixed(1)} < ${stopThreshold.toFixed(1)}, ${silenceTime}ms)`);
                }
            } else {
                // Still speaking - reset silence tracking
                if (inSilenceRef.current) {
                    console.log(`[VAD] 📈 Speech resumed (avg: ${avgLevel.toFixed(1)} >= stopTh: ${stopThreshold.toFixed(1)})`);
                }
                inSilenceRef.current = false;
                silenceStartTimeRef.current = 0;
            }

            // Check for max duration
            if (speechDuration >= maxSpeechDuration) {
                endSpeech('max duration reached');
            }
        }

        animationFrameRef.current = requestAnimationFrame(updateAudioLevel);
    }, [enabled, speechThreshold, silenceDuration, maxSpeechDuration, onSpeechStart, startRecording, endSpeech, PRE_SPEECH_DURATION]);

    const startListening = useCallback(async () => {
        if (isListening) return;

        try {
            console.log('[VAD] 🚀 Starting...');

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
            speechChunksRef.current = [];

            // Setup audio context for level monitoring
            audioContextRef.current = new AudioContext();
            analyserRef.current = audioContextRef.current.createAnalyser();
            analyserRef.current.fftSize = 256;
            analyserRef.current.smoothingTimeConstant = 0.5;

            const source = audioContextRef.current.createMediaStreamSource(stream);
            source.connect(analyserRef.current);

            // Create MediaRecorder but DON'T start yet
            let mimeType = 'audio/webm;codecs=opus';
            if (MediaRecorder.isTypeSupported('audio/webm;codecs=pcm')) {
                mimeType = 'audio/webm;codecs=pcm';
            }

            const recorder = new MediaRecorder(stream, { mimeType });

            recorder.ondataavailable = (e) => {
                // Accept chunks while speaking OR if recorder is still active (flushing)
                if (e.data.size > 0) {
                    speechChunksRef.current.push(e.data);
                    console.log(`[VAD] 📦 Chunk: ${e.data.size} bytes (total: ${speechChunksRef.current.length})`);
                }
            };

            recorder.onstop = () => {
                console.log('[VAD] Recorder stopped, chunks:', speechChunksRef.current.length);
            };

            recorder.onerror = (e) => {
                console.error('[VAD] Recorder error:', e);
            };

            mediaRecorderRef.current = recorder;

            setIsListening(true);
            isSpeakingRef.current = false;
            isProcessingRef.current = false;

            // Start level monitoring
            updateAudioLevel();

            console.log('[VAD] ✅ Listening started (waiting for speech...)');
        } catch (error) {
            console.error('[VAD] ❌ Failed to start:', error);
            onError?.(error as Error);
        }
    }, [isListening, updateAudioLevel, onError]);

    const stopListening = useCallback(() => {
        console.log('[VAD] 🛑 Stopping...');

        // Stop animation frame
        if (animationFrameRef.current) {
            cancelAnimationFrame(animationFrameRef.current);
            animationFrameRef.current = null;
        }

        // Capture pending speech data before cleanup
        const hasPendingSpeech = isSpeakingRef.current && speechChunksRef.current.length > 0;
        const pendingChunkCount = speechChunksRef.current.length;

        // Stop MediaRecorder and request final data
        if (mediaRecorderRef.current) {
            if (mediaRecorderRef.current.state === 'recording') {
                mediaRecorderRef.current.requestData();
                mediaRecorderRef.current.stop();
            } else if (mediaRecorderRef.current.state !== 'inactive') {
                mediaRecorderRef.current.stop();
            }
        }

        // If we had pending speech, wait for final chunks then send
        if (hasPendingSpeech) {
            console.log(`[VAD] 📤 Processing pending speech (${pendingChunkCount} chunks so far)`);

            // Delay to allow final ondataavailable to fire
            setTimeout(() => {
                const chunksToSend = [...speechChunksRef.current];
                console.log(`[VAD] 📤 Sending ${chunksToSend.length} chunks after flush`);
                if (chunksToSend.length > 0) {
                    sendAudio(chunksToSend);
                }
                // Clear after copying
                speechChunksRef.current = [];
            }, 150);
        } else {
            speechChunksRef.current = [];
        }

        mediaRecorderRef.current = null;

        // Stop all tracks
        streamRef.current?.getTracks().forEach(track => track.stop());
        streamRef.current = null;

        // Cleanup audio context
        if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
            audioContextRef.current.close();
        }
        audioContextRef.current = null;
        analyserRef.current = null;

        setIsListening(false);
        setIsSpeaking(false);
        setAudioLevel(0);
        isSpeakingRef.current = false;
        isProcessingRef.current = false;
        inSilenceRef.current = false;
        levelHistoryRef.current = [];
        recentLevelsRef.current = [];
        noiseFloorRef.current = 5;
        frozenNoiseFloorRef.current = 5;
        silenceStartTimeRef.current = 0;

        console.log('[VAD] ✅ Stopped');
    }, [sendAudio]);

    // Auto-start when enabled changes
    useEffect(() => {
        if (enabled && !isListening) {
            startListening();
        } else if (!enabled && isListening) {
            stopListening();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled]); // Only react to enabled changes, not isListening

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            stopListening();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return {
        isListening,
        isSpeaking,
        audioLevel,
        startListening,
        stopListening,
    };
}
