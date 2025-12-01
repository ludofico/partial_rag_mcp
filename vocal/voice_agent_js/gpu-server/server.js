/**
 * GPU Voice Server - Whisper STT + Supertonic TTS
 * Runs on server with GPU (192.168.1.238)
 *
 * Endpoints:
 * - POST /stt - Speech-to-Text (accepts audio/wav)
 * - POST /tts - Text-to-Speech (accepts JSON {text, voice?})
 * - POST /tts/stream - TTS with chunked streaming
 * - WS /stt/stream - Real-time STT streaming via WebSocket
 * - GET /health - Health check
 */

import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

// Dynamic import for ONNX runtime - try different backends
let ort;
async function loadOnnxRuntime() {
  // Try onnxruntime-node first (native, faster)
  try {
    ort = await import("onnxruntime-node");
    console.log("[ONNX] Using onnxruntime-node");
    return;
  } catch (e) {
    console.log("[ONNX] onnxruntime-node not available, trying web...");
  }

  // Fallback to onnxruntime-web (WASM, works everywhere)
  try {
    ort = await import("onnxruntime-web");
    console.log("[ONNX] Using onnxruntime-web (WASM)");
    return;
  } catch (e) {
    console.log("[ONNX] onnxruntime-web not available");
  }

  throw new Error(
    "No ONNX runtime available. Install onnxruntime-node or onnxruntime-web"
  );
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 8080;
const WHISPER_URL = process.env.WHISPER_URL || "http://localhost:9000";
// Whisper model: tiny, base, small, medium, large-v2, large-v3
const WHISPER_MODEL = process.env.WHISPER_MODEL || "large-v3";

// ═══════════════════════════════════════════════════════════════════════════
// Supertonic TTS Engine (ONNX)
// ═══════════════════════════════════════════════════════════════════════════

class UnicodeProcessor {
  constructor(unicodeIndexerJsonPath) {
    this.indexer = JSON.parse(fs.readFileSync(unicodeIndexerJsonPath, "utf8"));
  }

  preprocessText(text) {
    text = text.normalize("NFKD");

    // Remove emojis
    const emojiPattern =
      /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;
    text = text.replace(emojiPattern, "");

    // Replace various dashes and symbols
    const replacements = [
      ["–", "-"],
      ["‑", "-"],
      ["—", "-"],
      ["¯", " "],
      ["_", " "],
      ['"', '"'],
      ['"', '"'],
      ["\u2018", "'"],
      ["\u2019", "'"],
      ["´", "'"],
      ["`", "'"],
      ["[", " "],
      ["]", " "],
      ["|", " "],
      ["/", " "],
      ["#", " "],
      ["→", " "],
      ["←", " "],
    ];
    for (const [k, v] of replacements) {
      text = text.replaceAll(k, v);
    }

    // Remove combining diacritics
    text = text.replace(
      /[\u0302\u0303\u0304\u0305\u0306\u0307\u0308\u030A\u030B\u030C\u0327\u0328\u0329\u032A\u032B\u032C\u032D\u032E\u032F]/g,
      ""
    );

    // Remove special symbols
    text = text.replace(/[♥☆♡©\\]/g, "");

    // Replace known expressions
    text = text.replaceAll("@", " at ");
    text = text.replaceAll("e.g.,", "for example, ");
    text = text.replaceAll("i.e.,", "that is, ");

    // Fix spacing
    text = text
      .replace(/ ,/g, ",")
      .replace(/ \./g, ".")
      .replace(/ !/g, "!")
      .replace(/ \?/, "?")
      .replace(/ ;/g, ";")
      .replace(/ :/g, ":")
      .replace(/ '/g, "'");

    text = text.replace(/\s+/g, " ").trim();

    if (!/[.!?;:,'\"')\]}…。」』】〉》›»]$/.test(text)) {
      text += ".";
    }

    return text;
  }

  call(textList) {
    const processedTexts = textList.map((t) => this.preprocessText(t));
    const textIdsLengths = processedTexts.map((t) => t.length);
    const maxLen = Math.max(...textIdsLengths);

    const textIds = [];
    for (const text of processedTexts) {
      const row = new Array(maxLen).fill(0);
      for (let j = 0; j < text.length; j++) {
        row[j] = this.indexer[text.charCodeAt(j)] || 0;
      }
      textIds.push(row);
    }

    const textMask = this.lengthToMask(textIdsLengths, maxLen);
    return { textIds, textMask };
  }

  lengthToMask(lengths, maxLen) {
    return lengths.map((len) => {
      const mask = new Array(maxLen).fill(0);
      for (let i = 0; i < len; i++) mask[i] = 1;
      return mask;
    });
  }
}

