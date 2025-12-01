"""
Import recipes from scrape.db into Memori as persistent memories.
This converts your cocktail knowledge base into Memori's memory system.
"""

import sqlite3
import json
import os
from pathlib import Path

# Get the path to scrape.db (parent directory)
SCRAPE_DB_PATH = Path(__file__).parent.parent / "scrape.db"
MEMORI_DB_PATH = Path(__file__).parent / "memori_cocktails.db"

def get_recipes_from_scrape_db():
    """Extract all recipes from scrape.db"""
    conn = sqlite3.connect(SCRAPE_DB_PATH)
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT id, name, glass, ingredients, prepare, make, garnish, 
               history, strenght as strength, taste, url
        FROM recipe_detail_table
    """)
    
    recipes = []
    for row in cursor.fetchall():
        recipe = dict(row)
        # Parse ingredients JSON
        if recipe['ingredients']:
            try:
                recipe['ingredients'] = json.loads(recipe['ingredients'])
            except:
                recipe['ingredients'] = [recipe['ingredients']]
        else:
            recipe['ingredients'] = []
        recipes.append(recipe)
    
    conn.close()
    return recipes

def format_recipe_as_memory(recipe):
    """Convert a recipe into a memory-friendly text format"""
    parts = []
    
    parts.append(f"Cocktail Recipe: {recipe['name']}")
    
    if recipe['glass']:
        parts.append(f"Glass: {recipe['glass']}")
    
    if recipe['ingredients']:
        parts.append("Ingredients:")
        for ing in recipe['ingredients']:
            # Format: "30 ml;Gin" -> "- 30 ml Gin"
            formatted = ing.replace(';', ' ') if isinstance(ing, str) else str(ing)
            parts.append(f"  - {formatted}")
    
    if recipe['prepare']:
        parts.append(f"Preparation: {recipe['prepare']}")
    
    if recipe['make']:
        parts.append(f"Method: {recipe['make']}")
    
    if recipe['garnish']:
        parts.append(f"Garnish: {recipe['garnish']}")
    
    if recipe['strength']:
        parts.append(f"Strength: {recipe['strength']}")
    
    if recipe['taste']:
        parts.append(f"Taste profile: {recipe['taste']}")
    
    if recipe['history']:
        # Truncate very long histories
        history = recipe['history'][:1000] + "..." if len(recipe['history']) > 1000 else recipe['history']
        parts.append(f"History: {history}")
    
    return "\n".join(parts)

def import_to_memori():
    """Import all recipes into Memori"""
    try:
        from memori import Memori
    except ImportError:
        print("ERROR: memorisdk not installed. Run: pip install memorisdk")
        return False
    
    print(f"Reading recipes from {SCRAPE_DB_PATH}...")
    recipes = get_recipes_from_scrape_db()
    print(f"Found {len(recipes)} recipes")
    
    # Initialize Memori with a dedicated database for cocktails
    print(f"Initializing Memori database at {MEMORI_DB_PATH}...")
    memori = Memori(
        database_connect=f"sqlite:///{MEMORI_DB_PATH}",
        conscious_ingest=False,  # We're doing manual import
        auto_ingest=False
    )
    
    print("Importing recipes as memories...")
    imported = 0
    errors = 0
    
    for i, recipe in enumerate(recipes):
        try:
            # Format recipe as memory content
            memory_content = format_recipe_as_memory(recipe)
            
            # Create a synthetic conversation that represents the recipe
            user_input = f"Tell me about the {recipe['name']} cocktail"
            ai_output = memory_content
            
            # Store in Memori's long-term memory
            # Using the memory manager directly to store
            memori._db_manager.store_chat_history(
                user_input=user_input,
                ai_output=ai_output,
                model="recipe-import",
                session_id=f"recipe-{recipe['id']}",
                namespace="cocktails"
            )
            
            imported += 1
            
            if (i + 1) % 100 == 0:
                print(f"  Imported {i + 1}/{len(recipes)} recipes...")
                
        except Exception as e:
            print(f"  Error importing {recipe['name']}: {e}")
            errors += 1
    
    print(f"\nImport complete!")
    print(f"  Successfully imported: {imported}")
    print(f"  Errors: {errors}")
    print(f"  Memori database: {MEMORI_DB_PATH}")
    
    return True

def import_to_memori_simple():
    """
    Simpler import - directly insert into Memori's SQLite tables.
    Use this if the Memori API doesn't expose direct storage methods.
    """
    print(f"Reading recipes from {SCRAPE_DB_PATH}...")
    recipes = get_recipes_from_scrape_db()
    print(f"Found {len(recipes)} recipes")
    
    # Create Memori database with proper schema
    print(f"Creating Memori database at {MEMORI_DB_PATH}...")
    conn = sqlite3.connect(MEMORI_DB_PATH)
    cursor = conn.cursor()
    
    # Create Memori-compatible schema
    cursor.executescript("""
        -- Chat history table (main storage)
        CREATE TABLE IF NOT EXISTS chat_history (
            id TEXT PRIMARY KEY,
            user_input TEXT,
            ai_output TEXT,
            model TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            session_id TEXT,
            namespace TEXT DEFAULT 'cocktails',
            metadata TEXT
        );
        
        -- Long-term memory table
        CREATE TABLE IF NOT EXISTS long_term_memory (
            id TEXT PRIMARY KEY,
            conversation_id TEXT,
            category TEXT,
            subcategory TEXT,
            retention_type TEXT DEFAULT 'permanent',
            importance_score REAL DEFAULT 0.8,
            summary TEXT,
            searchable_content TEXT,
            reasoning TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            namespace TEXT DEFAULT 'cocktails',
            FOREIGN KEY (conversation_id) REFERENCES chat_history(id)
        );
        
        -- Entities table for ingredients, spirits, etc.
        CREATE TABLE IF NOT EXISTS memory_entities (
            id TEXT PRIMARY KEY,
            memory_id TEXT,
            entity_type TEXT,
            entity_value TEXT,
            confidence REAL DEFAULT 1.0,
            FOREIGN KEY (memory_id) REFERENCES long_term_memory(id)
        );
        
        -- Full-text search
        CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
            content,
            summary,
            entities
        );
        
        -- Indexes
        CREATE INDEX IF NOT EXISTS idx_memory_category ON long_term_memory(category, namespace);
        CREATE INDEX IF NOT EXISTS idx_memory_namespace ON long_term_memory(namespace);
        CREATE INDEX IF NOT EXISTS idx_entities_type ON memory_entities(entity_type, entity_value);
    """)
    
    print("Importing recipes...")
    imported = 0
    
    for recipe in recipes:
        try:
            import uuid
            
            chat_id = str(uuid.uuid4())
            memory_id = str(uuid.uuid4())
            
            # Format the recipe content
            memory_content = format_recipe_as_memory(recipe)
            user_input = f"Recipe for {recipe['name']}"
            
            # Extract entities (ingredients)
            entities = []
            for ing in recipe['ingredients']:
                if isinstance(ing, str) and ';' in ing:
                    _, ingredient_name = ing.split(';', 1)
                    entities.append(ingredient_name.strip())
            
            # Determine category based on content
            category = "cocktail_recipe"
            if recipe.get('history'):
                category = "cocktail_recipe_with_history"
            
            # Insert chat history
            cursor.execute("""
                INSERT INTO chat_history (id, user_input, ai_output, model, session_id, namespace, metadata)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (
                chat_id,
                user_input,
                memory_content,
                "recipe-import",
                f"recipe-{recipe['id']}",
                "cocktails",
                json.dumps({
                    "source": "scrape.db",
                    "original_id": recipe['id'],
                    "url": recipe.get('url', ''),
                    "glass": recipe.get('glass', ''),
                    "strength": recipe.get('strength', ''),
                    "taste": recipe.get('taste', '')
                })
            ))
            
            # Insert long-term memory
            cursor.execute("""
                INSERT INTO long_term_memory 
                (id, conversation_id, category, subcategory, importance_score, summary, searchable_content, namespace)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                memory_id,
                chat_id,
                category,
                recipe.get('taste', 'unknown'),
                0.9,  # High importance for recipe knowledge
                f"Recipe for {recipe['name']} cocktail",
                memory_content,
                "cocktails"
            ))
            
            # Insert entities (ingredients)
            for entity in entities:
                entity_id = str(uuid.uuid4())
                cursor.execute("""
                    INSERT INTO memory_entities (id, memory_id, entity_type, entity_value)
                    VALUES (?, ?, ?, ?)
                """, (entity_id, memory_id, "ingredient", entity))
            
            # Insert into FTS
            cursor.execute("""
                INSERT INTO memory_fts (content, summary, entities)
                VALUES (?, ?, ?)
            """, (memory_content, recipe['name'], ", ".join(entities)))
            
            imported += 1
            
            if imported % 100 == 0:
                print(f"  Imported {imported}/{len(recipes)}...")
                conn.commit()
                
        except Exception as e:
            print(f"  Error importing {recipe['name']}: {e}")
    
    conn.commit()
    conn.close()
    
    print(f"\n✅ Import complete!")
    print(f"  Imported: {imported} recipes")
    print(f"  Database: {MEMORI_DB_PATH}")
    
    return True

if __name__ == "__main__":
    import sys
    
    if not SCRAPE_DB_PATH.exists():
        print(f"ERROR: scrape.db not found at {SCRAPE_DB_PATH}")
        sys.exit(1)
    
    # Use simple import method (works without memorisdk API)
    import_to_memori_simple()
