#!/bin/bash

# Voice Agent Model Setup Script
# Downloads and sets up required models for STT, TTS, and VAD

set -e

MODELS_DIR="./models"
PIPER_MODELS_DIR="$MODELS_DIR/piper"
WHISPER_MODELS_DIR="$MODELS_DIR/whisper"
VAD_MODELS_DIR="$MODELS_DIR/vad"

echo "═══════════════════════════════════════════════════════════════"
echo "        Voice Agent Model Setup"
echo "═══════════════════════════════════════════════════════════════"
echo ""

# Create directories
mkdir -p "$PIPER_MODELS_DIR"
mkdir -p "$WHISPER_MODELS_DIR"
mkdir -p "$VAD_MODELS_DIR"

# Function to download Piper voice
download_piper_voice() {
    local voice=$1
    local base_url="https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0"
    
    echo "📥 Downloading Piper voice: $voice"
    
    # Parse voice name: en_US-lessac-medium -> en/en_US/lessac/medium
    local lang_code=$(echo $voice | cut -d'-' -f1)      # en_US
    local lang_short=$(echo $lang_code | cut -d'_' -f1) # en
    local speaker=$(echo $voice | cut -d'-' -f2)        # lessac
    local quality=$(echo $voice | cut -d'-' -f3)        # medium
    
    local voice_path="${lang_short}/${lang_code}/${speaker}/${quality}"
    
    # Download ONNX model
    echo "  Downloading from: $base_url/$voice_path/${voice}.onnx"
    curl -L --fail -o "$PIPER_MODELS_DIR/${voice}.onnx" \
        "$base_url/$voice_path/${voice}.onnx" 2>/dev/null || {
            echo "⚠️  Primary URL failed, trying alternative..."
            # Try alternative structure
            curl -L --fail -o "$PIPER_MODELS_DIR/${voice}.onnx" \
                "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/voice-${voice}.onnx" 2>/dev/null || {
                    echo "❌ Failed to download $voice.onnx"
                    return 1
                }
        }
    
    # Download config JSON
    curl -L --fail -o "$PIPER_MODELS_DIR/${voice}.onnx.json" \
        "$base_url/$voice_path/${voice}.onnx.json" 2>/dev/null || true
    
    # Verify file size (should be > 1MB for real model)
    local file_size=$(stat -f%z "$PIPER_MODELS_DIR/${voice}.onnx" 2>/dev/null || stat -c%s "$PIPER_MODELS_DIR/${voice}.onnx" 2>/dev/null || echo "0")
    
    if [ "$file_size" -gt 1000000 ]; then
        echo "✅ Downloaded: $voice ($(echo "$file_size / 1048576" | bc)MB)"
    else
        echo "⚠️  File too small ($file_size bytes), download may have failed"
        rm -f "$PIPER_MODELS_DIR/${voice}.onnx" "$PIPER_MODELS_DIR/${voice}.onnx.json"
        return 1
    fi
}

# Parse arguments
case "$1" in
    "whisper-turbo"|"stt")
        echo "📥 Setting up Whisper Turbo (via faster-whisper)..."
        echo ""
        echo "The faster-whisper model will be downloaded automatically on first use."
        echo "Make sure you have faster-whisper installed:"
        echo ""
        echo "  pip install faster-whisper"
        echo ""
        echo "Models available:"
        echo "  - tiny, base, small, medium (general purpose)"
        echo "  - large-v3 (best accuracy)"
        echo "  - large-v3-turbo (best latency/accuracy balance)"
        echo "  - distil-large-v3 (fastest)"
        ;;
        
    "piper"|"piper-en"|"tts")
        echo "📥 Setting up Piper TTS voices..."
        echo ""
        
        # Download common English voices
        download_piper_voice "en_US-lessac-medium"
        download_piper_voice "en_US-amy-medium"
        
        echo ""
        echo "✅ Piper TTS setup complete!"
        echo ""
        echo "Available voices in $PIPER_MODELS_DIR"
        ls -la "$PIPER_MODELS_DIR"/*.onnx 2>/dev/null || echo "No models found"
        ;;
        
    "piper-all")
        echo "📥 Setting up all Piper TTS voices..."
        echo ""
        
        # English US
        download_piper_voice "en_US-lessac-medium"
        download_piper_voice "en_US-lessac-high"
        download_piper_voice "en_US-amy-medium"
        download_piper_voice "en_US-ryan-medium"
        
        # English UK
        download_piper_voice "en_GB-alan-medium"
        
        # Other languages
        download_piper_voice "de_DE-thorsten-medium"
        download_piper_voice "es_ES-carlfm-x_low"
        download_piper_voice "fr_FR-siwis-medium"
        download_piper_voice "it_IT-riccardo-x_low"
        
        echo ""
        echo "✅ All Piper voices downloaded!"
        ;;
        
    "vad"|"silero")
        echo "📥 Setting up Silero VAD..."
        echo ""
        echo "Silero VAD will be downloaded via torch.hub on first use."
        echo "Make sure you have PyTorch installed:"
        echo ""
        echo "  pip install torch"
        echo ""
        echo "Or use the ONNX version for faster inference:"
        echo ""
        echo "  pip install onnxruntime"
        echo ""
        
        # Download ONNX model
        curl -L -o "$VAD_MODELS_DIR/silero_vad.onnx" \
            "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx" 2>/dev/null
        
        if [ -f "$VAD_MODELS_DIR/silero_vad.onnx" ]; then
            echo "✅ Downloaded: silero_vad.onnx"
        fi
        ;;
        
    "all")
        echo "📥 Setting up all models..."
        echo ""
        SCRIPT_PATH="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
        bash "$SCRIPT_PATH" whisper-turbo
        echo ""
        bash "$SCRIPT_PATH" piper-en
        echo ""
        bash "$SCRIPT_PATH" vad
        echo ""
        echo "═══════════════════════════════════════════════════════════════"
        echo "✅ All models setup complete!"
        echo "═══════════════════════════════════════════════════════════════"
        ;;
        
    "docker")
        echo "🐳 Setting up Docker services..."
        echo ""
        
        # Check if Docker is installed
        if ! command -v docker &> /dev/null; then
            echo "❌ Docker not found. Please install Docker first."
            exit 1
        fi
        
        echo "Pulling required Docker images..."
        echo ""
        
        # Whisper ASR service
        docker pull onerahmet/openai-whisper-asr-webservice:latest
        
        # Piper TTS (Wyoming protocol)
        docker pull rhasspy/wyoming-piper:latest
        
        # Ollama (optional, for local LLM)
        docker pull ollama/ollama:latest
        
        echo ""
        echo "✅ Docker images pulled!"
        echo ""
        echo "To start services, run:"
        echo "  docker-compose -f docker/docker-compose.yml up -d"
        ;;
        
    *)
        echo "Usage: $0 <command>"
        echo ""
        echo "Commands:"
        echo "  whisper-turbo, stt   Setup Whisper STT (via faster-whisper)"
        echo "  piper, piper-en, tts Setup Piper TTS (English voices)"
        echo "  piper-all            Setup all Piper TTS voices"
        echo "  vad, silero          Setup Silero VAD"
        echo "  all                  Setup all models"
        echo "  docker               Pull Docker images for services"
        echo ""
        echo "Examples:"
        echo "  $0 all               # Setup everything"
        echo "  $0 piper-en          # Just Piper TTS English"
        echo "  $0 docker            # Pull Docker images"
        ;;
esac
