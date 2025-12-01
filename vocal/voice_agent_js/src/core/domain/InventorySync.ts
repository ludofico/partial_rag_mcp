/**
 * InventorySync - Real-time ingredient synchronization from Milvus
 * 
 * Handles:
 * - Periodic polling of source endpoints for new ingredient data
 * - Comparison with existing Milvus data to detect changes
 * - Incremental updates to Milvus (only new/changed items)
 * - WebSocket/callback notifications for changes
 * - Caching and formatting for LLM prompts
 */

import { EventEmitter } from 'events';
import { MilvusClient } from '@zilliz/milvus2-sdk-node';
import * as crypto from 'crypto';
import { v5 as uuidv5 } from 'uuid';

// ═══════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════

export interface Ingredient {
    name: string;
    category: string;
    subCategory?: string;
    available: boolean;
    lastUpdated: number;
    hash?: string;  // For change detection
}

export interface InventorySyncConfig {
    milvusAddress: string;
    milvusDatabase: string;
    milvusCollection: string;
    pollIntervalMs: number;  // How often to check for updates
    sourceEndpoints?: string[];  // External endpoints to fetch ingredients from
    username?: string;
    password?: string;
    ollamaEndpoint?: string;
    embeddingModel?: string;
    // MakrShakr API config
    makrshakrApiUrl?: string;
    makrshakrToken?: string;
    makrshakrBarId?: string;
}

// MakrShakr API paths for ingredients
const MAKRSHAKR_INGREDIENT_PATHS = [
    'uingredient/bottles/',
    'uingredient/flavours',
    'uingredient/garnishes',
    'uingredient/granulars',
    'uingredient/leaves',
    'uingredient/beverages',
    'uingredient/coffee',
    'uingredient/milk',
    'uingredient/humans',
];

export interface InventorySnapshot {
    ingredients: Ingredient[];
    categorized: {
        spirits: string[];
        mixers: string[];
        juices: string[];
        syrups: string[];
        garnishes: string[];
        other: string[];
    };
    formattedForPrompt: string;
    lastSyncAt: number;
    totalCount: number;
}

export interface SyncStats {
    lastSync: number;
    totalIngredients: number;
    newItems: number;
    updatedItems: number;
    unchangedItems: number;
    sourcesFetched: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// InventorySync Implementation
// ═══════════════════════════════════════════════════════════════════════════

export class InventorySync extends EventEmitter {
    private config: InventorySyncConfig;
    private milvusClient: MilvusClient | null = null;
    private currentInventory: InventorySnapshot | null = null;
    private ingredientHashes: Map<string, string> = new Map();  // name -> hash for change detection
    private pollTimer?: NodeJS.Timeout;
    private isPolling = false;
    private syncStats: SyncStats = {
        lastSync: 0,
        totalIngredients: 0,
        newItems: 0,
        updatedItems: 0,
        unchangedItems: 0,
        sourcesFetched: 0,
    };

