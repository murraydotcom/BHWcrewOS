// Meals for the patient's nutrition plan, with amounts taken from the BHW Food Serving Guide.
//
// GUIDE holds the guide's own amounts, so a meal can say what it gives. Each entry is [serving size, amount] in the food's unit,
// and the tests check every number against the tables in nutrition-patient-plan-template.html.
// "deck" is the Macros manual's rule of thumb (FOOD-005): a deck-of-cards piece of meat, poultry or fish is about 20 g of protein.
// A food with no amount in the guide or the manuals (rice, bread, pasta, oils, nut butters) is named without a portion.
const deck = [3, 20];
export const GUIDE = Object.freeze({
  egg: { unit: "egg", protein: [2, 12], zinc: [1, 0.6], b12: [1, 0.5], vitd: [1, 44] },
  chicken: { unit: "oz", protein: [3, 26] },
  thigh: { unit: "oz", deck: true, protein: deck, iron: [3, 1.2], zinc: [3, 2.4] },
  turkeyg: { unit: "oz", protein: [3, 22] },
  turkeyb: { unit: "oz", deck: true, protein: deck },
  salmon: { unit: "oz", protein: [3, 22], magnesium: [3, 25], b12: [3, 2.6], omega: [3, 1.7] },
  salmoncan: { unit: "oz", protein: [3, 22], b12: [3, 2.6], calcium: [3, 180] },
  sardine: { unit: "oz", deck: true, protein: deck, iron: [3, 2], b12: [3, 7], calcium: [3, 325], omega: [3, 1.2] },
  tuna: { unit: "oz", deck: true, protein: deck, b12: [3, 2.5], vitd: [3, 40], omega: [3, 0.2] },
  trout: { unit: "oz", deck: true, protein: deck, vitd: [3, 645], omega: [3, 0.9] },
  cod: { unit: "oz", deck: true, protein: deck },
  shrimp: { unit: "oz", protein: [3, 20], omega: [3, 0.2] },
  beef: { unit: "oz", deck: true, protein: deck, iron: [3, 2.5], zinc: [3, 4] },
  pork: { unit: "oz", deck: true, protein: deck },
  greekyog: { unit: "oz", protein: [6, 17] },
  yogurt: { unit: "oz", calcium: [8, 415], zinc: [8, 1.7], b12: [6, 1] },
  cottage: { unit: "cup", protein: [0.5, 13] },
  milk1: { unit: "cup", calcium: [1, 300], b12: [1, 1.2], vitd: [1, 110] },
  soymilk: { unit: "cup", calcium: [1, 300], vitd: [1, 110] },
  tofu: { unit: "cup", protein: [0.5, 15], iron: [0.5, 3], calcium: [0.5, 250] },
  lentils: { unit: "cup", protein: [0.5, 9], fiber: [0.5, 8], iron: [0.5, 3], folate: [0.5, 180] },
  kidneybeans: { unit: "cup", fiber: [0.5, 6], iron: [0.5, 2], folate: [0.5, 46] },
  blackbeans: { unit: "cup", magnesium: [0.5, 60] },
  whitebeans: { unit: "cup", iron: [0.5, 4] },
  chickpeas: { unit: "cup", zinc: [0.5, 1.3] },
  bep: { unit: "cup", folate: [0.5, 105] },
  spinach: { unit: "cup", iron: [0.5, 3], magnesium: [0.5, 80], folate: [0.5, 130] },
  collards: { unit: "cup", calcium: [0.5, 135] },
  broccoli: { unit: "cup", fiber: [0.5, 2.5], folate: [0.5, 52], vitc: [0.5, 50] },
  romaine: { unit: "cup", folate: [1, 64] },
  kiwi: { unit: "kiwi", fiber: [2, 4], vitc: [1, 64] },
  raspberries: { unit: "cup", fiber: [0.5, 4] },
  strawberries: { unit: "cup", vitc: [1, 90] },
  blueberries: { unit: "cup", quercetin: [1, 10] },
  apple: { unit: "apple", quercetin: [1, 8] },
  banana: { unit: "banana", fiber: [1, 2.5] },
  prunes: { unit: "prune", fiber: [4, 3] },
  potato: { unit: "potato", fiber: [1, 3] },
  avocado: { unit: "half", magnesium: [1, 30] },
  almonds: { unit: "oz", protein: [1, 6], magnesium: [1, 80], calcium: [1, 75] },
  pumpkinseeds: { unit: "oz", protein: [1, 8], iron: [1, 2.5], magnesium: [1, 150], zinc: [1, 2.2] },
  chia: { unit: "Tbsp", fiber: [1, 4], magnesium: [1, 40], calcium: [1, 75] },
  flax: { unit: "Tbsp", fiber: [1, 2] },
});
export const NUTRIENTS = Object.freeze(["protein", "fiber", "iron", "magnesium", "zinc", "b12", "folate", "vitc", "vitd", "calcium", "omega", "quercetin"]);

