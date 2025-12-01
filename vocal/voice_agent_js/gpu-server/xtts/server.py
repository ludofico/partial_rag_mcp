from fastapi import FastAPI, HTTPException, Body
from pydantic import BaseModel
from TTS.api import TTS
import uvicorn
import os
import torch
import base64
import io
import numpy as np
from scipy.io.wavfile import write

app = FastAPI()

# Initialize TTS
device = "cuda" if torch.cuda.is_available() else "cpu"
print(f"Loading XTTS v2 on {device}...")
# This will download the model on first run
tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(device)
print("XTTS v2 loaded.")

class TTSRequest(BaseModel):
    text: str
    language: str = "it"

@app.post("/tts")
async def text_to_speech(request: TTSRequest):
    try:
        print(f"Generating TTS for: {request.text[:50]}...")
        # Generate audio using the reference file
        # XTTS returns a list of floats
        wav = tts.tts(text=request.text, speaker_wav="/app/reference.wav", language=request.language)
        
        # Convert to 16-bit PCM WAV
        # XTTS output is usually float32 in range [-1, 1]
        wav_np = np.array(wav)
        
        # Scale to int16
        wav_int16 = (wav_np * 32767).astype(np.int16)
        
        buffer = io.BytesIO()
        write(buffer, 24000, wav_int16) # XTTS v2 is 24kHz
        
        audio_base64 = base64.b64encode(buffer.getvalue()).decode('utf-8')
        
        return {"audio": audio_base64}
    except Exception as e:
        print(f"Error: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/health")
async def health():
    return {"status": "ok", "model": "xtts_v2", "device": device}

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8081)
