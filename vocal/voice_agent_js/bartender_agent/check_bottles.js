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

// Group by what type of data structure
const byType = {};
results.data.forEach(r => {
  const p = r.payload;
  // Check what fields are present
  let type = "unknown";
  if (p.dispenserName) type = "dispenser";
  else if (p.ingredientName) type = "ingredient";
  else if (p.name) type = "named";
  else if (p.bottleId) type = "bottle";
  else if (p.allowedIngredientType) type = "slot";
  
  if (!byType[type]) byType[type] = [];
  byType[type].push(p);
});

console.log("Records by type:");
Object.keys(byType).forEach(type => {
  console.log(`\n${type}: ${byType[type].length} records`);
  // Show sample
  if (byType[type].length > 0) {
    const sample = byType[type][0];
    console.log("  Sample keys:", Object.keys(sample).slice(0,10).join(", "));
    if (sample.dispenserName) console.log("  dispenserName:", sample.dispenserName);
    if (sample.ingredientName) console.log("  ingredientName:", sample.ingredientName);
    if (sample.name) console.log("  name:", sample.name);
    if (sample.bottleId) console.log("  bottleId:", sample.bottleId);
  }
});

process.exit(0);
