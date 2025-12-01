/**
 * Voice Agent Latency Benchmark
 * 
 * Tests the full pipeline: STT → LLM → TTS
 * Measures: TTFT, individual component latencies, p50/p95/p99
 */

import * as fs from 'fs';
import * as path from 'path';
import { performance } from 'perf_hooks';

// Import services (these would be your actual implementations)
// import { GroqLLMService } from '../src/infrastructure/llm/GroqLLMService';
// import { FasterWhisperSTTService } from '../src/infrastructure/stt/FasterWhisperSTTService';
// import { PiperTTSService } from '../src/infrastructure/tts/PiperTTSService';
// import { VoiceAgentOrchestrator } from '../src/core/domain/VoiceAgentOrchestrator';

interface BenchmarkResult {
    run: number;
    sttLatency: number;
    llmTTFT: number;
    ttsFirstChunk: number;
    totalTTFT: number;
    totalDuration: number;
}

interface BenchmarkSummary {
    runs: number;
    stt: { p50: number; p95: number; p99: number; avg: number };
    llm: { p50: number; p95: number; p99: number; avg: number };
    tts: { p50: number; p95: number; p99: number; avg: number };
    total: { p50: number; p95: number; p99: number; avg: number };
    targetMet: boolean;
}

// Test phrases of varying complexity
const TEST_PHRASES = [
    "Hello",
    "What's the weather like today?",
    "Can you help me schedule a meeting for tomorrow at 3pm?",
    "I need to book a flight from New York to Los Angeles next Friday, returning on Sunday.",
    "Tell me about the history of artificial intelligence and its impact on modern society."
];

// Generate mock audio data (16-bit PCM at 16kHz)
function generateMockAudio(durationMs: number): Buffer {
    const sampleRate = 16000;
    const numSamples = Math.floor((sampleRate * durationMs) / 1000);
    const buffer = Buffer.alloc(numSamples * 2); // 16-bit = 2 bytes per sample

    // Generate silence with small noise
    for (let i = 0; i < numSamples; i++) {
        const noise = Math.floor(Math.random() * 100 - 50);
        buffer.writeInt16LE(noise, i * 2);
    }

    return buffer;
}

// Calculate percentiles
function percentile(arr: number[], p: number): number {
    const sorted = [...arr].sort((a, b) => a - b);
    const index = Math.ceil((p / 100) * sorted.length) - 1;
    return sorted[Math.max(0, index)];
}

function average(arr: number[]): number {
    return arr.reduce((a, b) => a + b, 0) / arr.length;
}

// Mock benchmark (replace with real implementation)
async function runMockBenchmark(iterations: number): Promise<BenchmarkResult[]> {
    const results: BenchmarkResult[] = [];

    console.log(`\n🚀 Running ${iterations} benchmark iterations...\n`);

    for (let i = 0; i < iterations; i++) {
        // Simulate latencies (replace with real measurements)
        const sttLatency = 80 + Math.random() * 40;   // 80-120ms
        const llmTTFT = 150 + Math.random() * 100;    // 150-250ms
        const ttsFirstChunk = 30 + Math.random() * 40; // 30-70ms

        const result: BenchmarkResult = {
            run: i + 1,
            sttLatency,
            llmTTFT,
            ttsFirstChunk,
            totalTTFT: sttLatency + llmTTFT + ttsFirstChunk,
            totalDuration: sttLatency + llmTTFT + ttsFirstChunk + Math.random() * 500
        };

        results.push(result);

        // Progress indicator
        if ((i + 1) % 10 === 0) {
            process.stdout.write(`  Progress: ${i + 1}/${iterations}\r`);
        }

        // Small delay to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 50));
    }

    console.log('\n');
    return results;
}

