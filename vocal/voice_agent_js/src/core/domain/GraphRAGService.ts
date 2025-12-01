/**
 * GraphRAGService
 * 
 * Advanced RAG combining:
 * - Milvus vector DB: ingredienti disponibili (221 items in drinks_Tipsy)
 * - Memori service: ricette cocktail (6652 from scrape.db)
 * - Embeddings: per ricerca semantica cocktail/ingredienti simili
 * 
 * Features:
 * - Cocktail ↔ Ingredient relationships via Milvus
 * - Semantic search for similar cocktails via embeddings
 * - Recipe retrieval from Memori service (scrape.db)
 * - Substitution suggestions based on flavor profiles
 * - "If you like X, try Y" recommendations
 */

import { EventEmitter } from 'events';
import { MilvusClient, ConsistencyLevelEnum } from '@zilliz/milvus2-sdk-node';

// ═══════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════

export interface GraphQuery {
    cocktailName?: string;
    ingredients?: string[];
    flavor?: string;
    taste?: string;
    maxResults?: number;
}

export interface CocktailResult {
    name: string;
    score: number;
    reason: string;
    ingredients?: string[];
    content?: string;
    metadata?: Record<string, any>;
}

export interface RecommendationResult {
    cocktails: CocktailResult[];
    substitutions: Array<{ original: string; substitute: string; reason: string }>;
    pairings: Array<{ item: string; type: string }>;
    availableIngredients: string[];
}

export interface IngredientInfo {
    name: string;
    category: string;
    subCategory?: string;
    score?: number;
}

export interface GraphRAGConfig {
    milvusAddress: string;
    milvusDatabase: string;
    milvusCollection: string;
    memoriServiceUrl: string;
    ollamaEndpoint: string;
    embeddingModel: string;
    enableCaching: boolean;
    cacheTimeout: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// Flavor profiles for ingredient matching
// ═══════════════════════════════════════════════════════════════════════════

const FLAVOR_PROFILES: Record<string, string[]> = {
    // Spirits
    'vodka': ['neutral', 'clean', 'spirit', 'smooth'],
    'gin': ['botanical', 'juniper', 'herbal', 'spirit', 'citrus'],
    'rum': ['sweet', 'molasses', 'tropical', 'spirit', 'caramel'],
    'tequila': ['agave', 'earthy', 'spirit', 'vegetal'],
    'mezcal': ['smoky', 'agave', 'spirit', 'complex'],
    'whiskey': ['smoky', 'oaky', 'warm', 'spirit', 'vanilla'],
    'bourbon': ['vanilla', 'caramel', 'oaky', 'spirit', 'sweet'],
    'scotch': ['smoky', 'peaty', 'spirit', 'malty'],
    'brandy': ['fruity', 'warm', 'spirit', 'grape'],
    'cognac': ['rich', 'fruity', 'spirit', 'oak'],

    // Liqueurs
    'triple sec': ['orange', 'sweet', 'citrus'],
    'cointreau': ['orange', 'sweet', 'citrus', 'refined'],
    'grand marnier': ['orange', 'cognac', 'sweet'],
    'amaretto': ['almond', 'sweet', 'nutty'],
    'kahlua': ['coffee', 'sweet', 'rich'],
    'baileys': ['cream', 'coffee', 'sweet', 'dairy'],
    'campari': ['bitter', 'herbal', 'citrus'],
    'aperol': ['bitter', 'orange', 'herbal', 'light'],

    // Mixers
    'lime juice': ['citrus', 'sour', 'fresh', 'tart'],
    'lemon juice': ['citrus', 'sour', 'bright'],
    'orange juice': ['citrus', 'sweet', 'fruity'],
    'grapefruit juice': ['citrus', 'bitter', 'tart'],
    'cranberry juice': ['tart', 'fruity', 'sweet'],
    'pineapple juice': ['tropical', 'sweet', 'fruity'],

    // Syrups
    'simple syrup': ['sweet'],
    'honey syrup': ['sweet', 'floral', 'rich'],
    'agave syrup': ['sweet', 'neutral'],
    'grenadine': ['sweet', 'pomegranate', 'fruity'],

    // Vermouth & wines
    'dry vermouth': ['herbal', 'dry', 'wine', 'botanical'],
    'sweet vermouth': ['herbal', 'sweet', 'wine', 'spiced'],
    'prosecco': ['sparkling', 'light', 'fruity'],
    'champagne': ['sparkling', 'elegant', 'dry'],

    // Others
    'bitters': ['bitter', 'aromatic', 'complex', 'spiced'],
    'angostura': ['bitter', 'aromatic', 'cinnamon', 'clove'],
    'mint': ['fresh', 'herbal', 'cool', 'green'],
    'basil': ['herbal', 'fresh', 'aromatic'],
    'ginger': ['spicy', 'warm', 'zesty'],
    'coconut': ['tropical', 'creamy', 'sweet'],
    'coffee': ['bitter', 'roasted', 'rich'],
    'cream': ['rich', 'smooth', 'dairy'],
    'egg white': ['frothy', 'silky', 'texture'],
    'soda water': ['neutral', 'fizzy'],
    'tonic water': ['bitter', 'quinine', 'fizzy'],
    'cola': ['sweet', 'caramel', 'fizzy']
};

// ═══════════════════════════════════════════════════════════════════════════
// GraphRAGService Implementation
// ═══════════════════════════════════════════════════════════════════════════

export class GraphRAGService extends EventEmitter {
    private config: GraphRAGConfig;
    private milvusClient: MilvusClient | null = null;
    private ingredientsCache: IngredientInfo[] = [];
    private cocktailsCache: Map<string, CocktailResult> = new Map();
    private queryCache: Map<string, { result: RecommendationResult; timestamp: number }> = new Map();
    private initialized = false;

