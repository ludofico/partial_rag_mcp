import { MilvusClient } from "@zilliz/milvus2-sdk-node";

const MILVUS_ADDRESS = process.env.MILVUS_ADDRESS || "localhost:19530";
const MILVUS_DATABASE = "ms_drinks";
const MILVUS_COLLECTION = "drinks_Tipsy";

export async function loadAllIngredients(): Promise<string> {
  const milvusClient = new MilvusClient({
    address: MILVUS_ADDRESS,
    username: "root",
    password: "Milvus"
  });

  try {
    await milvusClient.connectPromise;
    await milvusClient.useDatabase({ db_name: MILVUS_DATABASE });
    
    // Query all entities to get ingredients
    const result = await milvusClient.query({
      collection_name: MILVUS_COLLECTION,
      filter: "",
      output_fields: ["payload"],
      limit: 500
    });

    if (!result.data || result.data.length === 0) {
      console.error("[Milvus] No ingredients found in collection");
      return "";
    }

    // Extract and categorize ingredients
    const spirits: string[] = [];
    const mixers: string[] = [];
    const juices: string[] = [];
    const other: string[] = [];

    for (const item of result.data) {
      let payload = item.payload;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch (e) {
          continue;
        }
      }

      const name = payload?.name || payload?.ingredientName || '';
      const category = (payload?.category || payload?.subCategory || '').toLowerCase();
      
      if (!name) continue;

      if (category.includes('spirit') || category.includes('liquor') || category.includes('vodka') || 
          category.includes('rum') || category.includes('tequila') || category.includes('whiskey') ||
          category.includes('gin') || category.includes('liqueur')) {
        spirits.push(name);
      } else if (category.includes('juice')) {
        juices.push(name);
      } else if (category.includes('soda') || category.includes('mixer') || category.includes('syrup')) {
        mixers.push(name);
      } else {
        other.push(name);
      }
    }

    // Build formatted string
    const lines: string[] = [];
    if (spirits.length > 0) lines.push(`SPIRITS: ${spirits.join(', ')}`);
    if (mixers.length > 0) lines.push(`MIXERS: ${mixers.join(', ')}`);
    if (juices.length > 0) lines.push(`JUICES: ${juices.join(', ')}`);
    if (other.length > 0) lines.push(`OTHER: ${other.join(', ')}`);

    console.log(`[Milvus] Loaded ${result.data.length} ingredients for /chat/fast`);
    return lines.join('\n');
  } catch (error) {
    console.error("[Milvus] Error loading ingredients:", error);
    return "";
  } finally {
    await milvusClient.closeConnection();
  }
}
