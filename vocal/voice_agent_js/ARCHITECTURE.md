# Voice Agent Architecture

## 🎯 Goal: Sub-500ms Time-to-First-Token (TTFT)

A fully open-source, low-latency voice agent architecture designed for natural, human-like conversations. The system targets **< 500ms TTFT** to ensure users don't perceive delays.

---

## 📊 Latency Budget Breakdown

| Component            | Target Latency | Strategy                                        |
| -------------------- | -------------- | ----------------------------------------------- |
| **STT**              | < 100ms        | Streaming VAD + incremental transcription       |
| **LLM**              | < 300ms TTFT   | Fast inference (Groq) or local quantized models |
| **TTS**              | < 100ms        | Streaming synthesis, sentence-level chunking    |
| **Network/Overhead** | < 50ms         | WebSocket, edge deployment                      |
| **Total**            | **< 500ms**    | Parallel processing where possible              |

---

## 🏗️ Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              CLIENT                                          │
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────┐                      │
│  │  Microphone │───▶│ VAD Client  │───▶│  WebSocket  │                      │
│  └─────────────┘    └─────────────┘    └──────┬──────┘                      │
│                                                │                             │
│  ┌─────────────┐    ┌─────────────┐           │                             │
│  │   Speaker   │◀───│Audio Player │◀──────────│                             │
│  └─────────────┘    └─────────────┘           │                             │
└───────────────────────────────────────────────┼─────────────────────────────┘
                                                │
                        ════════════════════════╪════════════════════════════
                                                │ WebSocket (bidirectional)
                        ════════════════════════╪════════════════════════════
                                                │
┌───────────────────────────────────────────────▼─────────────────────────────┐
│                              SERVER                                          │
│                                                                              │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │                      ORCHESTRATOR                                     │   │
│  │  ┌────────────────────────────────────────────────────────────────┐  │   │
│  │  │                   Session Manager                               │  │   │
│  │  │  • Connection lifecycle    • Interruption handling              │  │   │
│  │  │  • Context management      • Conversation state                 │  │   │
│  │  └────────────────────────────────────────────────────────────────┘  │   │
│  │                                                                       │   │
│  │  ┌─────────────┐    ┌─────────────┐    ┌─────────────┐              │   │
│  │  │     STT     │───▶│     LLM     │───▶│     TTS     │              │   │
│  │  │  (Streaming)│    │  (Streaming)│    │  (Streaming)│              │   │
│  │  └─────────────┘    └─────────────┘    └─────────────┘              │   │
│  │         │                  │                  │                      │   │
│  │         ▼                  ▼                  ▼                      │   │
│  │  ┌─────────────┐    ┌─────────────┐    ┌─────────────┐              │   │
│  │  │   Whisper   │    │ Groq/Llama  │    │ Orpheus/    │              │   │
│  │  │   Turbo     │    │  /Qwen3     │    │ CosyVoice   │              │   │
│  │  └─────────────┘    └─────────────┘    └─────────────┘              │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 🔧 Recommended Open-Source Stack

### 1. Speech-to-Text (STT) - "The Ears"

| Model                      | Latency | WER   | VRAM | Best For                    |
| -------------------------- | ------- | ----- | ---- | --------------------------- |
| **Whisper Large V3 Turbo** | ~200ms  | 7.75% | ~6GB | Balance of speed/accuracy   |
| **Distil-Whisper**         | ~100ms  | ~8%   | ~5GB | Fastest option              |
| **Parakeet TDT 1.1B**      | <50ms   | ~8%   | ~4GB | Ultra low-latency streaming |
| **Moonshine**              | <100ms  | ~10%  | <2GB | Edge/mobile devices         |

**Recommendation**: Start with **Whisper Large V3 Turbo** via `faster-whisper` for the best balance. For sub-100ms latency, use **Parakeet TDT** or **Moonshine**.

**Node.js Integration Options**:

- `@xenova/transformers` - WebGPU/WASM Whisper
- Python subprocess with `faster-whisper`
- WebSocket to dedicated STT service (recommended for production)

### 2. Large Language Model (LLM) - "The Brain"

