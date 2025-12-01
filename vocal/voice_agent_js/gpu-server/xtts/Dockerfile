FROM python:3.10-slim

RUN apt-get update && apt-get install -y \
    git \
    curl \
    libsndfile1 \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Download a reference voice sample (using Coqui's test file for now)
RUN curl -L -o reference.wav https://github.com/coqui-ai/TTS/raw/dev/TTS/tts/utils/assets/test_audio_files/test_voice.wav

# Accept Coqui TOS automatically by setting env var if needed, 
# but XTTS v2 is open model (CPML). 
# We need to agree to license. 
ENV COQUI_TOS_AGREED=1

COPY server.py .
# COPY reference.wav . # We downloaded it above

CMD ["python", "server.py"]
