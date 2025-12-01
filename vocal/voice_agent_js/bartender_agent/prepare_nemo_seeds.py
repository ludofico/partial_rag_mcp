import sqlite3
import json

DB_PATH = 'scrape.db'
OUTPUT_FILE = 'nemo_seeds.jsonl'

def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    
    # Select relevant columns
    cursor.execute("SELECT name, ingredients, make, history, taste, glass FROM recipe_detail_table")
    rows = cursor.fetchall()
    
    print(f"Exporting {len(rows)} recipes to {OUTPUT_FILE}...")
    
    with open(OUTPUT_FILE, 'w') as f:
        for row in rows:
            # Clean up data
            item = {
                "name": row['name'],
                "ingredients": row['ingredients'],
                "make": row['make'] or "Mix ingredients.",
                "history": row['history'] or "Unknown history.",
                "taste": row['taste'] or "Balanced",
                "glass": row['glass'] or "Glass"
            }
            f.write(json.dumps(item) + '\n')
            
    conn.close()
    print("Done.")

if __name__ == "__main__":
    main()
