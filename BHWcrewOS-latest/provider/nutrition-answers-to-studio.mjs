// Turns the answers a patient (or staff) saved on the nutrition questionnaire into the Nutrition Plan Studio's own questions.
// The two forms ask many of the same things in different words and with different choices. An answer with no matching choice
// here is never dropped quietly: it goes on a list for staff, next to the answers.
const arr = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]);
const uniq = (list) => [...new Set(list.filter(Boolean))];
// Patients type these words and the studio page shows them, so characters that could be read as page code are taken out here.
export const cleanText = (v, max = 1500) => String(v ?? "").replace(/</g, " less than ").replace(/>/g, " more than ").replace(/["`]/g, "'").replace(/\\/g, "/").replace(/\s+/g, " ").trim().slice(0, max);
const lower1 = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const NO_ANSWER = new Set(["unknown", "unsure", "declined", "prefer_not_to_answer"]);
const isYes = (v) => v === true || v === "yes", isNo = (v) => v === false || v === "no";
const present = (v) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length) && !(typeof v === "object" && !Array.isArray(v) && !Object.values(v).some(present));

// How often: the questionnaire's scale, from least to most.
const OFTEN = ["never_rarely", "one_two_week", "three_four_week", "most_days", "daily", "multiple_daily"];
const weekly = (v) => OFTEN.indexOf(v) >= 1;
const scale = (...labels) => Object.fromEntries(OFTEN.map((k, i) => [k, labels[i]]));

// Studio questions the patient's questionnaire doesn't ask. Staff can ask these in the studio.
export const NOT_ASKED = Object.freeze(["goals.success_measure", "goals.desired_timeframe", "goals.confidence", "intake.recall24h", "physiology.screen", "energy.daily_pattern", "energy.meal_relationship", "energy.exertion_recovery", "energy.rest_response", "glucose.symptoms", "glucose.timing", "glucose.relief", "glucose.measured", "immune.infection_history", "immune.healing", "immune.symptom_triggers", "nutrient.manifestations", "nutrient.symptom_details", "assimilation.history", "assimilation.restrictions", "assimilation.support", "rhythm.sleep_schedule", "rhythm.sleep_quality", "rhythm.temperature", "rhythm.reproductive", "medications.reconcile", "supplements.other", "medications.food_relationship", "function.activity", "function.limitations", "function.recovery_needs"]);

// One choice in, one choice out. A value listed as [choice, true] is the closest match and not an exact one.
export const PICK = Object.freeze({
  "weight.current_preference": ["weight.preferred_direction", { restore: "Restore strength & healthy weight", maintain: "Keep weight stable & feel better", recompose: ["Build lean muscle", true], gradual_fat_loss: "Gradual, sustainable fat loss", build_muscle: "Build lean muscle", not_weight_focused: ["Keep weight stable & feel better", true], unsure: "Unsure — want clinician guidance" }],
  "appetite.level": ["appetite.two_weeks", { very_poor: "Reduced / Low appetite", poor: "Reduced / Low appetite", variable: "Fluctuates day to day", good: "Normal / Typical", very_good: "Normal / Typical", high: "Increased / Frequent hunger" }],
  "appetite.meal_completion": ["appetite.meal_completion", { none_to_quarter: "Less than half (<50%)", quarter_to_half: "Less than half (<50%)", half_to_three_quarters: "About half (50%)", most_or_all: "Almost all (75–100%)" }],
  "appetite.early_satiety": ["appetite.early_satiety", { yes: ["Frequently (Early satiety)", true], no: "No" }],
  "meals.skipping": ["meals.skip_frequency", scale("Rarely / Never", "1–2 days/week", "3–5 days/week", ["Almost daily", true], "Almost daily", "Almost daily")],
  "meals.long_gaps": ["meals.long_fasts_6h", scale("Rarely / Never", "1–2 days/week", "3–5 days/week", ["3–5 days/week", true], "Daily", "Daily")],
  "plants.vegetables": ["plants.veg_servings", { none: "0–1 servings", lt_one: "0–1 servings", one_two: ["0–1 servings", true], three_four: ["2–3 servings", true], five_plus: "4+ servings" }],
  "plants.fruit": ["plants.fruit_servings", { none: "0 servings", lt_one: ["0 servings", true], one_two: "1–2 servings", three_plus: "3+ servings" }],
  "plants.diversity": ["plants.weekly_diversity", { lt_five: "Fewer than 10", five_ten: "Fewer than 10", eleven_twenty: "10–19", twenty_one_thirty: "20–29", gt_thirty: "30 or more" }],
  "carbs.refined_starch": ["carbs.refined_frequency", scale("Rarely / <1x/week", "2–4x/week", "2–4x/week", ["Daily", true], "Daily", "Multiple times daily")],
  "carbs.quality_balance": ["carbs.grain_profile", { mostly_refined: "Mostly refined / white grains", mixed: "About half whole, half refined", mostly_whole: "Mostly whole / minimally processed", rarely_eats: "Rarely eat grains" }],
  "fats.fried": ["fats.fried_frequency", scale("Rarely / Never", "1–2x/week", "3+ times/week", "3+ times/week", "3+ times/week", "3+ times/week")],
  "fats.processed_meat": ["fats.processed_meat_freq", scale("Rarely / Never", "1–2x/week", "3+ times/week", "3+ times/week", "3+ times/week", "3+ times/week")],
  "snacks.frequency": ["snacks.frequency", scale("Rarely / Never", ["Rarely / Never", true], ["Rarely / Never", true], ["1x/day", true], "1x/day", "2+ times/day")],
  "sweets.frequency": ["sweets.frequency", scale("Rarely / <1x/week", "1–3x/week", ["4–6x/week", true], "4–6x/week", "Daily", "Daily")],
  "upf.frequency": ["processed.packaged_fast_food", scale("Rarely / <1x/week", "1–2x/week", "3–5x/week", "3–5x/week", "Daily", "Daily")],
  "sdoh.food_security_worry": ["access.food_worry_12mo", { never: "Never true", sometimes: "Sometimes true", often: "Often true" }],
  "sdoh.food_security_last": ["access.food_ran_out_12mo", { never: "Never true", sometimes: "Sometimes true", often: "Often true" }],
  "sdoh.food_48h": ["access.enough_48h", { yes: "Yes", no: "No — need immediate food support" }],
  "sdoh.grocery_access": ["access.grocery_ease", { easy: "Very easy", somewhat_difficult: ["Somewhat easy", true], very_difficult: "Difficult", dependent: ["Difficult", true], delivery_only: ["Difficult", true] }],
  "sdoh.transport": ["access.transportation", { reliable: "Reliable personal car / transit", sometimes_difficult: "Limited / Depends on others", often_difficult: "Limited / Depends on others", dependent_on_other: "Limited / Depends on others", delivery_only: "Rely on delivery" }],
  "sdoh.budget": ["access.budget_tier", { comfortable: "Flexible", sometimes_tight: "Moderate — mindful of cost", often_tight: "Tight — need budget-friendly staples", choose_between_needs: "Tight — need budget-friendly staples" }],
  "sdoh.navigation_consent": ["access.want_resource_help", { yes: "Yes — please share resources", no: "No" }],
  "practical.cooking_confidence": ["prep.comfort_level", { does_not_cook: "Beginner / Prefer minimal cooking", needs_help: "Beginner / Prefer minimal cooking", basic: "Comfortable with simple recipes", simple_meals: "Comfortable with simple recipes", recipe_confident: "Very comfortable", advanced: "Very comfortable" }],
  "practical.cooking_time": ["prep.dinner_time_minutes", { lt_10: "Under 15 minutes", ten_twenty: ["15–30 minutes", true], twenty_forty: ["15–30 minutes", true], gt_40: "30–45+ minutes", none: ["Under 15 minutes", true] }],
});

// Several choices in, several out. A choice missing here goes on the staff list.
const MIDDLE = "Certain textures / Mushy or mixed foods";
export const MANY = Object.freeze({
  "goals.primary": ["goals.primary", { improve_energy: "Improve Energy", improve_strength_function: "Muscle Strength / Preservation", protect_muscle: "Muscle Strength / Preservation", reduce_body_fat: "Weight / Fat Loss", improve_glucose: "Glucose Stability", improve_gi_tolerance: "Digestive Comfort" }],
  "weight.function": ["weight.function_changes", { weaker: "Less physical strength", muscle_loss: "Less physical strength", less_endurance: "Tire faster with daily tasks", harder_daily_tasks: "Tire faster with daily tasks", more_fatigue: "Tire faster with daily tasks", clothes_looser: "Clothes fitting looser", clothes_tighter: "Clothes fitting tighter", no_change: "No functional changes", unknown: "Unsure" }],
  "appetite.barriers": ["appetite.eating_barriers", { nausea: "Nausea", bloating: "Bloating / Gas", reflux: "Reflux / Heartburn", chewing: "Dental / Chewing discomfort", dental: "Dental / Chewing discomfort", fatigue: "Fatigue / Too tired to eat", none: "None of these" }],
  "meals.occasions": ["meals.eating_times", { breakfast: "Breakfast", morning_snack: "Mid-morning snack", lunch: "Lunch", afternoon_snack: "Afternoon snack", dinner: "Dinner", evening_snack: "Evening snack" }],
  "meals.which_skipped": ["meals.skipped_which", { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", none: "None" }],
  "meals.schedule_context": ["meals.timing_factors", { day_shift: "Work / Shift schedule", night_shift: "Work / Shift schedule", changing_shifts: "Work / Shift schedule", caregiving: "Caregiving", intentional_fasting: "Intentional fasting" }],
  "protein.barriers": ["protein.barriers", { cost: "Cost / Budget", cooking: "Prep time", time: "Prep time", appetite: "Low appetite / Fullness", early_satiety: "Low appetite / Fullness", gi_tolerance: "Digestive heaviness", taste: "Taste / Texture aversion", texture: "Taste / Texture aversion", dietary_preference: "Dietary restriction", none: "Nothing — easy to include" }],
  "plants.barriers": ["plants.barriers", { gi_symptoms: "Bloating / Gas", spoils: "Spoilage / Waste", prep_time: "Prep / Chopping time", cooking_skill: "Prep / Chopping time", cost: "Cost", texture: "Sensory texture", none: "None" }],
  "carbs.foods_regular": ["carbs.regular_foods", { oats: "Oats", white_rice: "Rice (white/brown)", brown_wild_rice: "Rice (white/brown)", white_bread: "Bread / Toast", whole_grain_bread: "Bread / Toast", pasta_noodles: "Pasta", potatoes: "Potatoes / Sweet potatoes", sweet_potatoes_yams: "Potatoes / Sweet potatoes", quinoa_whole_grains: "Quinoa / Buckwheat", tortillas: "Tortillas / Flatbreads" }],
  "fats.used": ["fats.regular_sources", { olive_oil: "Extra-virgin olive oil", avocado: "Avocado / Avocado oil", butter: "Butter / Ghee", nuts: "Nuts / Nut butters", nut_butter: "Nuts / Nut butters", seeds: "Seeds (chia, flax, pumpkin)", fatty_fish: "Fatty fish", coconut_oil: "Coconut oil / Cream" }],
  "drinks.hydration_barriers": ["hydration.barriers", { forget: "Forget to drink", taste: "Dislike plain water", bathroom_access: "Frequent urination / Bathroom access", nausea_fullness: "Nausea / Reflux with liquids", none: "Nothing — stay well hydrated" }],
  "sensory.barriers": ["sensory.eating_environment", { smell: "Strong smells", texture: MIDDLE, mixed_foods: MIDDLE, soft_mushy: MIDDLE, meat_texture: MIDDLE, seeds_skins: MIDDLE, noise_environment: "Noise / Overstimulation", none: "None" }],
  "executive.interoception": ["interoception.signals", { late_hunger_awareness: "Don't notice hunger until shaky/irritable", thirst_unclear: "Don't notice thirst until dehydrated", fullness_unclear: "Hard to tell fullness until uncomfortable", none: "Clear hunger & fullness cues" }],
  "executive.barriers": ["exec_func.barriers", { decision_overload: "Decision fatigue choosing meals", forget_to_eat: "Forget to eat when focused", hyperfocus: "Forget to eat when focused", prep_overwhelming: "Overwhelmed by multi-step recipes", shopping_overwhelming: "Grocery shopping overwhelm", none: "None" }],
  "executive.supports": ["exec_func.helpful_supports", { default_meals: "3–4 repeatable simple meal templates", repeat_meals: "3–4 repeatable simple meal templates", grab_and_go: "10-minute assembly meals", low_cleanup: "10-minute assembly meals", pre_portioned: "Pre-chopped / Frozen staples", reminders: "Phone/calendar meal reminders", shopping_list: "Visual grocery list", visual_plan: "Visual grocery list" }],
  "gi.symptoms": ["gi.symptoms_list", { bloating: "Post-meal bloating", gas: "Excess gas", reflux: "Reflux / Heartburn", nausea: "Nausea", abdominal_pain: "Abdominal cramping", constipation: "Constipation", diarrhea: "Loose stools / Urgency", none: "None" }],
  "sdoh.food_sources": ["access.food_sources", { grocery_store: "Supermarket / Grocery store", warehouse_club: "Warehouse club", farmers_market: "Farmers market / CSA", restaurant_takeout: "Meal delivery / Takeout", food_pantry: "Food pantry / Community program", meal_program: "Food pantry / Community program" }],
  "practical.equipment": ["prep.kitchen_equipment", { stove: "Stove / Oven", oven: "Stove / Oven", microwave: "Microwave", refrigerator: "Refrigerator / Freezer", freezer: "Refrigerator / Freezer", air_fryer: "Air fryer / Slow cooker", slow_cooker: "Air fryer / Slow cooker", blender: "Blender" }],
  "patterns.interest": ["pattern.interested_styles", { mediterranean_anti_inflammatory: "Balanced whole-food / Mediterranean", lower_carb_mediterranean: "Balanced whole-food / Mediterranean", plant_forward: "Plant-forward / Pescatarian", vegetarian: "Plant-forward / Pescatarian", vegan: "Plant-forward / Pescatarian", higher_protein: "Higher-protein metabolic", no_specific_pattern: "No specific diet label" }],
  "supplements.any": ["products.currently_using", { protein_powder: "Whey or plant protein powder", ready_to_drink_protein_shake: "Ready-to-drink nutrition shake", oral_nutrition_supplement: "Ready-to-drink nutrition shake", collagen: "Collagen peptides", meal_replacement: "Meal replacement / Mass gainer", mass_gainer: "Meal replacement / Mass gainer" }],
  "supplements.preferences": ["products.preferences", { dairy_free: "Dairy-free / Plant-based", plant_based: "Dairy-free / Plant-based", lactose_free: "Dairy-free / Plant-based", low_cost: "Budget-friendly" }],
});
const NONE_CHOICES = new Set(["None of these", "None", "No functional changes", "Nothing — easy to include", "Nothing — stay well hydrated", "Clear hunger & fullness cues", "No specific diet label"]);

// Choices that become the studio's free text, in the questionnaire's own labels unless a clearer word is listed.
const TEXT = {
  "weight.change_goal": ["weight.intentional_method", {}],
  "appetite.early_satiety_timing": ["appetite.early_satiety_timing", {}],
  "weight.interval": ["weight.change_duration", {}],
  "meals.breakfast": ["meals.usual_breakfast", { no_meal: "Nothing" }],
  "meals.lunch": ["meals.usual_lunch", { no_meal: "Nothing" }],
  "meals.dinner": ["meals.usual_dinner", { no_meal: "Nothing" }],
  "meals.snacks": ["meals.usual_snacks", { no_snacks: "None" }],
  "snacks.types": ["snacks.most_often", { no_snacks: "None" }],
  "drinks.caffeine_timing": ["hydration.last_caffeine", { none: "No caffeine" }],
  "culture.cuisines": ["culture.familiar_cuisines", {}],
  "culture.religious": ["culture.religious_ethical", { halal: "Halal", kosher: "Kosher", vegetarian_ethic: "Vegetarian", vegan_ethic: "Vegan", avoid_pork: "No pork", avoid_beef: "No beef", fasting_practice: "Religious fasting", none: "None" }],
  "culture.household": ["culture.household_influences", {}],
  "sdoh.barriers": ["access.obtaining_barriers", { none: "None" }],
  "sdoh.assistance": ["access.support_programs", { none: "None" }],
  "practical.shopping_help": ["prep.who_helps", { none: "No one" }],
  "patterns.clean_keto_reason": ["pattern.keto_interest", {}],
};
const DIRECT = { "goals.notes": "goals.context", "goals.readiness": "goals.readiness", "meals.first_time": "meals.first_food_time", "meals.last_time": "meals.last_food_time", "sensory.safe_foods": "sensory.safe_foods", "sensory.avoid_foods": "sensory.disliked_exclusions", "closing.other": "notes.anything_else" };
const DRINKS = { coffee: "coffee", sweetened_coffee: "coffee with sugar", unsweetened_tea: "plain tea", sweet_tea: "sweet tea", regular_soda: "regular soda", diet_soda: "diet cola", juice: "juice", sports_drink: "sports drink", energy_drink: "energy drink", milk: "milk", plant_milk: "plant milk", protein_shake: "protein shake", alcohol: "alcohol", other: "another drink" };
const FREQUENCY_WORDS = { never_rarely: "rarely", one_two_week: "1 to 2 times a week", three_four_week: "3 to 4 times a week", most_days: "most days", daily: "every day", multiple_daily: "more than once a day" };

// Everything the questionnaire can hand over, with the parts that need special handling below.
export const HANDLED = Object.freeze(new Set([...Object.keys(PICK), ...Object.keys(MANY), ...Object.keys(TEXT), ...Object.keys(DIRECT),
  "goals.priority", "weight.direction", "weight.intentionality", "weight.amount", "weight.usual", "meals.count", "protein.meals", "protein.frequency_grid", "plants.group_grid", "drinks.water", "drinks.grid", "gi.allergies", "gi.intolerances", "gi.reactions", "gi.symptom_episodes", "gi.bowel_pattern", "gi.alarm_screen", "swallow.screen", "culture.traditions", "sdoh.transport_mode", "practical.preparer", "patterns.history", "supplements.current", "supplements.tolerance", "gi.pattern_matrix", "gi.pattern_context", "gi.gluten_testing_status"]));

// Kidney questions some patients get. Health Core's staff answer doesn't carry their wording, so it's here.
const KIDNEY = { "kidney.reported_state": "What they've been told about their kidneys", "kidney.received_instructions": "What a clinician or dietitian asked them to change", "kidney.fluid_instruction": "Fluid instructions they follow", "kidney.salt_substitute": "Uses a salt substitute or a product with potassium chloride", "kidney.eating_barriers": "Kidney concerns that make eating harder", "kidney.foods_to_protect": "Foods they want to keep in their plan", "kidney.plan_questions": "Kidney food rules that confuse them" };

function labelsOf(contract) {
  const questions = new Map(), choices = new Map();
  for (const form of [contract?.questionnaire, contract?.giPatternScreen]) for (const q of arr(form?.questions)) {
    questions.set(q.id, cleanText(q.prompt));
    const a = q.answer || {}, set = arr(a.choices).length ? a.choices : arr(form?.option_sets?.[a.option_set]);
    for (const c of [...arr(set), ...arr(a.labels?.rows)]) choices.set(`${q.id}/${c.value}`, cleanText(c.label));
    for (const g of arr(a.labels?.groups)) for (const row of arr(g.rows)) choices.set(`${q.id}/${row.code}`, cleanText(row.label));
  }
  const source = arr(contract?.questionnaire?.questions).find((q) => q.id === "goals.primary");
  for (const c of arr(source?.answer?.choices)) choices.set(`goals.priority/${c.value}`, cleanText(c.label));
  return { prompt: (id) => questions.get(id) || KIDNEY[id] || cleanText(id.replace(/[._]/g, " ")), choice: (id, v) => choices.get(`${id}/${v}`) || cleanText(String(v).replace(/_/g, " ")) };
}

// "n/a" typed in a box is no answer, so it doesn't reach the plan.
const NOT_APPLICABLE = /^\s*n\s*[/.]\s*a\.?\s*$/i;
const withoutBlanks = (v) => (typeof v === "string" ? (NOT_APPLICABLE.test(v) ? "" : v) : Array.isArray(v) ? v.map(withoutBlanks) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutBlanks(x)])) : v);