class Style {
  constructor(ttl, dp) {
    this.ttl = ttl;
    this.dp = dp;
  }
}

class TextToSpeechEngine {
  constructor(
    cfgs,
    textProcessor,
    dpOrt,
    textEncOrt,
    vectorEstOrt,
    vocoderOrt
  ) {
    this.cfgs = cfgs;
    this.textProcessor = textProcessor;
    this.dpOrt = dpOrt;
    this.textEncOrt = textEncOrt;
    this.vectorEstOrt = vectorEstOrt;
    this.vocoderOrt = vocoderOrt;
    this.sampleRate = cfgs.ae.sample_rate;
    this.baseChunkSize = cfgs.ae.base_chunk_size;
    this.chunkCompressFactor = cfgs.ttl.chunk_compress_factor;
    this.ldim = cfgs.ttl.latent_dim;
  }

  sampleNoisyLatent(duration) {
    const wavLenMax = Math.max(...duration) * this.sampleRate;
    const wavLengths = duration.map((d) => Math.floor(d * this.sampleRate));
    const chunkSize = this.baseChunkSize * this.chunkCompressFactor;
    const latentLen = Math.floor((wavLenMax + chunkSize - 1) / chunkSize);
    const latentDim = this.ldim * this.chunkCompressFactor;

    const noisyLatent = [];
    for (let b = 0; b < duration.length; b++) {
      const batch = [];
      for (let d = 0; d < latentDim; d++) {
        const row = [];
        for (let t = 0; t < latentLen; t++) {
          const eps = 1e-10;
          const u1 = Math.max(eps, Math.random());
          const u2 = Math.random();
          row.push(
            Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2)
          );
        }
        batch.push(row);
      }
      noisyLatent.push(batch);
    }

    const latentMask = this.getLatentMask(wavLengths, latentLen);

    for (let b = 0; b < noisyLatent.length; b++) {
      for (let d = 0; d < noisyLatent[b].length; d++) {
        for (let t = 0; t < noisyLatent[b][d].length; t++) {
          noisyLatent[b][d][t] *= latentMask[b][0][t];
        }
      }
    }

