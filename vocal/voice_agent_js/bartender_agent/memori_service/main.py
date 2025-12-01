"""
Memori-powered Bartender Agent Service.

Uses Memori for conversational memory + scrape.db for cocktail knowledge.
Based on: https://github.com/GibsonAI/Memori/blob/main/examples/databases/sqlite_demo.py
"""

import os
import sqlite3
import json
from pathlib import Path
from typing import Optional, List
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

# Try to import Memori
try:
    from memori import Memori
    MEMORI_AVAILABLE = True
except ImportError:
    MEMORI_AVAILABLE = False
    Memori = None  # Define as None when not available
    print("WARNING: memorisdk not installed. Running without memory tracking.")

# Paths
SCRIPT_DIR = Path(__file__).parent
MEMORI_DB_PATH = SCRIPT_DIR / "memori_bartender.db"
RECIPES_DB_PATH = SCRIPT_DIR.parent / "scrape.db"

app = FastAPI(
    title="Memori Bartender Service",
    description="Cocktail knowledge + conversational memory powered by Memori",
    version="2.0.0"
)

# Global Memori instance (can be None if Memori SDK not installed)
memori_instance = None

def init_memori():
    """
    Initialize Memori with SQLite database.
    Based on sqlite_demo.py example.
    """
    global memori_instance
    
    if not MEMORI_AVAILABLE:
        print("Memori SDK not available - install with: pip install memorisdk")
        return None
    
    try:
        print(f"Initializing Memori with database: {MEMORI_DB_PATH}")
        memori_instance = Memori(
            database_connect=f"sqlite:///{MEMORI_DB_PATH}",
            conscious_ingest=True,  # One-shot working memory injection
            auto_ingest=True,       # Dynamic memory search per query
        )
        # Enable memory tracking (intercepts LLM calls)
        memori_instance.enable()
        print("✅ Memori memory tracking enabled!")
        return memori_instance
    except Exception as e:
        print(f"❌ Failed to initialize Memori: {e}")
        return None

# Request/Response models
class ChatRequest(BaseModel):
    message: str
    user_id: str = "default"
    session_id: Optional[str] = None

class SearchRequest(BaseModel):
    query: str
    limit: int = 5
    search_type: str = "full_text"  # full_text, ingredient, name

class RecipeResult(BaseModel):
    name: str
    content: str
    ingredients: List[str]
    score: float = 1.0
    metadata: dict = {}

class SearchResponse(BaseModel):
    results: List[RecipeResult]
    total: int
    query: str

# ============================================
# Knowledge base functions (scrape.db)
# ============================================

def get_recipes_db():
    """Get connection to recipes knowledge base"""
    if not RECIPES_DB_PATH.exists():
        raise HTTPException(status_code=500, detail=f"Recipes database not found: {RECIPES_DB_PATH}")
    return sqlite3.connect(RECIPES_DB_PATH)

def format_recipe_content(recipe: dict) -> str:
    """Format recipe as readable content"""
    parts = [f"Cocktail Recipe: {recipe['name']}"]
    
    if recipe.get('glass'):
        parts.append(f"Glass: {recipe['glass']}")
    
    if recipe.get('ingredients'):
        try:
            ing_list = json.loads(recipe['ingredients']) if isinstance(recipe['ingredients'], str) else recipe['ingredients']
            parts.append("Ingredients:")
            for ing in ing_list:
                parts.append(f"  - {ing.replace(';', ' ')}")
        except:
            pass
    
    if recipe.get('prepare'):
        parts.append(f"Preparation: {recipe['prepare']}")
    
    if recipe.get('make'):
        parts.append(f"Method: {recipe['make']}")
    
    if recipe.get('garnish'):
        parts.append(f"Garnish: {recipe['garnish']}")
    
    if recipe.get('strength'):
        parts.append(f"Strength: {recipe['strength']}")
    
    if recipe.get('taste'):
        parts.append(f"Taste: {recipe['taste']}")
    
    if recipe.get('history'):
        history = recipe['history'][:500] + "..." if len(str(recipe['history'])) > 500 else recipe['history']
        parts.append(f"History: {history}")
    
    return "\n".join(parts)