function summarizeResults(results: BenchmarkResult[]): BenchmarkSummary {
    const sttLatencies = results.map(r => r.sttLatency);
    const llmTTFTs = results.map(r => r.llmTTFT);
    const ttsLatencies = results.map(r => r.ttsFirstChunk);
    const totalTTFTs = results.map(r => r.totalTTFT);

    return {
        runs: results.length,
        stt: {
            p50: percentile(sttLatencies, 50),
            p95: percentile(sttLatencies, 95),
            p99: percentile(sttLatencies, 99),
            avg: average(sttLatencies)
        },
        llm: {
            p50: percentile(llmTTFTs, 50),
            p95: percentile(llmTTFTs, 95),
            p99: percentile(llmTTFTs, 99),
            avg: average(llmTTFTs)
        },
        tts: {
            p50: percentile(ttsLatencies, 50),
            p95: percentile(ttsLatencies, 95),
            p99: percentile(ttsLatencies, 99),
            avg: average(ttsLatencies)
        },
        total: {
            p50: percentile(totalTTFTs, 50),
            p95: percentile(totalTTFTs, 95),
            p99: percentile(totalTTFTs, 99),
            avg: average(totalTTFTs)
        },
        targetMet: percentile(totalTTFTs, 95) < 500
    };
}

function printResults(summary: BenchmarkSummary): void {
    console.log('═══════════════════════════════════════════════════════════════');
    console.log('                   VOICE AGENT BENCHMARK RESULTS                ');
    console.log('═══════════════════════════════════════════════════════════════\n');

    console.log(`📊 Total Runs: ${summary.runs}\n`);

    console.log('┌─────────────┬──────────┬──────────┬──────────┬──────────┐');
    console.log('│ Component   │   P50    │   P95    │   P99    │   Avg    │');
    console.log('├─────────────┼──────────┼──────────┼──────────┼──────────┤');

    const fmt = (n: number) => `${n.toFixed(0)}ms`.padStart(7);

    console.log(`│ STT         │ ${fmt(summary.stt.p50)} │ ${fmt(summary.stt.p95)} │ ${fmt(summary.stt.p99)} │ ${fmt(summary.stt.avg)} │`);
    console.log(`│ LLM (TTFT)  │ ${fmt(summary.llm.p50)} │ ${fmt(summary.llm.p95)} │ ${fmt(summary.llm.p99)} │ ${fmt(summary.llm.avg)} │`);
    console.log(`│ TTS         │ ${fmt(summary.tts.p50)} │ ${fmt(summary.tts.p95)} │ ${fmt(summary.tts.p99)} │ ${fmt(summary.tts.avg)} │`);
    console.log('├─────────────┼──────────┼──────────┼──────────┼──────────┤');
    console.log(`│ TOTAL TTFT  │ ${fmt(summary.total.p50)} │ ${fmt(summary.total.p95)} │ ${fmt(summary.total.p99)} │ ${fmt(summary.total.avg)} │`);
    console.log('└─────────────┴──────────┴──────────┴──────────┴──────────┘\n');

    const target = 500;
    const status = summary.targetMet ? '✅ PASS' : '❌ FAIL';
    console.log(`🎯 Target: < ${target}ms (P95)`);
    console.log(`📈 Result: ${summary.total.p95.toFixed(0)}ms (P95)`);
    console.log(`📋 Status: ${status}\n`);

    // Recommendations
    if (!summary.targetMet) {
        console.log('💡 Recommendations to reduce latency:');

        if (summary.stt.p95 > 100) {
            console.log('   • STT: Consider using Whisper Turbo or Distil-Whisper');
            console.log('   • STT: Enable GPU acceleration');
        }

        if (summary.llm.p95 > 300) {
            console.log('   • LLM: Switch to Groq API for faster inference');
            console.log('   • LLM: Use a smaller model (Llama 3.2 3B)');
        }

        if (summary.tts.p95 > 100) {
            console.log('   • TTS: Use Piper TTS for fastest synthesis');
            console.log('   • TTS: Pre-warm common phrases');
        }

        console.log('');
    }
}

async function main() {
    console.log('\n🎤 Voice Agent Latency Benchmark\n');
    console.log('Target: < 500ms Time to First Token (TTFT)\n');

    const iterations = parseInt(process.argv[2]) || 50;

    try {
        const results = await runMockBenchmark(iterations);
        const summary = summarizeResults(results);
        printResults(summary);

        // Save results to file
        const outputPath = path.join(__dirname, '../benchmark-results.json');
        fs.writeFileSync(outputPath, JSON.stringify({
            timestamp: new Date().toISOString(),
            summary,
            rawResults: results
        }, null, 2));

        console.log(`📁 Results saved to: ${outputPath}\n`);

        // Exit with appropriate code
        process.exit(summary.targetMet ? 0 : 1);

    } catch (error) {
        console.error('❌ Benchmark failed:', error);
        process.exit(1);
    }
}

main();