    return { noisyLatent, latentMask };
  }

  getLatentMask(wavLengths, latentLen) {
    const chunkSize = this.baseChunkSize * this.chunkCompressFactor;
    return wavLengths.map((len) => {
      const latLen = Math.floor((len + chunkSize - 1) / chunkSize);
      const mask = new Array(latentLen).fill(0);
      for (let i = 0; i < latLen; i++) mask[i] = 1;
      return [mask];
    });
  }

  async synthesize(text, style, totalStep = 2, speed = 1.05) {
    const textList = [text];
    const bsz = 1;

    const { textIds, textMask } = this.textProcessor.call(textList);
    const seqLen = textIds[0].length;

    // Log model input names for debugging (only first time)
    if (!this._loggedInputs) {
      console.log("[TTS] DP model inputs:", this.dpOrt.inputNames);
      console.log("[TTS] TextEnc model inputs:", this.textEncOrt.inputNames);
      console.log("[TTS] VecEst model inputs:", this.vectorEstOrt.inputNames);
      this._loggedInputs = true;
    }

    // Create tensors with rank 3 for text_mask: [batch, 1, seq_len]
    const textIdsTensor = new ort.Tensor(
      "int64",
      BigInt64Array.from(textIds.flat().map((x) => BigInt(x))),
      [bsz, seqLen]
    );
    const textMaskTensor = new ort.Tensor(
      "float32",
      Float32Array.from(textMask.flat()),
      [bsz, 1, seqLen] // Rank 3!
    );

    // Duration prediction
    const dpInputs = {
      text_ids: textIdsTensor,
      text_mask: textMaskTensor,
    };

    // Add style with correct key name
    if (this.dpOrt.inputNames.includes("style_dp")) {
      dpInputs.style_dp = style.dp;
    } else {
      dpInputs.style = style.dp;
    }

    const dpResults = await this.dpOrt.run(dpInputs);
    const durationData = dpResults["duration"].data;
    const duration = Array.from(durationData).map((d) => d / speed);

    // Debug duration
    console.log(
      `[TTS] Duration predictor output: ${duration[0].toFixed(
        3
      )}s (raw: ${durationData[0].toFixed(3)})`
    );
    console.log(
      `[TTS] Text length: ${seqLen} chars, wavLen: ${Math.floor(
        duration[0] * this.sampleRate
      )} samples`
    );

    // Text encoding
    const textEncInputs = {
      text_ids: textIdsTensor,
      text_mask: textMaskTensor,
    };

    // Add style with correct key name
    if (this.textEncOrt.inputNames.includes("style_ttl")) {
      textEncInputs.style_ttl = style.ttl;
    } else if (this.textEncOrt.inputNames.includes("style")) {
      textEncInputs.style = style.ttl;
    } else {
      textEncInputs.style = style.ttl;
    }

    const textEncResults = await this.textEncOrt.run(textEncInputs);

    // Debug: log output names
    if (!this._loggedOutputs) {
      console.log("[TTS] TextEnc output names:", Object.keys(textEncResults));
      this._loggedOutputs = true;
    }

    // Get text_encoded with correct key (might be 'text_encoded' or 'text_emb')
    const textEncoded =
      textEncResults["text_encoded"] ||
      textEncResults["text_emb"] ||
      Object.values(textEncResults)[0];

    if (!textEncoded) {
      throw new Error(
        `TextEncoder returned no output. Keys: ${Object.keys(textEncResults)}`
      );
    }

    // Sample noisy latent
    const { noisyLatent, latentMask } = this.sampleNoisyLatent(duration);
    const latentDim = this.ldim * this.chunkCompressFactor;
    const latentLen = noisyLatent[0][0].length;

    // Denoising steps
    let latent = noisyLatent;
    for (let step = 0; step < totalStep; step++) {
      // Build vecEst inputs with all required fields:
      // noisy_latent, text_emb, style_ttl, latent_mask, text_mask, current_step, total_step
      const vecEstInputs = {
        noisy_latent: new ort.Tensor(
          "float32",
          Float32Array.from(latent.flat(Infinity)),
          [bsz, latentDim, latentLen]
        ),
        text_emb: textEncoded,
        style_ttl: style.ttl,
        latent_mask: new ort.Tensor(
          "float32",
          Float32Array.from(latentMask.flat(Infinity)),
          [bsz, 1, latentLen]
        ),
        text_mask: textMaskTensor,
        current_step: new ort.Tensor("float32", Float32Array.from([step]), [1]),
        total_step: new ort.Tensor("float32", Float32Array.from([totalStep]), [
          1,
        ]),
      };

      const vecEstResults = await this.vectorEstOrt.run(vecEstInputs);

      // Debug output names
      if (!this._loggedVecEstOutputs) {
        console.log("[TTS] VecEst output names:", Object.keys(vecEstResults));
        this._loggedVecEstOutputs = true;
      }

      // Get denoised_latent - the output IS the new latent (not a velocity field!)
      const denoisedLatentTensor =
        vecEstResults["denoised_latent"] ||
        vecEstResults["vector_field"] ||
        vecEstResults["output"] ||
        Object.values(vecEstResults)[0];
      if (!denoisedLatentTensor) {
        throw new Error(
          `VectorEstimator returned no output. Keys: ${Object.keys(
            vecEstResults
          )}`
        );
      }
      const denoisedLatent = denoisedLatentTensor.data;

      // Replace latent with denoised output (NOT velocity integration!)
      let idx = 0;
      for (let b = 0; b < bsz; b++) {
        for (let d = 0; d < latentDim; d++) {
          for (let l = 0; l < latentLen; l++) {
            latent[b][d][l] = denoisedLatent[idx++];
          }
        }
      }
    }

    // Vocoder - only needs latent input (per official implementation)
    const vocoderInputs = {
      latent: new ort.Tensor(
        "float32",
        Float32Array.from(latent.flat(Infinity)),
        [bsz, latentDim, latentLen]
      ),
    };
    const vocoderResults = await this.vocoderOrt.run(vocoderInputs);

    // Debug vocoder outputs
    if (!this._loggedVocoderOutputs) {
      console.log("[TTS] Vocoder output names:", Object.keys(vocoderResults));
      this._loggedVocoderOutputs = true;
    }

    // Output key is wav_tts (per official implementation)
    const wavTensor =
      vocoderResults["wav_tts"] ||
      vocoderResults["wav"] ||
      vocoderResults["audio"] ||
      Object.values(vocoderResults)[0];
    if (!wavTensor) {
      throw new Error(
        `Vocoder returned no output. Keys: ${Object.keys(vocoderResults)}`
      );
    }
    const wav = wavTensor.data;

    // Debug vocoder output
    console.log(
      `[TTS] Vocoder output shape: [${
        wavTensor.dims?.join(", ") || "unknown"
      }], samples: ${wav.length}`
    );
    const wavMin = Math.min(...Array.from(wav).slice(0, 10000));
    const wavMax = Math.max(...Array.from(wav).slice(0, 10000));
    console.log(
      `[TTS] Wav range: [${wavMin.toFixed(4)}, ${wavMax.toFixed(4)}]`
    );

    // Trim to actual duration (remove padding)
    const actualSamples = Math.floor(duration[0] * this.sampleRate);
    const trimmedWav = wav.slice(0, actualSamples);
    console.log(
      `[TTS] Trimmed from ${wav.length} to ${trimmedWav.length} samples`
    );

    return { wav: trimmedWav, duration };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Server Setup
// ═══════════════════════════════════════════════════════════════════════════

const server = Fastify({ logger: true });

let ttsEngine = null;
let voiceStyles = {};

async function initTTS() {
  const assetsPath = path.join(__dirname, "assets");
  const onnxDir = path.join(assetsPath, "onnx");

  console.log("[TTS] Loading Supertonic models...");

  // Load configs
  const cfgs = JSON.parse(
    fs.readFileSync(path.join(onnxDir, "tts.json"), "utf8")
  );

  // Load ONNX models - try GPU first, fallback to CPU
  let opts = {};

  // Check available execution providers
  console.log("[TTS] Checking ONNX execution providers...");

  // Try to create a simple session to detect available backends
  try {
    // Default CPU-only options (most compatible)
    opts = {
      executionProviders: ["cpu"],
    };

    // Test if CUDA is available
    try {
      const testOpts = { executionProviders: ["cuda", "cpu"] };
      const testSession = await ort.InferenceSession.create(
        path.join(onnxDir, "duration_predictor.onnx"),
        testOpts
      );
      await testSession.release();
      opts = testOpts;
      console.log("[TTS] Using CUDA + CPU execution providers");
    } catch (cudaErr) {
      console.log("[TTS] CUDA not available, using CPU only");
    }
  } catch (err) {
    console.log("[TTS] Using default execution providers");
    opts = {};
  }

  try {
    const [dpOrt, textEncOrt, vectorEstOrt, vocoderOrt] = await Promise.all([
      ort.InferenceSession.create(
        path.join(onnxDir, "duration_predictor.onnx"),
        opts
      ),
      ort.InferenceSession.create(
        path.join(onnxDir, "text_encoder.onnx"),
        opts
      ),
      ort.InferenceSession.create(
        path.join(onnxDir, "vector_estimator.onnx"),
        opts
      ),
      ort.InferenceSession.create(path.join(onnxDir, "vocoder.onnx"), opts),
    ]);

    const textProcessor = new UnicodeProcessor(
      path.join(onnxDir, "unicode_indexer.json")
    );
    ttsEngine = new TextToSpeechEngine(
      cfgs,
      textProcessor,
      dpOrt,
      textEncOrt,
      vectorEstOrt,
      vocoderOrt
    );

    console.log(`[TTS] Engine ready (sample rate: ${ttsEngine.sampleRate}Hz)`);

    // Load voice styles
    const voiceStylesDir = path.join(assetsPath, "voice_styles");

    if (!fs.existsSync(voiceStylesDir)) {
      console.error(
        `[TTS] Voice styles directory not found: ${voiceStylesDir}`
      );
      console.log(
        `[TTS] Please download voice styles from Hugging Face: https://huggingface.co/Supertone/supertonic`
      );
      throw new Error(`Voice styles directory not found: ${voiceStylesDir}`);
    }

    const files = fs
      .readdirSync(voiceStylesDir)
      .filter((f) => f.endsWith(".json"));

    if (files.length === 0) {
      console.error(`[TTS] No voice style files found in: ${voiceStylesDir}`);
      throw new Error(`No voice style files found in: ${voiceStylesDir}`);
    }

    console.log(
      `[TTS] Found ${files.length} voice style files: ${files.join(", ")}`
    );

    for (const file of files) {
      const voiceId = file.replace(".json", "");
      const filePath = path.join(voiceStylesDir, file);

      try {
        const voiceStyle = JSON.parse(fs.readFileSync(filePath, "utf8"));

        // Validate voice style structure
        if (!voiceStyle.style_ttl || !voiceStyle.style_dp) {
          console.warn(
            `[TTS] Skipping invalid voice file ${file}: missing style_ttl or style_dp`
          );
          continue;
        }

        if (!voiceStyle.style_ttl.data || !voiceStyle.style_dp.data) {
          console.warn(
            `[TTS] Skipping invalid voice file ${file}: missing data in style_ttl or style_dp`
          );
          continue;
        }

        // Get shape from data structure (3D array: [batch][dim1][dim2])
        // Or from explicit shape field if present
        const ttlData3D = voiceStyle.style_ttl.data;
        const dpData3D = voiceStyle.style_dp.data;

        // Infer shape from array structure
        const ttlShape = voiceStyle.style_ttl.shape || [
          ttlData3D[0].length,
          ttlData3D[0][0].length,
        ];
        const dpShape = voiceStyle.style_dp.shape || [
          dpData3D[0].length,
          dpData3D[0][0].length,
        ];

        const ttlData = ttlData3D.flat(Infinity);
        const dpData = dpData3D.flat(Infinity);

        console.log(
          `[TTS] Voice ${voiceId}: ttl shape [1, ${ttlShape[0]}, ${ttlShape[1]}], dp shape [1, ${dpShape[0]}, ${dpShape[1]}]`
        );

        voiceStyles[voiceId] = new Style(
          new ort.Tensor("float32", Float32Array.from(ttlData), [
            1,
            ttlShape[0],
            ttlShape[1],
          ]),
          new ort.Tensor("float32", Float32Array.from(dpData), [
            1,
            dpShape[0],
            dpShape[1],
          ])
        );

        console.log(`[TTS] Loaded voice: ${voiceId}`);
      } catch (voiceErr) {
        console.error(`[TTS] Error loading voice ${file}:`, voiceErr.message);
      }
    }

    if (Object.keys(voiceStyles).length === 0) {
      throw new Error("No valid voice styles loaded");
    }

    console.log(
      `[TTS] Loaded ${
        Object.keys(voiceStyles).length
      } voice styles: ${Object.keys(voiceStyles).join(", ")}`
    );
  } catch (err) {
    console.error("[TTS] Failed to initialize:", err);
    throw err;
  }
}

function float32ToWav(audioData, sampleRate) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = (audioData.length * bitsPerSample) / 8;

  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < audioData.length; i++) {
    const sample = Math.max(-1, Math.min(1, audioData[i]));
    buffer.writeInt16LE(Math.floor(sample * 32767), 44 + i * 2);
  }

  return buffer;
}

