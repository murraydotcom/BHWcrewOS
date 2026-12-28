import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { buildNutritionPlan, fuelTargets, readBlueprint, renderProviderSheet, toYou } from "../provider/nutrition-patient-plan.mjs";
import { GUIDE, MEALS } from "../provider/nutrition-meals.mjs";
import { AVOID_TERMS, HERITAGE, MED_NOTES, QUESTION_USES, UPGRADES } from "../provider/nutrition-plan-rules.mjs";
import { GAPS, SHEETS } from "../provider/nutrition-section-sheets.mjs";

const read = (name) => readFile(new URL(`../provider/${name}`, import.meta.url), "utf8");
const template = await read("nutrition-patient-plan-template.html");
const studioHtml = await read("nutrition-plan-studio.html");

// The question bank and the made-up patients live in the studio page itself, so the tests read them from there.
const script = studioHtml.slice(studioHtml.indexOf("const QUESTION_SECTIONS"), studioHtml.indexOf("// 4. APPLICATION STATE"));
const studio = vm.runInNewContext(`${script}\n;({ QUESTION_SECTIONS, PATIENT_REGISTRY })`, { console });
const plain = (value) => JSON.parse(JSON.stringify(value));
const inputFor = (id, extra = {}) => {
  const p = plain(studio.PATIENT_REGISTRY[id]);
  return { patient: { name: p.name, sex: p.sex, age: p.age, weightKg: p.weight, heightCm: p.height }, answers: p.answers, conditions: p.conditions, labs: p.labs, meds: p.meds, sample: true, date: "December 26, 2026", ...extra };
};
const visible = (html) => html.slice(Math.max(0, html.indexOf("<body"))).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ");
const lacks = (text, re, label) => { const m = text.match(re); assert.equal(m && `…${text.slice(Math.max(0, m.index - 60), m.index + 60)}…`, null, label); };
const section = (html, id) => (html.match(new RegExp(`<section class="card" id="${id}"[\\s\\S]*?</section>`)) || [""])[0];
const outsidePause = (html) => visible(html.replace(section(html, "pause"), "").replace(section(html, "call"), "").replace(/<p class="skip">[\s\S]*?<\/p>/g, "").replace(/<div class="sx"><h4>(Read labels|Pick low-mercury)[\s\S]*?<\/div>/g, ""));

const madeUpBlueprint = (fuel, supplements = [], pattern = "Mediterranean-style") => `<!-- note: <span class="dose">9 g</span> -->
<script type="application/json" id="fuel-config">${JSON.stringify(fuel)}</script>
<div class="pattern"><h3 style="margin-top:0">${pattern}</h3><ul class="plain"><li><b>Eat more:</b> eggs, fish</li><li><b>Eat less:</b> fried food</li></ul></div>
<div class="time">Morning<b>With breakfast</b></div>${supplements.map(([n, d]) => `<div class="supp"><h4>${n}</h4><span class="dose">${d}</span></div>`).join("")}
<div class="supp"><h4>[[Supplement]]</h4><span class="dose">[[Dose]]</span></div>`;

test("every assessment question has a place in the plan or on the provider sheet", () => {
  const ids = plain(studio.QUESTION_SECTIONS.flatMap((s) => s.questions.map((q) => q.id)));
  assert.equal(ids.length, 124);
  assert.deepEqual(ids.filter((id) => !QUESTION_USES[id]), []);
  assert.deepEqual(Object.keys(QUESTION_USES).filter((id) => !ids.includes(id)), []);
});

test("the made-up patients only use answers the assessment offers", () => {
  const byId = new Map(studio.QUESTION_SECTIONS.flatMap((s) => s.questions.map((q) => [q.id, q])));
  for (const p of Object.values(studio.PATIENT_REGISTRY)) for (const [id, answer] of Object.entries(p.answers)) {
    const question = byId.get(id);
    assert.ok(question, `${p.name}: ${id}`);
    if (question.options) for (const a of [answer].flat()) assert.ok(question.options.includes(a), `${p.name}: ${id} = ${a}`);
  }
});

test("targets match the Health Blueprint's own calculation", () => {
  // Mifflin-St Jeor by hand: 180 lb, 65 in, 40 y, female, lightly active, lose 1 lb a week.
  const kg = 180 / 2.2046, bmr = 10 * kg + 6.25 * 65 * 2.54 - 200 - 161, tdee = bmr * 1.375;
  const t = fuelTargets({ heightIn: 65, weightLb: 180, age: 40, sex: "female", activityFactor: 1.375, goal: "lose", rateLbPerWeek: 1 });
  assert.equal(t.kcal, Math.round((tdee - Math.min(500, tdee * 0.25)) / 50) * 50);
  assert.equal(t.protein, Math.round((1.2 * 180) / 2.2046));
  assert.equal(fuelTargets({ heightIn: 60, weightLb: 95, age: 80, sex: "female", activityFactor: 1.2, goal: "lose", rateLbPerWeek: 2 }).kcal, 1200, "calorie floor");
  const capped = fuelTargets({ heightIn: 65, weightLb: 180, age: 40, sex: "female", activityFactor: 1.375, goal: "maintain", carbMaxG: 120 });
  assert.equal(capped.carbs, 120);
  assert.equal(fuelTargets({ heightIn: 65 }), null);
});