    constructor(config: Partial<GraphRAGConfig> = {}) {
        super();
        this.config = {
            milvusAddress: config.milvusAddress || process.env.MILVUS_ADDRESS || 'localhost:19530',
            milvusDatabase: config.milvusDatabase || 'ms_drinks',
            milvusCollection: config.milvusCollection || 'drinks_Tipsy',
            memoriServiceUrl: config.memoriServiceUrl || process.env.MEMORI_SERVICE_URL || 'http://localhost:4001',
            ollamaEndpoint: config.ollamaEndpoint || process.env.OLLAMA_ENDPOINT || 'http://192.168.1.238:11434',
            embeddingModel: config.embeddingModel || 'embeddinggemma:latest',
            enableCaching: config.enableCaching ?? true,
            cacheTimeout: config.cacheTimeout || 300000, // 5 minutes
        };

        console.log('[GraphRAG] Config:', {
            milvus: this.config.milvusAddress,
            memori: this.config.memoriServiceUrl,
            ollama: this.config.ollamaEndpoint,
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Initialization
    // ─────────────────────────────────────────────────────────────────────────

    async initialize(): Promise<void> {
        try {
            // Connect to Milvus
            this.milvusClient = new MilvusClient({
                address: this.config.milvusAddress,
                username: 'root',
                password: 'Milvus',
            });

            await this.milvusClient.connectPromise;
            await this.milvusClient.useDatabase({ db_name: this.config.milvusDatabase });

            // Load collection
            await this.milvusClient.loadCollection({
                collection_name: this.config.milvusCollection,
                db_name: this.config.milvusDatabase,
            });

            // Load ingredients from Milvus
            await this.loadIngredients();

            // Pre-load some popular cocktails from Memori
            await this.preloadPopularCocktails();

            this.initialized = true;
            console.log(`[GraphRAG] Initialized with ${this.ingredientsCache.length} ingredients`);
            this.emit('ready');
        } catch (error) {
            console.error('[GraphRAG] Initialization error:', error);
            this.emit('error', error);
            throw error;
        }
    }

    private async loadIngredients(): Promise<void> {
        if (!this.milvusClient) return;

        try {
            const result = await this.milvusClient.query({
                collection_name: this.config.milvusCollection,
                filter: '',
                output_fields: ['payload'],
                limit: 500,
            });

            if (!result.data) return;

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
                if (!name) continue;

                this.ingredientsCache.push({
                    name,
                    category: payload?.category || 'Other',
                    subCategory: payload?.subCategory,
                });
            }

            console.log(`[GraphRAG] Loaded ${this.ingredientsCache.length} ingredients from Milvus`);
        } catch (error) {
            console.error('[GraphRAG] Error loading ingredients:', error);
        }
    }

    private async preloadPopularCocktails(): Promise<void> {
        const popular = [
            'Negroni', 'Mojito', 'Margarita', 'Old Fashioned', 'Manhattan',
            'Martini', 'Cosmopolitan', 'Daiquiri', 'Mai Tai', 'Whiskey Sour'
        ];

        for (const name of popular) {
            try {
                const cocktail = await this.fetchCocktailFromMemori(name);
                if (cocktail) {
                    this.cocktailsCache.set(name.toLowerCase(), cocktail);
                }
            } catch {
                // Ignore errors during preload
            }
        }

        console.log(`[GraphRAG] Preloaded ${this.cocktailsCache.size} popular cocktails`);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Memori Service Integration (scrape.db cocktails)
    // ─────────────────────────────────────────────────────────────────────────

    private async fetchCocktailFromMemori(name: string): Promise<CocktailResult | null> {
        console.log(`[GraphRAG] 🔍 Fetching cocktail from Memori: "${name}"`);
        try {
            const response = await fetch(`${this.config.memoriServiceUrl}/search`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: name,
                    limit: 1,
                    search_type: 'name'
                }),
            });

            if (!response.ok) {
                console.log(`[GraphRAG] ❌ Memori response not ok: ${response.status}`);
                return null;
            }

            const data = await response.json() as { results?: Array<{ name: string; score?: number; ingredients?: string[]; content?: string; metadata?: Record<string, any> }> };
            if (!data.results || data.results.length === 0) {
                console.log(`[GraphRAG] ⚠️ No cocktail found for: "${name}"`);
                return null;
            }

            const recipe = data.results[0];
            console.log(`[GraphRAG] ✅ Found cocktail: "${recipe.name}"`);
            console.log(`[GraphRAG]    📋 Ingredients: ${recipe.ingredients?.join(', ') || 'N/A'}`);
            console.log(`[GraphRAG]    📝 Content preview: ${recipe.content?.substring(0, 100)}...`);

            return {
                name: recipe.name,
                score: recipe.score || 1.0,
                reason: 'From recipe database',
                ingredients: recipe.ingredients || [],
                content: recipe.content,
                metadata: recipe.metadata,
            };
        } catch (error) {
            console.error('[GraphRAG] ❌ Memori fetch error:', error);
            return null;
        }
    }