// ═══════════════════════════════════════════════════════════════════════════
// WebSocket STT Streaming - Real-time transcription
// ═══════════════════════════════════════════════════════════════════════════

/**
 * STT Streaming via WebSocket
 *
 * Protocol:
 * 1. Client connects to ws://host:port/stt/stream
 * 2. Client sends binary audio chunks (PCM 16-bit, 16kHz, mono) or WebM/Opus
 * 3. Server accumulates audio and transcribes periodically
 * 4. Server sends JSON: { text: "transcription", partial: true/false }
 * 5. Client sends text message "END" to signal end of speech
 * 6. Server sends final transcription with partial: false
 */

class STTStreamingSession {
  constructor(socket, language = "it") {
    this.socket = socket;
    this.language = language;
    this.audioChunks = [];
    this.totalBytes = 0;
    this.lastTranscription = "";
    this.isProcessing = false;
    this.transcribeInterval = null;
    this.sampleRate = 16000; // Expected sample rate

    // Start periodic transcription (every 500ms while receiving audio)
    this.transcribeInterval = setInterval(() => this.transcribePartial(), 500);
  }

  addAudioChunk(chunk) {
    this.audioChunks.push(chunk);
    this.totalBytes += chunk.length;
  }

  async transcribePartial() {
    if (this.isProcessing || this.audioChunks.length === 0) return;

    // Only transcribe if we have enough audio (at least 0.5 seconds)
    const minBytes = this.sampleRate * 2 * 0.5; // 16-bit = 2 bytes per sample
    if (this.totalBytes < minBytes) return;

    this.isProcessing = true;

    try {
      const result = await this.transcribe(false);
      if (result && result !== this.lastTranscription) {
        this.lastTranscription = result;
        this.socket.send(
          JSON.stringify({
            text: result,
            partial: true,
            bytes: this.totalBytes,
          })
        );
      }
    } catch (err) {
      console.error("[STT/Stream] Partial transcription error:", err.message);
    } finally {
      this.isProcessing = false;
    }
  }

