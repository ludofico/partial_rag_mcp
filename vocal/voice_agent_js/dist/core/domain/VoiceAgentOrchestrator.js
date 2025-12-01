"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VoiceAgentOrchestrator = void 0;
const events_1 = require("events");
/**
 * Voice Agent Orchestrator
 * Coordinates STT → LLM → TTS pipeline with focus on minimizing latency
 * Target: < 500ms Time to First Token
 */
class VoiceAgentOrchestrator extends events_1.EventEmitter {
    sttService;
    llmService;
    ttsService;
    isProcessing = false;
    abortController = null;
    conversationHistory = [];
    vadService = null;
    constructor(sttService, llmService, ttsService, vadService) {
        super();
        this.sttService = sttService;
        this.llmService = llmService;
        this.ttsService = ttsService;
        this.vadService = vadService || null;
        this.setupEventHandlers();
    }
    setupEventHandlers() {
        // Handle interruptions via VAD
        if (this.vadService) {
            this.vadService.on('speech_start', (event) => {
                if (this.isProcessing) {
                    this.handleInterruption();
                }
            });
        }
    }
    /**
     * Handle user interruption - cancel current response
     */
    handleInterruption() {
        console.log('[Orchestrator] Interruption detected, canceling current response');
        this.abortController?.abort();
        this.emit('interruption');
    }
    /**
     * Set system prompt for the conversation
     */
    setSystemPrompt(prompt) {
        this.llmService.configure({ systemPrompt: prompt });
    }
    /**
     * Clear conversation history
     */
    clearHistory() {
        this.conversationHistory = [];
        this.emit('history_cleared');
    }
    /**
     * Main pipeline: Process audio stream and yield audio response
     * Optimized for minimum Time to First Token (TTFT)
     */
    async *processAudioStream(audioStream) {
        this.abortController = new AbortController();
        const signal = this.abortController.signal;
        // Timing metrics
        const startTime = performance.now();
        let sttEndTime = 0;
        let llmFirstTokenTime = 0;
        let ttsFirstChunkTime = 0;
        try {
            // ═══════════════════════════════════════════════════════════════
            // STAGE 1: STT - Convert audio to text (streaming)
            // Target: < 100ms
            // ═══════════════════════════════════════════════════════════════
            let transcription = '';
            for await (const text of this.sttService.transcribeStream(audioStream)) {
                if (signal.aborted)
                    return;
                transcription += text;
                this.emit('partial_transcription', text);
            }
            sttEndTime = performance.now();
            const sttLatency = sttEndTime - startTime;
            console.log(`[STT] Latency: ${sttLatency.toFixed(0)}ms`);
            if (!transcription.trim()) {
                console.log('[Orchestrator] Empty transcription, skipping');
                return;
            }
            this.emit('transcription', transcription);
            this.conversationHistory.push({ role: 'user', content: transcription });
            // ═══════════════════════════════════════════════════════════════
            // STAGE 2: LLM - Generate response (streaming)
            // Target: < 300ms TTFT
            // ═══════════════════════════════════════════════════════════════
            this.isProcessing = true;
            let isFirstToken = true;
            let responseText = '';
            let currentSentence = '';
            const llmStream = this.llmService.generateStream(this.conversationHistory, {
                signal,
                onFirstToken: (latency) => {
                    llmFirstTokenTime = performance.now();
                    console.log(`[LLM] TTFT: ${latency.toFixed(0)}ms`);
                }
            });
            // ═══════════════════════════════════════════════════════════════
            // STAGE 3: TTS - Convert response to audio (streaming)
            // Target: < 100ms to first audio chunk
            // Stream at sentence boundaries for natural speech
            // ═══════════════════════════════════════════════════════════════
            for await (const token of llmStream) {
                if (signal.aborted)
                    return;
                if (isFirstToken) {
                    if (llmFirstTokenTime === 0) {
                        llmFirstTokenTime = performance.now();
                    }
                    isFirstToken = false;
                }
                responseText += token;
                currentSentence += token;
                this.emit('response_token', token);
                // Stream TTS at sentence boundaries for natural speech rhythm
                if (this.isSentenceEnd(currentSentence)) {
                    const sentence = currentSentence.trim();
                    currentSentence = '';
                    if (!sentence)
                        continue;
                    // Stream TTS chunks for this sentence
                    for await (const audioChunk of this.ttsService.synthesizeStream(sentence, {
                        signal,
                        onFirstChunk: (latency) => {
                            if (ttsFirstChunkTime === 0) {
                                ttsFirstChunkTime = performance.now();
                                const totalTTFT = ttsFirstChunkTime - startTime;
                                console.log(`[TTS] Time to first chunk: ${latency.toFixed(0)}ms`);
                                console.log(`[Total] TTFT: ${totalTTFT.toFixed(0)}ms`);
                                // Emit metrics
                                const metrics = {
                                    sttLatency,
                                    llmTTFT: llmFirstTokenTime - sttEndTime,
                                    ttsLatency: latency,
                                    totalTTFT,
                                    timestamp: Date.now()
                                };
                                this.emit('latency_metrics', metrics);
                            }
                        }
                    })) {
                        if (signal.aborted)
                            return;
                        yield audioChunk;
                    }
                }
            }
            // Process any remaining text
            if (currentSentence.trim()) {
                for await (const audioChunk of this.ttsService.synthesizeStream(currentSentence.trim(), { signal })) {
                    if (signal.aborted)
                        return;
                    yield audioChunk;
                }
            }
            // Update conversation history
            this.conversationHistory.push({ role: 'assistant', content: responseText });
            this.emit('response_complete', responseText);
        }
        catch (error) {
            if (error.name !== 'AbortError') {
                console.error('[Orchestrator] Pipeline error:', error);
                this.emit('error', error);
            }
        }
        finally {
            this.isProcessing = false;
            this.abortController = null;
        }
    }
    /**
     * Alternative: Handle session with event-based flow
     * Compatible with original interface
     */
    async handleSession(audioInputStream) {
        return this.processAudioStream(audioInputStream);
    }
    /**
     * Check if text ends with sentence boundary
     */
    isSentenceEnd(text) {
        // Match sentence endings: . ! ? followed by space or end
        // Also chunk after 80 chars for long sentences
        return /[.!?]\s*$/.test(text) || text.length > 80;
    }
    /**
     * Get current conversation history
     */
    getHistory() {
        return [...this.conversationHistory];
    }
    /**
     * Check if currently processing
     */
    isActive() {
        return this.isProcessing;
    }
    /**
     * Cancel current processing
     */
    cancel() {
        this.abortController?.abort();
    }
}
exports.VoiceAgentOrchestrator = VoiceAgentOrchestrator;
