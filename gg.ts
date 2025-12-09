// server.mjs
/**
 * PoC: RAG cocktail customizer
 * - Node.js ESM
 * - Dependencies: axios, express, mqtt, ajv, uuid, @qdrant/js-client-rest, ollama, dotenv
 * - Run: NODE_OPTIONS=--experimental-specifier-resolution=node node server.mjs
 *
 * Env vars (example):
 *   PORT=4000
 *   BAR_ID=6200f80c2486704367ceb0c0
 *   MQTT_URL=wss://test-mqtt.makrshakr.app:8084
 *   MQTT_USER=backend
 *   MQTT_PASS=...
 *   QDRANT_URL=http://localhost:6333
 *   QDRANT_COLLECTION=drinks_768
 *   QDRANT_VECTOR_NAME= (optional)
 *   EMBEDDING_MODEL=embeddinggemma:latest
 *   OLLAMA_HOST=http://localhost:11434
 *   LOG_LEVEL=info
 *
 * Keep this file single-file for PoC clarity. Production: split modules.
 */

import dotenv from "dotenv";
dotenv.config();

import express from "express";
import axios from "axios";
import mqtt from "mqtt";
import Ajv from "ajv";
import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { QdrantClient } from "@qdrant/js-client-rest";
import ollama from "ollama";

/* ===========================
   Config and utilities
   =========================== */

const PORT = parseInt(process.env.PORT || "4000", 10);
const BAR_ID = process.env.BAR_ID || "6200f80c2486704367ceb0c0";
const MQTT_URL = process.env.MQTT_URL || "wss://test-mqtt.makrshakr.app:8084";
const MQTT_USER = process.env.MQTT_USER || "backend";
const MQTT_PASS = process.env.MQTT_PASS || "gFwtPg3DDJGw99f24P6eSYZM";
const TOPIC_DRINK = `zoidberg/${BAR_ID}/drink`;

const QDRANT_URL = process.env.QDRANT_URL || "http://localhost:6333";
const QDRANT_COLLECTION = process.env.QDRANT_COLLECTION || "drinks_768";
const QDRANT_VECTOR_NAME = process.env.QDRANT_VECTOR_NAME || undefined;
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "embeddinggemma:latest";

const LOG_LEVEL = process.env.LOG_LEVEL || "info";

const axiosInstance = axios.create({
  // You can tune timeouts / headers globally here
  timeout: 10_000,
});

/* Simple structured logger */
function log(level, msg, meta = {}) {
  const LV = { debug: 10, info: 20, warn: 30, error: 40 };
  if ((LV[level] ?? 20) < (LV[LOG_LEVEL] ?? 20)) return;
  const out = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...meta,
  };
  if (level === "error") console.error(JSON.stringify(out));
  else if (level === "warn") console.warn(JSON.stringify(out));
  else console.log(JSON.stringify(out));
}

/* safe JSON parse with heuristics */
function safeJSONParse(str) {
  if (!str || typeof str !== "string") return null;
  try {
    return JSON.parse(str);
  } catch {
    try {
      let s = str.replace(/[\u2018\u2019\u201C\u201D]/g, '"');
      s = s.replace(/```json|```/g, "");
      s = s.replace(/,\s*([}\]])/g, "$1"); // trailing commas
      return JSON.parse(s);
    } catch (e) {
      return null;
    }
  }
}

/* ---------------------------
   Qdrant client + helpers
   --------------------------- */
const qClient = new QdrantClient({ url: QDRANT_URL });

async function ensureQdrantCollection(vectorSize = 768) {
  try {
    // getCollections exists -> check presence
    // client versions vary: use getCollections()
    const cols = await (qClient as any).getCollections?.();
    const exists = Boolean(
      cols?.collections?.some?.((c) => c.name === QDRANT_COLLECTION)
    );
    if (!exists) {
      await qClient.createCollection(QDRANT_COLLECTION, {
        vectors: { size: vectorSize, distance: "Cosine" },
      });
      log("info", "Qdrant: collection created", { collection: QDRANT_COLLECTION, vectorSize });
    } else {
      log("info", "Qdrant: collection exists", { collection: QDRANT_COLLECTION });
    }
  } catch (e) {
    log("error", "ensureQdrantCollection failed", { error: String(e) });
    throw e;
  }
}