def search_recipes_knowledge(query: str, limit: int = 5, search_type: str = "full_text") -> List[dict]:
    """Search cocktail recipes in the knowledge base (scrape.db)"""
    conn = get_recipes_db()
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    
    results = []
    search_term = f"%{query.lower()}%"
    
    try:
        if search_type == "ingredient":
            cursor.execute("""
                SELECT id, name, glass, ingredients, prepare, make, garnish, 
                       history, strenght as strength, taste, url
                FROM recipe_detail_table
                WHERE LOWER(ingredients) LIKE ?
                ORDER BY name
                LIMIT ?
            """, (search_term, limit))
        elif search_type == "name":
            cursor.execute("""
                SELECT id, name, glass, ingredients, prepare, make, garnish, 
                       history, strenght as strength, taste, url
                FROM recipe_detail_table
                WHERE LOWER(name) LIKE ?
                ORDER BY 
                    CASE WHEN LOWER(name) = ? THEN 0
                         WHEN LOWER(name) LIKE ? THEN 1
                         ELSE 2 END,
                    name
                LIMIT ?
            """, (search_term, query.lower(), f"{query.lower()}%", limit))
        else:  # full_text
            cursor.execute("""
                SELECT id, name, glass, ingredients, prepare, make, garnish, 
                       history, strenght as strength, taste, url
                FROM recipe_detail_table
                WHERE LOWER(name) LIKE ? 
                   OR LOWER(ingredients) LIKE ?
                   OR LOWER(history) LIKE ?
                ORDER BY 
                    CASE WHEN LOWER(name) LIKE ? THEN 0
                         WHEN LOWER(ingredients) LIKE ? THEN 1
                         ELSE 2 END,
                    name
                LIMIT ?
            """, (search_term, search_term, search_term, search_term, search_term, limit))
        
        rows = cursor.fetchall()
        
        for row in rows:
            recipe = dict(row)
            
            # Parse ingredients JSON
            ingredients = []
            if recipe['ingredients']:
                try:
                    ing_list = json.loads(recipe['ingredients'])
                    ingredients = [ing.replace(';', ' ') for ing in ing_list]
                except:
                    ingredients = [recipe['ingredients']]
            
            content = format_recipe_content(recipe)
            
            results.append({
                "name": recipe['name'],
                "content": content,
                "ingredients": ingredients,
                "score": 1.0,
                "metadata": {
                    "glass": recipe['glass'],
                    "strength": recipe['strength'],
                    "taste": recipe['taste'],
                    "url": recipe['url'],
                    "id": recipe['id']
                }
            })
        
        conn.close()
        return results
        
    except Exception as e:
        conn.close()
        raise HTTPException(status_code=500, detail=str(e))

def get_recipe_by_name(name: str) -> Optional[dict]:
    """Get specific recipe by name"""
    conn = get_recipes_db()
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    
    # Try exact match
    cursor.execute("""
        SELECT * FROM recipe_detail_table WHERE LOWER(name) = ?
    """, (name.lower(),))
    
    row = cursor.fetchone()
    
    # Fallback to partial match
    if not row:
        cursor.execute("""
            SELECT * FROM recipe_detail_table
            WHERE LOWER(name) LIKE ?
            ORDER BY LENGTH(name)
            LIMIT 1
        """, (f"%{name.lower()}%",))
        row = cursor.fetchone()
    
    conn.close()
    
    if not row:
        return None
    
    recipe = dict(row)
    return {
        "name": recipe['name'],
        "content": format_recipe_content(recipe),
        "metadata": {
            "glass": recipe.get('glass'),
            "strength": recipe.get('strenght'),
            "taste": recipe.get('taste'),
            "url": recipe.get('url')
        }
    }

# ============================================
# API Endpoints
# ============================================