// Which of the kidney book's three potassium-rich groups (KID-017) a food belongs to.
const GROUP = { legume: "lentils kidneybeans blackbeans whitebeans chickpeas bep hummus edamame", fruit: "kiwi raspberries strawberries blueberries apple applesauce banana prunes peach pineapple grapes avocado plantain", dairy: "greekyog yogurt cottage milk1" };
export const potassiumGroups = (foods) => Object.keys(GROUP).filter((g) => GROUP[g].split(" ").some((f) => foods.includes(f)));

const words = (s) => s.split(" ").filter(Boolean);
// Each item is [what the patient reads, food, amount in the guide's unit]. No amount means the guide has none.
const meal = (id, slots, name, items, minutes, tags, avoid) => {
  const n = Object.fromEntries(NUTRIENTS.map((k) => [k, 0])), from = { protein: [], fiber: [] };
  for (const [, food, qty] of items) {
    if (!qty || !GUIDE[food]) continue;
    for (const k of NUTRIENTS) if (GUIDE[food][k]) { const [serving, amount] = GUIDE[food][k]; n[k] += (qty / serving) * amount; if (from[k]) from[k].push(food); }
  }
  for (const k of NUTRIENTS) n[k] = +n[k].toFixed(1);
  return Object.freeze({ id, slots: slots.split(""), name, items: items.map(([text]) => text), foods: items.map(([, food]) => food), minutes, tags: words(tags), avoid: words(avoid), n, from, groups: potassiumGroups(items.map(([, food]) => food)) });
};

const OIL = ["olive oil", "oliveoil"], RICE = ["cooked rice", "rice"], BROWN = ["brown rice", "brownrice"], WW = ["whole-grain toast", "wwbread"], SPINACH = ["½ cup cooked spinach", "spinach", 0.5], EGGS = ["2 eggs", "egg", 2];
const CHICKEN = ["3 oz baked chicken breast", "chicken", 3], TURKEY = ["3 oz ground turkey", "turkeyg", 3], PEPPER = ["cooked red pepper", "redpepper"], CABBAGE = ["cooked cabbage", "cabbage"], CARROTS = ["soft-cooked carrots", "carrots"], TOFU = ["½ cup firm tofu", "tofu", 0.5];

