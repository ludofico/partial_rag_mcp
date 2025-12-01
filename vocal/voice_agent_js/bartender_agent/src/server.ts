import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { initMilvus, searchIngredients } from "./milvus.js";
import { CONFIG } from "./config.js";
import { rlLogger } from "./rl_logger.js";
import { v4 as uuidv4 } from 'uuid';
import axios from 'axios';

// Memori service URL
const MEMORI_SERVICE_URL = process.env.MEMORI_SERVICE_URL || 'http://localhost:4001';

// Create server
const server = new McpServer({
  name: "bartender-agent",
  version: "1.0.0",
});

// Initialize Milvus
initMilvus().catch(console.error);

// Tool Call Tracking
const toolCallHistory = new Map<string, Set<string>>();

function trackToolCall(traceId: string, toolName: string) {
  if (!toolCallHistory.has(traceId)) {
    toolCallHistory.set(traceId, new Set());
  }
  toolCallHistory.get(traceId)?.add(toolName);
}

function hasCalledTool(traceId: string, toolName: string): boolean {
  return toolCallHistory.get(traceId)?.has(toolName) || false;
}

// Tool: Search Ingredients
server.tool(
  "search_ingredients",
  {
    query: z.string().describe("The ingredient name or description to search for"),
    traceId: z.string().optional().describe("Unique ID for the conversation trace"),
  },
  async (args: any) => {
    const { query, traceId = uuidv4() } = args;

    trackToolCall(traceId, "search_ingredients");

    rlLogger.log({
      traceId,
      phase: "search",
      state: { query },
      action: "search_ingredients",
      outcome: "pending"
    });

    const results = await searchIngredients(query);

    rlLogger.log({
      traceId,
      phase: "search",
      state: { query },
      action: "search_ingredients",
      outcome: { count: results.length, top_score: results[0]?.score }
    });

    return {
      content: [{ type: "text" as const, text: JSON.stringify(results, null, 2) }],
    };
  },
);

// Tool: Validate Recipe
server.tool(
  "validate_recipe",
  {
    recipe: z.object({
      name: z.string(),
      cup: z.string().optional(),
      ingredients: z.array(z.object({
        name: z.string(),
        quantity: z.number(),
        type: z.string().optional(),
        action: z.string().optional(),
      })),
    }).describe("The recipe to validate"),
    traceId: z.string().optional().describe("Unique ID for the conversation trace"),
  },
  async (args: any) => {
    const { recipe, traceId = uuidv4() } = args;

    // Guardrail: Check if search was performed
    if (!hasCalledTool(traceId, "search_ingredients")) {
      // Warning or logic here
    }

    rlLogger.log({
      traceId,
      phase: "validate",
      state: { recipeName: recipe.name },
      action: "validate_recipe",
      outcome: "pending"
    });

    // Basic validation logic
    if (!recipe.ingredients || recipe.ingredients.length === 0) {
      const error = "No ingredients";
      rlLogger.log({ traceId, phase: "validate", state: { recipeName: recipe.name }, action: "validate_recipe", outcome: { valid: false, error } });
      return { content: [{ type: "text" as const, text: JSON.stringify({ valid: false, error }) }] };
    }
    if (recipe.ingredients.length > 8) {
      const error = "Too many ingredients (max 8)";
      rlLogger.log({ traceId, phase: "validate", state: { recipeName: recipe.name }, action: "validate_recipe", outcome: { valid: false, error } });
      return { content: [{ type: "text" as const, text: JSON.stringify({ valid: false, error }) }] };
    }

    rlLogger.log({ traceId, phase: "validate", state: { recipeName: recipe.name }, action: "validate_recipe", outcome: { valid: true } });

    return {
      content: [{ type: "text" as const, text: JSON.stringify({ valid: true, message: "Recipe is valid" }) }],
    };
  },
);

// Tool: Batch Validate Recipes
server.tool(
  "validate_recipes_batch",
  {
    recipes: z.array(z.object({
      name: z.string(),
      cup: z.string().optional(),
      ingredients: z.array(z.object({
        name: z.string(),
        quantity: z.number(),
        type: z.string().optional(),
        action: z.string().optional(),
      })),
    })).describe("Array of recipes to validate"),
    traceId: z.string().optional(),
  },
  async (args: any) => {
    const { recipes, traceId = uuidv4() } = args;
    const results = recipes.map((recipe: any) => {
      if (!recipe.ingredients || recipe.ingredients.length === 0) return { name: recipe.name, valid: false, error: "No ingredients" };
      if (recipe.ingredients.length > 8) return { name: recipe.name, valid: false, error: "Too many ingredients" };
      return { name: recipe.name, valid: true };
    });

    rlLogger.log({
      traceId,
      phase: "validate",
      state: { count: recipes.length },
      action: "validate_recipes_batch",
      outcome: results
    });

    return {
      content: [{ type: "text" as const, text: JSON.stringify(results, null, 2) }],
    };
  }
);

