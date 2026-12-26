// Turns the nutrition assessment, chart values and the Health Blueprint into the patient's nutrition plan,
// plus a provider sheet that shows the finding behind each item.
import { MEALS } from "./nutrition-food-data.mjs";
import { fillTemplate, readFoodRows, escapeHtml as esc } from "./nutrition-plan-template.mjs";
import { AVOID_TERMS, HERITAGE, MED_NOTES, OPTIMAL, PRACTICES, QUESTION_USES, UPGRADES } from "./nutrition-plan-rules.mjs";

const arr = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]);
const str = (v) => (Array.isArray(v) ? v.join(", ") : String(v ?? "")).trim();
const NONE = /^\s*(none|no one|nobody|no|nope|n\/?a|nothing|not applicable|unsure|not sure|decline(d)?)\b[\s.]*$/i;
const said = (v) => { const s = str(v); return s && !NONE.test(s) ? s : ""; };
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
// Turns a patient's own words around so they read right when we say them back: "my mom's soup" becomes "your mom's soup".
export const toYou = (s) => s.replace(/\bI'm\b/g, "you're").replace(/\bI am\b/g, "you are").replace(/\bI've\b/g, "you've").replace(/\bI\b/g, "you").replace(/\bmy\b/gi, "your").replace(/\bme\b/g, "you").replace(/\bmine\b/g, "yours");
// Eating disorder history: foods are named without amounts.
const noAmount = (s) => s.replace(/(?:\d+|[¼½¾⅓⅔⅛])(?:[–-]?(?:\d+|[¼½¾⅓⅔⅛]))*\s*(?:(?:cups?|oz|tbsp|tsp|cans?|slices?|small|medium|large)\b\s*)*(?:of\s+)?/gi, "").replace(/\s+/g, " ").replace(/\s,/g, ",").trim();
const uniq = (list) => [...new Set(list.filter(Boolean))];
const cap = (s) => (s && !/^hs-CRP/.test(s) ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const lower1 = (s) => (s && !/^[A-Z]{2}|^I\b|^I'/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const joinAnd = (list) => (list.length < 2 ? list.join("") : list.length === 2 ? list.join(" and ") : `${list.slice(0, -1).join(", ")}, and ${list.at(-1)}`);
const oneSentence = (s) => s.replace(/\s+/g, " ").replace(/[.\s]+$/, "");
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const round5 = (n) => Math.round(n / 5) * 5;

// ------------------------------------------------------------------ Blueprint
// Same calculation as the "fuel-config" block in the Health Blueprint, so the two files can't show different numbers.
const GOAL_WORDS = { lose: "lose weight gradually, protecting muscle", gain: "gain weight, muscle first", maintain: "maintain your weight and rebuild" };
export function fuelTargets(cfg = {}) {
  const h = num(cfg.heightIn), w = num(cfg.weightLb), a = num(cfg.age), act = num(cfg.activityFactor);
  if (!h || !w || !a || !act || !["female", "male"].includes(cfg.sex) || !GOAL_WORDS[cfg.goal]) return null;
  const kg = w / 2.2046, cm = h * 2.54;
  const bmr = 10 * kg + 6.25 * cm - 5 * a + (cfg.sex === "male" ? 5 : -161);
  const tdee = bmr * act;
  let t = tdee;
  if (cfg.goal === "lose") t = tdee - Math.min((num(cfg.rateLbPerWeek) || 1) * 500, tdee * 0.25);
  else if (cfg.goal === "gain") t = tdee + (num(cfg.surplusKcal) || 300);
  const floor = num(cfg.minCalories) || (cfg.sex === "male" ? 1500 : 1200);
  t = Math.round(Math.max(t, floor) / 50) * 50;
  let p = Math.round(((num(cfg.proteinGPerKg) || 1.2) * (num(cfg.proteinRefWeightLb) || w)) / 2.2046);
  if (num(cfg.proteinMinG) && p < cfg.proteinMinG) p = cfg.proteinMinG;
  if (num(cfg.proteinMaxG) && p > cfg.proteinMaxG) p = cfg.proteinMaxG;
  let f = Math.round((t * (num(cfg.fatPct) || 0.3)) / 9), c = Math.round((t - p * 4 - f * 9) / 4);
  if (num(cfg.carbMaxG) && c > cfg.carbMaxG) { f = Math.round(f + ((c - cfg.carbMaxG) * 4) / 9); c = cfg.carbMaxG; }
  return { kcal: t, protein: p, fat: f, carbs: Math.max(0, c), fiber: num(cfg.fiberG) || Math.round((14 * t) / 1000), waterOz: num(cfg.waterOz), meals: num(cfg.mealsPerDay) || 3, bmr: Math.round(bmr), tdee: Math.round(tdee) };
}

const untag = (html = "") => html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, " ").trim();
const filled = (s) => s && !s.includes("[[");
// Reads a finished Health Blueprint (the Opal & Ironstone file) so doses, targets and the eating pattern carry over as written.
export function readBlueprint(html) {
  const source = String(html || "").replace(/<!--[\s\S]*?-->/g, "");
  const out = { fuel: null, supplements: [], pattern: null, takeBreak: [], buildWith: [], problems: [] };
  const cfg = source.match(/<script type="application\/json" id="fuel-config">([\s\S]*?)<\/script>/);
  if (cfg) { try { out.fuel = JSON.parse(cfg[1]); } catch { out.problems.push("The Blueprint's target numbers couldn't be read."); } }
  if (!out.fuel || !fuelTargets(out.fuel)) { out.fuel = null; out.problems.push("The Blueprint has no finished daily targets."); }
  let when = "";
  for (const m of source.matchAll(/<div class="time">([\s\S]*?)<\/div>|<div class="supp"><h4>([\s\S]*?)<\/h4><span class="dose">([\s\S]*?)<\/span>/g)) {
    if (m[1] !== undefined) { when = untag(m[1].replace(/<b>/g, ", <b>")).replace(/^,\s*|\s+,/g, (x) => (x.trim() === "," && x.startsWith(" ") ? "," : "")); continue; }
    const name = untag(m[2]), dose = untag(m[3]);
    if (filled(name) && filled(dose)) out.supplements.push({ name, dose, when: filled(when) ? when : "" });
  }
  const pattern = source.match(/<div class="pattern">([\s\S]*?)<\/ul>/);
  if (pattern) {
    const get = (label) => untag((pattern[1].match(new RegExp(`<b>${label}:</b>([\\s\\S]*?)</li>`)) || [])[1]);
    const name = untag((pattern[1].match(/<h3[^>]*>([\s\S]*?)<\/h3>/) || [])[1]);
    if (filled(name)) out.pattern = { name, eatMore: filled(get("Eat more")) ? get("Eat more") : "", eatLess: filled(get("Eat less")) ? get("Eat less") : "" };
  }
  const chips = (title) => [...((source.match(new RegExp(`<h4>${title}</h4>\\s*<div class="chips">([\\s\\S]*?)</div>`)) || [])[1] || "").matchAll(/<span class="chip[^"]*">([\s\S]*?)<\/span>/g)].map((m) => untag(m[1])).filter(filled);
  out.takeBreak = chips("Take a break from");
  out.buildWith = chips("Build your plate with");
  return out;
}

// ------------------------------------------------------------------ small readers
export function clockTimes(text) {
  const out = [];
  for (const m of str(text).matchAll(/(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)|\bnoon\b|\bmidnight\b/gi)) {
    if (/noon/i.test(m[0])) { out.push(720); continue; }
    if (/midnight/i.test(m[0])) { out.push(1440); continue; }
    const h = Number(m[1]) % 12;
    if (Number(m[1]) > 12) continue;
    out.push(h * 60 + Number(m[2] || 0) + (/p/i.test(m[3]) ? 720 : 0));
  }
  return out;
}
const clock = (min) => { const m = ((Math.round(min / 15) * 15) % 1440 + 1440) % 1440, h = Math.floor(m / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };

const GROUP_WORDS = { fish: /\bfish\b|seafood/i, shellfish: /shell-?fish|seafood/i, dairy: /dairy|lactose|\bmilk\b|whey|casein/i, treenut: /\bnuts\b|tree ?nuts?/i, soy: /soy/i, citrus: /citrus/i, cruciferous: /cruciferous/i, legume: /beans?|legumes?/i };
function readAvoids(answers, conditions, blueprint) {
  const items = new Map(), practiceTags = new Set(), tags = new Set(), words = [], unread = [], notes = [];
  const add = (term, kind, source, words) => {
    const old = items.get(term.id), rank = { strict: 3, pause: 2, preference: 1 };
    if (!old || rank[kind] > rank[old.kind]) items.set(term.id, { ...term, kind, source, words });
    term.tags.forEach((t) => tags.add(t));
  };
  const named = (word, kind, source, text) => {
    const stem = word.toLowerCase().replace(/ies$/, "y").replace(/(oes|ches|shes)$/, (e) => e.slice(0, -2)).replace(/s$/, "");
    words.push(stem.replace(/y$/, ""));
    items.set(`w:${stem}`, { id: `w:${stem}`, label: cap(word), tags: [], hides: "", instead: [], kind, source, words: text, word: stem });
  };
  const read = (value, kind, source) => {
    const text = said(value);
    if (!text) return;
    if (/\b(not|no longer|except|but (i )?can|fine with|okay with|ok with|unless|outgrew)\b/i.test(text)) unread.push({ text, source, why: "The wording has an exception in it. The foods it names were left out to be safe; please check." });
    let rest = text;
    if (kind !== "strict") rest = rest.replace(/\b(cottage|cream|blue|goat|parmesan|swiss|american) cheese\b/gi, (m) => { named(m.toLowerCase(), kind, source, text); return " "; });
    for (const term of AVOID_TERMS) {
      const found = rest.match(new RegExp(term.re.source, "gi"));
      if (!found) continue;
      // Outside an allergy, one named food (tuna) leaves out that food, not its whole group (fish).
      const wide = GROUP_WORDS[term.id];
      if (kind !== "strict" && wide && !found.some((f) => wide.test(f))) { found.forEach((f) => named(f.toLowerCase(), kind, source, text)); rest = rest.replace(new RegExp(term.re.source, "gi"), " "); continue; }
      const label = term.id === "onion" && !/fodmap/i.test(text) && kind !== "strict" ? (!/garlic/i.test(text) ? "Onion" : !/onion/i.test(text) ? "Garlic" : term.label) : term.label;
      add({ ...term, label }, kind, source, text);
      rest = rest.replace(new RegExp(term.re.source, "gi"), " ");
    }
    for (const part of rest.split(/[,;/.()]|\band\b|\bor\b/i)) {
      const word = part.replace(/\b(intoleran(ce|t)|sensitiv(ity|e)|allerg(y|ic|ies)|foods?|meals?|raw|high|low|fat|especially|sometimes|very|to|my|the|all|any|a|of|with|causes?|bloating|gas|hives|rash|swelling|reaction|in|small|large|amounts?|disease|diagnosed|years? ago)\b/gi, " ").replace(/[^a-z' -]/gi, " ").replace(/\s+/g, " ").trim();
      if (word.length < 3 || NONE.test(word)) continue;
      named(word, kind, source, text);
      if (kind === "strict") unread.push({ text: word, source, why: "Not in the food list. Foods with this word in the name were left out; please check ingredients by hand." });
    }
  };
  read(answers["gi.diagnosed_allergies"], "strict", "Allergy you were diagnosed with");
  read(answers["gi.intolerances"], "pause", "Intolerance you told us about");
  read(answers["gi.trigger_foods"], "pause", "You told us it brings on symptoms");
  read(answers["sensory.disliked_exclusions"], "preference", "You asked us to leave it out");
  arr(blueprint?.takeBreak).forEach((f) => read(f, "pause", "Paused in your Health Blueprint"));
  if (conditions.includes("celiac") || arr(answers["assimilation.history"]).includes("Celiac disease (diagnosed)")) add(AVOID_TERMS.find((t) => t.id === "gluten"), "strict", "Celiac disease in your chart", "celiac");
  else if (conditions.includes("thyroid_ai")) add(AVOID_TERMS.find((t) => t.id === "gluten"), "pause", "Part of your autoimmune thyroid plan", "autoimmune thyroid");
  const practice = said(answers["culture.religious_ethical"]);
  if (practice) {
    for (const p of PRACTICES) if (p.re.test(practice)) { p.tags.forEach((t) => { tags.add(t); practiceTags.add(t); }); notes.push(p.note); }
    if (/\b(no|without) eggs?\b/i.test(practice)) tags.add("egg");
    if (!notes.length) notes.push(`You told us: “${oneSentence(practice)}.” We'll plan around it with you.`);
  }
  return { items: [...items.values()], practiceTags, tags, words: uniq(words), unread, practiceNotes: notes, practice };
}

// ------------------------------------------------------------------ plan
const FULL = { "Improve Energy": "energy", "Digestive Comfort": "gut comfort", "Muscle Strength / Preservation": "strength", "Glucose Stability": "blood sugar", "Cognition / Attention": "focus", "Weight / Fat Loss": "weight", "Sleep Quality & Recovery": "sleep", "General Wellbeing": "overall health" };

export function buildNutritionPlan(input, template) {
  const a = input.answers || {};
  const pt = input.patient || {};
  const labs = Object.fromEntries(Object.entries(input.labs || {}).map(([k, v]) => [k, num(v)]));
  const cond = arr(input.conditions);
  const bp = input.blueprint || null;
  const sexKey = /^male/.test(pt.sex || "") ? "male" : "female";
  const pregnant = pt.sex === "pregnant_lactating" || cond.includes("pregnant");
  const age = num(pt.age), kg = num(pt.weightKg), cm = num(pt.heightCm);
  const first = pt.firstName || str(pt.name).split(" ")[0] || "there";
  const fullName = pt.name || [pt.firstName, pt.lastName].filter(Boolean).join(" ");
  const meds = [str(input.meds), said(a["medications.reconcile"])].filter(Boolean).join("; ");
  const goals = arr(a["goals.primary"]), screen = arr(a["physiology.screen"]), signs = arr(a["nutrient.manifestations"]).filter((x) => !/^None/.test(x));
  const gi = arr(a["gi.symptoms_list"]).filter((x) => x !== "None"), eatBarriers = arr(a["appetite.eating_barriers"]).filter((x) => x !== "None of these");
  const history = arr(a["assimilation.history"]), support = arr(a["assimilation.support"]), exec = arr(a["exec_func.barriers"]).filter((x) => x !== "None"), helpful = arr(a["exec_func.helpful_supports"]);
  const intero = arr(a["interoception.signals"]).filter((x) => !/^Clear/.test(x));
  const trace = [], alerts = [], checks = [];
  const use = (section, item, because, source) => trace.push({ section, item, because, source });

  // ---- stops: no patient plan goes out until these are handled
  const stops = [];
  if (arr(input.redFlags).length) stops.push("An urgent symptom is checked on the safety screen.");
  if (/^Yes/.test(str(a["gi.dysphagia_screen"]))) stops.push("Frequent trouble swallowing or coughing with food (Q65). A swallowing check comes before food textures are planned.");
  const alarm = arr(a["gi.alarm_check"]);
  if (alarm.some((x) => /Blood|vomiting/.test(x))) stops.push(`Alarm symptom reported (Q64): ${alarm.filter((x) => /Blood|vomiting/.test(x)).join(", ")}.`);
  if (age !== null && age < 18) stops.push("Under 18. Adult targets don't apply, so this patient needs the pediatric plan.");
  if (stops.length) {
    // The clinician report can still show targets for an adult; the patient gets nothing until the stops are cleared.
    const cleared = age === null || age >= 18 ? buildNutritionPlan({ ...input, redFlags: [], answers: { ...a, "gi.dysphagia_screen": "No", "gi.alarm_check": [] } }, "") : null;
    return { stopped: true, stops, trace, alerts, checks, html: null, targets: cleared?.targets || null, fromBlueprint: cleared?.fromBlueprint };
  }

  const gentle = cond.includes("ed_history");
  const items = (m) => (gentle ? m.items.map(noAmount) : m.items);
  const ckd = cond.includes("ckd") || (labs.egfr !== null && labs.egfr !== undefined && labs.egfr < 60);
  const highK = labs.k !== null && labs.k !== undefined && labs.k > 5;
  const kidney = ckd || highK;
  const hf = cond.includes("hf");
  const diabetes = cond.includes("t2dm");
  const bariatric = cond.includes("bariatric") || history.includes("Gastric or bariatric surgery");
  const ppi = /omeprazole|pantoprazole|esomeprazole|lansoprazole|rabeprazole|famotidine/i.test(meds) || support.includes("PPI / Acid-suppressing drug");
  const metformin = /metformin/i.test(meds);
  const unplannedLoss = /unintentionally/.test(str(a["weight.change_6mo"])) || /^No\b/.test(str(a["weight.intentional"])) || screen.some((x) => /Unintentional/.test(x)) || alarm.includes("Unintentional weight loss");
  const lowIntake = /half|Less than/.test(str(a["appetite.meal_completion"])) || /Reduced/.test(str(a["appetite.two_weeks"])) || screen.includes("Early fullness / reduced appetite");
  const early = /Occasionally|Frequently/.test(str(a["appetite.early_satiety"])) || screen.includes("Early fullness / reduced appetite") || bariatric;
  const chewing = eatBarriers.some((x) => /Chewing/.test(x)) || /Occasionally/.test(str(a["gi.dysphagia_screen"]));
  const bmi = kg && cm ? kg / (cm / 100) ** 2 : null;
  const avoid = readAvoids(a, cond, bp);
  const avoidTags = avoid.tags;
  const nameBlocked = (text) => avoid.words.some((w) => text.toLowerCase().includes(w));
  const fits = (tags) => !arr(tags).some((t) => avoidTags.has(t));
  const okOption = (tagText, text = "") => fits(String(tagText).split(" ").filter(Boolean)) && !nameBlocked(text) && !(highK && /highk/.test(tagText));
  avoid.unread.forEach((u) => checks.push(`${u.source}: “${u.text}.” ${u.why}`));

  // ---- targets
  const wantsLoss = goals.includes("Weight / Fat Loss") || /fat loss/i.test(str(a["weight.preferred_direction"]));
  const lossBlocked = pregnant || gentle || unplannedLoss || lowIntake || cond.includes("frailty") || (bmi !== null && bmi < 20);
  const older = age !== null && age >= 65;
  const suggested = suggestFuel();
  const fuel = bp?.fuel && fuelTargets(bp.fuel) ? bp.fuel : suggested;
  const fromBlueprint = fuel === bp?.fuel;
  const T = fuelTargets(fuel);
  function suggestFuel() {
    if (!kg || !cm || !age) return null;
    const goal = !lossBlocked && wantsLoss && bmi >= 25 ? "lose" : (unplannedLoss || cond.includes("frailty") || (bmi !== null && bmi < 18.5)) && !pregnant ? "gain" : "maintain";
    const refKg = bmi > 30 ? 25 * (cm / 100) ** 2 + 0.25 * (kg - 25 * (cm / 100) ** 2) : kg;
    const activity = str(a["function.activity"]);
    const small = early || lowIntake || bariatric;
    return {
      heightIn: +(cm / 2.54).toFixed(1), weightLb: +(kg * 2.2046).toFixed(1), age, sex: sexKey, goal,
      activityFactor: num(input.activityFactor) || (cond.includes("frailty") || /sit|desk|none|little|not much/i.test(activity) || !activity ? 1.2 : 1.375),
      rateLbPerWeek: goal === "lose" ? 0.75 : null, surplusKcal: goal === "gain" ? 300 : null, minCalories: null,
      proteinGPerKg: ckd ? 0.8 : goal === "gain" || cond.includes("frailty") ? 1.3 : 1.2,
      proteinRefWeightLb: +(refKg * 2.2046).toFixed(1), proteinMinG: bariatric && !ckd ? 60 : null, proteinMaxG: null,
      fatPct: 0.3, carbMaxG: null, fiberG: gi.includes("Post-meal bloating") ? 22 : null,
      waterOz: hf || (labs.egfr && labs.egfr < 30) ? null : Math.max(48, Math.min(96, Math.round((kg * 30) / 29.57 / 4) * 4)), mealsPerDay: small ? 5 : 3,
    };
  }
  const goalKind = fuel?.goal || "maintain";
  const waterText = hf ? "the amount your heart team set" : T?.waterOz ? `${T.waterOz} oz a day` : "the amount your care team set";
  const kLimit = highK ? 2200 : null;
  const mealCount = T?.meals || (early ? 5 : 3);
  const perMeal = T ? (mealCount >= 5 ? `about ${round5((T.protein * 0.28))} g at meals and ${round5(T.protein * 0.1)} g at snacks` : ckd ? `about ${round5(T.protein / 3)} g a meal` : `about ${round5(T.protein * 0.28)}–${round5(T.protein * 0.33)} g a meal`) : "";
  if (T) use("Daily targets", gentle ? "Numbers left out" : `${fmt(T.kcal)} calories, ${T.protein} g protein, ${T.fiber} g fiber, ${waterText} water`, fromBlueprint ? "Copied from the Health Blueprint" : "Worked out with the Blueprint's formula from chart height, weight, age, and activity", fromBlueprint ? "Blueprint fuel plan" : "Chart + Q122");
  if (T && bp?.fuel && suggested) {
    if (Math.abs(fuelTargets(suggested).protein - T.protein) > 15) checks.push(`Protein: the Blueprint says ${T.protein} g; the assessment suggests about ${fuelTargets(suggested).protein} g. The plan uses the Blueprint.`);
    if (goalKind === "lose" && lossBlocked) checks.push("The Blueprint sets a weight-loss goal, but the assessment shows a reason to wait (unplanned loss, low intake, frailty, pregnancy, or low BMI). Please review before this goes out.");
    if (num(bp.fuel.weightLb) && kg && Math.abs(bp.fuel.weightLb - kg * 2.2046) > 5) checks.push(`Weight in the Blueprint (${bp.fuel.weightLb} lb) and the chart (${Math.round(kg * 2.2046)} lb) differ.`);
  }

  // ---- lab helpers, read against BHW targets
  const goalText = (key) => { const g = OPTIMAL[key].goal; return typeof g === "string" ? g : g[sexKey]; };
  const isLow = (key) => { const v = labs[key], o = OPTIMAL[key].low; return v !== null && v !== undefined && o !== undefined && v < (typeof o === "object" ? o[sexKey] : o); };
  const isHigh = (key) => { const v = labs[key], o = OPTIMAL[key].high; return v !== null && v !== undefined && o !== undefined && v > o; };
  const labChip = (key, cls = "p") => `<span class="lc ${cls}">${esc(OPTIMAL[key].label)} ${esc(labs[key])}${key === "a1c" ? "%" : ""} · BHW goal ${esc(goalText(key))}</span>`;
  const labWords = (key) => `${OPTIMAL[key].label} ${labs[key]}${key === "a1c" ? "%" : ` ${OPTIMAL[key].unit}`} (BHW goal ${goalText(key)})`;
  const toldChip = (text) => `<span class="lc w">You told us: ${esc(lower1(text))}</span>`;
  const chartChip = (text) => `<span class="lc">${esc(text)}</span>`;

  // ---- supplements in the Blueprint, matched to food tables
  const supps = arr(bp?.supplements);
  const SUPP = { iron: /\biron\b|ferrous|optiferin/i, magnesium: /magnesium/i, zinc: /\bzinc\b/i, b12: /b-?12|cobalamin/i, folate: /folate|folic|methylfolate/i, bvits: /homocysteine|b[- ]?complex|\bb-?6\b|\bb-?2\b|\bb-?1\b|thiamin|riboflavin|niacin/i, vitc: /vitamin c\b|ascorb/i, vitd: /vitamin d|\bd-?3\b/i, calcium: /calcium/i, omega: /omega|fish oil|epa/i, quercetin: /quercetin/i, selenium: /selenium/i, copper: /copper/i, choline: /choline/i, fiber: /fiber|phgg|psyllium|fiber|guar/i, ferment: /probiotic|lactobac|bifido/i, potassium: /potassium/i };
  const suppFor = (id) => supps.find((s) => SUPP[id]?.test(s.name));
  const doseIn = (s, unit) => {
    if (!s) return null;
    const m = s.dose.replace(/,/g, "").match(/(\d+(?:\.\d+)?)(?:\s*[–-]\s*(\d+(?:\.\d+)?))?\s*(mg|mcg|iu|g)\b/i);
    if (!m) return null;
    const v = m[2] ? (Number(m[1]) + Number(m[2])) / 2 : Number(m[1]), u = m[3].toLowerCase();
    if (u === unit) return v;
    if (unit === "mg" && u === "g") return v * 1000;
    if (unit === "g" && u === "mg") return v / 1000;
    if (unit === "mcg" && u === "mg") return v * 1000;
    return unit === "iu" && u === "mcg" ? v * 40 : null;
  };

  // ---- which nutrient tables, and why
  const F = sexKey === "female", post = pt.sex === "female_post" || (F && age >= 51);
  const RDA = { fiber: [T?.fiber || 25, "g"], protein: [T?.protein || 70, "g"], iron: [pregnant ? 27 : F && !post ? 18 : 8, "mg"], magnesium: [F ? (age > 30 ? 320 : 310) : age > 30 ? 420 : 400, "mg"], zinc: [pregnant ? 11 : F ? 8 : 11, "mg"], b12: [2.4, "mcg"], folate: [pregnant ? 600 : 400, "mcg"], vitc: [F ? 75 : 90, "mg"], vitd: [age > 70 ? 800 : 600, "iu"], calcium: [(F && age > 50) || age > 70 ? 1200 : 1000, "mg"], potassium: [F ? 2600 : 3400, "mg"], selenium: [55, "mcg"], copper: [0.9, "mg"], choline: [pregnant ? 450 : F ? 425 : 550, "mg"], omega: [0.5, "g"] };
  const UNIT = { iu: "IU" }; const unitOf = (u) => UNIT[u] || u;
  const why = {};
  const because = (id, text, source) => { (why[id] ||= []).push({ text, source }); };
  because("fiber", T && !gentle ? `your goal is about ${T.fiber} g a day` : "it feeds your gut and keeps you regular", "Targets");
  if (/0–1/.test(str(a["plants.veg_servings"]))) because("fiber", "you told us you get 0–1 servings of vegetables a day", "Q33");
  if (/Fewer than 10/.test(str(a["plants.weekly_diversity"]))) because("fiber", "you told us you eat fewer than 10 different plants a week", "Q35");
  if (gi.includes("Constipation") || /Hard stools/.test(str(a["gi.bowel_pattern"]))) because("fiber", "you told us about constipation", "Q61, Q63");
  because("protein", T && !gentle ? `your goal is about ${T.protein} g a day` : "it keeps you strong and steady", "Targets");
  if (/0–1/.test(str(a["protein.meals_with_protein"]))) because("protein", "you told us protein shows up at one meal or fewer", "Q30");
  if (isLow("ferritin")) because("iron", [labWords("ferritin"), isLow("hgb") && labWords("hgb")].filter(Boolean).join(" and "), "Lab");
  else if (isLow("hgb")) checks.push(`${labWords("hgb")}, with ferritin ${labs.ferritin ?? "not drawn"}. Iron foods weren't added, since low iron isn't shown. Please look for another cause.`);
  if (pregnant) { because("iron", "iron needs go up in pregnancy", "Chart"); because("folate", "folate needs go up in pregnancy", "Chart"); because("choline", "choline needs go up in pregnancy", "Chart"); }
  if (isLow("rbcmg")) because("magnesium", labWords("rbcmg"), "Lab");
  const magSigns = signs.filter((x) => /cramps|twitching|Restless/.test(x));
  if (magSigns.length) because("magnesium", `you told us about ${joinAnd(magSigns.map(lower1))}`, "Q110");
  if (isLow("zinc")) because("zinc", labWords("zinc"), "Lab");
  const zincSigns = signs.filter((x) => /taste|ulcers|Hair shedding/.test(x));
  if (/slow|delayed/.test(str(a["immune.healing"]))) because("zinc", "you told us cuts heal slowly", "Q108");
  else if (zincSigns.length) because("zinc", `you told us about ${joinAnd(zincSigns.map(lower1))}`, "Q110");
  if (isLow("b12")) because("b12", labWords("b12"), "Lab");
  if (ppi) because("b12", "your acid-lowering medicine makes food B12 harder to absorb", "Medicine list, Q114");
  if (metformin) because("b12", "metformin can lower B12 over time", "Medicine list");
  if (avoidTags.has("meat") || avoidTags.has("animal")) because("b12", "B12 comes from animal foods, and you leave out some or most of them", "Q68");
  if (isHigh("homocysteine")) { because("folate", labWords("homocysteine"), "Lab"); because("bvits", `${labWords("homocysteine")}: B6, folate, and B12 clear it together`, "Lab"); }
  const bSigns = signs.filter((x) => /corners|tongue|Numbness|Tingling|Burning/.test(x));
  if (bSigns.length) because("bvits", `you told us about ${joinAnd(bSigns.map(lower1))}`, "Q110");
  if (goals.includes("Improve Energy") && screen.includes("Persistent fatigue / low energy")) because("bvits", "you told us about ongoing tiredness, and these help turn food into energy", "Q1, Q98");
  if (why.iron) because("vitc", "it helps you absorb iron from plants", "Follows iron");
  if (signs.includes("Easy bruising") || /slow|delayed/.test(str(a["immune.healing"]))) because("vitc", "you told us about easy bruising or slow healing", "Q108, Q110");
  if (isLow("vitd")) because("vitd", labWords("vitd"), "Lab");
  if (cond.includes("osteopenia")) { because("calcium", "low bone density in your chart", "Chart"); because("vitd", "low bone density in your chart", "Chart"); }
  if (!ckd && avoidTags.has("dairy")) because("calcium", "you leave out dairy, so calcium has to come from other foods", "Q58–Q60");
  if (!ckd && bariatric) because("calcium", "less calcium is absorbed after your surgery", "Chart, Q112");
  if (isHigh("tg")) because("omega", labWords("tg"), "Lab");
  if (isHigh("crp")) because("omega", labWords("crp"), "Lab");
  if (goals.includes("Cognition / Attention") && !arr(a["protein.source_frequency"]).includes("Fish / Seafood")) because("omega", "you told us focus is one of your goals, and fish isn't in your usual foods", "Q1, Q31");
  if (cond.includes("lipids")) because("omega", "cholesterol is on your health list", "Chart");
  if (cond.includes("thyroid_ai")) because("selenium", "your thyroid uses it to make active hormone", "Chart");
  if (cond.includes("masld")) because("choline", "it helps your liver move fat out", "Chart");
  if (!kidney && (cond.includes("htn") || cond.includes("dysautonomia")) && !/lisinopril|losartan|valsartan|spironolactone|olmesartan|benazepril|enalapril|ramipril|irbesartan|telmisartan/i.test(meds)) because("potassium", cond.includes("htn") ? "it helps lower blood pressure" : "salt and fluids work best with potassium and magnesium alongside", "Chart");
  for (const id of Object.keys(SUPP)) { const s = suppFor(id); if (s) because(id, `${s.name}, ${s.dose}, is in your Health Blueprint`, "Blueprint"); }
  if (why.zinc && suppFor("zinc")) because("copper", "you take zinc, and the two need to stay in balance", "Blueprint");
  const histamine = cond.includes("mcas");
  if (!why.ferment && !histamine && /Fewer than 10|10–19/.test(str(a["plants.weekly_diversity"])) && gi.length && !gi.includes("Post-meal bloating") && !MED_NOTES.some((m) => m.noFerment && m.re.test(meds))) because("ferment", "you told us about gut symptoms and a small mix of plant foods", "Q35, Q61");
  if (histamine) delete why.ferment;
  if (kidney) { delete why.potassium; if (!suppFor("calcium")) delete why.calcium; }
  if (labs.ferritin > 150) { if (suppFor("iron")) alerts.push(`Ferritin is ${labs.ferritin} and the Blueprint lists iron. Please confirm before this goes out.`); }
  if (labs.egfr && labs.egfr < 30 && suppFor("magnesium")) alerts.push("eGFR is under 30 and the Blueprint lists magnesium. Please confirm the dose.");
  if (highK && suppFor("potassium")) alerts.push("Potassium is high and the Blueprint lists potassium. Please confirm.");
  if (avoidTags.has("fish") && suppFor("omega") && avoid.items.some((i) => i.id === "fish" && i.kind === "strict")) alerts.push("Fish allergy and fish oil in the Blueprint. Please confirm the source (algae oil is an option).");

  // ---- meals
  const stove = arr(a["prep.kitchen_equipment"]).length === 0 || arr(a["prep.kitchen_equipment"]).some((x) => /Stove|Air fryer|Microwave/.test(x));
  const minutes = /Under 15/.test(str(a["prep.dinner_time_minutes"])) ? 15 : /15–30/.test(str(a["prep.dinner_time_minutes"])) ? 30 : 60;
  const cuisineText = `${str(a["culture.familiar_cuisines"])} ${str(a["culture.heritage_keep"])}`.toLowerCase();
  const CUISINE = { southern: /southern|soul|black american|african american|collard|grits|baltimore/, caribbean: /caribbean|jamaica|haiti|trinidad|jerk|plantain|island/, westafrican: /african(?! american)|nigeria|ghana|jollof|fufu/, latin: /latin|mexic|salvador|dominican|puerto|tortilla|taco/, southasian: /indian|south asian|pakistan|bangla|dal\b|chapati|roti|curry/, mediterranean: /mediterr|greek|italian|middle east|leban/, eastasian: /east asian|chinese|korean|japan|vietnam|thai|filipin/, american: /american/ };
  const CUISINE_NAME = { southern: "Southern", caribbean: "Caribbean", westafrican: "West African", latin: "Latin", southasian: "South Asian", mediterranean: "Mediterranean", eastasian: "East Asian" };
  const likes = Object.keys(CUISINE).filter((k) => CUISINE[k].test(cuisineText));
  const styles = arr(a["pattern.interested_styles"]);
  const EATS = [[/Poultry/, "chicken thigh turkeyg turkeyb", "poultry"], [/Fish/, "salmon salmoncan tuna sardine cod trout shrimp", "fish"], [/Eggs/, "egg", "eggs"], [/Greek Yogurt/, "greekyog cottage yogurt", "yogurt"], [/Beef/, "beef pork", "beef or pork"], [/Beans \/ Lentils/, "lentils blackbeans bep kidneybeans chickpeas whitebeans edamame", "beans and lentils"], [/Tofu/, "tofu edamame", "tofu"], [/Nuts \/ Seeds/, "almonds walnuts pumpkinseeds pb almondbutter chia flax", "nuts and seeds"], [/^Oats/, "oats", "oatmeal"], [/^Rice/, "rice brownrice", "rice"], [/^Bread/, "wwbread whitebread", "bread"], [/^Pasta/, "pasta wwpasta", "pasta"], [/Potatoes/, "potato sweetpotato", "potatoes"], [/Tortillas/, "corntort chapati", "flatbread"], [/Leafy/, "spinach collards kale romaine", "greens"], [/Berries/, "blueberries strawberries raspberries", "berries"]];
  const eatsText = [...arr(a["protein.source_frequency"]), ...arr(a["carbs.regular_foods"]), ...arr(a["plants.group_frequency"])];
  const eats = EATS.filter(([re, , word]) => eatsText.some((x) => re.test(x)) && !(word === "fish" && avoidTags.has("fish")));
  const safeText = said(a["sensory.safe_foods"]).toLowerCase();
  const textures = arr(a["sensory.eating_environment"]);
  const budgetTight = /Tight/.test(str(a["access.budget_tier"])) || /Sometimes|Often/.test(str(a["access.food_worry_12mo"])) || /Sometimes|Often/.test(str(a["access.food_ran_out_12mo"]));
  const reflux = gi.includes("Reflux / Heartburn") || eatBarriers.includes("Reflux / Heartburn") || cond.includes("gerd");
  const bloat = gi.includes("Post-meal bloating") || gi.includes("Excess gas") || cond.includes("ibs");
  const nutrientNeeds = ["iron", "magnesium", "zinc", "folate", "calcium", "omega", "vitd", "choline"].filter((k) => why[k]);
  const scoreMeal = (m) => {
    let s = 0; const reasons = [];
    const c = m.tags.filter((t) => likes.includes(t) && t !== "american");
    if (c.length) { s += 5; if (c[0] !== "mediterranean") reasons.push(`${CUISINE_NAME[c[0]]} cooking, which you named`); }
    const e = eats.find(([, keys]) => keys.split(" ").some((k) => m.foods.includes(k)));
    const eCount = eats.filter(([, keys]) => keys.split(" ").some((k) => m.foods.includes(k))).length;
    s += Math.min(3, eCount);
    if (safeText && m.foods.some((f) => safeText.includes(f.replace(/g$|can$/, "")) || (f === "egg" && /egg/.test(safeText)))) { s += 3; reasons.push("built on foods you said feel safe"); }
    if (m.minutes > minutes) s -= 1 + (m.minutes - minutes) / 4; else if (minutes <= 15 && m.minutes <= 10) reasons.push(`${m.minutes} minutes or less`);
    if (/Beginner/.test(str(a["prep.comfort_level"])) && m.minutes > 20) s -= 3;
    if (!stove && !m.tags.includes("assembly")) s -= 8;
    if (budgetTight) { if (m.tags.includes("budget")) { s += 2; reasons.push("easy on the budget"); } else s -= 2; }
    if (chewing) { if (m.tags.includes("soft")) { s += 4; reasons.push("soft and easy to chew"); } if (m.tags.includes("crunchy")) s -= 6; }
    if (early || eatBarriers.includes("Nausea")) { if (m.tags.includes("soft")) s += 1; }
    if (textures.some((t) => /textures/.test(t))) { if (m.tags.includes("mixed")) s -= 5; if (m.tags.includes("plain")) { s += 3; reasons.push("plain, with foods kept separate"); } }
    if (textures.includes("Strong smells") && m.tags.includes("smelly")) s -= 6;
    if (bloat) { if (m.avoid.includes("legume")) s -= 4; if (m.avoid.includes("onion")) s -= 2; if (m.avoid.includes("cruciferous")) s -= 2; if (m.tags.includes("warm") && m.tags.includes("soft")) { s += 2; reasons.push("warm, soft, and gentle on bloating"); } }
    if (reflux) { if (m.avoid.includes("tomato") || m.avoid.includes("citrus") || m.tags.includes("spicy")) s -= 5; }
    if (highK) {
      s -= Math.max(0, m.n.potassium - (m.slots.includes("S") ? 220 : 560)) / 60; s -= Math.max(0, m.n.phosphorus - 330) / 90;
      if (m.n.potassium <= (m.slots.includes("S") ? 220 : 560)) reasons.push("lower in potassium");
    } else if (ckd) {
      s -= Math.max(0, m.n.phosphorus - 330) / 90; s -= Math.max(0, m.n.protein - 27) / 5;
    } else {
      if (why.iron && m.n.iron >= 3 && m.n.iron < 9) { s += 2; reasons.push(gentle ? "a good source of iron" : `about ${m.n.iron} mg of iron`); }
      if (why.magnesium && m.n.magnesium >= 100) { s += 1.5; reasons.push("rich in magnesium"); }
      if (why.omega && m.n.omega >= 1) { s += 2; reasons.push(gentle ? "rich in omega-3" : `${m.n.omega.toFixed(1)} g of omega-3`); }
      if (why.calcium && m.n.calcium >= 250) { s += 1.5; reasons.push("a good source of calcium"); }
      if (m.n.protein >= (m.slots.includes("S") ? 10 : 25)) { s += 2; reasons.push(gentle ? "a good source of protein" : `${m.n.protein} g protein`); } else if (m.n.protein < (m.slots.includes("S") ? 5 : 13)) s -= 2;
    }
    if (cond.includes("htn") || kidney || hf) s -= Math.max(0, m.n.sodium - 350) / 80;
    if (diabetes || isHigh("a1c")) s -= Math.max(0, m.n.carbs - 50) / 10;
    if (styles.some((x) => /Plant-forward/.test(x)) && !m.avoid.includes("meat")) s += 1;
    if (e) reasons.push(`uses ${e[2]}, which you already eat`);
    return { m, s, reasons: uniq(reasons) };
  };
  const HIGH_K = ["banana", "spinach", "potato", "sweetpotato", "orange", "tomcan", "tomato", "avocado", "butternut", "kiwi", "prunes", "plantain", "collards", "pumpkinseeds"];
  const kidneyOk = (m) => !highK || (m.n.potassium <= (m.slots.includes("S") ? 380 : 640) && !m.foods.some((f) => HIGH_K.includes(f)));
  const skipMeals = arr(input.skipMeals);
  const pool = MEALS.filter((m) => !skipMeals.includes(m.id) && fits(m.avoid) && kidneyOk(m) && !nameBlocked(`${m.name} ${m.items.join(" ")}`)).map(scoreMeal).sort((x, y) => y.s - x.s);
  const slot = (code) => pool.filter((x) => x.m.slots.includes(code));
  const lowMeals = ["B", "L", "D", "S"].filter((c) => slot(c).length < 2);
  if (lowMeals.length) checks.push(`Few meals in the library fit this patient's food limits (${lowMeals.map((c) => ({ B: "breakfast", L: "lunch", D: "dinner", S: "snacks" }[c])).join(", ")}). Please add ideas by hand.`);

  // ---- one sample day: the closest match to the targets among meals that already fit the person
  const day = pickDay();
  function pickDay() {
    if (!T || !slot("B").length || !slot("L").length || !slot("D").length) return null;
    const top = (c, n) => slot(c).slice(0, n);
    const snacks = top("S", 9), combos = [];
    for (let i = 0; i < snacks.length; i++) for (let j = i + 1; j < snacks.length; j++) combos.push([snacks[i], snacks[j]]);
    if (mealCount < 5 || !combos.length) combos.push(...snacks.map((x) => [x]));
    let best = null;
    const DAY_KEYS = ["kcal", "protein", "fiber", "potassium", "phosphorus", ...nutrientNeeds];
    const grams = (m) => m.avoid.find((t) => /poultry|fish|beef|pork|soy|legume|egg|shellfish/.test(t)) || "";
    for (const b of top("B", 7)) for (const l of top("L", 9)) for (const d of top("D", 9)) {
      if (l.m.id === d.m.id || b.m.id === l.m.id || b.m.id === d.m.id) continue;
      for (const sn of combos) {
        if (sn.some((x) => [b.m.id, l.m.id, d.m.id].includes(x.m.id))) continue;
        for (const pl of ckd ? [1, 1.25] : [1, 1.5]) for (const pd of ckd ? [1, 1.25] : [1, 1.5]) {
          const parts = [[b, 1], [l, pl], [d, pd], ...sn.map((x) => [x, 1])];
          const n = total(parts, DAY_KEYS);
          const short = T.kcal - n.kcal; // up to 2 Tbsp of olive oil (about 240 calories) can be added on top
          let cost = (Math.max(0, -short, short - 230) / T.kcal) * 90 + (Math.max(0, Math.min(short, 230)) / T.kcal) * 15;
          cost += Math.max(0, T.protein - n.protein) / T.protein * 70 + Math.max(0, n.protein - T.protein * (ckd ? 1.02 : 1.12)) / T.protein * (ckd ? 140 : 70);
          cost += (Math.max(0, T.fiber - n.fiber) / T.fiber) * 25 + Math.max(0, n.fiber - T.fiber * 1.6) / T.fiber * 12;
          if (kLimit) cost += Math.max(0, n.potassium - kLimit) / 25;
          if (ckd) cost += Math.max(0, n.phosphorus - 1000) / 40;
          for (const k of nutrientNeeds) cost += Math.max(0, 1 - n[k] / (RDA[k]?.[0] || 1)) * 5;
          if (grams(l.m) && grams(l.m) === grams(d.m)) cost += 4;
          if (grams(b.m) && (grams(b.m) === grams(l.m) || grams(b.m) === grams(d.m))) cost += 3;
          if (l.m.foods[0] === d.m.foods[0]) cost += 6;
          if (b.m.foods[0] === l.m.foods[0] || b.m.foods[0] === d.m.foods[0]) cost += 4;
          const carbsShared = ["rice", "wwbread", "pasta"].filter((f) => l.m.foods.includes(f) && d.m.foods.includes(f)).length; cost += carbsShared * 2;
          cost += (pl > 1 ? 2 : 0) + (pd > 1 ? 1 : 0) + (early && (pl > 1 || pd > 1) ? 6 : 0);
          cost -= (b.s + l.s + d.s + sn.reduce((t, x) => t + x.s, 0)) * 0.9;
          if (!best || cost < best.cost) best = { cost, parts };
        }
      }
    }
    return best && { ...best, n: total(best.parts, Object.keys(MEALS[0].n)) };
  }
  function total(parts, keys) {
    const n = {};
    for (const k of keys) { let sum = 0; for (const [x, q] of parts) sum += (x.m.n[k] || 0) * q; n[k] = sum; }
    return n;
  }
  if (day && T && !gentle && day.n.kcal < T.kcal * 0.95 && !avoid.items.some((i) => i.id === "fried" && /fat|fatty/i.test(i.words))) {
    day.oil = Math.min(2, Math.max(1, Math.round((T.kcal - day.n.kcal) / 119)));
    day.n.kcal += 119 * day.oil; day.n.fat += 13.5 * day.oil;
  }
  if (day && !gentle) {
    if (Math.abs(day.n.kcal - T.kcal) > T.kcal * 0.12) checks.push(`The sample day adds up to about ${fmt(day.n.kcal)} calories against a goal of ${fmt(T.kcal)}. Please adjust portions.`);
    if (day.n.protein < T.protein * 0.88) checks.push(`The sample day gives about ${Math.round(day.n.protein)} g protein against a goal of ${T.protein} g.`);
    if (ckd && day.n.protein > T.protein * 1.12) checks.push(`The sample day gives about ${Math.round(day.n.protein)} g protein, over the kidney goal of ${T.protein} g.`);
    if (kLimit && day.n.potassium > kLimit) checks.push(`The sample day has about ${fmt(day.n.potassium)} mg potassium, over the ${fmt(kLimit)} mg limit.`);
  }

  // ------------------------------------------------------------------ page content
  const L = {}, X = {}, M = {}, flags = { sample: Boolean(input.sample), draft: Boolean(input.draft) };
  const goalWords = said(a["goals.success_measure"]) || said(a["goals.top_priority"]);
  const topGoals = goals.map((g) => FULL[g]).filter(Boolean);
  X.full_name = fullName; X.first_name = first; X.date = input.date || ""; X.reviewed = input.draft ? "For review by Amaris Murray, CRNP." : "Reviewed by Amaris Murray, CRNP.";
  X.hero_lead = `Thank you for sharing so much about how you eat and how you feel. ${topGoals.length ? `You told us ${joinAnd(topGoals.slice(0, 3))} ${topGoals.length > 1 ? "matter" : "matters"} most to you right now, so that's where this plan starts.` : "This plan starts from what you told us."} It keeps foods you already like, and it shows how to use them.`;

  // -- why this plan
  const cards = [];
  const card = (c) => { if (cards.length < 7) { cards.push(c); use("Why this plan", c.title, untag(c.chips_html), c.source); } };
  const tired = screen.includes("Persistent fatigue / low energy");
  if (isLow("ferritin")) card({ tag: "Iron", title: labs.ferritin < 40 ? "Your iron stores are running low" : "Your iron stores are a little under our goal", text: `Iron carries oxygen to your cells and helps them make energy. ${ppi ? "Your stomach medicine lowers the acid that frees iron from food. " : ""}${lowIntake ? "Smaller meals bring in less of it. " : ""}${labs.ferritin < 40 ? "When stores run low, energy, hair, and nails are often the first to feel it." : "Food is a good place to build this back."}`, chips_html: [isLow("ferritin") && labChip("ferritin"), isLow("hgb") && labChip("hgb", "w"), tired && toldChip("ongoing tiredness"), signs.some((s) => /Hair|nails/.test(s)) && toldChip(joinAnd(signs.filter((s) => /Hair|nails/.test(s)).map(lower1)))].filter(Boolean).join(""), helps: "Iron-rich foods paired with vitamin C, and coffee or tea kept away from those meals.", source: "Labs, Q98, Q110" });
  if (ckd || highK) card({ tag: "Kidneys", title: highK ? "Your kidneys need a lighter load, and potassium is a little high" : "Your kidneys need a lighter load", text: "Your kidneys clear the leftovers from protein, salt, and potassium. When they filter more slowly, those build up. The right portions let you keep most of the foods you like.", chips_html: [labs.egfr && `<span class="lc p">eGFR ${esc(labs.egfr)}</span>`, highK && `<span class="lc p">Potassium ${esc(labs.k)} · goal 5.0 or below</span>`].filter(Boolean).join(""), helps: "Smaller protein portions, lower-potassium produce, and fewer foods with added phosphorus.", source: "Labs" });
  const sugarSyms = arr(a["glucose.symptoms"]).filter((x) => x !== "None of these");
  const sugarOn = diabetes || isHigh("a1c") || sugarSyms.length > 0 || screen.includes("Post-meal sleepiness or pre-meal shakiness");
  if (sugarOn) card({ tag: "Blood sugar", title: isHigh("a1c") || diabetes ? "Your blood sugar is running higher than we'd like" : "Your energy dips look tied to meal timing", text: "Starches eaten alone move into your blood fast. Your body answers with a rush of insulin, and the drop after that can feel like a crash. Protein, fiber, and food order slow the whole thing down.", chips_html: [isHigh("a1c") && labChip("a1c"), sugarSyms.length && toldChip(`${joinAnd(sugarSyms.slice(0, 3).map(lower1))}${said(a["glucose.timing"]) && !/Variable/.test(str(a["glucose.timing"])) ? `, ${lower1(str(a["glucose.timing"]))}` : ""}`)].filter(Boolean).join("") || toldChip("sleepy after meals or shaky before them"), helps: "Protein and vegetables first, steady portions of starch, and no long gaps.", source: "Labs, Q103–Q104" });
  if (unplannedLoss || cond.includes("frailty")) card({ tag: "Muscle", title: "Your body has been running on too little", text: "When food falls short, your body borrows from muscle. That makes stairs, chairs, and groceries harder. More food, spread through the day, gives muscle what it needs to rebuild.", chips_html: [unplannedLoss && toldChip(said(a["weight.change_amount"]) ? `weight down ${str(a["weight.change_amount"]).replace(/^lost\s*/i, "")} without trying` : "losing weight without trying"), arr(a["function.limitations"]).filter((x) => x !== "None").length && toldChip(`harder now: ${joinAnd(arr(a["function.limitations"]).filter((x) => x !== "None").slice(0, 3).map(lower1))}`)].filter(Boolean).join(""), helps: "Protein at each meal, small extras that add calories, and food by the clock.", source: "Q5–Q8, Q123" });
  if (gi.length || early) card({ tag: "Gut", title: "Your gut needs meals that are easier to handle", text: `${ppi ? "With less stomach acid, food breaks down more slowly. " : ""}${early ? "Big plates stretch a stomach that empties slowly, so you fill up before you've had enough. " : ""}Smaller, warm, soft meals give your gut less to do at one time.`, chips_html: [gi.length && toldChip(joinAnd(gi.slice(0, 3).map(lower1))), early && toldChip("getting full early"), ppi && chartChip("Acid-lowering medicine")].filter(Boolean).join(""), helps: `${mealCount >= 5 ? "Smaller meals, more often" : "Steady meals"}, cooked vegetables, and fiber added slowly.`, source: "Q15, Q61, medicine list" });
  if (isLow("b12") || isHigh("homocysteine")) card({ tag: "B vitamins", title: isHigh("homocysteine") ? "Your B vitamins need support" : "Your B12 is below our goal", text: `B12, folate, B6, and B2 work as a team to make red blood cells, protect nerves, and clear homocysteine. ${metformin ? "Metformin can lower B12 over time. " : ""}${ppi ? "Less stomach acid means less B12 gets out of food. " : ""}`.trim(), chips_html: [isLow("b12") && labChip("b12"), isHigh("homocysteine") && labChip("homocysteine"), bSigns.length && toldChip(joinAnd(bSigns.map(lower1)))].filter(Boolean).join(""), helps: `Food sources of these B vitamins${suppFor("b12") ? ", along with the B12 in your Blueprint" : ""}.`, source: "Labs, medicine list" });
  if (isLow("vitd")) card({ tag: "Vitamin D", title: "Your vitamin D is below our goal", text: "Vitamin D helps you absorb calcium, keeps muscles working, and supports your immune system. Few foods have much of it, and darker skin and winter light make less.", chips_html: labChip("vitd", labs.vitd < 30 ? "p" : "w"), helps: `Vitamin D foods with some fat${suppFor("vitd") ? ", plus the dose in your Blueprint" : ""}.`, source: "Labs" });
  const crashy = /crash|slump/.test(str(a["energy.daily_pattern"]));
  const skips = /3–5|daily/i.test(str(a["meals.skip_frequency"])), longGaps = /3–5|Daily/.test(str(a["meals.long_fasts_6h"]));
  if ((skips || longGaps) && !unplannedLoss) card({ tag: "Timing", title: sugarSyms.length || crashy ? "Long gaps are part of the crash" : "Long gaps can wear you down", text: "When you go many hours without food, stress hormones step in to keep your sugar up. That can feel like shaky, foggy, or wide awake at night.", chips_html: [skips && toldChip(`skipping meals ${lower1(str(a["meals.skip_frequency"]))}`), longGaps && toldChip(`6+ hours without food, ${lower1(str(a["meals.long_fasts_6h"]))}`)].filter(Boolean).join(""), helps: skips ? "A simple rhythm, with easy food ready for the meal you tend to miss." : "A small snack in the middle of the long gap.", source: "Q20, Q24" });
  if (isHigh("crp") && cards.length < 6) card({ tag: "Inflammation", title: "There's some inflammation to calm", text: `hs-CRP rises when your immune system is working harder than usual. ${cap(joinAnd([!avoidTags.has("fish") && "fish", "olive oil", !highK && !avoidTags.has("legume") && "beans", "berries", "colorful vegetables"].filter(Boolean)))} help turn it down.`, chips_html: labChip("crp", "w"), helps: avoidTags.has("fish") ? "Plant omega-3 foods and more color on your plate." : "Omega-3 foods and more color on your plate.", source: "Labs" });
  L.why_cards = cards;
  X.goal_words = goalWords ? oneSentence(goalWords) : "";
  X.goal_note = [said(a["goals.desired_timeframe"]) && `You hope to notice a change in ${oneSentence(lower1(str(a["goals.desired_timeframe"])))}.`, topGoals.length && `Your goals: ${joinAnd(topGoals)}.`].filter(Boolean).join(" ") || "We'll come back to these words at your next visit.";
  if (goalWords) use("Why this plan", "Goal in their words", `“${oneSentence(goalWords)}”`, said(a["goals.success_measure"]) ? "Q94" : "Q2");
  if (wantsLoss && goalKind !== "lose") {
    X.goal_adjust_title = goalKind === "gain" ? "Strength comes first, for now" : "Steady comes first, for now";
    X.goal_adjust = `You told us you'd like to lose weight. ${unplannedLoss ? "You've already lost weight without trying, and some of that is likely muscle." : lowIntake ? "Right now you're eating less than your body needs." : gentle ? "We're keeping the focus on energy and regular meals, not the scale." : pregnant ? "Weight loss isn't safe during pregnancy or breastfeeding." : "Your numbers point to rebuilding first."} Cutting back now would cost you strength. ${gentle ? "We'll talk about how you feel at each visit." : "Once you're eating well and feeling stronger, we'll look at this goal again together."}`;
    use("Why this plan", X.goal_adjust_title, "Weight-loss goal held: " + [unplannedLoss && "unplanned loss", lowIntake && "low intake", cond.includes("frailty") && "frailty", pregnant && "pregnancy or breastfeeding", gentle && "eating disorder history"].filter(Boolean).join(", "), "Q1, Q5–Q8, Q14, chart");
  }

  // -- where to start
  const firstTimes = clockTimes(a["meals.first_food_time"]);
  const coffeeFirst = /coffee|tea/i.test(str(a["meals.first_food_time"])) || /coffee|tea/i.test(str(a["meals.usual_breakfast"])) && !/egg|toast|oat|yog|cereal|grits|bread|sandwich/i.test(str(a["meals.usual_breakfast"]));
  const lowWater = /Less than 24/.test(str(a["hydration.plain_water"])), midWater = /24–48/.test(str(a["hydration.plain_water"]));
  const sweetDrinks = /soda|sweet tea|juice|lemonade|energy drink|ginger ale|sports drink|half and half|frappuccino/i.test(str(a["hydration.other_beverages"]));
  const lastCaf = clockTimes(a["hydration.last_caffeine"])[0];
  const lateCaf = lastCaf !== undefined && lastCaf >= 13 * 60;
  const bName = (slot("B").find((x) => x.m.minutes <= 12) || slot("B")[0])?.m.name.toLowerCase();
  const hasBreakfast = said(a["meals.usual_breakfast"]) && !coffeeFirst && !arr(a["meals.skipped_which"]).includes("Breakfast");
  const steps = [];
  const step = (rank, title, reason, source) => steps.push({ rank, title, why: reason, source });
  if (coffeeFirst || skips || /0–1/.test(str(a["protein.meals_with_protein"])) || arr(a["meals.skipped_which"]).includes("Breakfast")) step(1, coffeeFirst ? "Eat a few bites with protein before your coffee." : hasBreakfast ? "Add protein to your breakfast." : "Eat something with protein within an hour or two of waking.", `${bName ? `Try ${bName}. ` : ""}${coffeeFirst ? why.iron ? "Coffee on an empty stomach hides hunger and blocks iron." : "Coffee on an empty stomach can hide hunger." : "It sets up your energy for the whole day."}`, "Q22, Q26, Q30");
  if (highK) step(1.2, "Trade one higher-potassium food a day for a lower one.", "Berries for banana, or cabbage for spinach. The kidney page has the full list.", "Lab: potassium");
  if (mealCount >= 5 && gentle) step(1.5, "Eat five times a day, by the clock.", "Regular food through the day steadies your energy.", "Q14, Q15, chart");
  else if (mealCount >= 5) step(1.5, "Eat smaller amounts, five times a day.", unplannedLoss ? "It's easier to reach enough food when no one plate has to be big." : "Smaller plates ease fullness and bloating.", "Q14, Q15");
  if ((unplannedLoss || cond.includes("frailty")) && !ckd) step(1.7, "Add one booster to a food you already eat.", "Olive oil in soup, or powdered milk or yogurt in grits. Small extras add up.", "Q5–Q8");
  if (sweetDrinks) step(2, "Trade one sweet drink a day for water or unsweetened tea.", highK && /orange juice/i.test(str(a["hydration.other_beverages"])) ? "Start with the orange juice. It's high in potassium and sugar." : "Drinks raise blood sugar faster than food does.", "Q49");
  if (lowWater && !hf) step(2.2, "Drink one full glass of water when you wake up.", "You told us you get less than 3 cups a day. One glass is a good first win.", "Q48");
  if (sugarOn) step(2.3, "Eat your protein and vegetables first, then your starch.", "Same plate, new order. It softens the rise in your blood sugar.", "Labs, Q103");
  if (why.iron && !coffeeFirst) step(2.5, "Have a vitamin C food with your iron foods.", "Peppers, berries, or broccoli on the same plate help you take in more.", "Lab: ferritin");
  if (gi.includes("Constipation") && !kidney) step(3, "Add 2 kiwis or 4 prunes a day.", "Both help stools move without straining.", "Q61");
  if (/0–1/.test(str(a["plants.veg_servings"]))) step(3.2, "Add one soft-cooked vegetable at dinner.", "Frozen counts, and it won't spoil.", "Q33");
  if (lateCaf && goals.includes("Sleep Quality & Recovery") || lateCaf && arr(a["rhythm.sleep_quality"]).length) step(3.4, "Move your last caffeine to before noon.", "It can stay in your system for 8 hours or more.", "Q50");
  if (/Grazing/.test(str(a["snacks.frequency"]))) step(3.6, "Eat a full dinner, then one planned snack.", "Grazing at night often means the day didn't have enough food.", "Q45");
  if (/3\+/.test(str(a["fats.processed_meat_freq"]))) step(4, "Trade deli meat or bacon for chicken, eggs, or beans twice a week.", "Less salt, and easier on your heart.", "Q43");
  if (midWater && !hf) step(4.2, "Keep a water bottle where you sit most.", "Small sips through the day get you to your goal.", "Q48");
  if (!steps.length) step(1, "Build one plate a day with the pattern on the next pages.", "One steady meal is a good place to start.", "Baseline");
  steps.sort((x, y) => x.rank - y.rank);
  const rated = [num(a["goals.readiness"]), num(a["goals.confidence"])].filter((v) => v !== null);
  const drive = rated.length ? Math.min(...rated) : 6, count = drive <= 4 ? 1 : drive <= 7 ? 2 : 3;
  const chosen = steps.filter((s) => !nameBlocked(s.title)).slice(0, count);
  L.first_steps = chosen.map(({ title, why: w }) => ({ title, why: w }));
  L.later_steps = steps.slice(count, count + 4).map((s) => ({ text: `${s.title} ${s.why}` }));
  chosen.forEach((s) => use("Where to start", s.title, s.why, s.source));
  use("Where to start", `${count} starting step${count > 1 ? "s" : ""}`, `Readiness ${str(a["goals.readiness"]) || "not answered"}, confidence ${str(a["goals.confidence"]) || "not answered"}`, "Q4, Q96");
  X.first_eyebrow = count === 1 ? "One small step" : "Small steps count";
  X.first_lead = rated.length ? (drive <= 4 ? "Change can feel like a lot right now, and that's okay. Here is one step. That's enough for the next two weeks." : drive <= 7 ? "You told us you're fairly ready, with some doubts. Here are two steps that give you the most back." : "You told us you're ready and feel confident. Here are three steps to begin with.") : "Here are the steps that give you the most back.";

  // -- one page
  X.one_lead = goalWords ? `Your goal: “${oneSentence(goalWords)}.” Here's the short version of how food can help.` : "Here's the short version of how food can help.";
  L.one_tiles = gentle || !T ? [{ value: `${mealCount} times a day`, label: "Eat by the clock" }, { value: "Protein + color", label: "On your plate" }, { value: cap(waterText), label: "Water" }] : [{ value: `${T.protein} g`, label: ckd ? "Protein a day (your kidney goal)" : "Protein a day" }, { value: `${T.fiber} g`, label: "Fiber a day" }, { value: hf ? "Heart team's limit" : T.waterOz ? `${T.waterOz} oz` : "Ask us", label: "Water a day" }, { value: mealCount >= 5 ? "3 small meals + 2 snacks" : day?.parts.length > 4 ? "3 meals + 2 snacks" : "3 meals + 1 snack", label: "Your rhythm" }];
  if (kLimit) L.one_tiles.splice(1, 0, { value: `Under ${fmt(kLimit)} mg`, label: "Potassium a day" });
  L.one_steps = L.first_steps.map((s) => ({ title: s.title, text: s.why }));
  const strict = avoid.items.filter((i) => i.kind === "strict"), pauses = avoid.items.filter((i) => i.kind === "pause"), prefs = avoid.items.filter((i) => i.kind === "preference");
  L.avoid_chips = [...strict, ...pauses].map((i) => ({ food: i.label }));
  flags.one_avoid = L.avoid_chips.length > 0;
  X.one_avoid_label = strict.length && pauses.length ? "Leave out or pause:" : strict.length ? "Leave out:" : "Pause for now:";

  // -- targets
  X.targets_eyebrow = fromBlueprint ? "The same numbers as your Health Blueprint" : "Worked out the same way as your Health Blueprint";
  X.targets_lead = goalKind === "lose" ? "Your goal is to lose weight gradually while keeping your muscle." : goalKind === "gain" ? "Your goal right now is to gain weight, muscle first." : "Your goal right now is to hold your weight steady and rebuild your stores.";
  if (T) L.target_tiles = [{ cls: "", value: fmt(T.kcal), label: "Calories", note: "a day" }, { cls: "p", value: `${T.protein} g`, label: "Protein", note: perMeal }, { cls: "c", value: `${T.carbs} g`, label: "Carbs", note: "a day, spread out" }, { cls: "f", value: `${T.fat} g`, label: "Fat", note: "mostly olive oil, nuts, fish" }, { cls: "", value: `${T.fiber} g`, label: "Fiber", note: bloat ? "build up slowly" : "a day" }, { cls: "w", value: hf ? "Your limit" : T.waterOz ? `${T.waterOz} oz` : "Ask us", label: "Water", note: hf ? "set by your heart team" : "a day" }];
  if (T && avoidTags.has("fish") && L.target_tiles[3]) L.target_tiles[3].note = avoidTags.has("treenut") ? "mostly olive oil and seeds" : "mostly olive oil, nuts, seeds";
  const limits = [];
  if (kLimit) limits.push({ name: "Potassium", limit: `about ${fmt(kLimit)} mg a day`, why: `Your potassium was ${labs.k}. We'd like it at 5.0 or below.` });
  if (ckd && T) limits.push({ name: "Protein", limit: `about ${T.protein} g a day`, why: "Enough to keep muscle, without extra work for your kidneys." });
  if (ckd || cond.includes("htn") || hf) limits.push({ name: "Sodium", limit: hf ? "the limit your heart team set" : "under 2,300 mg a day", why: "Less salt means less fluid and lower pressure." });
  if (hf) limits.push({ name: "Fluids", limit: "the amount your heart team set", why: "Extra fluid makes your heart work harder." });
  L.limits = gentle ? [] : limits;
  limits.forEach((l) => use("Daily targets", `${l.name}: ${l.limit}`, l.why, "Labs, chart"));

  // -- pattern
  const PATTERNS = [
    [ckd && diabetes, "Kidney-friendly, steady-carb", ["kidney health", "blood sugar"], "It keeps protein and potassium in a range your kidneys can handle, and spreads carbs so your sugar stays steadier.", "white or basmati rice in measured portions, cabbage, peppers, cauliflower, berries, apples, olive oil", "salt, foods with “phos” on the label, large bean or potato portions, sweet drinks"],
    [kidney, "Kidney-friendly, plant-forward", ["kidney health"], "It lowers the load on your kidneys while keeping meals filling.", "cabbage, peppers, cauliflower, berries, apples, rice, olive oil", "salt, foods with “phos” on the label, high-potassium portions"],
    [pregnant, "Balanced plate for pregnancy", ["you and your baby"], "It covers iron, folate, choline, and protein without skipping meals.", "eggs, beans, cooked greens, low-mercury fish, dairy or fortified milk, fruit", "raw or undercooked meat, fish, and eggs; high-mercury fish; alcohol"],
    [unplannedLoss || cond.includes("frailty") || goalKind === "gain", "Muscle-building, energy-rich", ["strength", "healthy weight"], "It gets more protein and calories into smaller plates, so you can rebuild without feeling stuffed.", "eggs, fish, chicken, beans, yogurt, olive oil, nut butters, soft vegetables", "filling up on broth, salad, or drinks before you eat"],
    [diabetes || (labs.a1c >= 5.7), "Mediterranean-style, steady-carb", ["blood sugar", "heart health"], "It keeps carbs, and changes which ones you eat and when. It's one of the best-studied ways to bring A1C down.", "vegetables, beans, fish, olive oil, nuts, berries, whole grains", "sweet drinks, white bread, large rice or pasta portions, sweets on an empty stomach"],
    [cond.includes("htn"), "DASH-style", ["blood pressure"], "It fills you with potassium, magnesium, and fiber, and pulls back on salt. Together those lower blood pressure.", "vegetables, fruit, beans, yogurt, fish, nuts", "salt, deli meat, canned soup, fried food"],
    [cond.includes("ibs"), "Gentle, low-FODMAP trial", ["bloating and bowel changes"], "It rests your gut for 2–6 weeks. Then you add foods back one at a time to find your own triggers.", "rice, potatoes, eggs, fish, carrots, zucchini, green beans, berries", "onion, garlic, wheat, beans, and apples during the trial"],
    [bloat || reflux || early, "Mediterranean-style, gentle on the gut", ["gut comfort", "energy"], "It has the protein, iron, and healthy fats you need, in soft, cooked forms your gut can handle.", "eggs, fish, chicken, rice, cooked greens and carrots, berries, olive oil", "large raw salads, fried food, very big meals"],
    [true, "Mediterranean-style", ["energy", "heart health"], "It's one of the best-studied ways of eating for energy, heart, and brain.", "vegetables, beans, fish, olive oil, nuts, fruit, whole grains", "sweet drinks, fried food, processed meat"],
  ];
  const P = PATTERNS.find((p) => p[0]);
  const cleanFoods = (text) => { const list = text.split(/,\s*(?:and\s+)?/).filter((f) => { const t = AVOID_TERMS.filter((x) => x.re.test(f)).flatMap((x) => x.tags); const meat = /chicken|turkey/.test(f) ? ["poultry", "meat"] : []; return fits([...t, ...meat]) && !nameBlocked(f); }); return list.join(", "); };
  X.pattern_name = bp?.pattern?.name || P[1];
  X.pattern_why = P[3];
  X.eat_more = bp?.pattern?.eatMore || cleanFoods(P[4]);
  const less = [bp?.pattern?.eatLess || P[5]];
  if (/3\+/.test(str(a["fats.fried_frequency"])) && !/fried/.test(less[0])) less.push("fried food");
  if (/3\+|1–2x/.test(str(a["fats.processed_meat_freq"])) && !/processed|deli/.test(less[0]) && !avoidTags.has("meat")) less.push("bacon, sausage, and deli meat");
  X.eat_less = less.join(", ");
  L.pattern_for = P[2].map((t) => ({ text: `Chosen for: ${t}` }));
  use("Eating pattern", X.pattern_name, bp?.pattern ? "Copied from the Health Blueprint" : `Chosen for ${joinAnd(P[2])}`, bp?.pattern ? "Blueprint food plan" : "Chart, labs, symptoms");
  if (bp?.pattern) { const clash = AVOID_TERMS.filter((t) => t.re.test(bp.pattern.eatMore) && t.tags.some((x) => avoidTags.has(x))); if (clash.length) checks.push(`The Blueprint's “eat more” list includes ${joinAnd(clash.map((c) => c.label.toLowerCase()))}, which the patient leaves out. The plan's meals leave them out; please correct the Blueprint.`); }
  const keto = said(a["pattern.keto_interest"]);
  if (keto && !/not interested|no interest/i.test(keto) && /gliflozin|jardiance|farxiga|invokana|insulin|glipizide|glimepiride|glyburide/i.test(meds)) checks.push(`Asked about keto (Q88: “${oneSentence(keto)}”) while on a medicine that makes very low-carb eating risky. The plan keeps carbs in.`);
  L.plate = [{ cls: "pp", title: "Protein first", text: ckd ? "2–3 oz, about half your palm. Tofu, egg whites, fish, and chicken are good picks." : `${early ? "3–4 oz, about a palm" : "About a palm, 20–30 g"}. Eat it before you fill up.` }, { cls: "pv", title: "Vegetables", text: `${early ? "¼–½ cup" : "About half your plate"}${bloat || early ? ", cooked soft" : ""}${kidney ? ", from the lower-potassium list" : ""}.` }, { cls: "pc", title: "Smart carbs", text: goalKind === "gain" ? "½–1 cup of rice, potato, grits, or whole grain." : "½–¾ cup of rice, potato, beans, or whole grain." }, { cls: "pf", title: "Healthy fats", text: goalKind === "gain" || unplannedLoss ? "1–2 Tbsp of olive oil, avocado, or nut butter. This is where easy calories come from." : "About a thumb of olive oil, nuts, seeds, or avocado." }];
  if (kidney) { L.plate[2].text = "½–¾ cup of rice, pasta, or bread."; L.plate[3].text = "2–3 tsp of olive oil at a meal. It adds calories without protein or potassium."; }
  if (ckd) L.plate[0].text = `2–3 oz, about half your palm. ${cap(joinAnd([["tofu", ["soy"]], ["egg whites", ["egg"]], ["fish", ["fish"]], ["chicken", ["poultry", "meat"]], ["a small bowl of dal", ["legume"]]].filter(([, t]) => fits(t)).slice(0, 3).map(([n]) => n)))} are good picks.`;
  if (avoidTags.has("treenut") || avoidTags.has("avocado")) L.plate[3].text = L.plate[3].text.replace(avoidTags.has("treenut") ? /, nuts|, or nut butter/ : /, avocado/, "");

  if (gentle) L.plate.forEach((x, i) => { x.text = ["Any protein you like and tolerate.", "Whichever ones sit well with you, cooked soft if that helps.", "Rice, potato, bread, or a whole grain.", "Olive oil, nuts, seeds, or avocado."][i].replace(avoidTags.has("treenut") ? "nuts, " : "\u0000", ""); });
  // -- rhythm
  const sleepT = clockTimes(a["rhythm.sleep_schedule"]);
  const shift = arr(a["meals.timing_factors"]).some((x) => /Shift/.test(x)) && /night|rotat|shift/i.test(`${str(a["rhythm.sleep_schedule"])} ${str(a["access.obtaining_barriers"])}`);
  const bed = sleepT[0] !== undefined ? (sleepT[0] < 300 ? sleepT[0] + 1440 : sleepT[0]) : null, wake = sleepT[1] !== undefined && sleepT[1] < 720 ? sleepT[1] : null;
  const usualFirst = firstTimes.length ? firstTimes[0] : null;
  const start = wake !== null ? wake + 60 : usualFirst !== null && usualFirst <= 570 ? usualFirst : 510;
  const last = clockTimes(a["meals.last_food_time"])[0] ?? null;
  const latest = bed !== null ? bed - 180 : null;
  const crash = /afternoon crash|slump/.test(str(a["energy.daily_pattern"])) || sugarSyms.length > 0;
  const T1 = start, T3 = Math.min(start + 285, 13 * 60 + 30), T4 = T3 + 165, dinner = Math.max(T4 + 120, Math.min(Math.max(T4 + 165, 17 * 60 + 30, last !== null ? last - (last > 19 * 60 ? 30 : 0) : 0), latest !== null ? latest : 20 * 60, 20 * 60));
  const at = (m, words) => (shift ? words : `About ${clock(m)}`);
  const proteinB = T && !gentle ? (ckd ? `${round5(T.protein / 4)}–${round5(T.protein / 3)} g protein` : `${mealCount >= 5 ? round5(T.protein * 0.22) : round5(T.protein * 0.28)}–${round5(T.protein * 0.33)} g protein`) : "protein";
  const R = [{ when: at(T1, "Within an hour of waking"), what: `Breakfast with ${proteinB}${coffeeFirst ? ". Coffee comes after a few bites." : "."}`, why: arr(a["meals.skipped_which"]).includes("Breakfast") || coffeeFirst ? "This is the meal you told us you tend to miss." : "It steadies your energy for the day." }];
  const twoSnacks = mealCount >= 5 || day?.parts.length > 4;
  if (twoSnacks) R.push({ when: at(T1 + 150, "2–3 hours later"), what: "A small snack.", why: early ? "Small and often is easier than one big plate." : "It keeps you from running empty." });
  R.push({ when: at(T3, "4–5 hours after waking"), what: `Lunch${early ? ", small and warm" : ""}.`, why: arr(a["meals.skipped_which"]).includes("Lunch") ? "You told us lunch often gets skipped. A small one counts." : crash ? "Eating before you crash works better than eating after." : "It keeps the gap short." });
  R.push({ when: at(T4, "2–3 hours after lunch"), what: "A snack with protein.", why: /1–4 PM/.test(str(a["energy.daily_pattern"])) ? "It lands before your 1–4 PM dip." : longGaps ? "It breaks up the long gap before dinner." : "It carries you to dinner." });
  R.push({ when: at(dinner, "3 hours or more before sleep"), what: "Dinner.", why: latest !== null && !shift ? `It leaves 3 hours or more before your ${clock(bed)} bedtime${reflux ? ", which also helps reflux" : ""}.` : reflux ? "A gap before lying down helps reflux." : "Lighter evenings help you sleep." });
  const iron = suppFor("iron");
  L.rhythm = R;
  X.rhythm_lead = `${usualFirst !== null ? `You told us your day of eating starts around ${clock(usualFirst)}${coffeeFirst && firstTimes[1] === undefined ? " with coffee" : ""}${coffeeFirst && firstTimes[1] !== undefined ? `, with coffee until about ${clock(firstTimes[1])}` : ""}${last !== null ? ` and ends around ${clock(last)}` : ""}. ` : ""}${mealCount >= 5 ? "Three small meals and two snacks would fit you better than fewer, bigger plates." : twoSnacks ? "Three steady meals and two small snacks would hold you through the day." : "Three steady meals and an afternoon snack would hold you through the day."}`;
  use("Meal rhythm", mealCount >= 5 ? "3 small meals and 2 snacks" : twoSnacks ? "3 meals and 2 snacks" : "3 meals and a snack", [early && "early fullness", lowIntake && "low intake", skips && "skipped meals", longGaps && "long gaps", bariatric && "bariatric surgery"].filter(Boolean).join(", ") || "Usual pattern", "Q13–Q24, Q99, Q115");
  const rem = [];
  if (exec.includes("Forget to eat when focused") || arr(a["meals.timing_factors"]).includes("Forgetting / Busy") || helpful.includes("Phone/calendar meal reminders")) rem.push("Set two phone alarms, one for lunch and one for your afternoon snack. Name them, like “Lunch, even a small one.”");
  if (intero.some((x) => /hunger/.test(x))) rem.push("You told us hunger is hard to notice until you're shaky. Let the clock tell you when to eat, not your stomach.");
  if (arr(a["meals.timing_factors"]).includes("Caregiving")) rem.push("Eat when you feed the people you care for. Make one extra plate, and sit down with it.");
  if (arr(a["meals.timing_factors"]).includes("Intentional fasting")) rem.push("If you fast on purpose, keep the overnight gap to about 12 hours for now, and let us know.");
  if (shift) rem.push("On night shifts, eat your main meal before work, and keep food light in the early morning hours.");
  L.reminders = rem.map((text) => ({ text }));

  // -- usual meals
  const warmSalad = avoidTags.has("raw") || bloat || early;
  const used = new Set();
  const upgrade = (now) => {
    for (const u of UPGRADES) {
      const text = u.drink ? now : now.replace(/\b(black )?(coffee|tea)\b/gi, "");
      if (!u.re.test(text)) continue;
      if (highK && u.kidney) { if (used.has(u.kidney)) continue; used.add(u.kidney); return { try: u.kidney, adds: "less potassium and phosphorus" }; }
      const options = u.when === "warm" && !warmSalad ? u.otherwise : u.options;
      for (const [line, tags, adds] of options) {
        if (kidney && /beans|lentils|\{pb\}|\{nuts\}|seeds/.test(line)) continue;
        if (!okOption(tags, line.replace(/\{\w+\}/g, ""))) continue;
        const drink = (now.match(/coffee|tea/i) || ["coffee"])[0].toLowerCase();
        const text1 = line.replace("{pb}", "1 Tbsp peanut butter").replace("{seeds}", "¼ cup pumpkin seeds").replace("{nuts}", "nuts").replace("{drink}", drink);
        if (used.has(text1)) continue;
        used.add(text1);
        return { try: text1, adds };
      }
    }
    return null;
  };
  L.usual = [];
  for (const [meal, id, q, code] of [["Breakfast", "meals.usual_breakfast", "Q26", "B"], ["Lunch", "meals.usual_lunch", "Q27", "L"], ["Dinner", "meals.usual_dinner", "Q28", "D"], ["Snacks", "meals.usual_snacks", "Q29", "S"]]) {
    const raw = said(a[id]), now = (/^(nothing|skip)/i.test(raw) ? "" : raw) || (meal === "Snacks" ? said(a["snacks.most_often"]) : "");
    if (!now) { if (/^(skip|nothing|none)/i.test(str(a[id])) && slot(code)[0]) L.usual.push({ meal, now: raw ? cap(oneSentence(raw)) : "Usually nothing", try: `${slot(code)[0].m.name}: ${items(slot(code)[0].m).slice(0, 3).join(", ")}.`, adds: gentle ? "food where there was a gap" : `about ${slot(code)[0].m.n.protein} g protein` }); continue; }
    const up = upgrade(now) || (slot(code)[0] && { try: `Trade it once or twice a week for ${lower1(slot(code)[0].m.name)}.`, adds: gentle ? "variety" : `about ${slot(code)[0].m.n.protein} g protein` });
    if (up) { L.usual.push({ meal, now: cap(oneSentence(now)), try: gentle ? cap(noAmount(up.try)) : up.try, adds: gentle ? up.adds.replace(/about [\d–]+ g /g, "") : up.adds }); use("Your usual meals", `${meal}: ${up.try}`, `Usually: ${oneSentence(now)}`, q); }
  }

  // -- meals
  const shown = new Set();
  L.meal_groups = [["Breakfast", "B", 4], ["Lunch and dinner", "LD", 8], ["Snacks", "S", 4]].map(([name, codes, n]) => {
    const list = pool.filter((x) => x.m.slots.some((c) => codes.includes(c)) && !shown.has(x.m.id)).slice(0, n); list.forEach((x) => shown.add(x.m.id));
    return { slot: name, cards_html: list.map((x) => cardHtml(x)).join("") };
  }).filter((g) => g.cards_html);
  function cardHtml({ m, reasons }) {
    use("Meals that fit you", m.name, reasons.slice(0, 3).join("; ") || "fits the food limits and targets", "Q31, Q36, Q38, Q53, Q66, Q77, Q83, labs");
    return `<div class="ts"><div class="ts-top"><h4>${esc(m.name)}</h4><span class="ts-cat ff">${m.minutes} min</span></div><p>${esc(cap(items(m).join(", ")))}.</p>${gentle ? "" : `<p class="small muted">≈ ${m.n.protein} g protein · ${m.n.fiber} g fiber${kidney ? ` · ${fmt(m.n.potassium)} mg potassium` : ""}</p>`}<p class="for-you"><b>Why it fits you:</b> ${esc(cap(reasons.slice(0, 3).join(", ") || "it fits your food limits and your targets"))}.</p></div>`;
  }
  const matched = [minutes < 60 && `about ${minutes} minutes or less of cooking`, budgetTight && "a careful food budget", likes.filter((l) => l !== "american").length && "the food traditions you named", avoid.items.length && "the foods you leave out", chewing && "soft textures", textures.some((t) => /textures|smells/.test(t)) && "your sensory needs"].filter(Boolean);
  X.meals_lead = matched.length ? `We matched these to ${joinAnd(matched)}. Portions are for one person.` : "We matched these to your targets. Portions are for one person.";

  // -- low-energy days
  const E = [];
  if (safeText) E.push({ title: "Your safe foods count", chip: "Keep these around", text: `You told us ${oneSentence(lower1(toYou(said(a["sensory.safe_foods"]))))} ${/,| and /.test(safeText) ? "are" : "is"} easy for you. On hard days, eat those and stop there. When you have a little more in you, add one thing next to them.` });
  if (exec.length || helpful.includes("3–4 repeatable simple meal templates")) E.push({ title: "Decide once", chip: "Fewer choices", text: "Pick two breakfasts and three dinners from this plan and repeat them for two weeks. Write them on the fridge." });
  const quick = pool.filter((x) => x.m.tags.includes("assembly") && (!textures.some((t) => /smells/.test(t)) || !x.m.tags.includes("smelly"))).slice(0, 3);
  if ((exec.length || helpful.includes("10-minute assembly meals") || eatBarriers.some((x) => /Fatigue/.test(x)) || minutes <= 15 || /Daily|3–5/.test(str(a["processed.packaged_fast_food"]))) && quick.length) E.push({ title: "No-cook backups", chip: "5 minutes or less", text: `Keep what you need for ${joinAnd(quick.map((x) => lower1(x.m.name)))}.` });
  if (textures.some((t) => /textures/.test(t))) E.push({ title: "Keep foods apart", chip: "Your textures matter", text: "Serve foods side by side, not mixed. Try new foods in a tiny amount next to a safe one. You don't have to finish them." });
  if (textures.includes("Strong smells")) E.push({ title: "Turn the smell down", chip: "Try it cool", text: "Cold or room-temperature food smells less. Use a lid while cooking, or let someone else cook the strong-smelling foods." });
  if (textures.includes("Noise / Overstimulation") || textures.includes("Rushed eating environment")) E.push({ title: "Make the room easier", chip: "Quiet helps", text: "Lower the noise, and give yourself 15 minutes to eat. One calm meal a day is a good start." });
  if (intero.length) E.push({ title: "Eat and drink by the clock", chip: "Quiet body signals", text: `You told us ${/thirst/.test(intero.join()) ? "thirst or hunger" : "hunger or fullness"} can be hard to notice. A regular time is more reliable than waiting for a signal.` });
  if (helpful.includes("Pre-chopped / Frozen staples")) E.push({ title: "Let the freezer do the prep", chip: "Frozen counts", text: "Frozen vegetables, rice, and fruit are just as good for you, and nothing goes to waste." });
  L.easy_cards = E;
  E.forEach((e) => use("Low-energy days", e.title, e.text, "Q52–Q57, Q17, Q83"));
  X.easy_lead = exec.length ? `You told us ${joinAnd(exec.slice(0, 2).map((x) => ({ "Decision fatigue choosing meals": "deciding what to eat wears you out", "Forget to eat when focused": "you forget to eat when you're focused", "Overwhelmed by multi-step recipes": "long recipes are too much", "Grocery shopping overwhelm": "grocery shopping is overwhelming" }[x] || lower1(x))))}. That's common, and it has nothing to do with willpower. This page is for those days.` : "Some days cooking isn't going to happen. This page is for those days.";

  // -- skip or pause
  const badge = { strict: '<span class="st pri">Leave out</span>', pause: '<span class="st watch">Pause</span>', preference: '<span class="st info">Your choice</span>' };
  L.pause = [...strict, ...pauses, ...prefs].map((i) => {
    const swaps = arr(i.instead).filter(([text, tags]) => okOption(tags, text)).map(([t]) => t);
    if (i.id === "dairy" && i.kind !== "strict" && /lactose/i.test(i.words)) swaps.unshift("lactose-free milk or yogurt");
    const back = i.kind === "strict" ? "Not at home. Only with your allergy team." : i.id === "gluten" && !strict.includes(i) ? "We'll decide together at your recheck." : i.kind === "preference" ? "Only if you want to." : i.id === "dairy" && /lactose/i.test(i.words) ? "Many people can have hard cheese or a few bites of yogurt. Test a small amount when your gut is calm." : "After 3–4 calm weeks, try 1–2 bites. Wait 3 days before you try more.";
    use("Skip or pause", i.label, `${i.kind === "strict" ? "Allergy or celiac" : i.kind === "pause" ? "Intolerance or trigger" : "Preference"}: “${oneSentence(str(i.words))}”`, i.source.includes("Blueprint") ? "Blueprint" : i.source.includes("asked") ? "Q54" : i.kind === "strict" ? "Q58, chart" : "Q59–Q60");
    return { food: i.label, badge_html: badge[i.kind], why: `${i.source}.`, instead: swaps.slice(0, 2).join(", or ") || "Pick another food from the same table.", back };
  });
  X.hides = uniq([...strict, ...pauses].map((i) => i.hides && `${i.label.toLowerCase()}: ${i.hides}`)).join("; ");
  if (X.hides) X.hides = cap(X.hides) + ".";
  flags.strict_note = strict.some((i) => i.id !== "gluten");

  // -- heritage
  const keep = `${said(a["culture.heritage_keep"])}; ${said(a["culture.familiar_cuisines"])}`;
  L.heritage = HERITAGE.filter((h) => h.re.test(keep) && fits(h.tags) && !(h.food === "Collard greens" && !/collard|greens/i.test(keep))).slice(0, 7).map((h) => ({ food: h.food, how: highK && h.kidney ? h.kidney : h.how }));
  L.heritage.forEach((h) => use("Foods you love", h.food, h.how, "Q66–Q67"));
  X.heritage_lead = said(a["culture.heritage_keep"]) ? `You asked us to keep ${oneSentence(lower1(toYou(said(a["culture.heritage_keep"]))))}. Food is family and memory too, so here's how ${/,| and /.test(said(a["culture.heritage_keep"])) ? "they fit" : "it fits"}.` : "The foods you grew up with belong in this plan. Here's how they fit.";
  X.practice_note = avoid.practiceNotes.join(" ");
  if (avoid.practice) use("Foods you love", X.practice_note, `“${oneSentence(avoid.practice)}”`, "Q68");

  // -- gut
  const G = [];
  const gut = (tag, title, text, tip1, tip2, source) => { G.push({ tag, title, text, tip1, tip2 }); use("Calmer gut", tag, title, source); };
  if (early) gut("Full early", "Your stomach fills before you've had enough", bariatric ? "After your surgery, your stomach holds less at one time." : `Food may be leaving your stomach slowly. ${/semaglutide|ozempic|tirzepatide|mounjaro|wegovy|zepbound|trulicity/i.test(meds) ? "Your medicine does this too." : "Stress and low stomach acid can add to it."}`, "Eat protein first, then vegetables, then starch.", "Sip between meals instead of with them. Leave about 30 minutes on each side.", "Q15, Q16, Q98");
  if (bloat) gut("Bloating", "Food may be fermenting before it moves along", "When meals sit, gut bacteria make gas. Big raw salads, onion, garlic, and large bean portions are common triggers.", "Choose cooked vegetables over raw for the next 3–4 weeks.", "Leave 3–4 hours between meals when you can, so your gut has time to clear. If that means you eat too little, eat more often instead.", "Q61");
  if (gi.includes("Constipation") || /Hard stools|Alternating/.test(str(a["gi.bowel_pattern"]))) gut("Constipation", "Things are moving slowly", "Low fluid, low fiber, some medicines, and iron pills all slow the bowel.", kidney ? "Add fiber slowly from oatmeal, berries, and cabbage." : avoidTags.has("kiwi") ? "Try 4 prunes a day, or ground flaxseed on oatmeal." : "Try 2 green kiwis or 4 prunes a day.", "Drink something warm in the morning, and give yourself 10 minutes in the bathroom after breakfast.", "Q61, Q63");
  if (gi.includes("Loose stools / Urgency") || /Loose stools \(/.test(str(a["gi.bowel_pattern"]))) gut("Loose stools", "Things are moving too fast", `Food spends less time where it's absorbed. ${metformin ? "Metformin can cause this. " : ""}Fried food, coffee, and sugar alcohols can too.`, "Lean on rice, bananas, oatmeal, potatoes, and cooked carrots for a few days.".replace(kidney ? ", bananas" : "\u0000", "").replace(kidney ? ", potatoes" : "\u0000", ""), "Skip gum and candy sweetened with sorbitol or xylitol.", "Q61, Q63");
  if (reflux) gut("Reflux", "Acid is coming back up", "A full stomach and lying down soon after eating both push acid upward.", "Keep dinner smaller, and finish 3 hours before bed.", "Notice your own triggers. Tomato, citrus, chocolate, mint, coffee, and fried foods are common ones.", "Q17, Q61");
  if (gi.includes("Nausea") || eatBarriers.includes("Nausea")) gut("Nausea", "Your stomach is unsettled", "An empty stomach can make nausea worse, and so can strong smells.", "Eat something small and plain every 2–3 hours, like toast, rice, or crackers.".replace(avoidTags.has("gluten") ? "toast, rice, or crackers" : "\u0000", "rice, potatoes, or broth"), "Try cool foods and ginger tea. Tell us if you take a blood thinner first.", "Q17, Q61");
  L.gut_cards = G;
  X.gut_lead = `You told us about ${joinAnd(uniq([...gi.map(lower1), early ? "getting full early" : "", reflux && !gi.includes("Reflux / Heartburn") ? "reflux" : ""])) || "some gut symptoms"}. This page is the food side of the plan.`;
  X.gut_match = supps.length || bp ? "Your Health Blueprint has the full gut plan, step by step, with any supplements. If the two ever differ, follow the Blueprint and let us know." : "If your care team gave you a gut plan in your Health Blueprint, follow that week by week. This page goes with it.";

  // -- blood sugar
  const lows = MED_NOTES.some((m) => m.lows && m.re.test(meds));
  const S = [{ title: "Protein and vegetables first", chip: "Order matters", text: "Eat those for the first 5–10 minutes, then your rice, bread, or potato. The same plate raises your sugar less." }];
  S.push({ title: "Give starch a friend", chip: "Pair it", text: `Have your starch with ${kidney ? "egg white, tofu, fish, or chicken" : "protein, beans, or healthy fat"}. A starch alone is the fastest to spike.`.replace(avoidTags.has("meat") ? /, fish, or chicken/ : "\u0000", ", or yogurt") });
  if (/Daily|Multiple/.test(str(a["carbs.refined_frequency"])) || /Mostly refined/.test(str(a["carbs.grain_profile"]))) S.push({ title: "Measure your rice, bread, and pasta", chip: "½–¾ cup", text: `You told us you have refined starches ${lower1(str(a["carbs.refined_frequency"]) || "often")}. Keep them, in a measured scoop. ${kidney ? "White rice is lower in potassium, so portion matters more than color." : "Swap one a day for beans, oats, or a whole grain."}` });
  if (/Daily|4–6/.test(str(a["sweets.frequency"]))) S.push({ title: "Move sweets to after a meal", chip: "Not alone", text: "A small dessert right after dinner raises your sugar less than the same sweet at 3 PM." });
  if (longGaps || skips) S.push({ title: "Close the long gaps", chip: "4–5 hours", text: "Long stretches without food set up the shaky feeling, and the overeating after it." });
  S.push({ title: "Walk it off", chip: "10–15 minutes", text: "An easy walk after your biggest meal helps your muscles use the sugar. Chair marching works too." });
  L.sugar_cards = S;
  X.sugar_lead = `${labs.a1c ? `Your A1C was ${labs.a1c}%. Our goal is ${goalText("a1c")}. ` : ""}${sugarSyms.length ? `You told us you get ${joinAnd(sugarSyms.slice(0, 4).map(lower1))}. ` : ""}These small habits smooth out the highs and lows.`;
  X.low_plan = `Check your sugar if you have a meter. If it's under 70, have 15 g of fast sugar: 4 glucose tablets, or ½ cup (4 oz) of ${kidney ? "apple or cranberry juice (orange juice is high in potassium)" : "juice"}. Check again in 15 minutes, and repeat if you're still under 70. Then eat a small snack. ${lows ? "Your medicine can cause lows, so call us the same day if this happens." : "Tell us about it, with the number and the time."} Call 911 if you can't swallow, or someone can't wake you.`;
  if (sugarOn) use("Blood sugar", "Section included", [diabetes && "diabetes or prediabetes in chart", isHigh("a1c") && labWords("a1c"), sugarSyms.length && `symptoms: ${sugarSyms.join(", ")}`].filter(Boolean).join("; ") || "Q98 answer", "Labs, Q98, Q103–Q104");

  // -- kidney
  L.k_swaps = [["Banana, orange, melon", "½ cup berries, grapes, or an apple", "Juice counts too. Cranberry and apple juice are lower.", ""], ["Spinach, chard", "Cabbage, peppers, cucumber, or cauliflower", "Cooked spinach is high even in ½ cup.", ""], ["Potato, sweet potato", "Rice, pasta, or bread", "If you want potato, peel, cut small, boil in lots of water, and drain. Have ½ cup.", ""], ["Big bowl of beans or dal", "½ cup over rice", "Soak and rinse. Pour off the cooking water.", ""], ["Tomato sauce", "Olive oil, herbs, and roasted red pepper", "", ""], ["Salt substitutes", "Lemon, vinegar, cumin, garlic, pepper", "Many substitutes are pure potassium.", ""]].map(([hi, lo, tip]) => ({ hi, lo, tip }));
  L.kidney_cards = [{ title: "Look for “phos” on labels", chip: "Hidden phosphorus", text: "Phosphoric acid, sodium phosphate, and similar words mean added phosphorus. Your body takes in nearly all of that kind. Dark sodas, deli meat, and processed cheese often have it." }, { title: "Spread protein out", chip: `${T ? `${T.protein} g a day` : "Small portions"}`, text: "A small portion at each meal is easier on your kidneys than one large serving." }, { title: "Salt from packages adds up", chip: "Under 2,300 mg", text: "Rinse canned food, cook at home when you can, and choose “no salt added.”" }];
  X.kidney_lead = `${labs.egfr ? `Your eGFR was ${labs.egfr}, which tells us your kidneys are filtering more slowly. ` : ""}${highK ? `Your potassium was ${labs.k}, a little above where we want it. ` : "Your potassium is in a safe range, so you don't need a strict limit right now. "}These swaps keep your meals full while your kidneys do less work.`;
  if (!highK && ckd) L.k_swaps = L.k_swaps.slice(4);
  if (kidney) use("Kidneys", highK ? `Potassium about ${kLimit} mg a day` : "Kidney-friendly basics", `eGFR ${labs.egfr ?? "not drawn"}, potassium ${labs.k ?? "not drawn"}`, "Labs, chart");

  // -- muscle
  const harder = arr(a["function.limitations"]).filter((x) => x !== "None");
  const muscleOn = goals.includes("Muscle Strength / Preservation") || unplannedLoss || cond.includes("frailty") || older || harder.length > 0;
  X.muscle_lead = `${harder.length ? `You told us ${joinAnd(harder.map(lower1))} ${harder.length > 1 ? "have" : "has"} gotten harder. ` : ""}Muscle is built from the protein you eat and the work you ask it to do. It needs both.`;
  const perM = T ? round5(T.protein * (ckd ? 0.33 : 0.28)) : 25;
  const protFoods = [["3 oz chicken or fish", ["poultry", "fish"]], ["2 eggs plus yogurt", ["egg", "dairy"]], ["¾ cup beans plus rice", ["legume"]], ["½ cup firm tofu", ["soy"]], ["1 can of tuna or salmon", ["fish"]]].filter(([n, t]) => fits(t) && !nameBlocked(n)).map(([n]) => n).slice(0, 3);
  L.muscle_cards = [{ title: "Protein at each meal", chip: gentle ? "Each meal" : `About ${perM} g`, text: `${older ? "After 65, muscle needs a bigger dose of protein at one time to respond. " : ""}That's about ${joinAnd(protFoods).replace(" and ", " or ").replace(", or", ", or")}.` }, { title: "Eat after you move", chip: "Within 2 hours", text: "A snack with protein after exercise or physical therapy helps the muscle you just used." }, { title: "Two short strength days", chip: "Start small", text: "Stand up from a chair 5–10 times, holding the counter if you need to. Follow the movement plan in your Blueprint." }];
  const BOOST = [["1 Tbsp olive oil", "soup, grits, rice, vegetables", "≈ 120 calories", ""], ["2 Tbsp dry milk powder", "oatmeal, grits, soup, mashed potatoes", "≈ 50–80 calories, 4–5 g protein", "dairy"], ["1 Tbsp peanut or almond butter", "oatmeal, toast, smoothies, banana", "≈ 95 calories, 3–4 g protein", "peanut treenut"], ["½ avocado", "eggs, toast, tacos", "≈ 160 calories, 7 g fiber", "avocado"], ["½ cup plain Greek yogurt", "fruit, smoothies, baked potato", "≈ 65–110 calories, 11 g protein", "dairy"], ["1 egg, beaten in", "rice, soup, grits while hot, cooked through", "≈ 70 calories, 6 g protein", "egg"], ["½ cup soft tofu", "soups, smoothies", "≈ 70–90 calories, 8–10 g protein", "soy"]];
  L.boosters = (goalKind === "gain" || unplannedLoss || (lowIntake && !kidney)) && !gentle && !kidney ? BOOST.filter(([n, , , t]) => okOption(t, n)).slice(0, 5).map(([add, to, gives]) => ({ add, to, gives })) : [];
  if (muscleOn) use("Strength", "Section included", [goals.includes("Muscle Strength / Preservation") && "strength goal", unplannedLoss && "unplanned weight loss", older && `age ${age}`, harder.length && `harder: ${harder.join(", ")}`].filter(Boolean).join("; "), "Q1, Q5–Q11, Q123");

  // -- drinks
  const Dk = [{ title: "Your water goal", chip: waterText, text: hf ? "Your heart team set your fluid amount. Please follow that number, and count soup, ice, and coffee." : `${T?.waterOz ? `That's about ${Math.round(T.waterOz / 8)} cups. ` : ""}${lowWater ? "You're at less than 3 cups now, so add one cup every few days." : midWater ? "You're part of the way there. One or two more cups gets you close." : "Sip through the day, with more in the heat."}` }];
  const wb = arr(a["hydration.barriers"]);
  if (!hf) {
    if (wb.includes("Dislike plain water")) Dk.push({ title: "Give water some flavor", chip: "Try this", text: "Add cucumber, berries, mint, or ginger. Sparkling water and herbal tea count." });
    if (wb.includes("Forget to drink")) Dk.push({ title: "Tie it to something", chip: "Habit", text: "Drink a cup when you wake, with each medicine time, and with each meal or snack." });
    if (wb.some((x) => /urination/.test(x)) || arr(a["rhythm.sleep_quality"]).includes("Nighttime urination")) Dk.push({ title: "Front-load your day", chip: "Before 6 PM", text: "Drink most of your water early, so you're up less at night. Tell us if you still go often." });
    if (wb.some((x) => /Nausea/.test(x)) || early) Dk.push({ title: "Sip, don't gulp", chip: "Between meals", text: "Small sips between meals leave room for food." });
  }
  if (sweetDrinks) Dk.push({ title: "Step down the sweet drinks", chip: "One at a time", text: `You told us you drink ${oneSentence(lower1(str(a["hydration.other_beverages"])))}. ${highK && /orange juice/i.test(str(a["hydration.other_beverages"])) ? "Start with the orange juice, since it's high in potassium too. For the rest, go half sweet, then unsweet." : "Start with half sweet, half unsweet. Then move to unsweet with lemon or berries."}` });
  const coffeeText = /coffee|\btea\b|chai/i.test(`${str(a["hydration.other_beverages"])} ${str(a["meals.usual_breakfast"])} ${str(a["meals.first_food_time"])}`);
  if (coffeeText) Dk.push({ title: "Coffee and tea", chip: why.iron ? "2 hours from iron" : lateCaf ? "Earlier in the day" : "After food", text: `${why.iron ? `They can block iron from your meal${suppFor("iron") ? " and your supplement" : ""}. Have them between meals. ` : "Have them after some food. "}${lateCaf ? `You told us your last caffeine is around ${clock(lastCaf)}. Moving it before noon can help you sleep. ` : ""}Herbal tea is fine later on.` });
  if (cond.includes("dysautonomia") && !kidney && !hf) Dk.push({ title: "Salt, plus the other minerals", chip: "Balanced", text: "If we've asked you to add salt and fluids, include potassium and magnesium foods too, like potato, beans, yogurt, and pumpkin seeds. Follow the amounts in your Blueprint." });
  L.drink_cards = Dk;
  X.drinks_lead = `${said(a["hydration.plain_water"]) ? `You told us you drink ${lower1(str(a["hydration.plain_water"]))} of plain water most days. ` : ""}${hf ? "Your fluid amount comes from your heart team." : `Your goal is ${waterText}.`}`;
  use("Drinks", waterText, `Now: ${str(a["hydration.plain_water"]) || "not answered"}; other drinks: ${str(a["hydration.other_beverages"]) || "not answered"}`, "Q48–Q51");

  // -- medicines
  const seen = new Set();
  L.meds = [];
  for (const note of MED_NOTES) {
    const m = meds.match(note.re);
    if (!m || seen.has(note.effect)) continue;
    seen.add(note.effect);
    L.meds.push({ name: cap(note.name(m[0]).toLowerCase()), effect: note.effect, todo: note.todo });
    use("Food and your medicines", cap(m[0].toLowerCase()), note.todo, "Medicine list, Q119");
  }
  if (iron && !L.meds.some((m) => m.name === "Iron")) { const n = MED_NOTES.find((x) => /ferrous/.test(String(x.re))); L.meds.push({ name: "Iron (in your Blueprint)", effect: n.effect, todo: n.todo }); }
  const listed = str(input.meds).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  const noNote = listed.filter((x) => !MED_NOTES.some((n) => n.re.test(x)));
  if (noNote.length) checks.push(`No food note on file for: ${joinAnd(noNote)}. Please check these by hand.`);

  // -- powders
  const using = arr(a["products.currently_using"]).filter((x) => x !== "None"), prefsP = arr(a["products.preferences"]);
  const Pw = [];
  const bad = said(a["products.side_effects"]);
  if (ckd) Pw.push("<b>Ask us first:</b> powders and shakes can push protein, potassium, and phosphorus past your kidney goals.");
  else if (T && (using.length || lowIntake || unplannedLoss)) Pw.push(`<b>When to use one:</b> on days food falls short. One scoop or one shake${gentle ? "" : " (about 20–25 g protein)"} covers a missed meal${gentle ? "" : `, and your goal is ${T.protein} g`}.`);
  if (avoidTags.has("dairy") || prefsP.includes("Dairy-free / Plant-based")) Pw.push(`<b>Pick:</b> a plant protein${avoidTags.has("soy") ? " made from pea or rice" : " such as pea, rice, or soy"}. Skip whey.`);
  if (bad) Pw.push(`<b>You told us:</b> ${esc(oneSentence(lower1(toYou(bad))))}. ${/whey/i.test(bad) && (avoidTags.has("dairy") || prefsP.includes("Dairy-free / Plant-based")) ? "A pea or rice protein skips the lactose." : /whey/i.test(bad) ? "Try whey isolate, which has less lactose, or a pea protein." : "Stop that one for two weeks and see if it settles."}`);
  if (prefsP.includes("No artificial sweeteners / gums") || bloat) Pw.push("<b>Read the label:</b> skip sorbitol, xylitol, inulin, and thick gums if you bloat. Short ingredient lists sit better.");
  if (prefsP.includes("Third-party tested (NSF/USP)") || using.length) Pw.push("<b>Look for:</b> an NSF or USP mark, which means someone outside the company tested it.");
  if (using.includes("Collagen peptides")) Pw.push("<b>Collagen:</b> it's fine for skin and joints, but it's missing a building block muscle needs. Count it as extra, not as your main protein.");
  if (using.includes("Electrolyte / Hydration mix")) Pw.push(kidney || hf || cond.includes("htn") ? "<b>Electrolyte mixes:</b> many are high in sodium or potassium. Check with us before you keep using yours." : "<b>Electrolyte mixes:</b> save them for heat, sweat, or stomach illness, unless we asked you to use one.");
  if (prefsP.includes("Budget-friendly")) Pw.push("<b>Lower-cost swap:</b> dry milk powder, canned fish, eggs, or peanut butter give you protein for less.".replace(avoidTags.has("dairy") ? "dry milk powder, " : "\u0000", "").replace(avoidTags.has("fish") ? "canned fish, " : "\u0000", ""));
  L.powders = Pw.map((text_html) => ({ text_html }));
  X.powders_lead = using.length ? `You told us you use ${joinAnd(using.map((x) => lower1(x.split(" / ")[0])))}. Food comes first, and this helps you choose well when you need a backup.` : "Food comes first. If a shake would help you reach your goal, here's how to choose one.";
  const powdersOn = using.length > 0 || Boolean(bad) || ((lowIntake || unplannedLoss) && !ckd);
  if (powdersOn) use("Shakes, powders, and bars", using.join(", ") || "Backup for low intake", bad || "In use or likely to help", "Q89–Q92");

  // -- shopping
  const SHOP = { Protein: "egg eggwhite chicken thigh turkeyg turkeyb salmon salmoncan sardine cod tuna trout shrimp beef pork tofu edamame lentils blackbeans bep kidneybeans chickpeas whitebeans greekyog yogurt cottage", "Vegetables": "spinach collards kale cabbage broccoli cauliflower greenbeans carrots carrotsraw okra zucchini butternut redpepper tomcan tomato cucumber romaine peas onion", "Fruit": "blueberries strawberries raspberries banana apple applesauce orange kiwi pear grapes prunes pineapple peach avocado lemon", "Grains and starches": "oats grits creamrice farina rice brownrice quinoa bulgur wwpasta pasta wwbread whitebread corntort chapati sweetpotato potato plantain crackers popcorn ricecake", "Pantry and fats": "oliveoil pb almondbutter almonds walnuts pumpkinseeds chia flax coconutmilk hummus broth milk1 soymilk" };
  const LABEL = { egg: "Eggs", eggwhite: "Egg whites", chicken: "Chicken breast", thigh: "Chicken thighs", turkeyg: "Ground turkey", turkeyb: "Turkey breast", salmon: "Salmon, fresh or frozen", salmoncan: "Canned salmon", sardine: "Canned sardines", cod: "Cod, frozen is fine", tuna: "Canned light tuna", trout: "Trout", shrimp: "Frozen shrimp", beef: "Lean beef", pork: "Pork tenderloin", tofu: "Firm tofu", edamame: "Frozen edamame", lentils: "Lentils", blackbeans: "Black beans", bep: "Black-eyed peas", kidneybeans: "Kidney beans", chickpeas: "Chickpeas", whitebeans: "White beans", greekyog: "Plain Greek yogurt", yogurt: "Plain yogurt", cottage: "Cottage cheese", greenbeans: "Green beans", carrotsraw: "Carrots", butternut: "Butternut squash", redpepper: "Red peppers", tomcan: "Canned tomatoes, no salt added", romaine: "Romaine", collards: "Collard greens", spinach: "Spinach, frozen is fine", oats: "Oats", creamrice: "Cream of rice", farina: "Semolina (sooji)", rice: "Rice", brownrice: "Brown rice", wwpasta: "Whole-grain pasta", wwbread: "Whole-grain bread", whitebread: "Bread", corntort: "Corn tortillas", chapati: "Chapati or whole-wheat flour", sweetpotato: "Sweet potatoes", crackers: "Whole-grain crackers", popcorn: "Plain popcorn", ricecake: "Plain rice cakes, no salt", oliveoil: "Olive oil", pb: "Peanut butter", almondbutter: "Almond butter", pumpkinseeds: "Pumpkin seeds", chia: "Chia seeds", flax: "Ground flaxseed", coconutmilk: "Coconut milk", broth: "Low-sodium broth", milk1: "Milk", soymilk: "Fortified soy milk", prunes: "Prunes", applesauce: "Unsweetened applesauce", blueberries: "Blueberries, fresh or frozen", strawberries: "Strawberries, fresh or frozen", raspberries: "Raspberries, fresh or frozen" };
  const listMeals = uniq([...(day ? day.parts.map(([x]) => x) : []), ...["B", "L", "D", "S"].flatMap((c) => slot(c).slice(0, 3))]);
  const buy = new Set(listMeals.flatMap((x) => x.m.foods));
  L.shop_groups = Object.entries(SHOP).map(([group, keys]) => { const items = uniq(keys.split(" ").filter((k) => buy.has(k)).map((k) => LABEL[k] || cap(k))); return { group, items_html: items.map((i) => `<li><label><input type="checkbox"><span>${esc(i)}</span></label></li>`).join("") }; }).filter((g) => g.items_html);
  const tips = [];
  const plantBars = arr(a["plants.barriers"]), protBars = arr(a["protein.barriers"]);
  if (plantBars.includes("Spoilage / Waste") || /Difficult/.test(str(a["access.grocery_ease"])) || /Limited/.test(str(a["access.transportation"]))) tips.push(`Buy frozen vegetables and fruit, and canned beans${avoidTags.has("fish") ? "" : " and fish"}. They keep, so one big trip can last 2–3 weeks.`);
  if (budgetTight || protBars.includes("Cost / Budget") || plantBars.includes("Cost")) tips.push(`Lowest-cost protein: ${joinAnd([["eggs", ["egg"]], ["dried beans and lentils", ["legume"]], ["canned fish", ["fish"]], ["chicken thighs", ["poultry"]], ["tofu", ["soy"]], ["peanut butter", ["peanut"]]].filter(([, t]) => fits(t)).slice(0, 4).map(([n]) => n))}. Store brands are fine.`);
  if (plantBars.includes("Prep / Chopping time") || protBars.includes("Prep time") || helpful.includes("Pre-chopped / Frozen staples")) tips.push("Buy pre-cut or frozen vegetables, and cook protein once for two or three meals.");
  if (helpful.includes("Visual grocery list") || exec.includes("Grocery shopping overwhelm")) tips.push("Take a picture of this list. Shop one box at a time, or save it as a repeat pickup order.");
  if (/Curbside|Online|delivery/i.test(`${str(a["access.shopping_method"])} ${str(a["access.transportation"])}`)) tips.push("Save this list as a repeat order in your grocery app.");
  if (/Partner|Shared|caregiver/i.test(str(a["prep.who_cooks"])) || said(a["prep.who_helps"]) && !/^self/i.test(str(a["prep.who_helps"]))) tips.push("Share this page and the meals page with the person who cooks or shops with you.");
  if (/children|kids|spouse|husband|wife|family|partner/i.test(str(a["culture.household_influences"]))) tips.push("Cook one base for the whole house, like rice and a protein. Then each person adds their own sides and sauce.");
  L.shop_tips = tips.map((text) => ({ text }));
  flags.food_help = /Sometimes|Often/.test(str(a["access.food_worry_12mo"])) || /Sometimes|Often/.test(str(a["access.food_ran_out_12mo"])) || /^No/.test(str(a["access.enough_48h"])) || /^Yes/.test(str(a["access.want_resource_help"]));
  X.food_help_note = `${/^No/.test(str(a["access.enough_48h"])) ? "If you don't have enough food for the next two days, please call us today. " : ""}${/SNAP/i.test(str(a["access.support_programs"])) && !/none/i.test(str(a["access.support_programs"])) ? "You already use SNAP. Ask 2-1-1 about markets that stretch SNAP dollars on fruits and vegetables. " : ""}${pregnant ? "WIC can help during pregnancy and with children under 5. " : ""}Our front desk can help you make the call.`;
  if (flags.food_help) { use("Shopping", "Help with groceries", `Food worry: ${str(a["access.food_worry_12mo"]) || "–"}; ran out: ${str(a["access.food_ran_out_12mo"]) || "–"}; wants help: ${str(a["access.want_resource_help"]) || "–"}`, "Q70–Q72, Q80"); alerts.push("Food access: the patient reports food worry or asked for help with food. Assign a staff follow-up call."); }
  if (/^No/.test(str(a["access.enough_48h"]))) alerts.push("URGENT: not enough food for the next 48 hours (Q72). Call today.");
  X.shop_lead = `This covers the sample day and your top meals. ${budgetTight ? "We leaned on low-cost staples." : ""}`.trim();
  use("Shopping", "List built from the meals above", [budgetTight && "tight budget", said(a["prep.dinner_time_minutes"])].filter(Boolean).join("; "), "Q73–Q85");

  // -- food tables
  const tables = readFoodRows(template);
  const rowAllowed = ({ name, avoid: tags }) => fits(tags.filter((t) => t !== "highk" && t !== "caffeine" && t !== "liver")) && !nameBlocked(name) && !(highK && tags.includes("highk")) && !(ckd && /pumpkin seeds/i.test(name)) && !(pregnant && tags.includes("liver")) && !(histamine && tags.includes("ferment")) && !(/grapefruit/i.test(name) && MED_NOTES.some((m) => m.noGrapefruit && m.re.test(meds))) && !(avoidTags.has("dairy") && strict.some((i) => i.id === "dairy") && tags.includes("dairy"));
  // Foods a patient leaves out by practice aren't news to them, so only the other left-out foods are listed under each table.
  for (const [id, rows] of Object.entries(tables)) L[`${id}_skip`] = rows.filter((x) => !rowAllowed(x) && !x.avoid.some((t) => avoid.practiceTags.has(t))).map((x) => ({ food: x.name }));
  const nutrients = gentle ? [] : Object.keys(why).filter((id) => id in tables || id === "bvits");
  const NAMES = { fiber: "Fiber", protein: "Protein", iron: "Iron", magnesium: "Magnesium", zinc: "Zinc", b12: "Vitamin B12", folate: "Folate", bvits: "B vitamins (B1, B2, B3, B6)", vitc: "Vitamin C", vitd: "Vitamin D", calcium: "Calcium", potassium: "Potassium", selenium: "Selenium", copper: "Copper", choline: "Choline", omega: "Omega-3 (EPA + DHA)", quercetin: "Quercetin", ferment: "Probiotic strains" };
  const chip = (cls, text) => `<span class="lc${cls ? ` ${cls}` : ""}">${esc(text)}</span>`;
  const LABOF = { iron: "ferritin", magnesium: "rbcmg", zinc: "zinc", b12: "b12", vitd: "vitd" };
  L.glance = [];
  for (const id of nutrients) {
    const s = suppFor(id), [rda, unit] = RDA[id] || [null, null], dose = unit ? doseIn(s, unit) : null;
    const goal = dose || rda;
    const chips = [];
    if (s) chips.push(chip("g", `${/^\d/.test(s.dose) ? "Dose: " : ""}${s.dose}`));
    if (id === "fiber" || id === "protein") { chips.unshift(chip("g", `Goal: about ${goal} g a day`)); if (id === "protein") chips.push(chip("", cap(perMeal))); if (id === "fiber" && T && day) chips.push(chip("w", "Add slowly")); }
    else if (id === "bvits") chips.push(chip("g", "Goal: a mix of these foods most days"));
    else if (id === "ferment") chips.push(chip("g", "Goal: 1 small serving a day"), chip("w", "Start with 1 Tbsp"));
    else if (id === "omega" && !s) chips.push(chip("g", avoidTags.has("fish") ? "Plant omega-3 foods most days" : "Food goal: fish twice a week"));
    else if (rda && id !== "quercetin") chips.push(chip(s ? "" : "g", `Food goal: ${fmt2(rda)} ${unitOf(unit)} a day`));
    if (LABOF[id] && isLow(LABOF[id])) chips.push(chip("w", `Your level: ${labs[LABOF[id]]} · goal ${goalText(LABOF[id])}`));
    if (id === "iron") chips.push(chip("w", "Pair with vitamin C"));
    if (id === "quercetin" && why.iron) chips.push(chip("p", "Keep 2 hours from iron"));
    X[`${id}_goal_html`] = chips.join("");
    X[`${id}_why`] = cap(why[id].slice(0, 3).map((w) => w.text).join("; ")) + ".";
    use(`Food table: ${NAMES[id]}`, s ? `${s.name}, ${s.dose}` : rda ? `Food goal ${fmt2(rda)} ${unitOf(unit)}` : "Food sources", why[id].map((w) => w.text).join("; "), uniq(why[id].map((w) => w.source)).join(", "));
    const rows = (tables[id] || []).filter((r) => r.amount && rowAllowed({ ...r, avoid: r.avoid }));
    X[`${id}_match_html`] = matchLine(id, rows, goal, unit, s);
    if (id !== "bvits") L.glance.push(glanceRow(id, goal, unit, s, rda));
  }
  function fmt2(v) { return v >= 100 ? fmt(v) : String(+v.toFixed(1)); }
  function matchLine(id, rows, goal, unit, s) {
    if (id === "quercetin") return "<b>A quercetin-rich day</b> of these foods gives about 30–50 mg. That's a small part of one capsule.";
    if (id === "omega" && !rows.length) return "Plants give you ALA, and your body turns a little of it into EPA and DHA. Ask us whether algae oil, a plant source of both, makes sense for you.";
    if (!rows.length) return "Your food limits take out most of this list, so your care team will help you cover it.";
    if (id === "omega") { const fish = rows.filter((r) => r.amount >= 0.5); return fish.length ? `<b>Fish twice a week</b> (3–4 oz each) gives about 0.4–0.5 g a day on average.${s ? " Your supplement covers the rest." : ""}` : "Your list has little EPA or DHA. Ask us about algae oil."; }
    const foodGoal = RDA[id][0] < goal && id !== "fiber" && id !== "protein" ? RDA[id][0] : goal;
    const capG = ["b12"].includes(id) ? foodGoal : foodGoal;
    const usable = rows.filter((r) => r.amount <= capG * (id === "b12" || id === "zinc" || id === "selenium" || id === "copper" ? 3 : 0.95)).sort((x, y) => y.amount - x.amount);
    const picks = []; let sum = 0;
    const eaten = eats.flatMap(([, , w]) => w.split(/ and | or /)), pref = (r) => (eaten.some((w) => r.name.toLowerCase().includes(w.replace(/s$/, ""))) ? 1 : 0) + (day?.parts.some(([x]) => x.m.name.toLowerCase().includes(r.name.toLowerCase().split(/[ ,]/)[0])) ? 1 : 0);
    const RARE = /liver|oyster|clam|crab|herring/i, isFlesh = (r) => r.avoid.some((t) => ["poultry", "fish", "shellfish", "beef", "pork", "meat"].includes(t));
    const ordered = usable.slice().sort((x, y) => (RARE.test(x.name) - RARE.test(y.name)) || pref(y) - pref(x) || y.amount - x.amount);
    for (const r of ordered) { if (picks.length >= 4 || sum >= foodGoal * 0.95) break; if (id !== "protein" && isFlesh(r) && picks.some(isFlesh)) continue;
      if (picks.some((p) => p.name.split(/[ ,]/)[0] === r.name.split(/[ ,]/)[0])) continue; picks.push(r); sum += r.amount; }
    if (!picks.length) picks.push(rows[0]), (sum = rows[0].amount);
    const list = picks.map((r) => {
      const serving = r.serving.replace(/\s*\(.*?\)/, "").replace(/, with skin$/, ""), name = lower1(r.name.replace(/, (cooked|canned|plain|raw|green-tipped|with skin)$/i, ""));
      const last = name.split(/[ ,]/).filter(Boolean).find((w) => serving.toLowerCase().includes(w.replace(/s$/, "")));
      return esc(last ? serving : /^\d+ (small|medium|large)$/.test(serving) || !/^\d+$/.test(serving) ? `${serving} ${name}` : `${serving} ${name}`);
    }).join(" + ");
    const lead = sum >= foodGoal * 0.9 ? `To reach about ${fmt2(round(sum))} ${unitOf(unit)}` : `A good food day`;
    return `<b>${lead}:</b> ${list}${sum >= foodGoal * 0.9 ? "" : ` ≈ ${fmt2(round(sum))} ${unitOf(unit)}`}.${s && goal > sum * 1.15 ? " Your supplement covers the rest." : ""}`;
  }
  function round(v) { return v >= 100 ? round5(v) : v >= 10 ? Math.round(v) : +v.toFixed(1); }
  function glanceRow(id, goal, unit, s, rda) {
    const KEYS = { fiber: "fiber", protein: "protein", iron: "iron", magnesium: "magnesium", zinc: "zinc", b12: "b12", folate: "folate", vitc: "vitc", vitd: "vitd", calcium: "calcium", potassium: "potassium", selenium: "selenium", copper: "copper", choline: "choline", omega: "omega" };
    if (id === "ferment") return { name: "Probiotic strains", goal: s ? "The specific strains in your capsule" : "Friendly bacteria from food", bar: s ? "low" : "part", pct: s ? 3 : 50, badge_class: s ? "attn" : "good", badge: s ? "Not found in food" : "Food can help" };
    if (id === "quercetin") return { name: NAMES[id], goal: s ? `Dose: ${s.dose}` : "", bar: "low", pct: 6, badge_class: "attn", badge: "Supplement needed" };
    const got = day ? day.n[KEYS[id]] || 0 : 0, share = goal ? Math.min(100, Math.round((got / goal) * 100)) : 0;
    const absorb = id === "b12" && (ppi || metformin || bariatric || isLow("b12"));
    let badgeSet = share >= 95 ? ["good", "Food can cover it"] : share >= 70 ? ["good", "Food gets you close"] : s ? [share < 25 ? "attn" : "watch", "Supplement needed"] : share >= 40 ? ["watch", "About half"] : ["watch", "Build this up"];
    if (id === "omega" && !s) badgeSet = share >= 95 ? ["good", "On fish days"] : avoidTags.has("fish") ? ["watch", "Few plant sources"] : ["watch", "Add a fish day"];
    if (id === "vitd" && share < 70) badgeSet = ["attn", s ? "Supplement needed" : "Hard to get from food"];
    if (absorb) badgeSet = ["attn", "Depends on absorption"];
    return { name: NAMES[id], goal: s && doseIn(s, unit) ? `Dose: ${s.dose}` : `${id === "fiber" || id === "protein" ? "Goal" : "Food goal"}: ${fmt2(rda)} ${unitOf(unit)} a day`, bar: share >= 95 ? "full" : share >= 70 ? "close" : share >= 25 ? "part" : "low", pct: Math.max(3, share), badge_class: badgeSet[0], badge: badgeSet[1] };
  }
  X.food_limits = bariatric ? "After your surgery, your stomach holds less and absorbs less." : ppi ? "Your stomach medicine lowers the acid that frees B12, iron, and magnesium from food." : metformin ? "Metformin makes B12 harder to absorb over time." : kidney ? "Your kidney plan limits some of the richest foods, so portions stay smaller." : avoid.items.length ? "Some of the richest foods are ones you leave out." : lowIntake ? "Your appetite is small right now, so there's only so much one day can hold." : "Some nutrients, like vitamin D, are found in only a few foods.";
  flags.nac = supps.some((s) => /\bnac\b|cysteine/i.test(s.name));
  flags.mag_citrate = supps.some((s) => /magnesium.*citrate|citrate.*magnesium/i.test(`${s.name} ${s.dose}`));
  flags.iron_space = Boolean(why.iron); flags.calcium_space = true; flags.zinc_copper = Boolean(suppFor("zinc"));
  flags.tip_fiber = true; flags.tip_water = !hf; flags.tip_bariatric = bariatric; flags.tip_fish = !avoidTags.has("fish");
  X.water_goal = waterText;

  // -- foods that help, without amounts
  X.foodlist_lead = "You don't need to weigh or count anything. These are foods to lean on, chosen from your labs and what you told us.";
  L.foodlist = Object.keys(why).filter((id) => tables[id] && id !== "quercetin").map((id) => ({ title: NAMES[id], foods: tables[id].filter(rowAllowed).slice(0, 8).map((r) => r.name).join(" · ") })).filter((x) => x.foods);
  if (gentle) L.foodlist.forEach((f) => use("Foods that help", f.title, "Amounts left out: eating disorder history", "Chart"));

  // -- sample day
  if (day) {
    const names = ["Breakfast", "Lunch", "Dinner"], times = [T1, T3, dinner];
    const rows = [0, 1, 2].map((i) => ({ part: day.parts[i], label: names[i], time: times[i] }));
    const sn = day.parts.slice(3).map((part, i) => ({ part, label: i === 0 && day.parts.length > 4 ? "Mid-morning" : "Afternoon", time: i === 0 && day.parts.length > 4 ? T1 + 150 : T4 }));
    L.day_rows = [...rows, ...sn].sort((x, y) => x.time - y.time).map(({ part: [x, q], label, time }) => {
      const n = x.m.n, got = [gentle ? "" : `${Math.round(n.protein * q)} g protein`, gentle ? "" : `${Math.round(n.fiber * q)} g fiber`];
      if (!gentle && kidney) got.push(`${fmt(n.potassium * q)} mg potassium`);
      else if (!gentle) for (const [k, u, min] of [["iron", "mg iron", 2.5], ["magnesium", "mg magnesium", 90], ["omega", "g omega-3", 0.8], ["calcium", "mg calcium", 250], ["zinc", "mg zinc", 2.5]]) if (why[k] && n[k] * q >= min && got.length < 4) got.push(`${fmt2(n[k] * q)} ${u}`);
      return { when: shift ? label : `${label}, ${clock(time)}`, name: x.m.name + (q > 1 ? ` (${q === 1.5 ? "1½" : "1¼"} portions)` : ""), items: items(x.m).join(", "), gives: gentle ? cap(joinAnd(uniq([n.protein >= 12 && "protein", n.fiber >= 4 && "fiber", why.iron && n.iron >= 2.5 && "iron", n.omega >= 0.8 && "omega-3"].filter(Boolean)))) || "Steady energy" : got.filter(Boolean).join(", ") };
    });
    if (day.oil) L.day_rows.push({ when: "Through the day", name: `${day.oil} Tbsp olive oil`, items: "drizzled on cooked food, on top of what's already in the meals", gives: `≈ ${fmt(round5(119 * day.oil))} calories${kidney ? ", with no protein or potassium" : ""}` });
    if (!gentle) {
      const tot = [["protein", "g", "Protein"], ["fiber", "g", "Fiber"], ["kcal", "", "Calories"]];
      if (kidney) tot.push(["potassium", "mg", "Potassium"], ["sodium", "mg", "Sodium before added salt"]);
      for (const [k, u, n] of [["iron", "mg", "Iron"], ["magnesium", "mg", "Magnesium"], ["folate", "mcg", "Folate"], ["calcium", "mg", "Calcium"], ["zinc", "mg", "Zinc"], ["omega", "g", "Omega-3"]]) if (why[k] && tot.length < 8 && day.n[k] >= 0.1) tot.push([k, u, n]);
      L.day_totals = tot.map(([k, u, label]) => ({ value: `≈ ${k === "kcal" || day.n[k] >= 100 ? fmt(round5(day.n[k])) : fmt2(round(day.n[k]))}${u ? ` ${u}` : ""}`, label }));
      use("Sample day", day.parts.map(([x]) => x.m.name).join(" · "), `Adds up to ${fmt(day.n.kcal)} calories, ${Math.round(day.n.protein)} g protein, ${Math.round(day.n.fiber)} g fiber${kidney ? `, ${fmt(day.n.potassium)} mg potassium` : ""}`, "Targets, food limits, USDA values");
    }
    const inDay = new Set(day.parts.map(([x]) => x.m.id));
    L.swaps = [["breakfast", "B"], ["lunch", "L"], ["dinner", "D"]].map(([n, c]) => { const x = slot(c).find((y) => !inDay.has(y.m.id)); if (x) inDay.add(x.m.id); return [n, x]; }).filter(([, x]) => x).map(([n, x]) => ({ text: `Instead of this ${n}: ${lower1(x.m.name)}${gentle ? "" : ` (≈ ${x.m.n.protein} g protein)`}.` }));
  }
  X.day_lead = `${early ? "Small plates, spread out. " : ""}${bloat ? "If fiber is new for you, start with half of the fiber foods and build up over 2–3 weeks. " : ""}This is one example of how a day can add up. You don't have to eat it exactly.`;

  // -- what to watch for
  const TL = [{ when: "Weeks 1–2", title: "Settling in", text: `${L.first_steps.length > 1 ? "Work on your first steps" : "Work on your first step"} only. ${gi.length ? "Some gas or bowel change is common when food changes. " : ""}Notice your energy ${crash ? "between lunch and dinner" : "through the day"}.` }];
  TL.push({ when: "Weeks 3–6", title: gi.length || early ? "Calmer meals" : "Steadier days", text: [gi.length && `Look for less ${joinAnd(gi.slice(0, 2).map((x) => ({ "Post-meal bloating": "bloating", "Excess gas": "gas", "Reflux / Heartburn": "reflux" }[x] || lower1(x))))}.`, sugarOn && "Fewer crashes and less shakiness between meals.", unplannedLoss && "Your weight should stop dropping. Tell us if it hasn't by week 4.", !gi.length && !sugarOn && !unplannedLoss && "Meals feel more automatic, and energy evens out."].filter(Boolean).join(" ") });
  const slowLabs = [why.iron && "iron", (isLow("b12") || isHigh("homocysteine")) && "B vitamins", isLow("vitd") && "vitamin D", isHigh("a1c") && "A1C"].filter(Boolean);
  TL.push({ when: "Weeks 8–12", title: slowLabs.length ? "Rebuilding shows up in your labs" : "Checking our work", text: slowLabs.length ? `${cap(joinAnd(slowLabs))} ${slowLabs.length > 1 || /vitamins/.test(slowLabs[0]) ? "take" : "takes"} about 2–3 months to move. We'll recheck on the schedule in your Blueprint.${signs.some((s) => /Hair|nails/.test(s)) ? " Hair and nails grow slowly, so give those 3–6 months." : ""}` : "We'll go over what worked and what to change." });
  if (/week/i.test(str(a["goals.desired_timeframe"])) && slowLabs.length) TL[1].text += " This is the window you hoped for. Some things will feel better by now, and the deeper rebuilding takes a bit longer.";
  L.timeline = TL;
  X.success_words = said(a["goals.success_measure"]) ? oneSentence(said(a["goals.success_measure"])) : "";
  X.progress_match = gentle ? "Tell us how you feel at each visit. There's nothing you need to weigh or count." : "Log your week in the Track & report page of your Health Blueprint, so we see it in one place.";

  // -- call
  X.call_911 = `Chest pain. Trouble breathing. Fainting. ${strict.length ? "Throat or face swelling after eating. " : ""}Black or bloody stools, or vomiting blood. Trouble swallowing liquids.${highK ? " A racing or uneven heartbeat, or sudden muscle weakness." : ""}`;
  X.call_day = [`Vomiting or diarrhea that keeps you from drinking${/gliflozin|jardiance|farxiga|invokana/i.test(meds) ? " (your diabetes medicine makes this more serious)" : ""}.`, diabetes && "Blood sugar under 70 or over 300.", "Dizziness when you stand.", hf && "Weight up 3 lb in a day or 5 lb in a week, or new swelling.", ckd && "Much less urine than usual."].filter(Boolean).join(" ");
  X.call_week = [unplannedLoss || goalKind === "gain" ? "You lose more weight." : gentle ? "Food or your body feels harder to manage. We want to hear about it." : "Your weight changes by more than 5 lb without trying.", "A food on this plan makes you feel worse.", "You can't get the foods on your list.", early && "You're eating less than half your meals."].filter(Boolean).join(" ");

  // ---- provider alerts and checks
  if (unplannedLoss) alerts.push(`Unplanned weight loss (Q5–Q8${said(a["weight.change_amount"]) ? `: ${str(a["weight.change_amount"])}` : ""}${said(a["weight.change_duration"]) ? `, ${str(a["weight.change_duration"])}` : ""}). The cause needs a workup alongside the food plan.`);
  if (labs.ferritin !== null && labs.ferritin !== undefined && labs.ferritin < 30) alerts.push(`Ferritin ${labs.ferritin}: look for blood loss and absorption causes, not food alone.`);
  if (/heavy/i.test(str(a["rhythm.reproductive"])) && isLow("ferritin")) alerts.push(`Heavy cycles reported (Q118: “${oneSentence(str(a["rhythm.reproductive"]))}”) with ferritin ${labs.ferritin}.`);
  if (metformin && labs.egfr && labs.egfr < 45) alerts.push(`Metformin with eGFR ${labs.egfr}: check the dose against the label's kidney limits.`);
  if (highK) alerts.push(`Potassium ${labs.k}: repeat and review medicines on your usual schedule. Diet is one part.`);
  if (alarm.includes("Waking at night due to GI symptoms")) alerts.push("Waking at night with GI symptoms (Q64).");
  if (pregnant) alerts.push("Pregnant or breastfeeding: confirm targets and supplements with the prenatal team.");
  if (/24\+ hrs|1–3\+ days/.test(`${str(a["energy.exertion_recovery"])} ${str(a["energy.rest_response"])}`)) alerts.push("Crash a day or more after activity (Q101–Q102): keep the movement plan gentle.");
  if (said(a["glucose.measured"]) && clockTimes(a["glucose.measured"]).length === 0 && /\b([1-6]\d)\b/.test(str(a["glucose.measured"]))) alerts.push(`Measured low blood sugar reported (Q106): ${str(a["glucose.measured"])}.`);
  if (gentle) alerts.push("Eating disorder history: calories, amounts, and totals were left out of the patient's plan.");
  if (!bp) checks.push("No Health Blueprint was loaded. Doses are left out of the food tables, and targets were worked out here. Load the finished Blueprint so the two files match.");
  arr(bp?.problems).forEach((p) => checks.push(p));
  checks.push("The assessment doesn't ask about alcohol. Please ask at the visit.");
  const readOnly = Object.entries(QUESTION_USES).filter(([id, [place]]) => place === "R" && said(a[id])).map(([id, [, where]]) => ({ id, answer: str(a[id]), where }));

  // ---- which sections
  const on = { one: true, you: cards.length > 0 || Boolean(goalWords) || Boolean(X.goal_adjust), first: true, targets: Boolean(T) && !gentle, pattern: true, rhythm: true, usual: L.usual.length > 0, meals: L.meal_groups.length > 0, easy: E.length > 0, pause: L.pause.length > 0, heritage: L.heritage.length > 0 || Boolean(X.practice_note), gut: G.length > 0, sugar: sugarOn && !gentle, kidney, muscle: muscleOn, drinks: true, meds: L.meds.length > 0, powders: powdersOn && Pw.length > 0, shop: L.shop_groups.length > 0, part2: true, glance: !gentle && L.glance.length > 0, foodlist: gentle, day: Boolean(day), tips: !gentle, progress: true, call: true };
  if (gentle && sugarOn) on.sugar = true;
  for (const id of nutrients) on[id] = true;
  Object.assign(M, on);

  const view = { modules: M, lists: L, text: X, flags, rowAllowed };
  const out = fillTemplate(template, view);
  const leftover = plainBody(out.html);
  for (const i of strict) for (const re of i.tags.length ? [AVOID_TERMS.find((t) => t.id === i.id).re] : [new RegExp(i.word, "i")]) {
    const m = leftover.match(re);
    if (m) checks.push(`${i.label} is an allergy or celiac food, and “${m[0]}” still appears in the plan: “…${leftover.slice(Math.max(0, m.index - 50), m.index + 50).trim()}…” Please read that line before it goes out.`);
  }
  return { stopped: false, html: out.html, missing: out.missing, trace, alerts: uniq(alerts), checks: uniq(checks), readOnly, targets: T, fuel, fromBlueprint, day: day && { totals: day.n, meals: day.parts.map(([x, q]) => ({ id: x.m.id, name: x.m.name, portions: q })) }, avoid: { tags: [...avoidTags], words: avoid.words }, sections: Object.keys(M).filter((k) => M[k]), patientName: fullName };
}

// Visible text, without the parts that name a food in order to leave it out.
function plainBody(html) {
  return html.slice(html.indexOf("<main")).replace(/<section class="card" id="(pause|call)"[\s\S]*?<\/section>/g, "").replace(/<p class="skip">[\s\S]*?<\/p>/g, "").replace(/<div class="sx"><h4>Read labels[\s\S]*?<\/div>/g, "").replace(/<div class="sx"><h4>Pick low-mercury[\s\S]*?<\/div>/g, "").replace(/<p class="why-line">[\s\S]*?<\/p>/g, "").replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

export const planFileName = (name, ext = "html") => `BHW_Nutrition_Plan_${str(name).replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "") || "Patient"}.${ext}`;

// ------------------------------------------------------------------ provider sheet
export function renderProviderSheet(plan, { patientLine = "", date = "", questions = {} } = {}) {
  const rows = (list, cols) => list.map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("");
  const li = (list) => list.map((x) => `<li>${esc(x)}</li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Provider sheet · Nutrition plan</title><style>
body{font:14px/1.5 Montserrat,system-ui,sans-serif;color:#2A3A40;background:#F8F6F1;margin:0;padding:24px}main{max-width:60rem;margin:0 auto}
h1,h2{font-family:'Playfair Display',Georgia,serif;font-weight:500;color:#1B2A30}h1{font-size:1.7rem;margin:0 0 4px}h2{font-size:1.2rem;margin:26px 0 8px}
table{width:100%;border-collapse:collapse;background:#FEFDFB;font-size:12.5px}th,td{text-align:left;vertical-align:top;padding:7px 9px;border-bottom:1px solid #E5DAC6}th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#6E6B62}
td:first-child{font-weight:600;width:17%}.box{border-radius:12px;padding:12px 16px;margin:10px 0}.a{background:#F3DED6}.c{background:#F5E8C8}ul{margin:6px 0;padding-left:1.2rem}
@page{size:letter;margin:.5in}@media print{body{background:#fff;padding:0}tr{break-inside:avoid}thead{display:table-header-group}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body><main><h1>Nutrition plan: provider sheet</h1><p>${esc(patientLine)}${date ? ` · ${esc(date)}` : ""} · For BHW staff, not for the patient.</p>
${plan.stopped ? `<div class="box a"><b>No patient plan was made.</b><ul>${li(plan.stops)}</ul></div>` : ""}
${plan.alerts.length ? `<div class="box a"><b>Needs a provider's eyes</b><ul>${li(plan.alerts)}</ul></div>` : ""}
${plan.checks.length ? `<div class="box c"><b>Check before it goes out</b><ul>${li(plan.checks)}</ul></div>` : ""}
${plan.trace.length ? `<h2>What the plan says, and the finding behind it</h2><table><thead><tr><th>Section</th><th>What the patient sees</th><th>Because</th><th>Source</th></tr></thead><tbody>${rows(plan.trace, ["section", "item", "because", "source"])}</tbody></table>` : ""}
${plan.readOnly?.length ? `<h2>Answers for you to read (not on the patient's page)</h2><table><thead><tr><th>Question</th><th>Answer</th><th>Why it's here</th></tr></thead><tbody>${plan.readOnly.map((r) => `<tr><td>${esc(questions[r.id] || r.id)}</td><td>${esc(r.answer)}</td><td>${esc(r.where)}</td></tr>`).join("")}</tbody></table>` : ""}
</main></body></html>`;
}
