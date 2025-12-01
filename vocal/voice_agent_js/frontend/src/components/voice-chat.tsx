'use client';

import React, { useState, useCallback, useRef, useEffect, startTransition } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Mic, MicOff, Loader2, Settings, Zap, AlertTriangle, RefreshCw, X, Volume2, VolumeX, Radio } from 'lucide-react';
import { useAudioRecorder } from '@/hooks/use-audio-recorder';
import { useVADRecorder } from '@/hooks/use-vad-recorder';
import { useSpeechRecognition } from '@/hooks/use-speech-recognition';

interface Message {
    id: string;
    role: 'user' | 'assistant' | 'error';
    content: string;
    isStreaming?: boolean;
    isInterim?: boolean;  // For real-time transcription preview
    errorType?: 'stt' | 'llm' | 'connection' | 'unknown';
    metrics?: {
        stt?: number;
        llm?: number;
        tts?: number;
        total?: number;
    };
}

interface VoiceChatProps {
    serverUrl?: string;
}

// Error messages mapping
const ERROR_MESSAGES: Record<string, { title: string; description: string; action?: string }> = {
    'Empty transcription': {
        title: 'Audio non riconosciuto',
        description: 'Non ho capito cosa hai detto. Prova a parlare più chiaramente.',
        action: 'Riprova'
    },
    'STT service unavailable': {
        title: 'Servizio di trascrizione non disponibile',
        description: 'Il servizio Whisper non è attivo. Verifica che Docker sia in esecuzione.',
        action: 'Controlla Docker'
    },
    'LLM service unavailable': {
        title: 'Servizio LLM non disponibile',
        description: 'Ollama non risponde. Verifica la connessione al server.',
        action: 'Riprova'
    },
    'Network error': {
        title: 'Errore di connessione',
        description: 'Impossibile connettersi al server. Verifica che il backend sia attivo.',
        action: 'Riconnetti'
    },
    'default': {
        title: 'Si è verificato un errore',
        description: 'Qualcosa è andato storto. Riprova tra qualche secondo.',
        action: 'Riprova'
    }
};

