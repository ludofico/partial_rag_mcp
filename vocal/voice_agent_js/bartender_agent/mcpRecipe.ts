// import express from "express";
// import Ajv from "ajv";
// import { v4 as uuidv4 } from "uuid";
// import dotenv from "dotenv";
// import ollama from "ollama";

// dotenv.config();

// // --- Tipi per ricetta e drink ---
// interface Ingredient {
//   _id: string;
//   ingredientName: string;
//   ingredientType: string;
//   quantity: number;
//   action?: string;
// }

// interface Recipe {
//   _id: string;
//   name: string;

//   barId: string;
//   cup: string;
//   ingredients: Ingredient[];
// }

// interface Dispenser {
//   _id: string;
//   robots: { robotId: string; position: number }[];
//   barId: string;
//   graphicCode: string;
//   dispensingTime: number;
//   id: string;
// }

// interface DrinkIngredient extends Ingredient {
//   dispenser: Dispenser;
// }

// interface Drink {
//   _id: string;
//   id: string;
//   type: string;
//   status: string;
//   deliveryPosition: number;
//   priority: boolean;
//   color: string;
//   createdAt: string;
//   updatedAt: string;
//   name: string;
//   recipe: Recipe & { id: string };
//   ingredients: DrinkIngredient[];
//   appOrderId: string | null;
//   barId: string;
//   statuses: { open: number; producing: number; delivering: number };
//   __v: number;
// }

// // --- CONFIG ---
// const MQTT_URL = process.env.MQTT_URL || "wss://test-mqtt.makrshakr.app:8084";
// const BAR_ID = process.env.BAR_ID || "6200f80c2486704367ceb0c0";
// const PORT = 4000;
// const MQTT_QOS = process.env.MQTT_PUB_QOS ? parseInt(process.env.MQTT_PUB_QOS) : 1;
// const TOPIC_DRINK = `zoidberg/${BAR_ID}/drink`;

// // --- MQTT client ---
// const mqttClient = mqtt.connect(MQTT_URL, {
//   keepalive: 30,
//   reconnectPeriod: 2000,
//   path: "/mqtt",
//   username: 'backend',
//   password:'gFwtPg3DDJGw99f24P6eSYZM',
// });
// mqttClient.on("connect", () => console.log(`[MCP] MQTT connected → ${MQTT_URL}`));
// mqttClient.on("error", (e) => console.error("[MCP] MQTT error", e));
// mqttClient.on("reconnect", () => console.log("[MCP] MQTT reconnecting..."));

// // publish with timeout: non blocca l'HTTP indefinitamente
// function publishWithTimeout(topic: string, payload: any, timeoutMs = 3000): Promise<void> {
//   return new Promise((resolve, reject) => {
//     let called = false;
//     const timer = setTimeout(() => {
//       if (!called) {
//         called = true;
//         console.warn(`[MCP] publish timeout ${timeoutMs}ms — continuing without confirmation`);
//         return resolve(); // resolviamo comunque per evitare stallo
//       }
//     }, timeoutMs);

//     try {
//       mqttClient.publish(topic, JSON.stringify(payload), { qos: MQTT_QOS, retain: false }, (err) => {
//         if (called) return;
//         called = true;
//         clearTimeout(timer);
//         if (err) return reject(err);
//         resolve();
//       });
//     } catch (err) {
//       if (!called) {
//         called = true;
//         clearTimeout(timer);
//         return reject(err);
//       }
//     }
//   });
// }

// // --- AJV schema (minimo) ---
// const ajv = new Ajv({ allErrors: true, strict: false });
// const recipeSchema = {
//   type: "object",
//   required: ["_id", "name", "ingredients", "cup", "barId"],
//   properties: {
//     _id: { type: "string" },
//     name: { type: "string" },
//     barId: { type: "string" },
//     cup: { type: "string" },
//     ingredients: {
//       type: "array",
//       items: {
//         type: "object",
//         required: ["_id", "ingredientName", "ingredientType", "quantity"],
//         properties: {
//           _id: { type: "string" },
//           ingredientName: { type: "string" },
//           ingredientType: { type: "string" },
//           quantity: { type: "number" },
//           action: { type: "string" },
//         },
//       },
//     },
//   },
// };
// const validateRecipe = ajv.compile(recipeSchema);

