import { MilvusClient } from "@zilliz/milvus2-sdk-node";

const client = new MilvusClient({
  address: "localhost:19530",
  username: "root",
  password: "Milvus"
});

await client.connectPromise;

// Check database
try {
  const dbs = await client.listDatabases();
  console.log("Databases:", dbs.db_names);
} catch(e) {
  console.log("Error listing DBs:", e.message);
}

// Switch to ms_drinks  
await client.useDatabase({ db_name: "ms_drinks" });

// List collections
const collections = await client.listCollections();
console.log("Collections in ms_drinks:", collections.data);

// Check drinks_Tipsy stats
const stats = await client.getCollectionStatistics({
  collection_name: "drinks_Tipsy"
});
console.log("drinks_Tipsy stats:", stats);

// Try to load and query
await client.loadCollection({ collection_name: "drinks_Tipsy" });

// Do a quick query to see what's there
const results = await client.query({
  collection_name: "drinks_Tipsy",
  output_fields: ["payload"],
  limit: 5
});
console.log("Sample data:", JSON.stringify(results.data?.slice(0,3), null, 2));

process.exit(0);