export function studioAnswers(given = {}, contract = {}) {
  const responses = withoutBlanks(given || {});
  const answers = {}, close = [], check = [], urgent = [], redFlags = [];
  const words = labelsOf(contract);
  const r = (id) => responses[id];
  const last = (id, name) => { const v = r(id); if (!v || typeof v !== "object") return undefined; const key = Object.keys(v).find((k) => k === name || k.endsWith(`/${name}`)); return key === undefined ? undefined : v[key]; };
  const said = (id, values) => { const list = uniq(arr(values).map((v) => cleanText(v))); if (list.length) check.push({ question: words.prompt(id), answer: list.join("; ") }); };
  const set = (id, value) => { if (present(value)) answers[id] = value; };
  const code = (v) => (v === true ? "yes" : v === false ? "no" : v);
  const joined = (id, map) => {
    const v = r(id), list = v && typeof v === "object" && !Array.isArray(v) ? arr(v.choices) : arr(v), detail = v && typeof v === "object" && !Array.isArray(v) ? cleanText(v.detail) : "";
    const named = list.filter((x) => !NO_ANSWER.has(x) && !(x === "other" && detail));
    return uniq([...named.map((x) => map[x] || words.choice(id, x)), detail]).join(", ");
  };

  for (const [from, [to, map]] of Object.entries(PICK)) {
    let v = code(r(from));
    if (!present(v)) continue;
    if (from === "appetite.meal_completion" && typeof v === "number") v = v <= 25 ? "none_to_quarter" : v <= 50 ? "quarter_to_half" : v <= 75 ? "half_to_three_quarters" : "most_or_all";
    const hit = map[v];
    if (hit === undefined) { said(from, words.choice(from, v)); continue; }
    const [choice, near] = Array.isArray(hit) ? hit : [hit, false];
    set(to, choice);
    if (near) close.push({ question: words.prompt(from), answer: words.choice(from, v), used: choice });
  }
  for (const [from, [to, map]] of Object.entries(MANY)) {
    const list = arr(r(from));
    if (!list.length) continue;
    const hits = uniq(list.map((v) => map[v]));
    set(to, hits.length > 1 ? hits.filter((h) => !NONE_CHOICES.has(h)) : hits);
    said(from, list.filter((v) => !map[v]).map((v) => words.choice(from, v)));
  }
  for (const [from, [to, map]] of Object.entries(TEXT)) if (present(r(from))) set(to, joined(from, map));
  for (const [from, to] of Object.entries(DIRECT)) if (present(r(from))) set(to, cleanText(arr(r(from)).join(", ")));

  // The plan quotes the studio's "in their words" goal, and a ticked choice isn't their words. So the ones they ranked first lead the list of goals.
  const ranked = arr(r("goals.priority")).filter((v) => !NO_ANSWER.has(v));
  if (ranked.length) {
    const first = uniq(ranked.map((v) => MANY["goals.primary"][1][v]));
    set("goals.primary", uniq([...first, ...arr(answers["goals.primary"])]));
    said("goals.priority", ranked.map((v) => words.choice("goals.priority", v)).join(", then "));
  }

  // -- choices that hide something the plan has to know
  const lost = (id, value, text) => { if (arr(r(id)).includes(value)) urgent.push(text); };
  lost("appetite.barriers", "swallowing", "They said trouble swallowing makes eating hard.");
  lost("drinks.hydration_barriers", "swallowing", "They said swallowing or choking makes drinking hard.");
  lost("drinks.hydration_barriers", "fluid_limit", "They said they were told to limit fluids. The plan's water amount needs your number.");
  lost("protein.barriers", "kidney_advice", "They said they were told to limit protein for kidney health.");
  lost("plants.barriers", "kidney_advice", "They said they follow kidney advice about plant foods.");
  lost("weight.function", "falls_balance", "They said they've had more falls or balance trouble.");
  const kidney = arr(r("kidney.reported_state"));
  for (const [code, text] of [["hemodialysis", "They said they're on hemodialysis."], ["peritoneal_dialysis", "They said they're on peritoneal dialysis."], ["kidney_transplant", "They said they've had a kidney transplant."], ["recent_kidney_injury", "They said they had a recent kidney injury."], ["chronic_kidney_disease", "They said they have chronic kidney disease. Tick it under conditions if the chart agrees."]]) if (kidney.includes(code)) urgent.push(text);
  if (arr(r("kidney.fluid_instruction")?.choices).some((x) => ["specific_daily_limit", "dialysis_specific"].includes(x))) urgent.push("They follow a fluid limit. The plan's water amount needs your number.");
  if (r("sdoh.budget") === "choose_between_needs") urgent.push("They said they sometimes choose between food and other basic needs.");
  if (isNo(r("sdoh.food_48h"))) urgent.push("They said they don't have enough food for the next 48 hours.");
  for (const style of ["vegetarian", "vegan"]) if (arr(r("patterns.interest")).includes(style) && !new RegExp(style, "i").test(answers["culture.religious_ethical"] || "")) check.push({ question: words.prompt("patterns.interest"), answer: `${words.choice("patterns.interest", style)}. If they eat this way now, add “${style}” to Q68 so the foods match.` });

  // -- weight
  const direction = r("weight.direction"), meant = r("weight.intentionality");
  const unit = (v) => { if (!present(v)) return ""; const amount = typeof v === "object" ? v.amount : v, u = typeof v === "object" ? v.unit : ""; return present(amount) ? `${cleanText(amount, 20)} ${u === "kg" ? "kg" : "lb"}` : ""; };
  if (direction === "stable") { set("weight.change_6mo", "Stayed about the same"); set("weight.intentional", "Not applicable (weight stable)"); }
  else if (direction === "gained") set("weight.change_6mo", "Gained weight");
  else if (direction === "lost" && meant === "unintentional") set("weight.change_6mo", "Lost weight unintentionally");
  else if (direction === "lost" && meant === "intentional") set("weight.change_6mo", "Lost weight intentionally");
  else if (direction === "lost") { set("weight.change_6mo", "Unsure / Prefer not to answer"); urgent.push("They lost weight, and it isn't clear they meant to. Please ask, and set Q5 and Q8 before you build the plan."); }
  else if (present(direction)) { set("weight.change_6mo", "Unsure / Prefer not to answer"); if (direction === "fluctuated") said("weight.direction", words.choice("weight.direction", direction)); }
  if (direction && direction !== "stable") set("weight.intentional", { intentional: "Yes — I was actively trying", unintentional: "No — it happened without trying", partly_intentional: "Partially / Unsure", unknown: "Partially / Unsure" }[meant]);
  if (unit(r("weight.amount"))) set("weight.change_amount", `${direction === "lost" ? "Lost" : direction === "gained" ? "Gained" : "About"} ${unit(r("weight.amount"))}`);
  set("weight.usual_stable", unit(r("weight.usual")));

  // -- meals, protein and plants
  const count = Number(r("meals.count")), protein = Number(r("protein.meals"));
  if (present(r("meals.count")) && Number.isFinite(count)) set("meals.count_per_day", count <= 1 ? "1 meal" : count === 2 ? "2 meals" : count === 3 ? "3 meals" : "4 or more smaller meals");
  else if (present(r("meals.count"))) said("meals.count", r("meals.count"));
  if (present(r("protein.meals")) && Number.isFinite(protein)) set("protein.meals_with_protein", protein <= 1 ? "0–1 meals/day (Low)" : protein === 2 ? "2 meals/day (Moderate)" : "3+ meals/day (Consistent)");
  // The studio asks which foods they usually eat, so a food counts from once or twice a week.
  const grid = (id, map) => uniq(Object.entries(r(id) || {}).filter(([, v]) => weekly(v)).map(([k]) => map[k]));
  set("protein.source_frequency", grid("protein.frequency_grid", { poultry: "Poultry (Chicken/Turkey)", fish_seafood: "Fish / Seafood", eggs: "Eggs", dairy_high_protein: "Greek Yogurt / Cottage Cheese", red_meat: "Beef / Lamb / Pork", beans_lentils: "Beans / Lentils / Edamame", tofu_tempeh: "Tofu / Tempeh", nuts_seeds: "Nuts / Seeds" }));
  set("plants.group_frequency", grid("plants.group_grid", { beans_lentils: "Beans / Legumes", whole_grains: "Whole grains", nuts_seeds: "Nuts / Seeds", herbs_spices: "Herbs / Spices" }));

  // -- drinks
  const water = r("drinks.water");
  if (present(water)) {
    const amount = Number(typeof water === "object" ? water.amount : water), each = { cup_us: 8, fl_oz_us: 1, mL: 1 / 29.5735, L: 33.814 }[typeof water === "object" ? water.unit : "mL"];
    if (Number.isFinite(amount) && each) { const oz = amount * each; set("hydration.plain_water", oz < 24 ? "Less than 24 oz (<3 cups)" : oz < 48 ? "24–48 oz (3–6 cups)" : oz <= 72 ? "48–72 oz (6–9 cups)" : "More than 72 oz (>9 cups)"); }
    else said("drinks.water", `${typeof water === "object" ? `${water.amount ?? ""} bottles` : water}, with no bottle size`);
  }
  set("hydration.other_beverages", arr(r("drinks.grid")).filter((d) => d && d.frequency !== "never_rarely").map((d) => {
    const sweet = d.sweetened === true && ["coffee", "unsweetened_tea", "milk", "plant_milk", "other"].includes(d.type) ? " with sugar" : "";
    const amount = present(d.entered_amount) ? `${cleanText(d.entered_amount, 12)} ${cleanText(String(d.entered_unit || "").replace("fl_oz_us", "oz").replace("cup_us", Number(d.entered_amount) === 1 ? "cup" : "cups"), 20)} ` : "";
    return `${amount}${DRINKS[d.type] || cleanText(d.type)}${sweet}${FREQUENCY_WORDS[d.frequency] ? ` ${FREQUENCY_WORDS[d.frequency]}` : ""}`.replace(/\s+/g, " ").trim();
  }).join(", "));

  // -- allergies and reactions: the plan reads these as food names, so what happens goes to staff
  const foods = (id, key, detail) => {
    const items = arr(r(id)).filter((x) => x && typeof x === "object" && present(x[key]));
    items.forEach((x) => { const more = detail(x).map((d) => cleanText(d)).filter(Boolean); if (more.length) said(id, `${cleanText(x[key])}: ${more.join(", ")}`); });
    return uniq(items.map((x) => cleanText(x[key]))).join(", ");
  };
  const plainWord = (v) => (present(v) ? String(v).replace(/_/g, " ") : "");
  set("gi.diagnosed_allergies", foods("gi.allergies", "food", (x) => [x.reaction, plainWord(x.severity), x.confirmed_by && `confirmed by ${plainWord(x.confirmed_by)}`]));
  set("gi.intolerances", foods("gi.intolerances", "food_or_component", (x) => [plainWord(x.diagnosis_status), x.symptoms, isYes(x.amount_matters) && "the amount matters"]));
  set("gi.trigger_foods", foods("gi.reactions", "food", (x) => [x.symptoms, plainWord(x.relationship)]));
  if (!answers["gi.diagnosed_allergies"]) urgent.push("No food allergy is listed. The form has no “none” to pick, so please confirm it with them.");
  set("gi.symptom_details", arr(r("gi.symptom_episodes")).filter((x) => present(x)).map((x) => uniq([x.symptom, x.onset_date && `since ${x.onset_date}`, plainWord(x.frequency), plainWord(x.severity), x.meal_relationship, x.stool_relationship, isYes(x.nocturnal) && "wakes them at night", x.functional_impact, x.notes].filter(Boolean).map((v) => cleanText(v, 300)))).filter((x) => x.length).map((x) => x.join(", ")).join("; "));

  // -- bowel pattern and warning signs
  const types = arr(last("gi.bowel_pattern", "bristol_types")).flatMap((v) => String(v).match(/[1-7]/g) || []).map(Number);
  if (types.length) {
    const hard = types.some((t) => t <= 2), loose = types.some((t) => t >= 6);
    set("gi.bowel_pattern", hard && loose ? "Alternating constipation and loose stools" : hard ? "Infrequent / Hard stools (Constipation)" : loose ? "Frequent / Loose stools (Diarrhea)" : types.every((t) => t === 3 || t === 4) ? "1–2 formed stools daily (Bristol 3–4)" : undefined);
    if (!answers["gi.bowel_pattern"]) said("gi.bowel_pattern", `Bristol type ${uniq(types).join(", ")}`);
  }
  const perDay = last("gi.bowel_pattern", "bowel_movements_per_day"), perWeek = last("gi.bowel_pattern", "bowel_movements_per_week");
  said("gi.bowel_pattern", [present(perDay) && `${perDay} a day`, present(perWeek) && `${perWeek} a week`, isYes(last("gi.bowel_pattern", "straining")) && "straining", isYes(last("gi.bowel_pattern", "incomplete_evacuation")) && "feels incomplete", isYes(last("gi.bowel_pattern", "urgency")) && "urgency", isYes(last("gi.bowel_pattern", "mucus")) && "mucus", isYes(last("gi.bowel_pattern", "greasy_or_difficult_to_flush")) && "greasy or hard to flush"].filter(Boolean));
  const alarms = arr(r("gi.alarm_screen")), alarm = [];
  if (alarms.includes("unintentional_weight_loss")) alarm.push("Unintentional weight loss");
  if (isYes(last("gi.bowel_pattern", "nocturnal_stool"))) alarm.push("Waking at night due to GI symptoms");
  if (isYes(last("gi.bowel_pattern", "blood_visible")) || isYes(last("gi.bowel_pattern", "black_tarry"))) alarm.push("Blood in stool or black stools");
  if (alarms.some((x) => ["persistent_vomiting", "unable_to_retain_fluids", "bloody_or_coffee_ground_vomit"].includes(x))) alarm.push("Persistent vomiting");
  if (alarm.length) set("gi.alarm_check", alarm);
  else if (alarms.includes("none")) set("gi.alarm_check", ["None of these"]);
  if (alarms.includes("bloody_or_coffee_ground_vomit") || alarms.includes("dehydration_symptoms") || alarm.includes("Blood in stool or black stools")) redFlags.push("gi_bleed");
  if (alarms.includes("chest_pain")) redFlags.push("dyspnea_chest");
  if (alarms.includes("syncope_or_shock_symptoms")) redFlags.push("syncope_neuro");
  for (const v of alarms) if (!["none", "unintentional_weight_loss"].includes(v)) urgent.push(v === "unsure" ? "They weren't sure about the warning-sign question. Please ask it again." : `Warning sign they checked: ${lower1(words.choice("gi.alarm_screen", v))}.`);
  if (isYes(last("gi.bowel_pattern", "blood_visible")) || isYes(last("gi.bowel_pattern", "black_tarry"))) urgent.push("They reported blood in the stool or black stools.");

  // -- chewing and swallowing: [chewing, swallowing, coughing or choking]
  const swallow = Array.isArray(r("swallow.screen")) ? r("swallow.screen") : ["chewing_difficulty", "swallowing_difficulty", "coughing_choking_with_intake"].map((k) => last("swallow.screen", k));
  if (swallow.some(present)) {
    const [chew, hard, choke] = swallow;
    if (isYes(hard) || isYes(choke)) { set("gi.dysphagia_screen", "Yes — frequent difficulty swallowing or coughing (Triggers Safety Review)"); urgent.push(`They reported ${isYes(hard) ? "trouble swallowing" : "coughing or choking with food or drinks"}. The plan stays on hold until you review it.`); }
    else if (isNo(hard) && isNo(choke)) set("gi.dysphagia_screen", "No");
    else urgent.push("The swallowing question isn't fully answered. Please ask it again.");
    if (isYes(chew)) set("appetite.eating_barriers", uniq([...arr(answers["appetite.eating_barriers"]).filter((x) => x !== "None of these"), "Dental / Chewing discomfort"]));
  }

  // -- home, shopping, history and products
  const traditions = r("culture.traditions");
  set("culture.heritage_keep", cleanText(typeof traditions === "object" && !Array.isArray(traditions) ? Object.values(traditions || {}).join(", ") : arr(traditions).join(", ")));
  const travel = arr(r("sdoh.transport_mode"));
  if (travel.length) { const online = travel.every((x) => x === "delivery"); set("access.shopping_method", online ? "Online delivery" : "In-store shopping"); if (!online) close.push({ question: words.prompt("sdoh.transport_mode"), answer: travel.map((x) => words.choice("sdoh.transport_mode", x)).join("; "), used: "In-store shopping" }); }
  const cooks = arr(r("practical.preparer")), other = cooks.filter((x) => ["partner_family", "caregiver", "facility_group_home"].includes(x));
  if (cooks.length) set("prep.who_cooks", cooks.includes("mixed") || (cooks.includes("self") && other.length) ? "Shared with partner/family" : other.length ? "Partner/family/caregiver cooks" : cooks.includes("self") ? "I cook most meals" : cooks.some((x) => ["restaurant_takeout", "meal_service"].includes(x)) ? "Mostly prepared/restaurant food" : undefined);
  set("pattern.past_attempts", ["tried_patterns", "what_worked", "what_was_hard", "why_stopped"].map((k, i) => { const v = cleanText(arr(last("patterns.history", k)).join(", ")); return v && `${["Tried", "What worked", "What was hard", "Why they stopped"][i]}: ${v}`; }).filter(Boolean).join(". "));
  const product = (x) => cleanText(x.product_name || (x.type ? words.choice("supplements.any", x.type) : "a product"));
  set("products.details", arr(r("supplements.current")).filter((x) => present(x)).map((x) => uniq([product(x), cleanText(x.serving_text), FREQUENCY_WORDS[x.frequency], x.mix_in && !/^nothing\.?$/i.test(cleanText(x.mix_in)) && `with ${cleanText(x.mix_in)}`, x.reason && (/^to /i.test(cleanText(x.reason)) ? lower1(cleanText(x.reason)) : `for ${cleanText(x.reason)}`), cleanText(x.tolerance)]).join(", ")).join("; "));
  set("products.side_effects", arr(r("supplements.tolerance")).filter((x) => present(x) && present(x.symptoms)).map((x) => `${product(x)}: ${cleanText(x.symptoms)}`).join("; "));

  // -- parts of the questionnaire the studio has no question for
  const often = Object.entries(r("gi.pattern_matrix") || {}).filter(([, v]) => Number(v) >= 2).map(([k]) => words.choice("gi.pattern_matrix", k));
  if (often.length) said("gi.pattern_matrix", `Often or most days: ${often.join("; ")}`);
  if (Object.entries(r("gi.pattern_matrix") || {}).some(([k, v]) => k === "dysphagia_or_odynophagia" && Number(v) >= 1)) urgent.push("They said food feels stuck, or swallowing is hard or painful.");
  if (present(r("gi.pattern_context"))) said("gi.pattern_context", joined("gi.pattern_context", { none: "None of these" }));
  if (present(r("gi.gluten_testing_status")) && !NO_ANSWER.has(r("gi.gluten_testing_status"))) said("gi.gluten_testing_status", words.choice("gi.gluten_testing_status", r("gi.gluten_testing_status")));
  for (const [id, v] of Object.entries(responses)) if (!HANDLED.has(id) && present(v)) said(id, typeof v === "object" ? arr(Array.isArray(v) ? v : Object.values(v).flat()).filter(present).map((x) => cleanText(String(typeof x === "object" ? Object.values(x).join(", ") : x).replace(/_/g, " "))).join("; ") : cleanText(String(v).replace(/_/g, " ")));

  return { answers, close, check, urgent: uniq(urgent), redFlags: uniq(redFlags), answered: Object.keys(answers).length };
}

