import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { buildNutritionPlan, fuelTargets, readBlueprint, renderProviderSheet, toYou } from "../provider/nutrition-patient-plan.mjs";
import { MEALS } from "../provider/nutrition-food-data.mjs";
import { AVOID_TERMS, QUESTION_USES } from "../provider/nutrition-plan-rules.mjs";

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
  assert.ok(section(plan.html, "copper"), "zinc brings its copper table");
});

test("brand-name supplements in a Blueprint reach the right food table", () => {
  const fuel = { patientName: "Alex", heightIn: 65, weightLb: 135.6, age: 42, sex: "female", activityFactor: 1.375, goal: "maintain" };
  const plan = buildNutritionPlan(inputFor("BHW0000", { blueprint: readBlueprint(madeUpBlueprint(fuel, [["OptiFerin-C", "1 capsule"], ["Homocysteine Factors", "1 capsule"]])) }), template);
  assert.match(visible(section(plan.html, "iron")), /OptiFerin-C, 1 capsule, is in your Health Blueprint/);
  assert.match(visible(section(plan.html, "bvits")), /Homocysteine Factors, 1 capsule/);
});

test("three made-up patients: complete, clean, and traced to a finding", () => {
  for (const id of Object.keys(studio.PATIENT_REGISTRY)) {
    const plan = buildNutritionPlan(inputFor(id), template), text = visible(plan.html);
    assert.equal(plan.stopped, false, id);
    assert.deepEqual(plan.missing, [], `${id}: fields without a value`);
    lacks(plan.html, /\[\[|<!--|data-avoid|undefined|NaN|\[object/, id);
    lacks(text, /\b(never|always|must|guaranteed?|cure[sd]?)\b/i, id);
    lacks(plan.html, /PSCM|PREVENT-?ND/i, id);
    lacks(text, /BHW000\d/, `${id}: no record number on the patient's file`);
    assert.ok(plan.trace.length > 30 && plan.trace.every((t) => t.section && t.item && t.source), id);
    for (const [, href] of plan.html.matchAll(/<a href="#(\w+)"/g)) assert.ok(plan.html.includes(`id="${href}"`), `${id}: menu link ${href}`);
    const numbers = [...plan.html.matchAll(/<span class="num">(\d+)<\/span>/g)].map((m) => Number(m[1]));
    assert.deepEqual(numbers, numbers.map((_, i) => i + 1), `${id}: section numbers`);
    assert.ok(renderProviderSheet(plan).includes("What the plan says, and the finding behind it"));
  }
});

test("no nutrient table without a finding, and no on-target lab as a reason", () => {
  const plan = buildNutritionPlan({ patient: { name: "Pat Sample", sex: "male", age: 40, weightKg: 75, heightCm: 178 }, answers: { "goals.primary": ["General Wellbeing"] }, conditions: [], labs: { ferritin: 80, b12: 800, vitd: 60, a1c: 5.0, crp: 0.5, egfr: 95, k: 4.2, hgb: 14.8 }, meds: "" }, template);
  for (const id of ["iron", "zinc", "b12", "vitd", "magnesium", "omega", "choline", "selenium", "copper", "potassium", "calcium", "ferment", "gut", "kidney", "sugar"]) assert.equal(section(plan.html, id), "", id);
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
  lacks(text.replace(/64 oz( a day)?|24–48 oz \(3–6 cups\)|That's about 8 cups|One or two more cups/g, ""), /\bcalories?\b|≈|\d+ (g|mg|oz|cups?|tsp|Tbsp)\b(?! (a day Water|a day\. ))|½|¼ cup|weight loss|smaller amounts/i);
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

test("high potassium with kidney disease keeps the day within limits", () => {
  const plan = buildNutritionPlan(inputFor("BHW0002"), template);
  assert.ok(plan.day.totals.potassium <= 2200);
  assert.ok(plan.day.totals.protein <= plan.targets.protein * 1.1);
  lacks(visible(`<body>${section(plan.html, "meals")}${section(plan.html, "day")}`), /banana|spinach|sweet potato|avocado|chicken|salmon|turkey/i);
  assert.match(visible(section(plan.html, "sugar")), /apple or cranberry juice/);
  assert.ok(plan.alerts.some((a) => /Metformin with eGFR 38/.test(a)));
});

test("the studio builds the patient's file from the same data, in the browser only", async () => {
  for (const id of ["patient-plan-card", "patient-plan-blueprint", "patient-plan-open", "patient-plan-print", "patient-plan-download", "patient-plan-sheet", "lab-homocysteine", "lab-rbcmg", "lab-zinc", "lab-tg"]) assert.ok(studioHtml.includes(`id="${id}"`), id);
  assert.match(studioHtml, /window\.bhwPatientPlan\.targets\(d\)/);
  const card = await read("nutrition-patient-plan-studio.mjs");
  assert.equal((card.match(/fetch\(/g) || []).length, 1, "the template is the only thing it loads");
});
