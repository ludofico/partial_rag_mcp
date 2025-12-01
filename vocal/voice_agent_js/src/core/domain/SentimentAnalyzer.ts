/**
 * SentimentAnalyzer
 * 
 * Analyzes sentiment and emotion from voice prosody and text.
 * Provides context for adaptive responses in bartender conversations.
 * 
 * Features:
 * - Text-based sentiment (positive/negative/neutral)
 * - Audio prosody analysis (pitch, energy, speaking rate)
 * - Emotion mapping for response adaptation
 * - Italian/English bilingual support
 */

export type SentimentScore = 'very_negative' | 'negative' | 'neutral' | 'positive' | 'very_positive';
export type EmotionType = 'happy' | 'sad' | 'angry' | 'excited' | 'calm' | 'confused' | 'neutral';

export interface SentimentResult {
    textSentiment: SentimentScore;
    textConfidence: number;
    emotion: EmotionType;
    emotionConfidence: number;
    prosodyFeatures?: ProsodyFeatures;
    suggestedTone: ResponseTone;
    timestamp: number;
}

export interface ProsodyFeatures {
    pitchMean: number;
    pitchVariance: number;
    energyMean: number;
    speakingRate: number; // syllables per second estimate
    pauseRatio: number; // ratio of silence to speech
}

export interface ResponseTone {
    warmth: number; // 0-1
    enthusiasm: number; // 0-1
    formality: number; // 0-1
    empathy: number; // 0-1
    promptStyle: 'cheerful' | 'sympathetic' | 'professional' | 'enthusiastic' | 'calm';
}

interface SentimentConfig {
    enableProsodyAnalysis: boolean;
    sampleRate: number;
    language: 'en' | 'it' | 'auto';
    emotionSmoothingWindow: number; // Number of analyses to average
}

export class SentimentAnalyzer {
    private config: SentimentConfig;
    private emotionHistory: SentimentResult[] = [];

    // Keyword-based sentiment lexicons (expandable)
    private positiveKeywords = new Set([
        // English
        'great', 'love', 'amazing', 'perfect', 'wonderful', 'fantastic', 'excellent',
        'happy', 'excited', 'delicious', 'favorite', 'best', 'awesome', 'celebrate',
        'please', 'thank', 'thanks', 'yes', 'definitely', 'sure', 'absolutely',
        // Italian
        'ottimo', 'perfetto', 'fantastico', 'bellissimo', 'meraviglioso', 'eccellente',
        'grazie', 'prego', 'delizioso', 'buono', 'sì', 'certo', 'assolutamente'
    ]);

    private negativeKeywords = new Set([
        // English
        'hate', 'terrible', 'awful', 'disgusting', 'worst', 'bad', 'horrible',
        'disappointed', 'annoyed', 'angry', 'upset', 'frustrated', 'no', 'never',
        'dislike', 'sick', 'allergic', 'cant', "can't", 'dont', "don't", 'not',
        // Italian  
        'odio', 'terribile', 'orribile', 'pessimo', 'brutto', 'male', 'no',
        'deluso', 'arrabbiato', 'frustrato', 'mai', 'allergia', 'allergico'
    ]);

    private intensifiers = new Set([
        'very', 'really', 'extremely', 'so', 'absolutely', 'totally', 'completely',
        'molto', 'davvero', 'estremamente', 'completamente', 'assolutamente'
    ]);

    constructor(config: Partial<SentimentConfig> = {}) {
        this.config = {
            enableProsodyAnalysis: true,
            sampleRate: 16000,
            language: 'auto',
            emotionSmoothingWindow: 3,
            ...config
        };
    }