async function getQdrantVectorInfo(collection = QDRANT_COLLECTION) {
  try {
    // different client versions return shape differently — be defensive
    const info: any = await (qClient as any).getCollection(collection);
    const vectors = info?.result?.config?.params?.vectors || info?.result?.vectors || info?.config?.params?.vectors || info?.vectors;
    if (!vectors) return null;
    if (typeof vectors.size === "number") return { size: vectors.size };
    const names = Object.keys(vectors || {});
    if (names.length > 0) {
      const name = names[0];
      const size = vectors[name]?.size;
      return { size, name };
    }
    return null;
  } catch (e) {
    log("warn", "getQdrantVectorInfo failed", { error: String(e) });
    return null;
  }
}

/* upsert batch safe */
async function upsertPoints(points, batchSize = 128) {
  // points: [{ id, vector, payload }]
  for (let i = 0; i < points.length; i += batchSize) {
    const batch = points.slice(i, i + batchSize);
    try {
      await qClient.upsert(QDRANT_COLLECTION, { wait: true, points: batch });
      log("info", "Qdrant upsert batch done", { count: batch.length, offset: i });
    } catch (e) {
      log("error", "Qdrant upsert batch failed", { offset: i, error: String(e) });
      // do not throw immediately; try to continue with next batch
    }
  }
}

/* ---------------------------
   Ollama embeddings wrapper
   --------------------------- */

async function embedText(text) {
  try {
    // compat: prefer embeddings(), fallback to embed()
    // Some clients expose (ollama as any).embeddings or .embed
    // We'll try both and normalize to array
    // Using prompt=input pattern
    // Note: depending on your ollama SDK, adapt keys
    // Try embeddings()
    if (typeof (ollama as any).embeddings === "function") {
      const out = await (ollama as any).embeddings({ model: EMBEDDING_MODEL, prompt: text });
      const vec = out?.embedding || out?.data?.[0]?.embedding || out?.data?.[0]?.embedding_vector;
      if (Array.isArray(vec)) return vec;
    }
    if (typeof (ollama as any).embed === "function") {
      const out = await (ollama as any).embed({ model: EMBEDDING_MODEL, input: text });
      const vec = out?.embedding || out?.data?.[0]?.embedding;
      if (Array.isArray(vec)) return vec;
    }
    // fallback: try ollama.post to embeddings endpoint
    if (typeof (ollama as any).post === "function") {
      try {
        const res = await (ollama as any).post(`/embeddings`, { model: EMBEDDING_MODEL, input: text });
        const vec = res?.data?.[0]?.embedding;
        if (Array.isArray(vec)) return vec;
      } catch (_) {}
    }
    log("warn", "No embeddings method found on ollama client");
    return null;
  } catch (e) {
    log("warn", "embedText failed", { error: String(e) });
    return null;
  }
}

/* ---------------------------
   Ingestion: fetch endpoints + index
   --------------------------- */

/**
 * Your endpoints are already in the original snippet — we keep the same set.
 * Adjust paths array below if you want to include/exclude endpoints.
 */
const API_BASE = "https://test-be.makrshakr.app";
const API_HEADERS = {
  Host: "test-be.makrshakr.app",
  "user-agent": "insomnia/11.6.1",
  authorization: process.env.MAKR_TOKEN || "", // IMPORTANT: set token in env
  "x-bar": BAR_ID,
};

const PATHS = [
  "udispenser/bottles/",
  "uingredient/flavours",
  "uingredient/garnishes",
  "uingredient/granulars",
  "uingredient/leaves",
  "uingredient/beverages",
  "uingredient/coffee",
  "uingredient/milk",
  "uingredient/humans",
];

async function fetchData(path) {
  try {
    const url = `${API_BASE}/${path.replace(/^\//, "")}`;
    const res = await axiosInstance.get(url, { headers: API_HEADERS, timeout: 10_000 });
    // original code assumed res.data.data
    const payload = res?.data?.data ?? res?.data ?? null;
    if (!payload) {
      log("warn", "fetchData empty payload", { path, url, status: res?.status });
      return [];
    }
    return Array.isArray(payload) ? payload : [payload];
  } catch (e) {
    log("error", "fetchData failed", { path, error: String(e) });
    return [];
  }
}

/* create id for qdrant points deterministically */
function makePointId(originalId) {
  // if originalId exists, use uuidv5 of string and URL namespace
  try {
    const s = String(originalId || uuidv4());
    return uuidv5(s, uuidv5.URL);
  } catch {
    return uuidv4();
  }
}

/* Create embedding for an item (stringify heuristics) */
async function createEmbeddingForItem(item) {
  // craft a compact textual representation to embed
  let text = "";
  try {
    const name = item?.name || item?.ingredientName || item?.title || item?.id || "";
    const category = item?.ingredientType || item?.type || item?.category || "";
    const desc = item?.description || item?.notes || "";
    const extras = [];
    if (item?.barId) extras.push(`barId:${item.barId}`);
    if (item?.id) extras.push(`id:${item.id}`);
    text = `${name} ${category} ${desc} ${extras.join(" ")}`.trim();
    if (!text) text = JSON.stringify(item).slice(0, 1000);
  } catch {
    text = JSON.stringify(item).slice(0, 1000);
  }
  const vec = await embedText(text);
  return vec;
}