// ------------------------------------------------------------------ answers written down in a file
// Used when a patient's answers couldn't be saved online, for example when staff read them from a recording the patient sent.
// The file carries no name. Staff pick the patient, and the name and birth date are still checked against Health Core.
export const ANSWERS_FILE = "bhw.nutrition-answers-file.v1";
export function answersFromFile(text) {
  let file;
  try { file = JSON.parse(text); } catch { throw new Error("That file isn't a questionnaire answers file, so nothing was loaded."); }
  const given = file?.questionnaireResponses;
  if (file?.format !== ANSWERS_FILE || !given || typeof given !== "object" || Array.isArray(given) || !Object.values(given).some(present)) throw new Error("That file isn't a questionnaire answers file, so nothing was loaded.");
  return { responses: given, from: cleanText(file.answersFrom, 200), notes: arr(file.notes).map((n) => cleanText(n, 300)).filter(Boolean).slice(0, 20) };
}

export function withFileAnswers(body = {}, file) {
  const saved = body.workspace?.patientIntake?.questionnaireResponses || {}, draft = body.workspace?.draft?.content?.questionnaireResponses || {};
  if ([saved, draft].some((x) => Object.values(x).some(present))) throw new Error("This patient has answers saved in Health Core. Choose “Build their nutrition plan” to use those.");
  return { ...body, workspace: { ...body.workspace, draft: null, updatedAt: "", patientIntake: { questionnaireResponses: file.responses } } };
}