    /**
     * Full sentiment analysis from text and optional audio
     */
    async analyze(text: string, audioData?: Float32Array): Promise<SentimentResult> {
        const textAnalysis = this.analyzeText(text);

        let prosodyFeatures: ProsodyFeatures | undefined;
        let audioEmotion: EmotionType = 'neutral';

        if (audioData && this.config.enableProsodyAnalysis) {
            prosodyFeatures = this.analyzeProsody(audioData);
            audioEmotion = this.emotionFromProsody(prosodyFeatures);
        }

        // Combine text and audio emotions
        const combinedEmotion = this.combineEmotions(textAnalysis.emotion, audioEmotion, audioData !== undefined);

        const result: SentimentResult = {
            textSentiment: textAnalysis.sentiment,
            textConfidence: textAnalysis.confidence,
            emotion: combinedEmotion,
            emotionConfidence: audioData ? 0.8 : textAnalysis.confidence,
            prosodyFeatures,
            suggestedTone: this.determineTone(textAnalysis.sentiment, combinedEmotion),
            timestamp: Date.now()
        };

        // Add to history for smoothing
        this.emotionHistory.push(result);
        if (this.emotionHistory.length > this.config.emotionSmoothingWindow) {
            this.emotionHistory.shift();
        }

        return result;
    }

    /**
     * Text-based sentiment analysis
     */
    private analyzeText(text: string): { sentiment: SentimentScore; emotion: EmotionType; confidence: number } {
        const normalizedText = text.toLowerCase();
        const words = normalizedText.split(/\s+/);

        let positiveScore = 0;
        let negativeScore = 0;
        let intensifierActive = false;

        for (const word of words) {
            const cleanWord = word.replace(/[.,!?;:]/g, '');

            if (this.intensifiers.has(cleanWord)) {
                intensifierActive = true;
                continue;
            }

            const multiplier = intensifierActive ? 1.5 : 1;
            intensifierActive = false;

            if (this.positiveKeywords.has(cleanWord)) {
                positiveScore += multiplier;
            }
            if (this.negativeKeywords.has(cleanWord)) {
                negativeScore += multiplier;
            }
        }

        // Question detection (often neutral curiosity)
        const hasQuestion = text.includes('?') || /^(what|how|which|can|could|would|is|are|do|does)/i.test(normalizedText);

        // Exclamation detection (often emotional)
        const hasExclamation = text.includes('!');

        // Calculate net sentiment
        const netScore = positiveScore - negativeScore;
        const totalWords = words.length;
        const normalizedScore = totalWords > 0 ? netScore / Math.sqrt(totalWords) : 0;

        let sentiment: SentimentScore;
        if (normalizedScore > 1) sentiment = 'very_positive';
        else if (normalizedScore > 0.3) sentiment = 'positive';
        else if (normalizedScore < -1) sentiment = 'very_negative';
        else if (normalizedScore < -0.3) sentiment = 'negative';
        else sentiment = 'neutral';

        // Determine emotion
        let emotion: EmotionType;
        if (sentiment === 'very_positive' && hasExclamation) emotion = 'excited';
        else if (sentiment === 'very_positive' || sentiment === 'positive') emotion = 'happy';
        else if (sentiment === 'very_negative' && hasExclamation) emotion = 'angry';
        else if (sentiment === 'very_negative' || sentiment === 'negative') emotion = 'sad';
        else if (hasQuestion) emotion = 'confused';
        else emotion = 'neutral';

        // Confidence based on signal strength
        const signalStrength = Math.abs(netScore);
        const confidence = Math.min(0.95, 0.5 + signalStrength * 0.1);

        return { sentiment, emotion, confidence };
    }