/* Ingest one path -> fetch -> create embeddings -> upsert */
async function ingestPath(path, batchSize = 64, parallelEmbeds = 8) {
  const items = await fetchData(path);
  if (!items || items.length === 0) {
    log("info", "ingestPath: no items", { path });
    return 0;
  }
  log("info", "ingestPath: items", { path, n: items.length });

  // create points by batching embedding requests to limit concurrency
  const points = [];
  for (let i = 0; i < items.length; i += parallelEmbeds) {
    const slice = items.slice(i, i + parallelEmbeds);
    const vecs = await Promise.all(slice.map((it) => createEmbeddingForItem(it)));
    for (let j = 0; j < slice.length; j++) {
      const item = slice[j];
      const vector = vecs[j];
      if (!vector || !Array.isArray(vector) || vector.length === 0) {
        log("warn", "embedding missing, skipping item", { path, index: i + j, itemId: item?.id ?? item?._id });
        continue;
      }
      const id = makePointId(item?.id ?? item?._id ?? JSON.stringify(item).slice(0, 20));
      points.push({ id, vector, payload: item });
    }
  }

  if (points.length === 0) {
    log("warn", "ingestPath produced 0 points", { path });
    return 0;
  }

  // upsert in batches
  await upsertPoints(points, batchSize);
  return points.length;
}

/* Full reindex across all PATHS */
async function reindexAll() {
  log("info", "reindexAll: start", { paths: PATHS.length });
  await ensureQdrantCollection();
  const counts = {};
  for (const p of PATHS) {
    const n = await ingestPath(p);
    counts[p] = n;
  }
  log("info", "reindexAll: done", { counts });
  return counts;
}

/* ---------------------------
   RAG retrieval + formatting
   --------------------------- */

async function retrieveTopK(query, barId, k = 6) {
  const vector = await embedText(query);
  if (!vector) {
    log("warn", "retrieveTopK: failed embedding for query");
    return [];
  }

  const info = await getQdrantVectorInfo();
  if (info && info.size && info.size !== vector.length) {
    log("warn", "retrieveTopK: embedding size mismatch", { have: vector.length, expected: info.size });
    // best-effort: still try but many Qdrant clients will reject
    // return [];
  }

  const filter = barId
    ? {
        should: [
          { key: "barId", match: { value: barId } },
          { key: "recipe.barId", match: { value: barId } },
          { key: "meta.barId", match: { value: barId } },
        ],
      }
    : undefined;

  const searchParams = {
    vector: info?.name ? { name: info.name, vector } : vector,
    limit: k,
    with_payload: true,
    filter,
  };

  try {
    const client = new QdrantClient({ url: QDRANT_URL });
    let results = await client.search(QDRANT_COLLECTION, searchParams);
    if ((!results || results.length === 0) && filter) {
      // fallback: unfiltered
      log("info", "retrieveTopK: retrying unfiltered search");
      results = await client.search(QDRANT_COLLECTION, {
        vector: info?.name ? { name: info.name, vector } : vector,
        limit: k,
        with_payload: true,
      });
    }
    return (results || []).map((r) => ({ id: r.id, score: r.score, payload: r.payload }));
  } catch (e) {
    log("warn", "retrieveTopK: qdrant search failed", { error: String(e) });
    return [];
  }
}