export function VoiceChat({ serverUrl = 'http://localhost:3000' }: VoiceChatProps) {
    const [messages, setMessages] = useState<Message[]>([]);
    const [isProcessing, setIsProcessing] = useState(false);
    const [currentUrl, setCurrentUrl] = useState(serverUrl);
    const [showSettings, setShowSettings] = useState(false);
    const [streamPhase, setStreamPhase] = useState<'idle' | 'stt' | 'llm' | 'tts'>('idle');
    const [serverStatus, setServerStatus] = useState<'checking' | 'online' | 'offline'>('checking');
    const [ttsEnabled, setTtsEnabled] = useState(true);
    const [isPlayingAudio, setIsPlayingAudio] = useState(false);
    const [vadMode, setVadMode] = useState(false); // VAD-only mode (no push-to-talk)
    const [interimTranscript, setInterimTranscript] = useState(''); // Real-time transcription
    const [latencyMetrics, setLatencyMetrics] = useState({
        stt: 0,
        llm: 0,
        tts: 0,
        total: 0,
    });
    // Web Speech API error state
    const [speechError, setSpeechError] = useState<string | null>(null);

    const messagesEndRef = useRef<HTMLDivElement>(null);
    const abortControllerRef = useRef<AbortController | null>(null);
    const audioQueueRef = useRef<{ audio: string; format: string }[]>([]);
    const isPlayingRef = useRef(false);
    const audioContextRef = useRef<AudioContext | null>(null);
    const currentAudioSourceRef = useRef<AudioBufferSourceNode | null>(null);

    // Parse error and return user-friendly message
    const parseError = (error: string): { title: string; description: string; action?: string } => {
        for (const [key, value] of Object.entries(ERROR_MESSAGES)) {
            if (error.toLowerCase().includes(key.toLowerCase())) {
                return value;
            }
        }
        return ERROR_MESSAGES['default'];
    };

    // Add error message to chat
    const addErrorMessage = useCallback((errorText: string, errorType: 'stt' | 'llm' | 'connection' | 'unknown' = 'unknown') => {
        const errorInfo = parseError(errorText);
        setMessages(prev => [...prev, {
            id: Date.now().toString(),
            role: 'error',
            content: errorInfo.title,
            errorType,
        }]);
    }, []);

    // Check server health
    const checkServerHealth = useCallback(async () => {
        setServerStatus('checking');
        try {
            const response = await fetch(`${currentUrl}/health`, {
                signal: AbortSignal.timeout(3000)
            });
            if (response.ok) {
                setServerStatus('online');
                return true;
            }
            setServerStatus('offline');
            return false;
        } catch {
            setServerStatus('offline');
            return false;
        }
    }, [currentUrl]);

    // Initialize AudioContext on first interaction
    const getAudioContext = useCallback(() => {
        if (!audioContextRef.current) {
            audioContextRef.current = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
        }
        // Resume if suspended (required by some browsers)
        if (audioContextRef.current.state === 'suspended') {
            audioContextRef.current.resume();
        }
        return audioContextRef.current;
    }, []);

    // Play audio from base64 encoded data
    const playAudioBase64 = useCallback(async (base64Audio: string, format: string = 'wav'): Promise<void> => {
        if (!ttsEnabled) return;

        return new Promise((resolve, reject) => {
            try {
                const audioContext = getAudioContext();

                // Decode base64 to ArrayBuffer
                const binaryString = atob(base64Audio);
                const bytes = new Uint8Array(binaryString.length);
                for (let i = 0; i < binaryString.length; i++) {
                    bytes[i] = binaryString.charCodeAt(i);
                }

                // Decode audio data
                audioContext.decodeAudioData(
                    bytes.buffer,
                    (audioBuffer) => {
                        const source = audioContext.createBufferSource();
                        source.buffer = audioBuffer;
                        source.connect(audioContext.destination);

                        // Store reference for interruption
                        currentAudioSourceRef.current = source;

                        source.onended = () => {
                            currentAudioSourceRef.current = null;
                            resolve();
                        };

                        source.start(0);
                    },
                    (error) => {
                        console.error('[Audio] Decode error:', error);
                        reject(error);
                    }
                );
            } catch (error) {
                console.error('[Audio] Playback error:', error);
                reject(error);
            }
        });
    }, [ttsEnabled, getAudioContext]);

    // Interrupt current audio playback and clear queue
    const interruptAudio = useCallback(() => {
        // Stop current audio source
        if (currentAudioSourceRef.current) {
            try {
                currentAudioSourceRef.current.stop();
                currentAudioSourceRef.current = null;
            } catch (e) {
                // Already stopped
            }
        }
        // Clear audio queue
        audioQueueRef.current = [];
        isPlayingRef.current = false;
        setIsPlayingAudio(false);
        console.log('[Audio] Interrupted playback');
    }, []);

    // Process audio queue sequentially
    const processAudioQueue = useCallback(async () => {
        if (isPlayingRef.current || audioQueueRef.current.length === 0) {
            return;
        }

        isPlayingRef.current = true;
        setIsPlayingAudio(true);

        while (audioQueueRef.current.length > 0) {
            const item = audioQueueRef.current.shift();
            if (item) {
                try {
                    await playAudioBase64(item.audio, item.format);
                } catch (error) {
                    console.error('[Audio Queue] Playback failed:', error);
                }
            }
        }

        isPlayingRef.current = false;
        setIsPlayingAudio(false);
    }, [playAudioBase64]);

    // Queue audio for playback
    const queueAudio = useCallback((audio: string, format: string = 'wav') => {
        audioQueueRef.current.push({ audio, format });
        processAudioQueue();
    }, [processAudioQueue]);

    // SSE Streaming handler
    const handleStreamingVoice = useCallback(async (wavBlob: Blob) => {
        // Check server first
        if (serverStatus === 'offline') {
            const isOnline = await checkServerHealth();
            if (!isOnline) {
                addErrorMessage('Network error', 'connection');
                return;
            }
        }

        setIsProcessing(true);
        setStreamPhase('stt');

        // Cancel any previous stream
        abortControllerRef.current?.abort();
        abortControllerRef.current = new AbortController();

        try {
            const response = await fetch(`${currentUrl}/voice/stream`, {
                method: 'POST',
                headers: { 'Content-Type': 'audio/wav' },
                body: wavBlob,
                signal: abortControllerRef.current.signal,
            });

            if (!response.ok) {
                if (response.status === 503) {
                    addErrorMessage('STT service unavailable', 'stt');
                } else {
                    addErrorMessage(`HTTP ${response.status}`, 'connection');
                }
                return;
            }

            const reader = response.body?.getReader();
            if (!reader) {
                addErrorMessage('No response body', 'connection');
                return;
            }

            const decoder = new TextDecoder();
            let buffer = '';
            let fullResponse = '';
            let assistantMsgId = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                const chunk = decoder.decode(value, { stream: true });
                console.log('[SSE] Raw chunk:', chunk);
                buffer += chunk;
                const lines = buffer.split('\n\n');
                buffer = lines.pop() || '';

                for (const eventBlock of lines) {
                    console.log('[SSE] Event block:', eventBlock);
                    // Match SSE format: "event: type\ndata: {...}"
                    const eventLines = eventBlock.split('\n');
                    if (eventLines.length < 2) continue;

                    const eventLine = eventLines[0];
                    const dataLine = eventLines.slice(1).join('\n');

                    const eventTypeMatch = eventLine.match(/^event:\s*(\w+)/);
                    const dataMatch = dataLine.match(/^data:\s*(.+)/);

                    if (!eventTypeMatch || !dataMatch) continue;

                    const eventType = eventTypeMatch[1];
                    const eventData = dataMatch[1];

                    try {
                        const data = JSON.parse(eventData);
                        console.log(`[SSE] Event: ${eventType}`, data);

                        switch (eventType) {
                            case 'status':
                                setStreamPhase(data.phase as 'stt' | 'llm' | 'tts');
                                break;

                            case 'transcription':
                                // Add user message immediately with flushSync for immediate render
                                console.log('[SSE] Adding user message:', data.text);
                                flushSync(() => {
                                    // Clear interim transcript now that we have the final one
                                    setInterimTranscript('');
                                    setMessages(prev => [...prev, {
                                        id: Date.now().toString(),
                                        role: 'user',
                                        content: data.text,
                                        metrics: { stt: data.latency },
                                    }]);
                                });
                                setLatencyMetrics(prev => ({ ...prev, stt: data.latency }));
                                break;

                            case 'llm_ttft':
                                setLatencyMetrics(prev => ({
                                    ...prev,
                                    llm: data.ttft,
                                    total: prev.stt + data.ttft
                                }));
                                // Create streaming assistant message
                                assistantMsgId = (Date.now() + 1).toString();
                                setMessages(prev => [...prev, {
                                    id: assistantMsgId,
                                    role: 'assistant',
                                    content: '',
                                    isStreaming: true,
                                }]);
                                break;

                            case 'token':
                                fullResponse += data.text;
                                // Force synchronous update for real-time streaming appearance
                                flushSync(() => {
                                    setMessages(prev => prev.map(msg =>
                                        msg.id === assistantMsgId
                                            ? { ...msg, content: fullResponse }
                                            : msg
                                    ));
                                });
                                break;

                            case 'complete':
                                // Finalize the message with metrics
                                setMessages(prev => prev.map(msg =>
                                    msg.id === assistantMsgId
                                        ? {
                                            ...msg,
                                            content: data.response,
                                            isStreaming: false,
                                            metrics: {
                                                stt: data.metrics.sttLatency,
                                                llm: data.metrics.llmTTFT,
                                                total: data.metrics.totalTTFT,
                                            }
                                        }
                                        : msg
                                ));
                                setLatencyMetrics({
                                    stt: data.metrics.sttLatency,
                                    llm: data.metrics.llmTTFT,
                                    tts: 0,
                                    total: data.metrics.totalTTFT,

                                });
                                break;

                            case 'error':
                                // Handle specific errors from server
                                if (data.phase === 'stt') {
                                    addErrorMessage(data.message || 'Empty transcription', 'stt');
                                } else if (data.phase === 'llm') {
                                    addErrorMessage(data.message || 'LLM service unavailable', 'llm');
                                } else {
                                    addErrorMessage(data.message, 'unknown');
                                }
                                break;

                            case 'audio':
                                // Queue TTS audio for playback
                                if (data.audio && ttsEnabled) {
                                    console.log(`[TTS] Received audio (${data.latency}ms) for: "${data.sentence?.substring(0, 30)}..."`);
                                    setStreamPhase('tts');
                                    setLatencyMetrics(prev => ({ ...prev, tts: data.latency }));
                                    queueAudio(data.audio, data.format || 'wav');
                                }
                                break;

                            case 'tts_error':
                                console.warn('[TTS Error]', data.message);
                                break;

                            case 'done':
                                setStreamPhase('idle');
                                break;
                        }
                    } catch (e) {
                        console.warn('[SSE Parse Error]', e);
                    }
                }
            }
        } catch (error) {
            if ((error as Error).name !== 'AbortError') {
                console.error('[Stream Error]', error);
                const errorMsg = (error as Error).message;
                if (errorMsg.includes('fetch') || errorMsg.includes('network')) {
                    addErrorMessage('Network error', 'connection');
                    setServerStatus('offline');
                } else {
                    addErrorMessage(errorMsg, 'unknown');
                }
            }
        } finally {
            setIsProcessing(false);
            setStreamPhase('idle');
        }
    }, [currentUrl, serverStatus, checkServerHealth, addErrorMessage, ttsEnabled, queueAudio]);

    // Audio recording (push-to-talk mode)
    const { isRecording, startRecording, stopRecording, audioLevel } = useAudioRecorder({
        onAudioReady: handleStreamingVoice,
        onError: (error) => {
            console.error('Recording error:', error);
            addErrorMessage('Errore microfono: ' + error.message, 'unknown');
            setIsProcessing(false);
        },
    });

    // VAD recording (voice-activity-detection mode)
    // Enabled anche durante isProcessing per permettere interruzioni
    const { isListening, isSpeaking, audioLevel: vadAudioLevel } = useVADRecorder({
        enabled: vadMode,  // Sempre attivo in VAD mode per permettere interruzioni
        onSpeechStart: () => {
            console.log('[VoiceChat] VAD: Speech started - interrupting...');
            // Interrupt any playing audio immediately
            interruptAudio();
            // Abort any ongoing stream request
            abortControllerRef.current?.abort();
            abortControllerRef.current = new AbortController();
        },
        onSpeechEnd: (wavBlob) => {
            console.log('[VoiceChat] VAD: Speech ended, processing...');
            handleStreamingVoice(wavBlob);
        },
        onError: (error) => {
            console.error('VAD error:', error);
            addErrorMessage('Errore VAD: ' + error.message, 'unknown');
        },
    });

    // Web Speech API for real-time transcription preview
    const {
        interimTranscript: speechInterim,
        isListening: isSpeechListening,
        isSupported: isSpeechSupported,
        start: startSpeechRecognition,
        stop: stopSpeechRecognition,
    } = useSpeechRecognition({
        enabled: vadMode && isSpeaking && !speechError,
        language: 'it-IT',
        onInterimResult: (interim: string) => {
            console.log('[VoiceChat] Speech interim:', interim);
            setInterimTranscript(interim);
        },
        onFinalResult: (final: string) => {
            console.log('[VoiceChat] Speech final:', final);
            setInterimTranscript(final);
        },
        onError: (error: string) => {
            console.warn('[VoiceChat] Speech recognition error:', error);
            if (error.toLowerCase().includes('network')) {
                setSpeechError('Web Speech API non disponibile (errore di rete)');
                setInterimTranscript('');
            }
        },
    });

    // Update interimTranscript when speechInterim changes
    useEffect(() => {
        if (speechError) {
            setInterimTranscript('');
            return;
        }
        if (speechInterim) {
            setInterimTranscript(speechInterim);
        }
    }, [speechInterim, speechError]);

    // Use appropriate audio level based on mode
    const currentAudioLevel = vadMode ? vadAudioLevel : audioLevel;

    const handleMicClick = useCallback(async () => {
        if (vadMode) {
            // In VAD mode, button is just a visual indicator
            return;
        }
        if (isRecording) {
            await stopRecording();
        } else {
            // Interrupt any playing audio when user starts speaking
            interruptAudio();
            // Abort any ongoing stream request
            abortControllerRef.current?.abort();
            await startRecording();
        }
    }, [vadMode, isRecording, startRecording, stopRecording, interruptAudio]);

    // Dismiss error message
    const dismissError = useCallback((msgId: string) => {
        setMessages(prev => prev.filter(m => m.id !== msgId));
    }, []);

    // Retry after error
    const handleRetry = useCallback(() => {
        checkServerHealth();
    }, [checkServerHealth]);

    // Auto-scroll messages
    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages]);

    // Check server health on mount and URL change
    useEffect(() => {
        checkServerHealth();

        // Load initial metrics
        fetch(`${currentUrl}/metrics`)
            .then(res => res.json())
            .then(data => {
                if (data.averages) {
                    setLatencyMetrics({
                        stt: Math.round(data.averages.avgSTT || 0),
                        llm: Math.round(data.averages.avgLLM || 0),
                        tts: Math.round(data.averages.avgTTS || 0),
                        total: Math.round(data.averages.avgTTFT || 0),
                    });
                }
            })
            .catch(() => { });
    }, [currentUrl, checkServerHealth]);

    return (
        <div className="flex flex-col h-screen bg-linear-to-br from-slate-900 via-purple-900 to-slate-900">
            {/* Header */}
            <header className="flex items-center justify-between p-4 border-b border-white/10">
                <div className="flex items-center gap-3">
                    <h1 className="text-xl font-bold text-white">🎙️ Voice Agent</h1>

                    {/* Server Status */}
                    <Badge
                        variant={serverStatus === 'online' ? 'default' : 'destructive'}
                        className="gap-1"
                    >
                        <span className={`w-2 h-2 rounded-full ${serverStatus === 'online' ? 'bg-green-400' :
                            serverStatus === 'checking' ? 'bg-yellow-400 animate-pulse' :
                                'bg-red-400'
                            }`} />
                        {serverStatus === 'online' ? 'Online' :
                            serverStatus === 'checking' ? 'Connessione...' :
                                'Offline'}
                    </Badge>

                    {/* Stream Phase */}
                    {streamPhase !== 'idle' && (
                        <Badge variant="secondary" className="gap-1 animate-pulse">
                            <Zap className="w-3 h-3" />
                            {streamPhase === 'stt' ? 'Trascrizione...' :
                                streamPhase === 'llm' ? 'Generazione...' :
                                    streamPhase === 'tts' ? 'Sintesi...' : ''}
                        </Badge>
                    )}
                </div>

                <div className="flex items-center gap-2">
                    {serverStatus === 'offline' && (
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={handleRetry}
                            className="text-white/70 hover:text-white gap-1"
                        >
                            <RefreshCw className="w-4 h-4" />
                            Riconnetti
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setShowSettings(!showSettings)}
                        className="text-white/70 hover:text-white"
                    >
                        <Settings className="w-5 h-5" />
                    </Button>
                </div>
            </header>

            {/* Settings Panel */}
            {showSettings && (
                <div className="p-4 bg-black/30 border-b border-white/10">
                    <div className="flex gap-2 max-w-xl mx-auto mb-3">
                        <input
                            type="text"
                            value={currentUrl}
                            onChange={(e) => setCurrentUrl(e.target.value)}
                            className="flex-1 px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-white placeholder-white/50"
                            placeholder="Server URL"
                        />
                        <Button onClick={checkServerHealth} variant="secondary">
                            Test
                        </Button>
                    </div>
                    <div className="flex items-center justify-center gap-3 flex-wrap">
                        <Button
                            variant={ttsEnabled ? "default" : "outline"}
                            size="sm"
                            onClick={() => setTtsEnabled(!ttsEnabled)}
                            className={`gap-2 ${ttsEnabled ? 'bg-purple-600 hover:bg-purple-700' : ''}`}
                        >
                            {ttsEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                            {ttsEnabled ? 'Audio ON' : 'Audio OFF'}
                        </Button>
                        <Button
                            variant={vadMode ? "default" : "outline"}
                            size="sm"
                            onClick={() => setVadMode(!vadMode)}
                            className={`gap-2 ${vadMode ? 'bg-green-600 hover:bg-green-700' : ''}`}
                        >
                            <Radio className="w-4 h-4" />
                            {vadMode ? 'VAD Mode' : 'Push-to-Talk'}
                        </Button>
                        {isPlayingAudio && (
                            <Badge variant="secondary" className="bg-green-500/20 text-green-400 border-green-500/30">
                                🔊 Riproduzione...
                            </Badge>
                        )}
                    </div>
                    {vadMode && (
                        <p className="text-center text-white/60 text-xs mt-2">
                            🎙️ Parla liberamente - il sistema rileva automaticamente quando inizi e finisci di parlare
                        </p>
                    )}
                </div>
            )}

            {/* Metrics Bar */}
            <div className="flex justify-center gap-6 p-3 bg-black/20">
                <MetricBadge label="TTFT" value={latencyMetrics.total} unit="ms" highlight />
                <MetricBadge label="STT" value={latencyMetrics.stt} unit="ms" />
                <MetricBadge label="LLM" value={latencyMetrics.llm} unit="ms" />
                <MetricBadge label="TTS" value={latencyMetrics.tts} unit="ms" />
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {/* Server Offline Banner */}
                {serverStatus === 'offline' && messages.length === 0 && (
                    <div className="bg-red-500/20 border border-red-500/30 rounded-lg p-4 text-center">
                        <AlertTriangle className="w-8 h-8 text-red-400 mx-auto mb-2" />
                        <h3 className="text-white font-medium">Server non raggiungibile</h3>
                        <p className="text-white/70 text-sm mt-1">
                            Verifica che il backend sia in esecuzione su <code className="bg-black/30 px-1 rounded">{currentUrl}</code>
                        </p>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={handleRetry}
                            className="mt-3 gap-1"
                        >
                            <RefreshCw className="w-4 h-4" />
                            Riprova
                        </Button>
                    </div>
                )}

                {messages.length === 0 && serverStatus === 'online' && (
                    <div className="text-center text-white/50 mt-8">
                        <p className="text-lg mb-2">🎤 Premi il microfono e parla</p>
                        <p className="text-sm">Streaming real-time attivo</p>
                        <p className="text-xs mt-2 text-white/30">
                            La risposta apparirà in tempo reale mentre viene generata
                        </p>
                    </div>
                )}

                {messages.map((msg) => (
                    msg.role === 'error' ? (
                        <ErrorBubble
                            key={msg.id}
                            message={msg}
                            onDismiss={() => dismissError(msg.id)}
                            onRetry={handleRetry}
                        />
                    ) : (
                        <MessageBubble key={msg.id} message={msg} />
                    )
                ))}

                {isProcessing && messages.length === 0 && (
                    <div className="flex items-center gap-2 text-white/70">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>
                            {streamPhase === 'stt' ? 'Trascrivendo audio...' :
                                streamPhase === 'llm' ? 'Generando risposta...' :
                                    'Elaborazione...'}
                        </span>
                    </div>
                )}

                <div ref={messagesEndRef} />
            </div>

            {/* Voice Controls */}
            <div className="p-6 bg-black/30 border-t border-white/10">
                <div className="flex flex-col items-center gap-4">
                    {/* Audio Level Indicator */}
                    <div className="w-48 h-2 bg-white/10 rounded-full overflow-hidden">
                        <div
                            className={`h-full transition-all duration-100 ${isSpeaking || isRecording
                                ? 'bg-linear-to-r from-red-500 to-orange-400'
                                : 'bg-linear-to-r from-green-500 to-emerald-400'
                                }`}
                            style={{ width: `${currentAudioLevel}%` }}
                        />
                    </div>

                    {/* VAD Status */}
                    {vadMode && isListening && (
                        <div className="flex items-center gap-2 text-sm">
                            <span className={`w-2 h-2 rounded-full ${isSpeaking ? 'bg-red-500 animate-pulse' : 'bg-green-500'}`} />
                            <span className="text-white/70">
                                {isSpeaking ? '🎙️ Parlando...' : '👂 In ascolto...'}
                            </span>
                        </div>
                    )}

                    {/* Real-time Transcription Preview */}
                    {(vadMode && isSpeaking) && (
                        <div className="max-w-md px-4 py-2 bg-white/10 rounded-lg border border-white/20">
                            {speechError ? (
                                <p className="text-yellow-400/80 text-xs text-center">
                                    ⚠️ {speechError}<br />
                                    <span className="text-white/60">La trascrizione in tempo reale non è disponibile. Verrà usato solo Whisper.</span>
                                </p>
                            ) : (
                                <p className="text-white/80 text-sm italic text-center">
                                    {interimTranscript ? (
                                        <>&ldquo;{interimTranscript}&rdquo;</>
                                    ) : (
                                        <span className="animate-pulse">🎙️ Ascoltando...</span>
                                    )}
                                </p>
                            )}
                            {!isSpeechSupported && !speechError && (
                                <p className="text-yellow-400/60 text-xs text-center mt-1">
                                    ⚠️ Web Speech API non supportata
                                </p>
                            )}
                        </div>
                    )}

                    {/* Mic Button */}
                    <Button
                        size="lg"
                        onClick={handleMicClick}
                        disabled={isProcessing || serverStatus === 'offline' || (vadMode && !isSpeaking)}
                        className={`
                            w-20 h-20 rounded-full transition-all duration-300 shadow-lg
                            ${vadMode && isSpeaking
                                ? 'bg-red-500 animate-pulse shadow-red-500/50'
                                : vadMode && isListening
                                    ? 'bg-green-600 shadow-green-500/30'
                                    : isRecording
                                        ? 'bg-red-500 hover:bg-red-600 animate-pulse shadow-red-500/50'
                                        : serverStatus === 'offline'
                                            ? 'bg-gray-600 cursor-not-allowed'
                                            : 'bg-linear-to-br from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 shadow-purple-500/30'}
                            ${isProcessing ? 'opacity-50 cursor-not-allowed' : ''}
                        `}
                    >
                        {isProcessing ? (
                            <Loader2 className="w-8 h-8 animate-spin" />
                        ) : vadMode && isListening ? (
                            isSpeaking ? <Radio className="w-8 h-8 animate-pulse" /> : <Radio className="w-8 h-8" />
                        ) : isRecording ? (
                            <MicOff className="w-8 h-8" />
                        ) : serverStatus === 'offline' ? (
                            <AlertTriangle className="w-8 h-8" />
                        ) : (
                            <Mic className="w-8 h-8" />
                        )}
                    </Button>

                    <p className="text-white/50 text-sm">
                        {serverStatus === 'offline'
                            ? '⚠️ Server offline'
                            : isProcessing
                                ? streamPhase === 'stt' ? '🎯 Trascrivendo...'
                                    : streamPhase === 'llm' ? '💭 Generando...'
                                        : '⚡ Elaborazione...'
                                : vadMode
                                    ? isListening
                                        ? isSpeaking ? '🔴 Parlando...' : '👂 In ascolto (VAD)'
                                        : '📴 VAD disattivato'
                                    : isRecording
                                        ? '🔴 Clicca per fermare'
                                        : '🎤 Clicca per parlare'}
                    </p>
                </div>
            </div>
        </div>
    );
}

// Helper Components
function MetricBadge({ label, value, unit, highlight }: { label: string; value: number; unit: string; highlight?: boolean }) {
    const getColor = (v: number) => {
        if (v === 0) return 'text-white/50';
        if (v < 200) return 'text-green-400';
        if (v < 500) return 'text-yellow-400';
        return 'text-red-400';
    };

    return (
        <div className={`text-center ${highlight ? 'px-3 py-1 rounded-lg bg-white/5' : ''}`}>
            <div className={`text-lg font-bold ${getColor(value)}`}>
                {value > 0 ? value : '--'}
                {value > 0 && <span className="text-xs ml-0.5">{unit}</span>}
            </div>
            <div className="text-xs text-white/50">{label}</div>
        </div>
    );
}

function MessageBubble({ message }: { message: Message }) {
    const isUser = message.role === 'user';

    return (
        <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
            <Card className={`
                max-w-[80%] 
                ${isUser
                    ? 'bg-linear-to-br from-purple-600 to-indigo-600 border-0'
                    : 'bg-white/10 border-white/10'}
                ${message.isStreaming ? 'animate-pulse' : ''}
            `}>
                <CardContent className="p-3">
                    <p className="text-white whitespace-pre-wrap">
                        {message.content}
                        {message.isStreaming && <span className="inline-block w-2 h-4 ml-1 bg-white/50 animate-pulse" />}
                    </p>

                    {message.metrics && !message.isStreaming && (
                        <div className="flex gap-3 mt-2 text-xs text-white/50">
                            {message.metrics.total !== undefined && message.metrics.total > 0 && (
                                <span className="text-green-400/70">⚡ TTFT: {message.metrics.total}ms</span>
                            )}
                            {message.metrics.stt !== undefined && message.metrics.stt > 0 && (
                                <span>STT: {message.metrics.stt}ms</span>
                            )}
                            {message.metrics.llm !== undefined && message.metrics.llm > 0 && (
                                <span>LLM: {message.metrics.llm}ms</span>
                            )}
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}

function ErrorBubble({ message, onDismiss, onRetry }: { message: Message; onDismiss: () => void; onRetry: () => void }) {
    const getErrorIcon = () => {
        switch (message.errorType) {
            case 'stt': return '🎤';
            case 'llm': return '🧠';
            case 'connection': return '🔌';
            default: return '⚠️';
        }
    };

    return (
        <div className="flex justify-start">
            <Card className="max-w-[80%] bg-red-500/10 border-red-500/30">
                <CardContent className="p-3">
                    <div className="flex items-start gap-2">
                        <span className="text-lg">{getErrorIcon()}</span>
                        <div className="flex-1">
                            <p className="text-red-300 font-medium">{message.content}</p>
                            <p className="text-white/50 text-sm mt-1">
                                {message.errorType === 'stt' && 'Prova a parlare più chiaramente o avvicinati al microfono.'}
                                {message.errorType === 'llm' && 'Il modello LLM non risponde. Verifica Ollama.'}
                                {message.errorType === 'connection' && 'Verifica che il server sia attivo.'}
                                {message.errorType === 'unknown' && 'Riprova tra qualche secondo.'}
                            </p>
                        </div>
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={onDismiss}
                            className="text-white/50 hover:text-white h-6 w-6"
                        >
                            <X className="w-4 h-4" />
                        </Button>
                    </div>

                    {(message.errorType === 'connection' || message.errorType === 'stt') && (
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={message.errorType === 'connection' ? onRetry : onDismiss}
                            className="mt-2 text-xs"
                        >
                            <RefreshCw className="w-3 h-3 mr-1" />
                            {message.errorType === 'connection' ? 'Riconnetti' : 'Riprova'}
                        </Button>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
