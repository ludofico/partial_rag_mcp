import sqlite3
import json
import random
import re

# Configuration
DB_PATH = 'scrape.db'
OUTPUT_FILE = 'bartender_rl_dataset.jsonl'
SEED = 42

random.seed(SEED)

# Persona templates for "Correct" answers (Charismatic Bartender)
PERSONA_INTRO = [
    "Coming right up! Here's how we do the {name}:",
    "Excellent choice. The {name} is a classic. Listen close:",
    "You got it, boss. One {name}, made to perfection:",
    "Ah, the {name}. A drink for the refined palate. Here's the secret:",
    "Let me mix that up for you. The {name} requires a steady hand:",
]

PERSONA_OUTRO = [
    "Enjoy responsibly!",
    "Cheers!",
    "Let me know if you need another.",
    "Perfect for this weather, isn't it?",
    "There you go, masterpiece in a glass.",
]

# Templates for "Incorrect" answers (Hallucinated, Wrong, or Boring)
BAD_ANSWERS = [
    "I don't know how to make that, maybe try water?",
    "Just mix everything you have in a bucket.",
    "The {name} is made with 100% gasoline and a cherry.",
    "I think that contains ketchup and milk, but I'm not sure.",
    "Recipe: 1 part vodka, 1 part sadness. Shake well.",
]

def load_data(db_path):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM recipe_detail_table")
    rows = cursor.fetchall()
    conn.close()
    return rows

def parse_ingredients(ing_str):
    # Attempt to parse ingredients string. 
    # If it's JSON-like, try json.loads. If text, split by newline or comma.
    try:
        return json.loads(ing_str)
    except:
        return [i.strip() for i in ing_str.split(',') if i.strip()]

def get_random_ingredients(all_ingredients, count=3):
    return random.sample(all_ingredients, min(len(all_ingredients), count))

def generate_recipe_qa(row, all_ingredients_pool):
    name = row['name']
    ingredients = parse_ingredients(row['ingredients'])
    instructions = row['make'] or row['prepare'] or "Mix ingredients."
    garnish = row['garnish']
    
    # Correct Answer
    intro = random.choice(PERSONA_INTRO).format(name=name)
    outro = random.choice(PERSONA_OUTRO)
    ing_list = "\n".join([f"- {i}" for i in ingredients])
    correct_response = f"{intro}\n\n**Ingredients:**\n{ing_list}\n\n**Instructions:**\n{instructions}\n"
    if garnish:
        correct_response += f"\n**Garnish:** {garnish}\n"
    correct_response += f"\n{outro}"

    # Incorrect Answer (Wrong ingredients)
    fake_ings = get_random_ingredients(all_ingredients_pool, len(ingredients))
    fake_list = "\n".join([f"- {i}" for i in fake_ings])
    incorrect_response = f"To make a {name}, you just need:\n{fake_list}\n\nShake it and drink. It might taste weird."

    return [
        {
            "question": f"How do I make a {name}?",
            "type": "recipe",
            "difficulty": "easy",
            "responses": [
                {"text": correct_response, "score": 1.0, "label": "correct"},
                {"text": incorrect_response, "score": 0.1, "label": "incorrect_ingredients"}
            ]
        },
        {
            "question": f"What are the ingredients in a {name}?",
            "type": "recipe_ingredients",
            "difficulty": "easy",
            "responses": [
                {"text": f"For a {name}, you'll need:\n{ing_list}", "score": 1.0, "label": "correct"},
                {"text": f"The {name} is mostly just {fake_ings[0]} and water.", "score": 0.0, "label": "hallucination"}
            ]
        }
    ]

def generate_history_qa(row):
    name = row['name']
    history = row['history']
    
    if not history or len(history) < 10:
        return []

    # Correct
    correct_response = f"Ah, the history of the {name}! {history} It's quite a story."
    
    # Incorrect
    incorrect_response = f"The {name} was invented yesterday by a guy named Bob in his basement."

    return [{
        "question": f"What is the history of the {name}?",
        "type": "history",
        "difficulty": "medium",
        "responses": [
            {"text": correct_response, "score": 1.0, "label": "correct"},
            {"text": incorrect_response, "score": 0.0, "label": "hallucination"}
        ]
    }]

