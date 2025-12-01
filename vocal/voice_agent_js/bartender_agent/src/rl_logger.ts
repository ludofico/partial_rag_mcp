import fs from 'fs';
import path from 'path';
import { CONFIG } from './config.js';

// Ensure log directory exists
if (!fs.existsSync(CONFIG.LOG_DIR)) {
    fs.mkdirSync(CONFIG.LOG_DIR, { recursive: true });
}

export interface RLEvent {
    traceId: string;
    timestamp: number;
    phase: 'search' | 'draft' | 'validate' | 'polish' | 'knowledge' | 'unknown';
    state: any; // Input arguments, context
    action: string; // Tool name or internal action
    outcome: any; // Result, error, or success status
    reward?: number; // Optional immediate reward signal
}

export class RLLogger {
    private logFile: string;

    constructor() {
        const date = new Date().toISOString().split('T')[0];
        this.logFile = path.join(CONFIG.LOG_DIR, `rl_events_${date}.jsonl`);
    }

    log(event: Omit<RLEvent, 'timestamp'>) {
        const fullEvent: RLEvent = {
            ...event,
            timestamp: Date.now(),
        };

        const line = JSON.stringify(fullEvent) + '\n';

        try {
            fs.appendFileSync(this.logFile, line);
        } catch (err) {
            console.error("Failed to write to RL log:", err);
        }
    }
}

export const rlLogger = new RLLogger();
