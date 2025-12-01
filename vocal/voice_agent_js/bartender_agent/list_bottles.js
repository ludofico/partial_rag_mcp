import { MilvusClient } from "@zilliz/milvus2-sdk-node";

const client = new MilvusClient({
  address: "localhost:19530",
  username: "root",
  password: "Milvus"
});

await client.connectPromise;
await client.useDatabase({ db_name: "ms_drinks" });
await client.loadCollection({ collection_name: "drinks_Tipsy" });

// Get all records
const results = await client.query({
  collection_name: "drinks_Tipsy",
  output_fields: ["payload"],
  limit: 250
});

console.log("Total records:", results.data.length);
console.log("\nIngredients by name:");

const names = results.data.map(r => {
  const p = r.payload;
  return p.name || p.ingredientName || p.dispenserName || 'Unknown';
}).filter(n => n !== 'Unknown').sort();

names.forEach(n => console.log(" -", n));
