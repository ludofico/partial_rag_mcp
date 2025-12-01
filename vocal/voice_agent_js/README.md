# Voice Agent JS

A low-latency, modular voice agent architecture built with Node.js and TypeScript.

## Architecture

This project follows **Clean Architecture** principles to ensure separation of concerns and easy interchangeability of components.

### Core Components

1.  **Orchestrator (`VoiceAgentOrchestrator`)**: The central brain that manages the data flow between services.
2.  **STT Service (`ISTTService`)**: Speech-to-Text interface. Converts audio streams to text events.
3.  **LLM Service (`ILLMService`)**: Large Language Model interface. Generates text responses from prompts.
4.  **TTS Service (`ITTSService`)**: Text-to-Speech interface. Converts text streams to audio streams.

### Data Flow (Streaming)

To achieve sub-0.5s Time to First Token (TTFT) and low latency audio output:

1.  **Audio Input**: WebSocket receives audio chunks from the client.
2.  **STT**: Audio chunks are streamed to the STT provider.
3.  **Orchestration**: The Orchestrator listens for `transcription` events (interim or final).
4.  **LLM**: Upon receiving a valid utterance, the text is streamed to the LLM.
5.  **TTS**: As the LLM yields text tokens, they are immediately forwarded to the TTS service.
6.  **Audio Output**: The TTS service yields audio buffers which are sent back to the client via WebSocket.

## Getting Started

### Prerequisites

- Node.js (v18+)
- npm

### Installation

1.  Install dependencies:

    ```bash
    npm install
    ```

2.  Start the server:
    ```bash
    npm run dev
    ```

### Usage

Connect to the WebSocket endpoint at `ws://localhost:3000/ws` and send binary audio data. The server will respond with binary audio data.

## Project Structure

```
src/
├── api/            # Interface adapters (WebSocket, REST)
├── config/         # Configuration files
├── core/           # Application Core
│   ├── domain/     # Business logic (Orchestrator)
│   └── interfaces/ # Port definitions (ISTTService, etc.)
├── infrastructure/ # Adapters (OpenAI, Deepgram, ElevenLabs, etc.)
└── index.ts        # Entry point
```

## Future Improvements

- Implement real providers (Deepgram for STT, OpenAI for LLM, ElevenLabs for TTS).
- Add Voice Activity Detection (VAD) to better handle interruptions.
- Implement speculative execution for faster responses.
