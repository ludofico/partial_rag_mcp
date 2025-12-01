'use client';

import { useRef, useState, useCallback, useEffect } from 'react';

// Web Speech API types
interface SpeechRecognitionEvent extends Event {
    results: SpeechRecognitionResultList;
    resultIndex: number;
}

interface SpeechRecognitionResultList {
    length: number;
    item(index: number): SpeechRecognitionResult;
    [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionResult {
    isFinal: boolean;
    length: number;
    item(index: number): SpeechRecognitionAlternative;
    [index: number]: SpeechRecognitionAlternative;
}

interface SpeechRecognitionAlternative {
    transcript: string;
    confidence: number;
}

interface SpeechRecognition extends EventTarget {
    continuous: boolean;
    interimResults: boolean;
    lang: string;
    maxAlternatives: number;
    start(): void;
    stop(): void;
    abort(): void;
    onresult: ((event: SpeechRecognitionEvent) => void) | null;
    onerror: ((event: Event & { error: string }) => void) | null;
    onend: (() => void) | null;
    onstart: (() => void) | null;
}

declare global {
    interface Window {
        SpeechRecognition: new () => SpeechRecognition;
        webkitSpeechRecognition: new () => SpeechRecognition;
    }
}

export interface UseSpeechRecognitionOptions {
    enabled: boolean;
    language?: string;
    onInterimResult?: (transcript: string) => void;
    onFinalResult?: (transcript: string) => void;
    onError?: (error: string) => void;
}

export interface UseSpeechRecognitionReturn {
    isSupported: boolean;
    isListening: boolean;
    interimTranscript: string;
    finalTranscript: string;
    start: () => void;
    stop: () => void;
}

export function useSpeechRecognition(options: UseSpeechRecognitionOptions): UseSpeechRecognitionReturn {
    const {
        enabled,
        language = 'en-US',
        onInterimResult,
        onFinalResult,
        onError,
    } = options;

    const [isSupported, setIsSupported] = useState(false);
    const [isListening, setIsListening] = useState(false);
    const [interimTranscript, setInterimTranscript] = useState('');
    const [finalTranscript, setFinalTranscript] = useState('');

    const recognitionRef = useRef<SpeechRecognition | null>(null);
    const isListeningRef = useRef(false);
    const enabledRef = useRef(enabled);

    // Keep enabledRef in sync
    useEffect(() => {
        enabledRef.current = enabled;
    }, [enabled]);

    // Store callbacks in refs to avoid recreating recognition
    const callbacksRef = useRef({ onInterimResult, onFinalResult, onError });
    useEffect(() => {
        callbacksRef.current = { onInterimResult, onFinalResult, onError };
    }, [onInterimResult, onFinalResult, onError]);

    // Check browser support
    useEffect(() => {
        const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
        setIsSupported(!!SpeechRecognitionAPI);
        console.log('[SpeechRecognition] Browser support:', !!SpeechRecognitionAPI);
    }, []);

    // Initialize recognition ONCE (only depends on isSupported and language)
    useEffect(() => {
        if (!isSupported) {
            console.log('[SpeechRecognition] Not supported, skipping init');
            return;
        }

        const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
        const recognition = new SpeechRecognitionAPI();

        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = language;
        recognition.maxAlternatives = 1;

        console.log('[SpeechRecognition] Initialized with lang:', language);

        recognition.onstart = () => {
            console.log('[SpeechRecognition] Started listening');
            setIsListening(true);
            isListeningRef.current = true;
        };

        recognition.onresult = (event: SpeechRecognitionEvent) => {
            let interim = '';
            let final = '';

            for (let i = event.resultIndex; i < event.results.length; i++) {
                const result = event.results[i];
                const transcript = result[0].transcript;

                if (result.isFinal) {
                    final += transcript;
                } else {
                    interim += transcript;
                }
            }

            if (interim) {
                setInterimTranscript(interim);
                callbacksRef.current.onInterimResult?.(interim);
                console.log('[SpeechRecognition] Interim:', interim);
            }

            if (final) {
                setFinalTranscript(prev => prev + final);
                setInterimTranscript('');
                callbacksRef.current.onFinalResult?.(final);
                console.log('[SpeechRecognition] Final:', final);
            }
        };

        recognition.onerror = (event) => {
            console.error('[SpeechRecognition] Error:', event.error);
            if (event.error !== 'no-speech' && event.error !== 'aborted') {
                callbacksRef.current.onError?.(event.error);
            }
        };

        recognition.onend = () => {
            console.log('[SpeechRecognition] Ended, enabled=', enabledRef.current);
            setIsListening(false);
            isListeningRef.current = false;

            // Auto-restart if still enabled
            if (enabledRef.current && recognitionRef.current) {
                setTimeout(() => {
                    if (enabledRef.current && recognitionRef.current && !isListeningRef.current) {
                        try {
                            console.log('[SpeechRecognition] Auto-restarting...');
                            recognitionRef.current.start();
                        } catch (e) {
                            console.warn('[SpeechRecognition] Auto-restart failed:', e);
                        }
                    }
                }, 100);
            }
        };

        recognitionRef.current = recognition;

        return () => {
            console.log('[SpeechRecognition] Cleanup - aborting recognition');
            if (recognitionRef.current) {
                try {
                    recognitionRef.current.abort();
                } catch (e) {
                    // Ignore
                }
                recognitionRef.current = null;
            }
        };
    }, [isSupported, language]); // ONLY recreate on language change, NOT on enabled change

    // Start/stop based on enabled (separate effect)
    useEffect(() => {
        if (!recognitionRef.current) {
            console.log('[SpeechRecognition] No recognition ref, skipping start/stop');
            return;
        }

        console.log('[SpeechRecognition] enabled changed to:', enabled, 'isListening:', isListeningRef.current);

        if (enabled && !isListeningRef.current) {
            try {
                setInterimTranscript('');
                setFinalTranscript('');
                console.log('[SpeechRecognition] Starting...');
                recognitionRef.current.start();
            } catch (e) {
                console.warn('[SpeechRecognition] Start error:', e);
            }
        } else if (!enabled && isListeningRef.current) {
            try {
                console.log('[SpeechRecognition] Stopping...');
                recognitionRef.current.stop();
            } catch (e) {
                console.warn('[SpeechRecognition] Stop error:', e);
            }
        }
    }, [enabled]);

    const start = useCallback(() => {
        if (recognitionRef.current && !isListeningRef.current) {
            try {
                setInterimTranscript('');
                setFinalTranscript('');
                recognitionRef.current.start();
            } catch (e) {
                console.warn('[SpeechRecognition] Manual start error:', e);
            }
        }
    }, []);

    const stop = useCallback(() => {
        if (recognitionRef.current && isListeningRef.current) {
            try {
                recognitionRef.current.stop();
            } catch (e) {
                console.warn('[SpeechRecognition] Manual stop error:', e);
            }
        }
    }, []);

    return {
        isSupported,
        isListening,
        interimTranscript,
        finalTranscript,
        start,
        stop,
    };
}