test("a loaded Blueprint wins, and its doses are shown as written", () => {
  const fuel = { patientName: "Alex Rivera", heightIn: 65, weightLb: 135.6, age: 42, sex: "female", activityFactor: 1.375, goal: "maintain", proteinGPerKg: 1.4, waterOz: 72, fiberG: 27 };
  const blueprint = readBlueprint(madeUpBlueprint(fuel, [["Iron bisglycinate", "25 mg every other day"], ["Zinc picolinate", "30 mg"]], "Made-up pattern"));
  assert.deepEqual(blueprint.supplements.map((s) => [s.name, s.dose]), [["Iron bisglycinate", "25 mg every other day"], ["Zinc picolinate", "30 mg"]]);
  const plan = buildNutritionPlan(inputFor("BHW0000", { blueprint }), template);
  const text = visible(plan.html), want = fuelTargets(fuel);
  assert.equal(plan.fromBlueprint, true);
  assert.deepEqual([plan.targets.kcal, plan.targets.protein, plan.targets.fiber, plan.targets.waterOz], [want.kcal, want.protein, 27, 72]);
  for (const part of ["Made-up pattern", "25 mg every other day", "30 mg", `${want.protein} g`, "72 oz"]) assert.ok(text.includes(part), part);
});

test("brand-name supplements in a Blueprint reach the right food table", () => {
  const fuel = { patientName: "Alex", heightIn: 65, weightLb: 135.6, age: 42, sex: "female", activityFactor: 1.375, goal: "maintain" };
  const plan = buildNutritionPlan(inputFor("BHW0000", { blueprint: readBlueprint(madeUpBlueprint(fuel, [["OptiFerin-C", "1 capsule"], ["Homocysteine Factors", "1 capsule"]])) }), template);
  assert.match(visible(section(plan.html, "iron")), /OptiFerin-C, 1 capsule, is in your Health Blueprint/);
  assert.match(visible(section(plan.html, "folate")) + visible(section(plan.html, "b12")), /Homocysteine Factors, 1 capsule/);
});