    /**
     * Prosody analysis from audio features
     */
    private analyzeProsody(audioData: Float32Array): ProsodyFeatures {
        // Calculate energy
        let energySum = 0;
        for (let i = 0; i < audioData.length; i++) {
            energySum += audioData[i] * audioData[i];
        }
        const energyMean = Math.sqrt(energySum / audioData.length);

        // Estimate pitch using autocorrelation (simplified)
        const pitch = this.estimatePitch(audioData);
        const pitchVariance = this.calculatePitchVariance(audioData);

        // Estimate speaking rate from zero-crossings (approximation)
        let zeroCrossings = 0;
        for (let i = 1; i < audioData.length; i++) {
            if ((audioData[i] >= 0) !== (audioData[i - 1] >= 0)) {
                zeroCrossings++;
            }
        }
        const duration = audioData.length / this.config.sampleRate;
        const zeroCrossingRate = zeroCrossings / duration;

        // Speaking rate approximation (higher ZCR suggests faster speech)
        const speakingRate = zeroCrossingRate / 50; // Normalized syllables/sec estimate

        // Pause detection (low energy segments)
        const silenceThreshold = energyMean * 0.1;
        let silentSamples = 0;
        const frameSize = Math.floor(this.config.sampleRate * 0.02); // 20ms frames

        for (let i = 0; i < audioData.length; i += frameSize) {
            let frameEnergy = 0;
            const end = Math.min(i + frameSize, audioData.length);
            for (let j = i; j < end; j++) {
                frameEnergy += audioData[j] * audioData[j];
            }
            frameEnergy = Math.sqrt(frameEnergy / (end - i));

            if (frameEnergy < silenceThreshold) {
                silentSamples += end - i;
            }
        }
        const pauseRatio = silentSamples / audioData.length;

        return {
            pitchMean: pitch,
            pitchVariance,
            energyMean,
            speakingRate,
            pauseRatio
        };
    }

    /**
     * Simple pitch estimation using autocorrelation
     */
    private estimatePitch(audioData: Float32Array): number {
        const minPeriod = Math.floor(this.config.sampleRate / 500); // 500 Hz max
        const maxPeriod = Math.floor(this.config.sampleRate / 50);  // 50 Hz min

        // Use a window of audio
        const windowSize = Math.min(audioData.length, this.config.sampleRate * 0.04); // 40ms
        const startOffset = Math.floor((audioData.length - windowSize) / 2);

        let maxCorrelation = 0;
        let bestPeriod = minPeriod;

        for (let period = minPeriod; period <= maxPeriod && period < windowSize / 2; period++) {
            let correlation = 0;
            for (let i = 0; i < windowSize - period; i++) {
                correlation += audioData[startOffset + i] * audioData[startOffset + i + period];
            }

            if (correlation > maxCorrelation) {
                maxCorrelation = correlation;
                bestPeriod = period;
            }
        }

        return this.config.sampleRate / bestPeriod;
    }

    /**
     * Calculate pitch variance from multiple windows
     */
    private calculatePitchVariance(audioData: Float32Array): number {
        const windowSize = Math.floor(this.config.sampleRate * 0.04);
        const hopSize = Math.floor(windowSize / 2);
        const pitches: number[] = [];

        for (let offset = 0; offset + windowSize < audioData.length; offset += hopSize) {
            const window = audioData.slice(offset, offset + windowSize);
            pitches.push(this.estimatePitch(window));
        }

        if (pitches.length < 2) return 0;

        const mean = pitches.reduce((a, b) => a + b, 0) / pitches.length;
        const variance = pitches.reduce((acc, p) => acc + (p - mean) ** 2, 0) / pitches.length;

        return Math.sqrt(variance);
    }

    /**
     * Map prosody features to emotion
     */
    private emotionFromProsody(prosody: ProsodyFeatures): EmotionType {
        // High energy + high pitch variance = excited/angry
        // Low energy + low pitch = sad/calm
        // High speaking rate = excited/nervous
        // High pause ratio = confused/thinking

        const energyNorm = Math.min(prosody.energyMean / 0.1, 1);
        const varianceNorm = Math.min(prosody.pitchVariance / 50, 1);

        if (energyNorm > 0.7 && varianceNorm > 0.6) {
            return prosody.speakingRate > 5 ? 'excited' : 'angry';
        }

        if (energyNorm < 0.3 && varianceNorm < 0.3) {
            return prosody.pauseRatio > 0.4 ? 'sad' : 'calm';
        }

        if (prosody.pauseRatio > 0.5) {
            return 'confused';
        }

        if (energyNorm > 0.5 && prosody.speakingRate > 5) {
            return 'happy';
        }

        return 'neutral';
    }