| Provider/Model           | TTFT   | Throughput   | Context | License         |
| ------------------------ | ------ | ------------ | ------- | --------------- |
| **Groq (Llama 3.3 70B)** | ~220ms | 800+ tok/s   | 128K    | API (free tier) |
| **Groq (Llama 3.1 8B)**  | ~100ms | 1000+ tok/s  | 128K    | API (free tier) |
| **Qwen3-8B (local)**     | ~300ms | 50-100 tok/s | 32K     | Apache 2.0      |
| **Llama 3.2 3B (local)** | ~150ms | 80-150 tok/s | 128K    | Llama License   |
| **Gemma 2 9B (local)**   | ~200ms | 60-120 tok/s | 8K      | Gemma License   |

**Recommendation**:

- **Production**: Use **Groq API** for fastest TTFT (~100-220ms)
- **Self-hosted**: **Qwen3-8B** or **Llama 3.2 3B** with vLLM/Ollama

**Latency Optimization Strategies**:

- Stream tokens immediately (don't wait for full response)
- Use smaller models for simple queries (model routing)
- Implement KV-cache for conversation context
- Use speculative decoding when possible

### 3. Text-to-Speech (TTS) - "The Voice"

| Model               | Latency  | Quality   | VRAM | License    |
| ------------------- | -------- | --------- | ---- | ---------- |
| **Orpheus TTS**     | 25-200ms | Excellent | ~4GB | Apache 2.0 |
| **CosyVoice2-0.5B** | ~150ms   | Excellent | ~2GB | Apache 2.0 |
| **Fish Speech 1.5** | ~200ms   | Very Good | ~4GB | Apache 2.0 |
| **Parler-TTS**      | ~300ms   | Good      | ~4GB | Apache 2.0 |
| **Piper TTS**       | <50ms    | Good      | <1GB | MIT        |
| **Coqui XTTS**      | ~400ms   | Excellent | ~6GB | CPML       |

**Recommendation**:

- **Ultra-low latency**: **Piper TTS** (neural, very fast)
- **Best quality**: **Orpheus TTS** or **CosyVoice2** with streaming
- **Voice cloning**: **Fish Speech** or **Coqui XTTS**

---

## 📁 Project Structure

```
voice_agent_js/
├── src/
│   ├── index.ts                    # Entry point
│   ├── api/
│   │   └── websocket/
│   │       ├── server.ts           # WebSocket server
│   │       ├── handlers/
│   │       │   ├── AudioHandler.ts # Audio stream handling
│   │       │   └── MessageHandler.ts
│   │       └── protocols/
│   │           └── VoiceProtocol.ts # Message types
│   ├── config/
│   │   ├── index.ts                # Configuration loader
│   │   ├── stt.config.ts
│   │   ├── llm.config.ts
│   │   └── tts.config.ts
│   ├── core/
│   │   ├── domain/
│   │   │   ├── VoiceAgentOrchestrator.ts
│   │   │   ├── ConversationManager.ts
│   │   │   ├── InterruptionHandler.ts
│   │   │   └── LatencyMonitor.ts
│   │   ├── interfaces/
│   │   │   ├── ISTTService.ts
│   │   │   ├── ILLMService.ts
│   │   │   ├── ITTSService.ts
│   │   │   ├── IVoiceAgent.ts
│   │   │   └── IVADService.ts
│   │   └── events/
│   │       ├── EventBus.ts
│   │       └── VoiceEvents.ts
│   ├── infrastructure/
│   │   ├── stt/
│   │   │   ├── WhisperSTTService.ts
│   │   │   ├── FasterWhisperService.ts
│   │   │   └── DeepgramSTTService.ts  # Fallback cloud option
│   │   ├── llm/
│   │   │   ├── GroqLLMService.ts
│   │   │   ├── OllamaLLMService.ts
│   │   │   └── OpenAILLMService.ts
│   │   ├── tts/
│   │   │   ├── OrpheusTTSService.ts
│   │   │   ├── PiperTTSService.ts
│   │   │   └── CosyVoiceTTSService.ts
│   │   └── vad/
│   │       ├── SileroVADService.ts
│   │       └── WebRTCVADService.ts
│   └── utils/
│       ├── AudioUtils.ts           # PCM conversion, resampling
│       ├── StreamUtils.ts          # Async iterator helpers
│       └── TimingUtils.ts          # Latency measurement
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
├── client/                         # Example web client
│   ├── index.html
│   └── js/
│       ├── AudioCapture.ts
│       ├── VADClient.ts
│       └── WebSocketClient.ts
├── docker/
│   ├── Dockerfile
│   └── docker-compose.yml
├── scripts/
│   ├── setup-models.sh             # Download models
│   └── benchmark.ts                # Latency benchmarking
├── package.json
├── tsconfig.json
├── .env.example
└── ARCHITECTURE.md
```

---

## 🔄 Data Flow & Pipeline

### Streaming Pipeline (Critical for Low Latency)

```
Audio In → VAD → STT → LLM → TTS → Audio Out
              ↓      ↓      ↓
           Stream  Stream  Stream
           tokens  tokens  chunks
```

**Key Optimization**: Each component streams its output to the next component as soon as data is available. No waiting for complete responses.

### Interruption Handling

```typescript
// When user starts speaking while agent is responding:
1. VAD detects speech_start
2. Orchestrator cancels current TTS playback
3. Orchestrator signals LLM to stop generation
4. STT continues processing new input
5. Pipeline resumes with new user utterance
```

---

## 💻 Core Implementation Patterns

### Enhanced Orchestrator with Latency Tracking

```typescript
// src/core/domain/VoiceAgentOrchestrator.ts

import { EventEmitter } from "events";
import { ISTTService } from "../interfaces/ISTTService";
import { ILLMService } from "../interfaces/ILLMService";
import { ITTSService } from "../interfaces/ITTSService";
import { IVADService } from "../interfaces/IVADService";

interface LatencyMetrics {
  sttLatency: number;
  llmTTFT: number;
  ttsLatency: number;
  totalLatency: number;
}

export class VoiceAgentOrchestrator extends EventEmitter {
  private isProcessing = false;
  private abortController: AbortController | null = null;
  private conversationHistory: Array<{ role: string; content: string }> = [];

  constructor(
    private sttService: ISTTService,
    private llmService: ILLMService,
    private ttsService: ITTSService,
    private vadService: IVADService
  ) {
    super();
    this.setupEventHandlers();
  }

  private setupEventHandlers(): void {
    // Handle interruptions
    this.vadService.on("speech_start", () => {
      if (this.isProcessing) {
        this.handleInterruption();
      }
    });
  }

  private handleInterruption(): void {
    console.log(
      "[Orchestrator] Interruption detected, canceling current response"
    );
    this.abortController?.abort();
    this.emit("interruption");
  }

  public async *processAudioStream(
    audioStream: AsyncIterable<Buffer>
  ): AsyncGenerator<Buffer, void, unknown> {
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    // Start timing
    const startTime = performance.now();
    let sttEndTime = 0;
    let llmFirstTokenTime = 0;
    let ttsFirstChunkTime = 0;

    try {
      // 1. STT: Convert audio to text (streaming)
      let transcription = "";
      for await (const text of this.sttService.transcribeStream(audioStream)) {
        if (signal.aborted) return;
        transcription += text;
        this.emit("partial_transcription", text);
      }

      sttEndTime = performance.now();
      console.log(`[STT] Latency: ${sttEndTime - startTime}ms`);

      if (!transcription.trim()) return;

      this.emit("transcription", transcription);
      this.conversationHistory.push({ role: "user", content: transcription });

      // 2. LLM: Generate response (streaming)
      this.isProcessing = true;
      let isFirstToken = true;
      let responseText = "";

      const llmStream = this.llmService.generateStream(
        this.conversationHistory,
        { signal }
      );

      // 3. TTS: Convert response to audio (streaming, sentence-level)
      const textBuffer: string[] = [];
      let currentSentence = "";

      for await (const token of llmStream) {
        if (signal.aborted) return;

        if (isFirstToken) {
          llmFirstTokenTime = performance.now();
          console.log(`[LLM] TTFT: ${llmFirstTokenTime - sttEndTime}ms`);
          isFirstToken = true;
        }

        responseText += token;
        currentSentence += token;

        // Stream TTS at sentence boundaries for natural speech
        if (this.isSentenceEnd(currentSentence)) {
          const sentence = currentSentence.trim();
          currentSentence = "";

          // Stream TTS chunks
          for await (const audioChunk of this.ttsService.synthesizeStream(
            sentence
          )) {
            if (signal.aborted) return;

            if (ttsFirstChunkTime === 0) {
              ttsFirstChunkTime = performance.now();
              console.log(
                `[TTS] First chunk: ${ttsFirstChunkTime - llmFirstTokenTime}ms`
              );
              console.log(`[Total] TTFT: ${ttsFirstChunkTime - startTime}ms`);
            }

            yield audioChunk;
          }
        }
      }

      // Process remaining text
      if (currentSentence.trim()) {
        for await (const audioChunk of this.ttsService.synthesizeStream(
          currentSentence
        )) {
          if (signal.aborted) return;
          yield audioChunk;
        }
      }

      this.conversationHistory.push({
        role: "assistant",
        content: responseText,
      });
    } finally {
      this.isProcessing = false;
      this.abortController = null;
    }
  }

  private isSentenceEnd(text: string): boolean {
    return /[.!?]\s*$/.test(text) || text.length > 100; // Also chunk long text
  }
}
```

### Enhanced STT Interface with Streaming

```typescript
// src/core/interfaces/ISTTService.ts

import { EventEmitter } from "events";

export interface STTEvent {
  type: "speech_start" | "speech_end" | "partial" | "final";
  text?: string;
  confidence?: number;
  timestamp?: number;
}

export interface STTConfig {
  language?: string;
  model?: "tiny" | "base" | "small" | "medium" | "large" | "turbo";
  vadEnabled?: boolean;
  vadThreshold?: number;
}

export interface ISTTService extends EventEmitter {
  /**
   * Streaming transcription - yields partial results
   */
  transcribeStream(audioStream: AsyncIterable<Buffer>): AsyncIterable<string>;

  /**
   * Single audio buffer transcription
   */
  transcribe(audio: Buffer): Promise<string>;

  /**
   * Update configuration
   */
  configure(config: Partial<STTConfig>): void;
}
```

### Enhanced LLM Interface

```typescript
// src/core/interfaces/ILLMService.ts

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMConfig {
  model: string;
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
}

export interface LLMStreamOptions {
  signal?: AbortSignal;
  onFirstToken?: () => void;
}

export interface ILLMService {
  /**
   * Stream response tokens
   */
  generateStream(
    messages: LLMMessage[],
    options?: LLMStreamOptions
  ): AsyncIterable<string>;

  /**
   * Generate complete response
   */
  generate(messages: LLMMessage[]): Promise<string>;

  /**
   * Update configuration
   */
  configure(config: Partial<LLMConfig>): void;
}
```

### Enhanced TTS Interface

```typescript
// src/core/interfaces/ITTSService.ts

export interface TTSConfig {
  voice?: string;
  speed?: number;
  sampleRate?: number;
  format?: "pcm" | "mp3" | "opus";
}

export interface ITTSService {
  /**
   * Stream audio chunks from text
   */
  synthesizeStream(text: string): AsyncIterable<Buffer>;

  /**
   * Batch synthesis for a text stream
   */
  synthesizeTextStream(
    textStream: AsyncIterable<string>
  ): AsyncIterable<Buffer>;

  /**
   * Synthesize complete audio
   */
  synthesize(text: string): Promise<Buffer>;

  /**
   * Update configuration
   */
  configure(config: Partial<TTSConfig>): void;

  /**
   * Get available voices
   */
  getVoices(): Promise<string[]>;
}
```

---

## 🌐 WebSocket Protocol

### Message Types

```typescript
// src/api/websocket/protocols/VoiceProtocol.ts

// Client → Server
export type ClientMessage =
  | { type: "audio_chunk"; data: string; timestamp: number } // base64 PCM
  | { type: "config"; config: SessionConfig }
  | { type: "end_of_speech" }
  | { type: "cancel" };

// Server → Client
export type ServerMessage =
  | { type: "audio_chunk"; data: string; timestamp: number }
  | { type: "transcription"; text: string; isFinal: boolean }
  | { type: "response_text"; text: string; isFinal: boolean }
  | { type: "latency_metrics"; metrics: LatencyMetrics }
  | { type: "error"; message: string; code: string }
  | { type: "ready" };

export interface SessionConfig {
  sttModel?: string;
  llmModel?: string;
  ttsVoice?: string;
  language?: string;
  systemPrompt?: string;
}
```

---

## ⚡ Latency Optimization Techniques

### 1. Parallel Processing

```typescript
// Start TTS as soon as first sentence is complete
// Don't wait for full LLM response
```

### 2. Speculative Execution

```typescript
// Pre-warm TTS with common acknowledgments
const warmupPhrases = ["I understand.", "Let me help.", "Sure!"];
await ttsService.preload(warmupPhrases);
```

### 3. Adaptive VAD

```typescript
// Shorter silence threshold for fast responses
const vadConfig = {
  silenceThreshold: 300, // ms - shorter = faster response
  minSpeechDuration: 100, // ms
};
```

### 4. Model Selection Based on Query Complexity

```typescript
// Route simple queries to faster models
function selectModel(query: string): string {
  const simplePatterns = /^(yes|no|okay|thanks|hello|bye)/i;
  return simplePatterns.test(query) ? "llama-3.2-3b" : "llama-3.3-70b";
}
```

### 5. Connection Pooling

```typescript
// Keep persistent connections to all services
class ServicePool {
  private sttPool: Pool<ISTTService>;
  private llmPool: Pool<ILLMService>;
  private ttsPool: Pool<ITTSService>;
}
```

---

## 🐳 Deployment Architecture

### Docker Compose Setup

```yaml
# docker/docker-compose.yml
version: "3.8"

services:
  voice-agent:
    build: .
    ports:
      - "3000:3000"
    environment:
      - GROQ_API_KEY=${GROQ_API_KEY}
      - STT_SERVICE=faster-whisper
      - TTS_SERVICE=piper
    depends_on:
      - stt-service
      - tts-service

  stt-service:
    image: onerahmet/openai-whisper-asr-webservice:latest
    ports:
      - "9000:9000"
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]

  tts-service:
    image: rhasspy/piper:latest
    ports:
      - "5000:5000"
    volumes:
      - ./models/piper:/models

  ollama: # Optional: local LLM
    image: ollama/ollama:latest
    ports:
      - "11434:11434"
    volumes:
      - ollama_data:/root/.ollama
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]

volumes:
  ollama_data:
```

---

## 📈 Benchmarking

```typescript
// scripts/benchmark.ts

interface BenchmarkResult {
  sttLatency: number[];
  llmTTFT: number[];
  ttsLatency: number[];
  totalTTFT: number[];
  p50: number;
  p95: number;
  p99: number;
}

async function runBenchmark(
  iterations: number = 100
): Promise<BenchmarkResult> {
  const results: number[] = [];

  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    // Run pipeline with test audio
    await runTestPipeline();
    results.push(performance.now() - start);
  }

  return {
    totalTTFT: results,
    p50: percentile(results, 50),
    p95: percentile(results, 95),
    p99: percentile(results, 99),
    // ... other metrics
  };
}
```

---

## 🚀 Getting Started

### 1. Install Dependencies

```bash
npm install
```

### 2. Setup Models

```bash
# Download STT model
./scripts/setup-models.sh whisper-turbo

# Download TTS model
./scripts/setup-models.sh piper-en

# Or use Docker
docker-compose up -d
```

### 3. Configure Environment

```bash
cp .env.example .env
# Edit .env with your API keys
```

### 4. Run Development Server

```bash
npm run dev
```

### 5. Benchmark Latency

```bash
npm run benchmark
```

---

## 📚 References

- [OpenAI Whisper](https://github.com/openai/whisper)
- [Faster Whisper](https://github.com/guillaumekln/faster-whisper)
- [Groq Cloud](https://groq.com/) - Fastest LLM inference
- [Orpheus TTS](https://github.com/canopyai/orpheus-tts)
- [Piper TTS](https://github.com/rhasspy/piper)
- [CosyVoice](https://github.com/FunAudioLLM/CosyVoice)
- [Silero VAD](https://github.com/snakers4/silero-vad)

---

## 🎯 Target Metrics

| Metric                | Target  | Current |
| --------------------- | ------- | ------- |
| TTFT (Total)          | < 500ms | TBD     |
| STT Latency           | < 100ms | TBD     |
| LLM TTFT              | < 300ms | TBD     |
| TTS First Chunk       | < 100ms | TBD     |
| Interruption Response | < 100ms | TBD     |

---

_Architecture Version: 1.0.0_
_Last Updated: November 2025_
