#!/bin/bash

# Ensure the seeds file exists
if [ ! -f "nemo_seeds.jsonl" ]; then
    echo "Error: nemo_seeds.jsonl not found. Please run 'python3 prepare_nemo_seeds.py' first."
    exit 1
fi

# Define the image name
IMAGE="nvcr.io/nvidia/nemo-microservices/nemo-data-designer:latest"

echo "Starting NeMo Data Designer container..."
echo "Using config: bartender_rl_task.yaml"
echo "Using seeds: nemo_seeds.jsonl"
echo "Connecting to Ollama at http://host.docker.internal:11434/v1"

# Run the container
# -v $(pwd):/workspace: Mount current directory
# --add-host=host.docker.internal:host-gateway: Allow access to host localhost (for Ollama)
# --network host: Alternative for Linux, but host.docker.internal is better for Mac/Windows. 
# We use host.docker.internal for cross-platform compatibility where possible, 
# but on Linux --network host is often easier. Since user is on macOS, host.docker.internal is correct.

docker run --rm -it \
  -v "$(pwd):/workspace" \
  --add-host=host.docker.internal:host-gateway \
  $IMAGE \
  sdg generate \
    --config-path /workspace \
    --config-name bartender_rl_task
