/**
 * Large Language Model Service Interface
 * Optimized for streaming with minimal TTFT (Time to First Token)
 */

export interface LLMMessage {
    role: 'system' | 'user' | 'assistant' | 'function';
    content: string;
    name?: string;  // For function messages
}

export interface LLMConfig {
    /** Model identifier (e.g., 'llama-3.3-70b-versatile', 'qwen3-8b') */
    model: string;
    /** Sampling temperature (0-2) */
    temperature?: number;
    /** Maximum tokens to generate */
    maxTokens?: number;
    /** System prompt for the conversation */
    systemPrompt?: string;
    /** Top-p sampling */
    topP?: number;
    /** Presence penalty */
    presencePenalty?: number;
    /** Frequency penalty */
    frequencyPenalty?: number;
    /** Stop sequences */
    stopSequences?: string[];
}

export interface LLMStreamOptions {
    /** AbortSignal for cancellation (critical for interruption handling) */
    signal?: AbortSignal;
    /** Callback when first token is received (for TTFT measurement) */
    onFirstToken?: (latencyMs: number) => void;
    /** Override config for this request */
    configOverrides?: Partial<LLMConfig>;
}

export interface LLMUsage {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    ttftMs?: number;  // Time to first token
}

export interface ILLMService {
    /**
     * Stream response tokens - PRIMARY METHOD for low-latency
     * @param messages Conversation history
     * @param options Streaming options including abort signal
     */
    generateStream(
        messages: LLMMessage[],
        options?: LLMStreamOptions
    ): AsyncIterable<string>;

    /**
     * Generate complete response (batch mode)
     * @param messages Conversation history
     */
    generate(messages: LLMMessage[]): Promise<string>;

    /**
     * Generate with full usage statistics
     */
    generateWithUsage(messages: LLMMessage[]): Promise<{ text: string; usage: LLMUsage }>;

    /**
     * Update LLM configuration
     */
    configure(config: Partial<LLMConfig>): void;

    /**
     * Get current configuration
     */
    getConfig(): LLMConfig;

    /**
     * Get available models
     */
    getModels(): Promise<string[]>;
}