// Tool: Search Recipe Knowledge Base (via Memori service)
server.tool(
  "search_recipe_knowledge",
  {
    query: z.string().describe("Search term - cocktail name or ingredient"),
    searchType: z.enum(["name", "ingredient", "full_text", "random"]).optional().describe("Type of search: 'name' for cocktail names, 'ingredient' for recipes containing an ingredient, 'full_text' for general search, 'random' for suggestions"),
    limit: z.number().optional().describe("Maximum number of results (default 5)"),
    traceId: z.string().optional().describe("Trace ID for logging"),
  },
  async (args: any) => {
    const { query, searchType = "full_text", limit = 5, traceId = uuidv4() } = args;

    trackToolCall(traceId, "search_recipe_knowledge");

    rlLogger.log({
      traceId,
      phase: "knowledge",
      state: { query, searchType },
      action: "search_recipe_knowledge",
      outcome: "pending"
    });

    try {
      let response;

      if (searchType === "random") {
        // Get random recipes
        response = await axios.get(`${MEMORI_SERVICE_URL}/random`, {
          params: { count: limit }
        });

        const results = response.data.recipes.map((r: any) => ({
          name: r.name,
          content: r.content.substring(0, 500) + '...',
          metadata: r.metadata
        }));

        rlLogger.log({
          traceId,
          phase: "knowledge",
          state: { query, searchType },
          action: "search_recipe_knowledge",
          outcome: { count: results.length }
        });

        return {
          content: [{ type: "text" as const, text: JSON.stringify(results, null, 2) }],
        };
      }

      // Map searchType to Memori service search_type
      const memoriSearchType = searchType === "name" ? "name" :
        searchType === "ingredient" ? "ingredient" : "full_text";

      response = await axios.post(`${MEMORI_SERVICE_URL}/search`, {
        query,
        limit,
        search_type: memoriSearchType
      });

      const results = response.data.results.map((r: any) => ({
        name: r.name,
        content: r.content.substring(0, 500) + '...',
        ingredients: r.ingredients,
        score: r.score
      }));

      rlLogger.log({
        traceId,
        phase: "knowledge",
        state: { query, searchType },
        action: "search_recipe_knowledge",
        outcome: { count: results.length }
      });

      return {
        content: [{ type: "text" as const, text: JSON.stringify(results, null, 2) }],
      };
    } catch (error: any) {
      console.error('[Memori] Search error:', error.message);
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ error: error.message }) }],
      };
    }
  }
);

// Tool: Get Specific Recipe Details (via Memori service)
server.tool(
  "get_recipe_details",
  {
    name: z.string().describe("Exact or partial name of the cocktail"),
    traceId: z.string().optional().describe("Trace ID for logging"),
  },
  async (args: any) => {
    const { name, traceId = uuidv4() } = args;

    trackToolCall(traceId, "get_recipe_details");

    try {
      const response = await axios.get(`${MEMORI_SERVICE_URL}/recipe/${encodeURIComponent(name)}`);

      rlLogger.log({
        traceId,
        phase: "knowledge",
        state: { name },
        action: "get_recipe_details",
        outcome: { found: true, recipeName: response.data.name }
      });

      return {
        content: [{ type: "text" as const, text: response.data.content }],
      };
    } catch (error: any) {
      if (error.response?.status === 404) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: `Recipe '${name}' not found` }) }],
        };
      }
      console.error('[Memori] Get recipe error:', error.message);
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ error: error.message }) }],
      };
    }
  }
);

// Tool: Get Knowledge Base Stats (via Memori service)
server.tool(
  "get_knowledge_stats",
  {
    traceId: z.string().optional().describe("Trace ID for logging"),
  },
  async (args: any) => {
    const { traceId = uuidv4() } = args;

    try {
      const response = await axios.get(`${MEMORI_SERVICE_URL}/stats`);

      return {
        content: [{
          type: "text" as const, text: JSON.stringify({
            ...response.data,
            source: "Memori cocktail knowledge base (Difford's Guide)",
            capabilities: [
              "search_recipe_knowledge: Search by name, ingredient, or full text",
              "get_recipe_details: Get full recipe with history",
              "Random suggestions available"
            ]
          }, null, 2)
        }],
      };
    } catch (error: any) {
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ error: error.message }) }],
      };
    }
  }
);

// Start server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch(console.error);