test("three made-up patients: complete, clean, and traced to a finding", () => {
  for (const id of Object.keys(studio.PATIENT_REGISTRY)) {
    const plan = buildNutritionPlan(inputFor(id), template), text = visible(plan.html);
    assert.equal(plan.stopped, false, id);
    assert.deepEqual(plan.missing, [], `${id}: fields without a value`);
    lacks(plan.html, /\[\[|<!--|data-avoid|undefined|NaN|\[object/, id);
    lacks(text, /\b(never|always|must|guaranteed?|cure[sd]?)\b/i, id);
    lacks(text, /BHW000\d/, `${id}: no record number on the patient's file`);
    assert.ok(plan.trace.length > 30 && plan.trace.every((t) => t.section && t.item && t.source), id);
    for (const [, href] of plan.html.matchAll(/<a href="#(\w+)"/g)) assert.ok(plan.html.includes(`id="${href}"`), `${id}: menu link ${href}`);
    const numbers = [...plan.html.matchAll(/<span class="num">(\d+)<\/span>/g)].map((m) => Number(m[1]));
    assert.deepEqual(numbers, numbers.map((_, i) => i + 1), `${id}: section numbers`);
    assert.ok(renderProviderSheet(plan).includes("What the plan says, the finding behind it, and the book"));
  }
});

test("no nutrient table without a finding, and no on-target lab as a reason", () => {
  const plan = buildNutritionPlan({ patient: { name: "Pat Sample", sex: "male", age: 40, weightKg: 75, heightCm: 178 }, answers: { "goals.primary": ["General Wellbeing"] }, conditions: [], labs: { ferritin: 80, b12: 800, vitd: 60, a1c: 5.0, crp: 0.5, egfr: 95, k: 4.2, hgb: 14.8 }, meds: "" }, template);
  for (const id of ["iron", "zinc", "b12", "vitd", "magnesium", "omega", "calcium", "ferment", "gut", "kidney", "sugar"]) assert.equal(section(plan.html, id), "", id);
  lacks(visible(plan.html), /BHW goal/);
  const hgbOnly = buildNutritionPlan({ patient: { name: "Pat Sample", sex: "female", age: 40, weightKg: 65, heightCm: 165 }, answers: {}, conditions: [], labs: { ferritin: 80, hgb: 11.5 }, meds: "" }, template);
  assert.equal(section(hgbOnly.html, "iron"), "");
  assert.ok(hgbOnly.checks.some((c) => /another cause/.test(c)));
});

test("allergens stay out of the plan", () => {
  for (const [said, id] of [["Peanuts and tree nuts", "peanut"], ["tree nuts", "treenut"], ["Shellfish (hives)", "shellfish"], ["fish", "fish"], ["Eggs", "egg"], ["milk", "dairy"], ["soy", "soy"], ["sesame", "sesame"], ["wheat", "gluten"], ["kiwi", "kiwi"]]) {
    const term = AVOID_TERMS.find((t) => t.id === id);
    for (const base of Object.keys(studio.PATIENT_REGISTRY)) {
      const input = inputFor(base);
      input.answers["gi.diagnosed_allergies"] = said;
      const plan = buildNutritionPlan(input, template);
      const meals = section(plan.html, "meals") + section(plan.html, "day") + section(plan.html, "shop");
      const names = visible(`<body>${meals}`).replace(/(oat|soy|almond|coconut|plant|pea) ?milk|fortified soy milk|egg ?plant|butternut/gi, "");
      const re = id === "dairy" ? /\b(yogurt|cheese|1% milk|\bMilk\b)/ : id === "gluten" ? /\b(toast|pasta|chapati|bread|bulgur|semolina)\b/i : term.re;
      lacks(names, re, `${base}: ${said}`);
      assert.ok(section(plan.html, "pause").includes(term.label), `${base}: ${said} is listed`);
      for (const m of plan.day?.meals || []) assert.ok(!MEALS.find((x) => x.id === m.id).avoid.some((t) => term.tags.includes(t)), m.name);
    }
  }
});

test("food words are read for what they mean", () => {
  const with_ = (key, value) => { const i = inputFor("BHW0001"); i.answers["gi.diagnosed_allergies"] = "None"; i.answers[key] = value; return buildNutritionPlan(i, template); };
  assert.ok(!with_("sensory.disliked_exclusions", "raw veggies").avoid.tags.includes("egg"), "veggies isn't egg");
  assert.ok(with_("gi.intolerances", "Lactose").avoid.tags.includes("dairy"));
  const cottage = with_("sensory.disliked_exclusions", "cottage cheese");
  assert.ok(!cottage.avoid.tags.includes("dairy"), "one cheese isn't all dairy");
  lacks(outsidePause(cottage.html), /cottage cheese/i);
  assert.ok(!with_("sensory.disliked_exclusions", "canned tuna").avoid.tags.includes("fish"));
  const odd = with_("gi.diagnosed_allergies", "Jicama");
  assert.ok(odd.checks.some((c) => /jicama/i.test(c)));
  lacks(outsidePause(odd.html), /jicama/i);
  assert.equal(toYou("My mom's soup makes me smile"), "your mom's soup makes you smile");
});

test("eating disorder history: no calories, amounts, or totals", () => {
  const plan = buildNutritionPlan(inputFor("BHW0000", { conditions: ["ed_history"] }), template), text = visible(plan.html);
  assert.equal(section(plan.html, "targets"), "");
  assert.equal(section(plan.html, "glance"), "");
  assert.equal(section(plan.html, "iron"), "");
  assert.ok(section(plan.html, "foodlist"));
  lacks(text, /about hours|\(about \)|cupped hand/i);
  assert.match(text, /about 2 hours away from iron/);
  lacks(text.replace(/\d+ oz a day|24–48 oz \(3–6 cups\)|That's about \d+ cups|One or two more cups/g, ""), /\bcalories?\b|≈|\d+ (g|mg|oz|cups?|tsp|Tbsp)\b(?! (a day Water|a day\. ))|½|¼ cup|weight loss|smaller amounts/i);
});

test("holds the plan when something else comes first", () => {
  const hold = (change) => { const i = inputFor("BHW0000"); change(i); const plan = buildNutritionPlan(i, template); assert.equal(plan.stopped, true); assert.equal(plan.html, null); return plan; };
  hold((i) => { i.patient.age = 16; });
  hold((i) => { i.answers["gi.dysphagia_screen"] = "Yes — frequent difficulty swallowing or coughing (Triggers Safety Review)"; });
  hold((i) => { i.answers["gi.alarm_check"] = ["Blood in stool or black stools"]; });
  const flagged = hold((i) => { i.redFlags = ["gi_bleed"]; });
  assert.ok(renderProviderSheet(flagged).includes("No patient plan was made"));
});

test("no weight-loss goal in pregnancy, frailty, unplanned loss, or low intake", () => {
  const goal = (change) => { const i = { patient: { name: "Pat Sample", sex: "female", age: 35, weightKg: 95, heightCm: 165 }, answers: { "goals.primary": ["Weight / Fat Loss"] }, conditions: [], labs: {}, meds: "" }; change(i); return buildNutritionPlan(i, template); };
  assert.equal(goal(() => {}).fuel.goal, "lose");
  for (const change of [(i) => { i.patient.sex = "pregnant_lactating"; }, (i) => { i.conditions = ["frailty"]; }, (i) => { i.answers["weight.intentional"] = "No — it happened without trying"; }, (i) => { i.answers["appetite.meal_completion"] = "Less than half (<50%)"; }]) {
    const plan = goal(change);
    assert.notEqual(plan.fuel.goal, "lose");
    assert.match(visible(plan.html), /You told us you'd like to lose weight\./);
  }
  assert.equal(goal((i) => { i.answers["weight.intentional"] = "Not applicable (weight stable)"; }).fuel.goal, "lose", "“Not applicable” isn't “No”");
});

test("high potassium with kidney disease: small portions, one group at a meal", () => {
  const plan = buildNutritionPlan(inputFor("BHW0002"), template), byId = new Map(MEALS.map((m) => [m.id, m]));
  for (const m of plan.day.meals) assert.ok(byId.get(m.id).groups.length <= 1, m.name);
  assert.ok(plan.day.totals.protein <= plan.targets.protein * 1.1);
  lacks(visible(`<body>${section(plan.html, "meals")}${section(plan.html, "day")}`), /banana|spinach|potato|avocado|chicken|salmon|turkey/i);
  assert.match(plan.outsides.join(" "), /apple or cranberry, not orange/);
  assert.match(plan.outsides.join(" "), /potassium chloride/);
  assert.ok(plan.alerts.some((a) => /Metformin with eGFR 38/.test(a)));
});

test("an A1C goal with diabetes comes from the provider", () => {
  const blank = buildNutritionPlan(inputFor("BHW0002"), template), set = buildNutritionPlan(inputFor("BHW0002", { a1cGoal: "under 7.5%" }), template);
  lacks(visible(blank.html), /5\.3|A1C[^.]{0,40}goal (is )?under/i);
  assert.match(visible(section(blank.html, "sugar")), /goal is one we'll set with you/);
  assert.ok(blank.alerts.some((a) => /^A1C goal/.test(a)));
  assert.match(visible(set.html), /under 7\.5%/);
  assert.ok(!set.alerts.some((a) => /^A1C goal/.test(a)));
  assert.match(visible(buildNutritionPlan(inputFor("BHW0001"), template).html), /BHW goal under 5\.3%/, "without diabetes, the practice goal stays");
});

// Patients with one thing changed, so the branches the three made-up patients don't reach are read too.
const variations = [
  ["ed", "BHW0000", (i) => { i.conditions = ["ed_history"]; }], ["pregnant", "BHW0000", (i) => { i.patient.sex = "pregnant_lactating"; }], ["bariatric", "BHW0000", (i) => { i.conditions = ["bariatric"]; }],
  ["ibs", "BHW0000", (i) => { i.conditions = ["ibs"]; }], ["mcas", "BHW0000", (i) => { i.conditions = ["mcas"]; }], ["htn", "BHW0001", (i) => { i.conditions = ["htn"]; }], ["hf", "BHW0001", (i) => { i.conditions = ["hf"]; }],
  ["osteopenia", "BHW0001", (i) => { i.conditions = ["osteopenia"]; }], ["lipids", "BHW0001", (i) => { i.conditions = ["lipids"]; }], ["kidneys, potassium in range", "BHW0002", (i) => { i.labs.k = 4.4; }],
  ["homocysteine", "BHW0000", (i) => { i.labs.homocysteine = 12; i.labs.zinc = 70; i.labs.rbcmg = 4; i.labs.tg = 220; }], ["vegan", "BHW0000", (i) => { i.answers["culture.dietary_practices"] = ["Vegan"]; }],
  ["medicines", "BHW0001", (i) => { i.meds = "warfarin, levothyroxine, spironolactone, furosemide, doxycycline, ciprofloxacin, alendronate, lithium, phenelzine, Adderall, prednisone, phentermine, ibuprofen, semaglutide, insulin glargine, glipizide"; }],
];
const everyPlan = () => [...Object.keys(studio.PATIENT_REGISTRY).map((id) => [id, buildNutritionPlan(inputFor(id), template)]), ...variations.map(([name, base, change]) => { const i = inputFor(base); change(i); return [name, buildNutritionPlan(i, template)]; })];

test("each line names a source, and each section keeps to its own books", () => {
  // The sheet each section reads from. BHW's own food guide, Blueprint template, and manuals (FOOD) can appear in any section.
  const own = { "Calmer gut": /^(GUT|FOOD)/, "Steady blood sugar": /^(BSW|FOOD)/, "Blood sugar": /^(BSW|FOOD)/, Kidneys: /^(KID|FOOD)/ };
  for (const [name, plan] of everyPlan()) {
    assert.deepEqual(plan.missing, [], name);
    assert.deepEqual(plan.unsourced, [], name);
    for (const t of plan.trace) {
      assert.ok(t.book, `${name}: ${t.section}, ${t.item}`);
      for (const id of t.refs.split(" ").filter((r) => /^[A-Z]{3,4}-\d{3}$/.test(r))) { assert.ok(SHEETS[id], `${name}: ${id} is a line in the sheets`); if (own[t.section]) assert.match(id, own[t.section], `${name}: ${t.section}, ${t.item}`); }
    }
    for (const g of plan.gaps) assert.ok(Object.values(GAPS).includes(g), `${name}: ${g}`);
  }
  for (const row of [...HERITAGE, ...UPGRADES.flatMap((u) => u.options.map(([line, , , refs]) => ({ food: line, refs }))), ...MED_NOTES.filter((m) => m.effect)]) assert.ok(row.refs, row.food || row.effect);
});

test("a half-full bar shows: the divider style doesn't reach the food bars", () => {
  assert.match(template, /\.rbar i\.part\{/);
  lacks(template, /(^|[\s,}])\.part\s*[{:,]/m, "no page-wide .part style");
});

test("the patient's copy has no citations, guidelines, or USDA numbers", () => {
  for (const [name, plan] of everyPlan()) {
    lacks(plan.html, /USDA|FoodData|KDOQI|KDIGO|NKDEP|\bADA\b|\bAHA\b|guideline/i, name);
    lacks(visible(plan.html), /\bLord\b|Bralley|Crook|Lockhart|Ruiz|Handbook|Encyclopedia|\bch \d|, p \d|(GUT|BSW|KID|FOOD|SUP|LAB)-\d{3}/, name);
    lacks(visible(plan.html), /\b(never|always|must|guaranteed?|cure[sd]?)\b/i, name);
  }
});

test("amounts come from the BHW Food Serving Guide's own tables", () => {
  const FOODS = { egg: /^Eggs?/, chicken: /^Chicken breast/, thigh: /^Chicken/, turkeyg: /^(Ground )?turkey/i, salmon: /^Salmon(?!.*canned)/, salmoncan: /^Salmon/, sardine: /^Sardine/, tuna: /tuna/i, trout: /^(Rainbow )?trout/i, shrimp: /^Shrimp/, beef: /^Beef/, greekyog: /^Greek yogurt/, yogurt: /^Yogurt/, cottage: /^Cottage/, milk1: /milk/i, soymilk: /milk/i, tofu: /^Tofu/, lentils: /^Lentils/, kidneybeans: /^Kidney beans/, blackbeans: /^Black beans/, whitebeans: /^White beans/, chickpeas: /^Chickpeas/, bep: /^Black-eyed/, spinach: /^Spinach/, collards: /^Collard/, broccoli: /^Broccoli/, romaine: /^Romaine/, kiwi: /kiwi/i, raspberries: /^Raspberries/, strawberries: /^Strawberries/, blueberries: /^Blueberries/, apple: /^Apple/, banana: /^Banana/, prunes: /^Prunes/, potato: /^Potato/, avocado: /^Avocado/, almonds: /^Almonds/, pumpkinseeds: /^Pumpkin/, chia: /^Chia/, flax: /flax/i };
  const rows = (id) => [...section(template, id).matchAll(/<tr[^>]*data-n="([\d.]+)"[^>]*><td>([\s\S]*?)<\/td><td[^>]*>([\s\S]*?)<\/td>/g)].map(([, n, food, serving]) => ({ n: Number(n), food: food.replace(/<[^>]+>/g, ""), size: { "½": 0.5, "¼": 0.25 }[serving.trim()[0]] ?? parseFloat(serving) }));
  let checked = 0;
  for (const [food, g] of Object.entries(GUIDE)) for (const [nutrient, value] of Object.entries(g)) {
    if (!Array.isArray(value) || (g.deck && nutrient === "protein")) continue;
    const found = rows(nutrient).filter((r) => FOODS[food]?.test(r.food));
    assert.ok(found.some((r) => r.n === value[1] && r.size === value[0] * (g.unit === "half" ? 0.5 : 1)), `${food}, ${nutrient}: ${value} is in the guide (${JSON.stringify(found)})`);
    checked++;
  }
  assert.ok(checked > 60, `${checked} amounts checked`);
});

test("example foods and the sample day keep to the patient's own limits", () => {
  const lines = (plan) => [...plan.html.matchAll(/<(?:p|div) class="match"[^>]*>([\s\S]*?)<\/(?:p|div)>/g)].map((m) => visible(`<body>${m[1]}`));
  const groups = [/lentil|\bbeans?\b|chickpea|black-eyed/i, /kiwi|berries|banana|pear\b|prune|orange|guava|papaya|cantaloupe|grapefruit|juice/i, /yogurt|cheese|\bmilk\b/i];
  const byId = new Map(MEALS.map((m) => [m.id, m]));
  let read = 0;
  for (const [name, plan] of [...everyPlan(), ["potassium and vegan", (() => { const i = inputFor("BHW0002"); i.answers["culture.dietary_practices"] = ["Vegan"]; return buildNutritionPlan(i, template); })()], ["potassium, more labs", (() => { const i = inputFor("BHW0002"); Object.assign(i.labs, { zinc: 60, rbcmg: 4, homocysteine: 13, ferritin: 12 }); i.conditions = [...i.conditions, "osteopenia"]; return buildNutritionPlan(i, template); })()]]) {
    const limits = visible(section(plan.html, "targets")), text = lines(plan);
    read += text.length;
    if (/Potassium small portions/.test(limits)) {
      for (const line of text) for (const re of groups) lacks(line, re, `${name}: potassium`);
      for (const m of plan.day.meals) assert.ok(byId.get(m.id).groups.length <= 1 && (m.portions === 1 || !byId.get(m.id).groups.length), `${name}: ${m.name}`);
    }
    if (/Protein about \d+ g/.test(limits)) {
      assert.ok(plan.day.totals.protein <= plan.targets.protein * 1.1, `${name}: sample day protein`);
      for (const line of [visible(section(plan.html, "protein"))]) for (const [, g] of line.matchAll(/(?:To reach about|≈) (\d+) g(?=[:.])/g)) assert.ok(Number(g) <= plan.targets.protein, `${name}: ${g} g`);
    }
    if (/small meals/.test(visible(section(plan.html, "one")))) for (const m of plan.day?.meals || []) assert.equal(m.portions, 1, `${name}: small plates`);
    if (section(plan.html, "sugar")) for (const line of text) lacks(line, /juice/i, `${name}: blood sugar`);
    if (plan.avoid.tags.includes("dairy")) for (const line of text) lacks(line, /(?<!plant |soy )milk/i, `${name}: dairy`);
  }
  assert.ok(read > 60, `${read} example lines read`);
});

test("what the nutraceuticals book adds shows only where it fits", () => {
  const book = /Nutraceuticals and Functional Foods/;
  const plans = Object.fromEntries(Object.keys(plain(studio.PATIENT_REGISTRY)).map((id) => [id, buildNutritionPlan(inputFor(id), template)]));
  for (const [id, plan] of Object.entries(plans)) assert.ok(plan.trace.some((t) => book.test(t.book)), `${id} uses the book`);
  const kidney = plans.BHW0002, text = visible(kidney.html);
  const slow = (visible(section(kidney.html, "sugar")).match(/Pick slower starches.*?white bread\./) || [""])[0];
  assert.match(slow, /oats/);
  lacks(slow, /beans|lentils/i, "no extra beans while potassium is up");
  assert.match(text, /leftovers in the fridge/);
  assert.ok(kidney.differs.some((d) => /^Potassium/.test(d)), "differences go to the provider");
  lacks(text, /1,500 mg|5,000 mg/, "the book's own limits stay off the patient's page");
  lacks(visible(plans.BHW0001.html), /Pick slower starches/, "unplanned weight loss: energy comes first");
  const celiac = visible(buildNutritionPlan(inputFor("BHW0002", { conditions: [...plain(studio.PATIENT_REGISTRY.BHW0002).conditions, "celiac"] }), template).html);
  lacks(celiac, /Pick slower starches/, "no oats, barley, or chapati with celiac disease");
});

test("sodium is an amount to have, for high blood pressure or when the provider sets one", () => {
  const word = /sodium|\bsalt(y|s|ed)?\b/i, range = /Sodium 1,500 to 2,000 mg a day This is how much to have/;
  const make = (id, over = {}) => { const plan = buildNutritionPlan(inputFor(id, over), template); return { ...plan, text: visible(plan.html).replace(/made with salt water/g, ""), notes: [...plan.alerts, ...plan.checks].filter((c) => word.test(c)) }; };
  for (const [id, over, notes] of [["BHW0000", {}, 0], ["BHW0001", {}, 0], ["BHW0002", {}, 1], ["BHW0001", { conditions: ["hf"] }, 1], ["BHW0000", { conditions: ["dysautonomia"] }, 1]]) {
    const plan = make(id, over);
    lacks(plan.text, word, `${id} ${JSON.stringify(over)}`);
    assert.equal(plan.notes.length, notes, `${id} ${JSON.stringify(over)}: ${plan.notes}`);
  }
  for (const id of ["BHW0001", "BHW0002"]) {
    const plan = make(id, { conditions: [...plain(studio.PATIENT_REGISTRY[id]).conditions, "htn"] });
    assert.match(plan.text, range, id);
    lacks(plan.text, /(under|less than|no more than|limit)[^.]{0,30}(sodium|mg a day)|low.sodium/i, `${id}: no cap wording`);
    assert.ok(plan.trace.some((x) => /^Sodium/.test(x.item) && /ch 18, pp 306/.test(x.book)), "chapter and page on the provider sheet");
    assert.ok(plan.notes.some((n) => /low blood sodium/.test(n)));
  }
  const risky = [{ conditions: ["htn", "hf"] }, { conditions: ["htn", "dysautonomia"] }, { conditions: ["htn", "ed_history"] }, { conditions: ["htn"], labs: { ...plain(studio.PATIENT_REGISTRY.BHW0001).labs, na: 131 } }, { conditions: ["htn"], meds: "Lithium 300 mg" }];
  for (const over of risky) { const plan = make("BHW0001", over); lacks(plan.text, word, JSON.stringify(over)); assert.ok(plan.notes.length, JSON.stringify(over)); }
  for (const [set, shown] of [["1800", "1,800"], ["1,500-1,800 mg/day", "1,500 to 1,800"], ["about 2300 mg a day", "about 2,300"]]) assert.match(make("BHW0001", { conditions: ["htn", "hf"], sodiumGoal: set }).text, new RegExp(`Sodium ${shown} mg a day`), set);
  for (const set of ["under 2,000", "2 g", "off"]) { const plan = make("BHW0000", { sodiumGoal: set }); lacks(plan.text, word, set); assert.equal(plan.notes.length, 1, set); }
  assert.ok(make("BHW0002").outsides.some((o) => /^Salt substitutes/.test(o)), "the potassium warning stays with the provider");
});

test("dysautonomia gets its own sodium amount on the provider sheet, and the patient's page waits for the provider", () => {
  const word = /sodium|\bsalt(y|s|ed)?\b/i, amount = /3,000 to 4,000 mg a day \(about 7\.5 to 10 g of salt\), as an amount to have/;
  const make = (over) => { const plan = buildNutritionPlan(inputFor("BHW0001", over), template); return { ...plan, text: visible(plan.html).replace(/made with salt water/g, ""), sheet: visible(renderProviderSheet(plan)) }; };
  const alone = make({ conditions: ["dysautonomia"] });
  lacks(alone.text, word, "nothing on the patient's page");
  assert.match(alone.sheet, amount);
  const approved = make({ conditions: ["dysautonomia"], sodiumGoal: "3,000 to 4,000" });
  assert.match(approved.text, /Sodium 3,000 to 4,000 mg a day/);
  lacks(approved.sheet, /for your approval: about 3,000/, "nothing left to approve");
  const labs = plain(studio.PATIENT_REGISTRY.BHW0001).labs, patient = inputFor("BHW0001").patient;
  for (const [over, why] of [[{ conditions: ["dysautonomia", "htn"] }, "high blood pressure"], [{ conditions: ["dysautonomia", "hf"] }, "heart failure"], [{ conditions: ["dysautonomia", "ckd"] }, "kidney disease"], [{ conditions: ["dysautonomia"], labs: { ...labs, egfr: 48 } }, "kidney disease"], [{ conditions: ["dysautonomia", "pregnant"] }, "pregnancy"], [{ conditions: ["dysautonomia"], patient: { ...patient, sex: "pregnant_lactating" } }, "pregnancy"], [{ conditions: ["dysautonomia"], meds: "Lithium 300 mg" }, "lithium"], [{ conditions: ["dysautonomia", "ed_history"] }, "eating disorder"], [{ conditions: ["dysautonomia"], labs: { ...labs, na: 131 } }, "blood sodium 131"]]) {
    const plan = make(over);
    lacks(plan.text, word, `${why}: nothing on the patient's page`);
    lacks(plan.sheet, /3,000 to 4,000/, `${why}: no amount suggested`);
    assert.ok(plan.alerts.some((x) => x.includes("dysautonomia") && x.includes(why)), why);
  }
});

test("a food in “skip or pause” isn't offered anywhere else", () => {
  const yogurt = (plan) => visible(`<body>${["meals", "day", "usual", "shop"].map((id) => section(plan.html, id)).join("")}`);
  const kidney = buildNutritionPlan(inputFor("BHW0002"), template);
  assert.match(yogurt(kidney), /yogurt/i);
  for (const [, skip] of kidney.html.matchAll(/<p class="skip">([\s\S]*?)<\/p>/g)) lacks(visible(`<body>${skip}`).replace(/Keep these to small portions[\s\S]*/, ""), /yogurt/i);
  for (const [name, plan] of everyPlan()) {
    if (!plan.day) continue;
    const byId = new Map(MEALS.map((m) => [m.id, m]));
    for (const m of plan.day.meals) assert.ok(!byId.get(m.id).avoid.some((t) => plan.avoid.tags.includes(t)), `${name}: ${m.name}`);
  }
});

test("a suggested meal lists each thing in it", () => {
  const usual = visible(section(buildNutritionPlan(inputFor("BHW0001"), template).html, "usual"));
  assert.match(usual, /Peanut butter banana smoothie: [^.]*Greek yogurt[^.]*milk[^.]*banana[^.]*peanut butter/);
});

test("the studio builds the patient's file from the same data, in the browser only", async () => {
  for (const id of ["patient-plan-card", "patient-plan-blueprint", "patient-plan-open", "patient-plan-print", "patient-plan-download", "patient-plan-sheet", "patient-plan-a1c", "patient-plan-a1c-row", "patient-plan-sodium", "lab-homocysteine", "lab-rbcmg", "lab-zinc", "lab-tg"]) assert.ok(studioHtml.includes(`id="${id}"`), id);
  assert.match(studioHtml, /window\.bhwPatientPlan\.targets\(d\)/);
  const card = await read("nutrition-patient-plan-studio.mjs");
  assert.equal((card.match(/fetch\(/g) || []).length, 1, "the template is the only thing it loads");
});

test("kidney protein: 0.8 g per kg, or a range up to 1.0 when the chart shows diabetes", () => {
  const make = (over = {}, fuel) => {
    const i = inputFor("BHW0002"); Object.assign(i.labs, over.labs); if (over.meds !== undefined) i.meds = over.meds; if (over.conditions) i.conditions = over.conditions;
    if (fuel) i.blueprint = readBlueprint(madeUpBlueprint({ patientName: "Samira Patel", heightIn: 63.8, weightLb: 180.8, age: 48, sex: "female", activityFactor: 1.375, goal: "maintain", proteinRefWeightLb: 220.46, ...fuel }));
    return buildNutritionPlan(i, template);
  };
  const says = (plan) => (visible(plan.html).match(/([\d–]+) g Protein a day \(your kidney goal\)/) || [])[1];
  const withDiabetes = make();
  assert.ok(Math.abs(withDiabetes.targets.proteinHigh / withDiabetes.targets.protein - 1.25) < 0.03);
  assert.equal(says(withDiabetes), `${withDiabetes.targets.protein}–${withDiabetes.targets.proteinHigh}`);
  assert.match(visible(section(withDiabetes.html, "kidney")), new RegExp(`${withDiabetes.targets.protein}–${withDiabetes.targets.proteinHigh} g a day`));
  // 220.46 lb is 100 kg, so the amounts can be read straight off.
  assert.equal(says(make({}, { proteinGPerKg: 0.8 })), "80–100");
  assert.equal(says(make({}, { proteinGPerKg: 0.7 })), "70", "an amount set for the patient stays as it is");
  assert.equal(says(make({}, { proteinGPerKg: 0.8, proteinGPerKgHigh: 0.9 })), "80–90");
  assert.equal(says(make({ conditions: ["ckd"], labs: { a1c: 5.4 }, meds: "" }, { proteinGPerKg: 0.8 })), "80");
  const unsure = make({ labs: { a1c: 6 }, meds: "Metformin 500 mg" }, { proteinGPerKg: 0.8 });
  assert.equal(says(unsure), "80"); assert.ok(unsure.checks.some((c) => /covers diabetes and prediabetes/.test(c)));
  assert.equal(says(make({ labs: { a1c: 6 }, meds: "Insulin glargine" }, { proteinGPerKg: 0.8 })), "80–100");
  const low = make({ labs: { egfr: 22 } }, { proteinGPerKg: 0.8 });
  assert.equal(says(low), "80"); assert.ok(low.alerts.some((a) => /eGFR is 22/.test(a)));
  assert.equal(make({ conditions: ["t2dm"], labs: { egfr: 90 } }).targets.proteinHigh, null, "no kidney disease, no kidney range");
  for (const plan of [withDiabetes, low, unsure]) assert.ok(!plan.alerts.some((a) => /For your review: the protein amount/.test(a)), "the amount is settled");
});
