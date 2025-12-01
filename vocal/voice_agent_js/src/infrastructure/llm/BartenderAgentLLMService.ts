import { ILLMService, LLMConfig, LLMMessage, LLMStreamOptions, LLMUsage } from '../../core/interfaces/ILLMService';

/**
 * Bartender Agent LLM Service
 * 
 * Uses the bartender_agent's /chat/fast endpoint for quick voice responses
 * Falls back to /chat for complex queries that need tool usage
 */

interface BartenderAgentResponse {
    ok: boolean;
    response?: string;
    error?: string;
    requestId?: string;
    elapsed?: number;
}

export class BartenderAgentLLMService implements ILLMService {
    private baseUrl: string;
    private config: LLMConfig;
    private useFastEndpoint: boolean;

    constructor(
        baseUrl: string = process.env.BARTENDER_AGENT_URL || 'http://localhost:4000',
        useFastEndpoint: boolean = true  // Use fast endpoint by default
    ) {
        this.baseUrl = baseUrl.replace(/\/$/, ''); // Remove trailing slash
        this.useFastEndpoint = useFastEndpoint;
        this.config = {
            model: 'bartender-agent',
            temperature: 0.7,
            maxTokens: 1024,
        };
        console.log(`[BartenderAgent] Initialized with URL: ${this.baseUrl} (fast: ${useFastEndpoint})`);
    }

    /**
     * Stream response from bartender agent
     * Uses /chat/fast for speed (~300-500ms) or /chat for full tool support
     */
    async *generateStream(
        messages: LLMMessage[],
        options?: LLMStreamOptions
    ): AsyncIterable<string> {
        const startTime = Date.now();

        // Get the last user message
        const lastUserMessage = messages
            .filter(m => m.role === 'user')
            .pop();

        if (!lastUserMessage) {
            throw new Error('No user message found in conversation');
        }

        const controller = new AbortController();
        if (options?.signal) {
            options.signal.addEventListener('abort', () => controller.abort());
        }

        // Use fast endpoint for voice interactions
        const endpoint = this.useFastEndpoint ? '/chat/fast' : '/chat';

        try {
            const response = await fetch(`${this.baseUrl}${endpoint}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    message: lastUserMessage.content,
                    conversationHistory: messages.slice(0, -1).map(m => ({
                        role: m.role,
                        content: m.content,
                    })),
                }),
                signal: controller.signal,
            });

            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(`Bartender Agent error: ${response.status} - ${errorText}`);
            }

            const data = await response.json() as BartenderAgentResponse;

            if (!data.ok || !data.response) {
                throw new Error(data.error || 'No response from bartender agent');
            }

            // Report TTFT (time to first token)
            const ttft = Date.now() - startTime;
            options?.onFirstToken?.(ttft);

            if (data.elapsed) {
                console.log(`[BartenderAgent] Response in ${data.elapsed}ms (total: ${ttft}ms)`);
            }

            // Yield the response in word chunks for natural TTS streaming
            const words = data.response.split(' ');
            for (let i = 0; i < words.length; i++) {
                const word = words[i];
                yield i === 0 ? word : ` ${word}`;
            }

        } catch (error: any) {
            if (error.name === 'AbortError') {
                console.log('[BartenderAgent] Request aborted');
                return;
            }
            throw error;
        }
    }

    /**
     * Generate complete response
     */
    async generate(messages: LLMMessage[]): Promise<string> {
        let result = '';
        for await (const chunk of this.generateStream(messages)) {
            result += chunk;
        }
        return result;
    }

    /**
     * Generate with usage statistics
     */
    async generateWithUsage(messages: LLMMessage[]): Promise<{ text: string; usage: LLMUsage }> {
        const startTime = Date.now();
        const text = await this.generate(messages);
        const duration = Date.now() - startTime;

        // Estimate token counts (rough approximation)
        const promptTokens = messages.reduce((acc, m) => acc + Math.ceil(m.content.length / 4), 0);
        const completionTokens = Math.ceil(text.length / 4);

        return {
            text,
            usage: {
                promptTokens,
                completionTokens,
                totalTokens: promptTokens + completionTokens,
                ttftMs: duration, // Approximate since we don't have streaming
            },
        };
    }

    /**
     * Update configuration
     */
    configure(config: Partial<LLMConfig>): void {
        this.config = { ...this.config, ...config };
    }

    /**
     * Get current configuration
     */
    getConfig(): LLMConfig {
        return { ...this.config };
    }

    /**
     * Get available models - returns the bartender agent model
     */
    async getModels(): Promise<string[]> {
        return ['bartender-agent'];
    }

    /**
     * Health check - verify the bartender agent is reachable
     */
    async healthCheck(): Promise<boolean> {
        try {
            const response = await fetch(`${this.baseUrl}/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: 'ping' }),
            });
            return response.ok;
        } catch {
            return false;
        }
    }
}