// ------------------------------------------------------------------ one patient's workspace from Health Core
const nameOf = (identity) => {
  const res = arr(identity?.fhir?.entry).map((e) => e?.resource).find((x) => x?.resourceType === "Patient"), n = res?.name?.[0] || {};
  return { name: cleanText([n.given?.[0], n.family].filter(Boolean).join(" "), 120), dob: cleanText(res?.birthDate, 10), id: res?.id };
};

export function studioPatient(body = {}, patientId, listed = {}) {
  const id = String(patientId || "").toUpperCase();
  if (!/^BHW\d{4}$/.test(id) || String(body.bhwPatientId || "").toUpperCase() !== id) throw new Error("Health Core returned a different patient, so nothing was loaded.");
  const chart = nameOf(body.patientIdentity), dob = String(listed.dateOfBirth || "").slice(0, 10);
  if (id !== "BHW0000") {
    if (!chart.name || chart.id !== id) throw new Error("Health Core couldn't confirm this patient's name, so nothing was loaded.");
    if (!dob || !chart.dob || dob !== chart.dob) throw new Error("The birth date in the Patient Registry and Health Core don't match, so nothing was loaded.");
    const last = (s) => cleanText(s).toLowerCase().replace(/[^a-z]/g, "");
    if (!last(listed.legalLastName) || !last(chart.name).endsWith(last(listed.legalLastName))) throw new Error("The name in the Patient Registry and Health Core don't match, so nothing was loaded.");
  }
  const intake = body.workspace?.patientIntake || null, draft = body.workspace?.draft?.content?.questionnaireResponses || {};
  const mine = intake?.questionnaireResponses || {}, merged = { ...mine, ...Object.fromEntries(Object.entries(draft).filter(([, v]) => present(v))) };
  if (!Object.values(merged).some(present)) throw new Error("No questionnaire answers are saved for this patient yet.");
  const read = studioAnswers(merged, body), facts = body.chartPrefill?.facts || {};
  const staffChanged = Object.keys(draft).filter((k) => present(draft[k]) && present(mine[k]) && JSON.stringify(draft[k]) !== JSON.stringify(mine[k])).length;
  const sex = facts.sex_for_equation === "male" ? "male" : facts.sex_for_equation === "female" ? (Number(facts.age_years) >= 51 ? "female_post" : "female") : "";
  return {
    patient: { id, name: chart.name || cleanText([listed.legalFirstName, listed.legalLastName].filter(Boolean).join(" ")), dob: chart.dob || dob, sex, contact: "", age: facts.age_years ?? null, weight: facts.current_weight_kg ?? null, height: facts.height_cm ?? null, conditions: [], meds: "", labs: facts.egfr_ml_min_1_73m2 != null ? { egfr: facts.egfr_ml_min_1_73m2 } : {}, notes: "", answers: read.answers, revisions: [], fromHealthCore: true },
    ...read,
    source: { submitted: intake?.status === "submitted-for-clinician-reconciliation", patient: Boolean(Object.keys(mine).length), staff: Boolean(Object.values(draft).some(present)), staffChanged, savedAt: intake?.submittedAt || intake?.savedAt || body.workspace?.updatedAt || "" },
    chartWarnings: arr(body.chartPrefill?.warnings).map((w) => ({ label: cleanText(w.label), code: w.code, date: cleanText(w.observedAt, 10) })),
  };
}