function formatContextText(chunks, maxChars = 14000) {
  if (!chunks || chunks.length === 0) return "";
  const lines = [];
  let length = 0;
  for (const c of chunks) {
    const row = typeof c.payload === "string" ? c.payload : JSON.stringify(c.payload);
    const line = `- ${row}`;
    if (length + line.length > maxChars) {
      lines.push(`... [TRUNCATED: showed ${lines.length} of ${chunks.length}]`);
      break;
    }
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join("\n");
}

/* ---------------------------
   Ollama chat with tools (validate_recipe)
   --------------------------- */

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

const validateRecipe = ajv.compile(recipeSchema);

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

async function handleToolCall(messages, toolCall) {
  if (toolCall.name === "validate_recipe") {
    const recipe = toolCall.arguments?.recipe;
    const valid = validateRecipe(recipe);
    return { tool_name: "validate_recipe", output: { valid, errors: valid ? [] : validateRecipe.errors } };
  }
  return null;
}

/**
 * runWithTools: call ollama.chat, handle at most one tool per cycle
 * - messages: [{role, content}]
 * - totalTimeoutMs: guard
 * - maxCycles: guard
 */
async function runWithTools(messages, totalTimeoutMs = 90_000, maxCycles = 4) {
  const start = Date.now();
  let cycles = 0;
  while (true) {
    if (Date.now() - start > totalTimeoutMs) throw new Error("OLLAMA_TOTAL_TIMEOUT");
    cycles++;
    if (cycles > maxCycles) throw new Error("TOOL_CYCLE_LIMIT");

    let resp;
    try {
      resp = await ollama.chat({ model: "gpt-oss:latest", messages, tools });
    } catch (e) {
      log("error", "ollama.chat failed", { error: String(e) });
      // fallback safe message
      return { role: "assistant", content: JSON.stringify({ name: "Errore ricetta", ingredients: [], steps: ["LLM error"] }) };
    }

    const msg = resp?.message;
    if (!msg) {
      return { role: "assistant", content: JSON.stringify({ name: "Errore ricetta", ingredients: [], steps: ["No message"] }) };
    }

    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      let handled = false;
      for (const t of msg.tool_calls) {
        const result = await handleToolCall(messages, t);
        if (result) {
          messages.push({ role: "assistant", tool_name: result.tool_name, content: JSON.stringify(result.output) });
          handled = true;
          break;
        }
      }
      if (handled) continue;
    }

    return msg;
  }
}

/* ---------------------------
   Drink building helpers
   --------------------------- */
function pseudoObjectId() {
  return uuidv4().replace(/-/g, "").slice(0, 24);
}

function guessIngredientType(name = "") {
  const n = (name || "").toLowerCase();
  if (/rum|vodka|gin|whiskey|aperol/.test(n)) return "Bottle";
  if (/lime|succo|sciroppo|cocco/.test(n)) return "Beverage";
  if (/ghiaccio|ice/.test(n)) return "Ice";
  if (/menta|leaves|mint/.test(n)) return "Leaf";
  return "Other";
}

function resolveDispenser(ri, recipe, barId = BAR_ID) {
  if ((ri.ingredientType || "").toLowerCase() === "ice" && recipe.dispenserIce) return recipe.dispenserIce;
  return {
    _id: `dummy_${ri._id || ri.ingredientName || "x"}`,
    robots: [{ robotId: "dummyRobot", position: 0 }],
    barId,
    graphicCode: "000",
    dispensingTime: 300,
    id: `dummy_${ri._id || ri.ingredientName || "x"}`,
  };
}

function buildDrink(recipe, meta = {}) {
  const now = new Date();
  const ms = now.getTime();
  const instanceId = pseudoObjectId();
  const ingredientsOut = (recipe.ingredients || []).map((ri) => ({
    _id: ri._id || pseudoObjectId(),
    ingredientName: ri.ingredientName,
    ingredientType: ri.ingredientType || guessIngredientType(ri.ingredientName),
    quantity: ri.quantity,
    action: ri.action || "",
    dispenser: resolveDispenser(ri, recipe, recipe.barId || BAR_ID),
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
    barId: recipe.barId || BAR_ID,
    statuses: { open: ms, producing: ms + 10, delivering: ms + 2000 },
    __v: 0,
  };
}

/* ---------------------------
   MQTT client (for publish)
   --------------------------- */
const mqttClient = mqtt.connect(MQTT_URL, {
  keepalive: 30,
  reconnectPeriod: 2000,
  path: "/mqtt",
  username: MQTT_USER,
  password: MQTT_PASS,
});

mqttClient.on("connect", () => log("info", "MQTT connected", { MQTT_URL }));
mqttClient.on("error", (e) => log("error", "MQTT error", { error: String(e) }));
mqttClient.on("reconnect", () => log("warn", "MQTT reconnecting"));

function publishWithTimeout(topic, payload, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    let called = false;
    const timer = setTimeout(() => {
      if (called) return;
      called = true;
      log("warn", "publish timeout", { topic, timeoutMs });
      return resolve();
    }, timeoutMs);

    try {
      mqttClient.publish(topic, JSON.stringify(payload), { qos: 1, retain: false }, (err) => {
        if (called) return;
        called = true;
        clearTimeout(timer);
        if (err) {
          log("error", "publish error", { topic, error: String(err) });
          return reject(err);
        }
        log("info", "publish ok", { topic });
        return resolve();
      });
    } catch (e) {
      if (!called) {
        called = true;
        clearTimeout(timer);
        log("error", "publish threw", { topic, error: String(e) });
        return reject(e);
      }
    }
  });
}

/* ---------------------------
   Express endpoints
   --------------------------- */