// // --- Utilities ---
// function pseudoObjectId(): string {
//   return uuidv4().replace(/-/g, "").slice(0, 24);
// }
// function guessIngredientType(name: string): string {
//   const n = (name || "").toLowerCase();
//   if (/rum|vodka|gin|whiskey|aperol/.test(n)) return "Bottle";
//   if (/lime|succo|sciroppo|cocco/.test(n)) return "Beverage";
//   if (/ghiaccio|ice/.test(n)) return "Ice";
//   if (/menta|leaves/.test(n)) return "Leaf";
//   return "Other";
// }
// function resolveDispenser(ri: any, recipe: any, barId = BAR_ID) {
//   if (ri.ingredientType?.toLowerCase() === "ice" && recipe.dispenserIce) return recipe.dispenserIce;
//   return {
//     _id: `dummy_${ri._id || ri.ingredientName || "x"}`,
//     robots: [{ robotId: "dummyRobot", position: 0 }],
//     barId,
//     graphicCode: "000",
//     dispensingTime: 300,
//     id: `dummy_${ri._id || ri.ingredientName || "x"}`,
//   };
// }
// function buildDrink(recipe: any, meta: any) {
//   const now = new Date();
//   const ms = now.getTime();
//   const instanceId = pseudoObjectId();
//   const ingredientsOut = (recipe.ingredients || []).map((ri: any) => ({
//     ingredientType: ri.ingredientType || guessIngredientType(ri.ingredientName),
//     quantity: ri.quantity,
//     action: ri.action || "",
//     dispenser: resolveDispenser(ri, recipe, recipe.barId || BAR_ID),
//   }));
//   return {
//     _id: instanceId,
//     type: meta.type || "user",
//     status: meta.status || "open",
//     deliveryPosition: meta.deliveryPosition ?? 0,
//     priority: meta.priority || false,
//     color: meta.color || "#7BC043",
//     createdAt: now.toISOString(),
//     updatedAt: now.toISOString(),
//     name: meta.name || recipe.name,
//     recipe: { ...recipe, id: recipe._id },
//     ingredients: ingredientsOut,
//     appOrderId: meta.appOrderId || null,
//     barId: recipe.barId || BAR_ID,
//     statuses: { open: ms, producing: ms + 10, delivering: ms + 2000 },
//     __v: 0,
//     id: instanceId,
//   };
// }

// // --- safer JSON parse (attempts sane fixes, fallback) ---
// function safeJSONParse(str: string) {
//   if (!str || typeof str !== "string") return null;
//   try {
//     return JSON.parse(str);
//   } catch (err) {
//     try {
//       let cleaned = str.replace(/[\u2018\u2019\u201C\u201D]/g, '"'); // smart quotes -> "
//       cleaned = cleaned.replace(/,\s*([}\]])/g, "$1"); // trailing commas
//       // add quotes around unquoted words after colon (simple heuristic)
//       cleaned = cleaned.replace(/:\s*([A-Za-z_][A-Za-z0-9_\- ]*)([,\}\]])/g, ': "$1"$2');
//       return JSON.parse(cleaned);
//     } catch (err2) {
//       console.error("[MCP] safeJSONParse failed", err2);
//       return null;
//     }
//   }
// }

// // --- adapt LLM recipe into shape required by AJV schema ---
// function adaptLLMRecipe(llmRecipe: any) {
//   const rawIngredients = Array.isArray(llmRecipe?.ingredients) ? llmRecipe.ingredients : [];

//   const ingredients = rawIngredients.map((i: any) => {
//     const name = i.name || i.item || i.ingredientName || "Unknown";
//     let qty = 0;
//     if (typeof i.quantity === "number") qty = i.quantity;
//     else if (typeof i.quantity === "string") {
//       const m = i.quantity.match(/[\d]+/);
//       qty = m ? parseInt(m[0], 10) : 0;
//     } else if (typeof i.amount === "number") qty = i.amount;
//     return {
//       _id: pseudoObjectId(),
//       ingredientName: name,
//       ingredientType: guessIngredientType(name),
//       quantity: qty,
//       action: i.action || "",
//     };
//   });

//   return {
//     _id: pseudoObjectId(),
//     name: llmRecipe.name || llmRecipe.title || "Unnamed Recipe",
//     barId: llmRecipe.barId || BAR_ID,
//     cup: llmRecipe.cup || "DRINK",
//     ingredients,
//   };
// }

// // --- Tool handlers (validate_recipe) ---
// const tools = [
//   {
//     type: "function",
//     function: {
//       name: "validate_recipe",
//       description: "Validate a proposed recipe JSON against schema",
//       parameters: { type: "object", properties: { recipe: { type: "object" } }, required: ["recipe"] },
//     },
//   },
// ];

// async function handleToolCall(messages: any[], toolCall: any) {
//   if (toolCall.name === "validate_recipe") {
//     const recipe = toolCall.arguments?.recipe;
//     const valid = validateRecipe(recipe);
//     return { tool_name: "validate_recipe", output: { valid, errors: valid ? [] : validateRecipe.errors } };
//   }
//   return null;
// }

// // --- runWithTools with cycle limit + timeout guard ---
// async function runWithTools(messages: any[], totalTimeoutMs = 90_000, maxCycles = 4) {
//   const start = Date.now();
//   let cycles = 0;

//   while (true) {
//     if (Date.now() - start > totalTimeoutMs) {
//       throw new Error("OLLAMA_TOTAL_TIMEOUT");
//     }
//     cycles++;
//     if (cycles > maxCycles) throw new Error("TOOL_CYCLE_LIMIT");

//     // try to call Ollama (give internal timeout too)
//     let resp: any;
//     try {
//       resp = await ollama.chat({ model: "gpt-oss:latest", messages, tools, timeout: Math.min(120000, totalTimeoutMs) });
//     } catch (err) {
//       console.error("[MCP] ollama.chat error", err);
//       // fallback minimal response to avoid stallo
//       return { content: JSON.stringify({ name: "Errore ricetta", ingredients: [{ name: "Acqua", quantity: 0 }], steps: ["LLM error"] }) };
//     }

//     const msg = resp?.message;
//     if (!msg) {
//       // unexpected shape
//       return { content: JSON.stringify({ name: "Errore ricetta", ingredients: [{ name: "Acqua", quantity: 0 }], steps: ["No message"] }) };
//     }