export const MEALS = Object.freeze([
  // breakfast
  meal("eggs_greens", "B", "Eggs with soft greens and toast", [EGGS, SPINACH, OIL, WW], 10, "warm mixed budget american mediterranean", "animal egg gluten wheat"),
  meal("eggs_plain", "B", "Soft scrambled eggs, toast and applesauce", [EGGS, ["toast", "whitebread"], ["unsweetened applesauce", "applesauce"]], 10, "warm soft plain budget american", "animal egg gluten wheat"),
  meal("yogurt_bowl", "BS", "Greek yogurt bowl with berries and pumpkin seeds", [["6 oz plain Greek yogurt", "greekyog", 6], ["½ cup blueberries", "blueberries", 0.5], ["½ oz pumpkin seeds (about 2 Tbsp)", "pumpkinseeds", 0.5]], 5, "cold assembly crunchy american mediterranean", "animal dairy milk seed"),
  meal("turkey_hash", "BD", "Turkey and sweet potato hash", [TURKEY, ["cooked sweet potato", "sweetpotato"], PEPPER, OIL], 15, "warm mixed freezer southern american", "animal meat nightshade poultry"),
  meal("oats_pb", "B", "Oatmeal with peanut butter and banana", [["oatmeal", "oats"], ["peanut butter", "pb"], ["½ small banana", "banana", 0.5], ["1 Tbsp ground flaxseed", "flax", 1]], 7, "warm soft budget american", "legume oat peanut seed"),
  meal("oats_seeds", "B", "Oatmeal with pumpkin seeds and berries", [["oatmeal", "oats"], ["1 oz pumpkin seeds (about ¼ cup)", "pumpkinseeds", 1], ["½ cup raspberries", "raspberries", 0.5]], 7, "warm american budget", "oat seed"),
  meal("tofu_scramble", "BD", "Tofu scramble with zucchini and warm tortillas", [TOFU, ["cooked zucchini", "zucchini"], ["red pepper", "redpepper"], ["corn tortillas", "corntort"], OIL], 12, "warm mixed budget latin american", "corn nightshade soy"),
  meal("grits_eggs", "B", "Grits with eggs and sautéed peppers", [["cooked grits", "grits"], EGGS, PEPPER, OIL], 15, "warm soft budget southern", "animal corn egg nightshade"),
  meal("salmon_patty", "BLD", "Salmon patties with grits and peaches", [["3 oz canned salmon", "salmoncan", 3], ["egg to bind", "egg"], ["cooked grits", "grits"], ["peaches", "peach"], OIL], 20, "warm soft smelly budget southern", "animal corn egg fish"),
  meal("cream_rice", "B", "Cream of rice with almond butter and strawberries", [["cream of rice", "creamrice"], ["almond butter", "almondbutter"], ["½ cup strawberries", "strawberries", 0.5]], 7, "warm soft american", "rice strawberry treenut"),
  meal("egg_pepper_toast", "B", "Eggs and red pepper on toast", [EGGS, PEPPER, ["white or sourdough toast", "whitebread"], OIL], 10, "warm american", "animal egg gluten nightshade wheat"),
  meal("cottage_fruit", "BS", "Cottage cheese with pineapple and walnuts", [["½ cup cottage cheese", "cottage", 0.5], ["pineapple", "pineapple"], ["walnuts", "walnuts"]], 4, "cold assembly american", "animal dairy milk pineapple treenut"),
  meal("pbtoast_egg", "B", "Peanut butter toast with a boiled egg", [WW, ["peanut butter", "pb"], ["1 boiled egg", "egg", 1]], 5, "assembly budget american", "animal egg gluten legume peanut wheat"),
  meal("soy_smoothie", "BS", "Berry soy smoothie", [["1 cup fortified soy milk", "soymilk", 1], ["1 cup frozen strawberries", "strawberries", 1], ["almond butter", "almondbutter"], ["1 Tbsp ground flaxseed", "flax", 1]], 5, "cold soft assembly american", "seed soy strawberry treenut"),
  meal("plantain_eggs", "BL", "Eggs with plantain and soft cabbage", [EGGS, ["cooked plantain", "plantain"], CABBAGE, OIL], 15, "warm caribbean westafrican latin budget", "animal cruciferous egg"),
  meal("upma", "BL", "Semolina upma with peas and carrots", [["cooked semolina", "farina"], ["green peas", "peas"], ["carrots", "carrots"], ["oil with mustard seed and curry leaf", "oliveoil"]], 15, "warm soft budget southasian", "gluten legume wheat"),
  meal("chapati_egg", "BL", "Chapati roll with egg and peppers", [["whole-wheat chapati", "chapati"], EGGS, ["red pepper", "redpepper"], ["a little oil", "oliveoil"]], 10, "warm budget southasian", "animal egg gluten nightshade wheat"),
  meal("chapati_tofu", "BLD", "Chapati roll with spiced tofu and peppers", [["whole-wheat chapati", "chapati"], ["½ cup firm tofu, crumbled", "tofu", 0.5], PEPPER, ["a little oil with cumin and turmeric", "oliveoil"]], 12, "warm budget southasian", "gluten nightshade soy wheat"),
  // lunch and dinner
  meal("chicken_rice", "LD", "Chicken, rice and soft carrots", [CHICKEN, RICE, CARROTS, OIL], 15, "warm soft plain freezer budget american", "animal meat poultry rice"),
  meal("lentil_soup", "LD", "Lentil soup with spinach and lemon", [["½ cup cooked lentils", "lentils", 0.5], SPINACH, ["carrots", "carrots"], OIL, ["lemon juice", "lemon"]], 20, "warm soft mixed budget freezer mediterranean southasian", "citrus legume"),
  meal("tuna_beans", "L", "Tuna and white bean salad", [["3 oz light tuna, drained", "tuna", 3], ["½ cup white beans, rinsed", "whitebeans", 0.5], ["1 cup romaine", "romaine", 1], OIL, ["lemon juice", "lemon"]], 8, "cold assembly crunchy smelly budget mediterranean", "animal citrus fish legume raw"),
  meal("turkey_sandwich", "L", "Roast turkey sandwich with fruit", [["3 oz home-roasted turkey breast", "turkeyb", 3], ["whole-grain bread", "wwbread"], ["lettuce", "romaine"], ["1 medium apple", "apple", 1]], 6, "cold assembly crunchy budget american", "animal gluten meat poultry raw wheat"),
  meal("bep_collards", "LD", "Black-eyed peas, collards and rice", [["½ cup black-eyed peas", "bep", 0.5], ["½ cup cooked collards", "collards", 0.5], BROWN, OIL], 20, "warm mixed budget freezer southern westafrican", "legume rice"),
  meal("chicken_collards", "LD", "Baked chicken, collards and sweet potato", [["3 oz baked chicken thigh, no skin", "thigh", 3], ["½ cup cooked collards", "collards", 0.5], ["baked sweet potato", "sweetpotato"], OIL], 35, "warm freezer budget southern", "animal meat poultry"),
  meal("salmon_quinoa", "LD", "Salmon, quinoa and green beans", [["3 oz baked salmon", "salmon", 3], ["cooked quinoa", "quinoa"], ["green beans", "greenbeans"], OIL], 20, "warm smelly mediterranean american", "animal fish"),
  meal("salmon_rice", "LD", "Salmon with rice and soft green beans", [["3 oz baked salmon", "salmon", 3], RICE, ["soft-cooked green beans", "greenbeans"], OIL], 20, "warm soft smelly american eastasian", "animal fish rice"),
  meal("red_beans_rice", "LD", "Red beans and rice with turkey", [["½ cup kidney beans", "kidneybeans", 0.5], RICE, TURKEY, ["red pepper", "redpepper"], OIL], 25, "warm mixed budget freezer southern caribbean", "animal legume meat nightshade poultry rice"),
  meal("cod_cabbage", "LD", "Baked cod, rice, cabbage and red pepper", [["3 oz baked cod", "cod", 3], RICE, CABBAGE, ["red pepper", "redpepper"], OIL], 20, "warm soft smelly caribbean southern", "animal cruciferous fish nightshade rice"),
  meal("jollof", "LD", "Jollof-style rice with chicken", [["3 oz chicken thigh, no skin", "thigh", 3], RICE, ["tomatoes", "tomcan"], ["red pepper", "redpepper"], ["onion", "onion"], ["a little oil", "oliveoil"]], 35, "warm mixed spicy freezer westafrican", "animal meat nightshade onion poultry rice tomato"),
  meal("shrimp_okra", "LD", "Shrimp and okra stew over rice", [["3 oz shrimp", "shrimp", 3], ["okra", "okra"], ["tomatoes", "tomcan"], RICE, ["a little oil", "oliveoil"]], 20, "warm mixed smelly southern westafrican caribbean", "animal nightshade rice shellfish tomato"),
  meal("beef_broccoli", "LD", "Beef and broccoli with rice", [["3 oz lean sirloin", "beef", 3], ["½ cup cooked broccoli", "broccoli", 0.5], RICE, ["a little oil", "oliveoil"]], 15, "warm mixed smelly eastasian american", "animal beef cruciferous meat redmeat rice"),
  meal("beef_potato", "LD", "Lean beef, potatoes and green beans", [["3 oz lean sirloin, cut small", "beef", 3], ["1 small boiled potato", "potato", 1], ["green beans", "greenbeans"], OIL], 25, "warm plain american southern", "animal beef meat nightshade redmeat"),
  meal("turkey_chili", "LD", "Turkey and black bean chili", [TURKEY, ["½ cup black beans", "blackbeans", 0.5], ["tomatoes", "tomcan"], ["onion", "onion"], ["a little oil", "oliveoil"]], 25, "warm mixed spicy budget freezer latin american", "animal legume meat nightshade onion poultry tomato"),
  meal("chickpea_curry", "LD", "Chickpea and spinach curry with rice", [["½ cup chickpeas", "chickpeas", 0.5], SPINACH, ["tomatoes", "tomcan"], ["a little coconut milk", "coconutmilk"], RICE], 20, "warm mixed spicy budget freezer southasian", "coconut legume nightshade rice tomato"),
  meal("dal_small", "LD", "Small bowl of dal with rice and cabbage", [["½ cup cooked dal", "lentils", 0.5], RICE, ["cabbage, cooked with cumin", "cabbage"], ["a little oil", "oliveoil"]], 25, "warm soft mixed budget freezer southasian", "cruciferous legume rice"),
  meal("chapati_cauli", "LD", "Chapati with cauliflower and egg bhurji", [["whole-wheat chapati", "chapati"], EGGS, ["cooked cauliflower", "cauliflower"], ["a little oil", "oliveoil"]], 25, "warm mixed budget southasian", "animal cruciferous egg gluten wheat"),
  meal("tofu_rice", "LD", "Tofu, cabbage and red pepper with rice", [TOFU, CABBAGE, ["red pepper", "redpepper"], RICE, ["a little oil", "oliveoil"]], 15, "warm mixed budget eastasian", "cruciferous nightshade rice soy"),
  meal("tofu_broccoli", "LD", "Tofu and broccoli stir-fry with rice", [TOFU, ["½ cup cooked broccoli", "broccoli", 0.5], ["red pepper", "redpepper"], BROWN, ["a little oil", "oliveoil"]], 15, "warm mixed smelly budget eastasian", "cruciferous nightshade rice soy"),
  meal("chicken_bulgur", "LD", "Chicken plate with bulgur, cucumber and hummus", [["3 oz chicken", "chicken", 3], ["cooked bulgur", "bulgur"], ["cucumber", "cucumber"], ["hummus", "hummus"], OIL], 10, "cold assembly crunchy mediterranean", "animal garlic gluten legume meat poultry raw sesame wheat"),
  meal("pasta_turkey", "LD", "Pasta with turkey meat sauce and zucchini", [["cooked whole-grain pasta", "wwpasta"], TURKEY, ["tomatoes", "tomcan"], ["zucchini", "zucchini"], OIL], 20, "warm mixed budget freezer mediterranean american", "animal gluten meat nightshade poultry tomato wheat"),
  meal("pepper_pasta", "LD", "Olive oil pasta with chicken and peppers", [["cooked pasta", "pasta"], ["3 oz chicken", "chicken", 3], PEPPER, ["green beans", "greenbeans"], OIL], 15, "warm mixed mediterranean american", "animal gluten meat nightshade poultry wheat"),
  meal("tofu_pasta", "LD", "Olive oil pasta with tofu, peppers and green beans", [["cooked pasta", "pasta"], TOFU, PEPPER, ["green beans", "greenbeans"], OIL], 15, "warm mixed budget mediterranean american", "gluten nightshade soy wheat"),
  meal("chicken_soup", "LD", "Soft chicken and rice soup", [["3 oz shredded chicken", "chicken", 3], RICE, CARROTS, ["low-sodium broth", "broth"], OIL], 15, "warm soft plain budget freezer american southern", "animal meat poultry rice"),
  meal("chicken_tacos", "LD", "Chicken tacos with avocado", [["3 oz shredded chicken", "chicken", 3], ["corn tortillas", "corntort"], ["½ medium avocado", "avocado", 1], ["soft-cooked cabbage", "cabbage"]], 8, "assembly latin budget", "animal avocado corn cruciferous meat poultry"),
  meal("bean_tacos", "LD", "Black bean tacos with cabbage and avocado", [["½ cup black beans", "blackbeans", 0.5], ["corn tortillas", "corntort"], ["soft-cooked cabbage", "cabbage"], ["½ medium avocado", "avocado", 1]], 10, "assembly mixed latin budget", "avocado corn cruciferous legume"),
  meal("sardine_toast", "L", "Sardine toast with tomato", [["1 can sardines (about 3 oz), drained", "sardine", 3], WW, ["sliced tomato", "tomato"]], 5, "assembly smelly budget mediterranean caribbean", "animal fish gluten nightshade raw tomato wheat"),
  meal("egg_fried_rice", "LD", "Egg fried rice with peas and carrots", [EGGS, RICE, ["peas", "peas"], ["carrots", "carrots"], ["a little oil", "oliveoil"]], 10, "warm soft mixed budget eastasian", "animal egg legume rice"),
  meal("trout_potato", "LD", "Trout, potatoes and green beans", [["3 oz baked trout", "trout", 3], ["1 small boiled potato", "potato", 1], ["green beans", "greenbeans"], OIL], 25, "warm smelly american", "animal fish nightshade"),
  meal("pork_cabbage", "LD", "Pork tenderloin, cabbage and sweet potato", [["3 oz pork tenderloin", "pork", 3], CABBAGE, ["baked sweet potato", "sweetpotato"], OIL], 25, "warm southern american", "animal cruciferous meat pork redmeat"),
  meal("turkey_patty_rice", "LD", "Turkey patty, rice and cucumber", [["3 oz turkey patty", "turkeyg", 3], RICE, ["cucumber", "cucumber"], OIL], 15, "warm budget american", "animal meat poultry raw rice"),
  meal("butternut_soup", "LD", "Butternut and white bean soup with toast", [["cooked butternut squash", "butternut"], ["½ cup white beans", "whitebeans", 0.5], OIL, WW], 20, "warm soft budget freezer american mediterranean", "gluten legume wheat"),
  // snacks
  meal("yogurt_berries", "S", "Greek yogurt with strawberries", [["3 oz plain Greek yogurt", "greekyog", 3], ["½ cup strawberries", "strawberries", 0.5]], 2, "cold soft assembly american", "animal dairy milk strawberry"),
  meal("apple_pb", "S", "Apple with peanut butter", [["1 medium apple", "apple", 1], ["peanut butter", "pb"]], 2, "assembly crunchy budget american", "legume peanut"),
  meal("banana_pb", "S", "Banana with peanut butter", [["1 small banana", "banana", 1], ["peanut butter", "pb"]], 1, "assembly soft budget american", "legume peanut"),
  meal("egg_crackers", "S", "Boiled egg and whole-grain crackers", [["1 boiled egg", "egg", 1], ["whole-grain crackers", "crackers"]], 2, "assembly budget american", "animal egg gluten wheat"),
  meal("kiwi_seeds", "S", "Two kiwis and pumpkin seeds", [["2 green kiwis", "kiwi", 2], ["1 oz pumpkin seeds (about ¼ cup)", "pumpkinseeds", 1]], 3, "assembly crunchy american", "kiwi seed"),
  meal("almond_grapes", "S", "Almonds and grapes", [["1 oz almonds (about 23)", "almonds", 1], ["grapes", "grapes"]], 1, "assembly crunchy american", "treenut"),
  meal("hummus_carrots", "S", "Hummus with carrots", [["hummus", "hummus"], ["carrot sticks", "carrotsraw"]], 2, "assembly crunchy budget mediterranean", "garlic legume raw sesame"),
  meal("chia_pudding", "SB", "Chia pudding with raspberries", [["1 cup fortified soy milk", "soymilk", 1], ["1 Tbsp chia seeds", "chia", 1], ["½ cup raspberries", "raspberries", 0.5]], 5, "cold soft mixed american", "seed soy"),
  meal("ricecake_almond", "S", "Rice cakes with almond butter", [["plain rice cakes", "ricecake"], ["almond butter", "almondbutter"]], 2, "assembly crunchy american", "rice treenut"),
  meal("soft_smoothie", "SB", "Peanut butter banana smoothie", [["3 oz plain Greek yogurt", "greekyog", 3], ["½ cup milk", "milk1", 0.5], ["½ small banana", "banana", 0.5], ["peanut butter", "pb"]], 4, "cold soft assembly budget american", "animal dairy legume milk peanut"),
  meal("tuna_crackers", "S", "Tuna with whole-grain crackers", [["1½ oz light tuna", "tuna", 1.5], ["whole-grain crackers", "crackers"]], 3, "assembly smelly budget american", "animal fish gluten wheat"),
  meal("berries_popcorn", "S", "Blueberries and unsalted popcorn", [["½ cup blueberries", "blueberries", 0.5], ["air-popped popcorn, no salt", "popcorn"]], 4, "assembly crunchy budget american", "corn"),
  meal("strawberry_ricecake", "S", "Strawberries and plain rice cakes", [["½ cup strawberries", "strawberries", 0.5], ["plain rice cakes, no salt", "ricecake"]], 2, "assembly crunchy budget american", "rice strawberry"),
  meal("applesauce_toast", "S", "Applesauce and toast with olive oil", [["unsweetened applesauce", "applesauce"], ["toast", "whitebread"], OIL], 3, "soft plain budget american", "gluten wheat"),
  meal("prunes_walnuts", "S", "Prunes and walnuts", [["4 prunes", "prunes", 4], ["walnuts", "walnuts"]], 1, "assembly budget american", "treenut"),
  meal("peach_cottage", "S", "Cottage cheese with peaches", [["½ cup cottage cheese", "cottage", 0.5], ["peaches", "peach"]], 2, "cold soft assembly budget american", "animal dairy milk"),
  meal("raita", "S", "Small bowl of yogurt with cucumber", [["4 oz plain yogurt", "yogurt", 4], ["cucumber", "cucumber"]], 4, "cold soft assembly budget southasian", "animal dairy milk raw"),
  meal("egg_cucumber", "S", "Boiled egg with cucumber", [["1 boiled egg", "egg", 1], ["sliced cucumber", "cucumber"]], 2, "cold assembly budget southasian american", "animal egg raw"),
  meal("spiced_tofu", "S", "Warm spiced tofu bites", [["¼ cup firm tofu, cubed", "tofu", 0.25], ["a little oil with cumin", "oliveoil"]], 6, "warm budget southasian eastasian", "soy"),
]);