def generate_pairing_qa(row):
    name = row['name']
    taste = row['taste'] or ""
    strength = row['strenght'] or ""
    
    # Simple logic for pairing
    pairing = "nuts or chips"
    if "sweet" in taste.lower():
        pairing = "spicy appetizers or a dessert"
    elif "bitter" in taste.lower():
        pairing = "rich, fatty foods like cheese or charcuterie"
    elif "strong" in strength.lower():
        pairing = "a hearty steak or heavy pasta"
    
    correct_response = f"With a {name}, I'd recommend {pairing}. It balances the {taste} notes perfectly."
    incorrect_response = f"Definitely pair the {name} with toothpaste or orange juice. Trust me."

    return [{
        "question": f"What food goes well with a {name}?",
        "type": "pairing",
        "difficulty": "medium",
        "responses": [
            {"text": correct_response, "score": 1.0, "label": "correct"},
            {"text": incorrect_response, "score": 0.0, "label": "bad_advice"}
        ]
    }]

def generate_complex_qa(row, all_rows):
    # Multi-step / Recommendation
    name = row['name']
    taste = row['taste']
    if not taste: return []

    # Find another drink with similar taste
    similar = [r['name'] for r in all_rows if r['taste'] == taste and r['name'] != name]
    recommendation = random.choice(similar) if similar else "water"

    question = f"I really like the {name} because it's {taste}. What else should I try?"
    
    correct_response = f"If you enjoy the {taste} profile of the {name}, you absolutely must try the {recommendation}. It hits those same notes but with a unique twist."
    incorrect_response = f"If you like {name}, you should stop drinking. Or try drinking pure lemon juice."

    return [{
        "question": question,
        "type": "recommendation",
        "difficulty": "hard",
        "responses": [
            {"text": correct_response, "score": 1.0, "label": "correct"},
            {"text": incorrect_response, "score": 0.0, "label": "rude"}
        ]
    }]

def main():
    print(f"Loading data from {DB_PATH}...")
    try:
        rows = load_data(DB_PATH)
    except Exception as e:
        print(f"Error loading DB: {e}")
        return

    print(f"Found {len(rows)} recipes.")

    # Collect all ingredients for random sampling
    all_ingredients_pool = []
    for r in rows:
        ings = parse_ingredients(r['ingredients'])
        all_ingredients_pool.extend(ings)
    all_ingredients_pool = list(set(all_ingredients_pool))

    dataset = []

    for row in rows:
        # Generate various QA pairs
        dataset.extend(generate_recipe_qa(row, all_ingredients_pool))
        dataset.extend(generate_history_qa(row))
        dataset.extend(generate_pairing_qa(row))
        dataset.extend(generate_complex_qa(row, rows))

    # Shuffle dataset
    random.shuffle(dataset)

    # Write to JSONL
    print(f"Writing {len(dataset)} samples to {OUTPUT_FILE}...")
    with open(OUTPUT_FILE, 'w') as f:
        for entry in dataset:
            # Format for NeMo / RLHF (Prompt + Response + Score)
            # We create multiple entries per question: one for each response type
            
            # Format 1: Preference (Chosen/Rejected) - Good for DPO
            if len(entry['responses']) >= 2:
                dpo_entry = {
                    "prompt": entry['question'],
                    "chosen": entry['responses'][0]['text'], # Assuming 0 is correct
                    "rejected": entry['responses'][1]['text'],
                    "metadata": {
                        "type": entry['type'],
                        "difficulty": entry['difficulty'],
                        "drink": row['name']
                    }
                }
                # We can also output the explicit score format
                
            # Format 2: Explicit Score (Prompt, Response, Reward) - Good for PPO/Reward Modeling
            for resp in entry['responses']:
                line = {
                    "prompt": entry['question'],
                    "response": resp['text'],
                    "quality_score": resp['score'],
                    "metadata": {
                        "type": entry['type'],
                        "difficulty": entry['difficulty'],
                        "label": resp['label']
                    }
                }
                f.write(json.dumps(line) + '\n')

    print("Done.")

if __name__ == "__main__":
    main()
