"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WebSocketServer = void 0;
const fastify_1 = __importDefault(require("fastify"));
const websocket_1 = __importDefault(require("@fastify/websocket"));
const cors_1 = __importDefault(require("@fastify/cors"));
const events_1 = require("events");
const VoiceAgentOrchestrator_1 = require("../../core/domain/VoiceAgentOrchestrator");
// ═══════════════════════════════════════════════════════════════════════════
// Configuration from environment
// ═══════════════════════════════════════════════════════════════════════════
const config = {
    port: parseInt(process.env.PORT || '3000'),
    // LLM Config
    llmProvider: process.env.LLM_PROVIDER || 'ollama',
    ollamaUrl: process.env.OLLAMA_API_URL || 'http://localhost:11434',
    ollamaModel: process.env.OLLAMA_MODEL || 'llama3.2:3b',
    groqApiKey: process.env.GROQ_API_KEY,
    // STT Config  
    whisperUrl: process.env.WHISPER_API_URL || 'http://localhost:9000',
    // TTS Config
    piperHost: process.env.PIPER_HOST || 'localhost',
    piperPort: parseInt(process.env.PIPER_PORT || '10200'),
};
// ═══════════════════════════════════════════════════════════════════════════
// Optimized Whisper STT Service (HTTP API)
// Target latency: <100ms
// ═══════════════════════════════════════════════════════════════════════════
class WhisperSTTService extends events_1.EventEmitter {
    baseUrl;
    sttConfig = { language: 'en', model: 'base' };
    constructor(baseUrl) {
        super();
        this.baseUrl = baseUrl;
    }
    async *transcribeStream(audioStream) {
        // Collect audio chunks (Whisper API doesn't support true streaming)
        const chunks = [];
        for await (const chunk of audioStream) {
            chunks.push(chunk);
        }
        if (chunks.length === 0)
            return;
        const audioBuffer = Buffer.concat(chunks);
        const text = await this.transcribeBuffer(audioBuffer);
        if (text)
            yield text;
    }
    async transcribe(audioStream) {
        for await (const text of this.transcribeStream(audioStream)) {
            this.emit('final', { type: 'final', text, isFinal: true });
        }
    }
    async transcribeBuffer(audio) {
        const formData = new FormData();
        const blob = new Blob([audio], { type: 'audio/wav' });
        formData.append('audio_file', blob, 'audio.wav');
        try {
            const response = await fetch(`${this.baseUrl}/asr?output=json&language=${this.sttConfig.language}`, {
                method: 'POST',
                body: formData,
            });
            if (!response.ok) {
                throw new Error(`Whisper API error: ${response.status}`);
            }
            const result = await response.json();
            return result.text?.trim() || '';
        }
        catch (error) {
            console.error('[WhisperSTT] Transcription error:', error);
            return '';
        }
    }
    configure(cfg) {
        this.sttConfig = { ...this.sttConfig, ...cfg };
    }
    getConfig() {
        return { ...this.sttConfig };
    }
}
class OllamaLLMService {
    baseUrl;
    model;
    llmConfig;
    constructor(baseUrl, model) {
        this.baseUrl = baseUrl.replace(/\/$/, '');
        this.model = model;
        this.llmConfig = {
            model,
            temperature: 0.7,
            maxTokens: 512, // Limit for faster responses
            systemPrompt: 'You are a helpful voice assistant. Keep responses concise and conversational.',
        };
    }
    async *generateStream(messages, options) {
        const startTime = performance.now();
        let firstTokenEmitted = false;
        const controller = new AbortController();
        if (options?.signal) {
            options.signal.addEventListener('abort', () => controller.abort());
        }
        // Prepend system prompt
        const allMessages = this.llmConfig.systemPrompt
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
        if (!reader)
            throw new Error('No response body');
        const decoder = new TextDecoder();
        let buffer = '';
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done)
                    break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';
                for (const line of lines) {
                    if (!line.trim())
                        continue;
                    try {
                        const data = JSON.parse(line);
                        if (data.message?.content) {
                            if (!firstTokenEmitted) {
                                firstTokenEmitted = true;
                                const ttft = performance.now() - startTime;
                                options?.onFirstToken?.(ttft);
                            }
                            yield data.message.content;
                        }
                    }
                    catch { /* skip malformed */ }
                }
            }
        }
        finally {
            reader.releaseLock();
        }
    }
    async generate(messages) {
        let result = '';
        for await (const chunk of this.generateStream(messages)) {
            result += chunk;
        }
        return result;
    }
    async generateWithUsage(messages) {
        const text = await this.generate(messages);
        return { text, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
    }
    configure(cfg) {
        this.llmConfig = { ...this.llmConfig, ...cfg };
        if (cfg.model)
            this.model = cfg.model;
    }
    getConfig() {
        return { ...this.llmConfig };
    }
    async getModels() {
        const response = await fetch(`${this.baseUrl}/api/tags`);
        const data = await response.json();
        return data.models?.map(m => m.name) || [];
    }
}
// ═══════════════════════════════════════════════════════════════════════════
// HTTP TTS Service for Piper
// Target: <100ms to first audio chunk
// ═══════════════════════════════════════════════════════════════════════════
class HTTPPiperTTSService {
    host;
    port;
    ttsConfig = { voice: 'en_US-lessac-medium', sampleRate: 22050 };
    constructor(host, port) {
        this.host = host;
        this.port = port;
    }
    async *synthesizeStream(text, options) {
        if (!text.trim())
            return;
        const startTime = performance.now();
        try {
            // Wyoming Piper doesn't have HTTP API, return placeholder
            // In production, use Wyoming protocol over TCP or run Piper directly
            console.log(`[TTS] Synthesizing: "${text.substring(0, 50)}..."`);
            // Simulate TTS delay
            await new Promise(resolve => setTimeout(resolve, 50));
            options?.onFirstChunk?.(performance.now() - startTime);
            // Return text as placeholder (in production, this would be WAV audio)
            yield Buffer.from(`[AUDIO:${text}]`);
        }
        catch (error) {
            console.error('[PiperTTS] Error:', error);
            yield Buffer.alloc(0);
        }
    }
    async *synthesizeTextStream(textStream, options) {
        for await (const text of textStream) {
            for await (const chunk of this.synthesizeStream(text, options)) {
                yield chunk;
            }
        }
    }
    async synthesize(text) {
        const chunks = [];
        for await (const chunk of this.synthesizeStream(text)) {
            chunks.push(chunk);
        }
        return Buffer.concat(chunks);
    }
    async preload(phrases) { }
    configure(cfg) {
        this.ttsConfig = { ...this.ttsConfig, ...cfg };
    }
    getConfig() {
        return { ...this.ttsConfig };
    }
    async getVoices() {
        return [{ id: 'en_US-lessac-medium', name: 'Lessac Medium', language: 'en-US' }];
    }
    async getVoice(id) {
        return { id, name: id, language: 'en-US' };
    }
}
// ═══════════════════════════════════════════════════════════════════════════
// WebSocket Server with Real Services
// ═══════════════════════════════════════════════════════════════════════════
class WebSocketServer {
    server;
    orchestrator;
    stt;
    llm;
    tts;
    latencyHistory = [];
    initialized = false;
    constructor() {
        this.server = (0, fastify_1.default)({ logger: true });
        // Initialize real services
        console.log('[Server] Initializing services...');
        console.log(`[Server] LLM Provider: ${config.llmProvider}`);
        console.log(`[Server] Ollama URL: ${config.ollamaUrl}`);
        console.log(`[Server] Ollama Model: ${config.ollamaModel}`);
        console.log(`[Server] Whisper URL: ${config.whisperUrl}`);
        console.log(`[Server] Piper: ${config.piperHost}:${config.piperPort}`);
        this.stt = new WhisperSTTService(config.whisperUrl);
        this.llm = new OllamaLLMService(config.ollamaUrl, config.ollamaModel);
        this.tts = new HTTPPiperTTSService(config.piperHost, config.piperPort);
        this.orchestrator = new VoiceAgentOrchestrator_1.VoiceAgentOrchestrator(this.stt, this.llm, this.tts);
        // Track latency metrics
        this.orchestrator.on('latency_metrics', (metrics) => {
            this.latencyHistory.push(metrics);
            if (this.latencyHistory.length > 100) {
                this.latencyHistory.shift();
            }
            console.log(`[Metrics] Total TTFT: ${metrics.totalTTFT.toFixed(0)}ms (STT: ${metrics.sttLatency.toFixed(0)}ms, LLM: ${metrics.llmTTFT.toFixed(0)}ms, TTS: ${metrics.ttsLatency.toFixed(0)}ms)`);
        });
    }
    async setupServer() {
        if (this.initialized)
            return;
        this.initialized = true;
        await this.server.register(cors_1.default, { origin: true });
        await this.server.register(websocket_1.default);
        // Add content type parser for audio
        this.server.addContentTypeParser(['audio/wav', 'audio/wave', 'audio/x-wav', 'application/octet-stream'], { parseAs: 'buffer' }, (req, body, done) => {
            done(null, body);
        });
        this.setupRoutes();
    }
    setupRoutes() {
        // Health check
        this.server.get('/health', async () => ({
            status: 'ok',
            timestamp: Date.now(),
            services: {
                llm: config.llmProvider,
                model: config.ollamaModel,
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
            const { message } = request.body;
            if (!message) {
                return reply.status(400).send({ error: 'Message required' });
            }
            const startTime = performance.now();
            let response = '';
            let ttft = 0;
            for await (const token of this.llm.generateStream([{ role: 'user', content: message }], { onFirstToken: (t) => { ttft = t; } })) {
                response += token;
            }
            return {
                response,
                ttft: Math.round(ttft),
                totalTime: Math.round(performance.now() - startTime),
            };
        });
        // Voice endpoint - receives audio, returns transcription + LLM response
        this.server.post('/voice', async (request, reply) => {
            const startTime = performance.now();
            // Get raw body as buffer
            const audioBuffer = request.body;
            if (!audioBuffer || audioBuffer.length === 0) {
                return reply.status(400).send({ error: 'Audio data required' });
            }
            console.log(`[Voice] Received audio: ${audioBuffer.length} bytes`);
            try {
                // STT
                const sttStart = performance.now();
                const transcription = await this.stt.transcribeBuffer(audioBuffer);
                const sttLatency = performance.now() - sttStart;
                console.log(`[Voice] STT: "${transcription}" (${sttLatency.toFixed(0)}ms)`);
                if (!transcription || transcription.trim() === '') {
                    return {
                        success: false,
                        error: 'Empty transcription',
                        metrics: { sttLatency: Math.round(sttLatency) }
                    };
                }
                // LLM
                const llmStart = performance.now();
                let llmResponse = '';
                let llmTTFT = 0;
                for await (const token of this.llm.generateStream([{ role: 'user', content: transcription }], { onFirstToken: (t) => { llmTTFT = t; } })) {
                    llmResponse += token;
                }
                const llmLatency = performance.now() - llmStart;
                console.log(`[Voice] LLM: "${llmResponse.substring(0, 50)}..." (TTFT: ${llmTTFT.toFixed(0)}ms, Total: ${llmLatency.toFixed(0)}ms)`);
                const totalTime = performance.now() - startTime;
                // Track metrics
                const metrics = {
                    sttLatency: Math.round(sttLatency),
                    llmTTFT: Math.round(llmTTFT),
                    llmTotal: Math.round(llmLatency),
                    ttsLatency: 0,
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
                return {
                    success: true,
                    transcription,
                    response: llmResponse,
                    metrics,
                };
            }
            catch (error) {
                console.error('[Voice] Error:', error);
                return reply.status(500).send({
                    success: false,
                    error: 'Processing error',
                    details: error.message
                });
            }
        });
        // ═══════════════════════════════════════════════════════════════════
        // STREAMING SSE ENDPOINT - Real-time voice interaction
        // Accepts audio, streams back transcription + LLM tokens + TTS audio
        // ═══════════════════════════════════════════════════════════════════
        this.server.post('/voice/stream', async (request, reply) => {
            const startTime = performance.now();
            const audioBuffer = request.body;
            if (!audioBuffer || audioBuffer.length === 0) {
                return reply.status(400).send({ error: 'Audio data required' });
            }
            console.log(`[Stream] Received audio: ${audioBuffer.length} bytes`);
            // Set up SSE response
            reply.raw.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*',
            });
            const sendSSE = (event, data) => {
                reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
            };
            try {
                // Phase 1: STT (Speech-to-Text)
                const sttStart = performance.now();
                sendSSE('status', { phase: 'stt', message: 'Transcribing audio...' });
                const transcription = await this.stt.transcribeBuffer(audioBuffer);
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
                for await (const token of this.llm.generateStream([{ role: 'user', content: transcription }], {
                    onFirstToken: (t) => {
                        llmTTFT = t;
                        sendSSE('llm_ttft', { ttft: Math.round(t) });
                    }
                })) {
                    fullResponse += token;
                    sentenceBuffer += token;
                    // Stream each token for UI
                    sendSSE('token', { text: token });
                    // Check for complete sentence for TTS chunking
                    if (sentenceEnders.test(token)) {
                        const sentence = sentenceBuffer.trim();
                        if (sentence.length > 10) { // Min sentence length for TTS
                            sendSSE('sentence', { text: sentence });
                            // TODO: Stream TTS audio for this sentence
                        }
                        sentenceBuffer = '';
                    }
                }
                // Send any remaining text
                if (sentenceBuffer.trim()) {
                    sendSSE('sentence', { text: sentenceBuffer.trim() });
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
            }
            catch (error) {
                console.error('[Stream] Error:', error);
                sendSSE('error', { message: error.message });
                sendSSE('done', { success: false });
            }
            reply.raw.end();
        });
        // WebSocket endpoint for voice streaming
        this.server.register(async (fastify) => {
            fastify.get('/ws', { websocket: true }, (connection) => {
                console.log('[WS] Client connected');
                const audioStream = this.createAudioStream(connection);
                this.handleVoiceSession(connection, audioStream);
                connection.socket.on('close', () => {
                    console.log('[WS] Client disconnected');
                });
            });
        });
    }
    async *createAudioStream(connection) {
        const queue = [];
        let resolver = null;
        let closed = false;
        connection.socket.on('message', (message) => {
            const buffer = message instanceof Buffer ? message : Buffer.from(message);
            if (resolver) {
                resolver(buffer);
                resolver = null;
            }
            else {
                queue.push(buffer);
            }
        });
        connection.socket.on('close', () => {
            closed = true;
            resolver?.(null);
        });
        while (!closed) {
            if (queue.length > 0) {
                yield queue.shift();
            }
            else {
                const buffer = await new Promise(r => { resolver = r; });
                if (buffer === null)
                    break;
                yield buffer;
            }
        }
    }
    async handleVoiceSession(connection, audioStream) {
        try {
            const outputStream = await this.orchestrator.handleSession(audioStream);
            for await (const chunk of outputStream) {
                if (connection.socket.readyState === 1) {
                    // Send binary audio data
                    connection.socket.send(chunk);
                }
            }
        }
        catch (error) {
            console.error('[WS] Session error:', error);
            // Send error message
            if (connection.socket.readyState === 1) {
                connection.socket.send(JSON.stringify({ error: 'Session error' }));
            }
        }
    }
    async start(port = config.port) {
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
            console.log(`${'═'.repeat(60)}\n`);
        }
        catch (err) {
            this.server.log.error(err);
            process.exit(1);
        }
    }
}
exports.WebSocketServer = WebSocketServer;