//     // If model called a tool, handle at most one tool call per cycle and retry the loop
//     if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
//       let handled = false;
//       for (const tcall of msg.tool_calls) {
//         const result = await handleToolCall(messages, tcall);
//         if (result) {
//           messages.push({ role: "assistant", tool_name: result.tool_name, content: JSON.stringify(result.output) });
//           handled = true;
//           break; // handle one tool call and re-run the model (prevents tool storm)
//         }
//       }
//       if (handled) {
//         // continue loop -> model will be called again with appended tool output
//         continue;
//       }
//     }

//     // no tool calls or none handled -> return the message
//     return msg;
//   }
// }

// // --- Express endpoint ---
// const app = express();
// app.use(express.json());

// // app.post("/drinks/llm-suggest", async (req, res) => {
// //   console.log("[MCP] /drinks/llm-suggest called");
// //   try {
// //     const { userPrompt, meta } = req.body;
// //     const messages = [
// //       { role: "system", content: "You are a drink recipe assistant. Output valid JSON with name and ingredients." },
// //       { role: "user", content: userPrompt || "Create a drink recipe" },
// //     ];

// //     // call model with guards
// //     const msg = await runWithTools(messages, 90_000, 4);
// //     const content = msg?.content;
// //     if (!content) {
// //       console.warn("[MCP] no content from model, returning fallback");
// //       return res.status(502).json({ ok: false, error: "no_content_from_llm" });
// //     }

// //     // robust parse
// //     const parsed = safeJSONParse(content) || (() => {
// //       try { return JSON.parse(content); } catch { return null; }
// //     })();

// //     if (!parsed) {
// //       console.warn("[MCP] parsed LLM content invalid. Returning error");
// //       return res.status(400).json({ ok: false, error: "invalid_json_from_llm", raw: content });
// //     }

// //     // adapt & validate
// //     const adapted = adaptLLMRecipe(parsed);
// //     const valid = validateRecipe(adapted);
// //     if (!valid) {
// //       console.warn("[MCP] adapted recipe failed validation:", validateRecipe.errors);
// //       return res.status(400).json({ ok: false, error: "recipe_invalid", details: validateRecipe.errors });
// //     }

// //     // build and publish with safe timeout
// //     const drink = buildDrink(adapted, meta || {});
// //     try {
// //       await publishWithTimeout(TOPIC_DRINK, { drink }, 3000);
// //     } catch (pubErr) {
// //       console.warn("[MCP] publish failed but continuing:", pubErr);
// //     }

// //     return res.json({ ok: true, drink });
// //   } catch (err: any) {
// //     console.error("[MCP] llm-suggest error:", err);
// //     return res.status(500).json({ ok: false, error: err.message || String(err) });
// //   }
// // });
// app.post("/drinks/llm-suggest", async (req, res) => {
//   console.log("[DEBUG] → chiamata ricevuta /drinks/llm-suggest");

//   try {
//     const { userPrompt, meta } = req.body;
//     console.log("[DEBUG] userPrompt:", userPrompt);

//     const messages = [
//       { role: "system", content: "You are a drink recipe assistant. Output valid JSON with name and ingredients." },
//       { role: "user", content: userPrompt || "Create a drink recipe" },
//     ];

//     console.log("[DEBUG] → chiamo runWithTools");
//     const msg = await runWithTools(messages, 15000, 2); // 15s max, 2 cicli
//     console.log("[DEBUG] runWithTools finito:", msg);

//     const content = msg?.content;
//     if (!content) {
//       console.log("[DEBUG] Nessun contenuto da Ollama");
//       return res.status(502).json({ ok: false, error: "no_content_from_llm" });
//     }

//     console.log("[DEBUG] contenuto grezzo:", content);

//     const parsed = safeJSONParse(content);
//     console.log("[DEBUG] parsed:", parsed);

//     const adapted = adaptLLMRecipe(parsed);
//     console.log("[DEBUG] adapted:", adapted);

//     const valid = validateRecipe(adapted);
//     console.log("[DEBUG] validazione:", valid);

//     if (!valid) {
//       return res.status(400).json({ ok: false, error: "recipe_invalid", details: validateRecipe.errors });
//     }

//     const drink = buildDrink(adapted, meta || {});
//     console.log("[DEBUG] drink costruito:", drink);

//     console.log("[DEBUG] → provo a pubblicare su MQTT");
//     await publishWithTimeout(TOPIC_DRINK, { drink }, 2000);
//     console.log("[DEBUG] publish completato");

//     return res.json({ ok: true, drink });
//   } catch (err: any) {
//     console.error("[DEBUG] llm-suggest errore:", err);
//     return res.status(500).json({ ok: false, error: err.message || String(err) });
//   }
// });


// app.listen(PORT, () => {
//   console.log(`[MCP] listening on port ${PORT}`);
// });
import mqtt from "mqtt";
import express from "express";
import Ajv from "ajv";
import { v4 as uuidv4 } from "uuid";
import dotenv from "dotenv";
import ollama from "ollama";
import axios from "axios";
import { MilvusClient, RRFRanker, ConsistencyLevelEnum } from "@zilliz/milvus2-sdk-node";
dotenv.config();

