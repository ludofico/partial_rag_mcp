import express from "express";
import { v4 as uuidv4 } from "uuid";
import dotenv from "dotenv";
import * as mqtt from "mqtt";
import { MCPLLMBridge as Bridge } from "./bridge/bridge.js";
import { BridgeConfig } from "./bridge/types.js";
import path from "path";
import { fileURLToPath } from "url";
import { loadAllIngredients } from "./ingredients_cache.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- CONFIG ---
const MQTT_URL = process.env.MQTT_URL || "wss://test-mqtt.makrshakr.app:8084";
const BAR_ID = process.env.BAR_ID || "6200f80c2486704367ceb0c0";
const PORT = 4000;
const MQTT_QOS = process.env.MQTT_PUB_QOS ? parseInt(process.env.MQTT_PUB_QOS) : 1;
const TOPIC_DRINK = `zoidberg/${BAR_ID}/drink`;
const OLLAMA_URL = process.env.OLLAMA_URL || "http://192.168.1.238:11434";
const LLM_MODEL = process.env.OLLAMA_MODEL || "llama3.1:8b";  // Use Llama 3 for best Italian chat performance

// --- MQTT client ---
const mqttClient = mqtt.connect(MQTT_URL, {
  keepalive: 30,
  reconnectPeriod: 2000,
  path: "/mqtt",
  username: 'backend',
  password: 'gFwtPg3DDJGw99f24P6eSYZM',
});
mqttClient.on("connect", () => console.log(`[MCP] MQTT connected → ${MQTT_URL}`));
mqttClient.on("error", (e) => console.error("[MCP] MQTT error", e));

function publishWithTimeout(topic: string, payload: any, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    let called = false;
    const timer = setTimeout(() => {
      if (!called) {
        called = true;
        console.warn(`[MCP] publish timeout ${timeoutMs}ms`);
        resolve();
      }
    }, timeoutMs);

    try {
      mqttClient.publish(topic, JSON.stringify(payload), { qos: MQTT_QOS as any, retain: false }, (err) => {
        if (called) return;
        called = true;
        clearTimeout(timer);
        if (err) return reject(err);
        resolve();
      });
    } catch (err) {
      if (!called) {
        called = true;
        clearTimeout(timer);
        reject(err);
      }
    }
  });
}

// --- Bridge Setup ---
const bridgeConfig: BridgeConfig = {
  mcpServer: {
    command: "npx",
    args: ["tsx", path.join(__dirname, "server.ts")],
    env: { ...process.env, OLLAMA_ENDPOINT: OLLAMA_URL } as Record<string, string>
  },
  mcpServerName: "bartender-agent",
  llmConfig: {
    model: LLM_MODEL,
    baseUrl: OLLAMA_URL,
    temperature: 0.2,
  }
};

const bridge = new Bridge(bridgeConfig);

// --- Express ---
const app = express();
app.use(express.json());