  async transcribeFinal() {
    // Stop periodic transcription
    if (this.transcribeInterval) {
      clearInterval(this.transcribeInterval);
      this.transcribeInterval = null;
    }

    // Wait for any ongoing transcription
    while (this.isProcessing) {
      await new Promise((r) => setTimeout(r, 50));
    }

    if (this.audioChunks.length === 0) {
      return { text: "", partial: false };
    }

    try {
      const result = await this.transcribe(true);
      return { text: result || "", partial: false };
    } catch (err) {
      console.error("[STT/Stream] Final transcription error:", err.message);
      return {
        text: this.lastTranscription || "",
        partial: false,
        error: err.message,
      };
    }
  }

  async transcribe(isFinal) {
    // Combine all audio chunks
    const totalLength = this.audioChunks.reduce((sum, c) => sum + c.length, 0);
    const combined = Buffer.concat(this.audioChunks, totalLength);

    // Create WAV header for the audio
    const wavBuffer = this.createWavBuffer(combined);

    // Send to Whisper - OpenAI-compatible API (faster-whisper-server)
    const formData = new FormData();
    formData.append(
      "file",
      new Blob([wavBuffer], { type: "audio/wav" }),
      "audio.wav"
    );
    formData.append("model", WHISPER_MODEL);
    if (this.language !== "auto") {
      formData.append("language", this.language);
    }

    let whisperUrl = `${WHISPER_URL}/v1/audio/transcriptions`;
    let response = await fetch(whisperUrl, {
      method: "POST",
      body: formData,
    });

    // Fallback to legacy /asr endpoint if 404
    if (response.status === 404) {
      const legacyFormData = new FormData();
      legacyFormData.append(
        "audio_file",
        new Blob([wavBuffer], { type: "audio/wav" }),
        "audio.wav"
      );
      const langParam =
        this.language !== "auto" ? `&language=${this.language}` : "";
      whisperUrl = `${WHISPER_URL}/asr?output=json${langParam}`;
      response = await fetch(whisperUrl, {
        method: "POST",
        body: legacyFormData,
      });
    }

    if (!response.ok) {
      throw new Error(`Whisper error: ${response.status}`);
    }

    const result = await response.json();
    const text = result.text?.trim() || "";

    if (isFinal) {
      console.log(`[STT/Stream] Final: "${text}" (${this.totalBytes} bytes)`);
    }

    return text;
  }