    private async searchCocktailsFromMemori(query: string, searchType: string = 'full_text', limit: number = 5): Promise<CocktailResult[]> {
        console.log(`[GraphRAG] 🔎 Searching cocktails from Memori`);
        console.log(`[GraphRAG]    Query: "${query}", Type: ${searchType}, Limit: ${limit}`);
        try {
            const response = await fetch(`${this.config.memoriServiceUrl}/search`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query,
                    limit,
                    search_type: searchType
                }),
            });

            if (!response.ok) {
                console.log(`[GraphRAG] ❌ Memori search response not ok: ${response.status}`);
                return [];
            }

            const data = await response.json() as { results?: Array<{ name: string; score?: number; ingredients?: string[]; content?: string; metadata?: Record<string, any> }> };
            const results = (data.results || []).map((r) => ({
                name: r.name,
                score: r.score || 1.0,
                reason: `Matches "${query}"`,
                ingredients: r.ingredients || [],
                content: r.content,
                metadata: r.metadata,
            }));

            console.log(`[GraphRAG] ✅ Found ${results.length} cocktails from Memori:`);
            results.forEach((r, i) => {
                console.log(`[GraphRAG]    ${i + 1}. ${r.name} (score: ${r.score?.toFixed(2)})`);
                console.log(`[GraphRAG]       Ingredients: ${r.ingredients?.slice(0, 5).join(', ')}${r.ingredients && r.ingredients.length > 5 ? '...' : ''}`);
            });