// ═══════════════════════════════════════════════════════════════════════════
// POST /chat - Conversational endpoint for voice agent integration
// ═══════════════════════════════════════════════════════════════════════════
app.post("/chat", async (req, res) => {
  const reqId = (req.headers["x-request-id"] as string) || uuidv4();
  console.log(`[MCP] /chat ${reqId}`);

  try {
    const { message, conversationHistory } = req.body;

    if (!message) {
      return res.status(400).json({ ok: false, error: "message is required" });
    }

    // Conversational system prompt - forces tool usage for accuracy
    const conversationalPrompt = `You are a charismatic, knowledgeable bartender with a warm personality.

## CRITICAL RULES - YOU MUST FOLLOW THESE:

### UNDERSTANDING THE TWO DATABASES:
1. **Recipe Database** (via 'search_recipe_knowledge'): Contains 6000+ cocktail recipes from around the world
2. **Available Ingredients** (via 'search_ingredients'): Contains ONLY the ~220 ingredients we ACTUALLY HAVE in our bar

### THE GOLDEN RULE:
A recipe is ONLY makeable if EVERY SINGLE ingredient returns a HIGH confidence match (score > 0.5) from 'search_ingredients'.
If 'search_ingredients' returns low scores (< 0.5) or "Unknown" results, that ingredient is NOT AVAILABLE.

### WORKFLOW FOR SUGGESTING DRINKS:
1. First, use 'search_ingredients' with a broad term like "vodka" or "rum" to see what spirits we have
2. Then use 'search_recipe_knowledge' with searchType="ingredient" to find recipes using those available ingredients
3. For each recipe found, verify EACH ingredient exists with 'search_ingredients'
4. ONLY suggest recipes where ALL ingredients have score > 0.5

### INTERPRETING SEARCH RESULTS:
- 'search_ingredients' score > 0.6 = We have this ingredient ✓
- 'search_ingredients' score 0.4-0.6 = Maybe, check the name carefully
- 'search_ingredients' score < 0.4 = We DON'T have this ingredient ✗
- Results showing "Unknown" type = Dispenser data, look at the nested 'ingredient' field

### RESPONSE STYLE:
- Answer naturally in conversational English. Be friendly and engaging.
- Describe recipes naturally (don't output raw JSON to the user).
- Keep responses concise - suitable for voice output.
- If we can't make what they want, suggest alternatives WE CAN MAKE.

### EXAMPLE AVAILABLE INGREDIENTS (from our bar):
Amaretto Disaronno, Triple Sec, White Rum, Curacao Blu, Exotico Blanco (Tequila), Svedka Blue Raspberry (Vodka)
Use 'search_ingredients' to discover more!

Remember: Never suggest a drink unless you've verified ALL its ingredients are available!`;

    bridge.llmClient.systemPrompt = conversationalPrompt;

    const response = await bridge.processMessage(message);

    console.log(`[MCP] /chat response: "${response.substring(0, 100)}..."`);

    return res.json({
      ok: true,
      response,
      requestId: reqId
    });

  } catch (err: any) {
    console.error("[MCP] /chat error", err);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// POST /chat/fast - Fast conversational endpoint (single LLM call, no tools)
// ═══════════════════════════════════════════════════════════════════════════

// Pre-loaded available ingredients (cached from Milvus at startup)
let AVAILABLE_INGREDIENTS = "(Loading ingredients from database...)";

async function refreshIngredients() {
  try {
    const ingredients = await loadAllIngredients();
    if (ingredients) {
      AVAILABLE_INGREDIENTS = ingredients;
      console.log("[MCP] Ingredients loaded from Milvus");
    }
  } catch (e) {
    console.error("[MCP] Failed to load ingredients:", e);
  }
}

app.post("/chat/fast", async (req, res) => {
  const reqId = (req.headers["x-request-id"] as string) || uuidv4();
  const startTime = Date.now();
  console.log(`[MCP] /chat/fast ${reqId}`);

  try {
    const { message } = req.body;

    if (!message) {
      return res.status(400).json({ ok: false, error: "message is required" });
    }

    // Fast system prompt with pre-loaded ingredients
    const fastPrompt = `You are a friendly bartender. Answer in 1-2 short sentences.

AVAILABLE INGREDIENTS IN OUR BAR:
${AVAILABLE_INGREDIENTS}

RULES:
- Only suggest drinks using the ingredients listed above
- Be brief and natural - this is voice output
- If asked for a specific drink, check if we have the ingredients
- Suggest simple combinations that work with what we have
/no_think
`;

    const payload = {
      model: LLM_MODEL,
      messages: [
        { role: "system", content: fastPrompt },
        { role: "user", content: message }
      ],
      stream: false,
      options: {
        temperature: 0.7,
        num_predict: 4096
      },
      think:false
    };

    const response = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      throw new Error(`Ollama error: ${response.status}`);
    }

    const data = await response.json();
    const elapsed = Date.now() - startTime;

    console.log(`[MCP] /chat/fast response (${elapsed}ms): "${data.message?.content?.substring(0, 80)}..."`);

    return res.json({
      ok: true,
      response: data.message?.content || "Sorry, I couldn't understand that.",
      requestId: reqId,
      elapsed
    });

  } catch (err: any) {
    console.error("[MCP] /chat/fast error", err);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// POST /drinks/llm-suggest - Recipe generation endpoint (existing)
// ═══════════════════════════════════════════════════════════════════════════
app.post("/drinks/llm-suggest", async (req, res) => {
  const reqId = (req.headers["x-request-id"] as string) || uuidv4();
  console.log(`[MCP] /drinks/llm-suggest ${reqId}`);

  try {
    const { userPrompt, meta } = req.body;

    const schemaSpec = `JSON schema: { "type":"object", "required":["name","ingredients","cup","barId"], "properties": { "name":{"type":"string"}, "cup":{"type":"string"}, "barId":{"type":"string"}, "ingredients":{"type":"array","items":{"type":"object","required":["name","quantity"],"properties":{"name":{"type":"string"},"quantity":{"type":"number"},"type":{"type":"string"},"action":{"type":"string"}}}} } }`;
    const guardrails = `Rules: 
1) Reply with RAW JSON only (no prose, no markdown). 
2) Do not invent facts. 
3) Use standard units (numbers only). 
4) Use the 'search_ingredients' tool to find available ingredients and their correct types. 
5) Keep total <= 8 ingredients.
6) Use only the ingredients found in the vector DB (your knowledge base) returned by 'search_ingredients'.
7) Validate your recipe with 'validate_recipe' before answering.
8) You are a charismatic bartender.`;

    const systemPrompt = `${guardrails}\n${schemaSpec}`;

    // Update bridge system prompt
    bridge.llmClient.systemPrompt = systemPrompt;

    const response = await bridge.processMessage(userPrompt || "Create a drink recipe");

    // Parse response
    let content = response;

    // Extract JSON if embedded in text
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      content = jsonMatch[0];
    } else if (content.includes("```json")) {
      content = content.replace(/```json/g, "").replace(/```/g, "").trim();
    } else if (content.includes("```")) {
      content = content.replace(/```/g, "").trim();
    }

    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch (e) {
      console.error("[MCP] JSON parse error", e);
      console.error("[MCP] Raw LLM response was:", response.substring(0, 500));
      // If we can't parse JSON, try to create a fallback drink
      return res.status(502).json({
        ok: false,
        error: "invalid_json_from_llm",
        rawResponse: response.substring(0, 200),
        hint: "LLM did not return valid JSON. Check if ingredients were found in search."
      });
    }

    // Adapt and Build Drink
    const drink = buildDrink(parsed, meta || {});

    console.log(`[MCP] publishing drink ${drink.name}`);
    await publishWithTimeout(TOPIC_DRINK, { drink }, 2000);

    return res.json({ ok: true, drink });

  } catch (err: any) {
    console.error("[MCP] handler error", err);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// --- Helpers ---
function pseudoObjectId(): string {
  return uuidv4().replace(/-/g, "").slice(0, 24);
}

function buildDrink(recipe: any, meta: any) {
  const now = new Date();
  const ms = now.getTime();
  const instanceId = pseudoObjectId();

  const ingredientsOut = (recipe.ingredients || []).map((ri: any) => ({
    ingredientName: ri.name || ri.ingredientName,
    ingredientType: ri.type || ri.ingredientType || "Other",
    quantity: ri.quantity,
    action: ri.action || "",
    dispenser: {
      _id: `dummy_${ri.name}`,
      robots: [{ robotId: "dummyRobot", position: 0 }],
      barId: recipe.barId || BAR_ID,
      graphicCode: "000",
      dispensingTime: 300,
      id: `dummy_${ri.name}`,
    },
    _id: pseudoObjectId()
  }));

  return {
    _id: instanceId,
    type: meta.type || "user",
    status: meta.status || "open",
    deliveryPosition: meta.deliveryPosition ?? 0,
    priority: meta.priority || false,
    color: meta.color || "#7BC043",
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    name: meta.name || recipe.name,
    recipe: { ...recipe, id: recipe._id || pseudoObjectId() },
    ingredients: ingredientsOut,
    appOrderId: meta.appOrderId || null,
    barId: recipe.barId || BAR_ID,
    statuses: { open: ms, producing: ms + 10, delivering: ms + 2000 },
    __v: 0,
    id: instanceId,
  };
}

// Start
async function start() {
  // Load ingredients from Milvus
  await refreshIngredients();
  await bridge.initialize();
  app.listen(PORT, () => console.log(`[MCP] listening on ${PORT}`));
}

start().catch(console.error);

