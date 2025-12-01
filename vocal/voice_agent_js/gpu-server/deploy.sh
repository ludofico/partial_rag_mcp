#!/bin/bash

# ═══════════════════════════════════════════════════════════════════════════
# GPU Voice Server - Deploy Script
# Deploys Whisper STT + Supertonic TTS to remote GPU server
# ═══════════════════════════════════════════════════════════════════════════

set -e

REMOTE_HOST="${1:-192.168.1.238}"
REMOTE_USER="${2:-$USER}"
REMOTE_DIR="/opt/voice-gpu-server"
LOCAL_DIR="$(dirname "$0")"

echo "═══════════════════════════════════════════════════════════════════════"
echo "🚀 Deploying GPU Voice Server to ${REMOTE_USER}@${REMOTE_HOST}"
echo "═══════════════════════════════════════════════════════════════════════"

# Step 1: Create remote directory
echo "[1/5] Creating remote directory..."
ssh "${REMOTE_USER}@${REMOTE_HOST}" "sudo mkdir -p ${REMOTE_DIR} && sudo chown \$USER:\$USER ${REMOTE_DIR}"

# Step 2: Copy server files
echo "[2/5] Copying server files..."
scp "${LOCAL_DIR}/package.json" "${LOCAL_DIR}/server.js" "${REMOTE_USER}@${REMOTE_HOST}:${REMOTE_DIR}/"

# Step 3: Copy Supertonic assets (if not exists on remote)
echo "[3/5] Checking Supertonic assets..."
ssh "${REMOTE_USER}@${REMOTE_HOST}" "[ -d ${REMOTE_DIR}/assets/onnx ] && echo 'Assets exist' || echo 'Need assets'"

ASSETS_EXIST=$(ssh "${REMOTE_USER}@${REMOTE_HOST}" "[ -d ${REMOTE_DIR}/assets/onnx ] && echo 'yes' || echo 'no'")

if [ "$ASSETS_EXIST" = "no" ]; then
    echo "[3/5] Copying Supertonic assets (this may take a while)..."
    
    # Check if local assets exist
    if [ -d "${LOCAL_DIR}/../tts-supertonic/assets" ]; then
        rsync -avz --progress "${LOCAL_DIR}/../tts-supertonic/assets/" "${REMOTE_USER}@${REMOTE_HOST}:${REMOTE_DIR}/assets/"
    else
        echo "⚠️  Local assets not found. Run on remote:"
        echo "    cd ${REMOTE_DIR}"
        echo "    git clone https://huggingface.co/Supertone/supertonic assets"
    fi
else
    echo "[3/5] Assets already exist on remote, skipping..."
fi

# Step 4: Install dependencies on remote
echo "[4/5] Installing dependencies..."
ssh "${REMOTE_USER}@${REMOTE_HOST}" "cd ${REMOTE_DIR} && npm install"

# Step 5: Create systemd service
echo "[5/5] Creating systemd service..."
ssh "${REMOTE_USER}@${REMOTE_HOST}" "sudo tee /etc/systemd/system/voice-gpu-server.service > /dev/null << 'EOF'
[Unit]
Description=GPU Voice Server (Whisper STT + Supertonic TTS)
After=network.target

[Service]
Type=simple
User=${REMOTE_USER}
WorkingDirectory=${REMOTE_DIR}
ExecStart=/usr/bin/node ${REMOTE_DIR}/server.js
Restart=on-failure
RestartSec=10
Environment=PORT=8080
Environment=WHISPER_URL=http://localhost:9000
Environment=WHISPER_MODEL=large-v3
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF"

ssh "${REMOTE_USER}@${REMOTE_HOST}" "sudo systemctl daemon-reload"

echo ""
echo "═══════════════════════════════════════════════════════════════════════"
echo "✅ Deployment complete!"
echo "═══════════════════════════════════════════════════════════════════════"
echo ""
echo "To start the service:"
echo "  ssh ${REMOTE_USER}@${REMOTE_HOST} 'sudo systemctl start voice-gpu-server'"
echo ""
echo "To enable on boot:"
echo "  ssh ${REMOTE_USER}@${REMOTE_HOST} 'sudo systemctl enable voice-gpu-server'"
echo ""
echo "To check status:"
echo "  ssh ${REMOTE_USER}@${REMOTE_HOST} 'sudo systemctl status voice-gpu-server'"
echo ""
echo "To view logs:"
echo "  ssh ${REMOTE_USER}@${REMOTE_HOST} 'sudo journalctl -u voice-gpu-server -f'"
echo ""
echo "Service will be available at: http://${REMOTE_HOST}:8080"
echo "═══════════════════════════════════════════════════════════════════════"