    /**
     * Combine text and audio emotion analyses
     */
    private combineEmotions(textEmotion: EmotionType, audioEmotion: EmotionType, hasAudio: boolean): EmotionType {
        if (!hasAudio) return textEmotion;

        // If they agree, high confidence
        if (textEmotion === audioEmotion) return textEmotion;

        // Audio is more reliable for intensity, text for polarity
        const emotionPriority: Record<EmotionType, number> = {
            angry: 5,
            excited: 4,
            sad: 3,
            happy: 2,
            confused: 1,
            calm: 0,
            neutral: -1
        };

        // Take the more "extreme" emotion
        if (emotionPriority[audioEmotion] > emotionPriority[textEmotion]) {
            return audioEmotion;
        }
        return textEmotion;
    }

    /**
     * Determine response tone based on detected sentiment/emotion
     */
    private determineTone(sentiment: SentimentScore, emotion: EmotionType): ResponseTone {
        switch (emotion) {
            case 'excited':
                return {
                    warmth: 0.9,
                    enthusiasm: 1.0,
                    formality: 0.3,
                    empathy: 0.6,
                    promptStyle: 'enthusiastic'
                };

            case 'happy':
                return {
                    warmth: 0.8,
                    enthusiasm: 0.8,
                    formality: 0.4,
                    empathy: 0.6,
                    promptStyle: 'cheerful'
                };

            case 'sad':
                return {
                    warmth: 0.9,
                    enthusiasm: 0.3,
                    formality: 0.5,
                    empathy: 1.0,
                    promptStyle: 'sympathetic'
                };

            case 'angry':
                return {
                    warmth: 0.6,
                    enthusiasm: 0.3,
                    formality: 0.7,
                    empathy: 0.8,
                    promptStyle: 'calm'
                };

            case 'confused':
                return {
                    warmth: 0.7,
                    enthusiasm: 0.5,
                    formality: 0.5,
                    empathy: 0.7,
                    promptStyle: 'professional'
                };

            case 'calm':
                return {
                    warmth: 0.6,
                    enthusiasm: 0.5,
                    formality: 0.6,
                    empathy: 0.5,
                    promptStyle: 'professional'
                };

            default:
                return {
                    warmth: 0.7,
                    enthusiasm: 0.6,
                    formality: 0.5,
                    empathy: 0.5,
                    promptStyle: 'cheerful'
                };
        }
    }

    /**
     * Get smoothed emotion over recent analyses
     */
    getSmoothedEmotion(): EmotionType | null {
        if (this.emotionHistory.length === 0) return null;

        const emotionCounts: Record<EmotionType, number> = {
            happy: 0, sad: 0, angry: 0, excited: 0, calm: 0, confused: 0, neutral: 0
        };

        for (const result of this.emotionHistory) {
            emotionCounts[result.emotion]++;
        }

        let maxCount = 0;
        let dominantEmotion: EmotionType = 'neutral';
        for (const [emotion, count] of Object.entries(emotionCounts)) {
            if (count > maxCount) {
                maxCount = count;
                dominantEmotion = emotion as EmotionType;
            }
        }

        return dominantEmotion;
    }

    /**
     * Get adaptive system prompt suffix based on current emotional state
     */
    getPromptModifier(emotion: EmotionType): string {
        const modifiers: Record<EmotionType, string> = {
            excited: "The customer seems excited! Match their energy and be enthusiastic about drink recommendations.",
            happy: "The customer is in a good mood. Be friendly and upbeat in your suggestions.",
            sad: "The customer seems a bit down. Be warm and considerate. Maybe suggest a comforting classic cocktail.",
            angry: "The customer seems frustrated. Be patient, professional, and helpful. Keep responses clear and concise.",
            confused: "The customer seems unsure. Be helpful and guide them through options step by step.",
            calm: "The customer is relaxed. Match their calm demeanor with professional, thoughtful suggestions.",
            neutral: "Be your usual friendly, knowledgeable bartender self."
        };

        return modifiers[emotion];
    }

    /**
     * Clear emotion history (e.g., new session)
     */
    reset(): void {
        this.emotionHistory = [];
    }
}

export default SentimentAnalyzer;
