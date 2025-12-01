import { MilvusClient, ConsistencyLevelEnum } from "@zilliz/milvus2-sdk-node";
import ollama from "ollama";

const client = new MilvusClient({
  address: "localhost:19530",
  username: "root",
  password: "Milvus"
});

await client.connectPromise;
await client.useDatabase({ db_name: "ms_drinks" });
await client.loadCollection({ collection_name: "drinks_Tipsy" });

async function createEmbedding(text) {
  const response = await ollama.embed({
    model: "embeddinggemma:latest",
    input: text,
  });
  return response.embedding || response.embeddings[0];
}

// Search for gin
const query = "gin";
const vector = await createEmbedding(query);

const results = await client.search({
  collection_name: "drinks_Tipsy",
  data: [vector],
  limit: 5,
  output_fields: ["payload"],
  consistency_level: ConsistencyLevelEnum.Strong,
});

console.log("Search for 'gin' returned:", results.results.length, "results");
results.results.forEach((r, i) => {
  const p = r.payload;
  console.log(`\nResult ${i+1} (score: ${r.score}):`);
  console.log("  name:", p.name || p.ingredientName || p.dispenserName);
  console.log("  type:", p.type || p.dispenserType || p.ingredientType);
  console.log("  id:", p._id);
});

process.exit(0);
