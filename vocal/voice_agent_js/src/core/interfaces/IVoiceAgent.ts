import { VoiceAgentOrchestrator } from '../domain/VoiceAgentOrchestrator';

export interface IVoiceAgent {
    orchestrator: VoiceAgentOrchestrator;
    start(): Promise<void>;
    stop(): Promise<void>;
}
