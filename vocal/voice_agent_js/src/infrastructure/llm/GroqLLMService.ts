import {
    ILLMService,
    LLMMessage,
    LLMConfig,
    LLMStreamOptions,
    LLMUsage
} from '../../core/interfaces/ILLMService';

/**
 * Groq LLM Service - Fastest LLM inference available
 * TTFT: ~100-220ms depending on model
 * 
 * Models:
 * - llama-3.3-70b-versatile: Best quality, ~220ms TTFT
 * - llama-3.1-8b-instant: Fastest, ~100ms TTFT
 * - mixtral-8x7b-32768: Good balance
 */
export class GroqLLMService implements ILLMService {
    private config: LLMConfig;
    private baseUrl = 'https://api.groq.com/openai/v1';
    private apiKey: string;

    constructor(apiKey: string, config?: Partial<LLMConfig>) {
        this.apiKey = apiKey;
        this.config = {
            model: config?.model || 'llama-3.1-8b-instant', // Default to fastest
            temperature: config?.temperature ?? 0.7,
            maxTokens: config?.maxTokens ?? 1024,
            systemPrompt: config?.systemPrompt || 'You are a helpful voice assistant. Keep responses concise and conversational.',
            topP: config?.topP ?? 1,
            ...config
        };
    }

    async *generateStream(
        messages: LLMMessage[],
        options?: LLMStreamOptions
    ): AsyncIterable<string> {
        const startTime = performance.now();
        let isFirstToken = true;

        const effectiveConfig = {
            ...this.config,
            ...options?.configOverrides
        };

        // Prepend system message if configured
        const allMessages: LLMMessage[] = effectiveConfig.systemPrompt
            ? [{ role: 'system', content: effectiveConfig.systemPrompt }, ...messages]
            : messages;

        const response = await fetch(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: effectiveConfig.model,
                messages: allMessages.map(m => ({ role: m.role, content: m.content })),
                temperature: effectiveConfig.temperature,
                max_tokens: effectiveConfig.maxTokens,
                top_p: effectiveConfig.topP,
                stream: true,
                stop: effectiveConfig.stopSequences,
            }),
            signal: options?.signal,
        });

        if (!response.ok) {
            const error = await response.text();
            throw new Error(`Groq API error: ${response.status} - ${error}`);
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
                    const trimmed = line.trim();
                    if (!trimmed || trimmed === 'data: [DONE]') continue;
                    if (!trimmed.startsWith('data: ')) continue;

                    try {
                        const json = JSON.parse(trimmed.slice(6));
                        const content = json.choices?.[0]?.delta?.content;

                        if (content) {
                            if (isFirstToken) {
                                const ttft = performance.now() - startTime;
                                console.log(`[GroqLLM] TTFT: ${ttft.toFixed(0)}ms`);
                                options?.onFirstToken?.(ttft);
                                isFirstToken = false;
                            }
                            yield content;
                        }
                    } catch (e) {
                        // Skip malformed JSON
                    }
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
        const startTime = performance.now();

        const allMessages: LLMMessage[] = this.config.systemPrompt
            ? [{ role: 'system', content: this.config.systemPrompt }, ...messages]
            : messages;

        const response = await fetch(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: this.config.model,
                messages: allMessages.map(m => ({ role: m.role, content: m.content })),
                temperature: this.config.temperature,
                max_tokens: this.config.maxTokens,
                stream: false,
            }),
        });

        if (!response.ok) {
            const error = await response.text();
            throw new Error(`Groq API error: ${response.status} - ${error}`);
        }

        const data = await response.json() as {
            choices: Array<{ message: { content: string } }>;
            usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
        };
        const ttft = performance.now() - startTime;

        return {
            text: data.choices[0].message.content,
            usage: {
                promptTokens: data.usage.prompt_tokens,
                completionTokens: data.usage.completion_tokens,
                totalTokens: data.usage.total_tokens,
                ttftMs: ttft,
            }
        };
    }

    configure(config: Partial<LLMConfig>): void {
        this.config = { ...this.config, ...config };
    }

    getConfig(): LLMConfig {
        return { ...this.config };
    }

    async getModels(): Promise<string[]> {
        return [
            'llama-3.3-70b-versatile',    // Best quality
            'llama-3.1-8b-instant',       // Fastest
            'llama-3.2-90b-vision-preview', // Vision
            'mixtral-8x7b-32768',         // Good balance
            'gemma2-9b-it',               // Efficient
        ];
    }
}
