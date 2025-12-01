// Install dependencies:
// npm install axios @qdrant/js-client-rest

import axios from "axios";
// import { QdrantClient } from "@qdrant/js-client-rest";
import ollama from "ollama";
// import { ChatOllama } from "@langchain/ollama";
import { v5 as uuidv5 } from "uuid";
import { MilvusClient, DataType, RRFRanker } from "@zilliz/milvus2-sdk-node";

// const llm = new ChatOllama({
//   model: 'llama3.1:8b',
//   temperature: 0.7,
// })

const address = "localhost:19530";
const username = "root"; // optional username
const password = "Milvus"; // optional password

// connect to milvus
const client = new MilvusClient({ address, username, password });


// Wrap DB creation in try/catch or check existence (Milvus throws if DB exists)
try {
  await client.createDatabase({ db_name: "ms_drinks" });
} catch (e) {
  // Ignore error if DB already exists
}

// wait until connecting finished
await client.connectPromise;


async function createEmbedding(data) {
  // 1. Ensure input is a string
  const text = typeof data === "string" ? data : JSON.stringify(data);

  // 2. Use correct key 'input'
  const response = await ollama.embed({
    model: "embeddinggemma:latest",
    input: text,
  });

  // 3. Handle both singular 'embedding' and plural 'embeddings'
  const vec =
    response.embedding || (response.embeddings && response.embeddings[0]);

  // 4. Validate vector
  if (!vec || !Array.isArray(vec) || vec.length === 0) {
    throw new Error("Ollama returned an empty or invalid embedding");
  }

  // Optional: Check dimension (768 expected)
  if (vec.length !== 768) {
    console.warn(
      `Warning: Embedding dimension is ${vec.length}, expected 768.`
    );
  }

  return vec;
}

const schema = [
  {
    name: "id",
    data_type: DataType.VarChar,
    max_length: 64,
    is_primary_key: true,
    auto_id: false,
  },
  {
    name: "embedding",
    data_type: DataType.FloatVector,
    dim: 768,
  },
  {
    name: "payload",
    data_type: DataType.JSON,
  },
];

// Check if collection exists to avoid error
const hasCollection = await client.hasCollection({
  collection_name: "drinks_Tipsy",
});

if (!hasCollection.value) {
  await client.createCollection({
    collection_name: "drinks_Tipsy",
    fields: schema,
    db_name: "ms_drinks",
  });
  console.log("Collection created");
} else {
  console.log("Collection already exists");
}

// *** FIX: Create Index (Required before loading/searching) ***
try {
  await client.createIndex({
    db_name: "ms_drinks",
    collection_name: "drinks_Tipsy",
    field_name: "embedding",
    index_name: "embedding_index",
    index_type: "AUTOINDEX", // Automatically selects best index (IVF_FLAT, HNSW, etc.)
    metric_type: "COSINE",
  });
  console.log("Index ensured");
} catch (e) {
  console.log("Index creation skipped or failed:", e.message);
}

async function insertData(items) {
  console.log(`Inserting ${items.length} items...`);

  // Generate data first to get the array
  const data = await Promise.all(
    items.map(async (item) => ({
      id: uuidv5(item.id.toString(), uuidv5.DNS),
      embedding: await createEmbedding(item),
      payload: item,
    }))
  );

  await client.upsert({
    db_name: "ms_drinks",
    collection_name: "drinks_Tipsy",
    data: data,
    timeout: 10000,
  });

  console.log("Dati inseriti:", data.length);
}

async function fetchData() {
  const paths = [
    "uingredient/bottles/",
    "uingredient/flavours",
    "uingredient/garnishes",
    "uingredient/granulars",
    "uingredient/leaves",
    "uingredient/beverages",
    "uingredient/coffee",
    "uingredient/milk",
    "uingredient/humans",
  ];
  for (const path of paths) {
    try {
      const response = await axios.get(
        `https://test-be.makrshakr.app/${path}`,
        {
          headers: {
            Host: "test-be.makrshakr.app",
            "user-agent": "insomnia/11.6.1",
            authorization:
              "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJlbWFpbCI6ImFkbWluQG1ha3JzaGFrci5jb20iLCJyb2xlcyI6W10sInN1cGVyYWRtaW4iOnRydWUsImlhdCI6MTc2MzU2MTkwNCwiZXhwIjoxNzY3MTYxOTA0fQ.-aAHje1XeZ5sm1LhJ1zmwtQSIL5t7r76IhL9kVHJr38",
            "x-bar": "6418736c2106ee065f81aad4",
          },
        }
      );
      if (response.data && response.data.data) {
        await insertData(response.data.data);
      } else if (Array.isArray(response.data)) {
        await insertData(response.data);
      }
    } catch (e) {
      console.error(`Error fetching ${path}:`, e.message);
    }
  }
}

// Funzione principale
async function main() {
  const query = "";
  const embedding = await createEmbedding(query);

  try {
    // Uncomment to populate data if needed
    // await fetchData();
    // console.log(await client.);
    await client.loadCollection({
      db_name: "ms_drinks",
      collection_name: "drinks_Tipsy",
    });

    // Use standard search for single vector similarity
    const res = await client.search({
      db_name: "ms_drinks",
      collection_name: "drinks_Tipsy",
      data: [embedding],
      limit: 3,
      metric_type: "COSINE",
      output_fields: ["payload"], // Optional: return payload
      consistency_level: "Strong",
      rarank: RRFRanker(100)
    });

    const results = res.results;
    results.forEach((r, idx) => {
      console.log(`\nRisultato #${idx + 1}:`, r);
    });
    console.log("Done.");
  } catch (err) {
    console.error("Errore:", err);
  }
}

main();