// --- Logging helpers ---
type LogLevel = "debug" | "info" | "warn" | "error";
const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const LOG_LEVEL = (process.env.LOG_LEVEL as LogLevel) || "info";

function redact(key: string, value: unknown) {
  if (typeof key === "string" && /password|secret|token|authorization|auth/i.test(key)) {
    return "[REDACTED]";
  }
  if (typeof value === "string" && value.length > 200) return value.slice(0, 200) + "…";
  return value;
}

function safeMeta(meta?: Record<string, any>) {
  try {
    return meta ? JSON.parse(JSON.stringify(meta, redact)) : undefined;
  } catch {
    return undefined;
  }
}

function log(level: LogLevel, message: string, meta?: Record<string, any>) {
  if (LEVELS[level] < LEVELS[LOG_LEVEL]) return;
  const ts = new Date().toISOString();
  const payload = { ts, level, msg: message, ...safeMeta(meta) } as any;
  const line = JSON.stringify(payload);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else if (level === "info") console.log(line);
  else console.debug(line);
}

// --- CONFIG ---
const MQTT_URL = process.env.MQTT_URL || "wss://test-mqtt.makrshakr.app:8084";
const BAR_ID = process.env.BAR_ID || "6200f80c2486704367ceb0c0";
const PORT = 4000;
const MQTT_QOS = process.env.MQTT_PUB_QOS ? parseInt(process.env.MQTT_PUB_QOS) : 1;
const TOPIC_DRINK = `zoidberg/${BAR_ID}/drink`;
// Milvus / Embeddings / MCP bridge
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "embeddinggemma:latest"; // adjust to your local model
const OLLAMA_MCP_BRIDGE_URL = process.env.OLLAMA_MCP_BRIDGE_URL; // e.g. http://localhost:11435 (proxy to Ollama + MCP)
const MILVUS_ADDRESS = process.env.MILVUS_ADDRESS || "localhost:19530";
const MILVUS_USERNAME = process.env.MILVUS_USERNAME || "root";
const MILVUS_PASSWORD = process.env.MILVUS_PASSWORD || "Milvus";
const MILVUS_DB = process.env.MILVUS_DB || "ms_drinks";
const MILVUS_COLLECTION = process.env.MILVUS_COLLECTION || "drinks_Tipsy";
const MILVUS_EMBED_DIM = parseInt(process.env.MILVUS_EMBED_DIM || "768", 10);

// --- Tipi TypeScript ---
interface Ingredient {
  _id: string;
  ingredientName: string;
  ingredientType: string;
  quantity: number;
  action?: string;
}

interface Recipe {
  _id: string;
  name: string;
  barId: string;
  cup: string;
  ingredients: Ingredient[];
  dispenserIce?: Dispenser;
}

interface Dispenser {
  _id: string;
  robots: { robotId: string; position: number }[];
  barId: string;
  graphicCode: string;
  dispensingTime: number;
  id: string;
}

interface DrinkIngredient extends Ingredient {
  dispenser: Dispenser;
}

interface Drink {
  _id: string;
  id: string;
  type: string;
  status: string;
  deliveryPosition: number;
  priority: boolean;
  color: string;
  createdAt: string;
  updatedAt: string;
  name: string;
  recipe: Recipe & { id: string };
  ingredients: DrinkIngredient[];
  appOrderId: string | null;
  barId: string;
  statuses: { open: number; producing: number; delivering: number };
  __v: number;
}

interface ToolCall {
  name: string;
  arguments: { [key: string]: any };
}

interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
}

// --- MQTT client ---
log("info", "[MCP] init", { PORT, BAR_ID, LOG_LEVEL, MQTT_QOS });
const mqttClient = mqtt.connect(MQTT_URL, {
  keepalive: 30,
  reconnectPeriod: 2000,
  path: "/mqtt",
  username: "backend",
  password: "gFwtPg3DDJGw99f24P6eSYZM",
});
mqttClient.on("connect", () => log("info", "[MCP] MQTT connected", { url: MQTT_URL }));
mqttClient.on("error", (e) => log("error", "[MCP] MQTT error", { error: String(e) }));
mqttClient.on("reconnect", () => log("warn", "[MCP] MQTT reconnecting"));

function publishWithTimeout(topic: string, payload: any, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    let called = false;
    const timer = setTimeout(() => {
      if (!called) {
        called = true;
        log("warn", "[MCP] publish timeout — continuing without confirmation", { topic, timeoutMs });
        return resolve();
      }
    }, timeoutMs);

    try {
      const qos: 0 | 1 | 2 = Math.max(0, Math.min(2, MQTT_QOS)) as 0 | 1 | 2;
      log("debug", "[MCP] publish start", { topic, qos, retain: false });
      mqttClient.publish(topic, JSON.stringify(payload), { qos, retain: false }, (err) => {
        if (called) return;
        called = true;
        clearTimeout(timer);
        if (err) {
          log("error", "[MCP] publish error", { topic, error: String(err) });
          return reject(err);
        }
        log("info", "[MCP] publish ok", { topic });
        resolve();
      });
    } catch (err) {
      if (!called) {
        called = true;
        clearTimeout(timer);
        log("error", "[MCP] publish threw", { topic, error: String(err) });
        return reject(err);
      }
    }
  });
}

