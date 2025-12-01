import { MilvusClient } from "@zilliz/milvus2-sdk-node";
import { CONFIG } from './config.js';

const milvusClient = new MilvusClient(CONFIG.MILVUS_ADDRESS);

async function resetCollection() {
  try {
    console.log(`[Reset] Checking collection: ${CONFIG.MILVUS_COLLECTION}`);
    
    const hasCollection = await milvusClient.hasCollection({
      collection_name: CONFIG.MILVUS_COLLECTION,
    });
    
    if (hasCollection.value) {
      console.log(`[Reset] Dropping collection: ${CONFIG.MILVUS_COLLECTION}`);
      await milvusClient.dropCollection({
        collection_name: CONFIG.MILVUS_COLLECTION,
      });
      console.log("[Reset] Collection dropped successfully");
    } else {
      console.log("[Reset] Collection does not exist");
    }
    
    console.log("[Reset] Done. Start the server to recreate and seed the collection.");
    process.exit(0);
  } catch (error) {
    console.error("[Reset] Error:", error);
    process.exit(1);
  }
}

resetCollection();