            return results;
        } catch (error) {
            console.error('[GraphRAG] ❌ Memori search error:', error);
            return [];
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Milvus Vector Search (ingredients similarity)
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

            if (!response.ok) throw new Error('Embedding failed');

            const data = await response.json() as { embeddings?: number[][]; embedding?: number[] };
            return data.embeddings?.[0] || data.embedding || [];
        } catch (error) {
            console.error('[GraphRAG] Embedding error:', error);
            return [];
        }
    }

    private async searchSimilarIngredients(query: string, limit: number = 10): Promise<IngredientInfo[]> {
        if (!this.milvusClient) return [];

        console.log(`[GraphRAG] 🔍 Vector search for similar ingredients: "${query}"`);
        try {
            const vector = await this.getEmbedding(query);
            if (vector.length === 0) {
                console.log('[GraphRAG] ⚠️ Empty embedding vector');
                return [];
            }
            console.log(`[GraphRAG]    Embedding dimension: ${vector.length}`);

            const result = await this.milvusClient.search({
                collection_name: this.config.milvusCollection,
                db_name: this.config.milvusDatabase,
                data: [vector],
                limit,
                output_fields: ['payload'],
                consistency_level: ConsistencyLevelEnum.Strong,
            });

            if (!result.results) {
                console.log('[GraphRAG] ⚠️ No results from Milvus');
                return [];
            }

            const ingredients = result.results.map((match: any) => {
                let payload = match.payload || {};
                if (typeof payload === 'string') {
                    try { payload = JSON.parse(payload); } catch { payload = {}; }
                }

                return {
                    name: payload.name || payload.ingredientName || 'Unknown',
                    category: payload.category || 'Other',
                    subCategory: payload.subCategory,
                    score: match.score,
                };
            });

            console.log(`[GraphRAG] ✅ Found ${ingredients.length} similar ingredients from Milvus:`);
            ingredients.forEach((ing, i) => {
                console.log(`[GraphRAG]    ${i + 1}. ${ing.name} (score: ${ing.score?.toFixed(3)}, category: ${ing.category})`);
            });

            return ingredients;
        } catch (error) {
            console.error('[GraphRAG] Milvus search error:', error);
            return [];
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Flavor Profile Analysis
    // ─────────────────────────────────────────────────────────────────────────

    private getFlavorProfile(ingredient: string): string[] {
        const lower = ingredient.toLowerCase();

        // Direct match
        if (FLAVOR_PROFILES[lower]) {
            return FLAVOR_PROFILES[lower];
        }

        // Partial match
        for (const [key, flavors] of Object.entries(FLAVOR_PROFILES)) {
            if (lower.includes(key) || key.includes(lower)) {
                return flavors;
            }
        }

        // Category-based fallback
        const cat = this.ingredientsCache.find(i =>
            i.name.toLowerCase().includes(lower)
        );

        if (cat?.category) {
            const catLower = cat.category.toLowerCase();
            if (catLower.includes('spirit')) return ['spirit', 'alcohol'];
            if (catLower.includes('juice')) return ['citrus', 'fruity'];
            if (catLower.includes('syrup')) return ['sweet'];
            if (catLower.includes('bitter')) return ['bitter', 'complex'];
        }

        return ['misc'];
    }

    private findIngredientSubstitutes(ingredient: string): Array<{ substitute: string; reason: string }> {
        const flavors = new Set(this.getFlavorProfile(ingredient));
        const results: Array<{ name: string; matchCount: number; flavors: string[] }> = [];

        for (const cached of this.ingredientsCache) {
            if (cached.name.toLowerCase() === ingredient.toLowerCase()) continue;

            const otherFlavors = this.getFlavorProfile(cached.name);
            const matching = otherFlavors.filter(f => flavors.has(f));

            if (matching.length > 0) {
                results.push({
                    name: cached.name,
                    matchCount: matching.length,
                    flavors: matching,
                });
            }
        }

        return results
            .sort((a, b) => b.matchCount - a.matchCount)
            .slice(0, 5)
            .map(r => ({
                substitute: r.name,
                reason: `Shares ${r.flavors.slice(0, 2).join(', ')} profile`,
            }));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Main Query API
    // ─────────────────────────────────────────────────────────────────────────

    async query(params: GraphQuery): Promise<RecommendationResult> {
        console.log('\n[GraphRAG] ════════════════════════════════════════════════════════');
        console.log('[GraphRAG] 🎯 NEW QUERY');
        console.log('[GraphRAG] ════════════════════════════════════════════════════════');
        console.log('[GraphRAG] Parameters:', JSON.stringify(params, null, 2));

        if (!this.initialized) {
            console.log('[GraphRAG] ⏳ Not initialized, initializing now...');
            await this.initialize();
        }

        // Check cache
        const cacheKey = JSON.stringify(params);
        if (this.config.enableCaching) {
            const cached = this.queryCache.get(cacheKey);
            if (cached && Date.now() - cached.timestamp < this.config.cacheTimeout) {
                console.log('[GraphRAG] 💾 Returning cached result');
                return cached.result;
            }
        }

        const result: RecommendationResult = {
            cocktails: [],
            substitutions: [],
            pairings: [],
            availableIngredients: this.ingredientsCache.map(i => i.name),
        };

        // 1. Search by cocktail name
        if (params.cocktailName) {
            console.log('\n[GraphRAG] ─── SEARCH BY COCKTAIL NAME ───');
            console.log(`[GraphRAG] 🍸 Looking for: "${params.cocktailName}"`);

            // Check cache first
            const cached = this.cocktailsCache.get(params.cocktailName.toLowerCase());
            if (cached) {
                console.log(`[GraphRAG] 💾 Found in local cache: "${cached.name}"`);
                result.cocktails.push(cached);
            }

            // Search in Memori for the cocktail and similar ones
            const fromMemori = await this.searchCocktailsFromMemori(
                params.cocktailName,
                'name',
                params.maxResults || 5
            );

            for (const c of fromMemori) {
                if (!result.cocktails.find(x => x.name.toLowerCase() === c.name.toLowerCase())) {
                    result.cocktails.push(c);
                }
            }

            // Get flavor pairings from the cocktail's ingredients
            if (result.cocktails.length > 0 && result.cocktails[0].ingredients) {
                console.log('\n[GraphRAG] 🔗 BUILDING FLAVOR RELATIONS:');
                const flavorSet = new Set<string>();
                for (const ing of result.cocktails[0].ingredients.slice(0, 5)) {
                    const flavors = this.getFlavorProfile(ing);
                    console.log(`[GraphRAG]    ${ing} → [${flavors.join(', ')}]`);
                    flavors.forEach(f => flavorSet.add(f));
                }
                result.pairings = Array.from(flavorSet).slice(0, 5).map(f => ({
                    item: f,
                    type: 'flavor'
                }));
                console.log(`[GraphRAG] 🎨 Flavor pairings: [${Array.from(flavorSet).slice(0, 5).join(', ')}]`);
            }
        }

        // 2. Search by ingredients
        if (params.ingredients && params.ingredients.length > 0) {
            console.log('\n[GraphRAG] ─── SEARCH BY INGREDIENTS ───');
            console.log(`[GraphRAG] 🧪 Ingredients requested: [${params.ingredients.join(', ')}]`);

            // Find cocktails with these ingredients from Memori
            for (const ing of params.ingredients.slice(0, 3)) {
                const fromMemori = await this.searchCocktailsFromMemori(
                    ing,
                    'ingredient',
                    3
                );

                for (const c of fromMemori) {
                    // Calculate how many of the requested ingredients this cocktail has
                    const hasIngredients = c.ingredients?.filter(ci =>
                        params.ingredients!.some(pi =>
                            ci.toLowerCase().includes(pi.toLowerCase()) ||
                            pi.toLowerCase().includes(ci.toLowerCase())
                        )
                    ) || [];

                    c.score = hasIngredients.length / params.ingredients!.length;
                    c.reason = hasIngredients.length === params.ingredients!.length
                        ? 'All ingredients available!'
                        : `Has ${hasIngredients.length}/${params.ingredients!.length} ingredients`;

                    if (!result.cocktails.find(x => x.name.toLowerCase() === c.name.toLowerCase())) {
                        console.log(`[GraphRAG]    📊 Match: ${c.name} (${(c.score * 100).toFixed(0)}% match)`);
                        result.cocktails.push(c);
                    }
                }
            }

            // Sort by match score
            result.cocktails.sort((a, b) => b.score - a.score);

            // Suggest substitutions for missing ingredients
            console.log('\n[GraphRAG] 🔄 SUBSTITUTION ANALYSIS:');
            for (const ing of params.ingredients) {
                const isAvailable = this.ingredientsCache.some(i =>
                    i.name.toLowerCase().includes(ing.toLowerCase())
                );

                if (!isAvailable) {
                    console.log(`[GraphRAG]    ❌ "${ing}" not in inventory, finding substitutes...`);
                    const subs = this.findIngredientSubstitutes(ing);
                    for (const sub of subs.slice(0, 2)) {
                        console.log(`[GraphRAG]       ↳ ${sub.substitute} (${sub.reason})`);
                        result.substitutions.push({
                            original: ing,
                            ...sub
                        });
                    }
                } else {
                    console.log(`[GraphRAG]    ✅ "${ing}" available in inventory`);
                }
            }
        }

        // 3. Search by flavor/taste preference
        if (params.flavor || params.taste) {
            const searchTerm = params.flavor || params.taste || '';
            console.log('\n[GraphRAG] ─── SEARCH BY FLAVOR/TASTE ───');
            console.log(`[GraphRAG] 👅 Taste preference: "${searchTerm}"`);

            // Find ingredients with this flavor
            const matchingIngredients = this.ingredientsCache.filter(i => {
                const flavors = this.getFlavorProfile(i.name);
                return flavors.some(f => f.includes(searchTerm.toLowerCase()));
            });

            console.log(`[GraphRAG]    Found ${matchingIngredients.length} ingredients with "${searchTerm}" profile`);
            if (matchingIngredients.length > 0) {
                console.log(`[GraphRAG]    Examples: [${matchingIngredients.slice(0, 5).map(i => i.name).join(', ')}]`);
            }

            // Search cocktails with these ingredients
            if (matchingIngredients.length > 0) {
                const fromMemori = await this.searchCocktailsFromMemori(
                    matchingIngredients[0].name,
                    'ingredient',
                    params.maxResults || 5
                );

                for (const c of fromMemori) {
                    c.reason = `Features ${searchTerm} flavor`;
                    if (!result.cocktails.find(x => x.name.toLowerCase() === c.name.toLowerCase())) {
                        result.cocktails.push(c);
                    }
                }
            }

            // Also do a direct search
            const directSearch = await this.searchCocktailsFromMemori(
                searchTerm,
                'full_text',
                3
            );

            for (const c of directSearch) {
                c.reason = `Matches "${searchTerm}"`;
                if (!result.cocktails.find(x => x.name.toLowerCase() === c.name.toLowerCase())) {
                    result.cocktails.push(c);
                }
            }
        }

        // Limit results
        result.cocktails = result.cocktails.slice(0, params.maxResults || 10);

        // Cache result
        if (this.config.enableCaching) {
            this.queryCache.set(cacheKey, { result, timestamp: Date.now() });
        }

        // Final summary log
        console.log('\n[GraphRAG] ════════════════════════════════════════════════════════');
        console.log('[GraphRAG] 📊 QUERY RESULT SUMMARY');
        console.log('[GraphRAG] ════════════════════════════════════════════════════════');
        console.log(`[GraphRAG] 🍹 Cocktails found: ${result.cocktails.length}`);
        result.cocktails.forEach((c, i) => {
            console.log(`[GraphRAG]    ${i + 1}. ${c.name} (score: ${c.score?.toFixed(2)}) - ${c.reason}`);
        });
        console.log(`[GraphRAG] 🔄 Substitutions suggested: ${result.substitutions.length}`);
        result.substitutions.forEach(s => {
            console.log(`[GraphRAG]    ${s.original} → ${s.substitute} (${s.reason})`);
        });
        console.log(`[GraphRAG] 🎨 Flavor pairings: ${result.pairings.length}`);
        console.log(`[GraphRAG] 📦 Available ingredients: ${result.availableIngredients.length}`);
        console.log('[GraphRAG] ════════════════════════════════════════════════════════\n');

        return result;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Context Enhancement for RAG
    // ─────────────────────────────────────────────────────────────────────────

    async enhanceContext(query: string, baseContext: string): Promise<string> {
        if (!this.initialized) return baseContext;

        console.log('\n[GraphRAG] ─── CONTEXT ENHANCEMENT ───');
        console.log(`[GraphRAG] 📝 Query: "${query.substring(0, 100)}${query.length > 100 ? '...' : ''}"`);

        const words = query.toLowerCase().split(/\s+/);
        const enhancements: string[] = [];

        // Look for ingredient mentions
        const mentionedIngredients = this.ingredientsCache.filter(i =>
            words.some(w => i.name.toLowerCase().includes(w) || w.includes(i.name.toLowerCase()))
        );

        if (mentionedIngredients.length > 0) {
            console.log(`[GraphRAG] 🧪 Found ${mentionedIngredients.length} ingredient mentions in query`);
            const ingInfo = mentionedIngredients.slice(0, 3).map(i => {
                const flavors = this.getFlavorProfile(i.name);
                console.log(`[GraphRAG]    → ${i.name} (${i.category}): [${flavors.join(', ')}]`);
                return `${i.name} (${i.category}): ${flavors.join(', ')}`;
            });
            enhancements.push(`### Available Ingredients:\n${ingInfo.join('\n')}`);
        }

        // Look for cocktail mentions
        for (const word of words) {
            if (word.length < 4) continue;

            const cached = this.cocktailsCache.get(word);
            if (cached) {
                console.log(`[GraphRAG] 🍸 Found cocktail mention: "${cached.name}"`);
                enhancements.push(`### ${cached.name}:\n${cached.content?.substring(0, 300)}...`);
                break;
            }
        }

        // Search for similar ingredients via Milvus if query is specific
        if (query.length > 10) {
            const similar = await this.searchSimilarIngredients(query, 3);
            if (similar.length > 0) {
                const simInfo = similar.map(s => `${s.name} (score: ${s.score?.toFixed(2)})`);
                console.log(`[GraphRAG] 🔗 Related ingredients from vector search: [${simInfo.join(', ')}]`);
                enhancements.push(`### Related Ingredients:\n${simInfo.join(', ')}`);
            }
        }

        if (enhancements.length > 0) {
            console.log(`[GraphRAG] ✅ Added ${enhancements.length} context enhancements`);
            return `${baseContext}\n\n${enhancements.join('\n\n')}`;
        }

        console.log('[GraphRAG] ⚠️ No enhancements found');
        return baseContext;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Utility Methods
    // ─────────────────────────────────────────────────────────────────────────

    getStats(): { ingredients: number; cachedCocktails: number; initialized: boolean } {
        return {
            ingredients: this.ingredientsCache.length,
            cachedCocktails: this.cocktailsCache.size,
            initialized: this.initialized,
        };
    }

    isReady(): boolean {
        return this.initialized;
    }

    getAvailableIngredients(): string[] {
        return this.ingredientsCache.map(i => i.name);
    }

    async findCocktailsByAvailableIngredients(maxMissing: number = 2): Promise<CocktailResult[]> {
        const availableSet = new Set(this.ingredientsCache.map(i => i.name.toLowerCase()));
        const results: CocktailResult[] = [];

        // Get popular cocktails and check ingredient availability
        for (const [, cocktail] of this.cocktailsCache) {
            if (!cocktail.ingredients) continue;

            const missing = cocktail.ingredients.filter(ing =>
                !Array.from(availableSet).some(av =>
                    av.includes(ing.toLowerCase()) || ing.toLowerCase().includes(av)
                )
            );

            if (missing.length <= maxMissing) {
                results.push({
                    ...cocktail,
                    score: 1 - (missing.length / cocktail.ingredients.length),
                    reason: missing.length === 0
                        ? 'All ingredients available!'
                        : `Missing: ${missing.slice(0, 2).join(', ')}`
                });
            }
        }

        return results.sort((a, b) => b.score - a.score);
    }

    async disconnect(): Promise<void> {
        if (this.milvusClient) {
            await this.milvusClient.closeConnection();
            this.milvusClient = null;
        }
        this.initialized = false;
        console.log('[GraphRAG] Disconnected');
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Singleton instance
// ═══════════════════════════════════════════════════════════════════════════

let instance: GraphRAGService | null = null;

export async function getGraphRAGService(config?: Partial<GraphRAGConfig>): Promise<GraphRAGService> {
    if (!instance) {
        instance = new GraphRAGService(config);
        await instance.initialize();
    }
    return instance;
}

export default GraphRAGService;
