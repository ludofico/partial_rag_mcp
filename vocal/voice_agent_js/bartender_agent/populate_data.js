import axios from "axios";
import ollama from "ollama";
import { v5 as uuidv5 } from "uuid";
import { MilvusClient, DataType } from "@zilliz/milvus2-sdk-node";

const client = new MilvusClient({
  address: "localhost:19530",
  username: "root",
  password: "Milvus"
});

await client.connectPromise;
await client.useDatabase({ db_name: "ms_drinks" });

async function createEmbedding(data) {
  const text = typeof data === "string" ? data : JSON.stringify(data);
  const response = await ollama.embed({
    model: "embeddinggemma:latest",
    input: text,
  });
  const vec = response.embedding || (response.embeddings && response.embeddings[0]);
  if (!vec || !Array.isArray(vec) || vec.length === 0) {
    throw new Error("Ollama returned an empty or invalid embedding");
  }
  return vec;
}

async function insertData(items) {
  console.log("Inserting", items.length, "items...");
  const data = await Promise.all(
    items.map(async (item) => ({
      id: uuidv5(item.id ? item.id.toString() : JSON.stringify(item), uuidv5.DNS),
      embedding: await createEmbedding(item),
      payload: item,
    }))
  );

  await client.upsert({
    db_name: "ms_drinks",
    collection_name: "drinks_Tipsy",
    data: data,
    timeout: 30000,
  });

  console.log("Inserted:", data.length);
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
      console.log("Fetching:", path);
      const response = await axios.get(
        "https://test-be.makrshakr.app/" + path,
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
      console.error("Error fetching", path + ":", e.message);
    }
  }
}

// Run fetch and populate
await fetchData();

// Flush to persist
console.log("Flushing...");
await client.flushSync({ collection_names: ["drinks_Tipsy"] });

// Check final count
const stats = await client.getCollectionStatistics({
  collection_name: "drinks_Tipsy"
});
console.log("Final row count:", stats.data?.row_count || 0);

process.exit(0);
