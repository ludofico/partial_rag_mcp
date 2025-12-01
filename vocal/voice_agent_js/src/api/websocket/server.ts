// Load environment variables
import 'dotenv/config';

import Fastify, { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import cors from '@fastify/cors';
import { EventEmitter } from 'events';
import * as path from 'path';
import { VoiceAgentOrchestrator, LatencyMetrics } from '../../core/domain/VoiceAgentOrchestrator';
import { ISTTService, STTConfig, STTEvent } from '../../core/interfaces/ISTTService';
import { ILLMService, LLMConfig, LLMMessage, LLMStreamOptions, LLMUsage } from '../../core/interfaces/ILLMService';
import { ITTSService, TTSConfig, TTSVoice, TTSStreamOptions } from '../../core/interfaces/ITTSService';
import { SupertonicTTSService } from '../../infrastructure/tts/SupertonicTTSService';
import { BartenderAgentLLMService } from '../../infrastructure/llm/BartenderAgentLLMService';

// New domain modules
import { ConversationManager } from '../../core/domain/ConversationManager';
import { InventorySync, getInventorySync } from '../../core/domain/InventorySync';
import { StreamingTTSProcessor } from '../../core/domain/StreamingTTSProcessor';
import { VoiceActivityDetector } from '../../core/domain/VoiceActivityDetector';
import { AudioPreprocessor } from '../../core/domain/AudioPreprocessor';
import { SentimentAnalyzer } from '../../core/domain/SentimentAnalyzer';
import { GraphRAGService, getGraphRAGService } from '../../core/domain/GraphRAGService';

// ═══════════════════════════════════════════════════════════════════════════
// Configuration from environment
// ═══════════════════════════════════════════════════════════════════════════
const config = {
    port: parseInt(process.env.PORT || '3000'),
    // LLM Config
    llmProvider: process.env.LLM_PROVIDER || 'ollama', // 'ollama' | 'bartender'
    ollamaUrl: process.env.OLLAMA_API_URL || 'http://localhost:11434',
    ollamaModel: process.env.OLLAMA_MODEL || 'llama3.2:3b',
    bartenderAgentUrl: process.env.BARTENDER_AGENT_URL || 'http://localhost:4000',
    groqApiKey: process.env.GROQ_API_KEY,
    // Voice Services - can be local or remote GPU server
    // Set GPU_SERVER_URL to use remote GPU server for STT+TTS
    gpuServerUrl: process.env.GPU_SERVER_URL || '', // e.g., 'http://192.168.1.238:8080'
    // Fallback to local services if GPU_SERVER_URL not set
    whisperUrl: process.env.WHISPER_API_URL || 'http://localhost:9000',
    supertonicAssetsPath: process.env.SUPERTONIC_ASSETS_PATH || path.join(process.cwd(), 'tts-supertonic', 'assets'),
};

// ═══════════════════════════════════════════════════════════════════════════
// Remote GPU Server STT Service (calls GPU server /stt endpoint)
// ═══════════════════════════════════════════════════════════════════════════
class RemoteSTTService extends EventEmitter implements ISTTService {
    private baseUrl: string;
    private sttConfig: STTConfig = { language: 'en', model: 'base' }; // Default to Italian

    constructor(gpuServerUrl: string) {
        super();
        this.baseUrl = gpuServerUrl.replace(/\/$/, '');
        console.log(`[RemoteSTT] Using GPU server at ${this.baseUrl}/stt`);
    }

    async *transcribeStream(audioStream: AsyncIterable<Buffer>): AsyncIterable<string> {
        const chunks: Buffer[] = [];
        for await (const chunk of audioStream) {
            chunks.push(chunk);
        }
        if (chunks.length === 0) return;

        const audioBuffer = Buffer.concat(chunks);
        const text = await this.transcribeBuffer(audioBuffer);
        if (text) yield text;
    }

    async transcribe(audioStream: AsyncIterable<Buffer>): Promise<void> {
        for await (const text of this.transcribeStream(audioStream)) {
            this.emit('final', { type: 'final', text, isFinal: true } as STTEvent);
        }
    }

    async transcribeBuffer(audio: Buffer): Promise<string> {
        const startTime = performance.now();

        const formData = new FormData();
        const blob = new Blob([audio], { type: 'audio/wav' });
        formData.append('audio', blob, 'audio.wav');
        formData.append('language', this.sttConfig.language || 'auto');

        try {
            const response = await fetch(`${this.baseUrl}/stt`, {
                method: 'POST',
                body: formData,
            });

            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(`GPU STT error ${response.status}: ${errorText}`);
            }

            const result = await response.json() as { text?: string; language?: string; duration?: number };
            const elapsed = performance.now() - startTime;
            console.log(`[RemoteSTT] Transcription in ${elapsed.toFixed(0)}ms: "${result.text?.substring(0, 50)}..."`);
            return result.text?.trim() || '';
        } catch (error) {
            console.error('[RemoteSTT] Error:', error);
            throw error; // Propagate error - no fallback
        }
    }

    configure(cfg: Partial<STTConfig>): void {
        this.sttConfig = { ...this.sttConfig, ...cfg };
    }

    getConfig(): STTConfig {
        return { ...this.sttConfig };
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Remote GPU Server TTS Service (calls GPU server /tts endpoint)
// ═══════════════════════════════════════════════════════════════════════════
class RemoteTTSService extends EventEmitter implements ITTSService {
    private baseUrl: string;
    private ttsConfig: TTSConfig = { voice: 'default', speed: 1.0, pitch: 1.0, sampleRate: 44100 };
    private keepAliveTimer?: NodeJS.Timeout;
    private isWarmedUp = false;
    private readonly KEEP_ALIVE_INTERVAL = 30000; // 30 seconds

    constructor(gpuServerUrl: string) {
        super();
        this.baseUrl = gpuServerUrl.replace(/\/$/, '');
        console.log(`[RemoteTTS] Using GPU server at ${this.baseUrl}/tts`);

        // Start warmup and keep-alive
        this.warmup();
        this.startKeepAlive();
    }

    /**
     * Warmup: pre-load the TTS model by synthesizing a short phrase
     */
    private async warmup(): Promise<void> {
        console.log('[RemoteTTS] 🔥 Warming up TTS model...');
        const startTime = performance.now();

        try {
            const response = await fetch(`${this.baseUrl}/tts`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    text: 'Hello.',
                    speed: 1.0,
                }),
            });

            if (response.ok) {
                // Just consume the response to warm up the model
                await response.arrayBuffer();
                const elapsed = performance.now() - startTime;
                console.log(`[RemoteTTS] ✅ Warmup complete in ${elapsed.toFixed(0)}ms`);
                this.isWarmedUp = true;
            } else {
                console.warn('[RemoteTTS] ⚠️ Warmup failed:', response.status);
            }
        } catch (error) {
            console.warn('[RemoteTTS] ⚠️ Warmup error:', error);
        }
    }

    /**
     * Keep-alive: periodically ping the TTS to keep the model loaded
     */
    private startKeepAlive(): void {
        this.keepAliveTimer = setInterval(async () => {
            try {
                const response = await fetch(`${this.baseUrl}/tts`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        text: 'Ok.',
                        speed: 1.0,
                    }),
                });

                if (response.ok) {
                    await response.arrayBuffer();
                    // Silent success - don't spam logs
                }
            } catch {
                // Silent failure - model might be busy
            }
        }, this.KEEP_ALIVE_INTERVAL);

        console.log(`[RemoteTTS] ⏰ Keep-alive started (every ${this.KEEP_ALIVE_INTERVAL / 1000}s)`);
    }

    /**
     * Stop keep-alive timer
     */
    stopKeepAlive(): void {
        if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = undefined;
            console.log('[RemoteTTS] ⏰ Keep-alive stopped');
        }
    }

    async *synthesizeStream(text: string, options?: TTSStreamOptions): AsyncIterable<Buffer> {
        const startTime = performance.now();

        try {
            const response = await fetch(`${this.baseUrl}/tts`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    text,
                    speed: options?.configOverrides?.speed || this.ttsConfig.speed,
                }),
            });

            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(`GPU TTS error ${response.status}: ${errorText}`);
            }

            const arrayBuffer = await response.arrayBuffer();
            const elapsed = performance.now() - startTime;

            if (options?.onFirstChunk) {
                options.onFirstChunk(elapsed);
            }

            console.log(`[RemoteTTS] Synthesis in ${elapsed.toFixed(0)}ms for "${text.substring(0, 30)}..."`);

            yield Buffer.from(arrayBuffer);
        } catch (error) {
            console.error('[RemoteTTS] Error:', error);
            throw error;
        }
    }

    async *synthesizeTextStream(textStream: AsyncIterable<string>, options?: TTSStreamOptions): AsyncIterable<Buffer> {
        for await (const text of textStream) {
            if (text.trim()) {
                for await (const chunk of this.synthesizeStream(text, options)) {
                    yield chunk;
                }
            }
        }
    }

    async synthesize(text: string): Promise<Buffer> {
        const chunks: Buffer[] = [];
        for await (const chunk of this.synthesizeStream(text)) {
            chunks.push(chunk);
        }
        return Buffer.concat(chunks);
    }

    async preload(phrases: string[]): Promise<void> {
        // Pre-warm the TTS by synthesizing common phrases in background
        console.log(`[RemoteTTS] Preloading ${phrases.length} phrases...`);
    }

    configure(cfg: Partial<TTSConfig>): void {
        this.ttsConfig = { ...this.ttsConfig, ...cfg };
    }

    getConfig(): TTSConfig {
        return { ...this.ttsConfig };
    }

    async getVoices(): Promise<TTSVoice[]> {
        return [{ id: 'supertonic', name: 'Supertonic', language: 'en' }];
    }

    async getVoice(id: string): Promise<TTSVoice | null> {
        const voices = await this.getVoices();
        return voices.find(v => v.id === id) || null;
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Optimized Whisper STT Service (HTTP API) - LOCAL
// Target latency: <100ms
// Supports: English, Italian, auto-detect
// ═══════════════════════════════════════════════════════════════════════════
class WhisperSTTService extends EventEmitter implements ISTTService {
    private baseUrl: string;
    private sttConfig: STTConfig = { language: 'auto', model: 'base' }; // 'auto' = auto-detect

    constructor(baseUrl: string) {
        super();
        this.baseUrl = baseUrl;
    }

    async *transcribeStream(audioStream: AsyncIterable<Buffer>): AsyncIterable<string> {
        // Collect audio chunks (Whisper API doesn't support true streaming)
        const chunks: Buffer[] = [];
        for await (const chunk of audioStream) {
            chunks.push(chunk);
        }

        if (chunks.length === 0) return;

        const audioBuffer = Buffer.concat(chunks);
        const text = await this.transcribeBuffer(audioBuffer);
        if (text) yield text;
    }

    async transcribe(audioStream: AsyncIterable<Buffer>): Promise<void> {
        for await (const text of this.transcribeStream(audioStream)) {
            this.emit('final', { type: 'final', text, isFinal: true } as STTEvent);
        }
    }

    async transcribeBuffer(audio: Buffer): Promise<string> {
        const formData = new FormData();
        const blob = new Blob([audio], { type: 'audio/wav' });
        formData.append('audio_file', blob, 'audio.wav');

        // Build URL - if language is 'auto', don't send language param (Whisper auto-detects)
        const lang = this.sttConfig.language;
        const langParam = lang && lang !== 'auto' ? `&language=${lang}` : '';
        const url = `${this.baseUrl}/asr?output=json${langParam}`;

        try {
            const response = await fetch(url, {
                method: 'POST',
                body: formData,
            });

            if (!response.ok) {
                throw new Error(`Whisper API error: ${response.status}`);
            }

            const result = await response.json() as { text: string };
            return result.text?.trim() || '';
        } catch (error) {
            console.error('[WhisperSTT] Transcription error:', error);
            return '';
        }
    }

    configure(cfg: Partial<STTConfig>): void {
        this.sttConfig = { ...this.sttConfig, ...cfg };
        console.log(`[STT] Language set to: ${this.sttConfig.language}`);
    }

    getConfig(): STTConfig {
        return { ...this.sttConfig };
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Optimized Ollama LLM Service with Streaming
// Target: <300ms TTFT
// ═══════════════════════════════════════════════════════════════════════════
interface OllamaStreamResponse {
    model: string;
    message: { role: string; content: string };
    done: boolean;
}

class OllamaLLMService implements ILLMService {
    private baseUrl: string;
    private model: string;
    private llmConfig: LLMConfig;

    constructor(baseUrl: string, model: string) {
        this.baseUrl = baseUrl.replace(/\/$/, '');
        this.model = model;
        this.llmConfig = {
            model,
            temperature: 0.7,
            maxTokens: 512, // Limit for faster responses
            systemPrompt: 'You are a helpful voice assistant. Keep responses concise and conversational.',
        };
    }

    async *generateStream(messages: LLMMessage[], options?: LLMStreamOptions): AsyncIterable<string> {
        const startTime = performance.now();
        let firstTokenEmitted = false;

        const controller = new AbortController();
        if (options?.signal) {
            options.signal.addEventListener('abort', () => controller.abort());
        }

        // Prepend system prompt
        const allMessages: LLMMessage[] = this.llmConfig.systemPrompt
            ? [{ role: 'system', content: this.llmConfig.systemPrompt }, ...messages]
            : messages;

        const response = await fetch(`${this.baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: this.model,
                messages: allMessages.map(m => ({ role: m.role, content: m.content })),
                stream: true,
                options: {
                    temperature: this.llmConfig.temperature,
                    num_predict: this.llmConfig.maxTokens,
                    // Optimizations for lower latency
                    num_ctx: 2048,
                    repeat_penalty: 1.1,
                },
            }),
            signal: controller.signal,
        });

        if (!response.ok) {
            throw new Error(`Ollama error: ${response.status} ${response.statusText}`);
        }

        const reader = response.body?.getReader();
        if (!reader) throw new Error('No response body');

        const decoder = new TextDecoder();
        let buffer = '';

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (!line.trim()) continue;
                    try {
                        const data = JSON.parse(line) as OllamaStreamResponse;
                        if (data.message?.content) {
                            if (!firstTokenEmitted) {
                                firstTokenEmitted = true;
                                const ttft = performance.now() - startTime;
                                options?.onFirstToken?.(ttft);
                            }
                            yield data.message.content;
                        }
                    } catch { /* skip malformed */ }
                }
            }
        } finally {
            reader.releaseLock();
        }
    }

    async generate(messages: LLMMessage[]): Promise<string> {
        let result = '';
        for await (const chunk of this.generateStream(messages)) {
            result += chunk;
        }
        return result;
    }

    async generateWithUsage(messages: LLMMessage[]): Promise<{ text: string; usage: LLMUsage }> {
        const text = await this.generate(messages);
        return { text, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
    }

    configure(cfg: Partial<LLMConfig>): void {
        this.llmConfig = { ...this.llmConfig, ...cfg };
        if (cfg.model) this.model = cfg.model;
    }

    getConfig(): LLMConfig {
        return { ...this.llmConfig };
    }

    async getModels(): Promise<string[]> {
        const response = await fetch(`${this.baseUrl}/api/tags`);
        const data = await response.json() as { models?: Array<{ name: string }> };
        return data.models?.map(m => m.name) || [];
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// WebSocket Server with Real Services
// ═══════════════════════════════════════════════════════════════════════════
export class WebSocketServer {
    private server: FastifyInstance;
    private orchestrator: VoiceAgentOrchestrator;
    private stt: ISTTService;
    private llm: ILLMService;
    private tts: ITTSService;
    private latencyHistory: LatencyMetrics[] = [];
    private initialized = false;

    // New domain modules
    private conversationManager: ConversationManager;
    private inventorySync: InventorySync | null = null;
    private streamingTTS: StreamingTTSProcessor | null = null;
    private vad: VoiceActivityDetector;
    private audioPreprocessor: AudioPreprocessor;
    private sentimentAnalyzer: SentimentAnalyzer;
    private graphRAG: GraphRAGService | null = null;

    constructor() {
        this.server = Fastify({ logger: true });

        // Initialize services
        console.log('[Server] Initializing services...');
        console.log(`[Server] LLM Provider: ${config.llmProvider}`);

        // Check if using remote GPU server for STT+TTS
        if (config.gpuServerUrl) {
            console.log(`[Server] Using REMOTE GPU server: ${config.gpuServerUrl}`);
            this.stt = new RemoteSTTService(config.gpuServerUrl);
            this.tts = new RemoteTTSService(config.gpuServerUrl);
        } else {
            console.log(`[Server] Using LOCAL services`);
            console.log(`[Server] Whisper URL: ${config.whisperUrl}`);
            console.log(`[Server] TTS: Supertonic (${config.supertonicAssetsPath})`);
            this.stt = new WhisperSTTService(config.whisperUrl);
            this.tts = new SupertonicTTSService(config.supertonicAssetsPath);
        }

        // Initialize LLM based on provider
        if (config.llmProvider === 'bartender') {
            console.log(`[Server] Using Bartender Agent: ${config.bartenderAgentUrl}`);
            this.llm = new BartenderAgentLLMService(config.bartenderAgentUrl);
        } else {
            console.log(`[Server] Using Ollama: ${config.ollamaUrl} (model: ${config.ollamaModel})`);
            this.llm = new OllamaLLMService(config.ollamaUrl, config.ollamaModel);
        }

        this.orchestrator = new VoiceAgentOrchestrator(this.stt, this.llm, this.tts);

        // Initialize new domain modules
        this.conversationManager = new ConversationManager();
        this.vad = new VoiceActivityDetector();
        this.audioPreprocessor = new AudioPreprocessor();
        this.sentimentAnalyzer = new SentimentAnalyzer();

        // Async initialization (Milvus, GraphRAG)
        this.initializeAsyncModules();

        // Track latency metrics
        this.orchestrator.on('latency_metrics', (metrics: LatencyMetrics) => {
            this.latencyHistory.push(metrics);
            if (this.latencyHistory.length > 100) {
                this.latencyHistory.shift();
            }
            console.log(`[Metrics] Total TTFT: ${metrics.totalTTFT.toFixed(0)}ms (STT: ${metrics.sttLatency.toFixed(0)}ms, LLM: ${metrics.llmTTFT.toFixed(0)}ms, TTS: ${metrics.ttsLatency.toFixed(0)}ms)`);
        });
    }

    private async initializeAsyncModules() {
        try {
            // Initialize InventorySync (Milvus ingredients)
            console.log('[Server] Initializing InventorySync...');
            this.inventorySync = await getInventorySync();
            console.log(`[Server] InventorySync ready: ${this.inventorySync.getInventory()?.totalCount || 0} ingredients`);

            // Initialize GraphRAG (Milvus + Memori)
            console.log('[Server] Initializing GraphRAG...');
            this.graphRAG = await getGraphRAGService();
            console.log(`[Server] GraphRAG ready: ${this.graphRAG.getStats().ingredients} ingredients, ${this.graphRAG.getStats().cachedCocktails} cocktails cached`);

            // Initialize StreamingTTS with TTS service
            if (config.gpuServerUrl) {
                this.streamingTTS = new StreamingTTSProcessor(this.tts);
                console.log('[Server] StreamingTTS initialized');
            }
        } catch (error) {
            console.error('[Server] Async module initialization error:', error);
            // Continue without these modules - they're enhancements
        }
    }

    private async setupServer() {
        if (this.initialized) return;
        this.initialized = true;
        await this.server.register(cors, { origin: true });
        await this.server.register(websocket);

        // Add content type parser for audio
        this.server.addContentTypeParser(['audio/wav', 'audio/wave', 'audio/x-wav', 'application/octet-stream'],
            { parseAs: 'buffer' },
            (req, body, done) => {
                done(null, body);
            }
        );

        this.setupRoutes();
    }

    private setupRoutes() {
        // Health check
        this.server.get('/health', async () => ({
            status: 'ok',
            timestamp: Date.now(),
            services: {
                llm: config.llmProvider,
                model: config.ollamaModel,
                inventorySync: this.inventorySync?.getInventory()?.totalCount || 0,
                graphRAG: this.graphRAG?.isReady() || false,
            }
        }));

        // Latency metrics endpoint
        this.server.get('/metrics', async () => {
            const recent = this.latencyHistory.slice(-10);
            const avg = recent.length > 0 ? {
                avgTTFT: recent.reduce((a, b) => a + b.totalTTFT, 0) / recent.length,
                avgSTT: recent.reduce((a, b) => a + b.sttLatency, 0) / recent.length,
                avgLLM: recent.reduce((a, b) => a + b.llmTTFT, 0) / recent.length,
                avgTTS: recent.reduce((a, b) => a + b.ttsLatency, 0) / recent.length,
            } : null;

            return {
                total: this.latencyHistory.length,
                recent: recent,
                averages: avg,
            };
        });

        // Text-only endpoint for testing LLM
        this.server.post('/chat', async (request, reply) => {
            const { message, sessionId } = request.body as { message: string; sessionId?: string };
            if (!message) {
                return reply.status(400).send({ error: 'Message required' });
            }

            const startTime = performance.now();
            let response = '';
            let ttft = 0;

            // Get or create session for multi-turn dialog
            const sid = sessionId || `session_${Date.now()}`;
            const session = this.conversationManager.getSession(sid);

            // Analyze sentiment
            const sentiment = await this.sentimentAnalyzer.analyze(message);
            const toneModifier = this.sentimentAnalyzer.getPromptModifier(sentiment.emotion);

            // Build context with conversation history
            const messages: LLMMessage[] = session.messages.map(h => ({
                role: h.role as 'user' | 'assistant',
                content: h.content
            }));
            messages.push({ role: 'user', content: message });

            for await (const token of this.llm.generateStream(
                messages,
                { onFirstToken: (t) => { ttft = t; } }
            )) {
                response += token;
            }

            // Save to conversation history
            this.conversationManager.addUserMessage(session.id, message);
            this.conversationManager.addAssistantMessage(session.id, response);

            return {
                response,
                sessionId: session.id,
                sentiment: sentiment.emotion,
                toneHint: toneModifier,
                ttft: Math.round(ttft),
                totalTime: Math.round(performance.now() - startTime),
            };
        });

        // ═══════════════════════════════════════════════════════════════════
        // NEW ENDPOINTS - Inventory, GraphRAG, Recommendations
        // ═══════════════════════════════════════════════════════════════════

        // Get available ingredients from Milvus
        this.server.get('/ingredients', async () => {
            if (!this.inventorySync) {
                return { error: 'InventorySync not initialized', ingredients: [] };
            }
            const inventory = this.inventorySync.getInventory();
            return {
                total: inventory?.totalCount || 0,
                categorized: inventory?.categorized,
                lastSync: inventory?.lastSyncAt,
            };
        });

        // Search ingredients
        this.server.get('/ingredients/search', async (request) => {
            const { q } = request.query as { q?: string };
            if (!q || !this.inventorySync) {
                return { results: [] };
            }
            const results = this.inventorySync.searchIngredients(q);
            return { query: q, results };
        });

        // GraphRAG query - cocktail recommendations
        this.server.post('/recommend', async (request, reply) => {
            const { cocktailName, ingredients, flavor, taste, maxResults } = request.body as {
                cocktailName?: string;
                ingredients?: string[];
                flavor?: string;
                taste?: string;
                maxResults?: number;
            };

            if (!this.graphRAG) {
                return reply.status(503).send({ error: 'GraphRAG not initialized' });
            }

            try {
                const recommendations = await this.graphRAG.query({
                    cocktailName,
                    ingredients,
                    flavor,
                    taste,
                    maxResults: maxResults || 5,
                });

                return recommendations;
            } catch (error) {
                return reply.status(500).send({ error: (error as Error).message });
            }
        });

        // Get cocktails makeable with available ingredients
        this.server.get('/recommend/available', async () => {
            if (!this.graphRAG) {
                return { error: 'GraphRAG not initialized', cocktails: [] };
            }
            const cocktails = await this.graphRAG.findCocktailsByAvailableIngredients(2);
            return { cocktails };
        });

        // Session management
        this.server.post('/session/create', async () => {
            const sessionId = `session_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const session = this.conversationManager.getSession(sessionId);
            return { sessionId: session.id };
        });

        this.server.get('/session/:id', async (request, reply) => {
            const { id } = request.params as { id: string };
            const session = this.conversationManager.getSession(id);
            return {
                session: {
                    id: session.id,
                    turnCount: session.state.turnCount,
                    createdAt: session.createdAt,
                    updatedAt: session.updatedAt,
                },
                history: session.messages
            };
        });

        this.server.delete('/session/:id', async (request) => {
            const { id } = request.params as { id: string };
            this.conversationManager.endSession(id);
            return { success: true };
        });

        // Voice endpoint - receives audio, returns transcription + LLM response
        this.server.post('/voice', async (request, reply) => {
            const startTime = performance.now();

            // Get raw body as buffer
            let audioBuffer = request.body as Buffer;

            if (!audioBuffer || audioBuffer.length === 0) {
                return reply.status(400).send({ error: 'Audio data required' });
            }

            console.log(`[Voice] Received audio: ${audioBuffer.length} bytes`);

            try {
                // Apply noise cancellation preprocessing
                const preprocessStart = performance.now();
                const float32Audio = this.bufferToFloat32(audioBuffer);
                const cleanedAudio = this.audioPreprocessor.process(float32Audio);
                audioBuffer = this.float32ToBuffer(cleanedAudio);
                const preprocessLatency = performance.now() - preprocessStart;
                console.log(`[Voice] Preprocessing: ${preprocessLatency.toFixed(0)}ms`);

                // STT
                const sttStart = performance.now();
                const transcription = await (this.stt as RemoteSTTService).transcribeBuffer(audioBuffer);
                const sttLatency = performance.now() - sttStart;
                console.log(`[Voice] STT: "${transcription}" (${sttLatency.toFixed(0)}ms)`);

                if (!transcription || transcription.trim() === '') {
                    return {
                        success: false,
                        error: 'Empty transcription',
                        metrics: { sttLatency: Math.round(sttLatency), preprocessLatency: Math.round(preprocessLatency) }
                    };
                }

                // Analyze sentiment from transcription
                const sentiment = await this.sentimentAnalyzer.analyze(transcription);
                console.log(`[Voice] Sentiment: ${sentiment.emotion} (${sentiment.textConfidence.toFixed(2)})`);

                // LLM
                const llmStart = performance.now();
                let llmResponse = '';
                let llmTTFT = 0;

                for await (const token of this.llm.generateStream(
                    [{ role: 'user', content: transcription }],
                    { onFirstToken: (t) => { llmTTFT = t; } }
                )) {
                    llmResponse += token;
                }
                const llmLatency = performance.now() - llmStart;
                console.log(`[Voice] LLM: "${llmResponse.substring(0, 50)}..." (TTFT: ${llmTTFT.toFixed(0)}ms, Total: ${llmLatency.toFixed(0)}ms)`);

                const totalTime = performance.now() - startTime;

                // Track metrics
                const metrics = {
                    preprocessLatency: Math.round(preprocessLatency),
                    sttLatency: Math.round(sttLatency),
                    llmTTFT: Math.round(llmTTFT),
                    llmTotal: Math.round(llmLatency),
                    ttsLatency: 0,
                    totalTTFT: Math.round(sttLatency + llmTTFT),
                    totalTime: Math.round(totalTime),
                    sentiment: sentiment.emotion,
                };

                this.latencyHistory.push({
                    sttLatency: metrics.sttLatency,
                    llmTTFT: metrics.llmTTFT,
                    ttsLatency: 0,
                    totalTTFT: metrics.totalTTFT,
                    timestamp: Date.now(),
                });

                return {
                    success: true,
                    transcription,
                    response: llmResponse,
                    sentiment: sentiment.emotion,
                    suggestedTone: sentiment.suggestedTone.promptStyle,
                    metrics,
                };
            } catch (error) {
                console.error('[Voice] Error:', error);
                return reply.status(500).send({
                    success: false,
                    error: 'Processing error',
                    details: (error as Error).message
                });
            }
        });

        // ═══════════════════════════════════════════════════════════════════
        // STREAMING SSE ENDPOINT - Real-time voice interaction
        // Accepts audio, streams back transcription + LLM tokens + TTS audio
        // ═══════════════════════════════════════════════════════════════════
        this.server.post('/voice/stream', async (request, reply) => {
            const startTime = performance.now();
            const audioBuffer = request.body as Buffer;

            if (!audioBuffer || audioBuffer.length === 0) {
                return reply.status(400).send({ error: 'Audio data required' });
            }

            console.log(`[Stream] Received audio: ${audioBuffer.length} bytes`);

            // Set up SSE response with anti-buffering headers
            reply.raw.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*',
                'X-Accel-Buffering': 'no', // Disable nginx buffering
            });

            // Send initial comment to establish connection
            reply.raw.write(': connected\n\n');

            const sendSSE = (event: string, data: any) => {
                const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
                console.log(`[SSE] Sending: ${event}`);
                reply.raw.write(msg);
            };

            try {
                // Phase 1: STT (Speech-to-Text)
                const sttStart = performance.now();
                sendSSE('status', { phase: 'stt', message: 'Transcribing audio...' });

                const transcription = await (this.stt as WhisperSTTService).transcribeBuffer(audioBuffer);
                const sttLatency = performance.now() - sttStart;

                if (!transcription || transcription.trim() === '') {
                    sendSSE('error', { phase: 'stt', message: 'Empty transcription' });
                    sendSSE('done', { success: false });
                    reply.raw.end();
                    return;
                }

                sendSSE('transcription', {
                    text: transcription,
                    latency: Math.round(sttLatency)
                });
                console.log(`[Stream] STT: "${transcription}" (${sttLatency.toFixed(0)}ms)`);

                // Phase 2: LLM Streaming
                sendSSE('status', { phase: 'llm', message: 'Generating response...' });
                const llmStart = performance.now();
                let llmTTFT = 0;
                let fullResponse = '';
                let sentenceBuffer = '';
                const sentenceEnders = /[.!?。！？]/;

                for await (const token of this.llm.generateStream(
                    [{ role: 'user', content: transcription }],
                    {
                        onFirstToken: (t) => {
                            llmTTFT = t;
                            sendSSE('llm_ttft', { ttft: Math.round(t) });
                        }
                    }
                )) {
                    fullResponse += token;
                    sentenceBuffer += token;

                    // Stream each token for UI
                    sendSSE('token', { text: token });

                    // Check for complete sentence for TTS chunking
                    if (sentenceEnders.test(token)) {
                        const sentence = sentenceBuffer.trim();
                        if (sentence.length > 10) { // Min sentence length for TTS
                            sendSSE('sentence', { text: sentence });
                            // Generate TTS audio for this sentence
                            try {
                                const ttsStart = performance.now();
                                const audioData = await this.tts.synthesize(sentence);
                                const ttsLatency = performance.now() - ttsStart;
                                console.log(`[Stream] TTS sentence (${sentence.length} chars): ${ttsLatency.toFixed(0)}ms`);

                                // Send audio as base64 encoded data
                                const audioBase64 = audioData.toString('base64');
                                sendSSE('audio', {
                                    audio: audioBase64,
                                    format: 'wav',
                                    sentence: sentence,
                                    latency: Math.round(ttsLatency)
                                });
                            } catch (ttsError) {
                                console.error('[Stream] TTS error:', ttsError);
                                sendSSE('tts_error', { message: (ttsError as Error).message, sentence });
                            }
                        }
                        sentenceBuffer = '';
                    }
                }

                // Send any remaining text
                if (sentenceBuffer.trim()) {
                    const remainingSentence = sentenceBuffer.trim();
                    sendSSE('sentence', { text: remainingSentence });
                    // Generate TTS for remaining text
                    if (remainingSentence.length > 5) {
                        try {
                            const ttsStart = performance.now();
                            const audioData = await this.tts.synthesize(remainingSentence);
                            const ttsLatency = performance.now() - ttsStart;
                            console.log(`[Stream] TTS remaining (${remainingSentence.length} chars): ${ttsLatency.toFixed(0)}ms`);

                            const audioBase64 = audioData.toString('base64');
                            sendSSE('audio', {
                                audio: audioBase64,
                                format: 'wav',
                                sentence: remainingSentence,
                                latency: Math.round(ttsLatency)
                            });
                        } catch (ttsError) {
                            console.error('[Stream] TTS remaining error:', ttsError);
                        }
                    }
                }

                const llmLatency = performance.now() - llmStart;
                console.log(`[Stream] LLM done: ${fullResponse.length} chars (TTFT: ${llmTTFT.toFixed(0)}ms)`);

                // Final metrics
                const totalTime = performance.now() - startTime;
                const metrics = {
                    sttLatency: Math.round(sttLatency),
                    llmTTFT: Math.round(llmTTFT),
                    llmTotal: Math.round(llmLatency),
                    totalTTFT: Math.round(sttLatency + llmTTFT),
                    totalTime: Math.round(totalTime),
                };

                this.latencyHistory.push({
                    sttLatency: metrics.sttLatency,
                    llmTTFT: metrics.llmTTFT,
                    ttsLatency: 0,
                    totalTTFT: metrics.totalTTFT,
                    timestamp: Date.now(),
                });

                sendSSE('complete', {
                    success: true,
                    transcription,
                    response: fullResponse,
                    metrics,
                });
                sendSSE('done', { success: true });

            } catch (error) {
                console.error('[Stream] Error:', error);
                sendSSE('error', { message: (error as Error).message });
                sendSSE('done', { success: false });
            }

            reply.raw.end();
        });

        // WebSocket endpoint for voice streaming
        this.server.register(async (fastify) => {
            fastify.get('/ws', { websocket: true }, (connection: any) => {
                console.log('[WS] Client connected');

                const audioStream = this.createAudioStream(connection);
                this.handleVoiceSession(connection, audioStream);

                connection.socket.on('close', () => {
                    console.log('[WS] Client disconnected');
                });
            });
        });
    }

    private async *createAudioStream(connection: any): AsyncIterable<Buffer> {
        const queue: Buffer[] = [];
        let resolver: ((value: Buffer | null) => void) | null = null;
        let closed = false;

        connection.socket.on('message', (message: any) => {
            const buffer = message instanceof Buffer ? message : Buffer.from(message);
            if (resolver) {
                resolver(buffer);
                resolver = null;
            } else {
                queue.push(buffer);
            }
        });

        connection.socket.on('close', () => {
            closed = true;
            resolver?.(null);
        });

        while (!closed) {
            if (queue.length > 0) {
                yield queue.shift()!;
            } else {
                const buffer = await new Promise<Buffer | null>(r => { resolver = r; });
                if (buffer === null) break;
                yield buffer;
            }
        }
    }

    private async handleVoiceSession(connection: any, audioStream: AsyncIterable<Buffer>) {
        try {
            const outputStream = await this.orchestrator.handleSession(audioStream);

            for await (const chunk of outputStream) {
                if (connection.socket.readyState === 1) {
                    // Send binary audio data
                    connection.socket.send(chunk);
                }
            }
        } catch (error) {
            console.error('[WS] Session error:', error);
            // Send error message
            if (connection.socket.readyState === 1) {
                connection.socket.send(JSON.stringify({ error: 'Session error' }));
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Audio conversion helpers
    // ─────────────────────────────────────────────────────────────────────────

    private bufferToFloat32(buffer: Buffer): Float32Array {
        // Assume 16-bit PCM audio, skip WAV header if present
        let offset = 0;

        // Check for WAV header (RIFF)
        if (buffer.length > 44 && buffer.toString('ascii', 0, 4) === 'RIFF') {
            offset = 44; // Skip standard WAV header
        }

        const samples = (buffer.length - offset) / 2;
        const float32 = new Float32Array(samples);

        for (let i = 0; i < samples; i++) {
            const int16 = buffer.readInt16LE(offset + i * 2);
            float32[i] = int16 / 32768.0;
        }

        return float32;
    }

    private float32ToBuffer(float32: Float32Array): Buffer {
        // Convert back to 16-bit PCM
        const buffer = Buffer.alloc(float32.length * 2);

        for (let i = 0; i < float32.length; i++) {
            const sample = Math.max(-1, Math.min(1, float32[i]));
            const int16 = Math.round(sample * 32767);
            buffer.writeInt16LE(int16, i * 2);
        }

        return buffer;
    }

    public async start(port: number = config.port) {
        try {
            // Setup plugins and routes before starting
            await this.setupServer();

            await this.server.listen({ port, host: '0.0.0.0' });
            console.log(`\n${'═'.repeat(60)}`);
            console.log(`🎙️  Voice Agent Server Running`);
            console.log(`${'═'.repeat(60)}`);
            console.log(`📡 HTTP:      http://localhost:${port}`);
            console.log(`🔌 WebSocket: ws://localhost:${port}/ws`);
            console.log(`📊 Metrics:   http://localhost:${port}/metrics`);
            console.log(`💬 Chat API:  POST http://localhost:${port}/chat`);
            console.log(`🍸 Recommend: POST http://localhost:${port}/recommend`);
            console.log(`🥃 Ingredi:   GET  http://localhost:${port}/ingredients`);
            console.log(`🤖 LLM:       ${config.llmProvider} (${config.ollamaModel})`);
            if (this.inventorySync) {
                console.log(`📦 Inventory: ${this.inventorySync.getInventory()?.totalCount || 0} ingredients`);
            }
            if (this.graphRAG) {
                console.log(`🔗 GraphRAG:  ${this.graphRAG.getStats().cachedCocktails} cocktails cached`);
            }
            console.log(`${'═'.repeat(60)}\n`);
        } catch (err) {
            this.server.log.error(err);
            process.exit(1);
        }
    }
}
