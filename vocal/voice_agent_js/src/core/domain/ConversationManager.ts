/**
 * ConversationManager - Multi-turn Dialog State Management
 * 
 * Handles:
 * - Conversation history per session
 * - User preferences and context
 * - Session state (current intent, entities)
 * - Memory persistence (Redis optional)
 */

import { EventEmitter } from 'events';

// ═══════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════

export interface ConversationMessage {
    role: 'user' | 'assistant' | 'system';
    content: string;
    timestamp: number;
    metadata?: {
        intent?: string;
        entities?: Record<string, string>;
        sentiment?: 'positive' | 'neutral' | 'negative';
        confidence?: number;
    };
}

export interface UserPreferences {
    favoriteSpirits: string[];
    dislikedIngredients: string[];
    preferredStyle: 'sweet' | 'sour' | 'strong' | 'light' | 'any';
    lastOrderedDrinks: string[];
}

export interface SessionState {
    currentIntent?: string;
    entities: Record<string, string>;
    pendingConfirmation?: {
        drinkName: string;
        recipe: any;
    };
    turnCount: number;
    lastActivityAt: number;
}

export interface ConversationSession {
    id: string;
    userId?: string;
    messages: ConversationMessage[];
    preferences: UserPreferences;
    state: SessionState;
    createdAt: number;
    updatedAt: number;
}

export interface ConversationManagerConfig {
    maxHistoryLength: number;      // Max messages to keep in memory
    sessionTimeoutMs: number;      // Session expires after this
    persistToRedis: boolean;       // Enable Redis persistence
    redisUrl?: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// ConversationManager Implementation
// ═══════════════════════════════════════════════════════════════════════════

export class ConversationManager extends EventEmitter {
    private sessions: Map<string, ConversationSession> = new Map();
    private config: ConversationManagerConfig;
    private cleanupInterval?: NodeJS.Timeout;