    constructor(config: Partial<InventorySyncConfig> = {}) {
        super();
        this.config = {
            milvusAddress: config.milvusAddress || process.env.MILVUS_ADDRESS || 'localhost:19530',
            milvusDatabase: config.milvusDatabase || 'ms_drinks',
            milvusCollection: config.milvusCollection || 'drinks_Tipsy',
            pollIntervalMs: config.pollIntervalMs || 60000, // 1 minute default
            sourceEndpoints: config.sourceEndpoints || [],
            username: config.username || 'root',
            password: config.password || 'Milvus',
            ollamaEndpoint: config.ollamaEndpoint || process.env.OLLAMA_ENDPOINT || 'http://192.168.1.238:11434',
            embeddingModel: config.embeddingModel || 'embeddinggemma:latest',
            // MakrShakr API config
            makrshakrApiUrl: config.makrshakrApiUrl || process.env.MAKRSHAKR_API_URL || 'https://test-be.makrshakr.app',
            makrshakrToken: config.makrshakrToken || process.env.MAKRSHAKR_TOKEN || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJlbWFpbCI6ImFkbWluQG1ha3JzaGFrci5jb20iLCJyb2xlcyI6W10sInN1cGVyYWRtaW4iOnRydWUsImlhdCI6MTc2MzU2MTkwNCwiZXhwIjoxNzY3MTYxOTA0fQ.-aAHje1XeZ5sm1LhJ1zmwtQSIL5t7r76IhL9kVHJr38',
            makrshakrBarId: config.makrshakrBarId || process.env.MAKRSHAKR_BAR_ID || '6418736c2106ee065f81aad4',
        };

        console.log('[InventorySync] ════════════════════════════════════════════════════════');
        console.log('[InventorySync] 🚀 Initialized with config:');
        console.log('[InventorySync]    Address:', this.config.milvusAddress);
        console.log('[InventorySync]    Database:', this.config.milvusDatabase);
        console.log('[InventorySync]    Collection:', this.config.milvusCollection);
        console.log('[InventorySync]    Poll interval:', this.config.pollIntervalMs, 'ms');
        console.log('[InventorySync]    Source endpoints:', this.config.sourceEndpoints?.length || 0);
        console.log('[InventorySync]    MakrShakr API:', this.config.makrshakrApiUrl);
        console.log('[InventorySync]    MakrShakr Bar ID:', this.config.makrshakrBarId);
        console.log('[InventorySync] ════════════════════════════════════════════════════════');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Connection Management
    // ─────────────────────────────────────────────────────────────────────────

    async connect(): Promise<void> {
        try {
            console.log('[InventorySync] 🔌 Connecting to Milvus...');
            this.milvusClient = new MilvusClient({
                address: this.config.milvusAddress,
                username: this.config.username,
                password: this.config.password,
            });

            await this.milvusClient.connectPromise;
            await this.milvusClient.useDatabase({ db_name: this.config.milvusDatabase });

            console.log('[InventorySync] ✅ Connected to Milvus');
            this.emit('connected');

            // Initial sync - load existing data and build hash map
            await this.loadExistingHashes();
            await this.syncInventory();

            // Start polling
            this.startPolling();
        } catch (error) {
            console.error('[InventorySync] ❌ Connection error:', error);
            this.emit('error', error);
            throw error;
        }
    }

    async disconnect(): Promise<void> {
        this.stopPolling();
        if (this.milvusClient) {
            await this.milvusClient.closeConnection();
            this.milvusClient = null;
        }
        console.log('[InventorySync] 🔌 Disconnected');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Hash-based Change Detection
    // ─────────────────────────────────────────────────────────────────────────

    private computeHash(ingredient: any): string {
        const data = JSON.stringify({
            name: ingredient.name || ingredient.ingredientName,
            category: ingredient.category,
            subCategory: ingredient.subCategory,
        });
        return crypto.createHash('md5').update(data).digest('hex');
    }

    private async loadExistingHashes(): Promise<void> {
        if (!this.milvusClient) return;

        console.log('[InventorySync] 📊 Loading existing ingredient hashes from Milvus...');
        try {
            const result = await this.milvusClient.query({
                collection_name: this.config.milvusCollection,
                filter: '',
                output_fields: ['id', 'payload'],
                limit: 1000,
            });

            if (!result.data) {
                console.log('[InventorySync] ⚠️ No existing data in Milvus');
                return;
            }

            // Track IDs to detect duplicates in vector DB
            const existingIds = new Map<string, any[]>();

            for (const item of result.data) {
                let payload = item.payload;
                if (typeof payload === 'string') {
                    try { payload = JSON.parse(payload); } catch { continue; }
                }

                const name = payload?.name || payload?.ingredientName || '';
                if (!name) continue;

                const hash = this.computeHash(payload);
                const category = payload?.category || 'Unknown';

                // Track by computed ID to find duplicates
                const id = this.generateIngredientId(name, category);
                if (!existingIds.has(id)) {
                    existingIds.set(id, []);
                }
                existingIds.get(id)!.push({ name, category, dbId: item.id });

                this.ingredientHashes.set(`${name.toLowerCase()}-${category.toLowerCase()}`, hash);
            }

            // Report and clean any duplicates found in the database
            const duplicateEntries = Array.from(existingIds.entries()).filter(([_, items]) => items.length > 1);
            if (duplicateEntries.length > 0) {
                console.log(`[InventorySync] ⚠️ Found ${duplicateEntries.length} duplicate ID(s) in Milvus:`);
                for (const [id, items] of duplicateEntries) {
                    console.log(`[InventorySync]    🔁 ID ${id.substring(0, 8)}...: ${items.map(i => `${i.name}(${i.category})`).join(', ')}`);
                }

                // Clean duplicates - keep only the first occurrence
                await this.cleanDuplicates(duplicateEntries);
            } else {
                console.log(`[InventorySync] ✅ No duplicates found in existing data`);
            }

            console.log(`[InventorySync] ✅ Loaded ${this.ingredientHashes.size} ingredient hashes (${result.data.length} entries)`);
        } catch (error) {
            console.error('[InventorySync] ❌ Error loading hashes:', error);
        }
    }

    /**
     * Remove duplicate entries from Milvus, keeping only the first occurrence
     */
    private async cleanDuplicates(duplicateEntries: [string, any[]][]): Promise<void> {
        if (!this.milvusClient) return;

        const idsToDelete: string[] = [];

        for (const [_computedId, items] of duplicateEntries) {
            // Keep the first item, delete the rest
            for (let i = 1; i < items.length; i++) {
                idsToDelete.push(items[i].dbId);
            }
        }

        if (idsToDelete.length === 0) return;

        console.log(`[InventorySync] 🧹 Cleaning ${idsToDelete.length} duplicate entries...`);

        try {
            // Delete duplicates in batches
            const batchSize = 100;
            for (let i = 0; i < idsToDelete.length; i += batchSize) {
                const batch = idsToDelete.slice(i, i + batchSize);
                const idsFilter = batch.map(id => `"${id}"`).join(', ');

                await this.milvusClient.delete({
                    collection_name: this.config.milvusCollection,
                    filter: `id in [${idsFilter}]`,
                });

                console.log(`[InventorySync]    ✅ Deleted batch ${Math.floor(i / batchSize) + 1}: ${batch.length} entries`);
            }

            console.log(`[InventorySync] ✅ Cleaned ${idsToDelete.length} duplicates from Milvus`);
        } catch (error) {
            console.error('[InventorySync] ❌ Error cleaning duplicates:', error);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Fetch from External Sources (MakrShakr API)
    // ─────────────────────────────────────────────────────────────────────────

    private async fetchFromSources(): Promise<Ingredient[]> {
        const newIngredients: Ingredient[] = [];

        // Use MakrShakr API endpoints
        const baseUrl = this.config.makrshakrApiUrl;
        const token = this.config.makrshakrToken;
        const barId = this.config.makrshakrBarId;

        if (!baseUrl || !token) {
            console.log('[InventorySync] ⚠️ MakrShakr API not configured');
            return newIngredients;
        }

        console.log(`[InventorySync] 🌐 Fetching from ${MAKRSHAKR_INGREDIENT_PATHS.length} MakrShakr endpoints...`);

        for (const path of MAKRSHAKR_INGREDIENT_PATHS) {
            const endpoint = `${baseUrl}/${path}`;
            try {
                console.log(`[InventorySync]    → Fetching: ${path}`);
                const response = await fetch(endpoint, {
                    method: 'GET',
                    headers: {
                        'Content-Type': 'application/json',
                        'Host': 'test-be.makrshakr.app',
                        'user-agent': 'InventorySync/1.0',
                        'authorization': `Bearer ${token}`,
                        'x-bar': barId || '',
                    },
                });

                if (!response.ok) {
                    console.log(`[InventorySync]    ❌ Failed ${path}: ${response.status}`);
                    continue;
                }

                const responseData = await response.json() as { data?: any[];[key: string]: any };
                const items = responseData.data || (Array.isArray(responseData) ? responseData : []);

                console.log(`[InventorySync]    ✅ Got ${items.length} items from ${path}`);

                // Determine category from path
                const categoryFromPath = this.getCategoryFromPath(path);

                for (const item of items) {
                    const name = item.name || item.ingredientName;
                    if (!name) continue;

                    // Build ingredient with proper categorization
                    const category = item.category || categoryFromPath;
                    const ingredientData = {
                        ...item,
                        category: category,
                        subCategory: item.subCategory || item.type || path.split('/').pop(),
                    };

                    const newHash = this.computeHash(ingredientData);
                    // Use name+category as hash key to allow same name in different categories
                    const hashKey = `${name.toLowerCase()}-${category.toLowerCase()}`;
                    const existingHash = this.ingredientHashes.get(hashKey);

                    if (existingHash === newHash) {
                        // Unchanged
                        this.syncStats.unchangedItems++;
                        continue;
                    }

                    if (existingHash) {
                        // Updated
                        console.log(`[InventorySync]       🔄 Updated: ${name} (${category})`);
                        this.syncStats.updatedItems++;
                    } else {
                        // New
                        console.log(`[InventorySync]       ➕ New: ${name} (${category})`);
                        this.syncStats.newItems++;
                    }

                    newIngredients.push({
                        name,
                        category: category,
                        subCategory: ingredientData.subCategory,
                        available: true,
                        lastUpdated: Date.now(),
                        hash: newHash,
                    });

                    // Update hash map with name+category key
                    this.ingredientHashes.set(hashKey, newHash);
                }

                this.syncStats.sourcesFetched++;
            } catch (error) {
                console.error(`[InventorySync]    ❌ Error fetching ${path}:`, error);
            }
        }

        return newIngredients;
    }

    private getCategoryFromPath(path: string): string {
        if (path.includes('bottles')) return 'Spirit';
        if (path.includes('flavours')) return 'Flavour';
        if (path.includes('garnishes')) return 'Garnish';
        if (path.includes('granulars')) return 'Granular';
        if (path.includes('leaves')) return 'Leaf';
        if (path.includes('beverages')) return 'Beverage';
        if (path.includes('coffee')) return 'Coffee';
        if (path.includes('milk')) return 'Milk';
        if (path.includes('humans')) return 'Human';
        return 'Other';
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Add to Milvus (with embeddings)
    // ─────────────────────────────────────────────────────────────────────────

    private async getEmbedding(text: string): Promise<number[]> {
        try {
            const response = await fetch(`${this.config.ollamaEndpoint}/api/embed`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: this.config.embeddingModel,
                    input: text,
                }),
            });

            if (!response.ok) return [];

            const data = await response.json() as { embeddings?: number[][]; embedding?: number[] };
            return data.embeddings?.[0] || data.embedding || [];
        } catch {
            return [];
        }
    }

    /**
     * Generate unique ID for ingredient using name + category
     * This ensures ingredients with same name but different categories are distinct
     */
    private generateIngredientId(name: string, category: string): string {
        // Use name + category for uniqueness (e.g., "vodka-spirit" vs "vodka-flavour")
        const key = `${name.toLowerCase()}-${category.toLowerCase()}`;
        return uuidv5(key, uuidv5.DNS);
    }

    /**
     * Check for and remove duplicates from ingredient list before adding to Milvus
     */
    private deduplicateIngredients(ingredients: Ingredient[]): Ingredient[] {
        const seen = new Map<string, Ingredient>();
        const duplicates: string[] = [];

        for (const ing of ingredients) {
            const id = this.generateIngredientId(ing.name, ing.category);

            if (seen.has(id)) {
                const existing = seen.get(id)!;
                duplicates.push(`${ing.name} (${ing.category}) - already seen as ${existing.name} (${existing.category})`);
                // Keep the newer one (higher lastUpdated)
                if (ing.lastUpdated > existing.lastUpdated) {
                    seen.set(id, ing);
                }
            } else {
                seen.set(id, ing);
            }
        }

        if (duplicates.length > 0) {
            console.log(`[InventorySync] ⚠️ Found ${duplicates.length} duplicate(s) in batch:`);
            for (const dup of duplicates) {
                console.log(`[InventorySync]    🔁 ${dup}`);
            }
        }

        return Array.from(seen.values());
    }

    private async addToMilvus(ingredients: Ingredient[]): Promise<void> {
        if (!this.milvusClient || ingredients.length === 0) return;

        console.log(`[InventorySync] 📤 Adding ${ingredients.length} ingredients to Milvus...`);

        // First, deduplicate within the batch
        const uniqueIngredients = this.deduplicateIngredients(ingredients);
        if (uniqueIngredients.length !== ingredients.length) {
            console.log(`[InventorySync]    📊 After deduplication: ${uniqueIngredients.length} unique items`);
        }

        // Build all data objects in parallel first (like vector_db.js)
        const dataPromises = uniqueIngredients.map(async (ing) => {
            try {
                const embedding = await this.getEmbedding(`${ing.name} ${ing.category} ${ing.subCategory || ''}`);
                if (embedding.length === 0) {
                    console.log(`[InventorySync]    ⚠️ Skipping ${ing.name} - no embedding`);
                    return null;
                }

                // Generate unique ID using name + category (ensures distinct entries)
                const id = this.generateIngredientId(ing.name, ing.category);

                // Build payload object (matching schema from vector_db.js)
                const payload = {
                    name: ing.name,
                    category: ing.category,
                    subCategory: ing.subCategory,
                    lastUpdated: ing.lastUpdated,
                };

                return {
                    id: id,
                    embedding: embedding,
                    payload: payload,
                };
            } catch (error) {
                console.error(`[InventorySync]    ❌ Error preparing ${ing.name}:`, error);
                return null;
            }
        });

        const allData = (await Promise.all(dataPromises)).filter((item): item is NonNullable<typeof item> => item !== null);

        if (allData.length === 0) {
            console.log(`[InventorySync]    ⚠️ No valid data to insert`);
            return;
        }

        console.log(`[InventorySync]    📊 Prepared ${allData.length} items for batch upsert`);

        try {
            // Batch upsert all data at once (like vector_db.js)
            await this.milvusClient.upsert({
                db_name: this.config.milvusDatabase,
                collection_name: this.config.milvusCollection,
                data: allData,
                timeout: 10000,
            });

            console.log(`[InventorySync]    ✅ Batch upsert complete: ${allData.length} items`);
        } catch (error) {
            console.error(`[InventorySync]    ❌ Batch upsert error:`, error);

            // If batch fails, try inserting one by one to identify problematic items
            console.log(`[InventorySync]    🔄 Retrying one by one...`);
            for (const item of allData) {
                try {
                    await this.milvusClient.upsert({
                        db_name: this.config.milvusDatabase,
                        collection_name: this.config.milvusCollection,
                        data: [item],
                        timeout: 5000,
                    });
                    console.log(`[InventorySync]       ✅ ${(item.payload as { name: string }).name}`);
                } catch (itemError) {
                    console.error(`[InventorySync]       ❌ ${(item.payload as { name: string }).name}:`, itemError);
                }
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Inventory Sync
    // ─────────────────────────────────────────────────────────────────────────

    async syncInventory(): Promise<InventorySnapshot> {
        if (!this.milvusClient) {
            throw new Error('Not connected to Milvus');
        }

        if (this.isPolling) return this.currentInventory!;
        this.isPolling = true;

        // Reset stats for this sync
        this.syncStats = {
            ...this.syncStats,
            newItems: 0,
            updatedItems: 0,
            unchangedItems: 0,
            sourcesFetched: 0,
        };

        try {
            console.log('\n[InventorySync] ════════════════════════════════════════════════════════');
            console.log('[InventorySync] 🔄 SYNC STARTED');
            console.log('[InventorySync] ════════════════════════════════════════════════════════');
            const startTime = Date.now();

            // 1. Fetch from MakrShakr API and add new/updated items to Milvus
            const newIngredients = await this.fetchFromSources();
            if (newIngredients.length > 0) {
                await this.addToMilvus(newIngredients);
                console.log(`[InventorySync] 📥 Added/Updated ${newIngredients.length} ingredients from MakrShakr`);
            } else if (this.syncStats.sourcesFetched > 0) {
                console.log('[InventorySync] ℹ️ No new or updated ingredients from MakrShakr');
            }

            // 2. Query all ingredients from Milvus
            console.log('[InventorySync] 📖 Reading current inventory from Milvus...');
            const result = await this.milvusClient.query({
                collection_name: this.config.milvusCollection,
                filter: '',
                output_fields: ['payload'],
                limit: 500,
            });

            if (!result.data || result.data.length === 0) {
                console.warn('[InventorySync] ⚠️ No ingredients found');
                return this.createEmptySnapshot();
            }

            // 3. Parse and categorize ingredients
            const ingredients: Ingredient[] = [];
            const categorized = {
                spirits: [] as string[],
                mixers: [] as string[],
                juices: [] as string[],
                syrups: [] as string[],
                garnishes: [] as string[],
                other: [] as string[],
            };

            for (const item of result.data) {
                let payload = item.payload;
                if (typeof payload === 'string') {
                    try {
                        payload = JSON.parse(payload);
                    } catch {
                        continue;
                    }
                }

                const name = payload?.name || payload?.ingredientName || '';
                const category = (payload?.category || '').toLowerCase();
                const subCategory = (payload?.subCategory || '').toLowerCase();

                if (!name) continue;

                const ingredient: Ingredient = {
                    name,
                    category: payload?.category || 'Other',
                    subCategory: payload?.subCategory,
                    available: true,
                    lastUpdated: Date.now(),
                };
                ingredients.push(ingredient);

                // Categorize
                if (category.includes('spirit') || category.includes('liquor') ||
                    subCategory.includes('vodka') || subCategory.includes('rum') ||
                    subCategory.includes('tequila') || subCategory.includes('gin') ||
                    subCategory.includes('whiskey') || subCategory.includes('bourbon') ||
                    subCategory.includes('liqueur')) {
                    categorized.spirits.push(name);
                } else if (category.includes('juice') || subCategory.includes('juice')) {
                    categorized.juices.push(name);
                } else if (category.includes('syrup') || subCategory.includes('syrup')) {
                    categorized.syrups.push(name);
                } else if (category.includes('soda') || category.includes('mixer') ||
                    subCategory.includes('soda') || subCategory.includes('tonic')) {
                    categorized.mixers.push(name);
                } else if (category.includes('garnish') || subCategory.includes('garnish')) {
                    categorized.garnishes.push(name);
                } else {
                    categorized.other.push(name);
                }
            }

            // Build formatted prompt
            const formattedForPrompt = this.formatForPrompt(categorized);

            const snapshot: InventorySnapshot = {
                ingredients,
                categorized,
                formattedForPrompt,
                lastSyncAt: Date.now(),
                totalCount: ingredients.length,
            };

            // Check for changes
            const hasChanges = this.detectChanges(snapshot);
            this.currentInventory = snapshot;
            this.syncStats.lastSync = Date.now();
            this.syncStats.totalIngredients = ingredients.length;

            const elapsed = Date.now() - startTime;

            // Print sync summary
            console.log('\n[InventorySync] ─── SYNC SUMMARY ───');
            console.log(`[InventorySync] ⏱️ Time: ${elapsed}ms`);
            console.log(`[InventorySync] 📦 Total ingredients: ${ingredients.length}`);
            console.log(`[InventorySync] ➕ New items: ${this.syncStats.newItems}`);
            console.log(`[InventorySync] 🔄 Updated items: ${this.syncStats.updatedItems}`);
            console.log(`[InventorySync] ✅ Unchanged items: ${this.syncStats.unchangedItems}`);
            console.log(`[InventorySync] 🌐 Sources fetched: ${this.syncStats.sourcesFetched}`);
            console.log('[InventorySync] ─── CATEGORIES ───');
            console.log(`[InventorySync]    🥃 Spirits: ${categorized.spirits.length}`);
            console.log(`[InventorySync]    🧃 Juices: ${categorized.juices.length}`);
            console.log(`[InventorySync]    🍯 Syrups: ${categorized.syrups.length}`);
            console.log(`[InventorySync]    🥤 Mixers: ${categorized.mixers.length}`);
            console.log(`[InventorySync]    🍋 Garnishes: ${categorized.garnishes.length}`);
            console.log(`[InventorySync]    📦 Other: ${categorized.other.length}`);
            console.log('[InventorySync] ════════════════════════════════════════════════════════\n');

            if (hasChanges) {
                console.log('[InventorySync] 🔔 Changes detected, emitting update event');
                this.emit('inventory_updated', snapshot);
            }

            return snapshot;
        } finally {
            this.isPolling = false;
        }
    }

    private formatForPrompt(categorized: InventorySnapshot['categorized']): string {
        const lines: string[] = [];

        if (categorized.spirits.length > 0) {
            lines.push(`SPIRITS: ${categorized.spirits.join(', ')}`);
        }
        if (categorized.mixers.length > 0) {
            lines.push(`MIXERS: ${categorized.mixers.join(', ')}`);
        }
        if (categorized.juices.length > 0) {
            lines.push(`JUICES: ${categorized.juices.join(', ')}`);
        }
        if (categorized.syrups.length > 0) {
            lines.push(`SYRUPS: ${categorized.syrups.join(', ')}`);
        }
        if (categorized.garnishes.length > 0) {
            lines.push(`GARNISHES: ${categorized.garnishes.join(', ')}`);
        }
        if (categorized.other.length > 0) {
            lines.push(`OTHER: ${categorized.other.join(', ')}`);
        }

        return lines.join('\n');
    }

    private detectChanges(newSnapshot: InventorySnapshot): boolean {
        if (!this.currentInventory) return true;

        // Simple comparison: check if ingredient count changed
        if (newSnapshot.totalCount !== this.currentInventory.totalCount) {
            return true;
        }

        // Check if any ingredient names changed
        const oldNames = new Set(this.currentInventory.ingredients.map(i => i.name));
        const newNames = new Set(newSnapshot.ingredients.map(i => i.name));

        for (const name of newNames) {
            if (!oldNames.has(name)) return true;
        }
        for (const name of oldNames) {
            if (!newNames.has(name)) return true;
        }

        return false;
    }

    private createEmptySnapshot(): InventorySnapshot {
        return {
            ingredients: [],
            categorized: {
                spirits: [],
                mixers: [],
                juices: [],
                syrups: [],
                garnishes: [],
                other: [],
            },
            formattedForPrompt: 'No ingredients available',
            lastSyncAt: Date.now(),
            totalCount: 0,
        };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Polling
    // ─────────────────────────────────────────────────────────────────────────

    private startPolling(): void {
        if (this.pollTimer) return;

        console.log(`[InventorySync] ⏰ Starting polling every ${this.config.pollIntervalMs / 1000}s`);
        this.pollTimer = setInterval(async () => {
            try {
                console.log('[InventorySync] ⏰ Poll triggered');
                await this.syncInventory();
            } catch (error) {
                console.error('[InventorySync] ❌ Poll error:', error);
            }
        }, this.config.pollIntervalMs);
    }

    private stopPolling(): void {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = undefined;
            console.log('[InventorySync] ⏰ Stopped polling');
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Getters
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Get current inventory snapshot
     */
    getInventory(): InventorySnapshot | null {
        return this.currentInventory;
    }

    /**
     * Get formatted ingredients string for LLM prompt
     */
    getFormattedIngredients(): string {
        return this.currentInventory?.formattedForPrompt || 'No ingredients loaded';
    }

    /**
     * Check if an ingredient is available
     */
    hasIngredient(name: string): boolean {
        if (!this.currentInventory) return false;
        const lowerName = name.toLowerCase();
        return this.currentInventory.ingredients.some(
            i => i.name.toLowerCase().includes(lowerName)
        );
    }

    /**
     * Search for ingredients by name
     */
    searchIngredients(query: string): Ingredient[] {
        if (!this.currentInventory) return [];
        const lowerQuery = query.toLowerCase();
        return this.currentInventory.ingredients.filter(
            i => i.name.toLowerCase().includes(lowerQuery)
        );
    }

    /**
     * Get sync statistics
     */
    getSyncStats(): SyncStats {
        return { ...this.syncStats };
    }

    /**
     * Force a sync now
     */
    async forceSync(): Promise<InventorySnapshot> {
        console.log('[InventorySync] 🔄 Force sync requested');
        return this.syncInventory();
    }

    /**
     * Add a source endpoint dynamically
     */
    addSourceEndpoint(endpoint: string): void {
        if (!this.config.sourceEndpoints) {
            this.config.sourceEndpoints = [];
        }
        if (!this.config.sourceEndpoints.includes(endpoint)) {
            this.config.sourceEndpoints.push(endpoint);
            console.log(`[InventorySync] ➕ Added source endpoint: ${endpoint}`);
        }
    }

    /**
     * Remove a source endpoint
     */
    removeSourceEndpoint(endpoint: string): void {
        if (this.config.sourceEndpoints) {
            const idx = this.config.sourceEndpoints.indexOf(endpoint);
            if (idx >= 0) {
                this.config.sourceEndpoints.splice(idx, 1);
                console.log(`[InventorySync] ➖ Removed source endpoint: ${endpoint}`);
            }
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Singleton instance
// ═══════════════════════════════════════════════════════════════════════════
let instance: InventorySync | null = null;

export async function getInventorySync(config?: Partial<InventorySyncConfig>): Promise<InventorySync> {
    if (!instance) {
        instance = new InventorySync(config);
        await instance.connect();
    }
    return instance;
}
