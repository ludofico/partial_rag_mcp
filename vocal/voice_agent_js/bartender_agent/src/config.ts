export const CONFIG = {
    // Milvus Configuration
    MILVUS_ADDRESS: process.env.MILVUS_ADDRESS || "localhost:19530",
    MILVUS_DATABASE: "ms_drinks",
    MILVUS_COLLECTION: "drinks_Tipsy",

    // Redis Configuration
    REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",

    // Confidence Thresholds
    MIN_CONFIDENCE: 0.3, // Lowered to see what scores we're getting

    // LLM Configuration
    OLLAMA_ENDPOINT: process.env.OLLAMA_ENDPOINT || "http://192.168.1.238:11434",
    EMBEDDING_MODEL: "embeddinggemma:latest", // Must include the tag

    // Temperatures
    TEMP_PRECISION: 0.2,
    TEMP_CREATIVE: 0.4,

    // RL & Logging
    LOG_DIR: "./logs/rl",

    // Prompts (can be expanded)
    PROMPTS: {
        SEARCH_PHASE: "Find ingredients available in the inventory.",
        DRAFT_PHASE: "Draft a recipe using only the found ingredients.",
        VALIDATE_PHASE: "Check if the recipe meets all constraints.",
        POLISH_PHASE: "Add a charismatic description to the validated recipe."
    }
};