const app = express();
app.use(express.json());

app.get("/health", (req, res) => {
  return res.json({ ok: true, ts: new Date().toISOString() });
});

/**
 * POST /reindex
 * body: { paths?: string[] }
 * re-index the specified paths (or default PATHS)
 */
app.post("/reindex", async (req, res) => {
  const paths = Array.isArray(req.body?.paths) && req.body.paths.length ? req.body.paths : PATHS;
  try {
    await ensureQdrantCollection();
    const result = {};
    for (const p of paths) result[p] = await ingestPath(p);
    return res.json({ ok: true, result });
  } catch (e) {
    log("error", "/reindex failed", { error: String(e) });
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

/**
 * POST /drinks/llm-suggest
 * body: { userPrompt: string, meta?: { barId?, ... } }
 */
app.post("/drinks/llm-suggest", async (req, res) => {
  try {
    const userPrompt = req.body?.userPrompt || "Create a drink recipe for a customer's request";
    const meta = req.body?.meta || {};
    const barId = meta?.barId || BAR_ID;

    log("info", "llm-suggest called", { promptLength: userPrompt.length, barId });

    // RAG retrieval
    const retrieved = await retrieveTopK(userPrompt, barId, 6);
    const ctxText = formatContextText(retrieved, 14000);
    const contextSystem = ctxText
      ? `You have access to bar inventory and rules. Use this context when proposing recipes.\nContext (top-k):\n${ctxText}\n---\nWhen answering, output ONLY valid JSON with name and ingredients.`
      : "You are a drink recipe assistant. Output valid JSON with name and ingredients.";

    const messages = [
      { role: "system", content: contextSystem },
      { role: "user", content: userPrompt },
    ];

    const msg = await runWithTools(messages, 30_000, 2); // 30s timeout for production might be long; tune accordingly
    const content = msg?.content;
    if (!content) {
      log("warn", "no content from LLM");
      return res.status(502).json({ ok: false, error: "no_content_from_llm" });
    }

    const parsed = safeJSONParse(content);
    if (!parsed) {
      log("warn", "invalid JSON from LLM", { sample: content.slice(0, 200) });
      return res.status(502).json({ ok: false, error: "invalid_json_from_llm", raw: content });
    }

    const adapted = adaptLLMRecipe(parsed);
    if (!validateRecipe(adapted)) {
      log("warn", "adapted recipe invalid", { errors: validateRecipe.errors });
      return res.status(400).json({ ok: false, error: "recipe_invalid", details: validateRecipe.errors });
    }

    const drink = buildDrink(adapted, meta);
    // publish to MQTT (non-blocking if timeout)
    try {
      await publishWithTimeout(TOPIC_DRINK, { drink }, 2000);
    } catch (e) {
      log("warn", "publish failed but continuing", { error: String(e) });
    }

    return res.json({ ok: true, drink });
  } catch (e) {
    log("error", "llm-suggest handler error", { error: String(e) });
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

/* helper adapt function (same as earlier logic but compact) */
function parseIngredient(str) {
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
    ingredientType: guessIngredientType(ingredientName),
    quantity,
    action: "",
  };
}

function adaptLLMRecipe(llmRecipe) {
  const rawIngredients = Array.isArray(llmRecipe?.ingredients) ? llmRecipe.ingredients : [];
  const ingredients = rawIngredients.map((i) => {
    if (typeof i === "string") return parseIngredient(i);
    const name = i.name || i.item || i.ingredientName || "Unknown";
    let qty = 0;
    if (typeof i.quantity === "number") qty = i.quantity;
    else if (typeof i.quantity === "string") {
      const m = i.quantity.match(/[\d.]+/);
      qty = m ? parseFloat(m[0]) : 0;
    } else if (typeof i.amount === "number") qty = i.amount;
    return {
      _id: pseudoObjectId(),
      ingredientName: name,
      ingredientType: guessIngredientType(name),
      quantity: qty,
      action: i.action || "",
    };
  });
  return {
    _id: pseudoObjectId(),
    name: llmRecipe.name || llmRecipe.title || "Unnamed Recipe",
    barId: llmRecipe.barId || BAR_ID,
    cup: llmRecipe.cup || "DRINK",
    ingredients,
  };
}

/* ---------------------------
   Start server - prewarm
   --------------------------- */
(async () => {
  try {
    // attempt to ensure collection exists with guessed vector size (768 by default)
    await ensureQdrantCollection(768);
  } catch (e) {
    log("warn", "prewarm ensureQdrantCollection failed - continue", { error: String(e) });
  }

  app.listen(PORT, () => {
    log("info", "server listening", { PORT });
  });
})();

