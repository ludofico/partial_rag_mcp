import { MilvusClient, DataType, ConsistencyLevelEnum } from "@zilliz/milvus2-sdk-node";
import { Ollama } from 'ollama';
import { Redis } from 'ioredis';
import { CONFIG } from './config.js';

// Connect with username/password to match vector_db.js
const milvusClient = new MilvusClient({
  address: CONFIG.MILVUS_ADDRESS,
  username: "root",
  password: "Milvus"
});

const redisClient = new Redis(CONFIG.REDIS_URL, {
  retryStrategy: (times) => {
    const delay = Math.min(times * 50, 2000);
    return delay;
  },
  maxRetriesPerRequest: 3
});

redisClient.on('error', (err) => {
  console.warn('Redis connection error (suppressed):', err.message);
});

const ollama = new Ollama({ host: CONFIG.OLLAMA_ENDPOINT });

export async function initMilvus() {
  let retries = 5;
  while (retries > 0) {
    try {
      // Wait for connection
      await milvusClient.connectPromise;
      
      // Use the ms_drinks database where real data lives
      try {
        await milvusClient.useDatabase({ db_name: CONFIG.MILVUS_DATABASE });
        console.error('[Milvus] Using database:', CONFIG.MILVUS_DATABASE);
      } catch (e: any) {
        console.error('[Milvus] Database switch warning:', e.message);
      }

      // Check if collection exists
      const hasCollection = await milvusClient.hasCollection({
        collection_name: CONFIG.MILVUS_COLLECTION,
        db_name: CONFIG.MILVUS_DATABASE
      });

      if (!hasCollection.value) {
        console.error('[Milvus] Collection', CONFIG.MILVUS_COLLECTION, 'does not exist!');
        console.error('[Milvus] Please run node vector_db.js first to populate the database.');
        throw new Error('Collection ' + CONFIG.MILVUS_COLLECTION + ' not found. Run vector_db.js to create it.');
      }
      
      // Load the collection for searching
      await milvusClient.loadCollection({
        collection_name: CONFIG.MILVUS_COLLECTION,
        db_name: CONFIG.MILVUS_DATABASE
      });
      
      // Check how many records we have
      const stats = await milvusClient.getCollectionStatistics({
        collection_name: CONFIG.MILVUS_COLLECTION,
        db_name: CONFIG.MILVUS_DATABASE
      });
      const rowCount = stats.stats?.find((s: any) => s.key === 'row_count')?.value;
      console.error('[Milvus] Collection', CONFIG.MILVUS_COLLECTION, 'loaded with', rowCount || 0, 'records');
      
      if (!rowCount || rowCount === '0') {
        console.error('[Milvus] WARNING: Collection is empty! Run node vector_db.js to populate data.');
      }
      
      console.error("Milvus initialized successfully");
      return;
    } catch (error) {
      console.error('Failed to init Milvus (attempts left:', retries, '):', error);
      retries--;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
  console.error("Could not initialize Milvus after multiple attempts.");
}

async function getEmbedding(text: string): Promise<number[]> {
  // Check Redis cache
  const cacheKey = 'embedding:' + CONFIG.EMBEDDING_MODEL + ':' + text;
  let cached: string | null = null;
  
  try {
    cached = await redisClient.get(cacheKey);
  } catch (e) {
    // Ignore redis errors
  }
  
  if (cached) {
    return JSON.parse(cached);
  }

  // Generate via Ollama - use embed() to match vector_db.js
  const response = await ollama.embed({
    model: CONFIG.EMBEDDING_MODEL,
    input: text,
  });

  // Handle both singular 'embedding' and plural 'embeddings'
  const embedding = (response as any).embedding || 
                    ((response as any).embeddings && (response as any).embeddings[0]);
  
  if (!embedding || !Array.isArray(embedding) || embedding.length === 0) {
    throw new Error("Ollama returned an empty or invalid embedding");
  }
  
  // Cache in Redis (expire in 24h)
  try {
    await redisClient.setex(cacheKey, 86400, JSON.stringify(embedding));
  } catch (e) {
    // Ignore redis errors
  }
  
  return embedding;
}

export async function searchIngredients(query: string) {
  try {
    const vector = await getEmbedding(query);

    // Search in drinks_Tipsy collection which has 'payload' JSON field
    const searchResult = await milvusClient.search({
      collection_name: CONFIG.MILVUS_COLLECTION,
      db_name: CONFIG.MILVUS_DATABASE,
      data: [vector],
      limit: 10,
      output_fields: ["payload"],
      consistency_level: ConsistencyLevelEnum.Strong,
    });

    console.error('[Milvus] Search for "' + query + '" returned', searchResult.results?.length || 0, 'results');
    
    if (!searchResult.results || searchResult.results.length === 0) {
      console.error('[Milvus] No results found for query:', query);
      return [];
    }

    // Extract data from payload JSON field
    const results = searchResult.results.map((match: any, i: number) => {
      // payload may be a JSON string from Milvus, parse it if needed
      let payload = match.payload || {};
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch (e) {
          console.error('[Milvus] Failed to parse payload JSON:', e);
          payload = {};
        }
      }
      // The payload structure comes from MakrShakr API
      // Real data uses: name, category, subCategory, alcoholPerc, etc.
      const name = payload.name || payload.ingredientName || payload.dispenserName || 'Unknown';
      const type = payload.category || payload.subCategory || payload.type || payload.dispenserType || 'Unknown';
      const description = payload.description || payload.notes || payload.subCategory || '';
      
      console.error('[Milvus] Result', i + ':', name, '(type:', type + ', score:', match.score + ')');
      
      return {
        name,
        type,
        score: match.score,
        description,
        // Include full payload for debugging/advanced use
        raw: payload
      };
    });

    // Filter by confidence
    const filtered = results.filter((r: any) => r.score >= CONFIG.MIN_CONFIDENCE);
    
    console.error('[Milvus] After confidence filter (>=' + CONFIG.MIN_CONFIDENCE + '):', filtered.length, 'results');

    return filtered;

  } catch (error) {
    console.error("Error searching ingredients:", error);
    return [];
  }
}