// --- AJV schema ---
const ajv = new Ajv({ allErrors: true, strict: false });
const recipeSchema = {
  type: "object",
  required: ["_id", "name", "ingredients", "cup", "barId"],
  properties: {
    _id: { type: "string" },
    name: { type: "string" },
    barId: { type: "string" },
    cup: { type: "string" },
    ingredients: {
      type: "array",
      items: {
        type: "object",
        required: ["_id", "ingredientName", "ingredientType", "quantity"],
        properties: {
          _id: { type: "string" },
          ingredientName: { type: "string" },
          ingredientType: { type: "string" },
          quantity: { type: "number" },
          action: { type: "string" },
        },
      },
    },
  },
};
const validateRecipe = ajv.compile<Recipe>(recipeSchema);

// --- Utilities ---
function pseudoObjectId(): string {
  return uuidv4().replace(/-/g, "").slice(0, 24);
}

// We intentionally avoid regex heuristics for ingredient typing; see attributeIngredientType()

function resolveDispenser(ri: Ingredient, recipe: Recipe, barId = BAR_ID): Dispenser {
  if ((ri.ingredientType || "").toLowerCase() === "ice" && recipe.dispenserIce) return recipe.dispenserIce;
  return {
    _id: `dummy_${ri._id || ri.ingredientName}`,
    robots: [{ robotId: "dummyRobot", position: 0 }],
    barId,
    graphicCode: "000",
    dispensingTime: 300,
    id: `dummy_${ri._id || ri.ingredientName}`,
  };
}

function buildDrink(recipe: Recipe, meta: Partial<Drink> = {}): Drink {
  const now = new Date();
  const ms = now.getTime();
  const instanceId = pseudoObjectId();

  const ingredientsOut: DrinkIngredient[] = recipe.ingredients.map((ri) => ({
    _id: ri._id,
    ingredientName: ri.ingredientName,
    ingredientType: ri.ingredientType,
    quantity: ri.quantity,
    action: ri.action || "",
    dispenser: resolveDispenser(ri, recipe, recipe.barId),
  }));

  return {
    _id: instanceId,
    id: instanceId,
    type: meta.type || "user",
    status: meta.status || "open",
    deliveryPosition: meta.deliveryPosition ?? 0,
    priority: meta.priority || false,
    color: meta.color || "#7BC043",
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    name: meta.name || recipe.name,
    recipe: { ...recipe, id: recipe._id },
    ingredients: ingredientsOut,
    appOrderId: meta.appOrderId ?? null,
    barId: recipe.barId,
    statuses: { open: ms, producing: ms + 10, delivering: ms + 2000 },
    __v: 0,
  };
}
function parseIngredient(str: string): Ingredient {
  const match = str.match(/([\d.]+)\s*(oz|ml)?\s*(.*)/i);
  let quantity = 0;
  let ingredientName = str;
  if (match) {
    quantity = parseFloat(match[1]);
    ingredientName = match[3].trim();
  }
  return {
    _id: pseudoObjectId(),
    ingredientName,
    ingredientType: "Other", // temporary; will be attributed precisely later
    quantity,
    action: "",
  };
}

