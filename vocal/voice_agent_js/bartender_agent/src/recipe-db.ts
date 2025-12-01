import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Path to the scraped recipes database
const DB_PATH = path.join(__dirname, '..', 'scrape.db');

export interface RecipeKnowledge {
  id: number;
  name: string;
  glass: string | null;
  ingredients: string[];
  prepare: string | null;
  make: string | null;
  garnish: string | null;
  history: string | null;
  strength: string | null;
  taste: string | null;
  url: string;
}

let db: Database.Database | null = null;

function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH, { readonly: true });
    console.error('[RecipeDB] Connected to', DB_PATH);
  }
  return db;
}

/**
 * Search recipes by name or ingredients
 */
export function searchRecipes(query: string, limit: number = 5): RecipeKnowledge[] {
  const database = getDb();
  const searchTerm = `%${query.toLowerCase()}%`;
  
  const stmt = database.prepare(`
    SELECT id, name, glass, ingredients, prepare, make, garnish, history, strenght as strength, taste, url
    FROM recipe_detail_table
    WHERE LOWER(name) LIKE ? OR LOWER(ingredients) LIKE ?
    ORDER BY 
      CASE WHEN LOWER(name) LIKE ? THEN 0 ELSE 1 END,
      name
    LIMIT ?
  `);
  
  const rows = stmt.all(searchTerm, searchTerm, searchTerm, limit) as any[];
  
  return rows.map(row => ({
    ...row,
    // Parse ingredients JSON string to array
    ingredients: parseIngredients(row.ingredients)
  }));
}

/**
 * Get a specific recipe by name (exact or close match)
 */
export function getRecipeByName(name: string): RecipeKnowledge | null {
  const database = getDb();
  
  // Try exact match first
  let stmt = database.prepare(`
    SELECT id, name, glass, ingredients, prepare, make, garnish, history, strenght as strength, taste, url
    FROM recipe_detail_table
    WHERE LOWER(name) = ?
    LIMIT 1
  `);
  
  let row = stmt.get(name.toLowerCase()) as any;
  
  // If no exact match, try partial
  if (!row) {
    stmt = database.prepare(`
      SELECT id, name, glass, ingredients, prepare, make, garnish, history, strenght as strength, taste, url
      FROM recipe_detail_table
      WHERE LOWER(name) LIKE ?
      ORDER BY LENGTH(name)
      LIMIT 1
    `);
    row = stmt.get(`%${name.toLowerCase()}%`) as any;
  }
  
  if (!row) return null;
  
  return {
    ...row,
    ingredients: parseIngredients(row.ingredients)
  };
}

/**
 * Get random recipe suggestions
 */
export function getRandomRecipes(count: number = 3): RecipeKnowledge[] {
  const database = getDb();
  
  const stmt = database.prepare(`
    SELECT id, name, glass, ingredients, prepare, make, garnish, history, strenght as strength, taste, url
    FROM recipe_detail_table
    ORDER BY RANDOM()
    LIMIT ?
  `);
  
  const rows = stmt.all(count) as any[];
  
  return rows.map(row => ({
    ...row,
    ingredients: parseIngredients(row.ingredients)
  }));
}

/**
 * Search recipes by ingredient
 */
export function searchByIngredient(ingredient: string, limit: number = 5): RecipeKnowledge[] {
  const database = getDb();
  const searchTerm = `%${ingredient.toLowerCase()}%`;
  
  const stmt = database.prepare(`
    SELECT id, name, glass, ingredients, prepare, make, garnish, history, strenght as strength, taste, url
    FROM recipe_detail_table
    WHERE LOWER(ingredients) LIKE ?
    LIMIT ?
  `);
  
  const rows = stmt.all(searchTerm, limit) as any[];
  
  return rows.map(row => ({
    ...row,
    ingredients: parseIngredients(row.ingredients)
  }));
}

/**
 * Get total count of recipes
 */
export function getRecipeCount(): number {
  const database = getDb();
  const stmt = database.prepare('SELECT COUNT(*) as count FROM recipe_detail_table');
  const row = stmt.get() as any;
  return row.count;
}

/**
 * Parse ingredients from JSON string to array
 */
function parseIngredients(ingredientsStr: string | null): string[] {
  if (!ingredientsStr) return [];
  
  try {
    // The ingredients are stored as JSON array of strings like "30 ml;Gin"
    const parsed = JSON.parse(ingredientsStr);
    if (Array.isArray(parsed)) {
      return parsed;
    }
    return [];
  } catch {
    // If not valid JSON, return as single item
    return ingredientsStr ? [ingredientsStr] : [];
  }
}

/**
 * Format recipe for display
 */
export function formatRecipeForLLM(recipe: RecipeKnowledge): string {
  const parts: string[] = [];
  
  parts.push(`**${recipe.name}**`);
  
  if (recipe.glass) {
    parts.push(`Glass: ${recipe.glass}`);
  }
  
  if (recipe.ingredients.length > 0) {
    parts.push('Ingredients:');
    recipe.ingredients.forEach(ing => {
      // Format: "30 ml;Gin" -> "- 30 ml Gin"
      const formatted = ing.replace(';', ' ');
      parts.push(`  - ${formatted}`);
    });
  }
  
  if (recipe.prepare) {
    parts.push(`Preparation: ${recipe.prepare}`);
  }
  
  if (recipe.make) {
    parts.push(`Method: ${recipe.make}`);
  }
  
  if (recipe.garnish) {
    parts.push(`Garnish: ${recipe.garnish}`);
  }
  
  if (recipe.history) {
    parts.push(`History: ${recipe.history.substring(0, 500)}...`);
  }
  
  if (recipe.strength) {
    parts.push(`Strength: ${recipe.strength}`);
  }
  
  if (recipe.taste) {
    parts.push(`Taste: ${recipe.taste}`);
  }
  
  return parts.join('\n');
}