  createWavBuffer(pcmData) {
    // Assume PCM 16-bit mono at 16kHz
    const sampleRate = this.sampleRate;
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const dataSize = pcmData.length;

    const buffer = Buffer.alloc(44 + dataSize);
    buffer.write("RIFF", 0);
    buffer.writeUInt32LE(36 + dataSize, 4);
    buffer.write("WAVE", 8);
    buffer.write("fmt ", 12);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20); // PCM
    buffer.writeUInt16LE(numChannels, 22);
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(byteRate, 28);
    buffer.writeUInt16LE(blockAlign, 32);
    buffer.writeUInt16LE(bitsPerSample, 34);
    buffer.write("data", 36);
    buffer.writeUInt32LE(dataSize, 40);
    pcmData.copy(buffer, 44);

    return buffer;
  }

  cleanup() {
    if (this.transcribeInterval) {
      clearInterval(this.transcribeInterval);
    }
    this.audioChunks = [];
    this.totalBytes = 0;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Routes
// ═══════════════════════════════════════════════════════════════════════════

async function setupRoutes() {
  await server.register(cors, { origin: true });
  await server.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 } });
  await server.register(websocket);

  // Health check
  server.get("/health", async () => ({
    status: "ok",
    services: {
      tts: ttsEngine ? "ready" : "not_initialized",
      voices: Object.keys(voiceStyles),
    },
  }));

  // STT endpoint - proxies to Whisper
  server.post("/stt", async (request, reply) => {
    const startTime = performance.now();

    try {
      const data = await request.file();
      if (!data) {
        return reply.status(400).send({ error: "No audio file provided" });
      }

      const audioBuffer = await data.toBuffer();

      // Get language from form field (default to Italian)
      const language = data.fields?.language?.value || "it";

      console.log(
        `[STT] Received ${audioBuffer.length} bytes (lang: ${language})`
      );

      // Forward to Whisper - supports both faster-whisper-server and openai-whisper-asr
      const formData = new FormData();

      // Try OpenAI-compatible API first (faster-whisper-server)
      formData.append(
        "file",
        new Blob([audioBuffer], { type: "audio/wav" }),
        "audio.wav"
      );
      formData.append("model", WHISPER_MODEL);
      if (language && language !== "auto") {
        formData.append("language", language);
      }

      // OpenAI-compatible endpoint
      let whisperUrl = `${WHISPER_URL}/v1/audio/transcriptions`;
      let response = await fetch(whisperUrl, {
        method: "POST",
        body: formData,
      });

      // Fallback to legacy /asr endpoint if 404
      if (response.status === 404) {
        console.log("[STT] Falling back to legacy /asr endpoint");
        const legacyFormData = new FormData();
        legacyFormData.append(
          "audio_file",
          new Blob([audioBuffer], { type: "audio/wav" }),
          "audio.wav"
        );
        const langParam =
          language && language !== "auto" ? `&language=${language}` : "";
        whisperUrl = `${WHISPER_URL}/asr?output=json${langParam}`;
        response = await fetch(whisperUrl, {
          method: "POST",
          body: legacyFormData,
        });
      }

      if (!response.ok) {
        throw new Error(`Whisper error: ${response.status}`);
      }

      const result = await response.json();
      const latency = performance.now() - startTime;

      // Handle both response formats
      const text = result.text?.trim() || "";

      console.log(`[STT] Transcribed: "${text}" (${latency.toFixed(0)}ms)`);

      return {
        text,
        latency: latency,
      };
    } catch (err) {
      console.error("[STT] Error:", err);
      return reply.status(500).send({ error: err.message });
    }
  });

  // TTS endpoint
  server.post("/tts", async (request, reply) => {
    const startTime = performance.now();

    try {
      const { text, voice = "M1", steps = 16, speed = 1.3 } = request.body;

      if (!text) {
        return reply.status(400).send({ error: "No text provided" });
      }

      if (!ttsEngine) {
        return reply.status(503).send({ error: "TTS engine not ready" });
      }

      const style = voiceStyles[voice];
      if (!style) {
        return reply.status(400).send({
          error: `Voice '${voice}' not found. Available: ${Object.keys(
            voiceStyles
          ).join(", ")}`,
        });
      }

      console.log(
        `[TTS] Synthesizing: "${text.substring(0, 50)}${
          text.length > 50 ? "..." : ""
        }" (voice: ${voice})`
      );

      // Supertonic TTS
      const { wav, duration } = await ttsEngine.synthesize(
        text,
        style,
        steps,
        speed
      );
      const wavBuffer = float32ToWav(wav, ttsEngine.sampleRate);

      const latency = performance.now() - startTime;
      console.log(
        `[TTS] Generated audio (${latency.toFixed(
          0
        )}ms, duration: ${duration[0].toFixed(2)}s)`
      );

      reply.header("Content-Type", "audio/wav");
      reply.header("X-TTS-Latency", latency.toFixed(0));
      reply.header("X-Audio-Duration", duration[0].toFixed(2));

      return reply.send(wavBuffer);
    } catch (err) {
      console.error("[TTS] Error:", err);
      return reply.status(500).send({ error: err.message });
    }
  });

  // TTS Streaming endpoint - streams audio chunks as they're ready
  server.post("/tts/stream", async (request, reply) => {
    const startTime = performance.now();

    try {
      const { text, voice = "M1", steps = 16, speed = 1.3 } = request.body;

      if (!text) {
        return reply.status(400).send({ error: "No text provided" });
      }

      if (!ttsEngine) {
        return reply.status(503).send({ error: "TTS engine not ready" });
      }

      const style = voiceStyles[voice];
      if (!style) {
        return reply.status(400).send({
          error: `Voice '${voice}' not found. Available: ${Object.keys(
            voiceStyles
          ).join(", ")}`,
        });
      }

      console.log(
        `[TTS/Stream] Synthesizing: "${text.substring(0, 50)}${
          text.length > 50 ? "..." : ""
        }" (voice: ${voice})`
      );

      // Generate audio
      const { wav, duration } = await ttsEngine.synthesize(
        text,
        style,
        steps,
        speed
      );

      // Create WAV header for streaming
      const sampleRate = ttsEngine.sampleRate;
      const numChannels = 1;
      const bitsPerSample = 16;
      const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
      const blockAlign = (numChannels * bitsPerSample) / 8;
      const dataSize = (wav.length * bitsPerSample) / 8;

      // Write WAV header
      const header = Buffer.alloc(44);
      header.write("RIFF", 0);
      header.writeUInt32LE(36 + dataSize, 4);
      header.write("WAVE", 8);
      header.write("fmt ", 12);
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(numChannels, 22);
      header.writeUInt32LE(sampleRate, 24);
      header.writeUInt32LE(byteRate, 28);
      header.writeUInt16LE(blockAlign, 32);
      header.writeUInt16LE(bitsPerSample, 34);
      header.write("data", 36);
      header.writeUInt32LE(dataSize, 40);

      const latency = performance.now() - startTime;
      console.log(
        `[TTS/Stream] Generated audio (${latency.toFixed(
          0
        )}ms, duration: ${duration[0].toFixed(2)}s)`
      );

      // Set headers for chunked streaming
      reply.raw.writeHead(200, {
        "Content-Type": "audio/wav",
        "Transfer-Encoding": "chunked",
        "X-TTS-Latency": latency.toFixed(0),
        "X-Audio-Duration": duration[0].toFixed(2),
        "Cache-Control": "no-cache",
      });

      // Send header immediately
      reply.raw.write(header);

      // Stream audio data in chunks (e.g., 0.1s chunks)
      const samplesPerChunk = Math.floor(sampleRate * 0.1); // 100ms chunks
      let offset = 0;

      const streamChunk = () => {
        if (offset >= wav.length) {
          reply.raw.end();
          return;
        }

        const chunkSamples = Math.min(samplesPerChunk, wav.length - offset);
        const chunkBuffer = Buffer.alloc(chunkSamples * 2);

        for (let i = 0; i < chunkSamples; i++) {
          const sample = Math.max(-1, Math.min(1, wav[offset + i]));
          chunkBuffer.writeInt16LE(Math.floor(sample * 32767), i * 2);
        }

        reply.raw.write(chunkBuffer);
        offset += chunkSamples;

        // Use setImmediate to allow other operations
        setImmediate(streamChunk);
      };

      streamChunk();
    } catch (err) {
      console.error("[TTS/Stream] Error:", err);
      if (!reply.raw.headersSent) {
        return reply.status(500).send({ error: err.message });
      }
      reply.raw.end();
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // WebSocket STT Streaming endpoint
  // ═══════════════════════════════════════════════════════════════════════════
  server.get("/stt/stream", { websocket: true }, (socket, req) => {
    console.log("[STT/Stream] New WebSocket connection");

    // Get language from query params
    const url = new URL(req.url, `http://${req.headers.host}`);
    const language = url.searchParams.get("language") || "it";

    const session = new STTStreamingSession(socket, language);

    socket.on("message", async (message) => {
      // Check if it's a text message (control command)
      if (
        typeof message === "string" ||
        (message instanceof Buffer && message.toString().startsWith("{"))
      ) {
        const text = message.toString();

        try {
          const cmd = JSON.parse(text);

          if (cmd.type === "end" || cmd.type === "END") {
            // End of speech - send final transcription
            const result = await session.transcribeFinal();
            socket.send(JSON.stringify(result));
            session.cleanup();
          } else if (cmd.type === "config") {
            // Configuration update
            if (cmd.language) session.language = cmd.language;
            if (cmd.sampleRate) session.sampleRate = cmd.sampleRate;
            socket.send(JSON.stringify({ type: "config_ack", ...cmd }));
          } else if (cmd.type === "reset") {
            // Reset session
            session.cleanup();
            socket.send(JSON.stringify({ type: "reset_ack" }));
          }
        } catch (e) {
          // Not JSON, check for simple commands
          if (text === "END" || text === "end") {
            const result = await session.transcribeFinal();
            socket.send(JSON.stringify(result));
            session.cleanup();
          }
        }
      } else {
        // Binary message - audio data
        session.addAudioChunk(Buffer.from(message));
      }
    });

    socket.on("close", () => {
      console.log("[STT/Stream] WebSocket closed");
      session.cleanup();
    });

    socket.on("error", (err) => {
      console.error("[STT/Stream] WebSocket error:", err.message);
      session.cleanup();
    });

    // Send ready message
    socket.send(
      JSON.stringify({
        type: "ready",
        language,
        sampleRate: session.sampleRate,
        message: "Send PCM audio (16-bit, mono). Send 'END' when done.",
      })
    );
  });

  // List voices
  server.get("/voices", async () => ({
    voices: Object.keys(voiceStyles).map((id) => ({
      id,
      name: id.startsWith("M") ? `Male Voice ${id}` : `Female Voice ${id}`,
      language: "en-US",
    })),
  }));
}

// ═══════════════════════════════════════════════════════════════════════════
// Start Server
// ═══════════════════════════════════════════════════════════════════════════

async function start() {
  try {
    // Load ONNX runtime first
    await loadOnnxRuntime();

    await initTTS();
    await setupRoutes();

    await server.listen({ port: PORT, host: "0.0.0.0" });

    console.log(`\n${"═".repeat(65)}`);
    console.log(`🚀 GPU Voice Server Running`);
    console.log(`${"═".repeat(65)}`);
    console.log(`📡 HTTP:         http://0.0.0.0:${PORT}`);
    console.log(
      `🎙️  STT:          POST /stt (batch) → Whisper ${WHISPER_MODEL}`
    );
    console.log(`🎙️  STT Stream:   WS /stt/stream?language=it (real-time)`);
    console.log(`🔊 TTS:          POST /tts (batch mode)`);
    console.log(`🔊 TTS Stream:   POST /tts/stream (chunked streaming)`);
    console.log(`💬 Voices:       GET /voices`);
    console.log(`❤️  Health:       GET /health`);
    console.log(`${"═".repeat(65)}`);
    console.log(`📝 Whisper URL:  ${WHISPER_URL}`);
    console.log(`${"═".repeat(65)}\n`);
  } catch (err) {
    console.error("Failed to start server:", err);
    process.exit(1);
  }
}

start();