function safeJSONParse(str: string) {
  if (!str || typeof str !== "string") return null;
  try {
    return JSON.parse(str);
  } catch {
    try {
      let cleaned = str.replace(/[\u2018\u2019\u201C\u201D]/g, '"');
      cleaned = cleaned.replace(/```json|```/g, "").trim();
      cleaned = cleaned.replace(/,\s*([}\]])/g, "$1");
      cleaned = cleaned.replace(/:\s*([A-Za-z_][A-Za-z0-9_\- ][/`/]*)([,\}\]])/g, ': "$1"$2');
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }
}

// ----------------- Milvus + Embeddings -----------------
const milvusClient = new MilvusClient({ address: MILVUS_ADDRESS, username: MILVUS_USERNAME, password: MILVUS_PASSWORD });
// Try connect early (non-blocking if fails; retrieval will handle errors)
// @ts-ignore
milvusClient.connectPromise?.catch(() => void 0);

async function embedText(text: string): Promise<number[] | null> {
  try {
    // Prefer modern API name 'embed'
    // @ts-ignore
    if (typeof (ollama as any).embed === "function") {
      const out = await (ollama as any).embed({ model: EMBEDDING_MODEL, input: text });
      const vec = out?.embedding || out?.embeddings?.[0] || out?.data?.[0]?.embedding || null;
      if (Array.isArray(vec) && vec.length > 0) return vec;
    }
    // Fallback: older experimental name 'embeddings'
    // @ts-ignore
    if (typeof (ollama as any).embeddings === "function") {
      const out = await (ollama as any).embeddings({ model: EMBEDDING_MODEL, prompt: text });
      const vec = out?.embedding || out?.data?.[0]?.embedding || null;
      if (Array.isArray(vec) && vec.length > 0) return vec;
    }
    log("warn", "[RAG] No embedding produced");
    return null;
  } catch (e: any) {
    log("warn", "[RAG] embedding failed", { error: String(e) });
    return null;
  }
}

type RetrievedChunk = { id: string | number; score?: number; payload?: any };

async function retrieveContextFromMilvus(query: string, k = 5): Promise<RetrievedChunk[]> {
  try {
    const vector = await embedText(query || "");
    if (!vector || vector.length === 0) return [];
    if (vector.length !== MILVUS_EMBED_DIM) {
      log("warn", "[RAG] embedding dim mismatch (Milvus)", { have: vector.length, expected: MILVUS_EMBED_DIM });
      return [];
    }
    // Ensure collection is loaded
    try {
      await milvusClient.loadCollection({ db_name: MILVUS_DB, collection_name: MILVUS_COLLECTION });
    } catch {
      // ignore
    }
    const res: any = await (milvusClient as any).search({
      db_name: MILVUS_DB,
      collection_name: MILVUS_COLLECTION,
      data: [vector],
      limit: k,
      metric_type: "COSINE",
      output_fields: ["payload"],
      consistency_level: ConsistencyLevelEnum.Strong,
      rarank: RRFRanker(100),
    } as any);
    const results = res?.results || [];
    return results.map((r: any) => ({ id: r.id ?? r.pk ?? "?", score: r.score ?? r.distance, payload: r.payload ?? r.fields?.payload }));
  } catch (e: any) {
    log("warn", "[RAG] Milvus search failed", { error: String(e?.message || e) });
    return [];
  }
}

function formatContext(
  chunks: RetrievedChunk[],
  maxChars = 20000
): { text: string; truncated: boolean; shown: number; total: number; omitted: number } {
  const total = chunks.length;
  if (!total) return { text: "", truncated: false, shown: 0, total: 0, omitted: 0 };
  const out: string[] = [];
  let currentLength = 0;
  let shown = 0;
  for (const c of chunks) {
    const row = typeof c.payload === "string" ? c.payload : JSON.stringify(c.payload);
    const line = `- ${row}`;
    if (shown > 0 && currentLength + line.length + 1 > maxChars) break;
    out.push(line);
    currentLength += line.length + 1;
    shown++;
    if (currentLength >= maxChars) break;
  }
  const truncated = shown < total;
  if (truncated) out.push(`... [TRUNCATED: showed ${shown} of ${total} items – omitted ${total - shown}]`);
  return { text: out.join("\n"), truncated, shown, total, omitted: total - shown };
}

// ----------------- Ingredient type attribution -----------------
type IngredientType = "Bottle" | "Beverage" | "Flavour" | "Garnish" | "Granular" | "Ice" | "Leaf" | "Other";
const TYPE_LABELS: { type: IngredientType; description: string }[] = [
  { type: "Bottle", description: "Alcoholic spirits and liqueurs dispensed from bottles (gin, vodka, rum, whiskey, aperol, campari, tequila)." },
  { type: "Beverage", description: "Non-alcoholic liquids and mixers (juices, syrups, soda, tonic, coconut, lime juice, coffee, milk, water)." },
  { type: "Flavour", description: "Flavourings and extracts (bitters, flavor drops, essences)." },
  { type: "Garnish", description: "Garnishes used in drinks (fruit slices, olives, cherries)." },
  { type: "Granular", description: "Granular ingredients (sugar, salt, spices in granular form)." },
  { type: "Ice", description: "Ice in any form (cubes, crushed, nugget)." },
  { type: "Leaf", description: "Fresh herbs and leaves (mint, basil, rosemary)." },
  { type: "Other", description: "Other ingredients (garnishes, spices, salts, sugars, granulars)." },
];

let LABEL_VECS: Record<IngredientType, number[]> | null = null;
async function ensureLabelEmbeddings(): Promise<Record<IngredientType, number[]>> {
  if (LABEL_VECS && Object.values(LABEL_VECS).every((a) => Array.isArray(a) && a.length > 0)) return LABEL_VECS;
  const computed: Record<IngredientType, number[]> = { Bottle: [], Beverage: [], Ice: [], Leaf: [], Other: [], Flavour: [], Garnish: [], Granular: [] };
  for (const item of TYPE_LABELS) {
    const v = await embedText(`${item.type}: ${item.description}`);
    computed[item.type] = v || [];
  }
  LABEL_VECS = computed;
  return computed;
}

function cosine(a: number[], b: number[]): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return -1;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (na === 0 || nb === 0) return -1;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

const typeCache = new Map<string, IngredientType>();

function deriveTypeFromPayload(payload: any): IngredientType | null {
  if (!payload || typeof payload !== "object") return null;
  const keys = Object.keys(payload).map((k) => k.toLowerCase());
  // Prefer explicit fields if present
  const explicit = (payload.ingredientType || payload.type || payload.category || payload.group || payload.kind || "").toString().toLowerCase();
  if (explicit.includes("bottle") || explicit.includes("spirit") || explicit.includes("liqueur") || explicit.includes("alcohol")) return "Bottle";
  if (explicit.includes("beverage") || explicit.includes("juice") || explicit.includes("syrup") || explicit.includes("soda") || explicit.includes("milk") || explicit.includes("coffee")) return "Beverage";
  if (explicit.includes("ice")) return "Ice";
  if (explicit.includes("leaf") || explicit.includes("herb") || explicit.includes("mint") || explicit.includes("basil")) return "Leaf";

  // Infer from keys
  if (keys.some((k) => k.includes("bottle") || k.includes("abv") || k.includes("spirit") || k.includes("brand"))) return "Bottle";
  if (keys.some((k) => k.includes("juice") || k.includes("beverage") || k.includes("syrup") || k.includes("soda") || k.includes("milk") || k.includes("coffee"))) return "Beverage";
  if (keys.some((k) => k.includes("ice"))) return "Ice";
  if (keys.some((k) => k.includes("leaf") || k.includes("leaves") || k.includes("herb") || k.includes("mint") || k.includes("basil"))) return "Leaf";
  if (keys.some((k) => k.includes("garnish") || k.includes("granular") || k.includes("flavour") || k.includes("flavor") || k.includes("zest") || k.includes("salt") || k.includes("sugar"))) return "Other";
  return null;
}

async function attributeIngredientType(name: string): Promise<IngredientType> {
  const key = (name || "").trim().toLowerCase();
  if (!key) return "Other";
  const cached = typeCache.get(key);
  if (cached) return cached;

  // 1) RAG voting from Milvus top-k payloads
  const neighbors = await retrieveContextFromMilvus(name, 6);
  const votes: Record<IngredientType, number> = { Bottle: 0, Beverage: 0, Ice: 0, Leaf: 0, Other: 0 };
  for (const n of neighbors) {
    const t = deriveTypeFromPayload(n.payload);
    if (t) votes[t] += 1;
  }
  let best: IngredientType = "Other";
  let bestCount = -1;
  for (const t of Object.keys(votes) as IngredientType[]) {
    if (votes[t] > bestCount) { best = t; bestCount = votes[t]; }
  }

  // 2) If uncertain (no clear votes), classify via label-embedding similarity (no regex)
  if (bestCount <= 1) {
    const vec = await embedText(name);
    const labels = await ensureLabelEmbeddings();
    let bestScore = -2;
    for (const t of Object.keys(labels) as IngredientType[]) {
      const score = cosine(vec || [], labels[t] || []);
      if (score > bestScore) { bestScore = score; best = t; }
    }
  }

  typeCache.set(key, best);
  return best;
}

async function adaptLLMRecipe(llmRecipe: any): Promise<Recipe> {
  const rawIngredients = Array.isArray(llmRecipe?.ingredients) ? llmRecipe.ingredients : [];
  const ingredients: Ingredient[] = [];
  for (const i of rawIngredients) {
    let ing: Ingredient;
    if (typeof i === "string") ing = parseIngredient(i);
    else {
      const name = i.name || i.item || i.ingredientName || "Unknown";
      let qty = 0;
      if (typeof i.quantity === "number") qty = i.quantity;
      else if (typeof i.quantity === "string") { const m = i.quantity.match(/[\d.]+/); qty = m ? parseFloat(m[0]) : 0; }
      else if (typeof i.amount === "number") qty = i.amount;
      ing = { _id: pseudoObjectId(), ingredientName: name, ingredientType: "Other", quantity: qty, action: i.action || "" };
    }
    // Precise attribution without regex
    ing.ingredientType = await attributeIngredientType(ing.ingredientName);
    ingredients.push(ing);
  }

  return { _id: pseudoObjectId(), name: llmRecipe.name || llmRecipe.title || "Unnamed Recipe", barId: llmRecipe.barId || BAR_ID, cup: llmRecipe.cup || "DRINK", ingredients };
}

// --- Tool handling ---
const tools = [
  {
    type: "function",
    function: {
      name: "validate_recipe",
      description: "Validate a proposed recipe JSON against schema",
      parameters: { type: "object", properties: { recipe: { type: "object" } }, required: ["recipe"] },
    },
  },
];

async function handleToolCall(messages: LLMMessage[], toolCall: ToolCall) {
  if (toolCall.name === "validate_recipe") {
    const recipe = toolCall.arguments.recipe as Recipe;
    const valid = validateRecipe(recipe);
    return { tool_name: "validate_recipe", output: { valid, errors: valid ? [] : validateRecipe.errors } };
  }
  return null;
}

// --- runWithTools ---
// Bridge-aware chat: if OLLAMA_MCP_BRIDGE_URL is set, use its /api/chat endpoint; otherwise use ollama.chat directly
async function chatWithBridgeOrOllama(payload: any): Promise<any> {
  if (OLLAMA_MCP_BRIDGE_URL) {
    try {
      const url = `${OLLAMA_MCP_BRIDGE_URL.replace(/\/$/, "")}/api/chat`;
      const resp = await axios.post(url, payload, { timeout: 20000 });
      return resp.data;
    } catch (e: any) {
      log("warn", "[MCP] bridge chat failed, falling back to direct ollama", { error: String(e?.message || e) });
    }
  }
  // direct
  return await (ollama as any).chat(payload);
}

async function runWithTools(messages: LLMMessage[], totalTimeoutMs = 90000, maxCycles = 3): Promise<LLMMessage> {
  const start = Date.now();
  let cycles = 0;

  while (true) {
    if (Date.now() - start > totalTimeoutMs) throw new Error("OLLAMA_TOTAL_TIMEOUT");
    cycles++;
    if (cycles > maxCycles) throw new Error("TOOL_CYCLE_LIMIT");
    log("debug", "[MCP] runWithTools cycle", { cycle: cycles, remainingMs: totalTimeoutMs - (Date.now() - start) });
    let resp: any;
    try {
      resp = await chatWithBridgeOrOllama({
        model: "llama3.1:8b",
        messages: messages as any,
        tools: tools as any,
        stream: false,
        options: { temperature: 0.2 },
      });
    } catch (err) {
      log("error", "[MCP] ollama.chat error", { error: String(err) });
      return {
        role: "assistant",
        content: JSON.stringify({ name: "Errore ricetta", ingredients: [{ ingredientName: "Acqua", quantity: 0 }], steps: ["LLM error"] }),
      };
    }

    const msg = resp?.message as LLMMessage | undefined;
    if (!msg) {
      log("warn", "[MCP] missing message from ollama.chat");
      return {
        role: "assistant",
        content: JSON.stringify({ name: "Errore ricetta", ingredients: [{ ingredientName: "Acqua", quantity: 0 }], steps: ["No message"] }),
      };
    }

    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      log("debug", "[MCP] tool calls present", { count: msg.tool_calls.length });
      let handled = false;
      for (const tcall of msg.tool_calls) {
        const result = await handleToolCall(messages, tcall);
        if (result) {
          messages.push({ role: "assistant", tool_name: result.tool_name, content: JSON.stringify(result.output) });
          handled = true;
          break;
        }
      }
      if (handled) {
        log("debug", "[MCP] tool call handled, repeating cycle", { cycle: cycles });
        continue;
      }
    }

    return msg;
  }
}
// (Qdrant code removed and replaced with Milvus)
// --- Express endpoint ---
const app = express();
app.use(express.json());

// Request ID + basic access logs
app.use((req, res, next) => {
  const reqId = (req.headers["x-request-id"] as string) || uuidv4();
  (req as any).reqId = reqId;
  const start = Date.now();
  log("info", "[HTTP] →", { reqId, method: req.method, url: req.url });
  res.on("finish", () => {
    const dur = Date.now() - start;
    log("info", "[HTTP] ←", { reqId, method: req.method, url: req.url, status: res.statusCode, durationMs: dur });
  });
  next();
});

app.post("/drinks/llm-suggest", async (req, res) => {
  const reqId = (req as any).reqId;
  log("info", "[MCP] /drinks/llm-suggest", { reqId });
  try {
    const { userPrompt, meta } = req.body;
    log("debug", "[MCP] input", { reqId, userPromptLength: typeof userPrompt === "string" ? userPrompt.length : 0 });
    // Retrieve inventory/context from Milvus using prompt
    const retrieved = await retrieveContextFromMilvus(userPrompt || "", 6);
    const ctx = formatContext(retrieved, 20000);
    log("info", "[RAG] retrieved context", { reqId, n: retrieved.length, shown: ctx.shown, truncated: ctx.truncated });
    console.debug("[RAG] context preview:\n" + ctx.text);
    const schemaSpec = `JSON schema: { "type":"object", "required":["name","ingredients","cup","barId"], "properties": { "name":{"type":"string"}, "cup":{"type":"string"}, "barId":{"type":"string"}, "ingredients":{"type":"array","items":{"type":"object","required":["name","quantity"],"properties":{"name":{"type":"string"},"quantity":{"type":"number"},"action":{"type":"string"}}}} } }`;
    const guardrails = `Rules: 1) Reply with RAW JSON only (no prose, no markdown). 2) Do not invent facts; if uncertain set quantity to 0 or omit. 3) Use standard units without text in quantity (numbers only). 4) Prefer ingredients available in Context. 5) Keep total <= 8 ingredients. 6) If you need to validate, call validate_recipe tool.`;
    const bartenderPersona = `You are a charismatic bartender: confident, concise, and precise about recipes, but you still output ONLY JSON without extra text.`;
    const contextSystem = ctx.text
      ? `${bartenderPersona}\n${guardrails}\n${schemaSpec}\nContext (top-k):\n${ctx.text}`
      : `${bartenderPersona}\n${guardrails}\n${schemaSpec}`;

    const messages: LLMMessage[] = [
      { role: "system", content: contextSystem },
      { role: "user", content: userPrompt || "Create a drink recipe" },
    ];

    const msg = await runWithTools(messages, 15000, 2);

    const content = msg?.content;
    if (!content) {
      log("warn", "[MCP] no content from LLM", { reqId });
      return res.status(502).json({ ok: false, error: "no_content_from_llm" });
    }

    const parsed = safeJSONParse(content);
    if (!parsed) {
      log("warn", "[MCP] invalid JSON from LLM", { reqId, sample: content.slice(0, 120) + (content.length > 120 ? "…" : "") });
      return res.status(502).json({ ok: false, error: "invalid_json_from_llm" });
    }

    const adapted = await adaptLLMRecipe(parsed);
    log("debug", "[MCP] adapted", { reqId, ingredients: adapted.ingredients.length });

    if (!validateRecipe(adapted)) {
      log("warn", "[MCP] recipe invalid", { reqId, errors: validateRecipe.errors });
      return res.status(400).json({ ok: false, error: "recipe_invalid", details: validateRecipe.errors });
    }

    const drink = buildDrink(adapted, meta || {});
    log("info", "[MCP] publishing drink", { reqId, name: drink.name });
    await publishWithTimeout(TOPIC_DRINK, { drink }, 2000);
    log("info", "[MCP] published", { reqId });

    return res.json({ ok: true, drink });
  } catch (err: any) {
    log("error", "[MCP] handler error", { error: err?.message || String(err) });
    return res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.listen(PORT, () => log("info", "[MCP] listening", { PORT }));
