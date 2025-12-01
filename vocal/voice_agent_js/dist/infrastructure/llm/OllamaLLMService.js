"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OllamaLLMService = void 0;
class OllamaLLMService {
    baseUrl;
    model;
    config;
    constructor(baseUrl = process.env.OLLAMA_API_URL || 'http://localhost:11434', model = process.env.OLLAMA_MODEL || 'llama3.2:3b') {
        this.baseUrl = baseUrl.replace(/\/$/, ''); // Remove trailing slash
        this.model = model;
        this.config = {
            model,
            temperature: 0.7,
            maxTokens: 1024,
        };
    }
    async *generateStream(messages, options) {
        const startTime = Date.now();
        let firstTokenEmitted = false;
        const controller = new AbortController();
        if (options?.signal) {
            options.signal.addEventListener('abort', () => controller.abort());
        }
        const response = await fetch(`${this.baseUrl}/api/chat`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: this.model,
                messages: messages.map(m => ({
                    role: m.role,
                    content: m.content,
                })),
                stream: true,
                options: {
                    temperature: this.config.temperature,
                    num_predict: this.config.maxTokens,
                },
            }),
            signal: controller.signal,
        });
        if (!response.ok) {
            throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
        }
        const reader = response.body?.getReader();
        if (!reader) {
            throw new Error('No response body');
        }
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
                                const ttft = Date.now() - startTime;
                                options?.onFirstToken?.(ttft);
                            }
                            yield data.message.content;
                        }
                    }
                    catch (parseError) {
                        // Skip malformed JSON lines
                        console.warn('Failed to parse Ollama response line:', line);
                    }
                }
            }
            // Process any remaining buffer
            if (buffer.trim()) {
                try {
                    const data = JSON.parse(buffer);
                    if (data.message?.content) {
                        yield data.message.content;
                    }
                }
                catch {
                    // Ignore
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
        const response = await fetch(`${this.baseUrl}/api/chat`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: this.model,
                messages: messages.map(m => ({
                    role: m.role,
                    content: m.content,
                })),
                stream: false,
                options: {
                    temperature: this.config.temperature,
                    num_predict: this.config.maxTokens,
                },
            }),
        });
        if (!response.ok) {
            throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
        }
        const data = await response.json();
        return {
            text: data.message.content,
            usage: {
                promptTokens: data.prompt_eval_count || 0,
                completionTokens: data.eval_count || 0,
                totalTokens: (data.prompt_eval_count || 0) + (data.eval_count || 0),
            },
        };
    }
    configure(config) {
        this.config = { ...this.config, ...config };
        if (config.model) {
            this.model = config.model;
        }
    }
    getConfig() {
        return { ...this.config };
    }
    async getModels() {
        const response = await fetch(`${this.baseUrl}/api/tags`);
        if (!response.ok) {
            throw new Error(`Failed to fetch models: ${response.statusText}`);
        }
        const data = await response.json();
        return data.models?.map((m) => m.name) || [];
    }
    /**
     * Check if the Ollama server is reachable
     */
    async healthCheck() {
        try {
            const response = await fetch(`${this.baseUrl}/api/tags`, {
                method: 'GET',
            });
            return response.ok;
        }
        catch {
            return false;
        }
    }
    /**
     * Pull a model from the Ollama library
     */
    async pullModel(modelName) {
        const response = await fetch(`${this.baseUrl}/api/pull`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: modelName }),
        });
        if (!response.ok) {
            throw new Error(`Failed to pull model: ${response.statusText}`);
        }
        // Stream the progress
        const reader = response.body?.getReader();
        if (!reader)
            return;
        const decoder = new TextDecoder();
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            const text = decoder.decode(value);
            console.log('[Ollama Pull]', text);
        }
    }
}
exports.OllamaLLMService = OllamaLLMService;