    constructor(config: Partial<ConversationManagerConfig> = {}) {
        super();
        this.config = {
            maxHistoryLength: config.maxHistoryLength ?? 20,
            sessionTimeoutMs: config.sessionTimeoutMs ?? 30 * 60 * 1000, // 30 minutes
            persistToRedis: config.persistToRedis ?? false,
            redisUrl: config.redisUrl,
        };

        // Start cleanup timer
        this.cleanupInterval = setInterval(() => this.cleanupExpiredSessions(), 60000);
        console.log('[ConversationManager] Initialized with config:', this.config);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Session Management
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Get or create a conversation session
     */
    getSession(sessionId: string): ConversationSession {
        let session = this.sessions.get(sessionId);

        if (!session) {
            session = this.createSession(sessionId);
            this.sessions.set(sessionId, session);
            this.emit('session_created', { sessionId });
        }

        // Update last activity
        session.state.lastActivityAt = Date.now();
        session.updatedAt = Date.now();

        return session;
    }

    private createSession(sessionId: string): ConversationSession {
        return {
            id: sessionId,
            messages: [],
            preferences: {
                favoriteSpirits: [],
                dislikedIngredients: [],
                preferredStyle: 'any',
                lastOrderedDrinks: [],
            },
            state: {
                entities: {},
                turnCount: 0,
                lastActivityAt: Date.now(),
            },
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
    }

    /**
     * End a session (e.g., user says "goodbye")
     */
    endSession(sessionId: string): void {
        const session = this.sessions.get(sessionId);
        if (session) {
            this.emit('session_ended', { sessionId, turnCount: session.state.turnCount });
            this.sessions.delete(sessionId);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Message Management
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Add a user message to the conversation
     */
    addUserMessage(sessionId: string, content: string, metadata?: ConversationMessage['metadata']): void {
        const session = this.getSession(sessionId);

        const message: ConversationMessage = {
            role: 'user',
            content,
            timestamp: Date.now(),
            metadata,
        };

        session.messages.push(message);
        session.state.turnCount++;

        // Trim history if too long
        this.trimHistory(session);

        this.emit('user_message', { sessionId, message });
    }

    /**
     * Add an assistant response to the conversation
     */
    addAssistantMessage(sessionId: string, content: string, metadata?: ConversationMessage['metadata']): void {
        const session = this.getSession(sessionId);

        const message: ConversationMessage = {
            role: 'assistant',
            content,
            timestamp: Date.now(),
            metadata,
        };

        session.messages.push(message);

        // Trim history if too long
        this.trimHistory(session);

        this.emit('assistant_message', { sessionId, message });
    }

    private trimHistory(session: ConversationSession): void {
        if (session.messages.length > this.config.maxHistoryLength) {
            // Keep system messages and recent conversation
            const systemMessages = session.messages.filter(m => m.role === 'system');
            const nonSystemMessages = session.messages.filter(m => m.role !== 'system');

            const keepCount = this.config.maxHistoryLength - systemMessages.length;
            session.messages = [
                ...systemMessages,
                ...nonSystemMessages.slice(-keepCount),
            ];
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Context Building for LLM
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Get conversation history formatted for LLM
     */
    getHistoryForLLM(sessionId: string, maxMessages: number = 10): Array<{ role: string; content: string }> {
        const session = this.getSession(sessionId);
        const recentMessages = session.messages.slice(-maxMessages);

        return recentMessages.map(m => ({
            role: m.role,
            content: m.content,
        }));
    }

    /**
     * Build context string including preferences and state
     */
    buildContextPrompt(sessionId: string): string {
        const session = this.getSession(sessionId);
        const parts: string[] = [];

        // Add preference context
        if (session.preferences.favoriteSpirits.length > 0) {
            parts.push(`User's favorite spirits: ${session.preferences.favoriteSpirits.join(', ')}`);
        }
        if (session.preferences.dislikedIngredients.length > 0) {
            parts.push(`User dislikes: ${session.preferences.dislikedIngredients.join(', ')}`);
        }
        if (session.preferences.lastOrderedDrinks.length > 0) {
            parts.push(`Recently ordered: ${session.preferences.lastOrderedDrinks.slice(-3).join(', ')}`);
        }

        // Add pending confirmation if any
        if (session.state.pendingConfirmation) {
            parts.push(`Pending order: ${session.state.pendingConfirmation.drinkName} (awaiting confirmation)`);
        }

        // Add entity context
        const entities = Object.entries(session.state.entities);
        if (entities.length > 0) {
            parts.push(`Current context: ${entities.map(([k, v]) => `${k}=${v}`).join(', ')}`);
        }

        return parts.length > 0 ? `[CONTEXT]\n${parts.join('\n')}\n[/CONTEXT]\n\n` : '';
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Preference Learning
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Update user preferences based on their order
     */
    updatePreferencesFromOrder(sessionId: string, drinkName: string, ingredients: string[]): void {
        const session = this.getSession(sessionId);

        // Add to recently ordered
        session.preferences.lastOrderedDrinks.push(drinkName);
        if (session.preferences.lastOrderedDrinks.length > 10) {
            session.preferences.lastOrderedDrinks.shift();
        }

        // Infer favorite spirits from ingredients
        const spirits = ['vodka', 'rum', 'gin', 'tequila', 'whiskey', 'bourbon'];
        for (const ingredient of ingredients) {
            const lowerIngredient = ingredient.toLowerCase();
            for (const spirit of spirits) {
                if (lowerIngredient.includes(spirit) && !session.preferences.favoriteSpirits.includes(spirit)) {
                    session.preferences.favoriteSpirits.push(spirit);
                }
            }
        }

        this.emit('preferences_updated', { sessionId, preferences: session.preferences });
    }

    /**
     * Record that user dislikes an ingredient
     */
    addDislikedIngredient(sessionId: string, ingredient: string): void {
        const session = this.getSession(sessionId);
        if (!session.preferences.dislikedIngredients.includes(ingredient)) {
            session.preferences.dislikedIngredients.push(ingredient);
            this.emit('preferences_updated', { sessionId, preferences: session.preferences });
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // State Management
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Set current intent for the session
     */
    setIntent(sessionId: string, intent: string): void {
        const session = this.getSession(sessionId);
        session.state.currentIntent = intent;
        this.emit('intent_changed', { sessionId, intent });
    }

    /**
     * Set an entity value
     */
    setEntity(sessionId: string, name: string, value: string): void {
        const session = this.getSession(sessionId);
        session.state.entities[name] = value;
    }

    /**
     * Set pending drink confirmation
     */
    setPendingConfirmation(sessionId: string, drinkName: string, recipe: any): void {
        const session = this.getSession(sessionId);
        session.state.pendingConfirmation = { drinkName, recipe };
        this.emit('confirmation_pending', { sessionId, drinkName });
    }

    /**
     * Clear pending confirmation
     */
    clearPendingConfirmation(sessionId: string): void {
        const session = this.getSession(sessionId);
        session.state.pendingConfirmation = undefined;
    }

    /**
     * Check if there's a pending confirmation
     */
    hasPendingConfirmation(sessionId: string): boolean {
        const session = this.sessions.get(sessionId);
        return !!session?.state.pendingConfirmation;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Cleanup
    // ─────────────────────────────────────────────────────────────────────────

    private cleanupExpiredSessions(): void {
        const now = Date.now();
        let expiredCount = 0;

        for (const [sessionId, session] of this.sessions) {
            if (now - session.state.lastActivityAt > this.config.sessionTimeoutMs) {
                this.sessions.delete(sessionId);
                expiredCount++;
            }
        }

        if (expiredCount > 0) {
            console.log(`[ConversationManager] Cleaned up ${expiredCount} expired sessions`);
        }
    }

    /**
     * Get session count for monitoring
     */
    getSessionCount(): number {
        return this.sessions.size;
    }

    /**
     * Shutdown the manager
     */
    shutdown(): void {
        if (this.cleanupInterval) {
            clearInterval(this.cleanupInterval);
        }
        this.sessions.clear();
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Singleton instance
// ═══════════════════════════════════════════════════════════════════════════
let instance: ConversationManager | null = null;

export function getConversationManager(config?: Partial<ConversationManagerConfig>): ConversationManager {
    if (!instance) {
        instance = new ConversationManager(config);
    }
    return instance;
}