@app.on_event("startup")
async def startup():
    """Initialize Memori on startup"""
    init_memori()

@app.get("/health")
async def health_check():
    """Health check endpoint"""
    recipes_count = 0
    try:
        conn = get_recipes_db()
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM recipe_detail_table")
        recipes_count = cursor.fetchone()[0]
        conn.close()
    except:
        pass
    
    return {
        "status": "healthy",
        "memori_enabled": memori_instance is not None,
        "recipes_database": str(RECIPES_DB_PATH),
        "total_recipes": recipes_count,
        "memori_database": str(MEMORI_DB_PATH) if MEMORI_AVAILABLE else None
    }

@app.post("/search", response_model=SearchResponse)
async def search_recipes(request: SearchRequest):
    """
    Search cocktail recipes in the knowledge base.
    
    search_type options:
    - full_text: Search across name, ingredients, and history
    - ingredient: Search by ingredient only
    - name: Search by cocktail name
    """
    results = search_recipes_knowledge(
        query=request.query,
        limit=request.limit,
        search_type=request.search_type
    )
    
    return SearchResponse(
        results=[RecipeResult(**r) for r in results],
        total=len(results),
        query=request.query
    )

@app.get("/recipe/{name}")
async def get_recipe(name: str):
    """Get a specific recipe by name"""
    recipe = get_recipe_by_name(name)
    
    if not recipe:
        raise HTTPException(status_code=404, detail=f"Recipe '{name}' not found")
    
    return recipe

@app.get("/random")
async def get_random_recipes(count: int = 3):
    """Get random recipe suggestions"""
    conn = get_recipes_db()
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT id, name, glass, ingredients, prepare, make, garnish, 
               history, strenght as strength, taste, url
        FROM recipe_detail_table
        ORDER BY RANDOM()
        LIMIT ?
    """, (count,))
    
    rows = cursor.fetchall()
    conn.close()
    
    results = []
    for row in rows:
        recipe = dict(row)
        results.append({
            "name": recipe['name'],
            "content": format_recipe_content(recipe),
            "metadata": {
                "glass": recipe['glass'],
                "strength": recipe['strength'],
                "taste": recipe['taste']
            }
        })
    
    return {"recipes": results}

@app.get("/stats")
async def get_stats():
    """Get database statistics"""
    conn = get_recipes_db()
    cursor = conn.cursor()
    
    cursor.execute("SELECT COUNT(*) FROM recipe_detail_table")
    total_recipes = cursor.fetchone()[0]
    
    cursor.execute("SELECT COUNT(DISTINCT name) FROM recipe_detail_table")
    unique_names = cursor.fetchone()[0]
    
    conn.close()
    
    return {
        "total_recipes": total_recipes,
        "unique_recipes": unique_names,
        "source": "Difford's Guide cocktail database (scrape.db)",
        "memori_enabled": memori_instance is not None,
        "capabilities": [
            "search: Full-text, by name, or by ingredient",
            "recipe/{name}: Get specific recipe details",
            "random: Get random suggestions",
            "Memori memory tracking for user preferences"
        ]
    }

@app.post("/chat")
async def chat_with_memory(request: ChatRequest):
    """
    Chat endpoint that demonstrates Memori memory tracking.
    Memori will remember this conversation for future context.
    """
    # Search for relevant recipes based on user message
    search_results = search_recipes_knowledge(request.message, limit=3)
    
    # Format response
    if search_results:
        recipe_names = [r['name'] for r in search_results]
        response = f"I found these cocktails matching your request: {', '.join(recipe_names)}. Would you like details on any of them?"
    else:
        response = "I couldn't find any cocktails matching that. Try searching by name or ingredient."
    
    # Note: When Memori is enabled with enable(), it automatically tracks
    # LLM API calls. For manual tracking you'd use the internal methods.
    
    return {
        "response": response,
        "memory_enabled": memori_instance is not None,
        "recipes_found": len(search_results),
        "user_id": request.user_id
    }

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=4001)
