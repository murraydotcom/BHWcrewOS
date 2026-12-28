// Turns the nutrition assessment, chart values and the Health Blueprint into the patient's nutrition plan,
// plus a provider sheet that shows the finding and the book behind each item.
//
// Where a line may come from, in this order: the books assigned to its section, the BHW Food Serving Guide, the BHW Blueprint template.
// The third argument set of use() names those lines ("GUT-101 FOOD-072"). OWN means the item is only the patient's own answers or a
// practical step with no clinical claim. Anything else stays off the patient's page and goes to the provider sheet:
//   gap(id)        the section's books don't cover it
//   outside(text)  a caution taken out because no assigned book gives it, with wording the provider can approve
//   kept(text)     safety wording left on the page although no assigned book gives it
//   differ(text)   two of the sources disagree
import { GUIDE, MEALS } from "./nutrition-meals.mjs";
import { GAPS, SHEETS } from "./nutrition-section-sheets.mjs";
import { fillTemplate, readFoodRows, escapeHtml as esc } from "./nutrition-plan-template.mjs";
import { AVOID_TERMS, DYSAUTONOMIA_SODIUM, HERITAGE, MED_NOTES, OPTIMAL, PRACTICES, QUESTION_USES, UPGRADES } from "./nutrition-plan-rules.mjs";

const arr = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]);
const str = (v) => (Array.isArray(v) ? v.join(", ") : String(v ?? "")).trim();
const NONE = /^\s*(none|no one|nobody|no|nope|n\/?a|nothing|not applicable|unsure|not sure|decline(d)?)\b[\s.]*$/i;
const said = (v) => { const s = str(v); return s && !NONE.test(s) ? s : ""; };
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
// Turns a patient's own words around so they read right when we say them back: "my mom's soup" becomes "your mom's soup".
export const toYou = (s) => s.replace(/\bI'm\b/g, "you're").replace(/\bI am\b/g, "you are").replace(/\bI've\b/g, "you've").replace(/\bI\b/g, "you").replace(/\bmy\b/gi, "your").replace(/\bme\b/g, "you").replace(/\bmine\b/g, "yours");
// Eating disorder history: foods are named without amounts.
const noAmount = (s) => s.replace(/\s*\(about [^)]*\)/gi, "").replace(/, about a cupped hand,/gi, ",").replace(/(?:\d+|[¼½¾⅓⅔⅛])(?:[–-]?(?:\d+|[¼½¾⅓⅔⅛]))*\s*(?:(?:cups?|oz|tbsp|tsp|cans?|slices?|small|medium|large)\b\s*)*(?:of\s+)?(?!\s*(?:hours|minutes))/gi, "").replace(/\s+/g, " ").replace(/\s,/g, ",").trim();
// Potassium-rich foods the readable kidney chapters don't name. They are left out quietly while potassium is up, and the provider is told.
const QUIET_WORDS = /spinach|chard|potato|tomato|avocado|butternut|squash|collard|brussels|pumpkin seed|banana|kiwi|prune|plantain|coconut milk/i;
const uniq = (list) => [...new Set(list.filter(Boolean))];
const cap = (s) => (s && !/^hs-CRP/.test(s) ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const lower1 = (s) => (s && !/^[A-Z]{2}|^I\b|^I'/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const joinAnd = (list) => (list.length < 2 ? list.join("") : list.length === 2 ? list.join(" and ") : `${list.slice(0, -1).join(", ")}, and ${list.at(-1)}`);
const oneSentence = (s) => s.replace(/\s+/g, " ").replace(/[.\s]+$/, "");
const OWN = "OWN", TARGET = "TARGET", BLUEPRINT = "BLUEPRINT";
const SOURCE_WORDS = { OWN: "The patient's own answers", TARGET: "Your saved lab targets", BLUEPRINT: "The patient's Health Blueprint" };
// "GUT-101 FOOD-072" becomes the names of the books behind those lines.
export const booksFor = (refs) => uniq(str(refs).split(/\s+/).filter(Boolean).map((id) => SOURCE_WORDS[id] || (SHEETS[id] ? SHEETS[id][1].replace(/^Amaris's rule \([^)]*\)/, SOURCE_WORDS.TARGET) : ""))).join("; ");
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
  // Top of the daily protein range, when there is one. The Blueprint's own number stays the low end.
  let high = num(cfg.proteinGPerKgHigh) ? Math.round((num(cfg.proteinGPerKgHigh) * (num(cfg.proteinRefWeightLb) || w)) / 2.2046) : null;
  if (high && num(cfg.proteinMaxG)) high = Math.min(high, cfg.proteinMaxG);
  let f = Math.round((t * (num(cfg.fatPct) || 0.3)) / 9), c = Math.round((t - p * 4 - f * 9) / 4);
  if (num(cfg.carbMaxG) && c > cfg.carbMaxG) { f = Math.round(f + ((c - cfg.carbMaxG) * 4) / 9); c = cfg.carbMaxG; }
  return { kcal: t, protein: p, proteinHigh: high > p ? high : null, fat: f, carbs: Math.max(0, c), fiber: num(cfg.fiberG) || Math.round((14 * t) / 1000), waterOz: num(cfg.waterOz), meals: num(cfg.mealsPerDay) || 3, bmr: Math.round(bmr), tdee: Math.round(tdee) };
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
  read(answers["gi.diagnosed_allergies"], "strict", "Food allergy you told us about");
  read(answers["gi.intolerances"], "pause", "Intolerance you told us about");
  read(answers["gi.trigger_foods"], "pause", "You told us it brings on symptoms");
  read(answers["sensory.disliked_exclusions"], "preference", "You asked us to leave it out");
  arr(blueprint?.takeBreak).forEach((f) => read(f, "pause", "Paused in your Health Blueprint"));
  if (conditions.includes("celiac") || arr(answers["assimilation.history"]).includes("Celiac disease (diagnosed)")) add(AVOID_TERMS.find((t) => t.id === "gluten"), "strict", "Celiac disease in your chart", "celiac");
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
  const trace = [], alerts = [], checks = [], gaps = [], outsides = [], keeps = [], differs = [], unsourced = [];
  const use = (section, item, because, source, refs) => {
    const ids = str(refs).split(/\s+/).filter(Boolean);
    if (!ids.length || ids.some((id) => !SOURCE_WORDS[id] && !SHEETS[id])) unsourced.push(`${section}: ${item} (${str(refs) || "no source"})`);
    trace.push({ section, item, because, source, refs: ids.join(" "), book: booksFor(refs) });
  };
  const gap = (id) => { if (!GAPS[id]) unsourced.push(`gap ${id}`); else if (!gaps.includes(GAPS[id])) gaps.push(GAPS[id]); };
  const outside = (text) => { if (!outsides.includes(text)) outsides.push(text); };
  const kept = (text) => { if (!keeps.includes(text)) keeps.push(text); };
  const differ = (text) => { if (!differs.includes(text)) differs.push(text); };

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
    return { stopped: true, stops, trace, alerts, checks, gaps, outsides, keeps, differs, unsourced, html: null, targets: cleared?.targets || null, fromBlueprint: cleared?.fromBlueprint };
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
  const unplannedLoss = /unintentionally/.test(str(a["weight.change_6mo"])) || (/^No\b/.test(str(a["weight.intentional"])) && !/Gained|Stayed/.test(str(a["weight.change_6mo"]))) || screen.some((x) => /Unintentional/.test(x)) || alarm.includes("Unintentional weight loss");
  const lowIntake = /half|Less than/.test(str(a["appetite.meal_completion"])) || /Reduced/.test(str(a["appetite.two_weeks"])) || screen.includes("Early fullness / reduced appetite");
  const early = /Occasionally|Frequently/.test(str(a["appetite.early_satiety"])) || screen.includes("Early fullness / reduced appetite") || bariatric;
  const chewing = eatBarriers.some((x) => /Chewing/.test(x)) || /Occasionally/.test(str(a["gi.dysphagia_screen"]));
  const bmi = kg && cm ? kg / (cm / 100) ** 2 : null;
  const histamine = cond.includes("mcas");
  const highPhos = labs.phos !== null && labs.phos !== undefined && labs.phos > 4.6;
  const avoid = readAvoids(a, cond, bp);
  const avoidTags = avoid.tags;
  // Foods the gut books name as higher in histamine (GUT-046, FOOD-056). They sit out during a histamine trial.
  const HISTAMINE = /yogurt|kefir|cheese|sausage|vinegar|sauerkraut|kimchi|pickle|kombucha|miso|spinach|tomato|sardine|tuna|anchov|canned salmon|wine|beer/i;
  const nameBlocked = (text) => avoid.words.some((w) => text.toLowerCase().includes(w));
  const fits = (tags) => !arr(tags).some((t) => avoidTags.has(t));
  const okOption = (tagText, text = "") => fits(String(tagText).split(" ").filter(Boolean)) && !nameBlocked(text) && !(highK && /kquiet/.test(tagText)) && !(histamine && HISTAMINE.test(text));
  avoid.unread.forEach((u) => checks.push(`${u.source}: “${u.text}.” ${u.why}`));

  // ---- targets
  const wantsLoss = goals.includes("Weight / Fat Loss") || /fat loss/i.test(str(a["weight.preferred_direction"]));
  const lossBlocked = pregnant || gentle || unplannedLoss || lowIntake || cond.includes("frailty") || (bmi !== null && bmi < 20);
  const older = age !== null && age >= 65;
  // Kidney protein, okayed by the provider on Dec 28, 2026: 0.8 g per kg a day, or 0.8 to 1.0 with diabetes (KID-001, KID-002).
  // The chart box covers diabetes and prediabetes together, so the range also needs an A1C of 6.5 or a medicine used only for diabetes, as on the lab page.
  const DM_ONLY = /insulin|glargine|lantus|basaglar|toujeo|lispro|humalog|aspart|novolog|degludec|tresiba|levemir|glipizide|glimepiride|glyburide|gliptin|januvia|tradjenta|pioglitazone|repaglinide|nateglinide/i;
  const diabetesShown = labs.a1c >= 6.5 || DM_ONLY.test(meds), egfrVeryLow = Boolean(labs.egfr && labs.egfr < 25);
  const proteinRange = ckd && diabetesShown && !egfrVeryLow;
  const suggested = suggestFuel();
  const bpFuel = bp?.fuel && fuelTargets(bp.fuel) ? bp.fuel : null;
  // A Blueprint at 0.8 is the low end of the same range. Any other amount in it was set for this patient, so it stays as it is.
  const addHigh = Boolean(bpFuel) && proteinRange && num(bpFuel.proteinGPerKg) === 0.8 && !num(bpFuel.proteinGPerKgHigh) && !num(bpFuel.proteinMinG) && !num(bpFuel.proteinMaxG);
  const fuel = addHigh ? { ...bpFuel, proteinGPerKgHigh: 1 } : bpFuel || suggested;
  const fromBlueprint = Boolean(bpFuel);
  const T = fuelTargets(fuel);
  const proTop = T?.proteinHigh || T?.protein, proText = T?.proteinHigh ? `${T.protein}–${T.proteinHigh}` : `${T?.protein}`;
  const span = (lo, hi) => (round5(lo) === round5(hi) ? `${round5(lo)}` : `${round5(lo)}–${round5(hi)}`);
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
      proteinGPerKgHigh: proteinRange ? 1 : null, proteinGPerKg: ckd ? 0.8 : goal === "gain" || cond.includes("frailty") ? 1.3 : 1.2,
      proteinRefWeightLb: +(refKg * 2.2046).toFixed(1), proteinMinG: bariatric && !ckd ? 60 : null, proteinMaxG: null,
      fatPct: 0.3, carbMaxG: null, fiberG: null,
      // Half the body weight in ounces (FOOD-038), and no more than the food guide's 80 (FOOD-073).
      waterOz: hf || (labs.egfr && labs.egfr < 30) ? null : Math.min(80, Math.round((kg * 2.2046) / 2 / 4) * 4), mealsPerDay: small ? 5 : 3,
    };
  }
  const goalKind = fuel?.goal || "maintain";
  const waterText = hf ? "the amount your heart team set" : T?.waterOz ? `${T.waterOz} oz a day` : "the amount your care team set";
  const mealCount = T?.meals || (early ? 5 : 3);
  const perMeal = T ? (mealCount >= 5 ? `about ${span(T.protein * 0.28, proTop * 0.28)} g at meals and ${span(T.protein * 0.1, proTop * 0.1)} g at snacks` : ckd ? `about ${span(T.protein / 3, proTop / 3)} g a meal` : `about ${round5(T.protein * 0.28)}–${round5(T.protein * 0.33)} g a meal`) : "";
  if (T) use("Daily targets", gentle ? "Numbers left out" : `${fmt(T.kcal)} calories, ${proText} g protein, ${T.fiber} g fiber, ${waterText} water`, fromBlueprint ? `Copied from the Health Blueprint${addHigh ? ", with the kidney book's range for protein" : ""}` : "Worked out with the Blueprint's formula from chart height, weight, age, and activity", fromBlueprint ? "Blueprint fuel plan" : "Chart + Q122", fromBlueprint ? `${BLUEPRINT}${addHigh ? " KID-002" : ""}` : `BSW-102 FOOD-014${ckd ? (proteinRange ? " KID-002" : " KID-001") : " FOOD-116"}${hf ? "" : " FOOD-038 FOOD-073"}`);
  if (T && !ckd) differ("Protein: your Blueprint formula starts at 1.2 g for each kilogram. The Macros manual gives 0.8 up to age 50, 1.0 after, and 1 to 1.5 for older adults or low muscle. The plan uses your formula.");
  if (T && ckd) differ(`Protein with kidney disease: your Blueprint template gives 0.6 to 0.8 g for each kilogram. The kidney book gives about 0.8, or 0.8 to 1.0 with diabetes, and says it is passing on a guideline. You okayed the kidney book's amounts on Dec 28, 2026. They are for kidney disease without dialysis. ${bpFuel && !addHigh && num(bpFuel.proteinGPerKg) !== 0.8 ? "The plan uses the amount in this patient's Blueprint." : `The plan uses ${T.proteinHigh ? "0.8 to 1.0" : "0.8"} for this patient.`}`);
  if (T && addHigh) checks.push(`Protein: the Blueprint gives ${T.protein} g a day. With diabetes, this plan gives a range that starts there, ${proText} g.`);
  if (T && ckd && diabetes && !diabetesShown && !egfrVeryLow) checks.push("Protein: the chart box covers diabetes and prediabetes, and no A1C of 6.5 or higher or medicine used only for diabetes is on file here. The plan uses 0.8 g per kg. With diabetes the kidney book gives 0.8 to 1.0.");
  if (T && ckd && egfrVeryLow) alerts.push(`Protein: eGFR is ${labs.egfr}. Below 25, the kidney book describes about 0.6 g per kg with close dietitian follow-up (ch 9, p 125), and it passes that on from a guideline. The page shows ${T.protein} g a day. Please confirm the amount before this goes out.`);
  if (T && bp?.fuel && suggested) {
    if (Math.abs(fuelTargets(suggested).protein - T.protein) > 15) checks.push(`Protein: the Blueprint says ${T.protein} g; the assessment suggests about ${fuelTargets(suggested).protein} g. The plan uses the Blueprint.`);
    if (goalKind === "lose" && lossBlocked) checks.push("The Blueprint sets a weight-loss goal, but the assessment shows a reason to wait (unplanned loss, low intake, frailty, pregnancy, or low BMI). Please review before this goes out.");
    if (num(bp.fuel.weightLb) && kg && Math.abs(bp.fuel.weightLb - kg * 2.2046) > 5) checks.push(`Weight in the Blueprint (${bp.fuel.weightLb} lb) and the chart (${Math.round(kg * 2.2046)} lb) differ.`);
  }

  // ---- lab helpers, read against BHW targets
  const goalText = (key) => { const g = OPTIMAL[key].goal; return typeof g === "string" ? g : g[sexKey]; };
  const isLow = (key) => { const v = labs[key], o = OPTIMAL[key].low; return v !== null && v !== undefined && o !== undefined && v < (typeof o === "object" ? o[sexKey] : o); };
  const isHigh = (key) => { const v = labs[key], o = OPTIMAL[key].high; return v !== null && v !== undefined && o !== undefined && v > o; };
  // With diabetes the A1C goal is the provider's to set for that patient, so the plan never prints the BHW goal next to it.
  const ownA1c = str(input.a1cGoal).trim();
  const a1cGoal = diabetes ? (ownA1c ? `Your goal: ${ownA1c.replace(/%?$/, "%")}` : "") : `BHW goal ${goalText("a1c")}`;
  const labChip = (key, cls = "p") => (key === "a1c" ? `<span class="lc ${cls}">A1C ${esc(labs.a1c)}%${a1cGoal ? ` · ${esc(a1cGoal)}` : ""}</span>` : labChipFor(key, cls));
  const labChipFor = (key, cls) => `<span class="lc ${cls}">${esc(OPTIMAL[key].label)} ${esc(labs[key])}${key === "a1c" ? "%" : ""} · BHW goal ${esc(goalText(key))}</span>`;
  const labWords = (key) => (key === "a1c" ? `A1C ${labs.a1c}%${a1cGoal ? ` (${a1cGoal})` : ""}` : labWordsFor(key));
  const labWordsFor = (key) => `${OPTIMAL[key].label} ${labs[key]}${key === "a1c" ? "%" : ` ${OPTIMAL[key].unit}`} (BHW goal ${goalText(key)})`;
  const toldChip = (text) => `<span class="lc w">You told us: ${esc(lower1(text))}</span>`;
  const chartChip = (text) => `<span class="lc">${esc(text)}</span>`;

  // ---- supplements in the Blueprint, matched to food tables
  const supps = arr(bp?.supplements);
  const SUPP = { iron: /\biron\b|ferrous|optiferin/i, magnesium: /magnesium/i, zinc: /\bzinc\b/i, b12: /b-?12|cobalamin/i, folate: /folate|folic|methylfolate|homocysteine|b[- ]?complex/i, vitc: /vitamin c\b|ascorb/i, vitd: /vitamin d|\bd-?3\b/i, calcium: /calcium/i, omega: /omega|fish oil|epa/i, quercetin: /quercetin/i, fiber: /fiber|phgg|psyllium|fiber|guar/i, ferment: /probiotic|lactobac|bifido/i };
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
  // Food goals from the food guide and the supplement encyclopedia. None is printed in pregnancy, where the prenatal team sets them.
  const RDA = { fiber: [T?.fiber || 25, "g"], protein: [T?.protein || 70, "g"], iron: [pregnant ? null : F && !post ? 18 : 8, "mg"], magnesium: [pregnant ? null : F ? 320 : 420, "mg"], zinc: [pregnant ? null : F ? 8 : 11, "mg"], b12: [2.4, "mcg"], folate: [pregnant ? 600 : 400, "mcg"], vitc: [pregnant ? null : F ? 75 : 90, "mg"], vitd: [null, "iu"], calcium: [1000, "mg"], omega: [0.5, "g"] };
  const GOAL_REFS = { fiber: "FOOD-014 FOOD-095", protein: "FOOD-096", iron: "FOOD-075 SUP-004 FOOD-097", magnesium: "SUP-024 FOOD-098", zinc: "FOOD-078 SUP-046 FOOD-099", b12: "FOOD-081 FOOD-100", folate: "FOOD-083 FOOD-101", vitc: "SUP-228 FOOD-102", vitd: "FOOD-085 FOOD-103", calcium: "FOOD-086 FOOD-104", omega: "FOOD-087 SUP-107 FOOD-105", quercetin: "FOOD-091 FOOD-107", ferment: "FOOD-092 FOOD-108" };
  const UNIT = { iu: "IU" }; const unitOf = (u) => UNIT[u] || u;
  const why = {};
  const because = (id, text, source, refs) => { (why[id] ||= []).push({ text, source, refs }); };
  because("fiber", T && !gentle ? `your goal is about ${T.fiber} g a day` : "it feeds your gut and keeps you regular", "Targets", "FOOD-014 FOOD-070");
  if (/0–1/.test(str(a["plants.veg_servings"]))) because("fiber", "you told us you get 0–1 servings of vegetables a day", "Q33", OWN);
  if (/Fewer than 10/.test(str(a["plants.weekly_diversity"]))) because("fiber", "you told us you eat fewer than 10 different plants a week", "Q35", "GUT-104");
  if (gi.includes("Constipation") || /Hard stools/.test(str(a["gi.bowel_pattern"]))) because("fiber", "you told us about constipation", "Q61, Q63", "FOOD-071 GUT-102");
  because("protein", T && !gentle ? `your goal is about ${proText} g a day` : "it keeps you strong and steady", "Targets", T && fromBlueprint ? BLUEPRINT : "FOOD-068");
  if (/0–1/.test(str(a["protein.meals_with_protein"]))) because("protein", "you told us protein shows up at one meal or fewer", "Q30", "FOOD-004");
  const nails = signs.some((x) => /nails/i.test(x)), hair = signs.some((x) => /Hair/i.test(x));
  if (nails) because("protein", "brittle nails can go with low protein", "Q110", "FOOD-062");
  if (isLow("ferritin")) because("iron", [labWords("ferritin"), isLow("hgb") && labWords("hgb")].filter(Boolean).join(" and "), "Lab", TARGET);
  else if (isLow("hgb")) checks.push(`${labWords("hgb")}, with ferritin ${labs.ferritin ?? "not drawn"}. Iron foods weren't added, since low iron isn't shown. Please look for another cause.`);
  if (pregnant) { because("iron", "iron matters more in pregnancy", "Chart", "FOOD-115"); because("folate", "folate matters more in pregnancy", "Chart", "FOOD-115 FOOD-083"); }
  if (isLow("rbcmg")) because("magnesium", labWords("rbcmg"), "Lab", TARGET);
  const magSigns = signs.filter((x) => /cramps|twitching|Restless/.test(x));
  if (magSigns.length) because("magnesium", `you told us about ${joinAnd(magSigns.map(lower1))}, and magnesium supports muscles and nerves`, "Q110", "FOOD-133");
  if (isLow("zinc")) because("zinc", labWords("zinc"), "Lab", TARGET);
  const zincSigns = signs.filter((x) => /taste|Hair shedding/.test(x));
  if (/slow|delayed/.test(str(a["immune.healing"]))) because("zinc", "you told us cuts heal slowly", "Q108", "FOOD-130");
  else if (zincSigns.length) because("zinc", `you told us about ${joinAnd(zincSigns.map(lower1))}, which can go with low zinc`, "Q110", "FOOD-061 FOOD-130");
  if (isLow("b12")) because("b12", labWords("b12"), "Lab", TARGET);
  if (ppi) because("b12", "your acid-lowering medicine makes food B12 harder to absorb", "Medicine list, Q114", "GUT-006 GUT-012 FOOD-080 LAB-093");
  if (metformin) because("b12", "metformin can keep B12 from getting in", "Medicine list", "FOOD-080 LAB-092");
  if (avoidTags.has("meat") || avoidTags.has("animal")) because("b12", "B12 comes from animal foods, and you leave out some or most of them", "Q68", "FOOD-082 SUP-140 LAB-090");
  if (isHigh("homocysteine")) { because("folate", `${labWords("homocysteine")}: folate, B12, B6, and B2 bring it down together`, "Lab", "LAB-006 LAB-076 FOOD-084 SUP-166"); because("b12", `${labWords("homocysteine")}`, "Lab", "LAB-006 LAB-076"); }
  const bSigns = signs.filter((x) => /corners|tongue|Numbness|Tingling|Burning/.test(x));
  if (bSigns.some((x) => /corners|tongue/.test(x))) because("folate", `you told us about ${joinAnd(bSigns.filter((x) => /corners|tongue/.test(x)).map(lower1))}, which can go with low B vitamins`, "Q110", "FOOD-063");
  if (bSigns.some((x) => /Numbness|Tingling|Burning/.test(x))) because("b12", `you told us about ${joinAnd(bSigns.filter((x) => /Numbness|Tingling|Burning/.test(x)).map(lower1))}`, "Q110", "SUP-149 FOOD-128");
  if (bSigns.length || isHigh("homocysteine")) gap("FOOD-122");
  if (why.iron) because("vitc", "it helps you absorb iron from plants", "Follows iron", "FOOD-074 LAB-050 SUP-226");
  if (/slow|delayed/.test(str(a["immune.healing"]))) because("vitc", "you told us about slow healing", "Q108", "FOOD-131");
  if (isLow("vitd")) because("vitd", labWords("vitd"), "Lab", TARGET);
  if (cond.includes("osteopenia")) { because("calcium", "low bone density in your chart", "Chart", "FOOD-114"); because("vitd", "low bone density in your chart", "Chart", "FOOD-114"); }
  if (!ckd && avoidTags.has("dairy")) because("calcium", "you leave out dairy, so calcium has to come from other foods", "Q58–Q60", "FOOD-104 FOOD-134");
  if (isHigh("tg")) because("omega", labWords("tg"), "Lab", "BSW-046");
  if (isHigh("crp")) because("omega", labWords("crp"), "Lab", "FOOD-132 FOOD-024");
  if (goals.includes("Cognition / Attention") && !arr(a["protein.source_frequency"]).includes("Fish / Seafood")) because("omega", "you told us focus is one of your goals, and fish isn't in your usual foods", "Q1, Q31", "FOOD-132");
  if (cond.includes("lipids")) because("omega", "cholesterol is on your health list", "Chart", "FOOD-132 SUP-107");
  for (const id of Object.keys(SUPP)) { const s = suppFor(id); if (s) because(id, `${s.name}, ${s.dose}, is in your Health Blueprint`, "Blueprint", BLUEPRINT); }
  if (!why.ferment && !histamine && !cond.includes("htn") && /Fewer than 10|10–19/.test(str(a["plants.weekly_diversity"])) && gi.length && !gi.includes("Post-meal bloating") && !MED_NOTES.some((m) => m.noFerment && m.re.test(meds))) because("ferment", "you told us about gut symptoms and a small mix of plant foods", "Q35, Q61", "FOOD-092");
  if (histamine) delete why.ferment;
  if (kidney && !suppFor("calcium")) delete why.calcium;
  if (labs.ferritin > 150) { if (suppFor("iron")) alerts.push(`Ferritin is ${labs.ferritin} and the Blueprint lists iron. Please confirm before this goes out.`); }
  if (labs.egfr && labs.egfr < 60 && suppFor("magnesium")) alerts.push("eGFR is under 60 and the Blueprint lists magnesium. Please confirm the dose. The kidney book says magnesium salts are in general avoided in CKD stages 3 to 5.");
  if (highK && supps.some((s) => /potassium/i.test(s.name))) alerts.push("Potassium is high and the Blueprint lists potassium. Please confirm.");
  if (avoidTags.has("fish") && suppFor("omega") && avoid.items.some((i) => i.id === "fish" && i.kind === "strict")) alerts.push("Fish allergy and fish oil in the Blueprint. Please confirm the source (algae oil is an option).");

  // ---- meals
  const stove = arr(a["prep.kitchen_equipment"]).length === 0 || arr(a["prep.kitchen_equipment"]).some((x) => /Stove|Air fryer|Microwave/.test(x));
  const minutes = /Under 15/.test(str(a["prep.dinner_time_minutes"])) ? 15 : /15–30/.test(str(a["prep.dinner_time_minutes"])) ? 30 : 60;
  const cuisineText = `${str(a["culture.familiar_cuisines"])} ${str(a["culture.heritage_keep"])}`.toLowerCase();
  const CUISINE = { southern: /southern|soul|black american|african american|collard|grits|baltimore/, caribbean: /caribbean|jamaica|haiti|trinidad|jerk|plantain|island/, westafrican: /african(?! american)|nigeria|ghana|jollof|fufu/, latin: /latin|mexic|salvador|dominican|puerto|tortilla|taco/, southasian: /indian|south asian|pakistan|bangla|dal\b|chapati|roti|curry/, mediterranean: /mediterr|greek|italian|middle east|leban/, eastasian: /east asian|chinese|korean|japan|vietnam|thai|filipin/, american: /american/ };
  const CUISINE_NAME = { southern: "Southern", caribbean: "Caribbean", westafrican: "West African", latin: "Latin", southasian: "South Asian", mediterranean: "Mediterranean", eastasian: "East Asian" };
  const likes = Object.keys(CUISINE).filter((k) => CUISINE[k].test(cuisineText));
  const styles = arr(a["pattern.interested_styles"]);
  const EATS = [[/Poultry/, "chicken thigh turkeyg turkeyb", "poultry"], [/Fish/, "salmon salmoncan tuna sardine cod trout shrimp", "fish"], [/Eggs/, "egg", "eggs"], [/Greek Yogurt/, "greekyog cottage yogurt", "yogurt"], [/Beef/, "beef pork", "beef or pork"], [/Beans \/ Lentils/, "lentils blackbeans bep kidneybeans chickpeas whitebeans", "beans and lentils"], [/Tofu/, "tofu", "tofu"], [/Nuts \/ Seeds/, "almonds walnuts pumpkinseeds pb almondbutter chia flax", "nuts and seeds"], [/^Oats/, "oats", "oatmeal"], [/^Rice/, "rice brownrice", "rice"], [/^Bread/, "wwbread whitebread", "bread"], [/^Pasta/, "pasta wwpasta", "pasta"], [/Potatoes/, "potato sweetpotato", "potatoes"], [/Tortillas/, "corntort chapati", "flatbread"], [/Leafy/, "spinach collards romaine", "greens"], [/Berries/, "blueberries strawberries raspberries", "berries"]];
  const eatsText = [...arr(a["protein.source_frequency"]), ...arr(a["carbs.regular_foods"]), ...arr(a["plants.group_frequency"])];
  const eats = EATS.filter(([re, , word]) => eatsText.some((x) => re.test(x)) && !(word === "fish" && avoidTags.has("fish")));
  const safeText = said(a["sensory.safe_foods"]).toLowerCase();
  const textures = arr(a["sensory.eating_environment"]);
  const budgetTight = /Tight/.test(str(a["access.budget_tier"])) || /Sometimes|Often/.test(str(a["access.food_worry_12mo"])) || /Sometimes|Often/.test(str(a["access.food_ran_out_12mo"]));
  const reflux = gi.includes("Reflux / Heartburn") || eatBarriers.includes("Reflux / Heartburn") || cond.includes("gerd");
  const bloat = gi.includes("Post-meal bloating") || gi.includes("Excess gas") || cond.includes("ibs");
  const nutrientNeeds = ["iron", "magnesium", "zinc", "folate", "calcium", "omega"].filter((k) => why[k]);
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
    if (textures.some((t) => /textures/.test(t))) { if (m.tags.includes("mixed")) s -= 5; if (m.tags.includes("plain")) { s += 3; reasons.push("plain, with foods kept separate"); } }
    if (textures.includes("Strong smells") && m.tags.includes("smelly")) s -= 6;
    if (bloat) { if (m.avoid.some((t) => t === "legume" || t === "onion")) s -= 4; else if (!m.slots.includes("S")) reasons.push("made without onion or beans, two common causes of gas"); }
    if (reflux && m.tags.includes("spicy")) s -= 5;
    if (highK) { s -= m.groups.length * 2; if (!m.groups.length) reasons.push("free of beans, fruit, and dairy, so it's easy on your potassium"); else reasons.push(`one small portion of ${{ legume: "beans", fruit: "fruit", dairy: "dairy" }[m.groups[0]]}, and no other potassium-rich group`); }
    else {
      if (why.iron && m.n.iron >= 2.5) { s += 2; reasons.push(gentle ? "a good source of iron" : `about ${m.n.iron} mg of iron`); }
      if (why.magnesium && m.n.magnesium >= 75) { s += 1.5; reasons.push("a good source of magnesium"); }
      if (why.omega && m.n.omega >= 0.9) { s += 2; reasons.push(gentle ? "rich in omega-3" : `about ${m.n.omega.toFixed(1)} g of omega-3`); }
      if (why.calcium && m.n.calcium >= 250) { s += 1.5; reasons.push("a good source of calcium"); }
    }
    if (m.n.protein >= (m.slots.includes("S") ? 6 : ckd ? 12 : 20)) { s += 2; reasons.push(gentle ? "a good source of protein" : `about ${Math.round(m.n.protein)} g protein`); } else if (m.n.protein < (m.slots.includes("S") ? 1 : 9)) s -= 3;
    if (styles.some((x) => /Plant-forward/.test(x)) && !m.avoid.includes("meat")) s += 1;
    if (e) reasons.push(`uses ${e[2]}, which you already eat`);
    return { m, s, reasons: uniq(reasons) };
  };
  // The kidney book names three groups as the richer potassium sources: beans, fruit, and dairy (KID-017). While potassium is up, a meal has
  // one of them at most. The foods in QUIET aren't named in the readable chapters, so they are left out as a precaution and the provider is told.
  const QUIET = ["spinach", "potato", "sweetpotato", "tomcan", "tomato", "avocado", "butternut", "collards", "pumpkinseeds", "banana", "kiwi", "prunes", "plantain", "coconutmilk"];
  const kidneyOk = (m) => !highK || (m.groups.length <= 1 && !m.avoid.includes("corn") && !m.foods.some((f) => QUIET.includes(f)));
  const skipMeals = arr(input.skipMeals);
  const mealWords = (m) => `${m.name} ${m.items.join(" ")}`;
  // Meals and the shopping list name plain foods, with no "low-sodium" or "no salt".
  const plainFood = (text) => (text.replace(/\b(low-sodium|unsalted) /gi, "").replace(/, no salt( added)?/gi, "").replace(/^./, (x) => x.toUpperCase()));
  const pool = MEALS.map((m) => ({ ...m, name: plainFood(m.name), items: m.items.map((i) => (/salt|sodium/i.test(i) ? lower1(plainFood(i)) : i)) })).filter((m) => !skipMeals.includes(m.id) && fits(m.avoid) && kidneyOk(m) && !(histamine && HISTAMINE.test(mealWords(m))) && !nameBlocked(mealWords(m))).map(scoreMeal).sort((x, y) => y.s - x.s);
  const slot = (code) => pool.filter((x) => x.m.slots.includes(code));
  const lowMeals = ["B", "L", "D", "S"].filter((c) => slot(c).length < 2);
  if (lowMeals.length) checks.push(`Few meals in the library fit this patient's food limits (${lowMeals.map((c) => ({ B: "breakfast", L: "lunch", D: "dinner", S: "snacks" }[c])).join(", ")}). Please add ideas by hand.`);
  if (pool.length) gap("FOOD-120");

  // ---- one sample day: the closest match to the protein and fiber goals among meals that already fit the person
  const day = pickDay();
  function pickDay() {
    if (!T || !slot("B").length || !slot("L").length || !slot("D").length) return null;
    const top = (c, n) => slot(c).slice(0, n);
    const snacks = top("S", 9), combos = [];
    if (mealCount >= 5) for (let i = 0; i < snacks.length; i++) for (let j = i + 1; j < snacks.length; j++) combos.push([snacks[i], snacks[j]]);
    if (!combos.length) combos.push(...snacks.map((x) => [x]));
    // One portion each when the plan asks for small plates or holds protein to a kidney goal.
    const portions = ckd || early || mealCount >= 5 ? [1] : [1, 1.5];
    let best = null;
    const DAY_KEYS = ["protein", "fiber", ...nutrientNeeds];
    const grams = (m) => m.avoid.find((t) => /poultry|fish|beef|pork|soy|legume|egg|shellfish/.test(t)) || "";
    for (const b of top("B", 7)) for (const l of top("L", 9)) for (const d of top("D", 9)) {
      if (l.m.id === d.m.id || b.m.id === l.m.id || b.m.id === d.m.id) continue;
      for (const sn of combos) {
        if (sn.some((x) => [b.m.id, l.m.id, d.m.id].includes(x.m.id))) continue;
        for (const pl of portions) for (const pd of portions) {
          const parts = [[b, 1], [l, pl], [d, pd], ...sn.map((x) => [x, 1])];
          const n = total(parts, DAY_KEYS);
          let cost = Math.max(0, T.protein - n.protein) / T.protein * 70 + Math.max(0, n.protein - proTop * (ckd ? 1.02 : 1.12)) / T.protein * (ckd ? 140 : 70);
          cost += (Math.max(0, T.fiber - n.fiber) / T.fiber) * 35;
          for (const k of nutrientNeeds) cost += Math.max(0, 1 - n[k] / (RDA[k]?.[0] || 1)) * 5;
          if (grams(l.m) && grams(l.m) === grams(d.m)) cost += 4;
          if (grams(b.m) && (grams(b.m) === grams(l.m) || grams(b.m) === grams(d.m))) cost += grams(b.m) === "fish" ? 10 : 3;
          if (l.m.foods[0] === d.m.foods[0]) cost += 6;
          if (b.m.foods[0] === l.m.foods[0] || b.m.foods[0] === d.m.foods[0]) cost += 4;
          const carbsShared = ["rice", "wwbread", "pasta"].filter((f) => l.m.foods.includes(f) && d.m.foods.includes(f)).length; cost += carbsShared * 2;
          if (sn.length > 1 && sn[0].m.foods.some((f) => sn[1].m.foods.includes(f))) cost += 5;
          if (highK) { const g = parts.flatMap(([x]) => x.m.groups); cost += (g.length - new Set(g).size) * 6; }
          cost += (pl > 1 ? 2 : 0) + (pd > 1 ? 1 : 0);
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
  if (day && !gentle) {
    if (day.n.protein < T.protein * 0.8) checks.push(`The sample day counts about ${Math.round(day.n.protein)} g protein against a goal of ${proText} g. Foods with no amount in the food guide, such as bread, rice, and nut butter, aren't counted.`);
    if (ckd && day.n.protein > proTop * 1.05) checks.push(`The sample day counts about ${Math.round(day.n.protein)} g protein, over the kidney goal of ${proText} g.`);
    gap("FOOD-121");
  }

  // ------------------------------------------------------------------ page content
  const L = {}, X = {}, M = {}, flags = { sample: Boolean(input.sample), draft: Boolean(input.draft) };
  const goalWords = said(a["goals.success_measure"]) || said(a["goals.top_priority"]);
  const topGoals = goals.map((g) => FULL[g]).filter(Boolean);
  X.full_name = fullName; X.first_name = first; X.date = input.date || ""; X.reviewed = input.draft ? "For review by Amaris Murray, CRNP." : "Reviewed by Amaris Murray, CRNP.";
  X.hero_lead = `Thank you for sharing so much about how you eat and how you feel. ${topGoals.length ? `You told us ${joinAnd(topGoals.slice(0, 3))} ${topGoals.length > 1 ? "matter" : "matters"} most to you right now, so that's where this plan starts.` : "This plan starts from what you told us."} It keeps foods you already like, and it shows how to use them.`;

  // -- why this plan
  const cards = [];
  const card = ({ refs, source, ...c }) => { if (cards.length < 7) { cards.push(c); use("Why this plan", c.title, untag(c.chips_html) || c.text, source, refs); } };
  const tired = screen.includes("Persistent fatigue / low energy");
  if (isLow("ferritin")) card({ tag: "Iron", title: labs.ferritin < 40 ? "Your iron stores are running low" : "Your iron stores are a little under our goal", text: `Iron helps your body carry oxygen, and it supports energy and focus. ${ppi ? "Your stomach medicine lowers the acid that helps you take iron in. " : ""}${hair ? "Thin or shedding hair can go with low iron." : "Food is a good place to build this back."}`, chips_html: [labChip("ferritin"), isLow("hgb") && labChip("hgb", "w"), tired && toldChip("ongoing tiredness"), hair && toldChip("hair shedding")].filter(Boolean).join(""), helps: "Iron-rich foods paired with vitamin C, and coffee or tea kept away from those meals.", source: "Labs, Q98, Q110", refs: `LAB-002 LAB-027 LAB-048 LAB-050 LAB-051 FOOD-127 FOOD-117${ppi ? " SUP-014" : ""}${hair ? " FOOD-061 FOOD-206" : ""}` });
  if (kidney) card({ tag: "Kidneys", title: highK ? "Your kidneys need a lighter load, and potassium is a little high" : "Your kidneys need a lighter load", text: "Your kidneys clear extra potassium and the leftovers from protein. When they filter more slowly, those can build up. The right portions let you keep most of the foods you like.", chips_html: [labs.egfr && `<span class="lc p">eGFR ${esc(labs.egfr)}</span>`, highK && `<span class="lc p">Potassium ${esc(labs.k)} · goal 5.0 or below</span>`].filter(Boolean).join(""), helps: `A planned amount of protein${highK ? ", and small portions of beans, fruit, and dairy" : ""}.`, source: "Labs", refs: `KID-018 KID-008${highK ? " KID-013 KID-017" : " KID-014"}` });
  const sugarSyms = arr(a["glucose.symptoms"]).filter((x) => x !== "None of these");
  const sugarOn = diabetes || isHigh("a1c") || sugarSyms.length > 0 || screen.includes("Post-meal sleepiness or pre-meal shakiness");
  const sugarTold = sugarSyms.length ? toldChip(`${joinAnd(sugarSyms.slice(0, 3).map(lower1))}${said(a["glucose.timing"]) && !/Variable/.test(str(a["glucose.timing"])) ? `, ${lower1(str(a["glucose.timing"]))}` : ""}`) : "";
  if (sugarOn) card({ tag: "Blood sugar", title: diabetes ? "Your blood sugar needs steady support" : isHigh("a1c") ? "Your blood sugar is a little above our goal" : "Your energy dips may be tied to your meals", text: "Sweets and refined starches reach your blood fast when you eat them alone. Fat, fiber, and protein slow that down and help keep your sugar steady.", chips_html: [labs.a1c && (diabetes || isHigh("a1c")) && labChip("a1c"), sugarTold].filter(Boolean).join("") || toldChip("sleepy after meals or shaky before them"), helps: "Protein and fiber first, steady portions of starch, and a short walk after meals.", source: "Labs, Q103–Q104", refs: "FOOD-002 FOOD-003 BSW-095 BSW-138" });
  if (unplannedLoss || cond.includes("frailty")) card({ tag: "Muscle", title: "Your body has been running on too little", text: `Some of the weight people lose is muscle. ${arr(a["function.limitations"]).filter((x) => x !== "None").length ? "That can make everyday things harder, like the ones you told us about. " : ""}More food, with protein spread through the day, helps you rebuild.`, chips_html: [unplannedLoss && toldChip(said(a["weight.change_amount"]) ? `weight down ${str(a["weight.change_amount"]).replace(/^lost\s*/i, "")} without trying` : "losing weight without trying"), arr(a["function.limitations"]).filter((x) => x !== "None").length && toldChip(`harder now: ${joinAnd(arr(a["function.limitations"]).filter((x) => x !== "None").slice(0, 3).map(lower1))}`)].filter(Boolean).join(""), helps: "Protein at each meal, richer foods in small plates, and food by the clock.", source: "Q5–Q8, Q123", refs: "BSW-081 BSW-100 BSW-079 FOOD-004" });
  if (gi.length || early) card({ tag: "Gut", title: "Your gut needs meals that are easier to handle", text: `${ppi ? "With less stomach acid, protein is harder to break down. " : ""}${early ? "An overfull stomach can push acid back up, and big, rushed meals are harder to digest. " : ""}Smaller meals that you chew well give your gut less to do at one time.`, chips_html: [gi.length && toldChip(joinAnd(gi.slice(0, 3).map(lower1))), early && toldChip("getting full early"), ppi && chartChip("Acid-lowering medicine")].filter(Boolean).join(""), helps: `${mealCount >= 5 ? "Smaller meals, more often" : "Steady, unhurried meals"}, and fiber added slowly.`, source: "Q15, Q61, medicine list", refs: `GUT-001 GUT-002 GUT-105 FOOD-072${ppi ? " GUT-010" : ""}` });
  if (isLow("b12") || isHigh("homocysteine")) card({ tag: "B vitamins", title: isHigh("homocysteine") ? "Your B vitamins need support" : "Your B12 is below our goal", text: `B12 supports your nerves, memory, and red blood cells. It works with folate, B6, and B2 to keep homocysteine down. ${metformin ? "Metformin can keep some B12 from getting in. " : ""}${ppi ? "Less stomach acid means less B12 gets out of food. " : ""}`.trim(), chips_html: [isLow("b12") && labChip("b12"), isHigh("homocysteine") && labChip("homocysteine"), bSigns.length && toldChip(joinAnd(bSigns.map(lower1)))].filter(Boolean).join(""), helps: `Foods with these B vitamins${suppFor("b12") ? ", along with the B12 in your Blueprint" : ""}.`, source: "Labs, medicine list", refs: `LAB-005 LAB-076 FOOD-128 SUP-166${ppi ? " LAB-093" : ""}${metformin ? " LAB-092" : ""}` });
  if (isLow("vitd")) card({ tag: "Vitamin D", title: "Your vitamin D is below our goal", text: "Vitamin D supports your bones, immune system, and mood. Few foods have much of it, and darker skin, sunscreen, and winter all cut down what your skin makes.", chips_html: labChip("vitd", labs.vitd < 30 ? "p" : "w"), helps: `Vitamin D foods${suppFor("vitd") ? ", plus the dose in your Blueprint" : ""}.`, source: "Labs", refs: "LAB-007 LAB-113 LAB-115 FOOD-129 FOOD-085" });
  const crashy = /crash|slump/.test(str(a["energy.daily_pattern"]));
  const skips = /3–5|daily/i.test(str(a["meals.skip_frequency"])), longGaps = /3–5|Daily/.test(str(a["meals.long_fasts_6h"]));
  if (longGaps) gap("BSW-110");
  if ((skips || longGaps) && !unplannedLoss) card({ tag: "Timing", title: "A steadier rhythm may help", text: `Your gut and your blood sugar both follow a daily clock, and regular meals help set it. ${crashy || sugarSyms.length ? "Food spread through the day may help with the dips you told us about." : "Food spread through the day also makes it easier to get enough protein."}`, chips_html: [skips && toldChip(`skipping meals ${lower1(str(a["meals.skip_frequency"]))}`), longGaps && toldChip(`6+ hours without food, ${lower1(str(a["meals.long_fasts_6h"]))}`)].filter(Boolean).join(""), helps: skips ? "A simple rhythm, with easy food ready for the meal you tend to miss." : "A small snack in the middle of the long gap.", source: "Q20, Q24", refs: "FOOD-026 FOOD-028 FOOD-004 BSW-150" });
  if (isHigh("crp") && cards.length < 6) card({ tag: "Inflammation", title: "There's some inflammation to calm", text: `hs-CRP goes up when there's inflammation in the body. ${cap(joinAnd([!avoidTags.has("fish") && "oily fish", "olive oil", !avoidTags.has("treenut") && "nuts", "colorful vegetables", "fruit"].filter(Boolean)))} are foods that help calm it.`, chips_html: labChip("crp", "w"), helps: avoidTags.has("fish") ? "Plant omega-3 foods and more color on your plate." : "Omega-3 foods and more color on your plate.", source: "Labs", refs: "LAB-017 LAB-273 FOOD-024 FOOD-017 FOOD-132" });
  L.why_cards = cards;
  X.goal_words = goalWords ? oneSentence(goalWords) : "";
  X.goal_note = [said(a["goals.desired_timeframe"]) && `You hope to notice a change in ${oneSentence(lower1(str(a["goals.desired_timeframe"])))}.`, topGoals.length && `Your goals: ${joinAnd(topGoals)}.`].filter(Boolean).join(" ") || "We'll come back to these words at your next visit.";
  if (goalWords) use("Why this plan", "Goal in their words", `“${oneSentence(goalWords)}”`, said(a["goals.success_measure"]) ? "Q94" : "Q2", OWN);
  if (wantsLoss && goalKind !== "lose") {
    X.goal_adjust_title = goalKind === "gain" ? "Strength comes first, for now" : "Steady comes first, for now";
    X.goal_adjust = `You told us you'd like to lose weight. ${unplannedLoss ? "You've already lost weight without trying, and some of that is likely muscle." : lowIntake ? "Right now you're eating less than usual." : gentle ? "We're keeping the focus on energy and regular meals, not the scale." : pregnant ? "Pregnancy and breastfeeding aren't the time for a weight-loss plan." : "Your numbers point to rebuilding first."} ${gentle ? "We'll talk about how you feel at each visit." : "Cutting back now could cost you muscle. Once you're eating well and feeling stronger, we'll look at this goal again together."}`;
    use("Why this plan", X.goal_adjust_title, "Weight-loss goal held: " + [unplannedLoss && "unplanned loss", lowIntake && "low intake", cond.includes("frailty") && "frailty", pregnant && "pregnancy or breastfeeding", gentle && "eating disorder history", bmi !== null && bmi < 20 && "low BMI"].filter(Boolean).join(", "), "Q1, Q5–Q8, Q14, chart", "BSW-101 BSW-081 BSW-078");
  }

  // -- where to start
  const firstTimes = clockTimes(a["meals.first_food_time"]);
  const coffeeFirst = /coffee|tea/i.test(str(a["meals.first_food_time"])) || /coffee|tea/i.test(str(a["meals.usual_breakfast"])) && !/egg|toast|oat|yog|cereal|grits|bread|sandwich/i.test(str(a["meals.usual_breakfast"]));
  const lowWater = /Less than 24/.test(str(a["hydration.plain_water"])), midWater = /24–48/.test(str(a["hydration.plain_water"]));
  const sweetDrinks = /soda|sweet tea|sugar|juice|lemonade|energy drink|ginger ale|sports drink|half and half|frappuccino/i.test(str(a["hydration.other_beverages"]));
  const juice = /juice/i.test(str(a["hydration.other_beverages"]));
  const lastCaf = clockTimes(a["hydration.last_caffeine"])[0];
  const lateCaf = lastCaf !== undefined && lastCaf >= 13 * 60;
  const bName = (slot("B").find((x) => x.m.minutes <= 12) || slot("B")[0])?.m.name.toLowerCase();
  const hasBreakfast = said(a["meals.usual_breakfast"]) && !coffeeFirst && !arr(a["meals.skipped_which"]).includes("Breakfast");
  const steps = [];
  const step = (rank, title, reason, source, refs) => steps.push({ rank, title, why: reason, source, refs });
  if (coffeeFirst || skips || /0–1/.test(str(a["protein.meals_with_protein"])) || arr(a["meals.skipped_which"]).includes("Breakfast")) step(1, coffeeFirst ? "Eat something with protein in the morning, before your coffee." : hasBreakfast ? "Add protein to your breakfast." : "Eat something with protein in the morning.", `${bName ? `Try ${bName}. ` : ""}${coffeeFirst && why.iron ? "Coffee can block iron, so give it about 2 hours after your iron foods." : "Eating early helps set your body's clock for the day."}`, "Q22, Q26, Q30", `FOOD-026 FOOD-004${coffeeFirst && why.iron ? " FOOD-076" : ""}`);
  if (highK) step(1.2, "Keep beans, fruit, and dairy to small portions, one of them at a meal.", `These are some of the richer sources of potassium, and yours was ${labs.k}. We'd like it at 5.0 or below.`, "Lab: potassium", "KID-013 KID-017");
  if (mealCount >= 5 && gentle) step(1.5, "Eat five times a day, by the clock.", "A regular time is easier to follow than a signal that comes and goes.", "Q14, Q15, chart", OWN);
  else if (mealCount >= 5) step(1.5, "Eat smaller amounts, five times a day.", unplannedLoss ? "It's easier to reach enough food when no one plate has to be big." : "Large, rushed meals are harder on digestion.", "Q14, Q15", "GUT-001 GUT-002");
  if ((unplannedLoss || cond.includes("frailty")) && !ckd) step(1.7, "Add one richer food to something you already eat.", `Try ${joinAnd(["olive oil in your soup", !avoidTags.has("dairy") && "yogurt in your grits or on fruit"].filter(Boolean)).replace(" and ", ", or ")}. It adds energy without a bigger plate.`, "Q5–Q8", "BSW-075 BSW-100");
  if (sweetDrinks) step(2, "Trade one sweet drink a day for water or unsweetened tea.", juice ? `Start with the juice. A 16-ounce glass has about 48 grams of sugar${highK ? ", and fruit is one of the richer sources of potassium" : ""}.` : "Sweet drinks are the largest single source of added sugar for most people.", "Q49", `FOOD-020 FOOD-021 BSW-004${highK && juice ? " KID-017" : ""}`);
  if (lowWater && !hf) step(2.2, "Drink one full glass of water when you wake up.", "You told us you get less than 3 cups a day. One glass is a good first win.", "Q48", "FOOD-038");
  if (sugarOn) step(2.3, "Eat your protein and vegetables first, then your starch.", "Same plate, new order. It helps keep your blood sugar steadier.", "Labs, Q103", "BSW-095 BSW-138");
  if (why.iron && !coffeeFirst) step(2.5, "Have a vitamin C food with your iron foods.", "Strawberries, kiwi, or broccoli on the same plate help you take in more.", "Lab: ferritin", "FOOD-074");
  if (gi.includes("Constipation") && !kidney) step(3, avoidTags.has("kiwi") ? "Add 4 prunes a day." : "Add 2 kiwis or 4 prunes a day.", "They can help stools move without straining.", "Q61", "FOOD-071 GUT-102");
  if (/0–1/.test(str(a["plants.veg_servings"]))) step(3.2, "Add one vegetable you like at dinner.", "Frozen counts, and it won't spoil.", "Q33", "FOOD-110 FOOD-017");
  if (lateCaf && (goals.includes("Sleep Quality & Recovery") || arr(a["rhythm.sleep_quality"]).length)) step(3.4, "Move your last caffeine to noon or earlier.", "Later cups can affect your sleep.", "Q50", "FOOD-041 FOOD-193");
  if (/Grazing/.test(str(a["snacks.frequency"]))) step(3.6, "Eat a full dinner, then one planned snack.", "Eating all evening can dull your gut's daily rhythm.", "Q45", "FOOD-027");
  if (/3\+/.test(str(a["fats.processed_meat_freq"])) && !avoidTags.has("meat")) step(4, "Trade deli meat or bacon for chicken, eggs, or beans twice a week.", "Processed meats are linked with high blood pressure and heart disease.", "Q43", "FOOD-011");
  if (midWater && !hf) step(4.2, "Keep a water bottle where you sit most.", "Small sips through the day get you to your goal.", "Q48", OWN);
  if (!steps.length) step(1, "Build one plate a day with the pattern on the next pages.", "One steady meal is a good place to start.", "Baseline", "FOOD-001");
  steps.sort((x, y) => x.rank - y.rank);
  const rated = [num(a["goals.readiness"]), num(a["goals.confidence"])].filter((v) => v !== null);
  const drive = rated.length ? Math.min(...rated) : 6, count = drive <= 4 ? 1 : drive <= 7 ? 2 : 3;
  const chosen = steps.filter((s) => !nameBlocked(s.title)).slice(0, count);
  L.first_steps = chosen.map(({ title, why: w }) => ({ title, why: w }));
  const later = steps.filter((s) => !nameBlocked(s.title)).slice(count, count + 4);
  L.later_steps = later.map((s) => ({ text: `${s.title} ${s.why}` }));
  [...chosen, ...later].forEach((s) => use("Where to start", s.title, s.why, s.source, s.refs));
  use("Where to start", `${count} starting step${count > 1 ? "s" : ""}`, `Readiness ${str(a["goals.readiness"]) || "not answered"}, confidence ${str(a["goals.confidence"]) || "not answered"}`, "Q4, Q96", OWN);
  X.first_eyebrow = count === 1 ? "One small step" : "Small steps count";
  X.first_lead = rated.length ? (drive <= 4 ? "Change can feel like a lot right now, and that's okay. Here is one step. That's enough for the next two weeks." : drive <= 7 ? "You told us you're fairly ready, with some doubts. Here are two steps that give you the most back." : "You told us you're ready and feel confident. Here are three steps to begin with.") : "Here are the steps that give you the most back.";

  // -- one page
  X.one_lead = goalWords ? `Your goal: “${oneSentence(goalWords)}.” Here's the short version of how food can help.` : "Here's the short version of how food can help.";
  L.one_tiles = gentle || !T ? [{ value: `${mealCount} times a day`, label: "Eat by the clock" }, { value: "Protein + color", label: "On your plate" }, { value: cap(waterText), label: "Water" }] : [{ value: `${proText} g`, label: ckd ? "Protein a day (your kidney goal)" : "Protein a day" }, { value: `${T.fiber} g`, label: "Fiber a day" }, { value: hf ? "Heart team's limit" : T.waterOz ? `${T.waterOz} oz` : "Ask us", label: "Water a day" }, { value: mealCount >= 5 ? "3 small meals + 2 snacks" : day?.parts.length > 4 ? "3 meals + 2 snacks" : "3 meals + 1 snack", label: "Your rhythm" }];
  if (highK) L.one_tiles.splice(1, 0, { value: "Small portions", label: "Beans, fruit, and dairy" });
  L.one_steps = L.first_steps.map((s) => ({ title: s.title, text: s.why }));
  const strict = avoid.items.filter((i) => i.kind === "strict"), pauses = avoid.items.filter((i) => i.kind === "pause"), prefs = avoid.items.filter((i) => i.kind === "preference");
  L.avoid_chips = [...strict, ...pauses].map((i) => ({ food: i.label }));
  flags.one_avoid = L.avoid_chips.length > 0;
  X.one_avoid_label = strict.length && pauses.length ? "Leave out or pause:" : strict.length ? "Leave out:" : "Pause for now:";

  // -- targets
  X.targets_eyebrow = fromBlueprint ? "The same numbers as your Health Blueprint" : "Worked out the same way as your Health Blueprint";
  X.targets_lead = goalKind === "lose" ? "Your goal is to lose weight gradually while keeping your muscle." : goalKind === "gain" ? "Your goal right now is to gain weight, muscle first." : "Your goal right now is to hold your weight steady and rebuild your stores.";
  if (T) L.target_tiles = [{ cls: "", value: fmt(T.kcal), label: "Calories", note: "a day" }, { cls: "p", value: `${proText} g`, label: "Protein", note: perMeal }, { cls: "c", value: `${T.carbs} g`, label: "Carbs", note: "a day, spread out" }, { cls: "f", value: `${T.fat} g`, label: "Fat", note: "mostly olive oil, nuts, fish" }, { cls: "", value: `${T.fiber} g`, label: "Fiber", note: bloat ? "build up slowly" : "a day" }, { cls: "w", value: hf ? "Your limit" : T.waterOz ? `${T.waterOz} oz` : "Ask us", label: "Water", note: hf ? "set by your heart team" : "a day" }];
  if (T && avoidTags.has("fish") && L.target_tiles[3]) L.target_tiles[3].note = avoidTags.has("treenut") ? "mostly olive oil and seeds" : "mostly olive oil, nuts, seeds";
  const limits = [];
  if (highK) { limits.push({ name: "Potassium", limit: "small portions of beans, fruit, and dairy, one of them at a meal", why: `Your potassium was ${labs.k}. We limit it in food when it's above 5.0.`, refs: "KID-013 KID-017" }); gap("KID-101"); }
  if (ckd && T) limits.push({ name: "Protein", limit: `about ${proText} g a day`, why: "Enough to keep muscle, without extra work for your kidneys.", refs: `${fromBlueprint ? `${BLUEPRINT} ` : ""}${addHigh || !fromBlueprint ? (proteinRange ? "KID-002 " : "KID-001 ") : ""}KID-008` });
  // The patient's page gives sodium only as an amount to have in a day, since "under" an amount can read as if none is fine. Limits go to the provider.
  const htn = cond.includes("htn"), setSodium = str(input.sodiumGoal).trim();
  const sodiumOff = /^(leave|keep)?\s*(it )?(off|none|no)\b/i.test(setSodium), sodiumCap = /under|less|below|max|limit|no more|at most|up to|[<≤]/i.test(setSodium);
  const ownSodium = setSodium && !sodiumOff && !sodiumCap && /\d,?\d{3}|\d{3}/.test(setSodium) ? setSodium.replace(/\s*(mg|milligrams?)?\s*(a|per|each|\/)?\s*(day|daily)?\s*$/i, "").replace(/\b(\d)(\d{3})\b/g, "$1,$2").replace(/(\d)\s*[-–]\s*(?=\d)/g, "$1 to ") : "";
  if (setSodium && !sodiumOff && !ownSodium) alerts.push(`Sodium: “${setSodium}” isn't on the patient's page. ${sodiumCap ? "It reads as a limit, and you asked for amounts to have." : "Please write it in mg, such as 1,800 mg."}`);
  const lowSodium = [labs.na, labs.sodium].find((v) => v !== null && v !== undefined && v < 135);
  const sodiumRisks = [lowSodium !== undefined && `blood sodium ${lowSodium}`, hf && "heart failure", cond.includes("dysautonomia") && "dysautonomia", pregnant && "pregnancy or breastfeeding", /lithium/i.test(meds) && "lithium", /sodium chloride|salt tab/i.test(meds) && "sodium tablets", gentle && "an eating disorder history"].filter(Boolean);
  const dysautonomia = cond.includes("dysautonomia");
  const sodiumWhy = `This is how much to have in a day${dysautonomia ? "" : htn ? ", for your blood pressure" : ""}. Your body needs some sodium, so please don't aim for none. Food labels list it in mg.`;
  if (sodiumOff) checks.push("Sodium: you chose to leave it off this patient's page.");
  else if (ownSodium) {
    if (!gentle) limits.push({ name: "Sodium", limit: `${ownSodium} mg a day`, why: sodiumWhy, refs: OWN });
    if (gentle) checks.push("Sodium: the amount you set isn't on the patient's page, because amounts are left out with an eating disorder history.");
  } else if (dysautonomia) {
    const hold = [htn && "high blood pressure", ckd && "kidney disease", ...sodiumRisks.filter((x) => x !== "dysautonomia")].filter(Boolean);
    alerts.push(hold.length
      ? `Sodium: this patient has dysautonomia, and also ${joinAnd(hold)}, so your usual amount for dysautonomia isn't suggested here. ${ckd ? "The kidney book says about 2,300 mg a day or less (ch 8, p 115), and it passes that on from a guideline. " : ""}The amount is yours to set.`
      : `Sodium, for your approval: about ${DYSAUTONOMIA_SODIUM.mg} mg a day (about ${DYSAUTONOMIA_SODIUM.salt} of salt), as an amount to have. This is your own amount for dysautonomia, not one from your books. It isn't on the patient's page. To approve it, type the amount in the studio's sodium box.${lowSodium === undefined && num(labs.na ?? labs.sodium) === null ? " No blood sodium is on file here." : ""}`);
  } else if (htn && sodiumRisks.length) alerts.push(`Sodium: this patient has high blood pressure, and also ${joinAnd(sodiumRisks)}, so the 1,500 to 2,000 mg a day range isn't on their page. That is your rule, and it isn't from your books. If you set an amount to have in a day, that shows instead.`);
  else if (htn) {
    limits.push({ name: "Sodium", limit: "1,500 to 2,000 mg a day", why: sodiumWhy, refs: "FOOD-157" });
    differ(`Sodium: the page gives your pick, Houston's 1,500 to 2,000 mg a day for high blood pressure (nutraceuticals book, ch 18, p 306). The next page and the plan table use 1,500 mg or less (pp 307, 317). ${ckd ? "The kidney book says about 2,300 mg or less (ch 8, p 115)." : "Your Blueprint template says under 2,300 mg."}`);
    checks.push(`Before the sodium range goes out, please check for low blood sodium. ${lowSodium === undefined && num(labs.na ?? labs.sodium) === null ? "None is on file here. " : ""}${/hydrochlorothiazide|chlorthalidone|hctz|indapamide/i.test(meds) ? "This patient takes a water pill that can lower it. " : ""}(This check isn't from your books.)`);
  } else if (ckd || hf || lowSodium !== undefined) alerts.push(`Sodium: ${joinAnd([ckd && "kidney disease", ...sodiumRisks].filter(Boolean))}, with no amount on the patient's page. ${ckd ? "The kidney book says about 2,300 mg a day or less (ch 8, p 115), and it passes that on from a guideline. " : ""}If you set an amount to have in a day, it shows on the page.`);
  if (!T && limits.some((l) => l.name === "Sodium")) alerts.push("Sodium: the daily targets need a height, weight, and age, so the sodium amount isn't on the page yet.");
  if (hf) limits.push({ name: "Fluids", limit: "the amount your heart team set", why: "Please follow their number over any other in this plan.", refs: OWN });
  L.limits = gentle ? [] : limits.map(({ refs, ...x }) => x);
  limits.forEach((l) => use("Daily targets", `${l.name}: ${l.limit}`, l.why, "Labs, chart", l.refs));

  // -- pattern
  const PATTERNS = [
    [ckd && diabetes, "Kidney-friendly, steady-carb", ["kidney health", "blood sugar"], "It keeps protein and potassium in a range your kidneys can handle, and keeps carbs steady for your blood sugar.", "rice in measured portions, cabbage, peppers, cauliflower, green beans, olive oil", `sweet drinks${highK ? ", large portions of beans, fruit, and dairy" : ""}${highPhos ? ", foods with “phos” on the label" : ""}`, "KID-099 KID-058 BSW-095"],
    [kidney, "Kidney-friendly, plant-forward", ["kidney health"], "It lowers the load on your kidneys while keeping meals filling.", "rice, cabbage, peppers, cauliflower, green beans, olive oil", `fast food, fried food${highK ? ", large portions of beans, fruit, and dairy" : ""}${highPhos ? ", foods with “phos” on the label" : ""}`, "KID-099 KID-005 BSW-003 FOOD-025"],
    [pregnant, "Balanced plate for pregnancy", ["you and your baby"], "It brings in folate, iron, choline, iodine, and DHA from food, with regular meals.", "eggs, beans, cooked greens, low-mercury fish, dairy or fortified milk, fruit", "raw or undercooked meat, fish, and eggs; high-mercury fish; alcohol", "FOOD-115 BSW-085"],
    [unplannedLoss || cond.includes("frailty") || goalKind === "gain", "Muscle-building, energy-rich", ["strength", "healthy weight"], "It gets more protein and energy into smaller plates, so you can rebuild without feeling stuffed.", "eggs, fish, chicken, beans, yogurt, olive oil, nut butters, soft vegetables", "filling up on broth, salad, or drinks before you eat", "BSW-100 BSW-075 BSW-029 FOOD-116"],
    [diabetes || isHigh("a1c"), "Mediterranean-style, steady-carb", ["blood sugar", "heart health"], "It keeps carbs, and changes which ones you eat and when. This way of eating can help insulin work better.", "vegetables, beans, fish, olive oil, nuts, berries, whole grains", "sweet drinks, white bread, pastries, large rice or pasta portions", "FOOD-037 BSW-003 BSW-026 BSW-095"],
    [cond.includes("htn"), "DASH-style", ["blood pressure"], "It fills your plate with vegetables, fruit, and beans. Eating this way can help lower blood pressure.", "vegetables, fruit, beans, yogurt, fish, nuts", "bacon, sausage, deli meat, and fried food", "FOOD-113 FOOD-011 FOOD-155"],
    [cond.includes("ibs"), "Gentle, low-FODMAP trial", ["bloating and bowel changes"], "It eases your gut for 2 to 6 weeks. Then you add foods back one type at a time to find what works for you.", "the proteins, rice, and vegetables you already know sit well with you", "onion, wheat, beans, and gum or candy sweetened with sorbitol or mannitol, during the trial", "GUT-030 GUT-031 GUT-032 GUT-100"],
    [bloat || reflux || early, "Mediterranean-style, gentle on the gut", ["gut comfort", "energy"], "It has the protein, iron, and healthy fats you need, in meals that aren't large or rushed.", "eggs, fish, chicken, rice, cooked greens and carrots, berries, olive oil", "very large or rushed meals, fried food", "GUT-001 GUT-101 FOOD-024 FOOD-025"],
    [true, "Mediterranean-style", ["energy", "heart health"], "It's built on whole foods, colorful plants, olive oil, and fish.", "vegetables, beans, fish, olive oil, nuts, fruit, whole grains", "sweet drinks, fried food, processed meat", "FOOD-037 FOOD-024 FOOD-011 FOOD-020"],
  ];
  const P = PATTERNS.find((p) => p[0]);
  if (P[1].includes("FODMAP")) gap("GUT-116");
  const cleanFoods = (text) => { const list = text.split(/,\s*(?:and\s+)?/).filter((f) => { const t = AVOID_TERMS.filter((x) => x.re.test(f)).flatMap((x) => x.tags); const meat = /chicken|turkey/.test(f) ? ["poultry", "meat"] : []; return fits([...t, ...meat]) && !nameBlocked(f) && !(histamine && HISTAMINE.test(f)); }); return list.join(", "); };
  X.pattern_name = bp?.pattern?.name || P[1];
  X.pattern_why = P[3];
  X.eat_more = bp?.pattern?.eatMore || cleanFoods(P[4]);
  const saltWord = /sodium|\bsalt(y|ed)?\b/i, bpLess = str(bp?.pattern?.eatLess);
  if (saltWord.test(bpLess)) checks.push("The Blueprint's “eat less” list mentions salt. This plan leaves that part out.");
  const less = [bpLess ? bpLess.split(/,\s*/).filter((f) => !saltWord.test(f)).join(", ") || P[5] : P[5]];
  if (/3\+/.test(str(a["fats.fried_frequency"])) && !/fried/.test(less[0])) less.push("fried food");
  if (/3\+|1–2x/.test(str(a["fats.processed_meat_freq"])) && !/processed|deli/.test(less[0]) && !avoidTags.has("meat")) less.push("bacon, sausage, and deli meat");
  X.eat_less = less.join(", ");
  L.pattern_for = P[2].map((t) => ({ text: `Chosen for: ${t}` }));
  use("Eating pattern", X.pattern_name, bp?.pattern ? "Copied from the Health Blueprint" : `Chosen for ${joinAnd(P[2])}`, bp?.pattern ? "Blueprint food plan" : "Chart, labs, symptoms", `${bp?.pattern ? "BLUEPRINT " : ""}${P[6]}${less.length > 1 ? " FOOD-011 FOOD-025" : ""}`);
  if (bp?.pattern) { const clash = AVOID_TERMS.filter((t) => t.re.test(bp.pattern.eatMore) && t.tags.some((x) => avoidTags.has(x))); if (clash.length) checks.push(`The Blueprint's “eat more” list includes ${joinAnd(clash.map((c) => c.label.toLowerCase()))}, which the patient leaves out. The plan's meals leave them out; please correct the Blueprint.`); }
  const keto = said(a["pattern.keto_interest"]);
  if (keto && !/not interested|no interest/i.test(keto)) checks.push(`Asked about keto (Q88: “${oneSentence(keto)}”). Your Gentle Nutrition manual calls it very restrictive, with mostly short-term results. The plan keeps carbs in.${/gliflozin|jardiance|farxiga|invokana|insulin|glipizide|glimepiride|glyburide/i.test(meds) ? " This patient also takes a medicine that makes very low-carb eating risky." : ""}`);
  const thirdPalm = T ? span(T.protein / 3, proTop / 3) : null;
  L.plate = [
    { cls: "pp", title: "Protein first", text: ckd ? `${thirdPalm && !gentle ? `About ${thirdPalm} g at a meal. ` : ""}${cap(joinAnd([["tofu", ["soy"]], ["eggs", ["egg"]], ["fish", ["fish"]], ["chicken", ["poultry", "meat"]]].filter(([, t]) => fits(t)).slice(0, 3).map(([n]) => n)))} are good picks.` : "About a palm, 20–30 g. Eat it before you fill up." },
    { cls: "pv", title: "Vegetables", text: `About half your plate, in different colors${avoidTags.has("raw") ? ", cooked" : ""}.` },
    { cls: "pc", title: "Smart carbs", text: highK ? "About a cupped hand of rice, pasta, or bread." : "About a cupped hand of beans, fruit, potato, or whole grains." },
    { cls: "pf", title: "Healthy fats", text: `About a thumb of olive oil${avoidTags.has("treenut") ? ", or seeds" : ", or nuts"}${highK || avoidTags.has("avocado") ? "" : ", or avocado"}.${goalKind === "gain" || unplannedLoss ? " A little extra here adds energy without a bigger plate." : ""}`.replace(/, or (nuts|seeds), or avocado/, ", $1, or avocado").replace(/olive oil, or (nuts|seeds)\./, "olive oil or $1.") },
  ];
  if (gentle) L.plate.forEach((x, i) => { x.text = ["Any protein you like and tolerate.", "Whichever ones sit well with you.", "Rice, potato, bread, or a whole grain.", "Olive oil, nuts, seeds, or avocado."][i].replace(avoidTags.has("treenut") ? "nuts, " : "\u0000", ""); });
  use("Eating pattern", "Build your plate", "Palm, half plate, cupped hand, thumb", "Blueprint meal builder", `FOOD-109 FOOD-110 FOOD-111 FOOD-112${ckd ? " KID-004 KID-007" : ""}`);
  if (early || gi.length) differ("Protein at meals: your Blueprint template puts protein first, about a palm. Lord's gut chapter says to avoid large, rushed meals that are high in protein and fat. The plan keeps protein first and keeps the meals small.");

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
  const proteinB = T && !gentle ? (ckd ? `${round5(T.protein / 4)}–${round5(proTop / 3)} g protein` : `${mealCount >= 5 ? round5(T.protein * 0.22) : round5(T.protein * 0.28)}–${round5(T.protein * 0.33)} g protein`) : "protein";
  const R = [{ when: at(T1, "Within an hour of waking"), what: `Breakfast with ${proteinB}.${coffeeFirst ? why.iron ? " Coffee comes about 2 hours later, away from your iron." : " Have your coffee with it." : ""}`, why: arr(a["meals.skipped_which"]).includes("Breakfast") || coffeeFirst ? `This is the meal you told us you tend to miss.${sugarOn ? " Having it can soften the sugar rise after lunch." : ""}` : `Insulin works best in the first half of the day.${sugarOn ? " Breakfast can also soften the sugar rise after lunch." : ""}` }];
  const twoSnacks = mealCount >= 5 || day?.parts.length > 4;
  if (twoSnacks) R.push({ when: at(T1 + 150, "2–3 hours later"), what: "A small snack.", why: early ? "Small and often is easier than one big plate." : "It holds you over to lunch." });
  R.push({ when: at(T3, "4–5 hours after waking"), what: `Lunch${early ? ", small and unhurried" : ""}.`, why: arr(a["meals.skipped_which"]).includes("Lunch") ? "You told us lunch often gets skipped. A small one counts." : crash ? "It gets food in before the dip you told us about." : "It keeps your protein spread through the day." });
  R.push({ when: at(T4, "2–3 hours after lunch"), what: "A snack with protein.", why: /1–4 PM/.test(str(a["energy.daily_pattern"])) ? "It lands in your 1–4 PM dip." : longGaps ? "It breaks up the long gap before dinner." : "It carries you to dinner." });
  R.push({ when: at(dinner, "3 hours or more before sleep"), what: "Dinner.", why: latest !== null && !shift ? `It leaves about 3 hours before your ${clock(bed)} bedtime${reflux ? ", which also helps reflux" : ""}.` : reflux ? "About 3 hours before you lie down helps reflux." : "It closes the day with a full plate." });
  const iron = suppFor("iron");
  L.rhythm = R;
  X.rhythm_lead = `${usualFirst !== null ? `You told us your day of eating starts around ${clock(usualFirst)}${coffeeFirst && firstTimes[1] === undefined ? " with coffee" : ""}${coffeeFirst && firstTimes[1] !== undefined ? ` with coffee, and food comes around ${clock(firstTimes[1])}` : ""}${last !== null ? `. It ends around ${clock(last)}` : ""}. ` : ""}${mealCount >= 5 ? "Three small meals and two snacks would fit you better than fewer, bigger plates." : twoSnacks ? "Three steady meals and two small snacks would hold you through the day." : "Three steady meals and an afternoon snack would hold you through the day."}`;
  use("Meal rhythm", mealCount >= 5 ? "3 small meals and 2 snacks" : twoSnacks ? "3 meals and 2 snacks" : "3 meals and a snack", [early && "early fullness", lowIntake && "low intake", skips && "skipped meals", longGaps && "long gaps", bariatric && "bariatric surgery"].filter(Boolean).join(", ") || "Usual pattern", "Q13–Q24, Q99, Q115", `FOOD-004 FOOD-026 FOOD-028 FOOD-030 BSW-150${sugarOn ? " BSW-140" : ""}${latest !== null ? " FOOD-190" : ""}${mealCount >= 5 ? " GUT-001" : ""}${bariatric ? " GUT-108" : ""}${reflux ? " GUT-101" : ""}`);
  if (mealCount >= 5) differ("Number of meals: the Food as Medicine manual favors three spaced meals for blood sugar. The nutraceuticals book calls 4 to 5 meals a day more advisable than fewer (ch 8, p 136), and the gut lines favor smaller meals for someone who fills up early, so this plan uses smaller, more frequent ones. Please check that it fits this patient.");
  const rem = [];
  if (exec.includes("Forget to eat when focused") || arr(a["meals.timing_factors"]).includes("Forgetting / Busy") || helpful.includes("Phone/calendar meal reminders")) rem.push("Set two phone alarms, one for lunch and one for your afternoon snack. Name them, like “Lunch, even a small one.”");
  if (intero.some((x) => /hunger/.test(x))) rem.push("You told us hunger is hard to notice until you're shaky. Let the clock tell you when to eat, not your stomach.");
  if (arr(a["meals.timing_factors"]).includes("Caregiving")) rem.push("Eat when you feed the people you care for. Make one extra plate, and sit down with it.");
  if (arr(a["meals.timing_factors"]).includes("Intentional fasting")) rem.push("If you fast on purpose, let us know, so we can plan your meals and medicines around it.");
  if (shift) rem.push("On night shifts, keep the same order of meals, starting from when you wake.");
  L.reminders = rem.map((text) => ({ text }));
  if (rem.length) use("Meal rhythm", "Reminders", rem.join(" "), "Q19, Q53, Q55–Q57", OWN);

  // -- usual meals
  const warmSalad = avoidTags.has("raw");
  const used = new Set();
  const upgrade = (now) => {
    for (const u of UPGRADES) {
      const text = u.drink ? now : now.replace(/\b(black )?(coffee|tea(?! biscuits?))\b/gi, "");
      if (!u.re.test(text)) continue;
      const drink = (now.match(/coffee|tea/i) || ["coffee"])[0].toLowerCase();
      const options = [highK && u.kidney, why.iron && u.iron, ...(u.when === "warm" && !warmSalad ? u.otherwise : u.options)].filter(Boolean);
      for (const [line, tags, adds, refs] of options) {
        if (highK && line !== u.kidney?.[0] && potassiumClash(`${now} ${line}`, tags)) continue;
        const nut = /\{nuts\}/.test(line) && !fits(["treenut"]) && fits(["peanut"]);
        if (!okOption(tags, line.replace(/\{\w+\}/g, ""))) continue;
        const text1 = line.replace("{pb}", "peanut butter").replace("{seeds}", "¼ cup pumpkin seeds").replace("{nuts}", nut ? "peanuts" : "nuts").replace("{drink}", drink);
        if (used.has(text1)) continue;
        used.add(text1);
        return { try: text1, adds, refs };
      }
    }
    return null;
  };
  // While potassium is up, a suggestion can't put two of beans, fruit, and dairy on one plate.
  function potassiumClash(text, tags) {
    const n = [/bean|dal\b|lentil|pea(s|\b)|hummus/i, /fruit|berr|banana|apple|grape|orange|juice/i, /yogurt|milk|cheese/i].filter((re) => re.test(text)).length;
    return n > 1 || /kquiet/.test(tags) || QUIET_WORDS.test(text.replace(/in place of .*$/i, ""));
  }
  L.usual = [];
  const counted = (m) => (m.n.protein >= 1 ? `about ${Math.round(m.n.protein)} g protein` : "food that fits your plan");
  for (const [meal, id, q, code] of [["Breakfast", "meals.usual_breakfast", "Q26", "B"], ["Lunch", "meals.usual_lunch", "Q27", "L"], ["Dinner", "meals.usual_dinner", "Q28", "D"], ["Snacks", "meals.usual_snacks", "Q29", "S"]]) {
    const raw = said(a[id]), now = (/^(nothing|skip)/i.test(raw) ? "" : raw) || (meal === "Snacks" ? said(a["snacks.most_often"]) : "");
    if (!now) {
      if (/^(skip|nothing|none)/i.test(str(a[id])) && slot(code)[0]) {
        const m = slot(code)[0].m, line = `${m.name}: ${items(m).join(", ")}.`;
        L.usual.push({ meal, now: raw ? cap(oneSentence(raw)) : "Usually nothing", try: line, adds: gentle ? "food where there was a gap" : counted(m) });
        use("Your usual meals", `${meal}: ${line}`, `Usually: ${raw || "nothing"}`, q, "FOOD-030 FOOD-096");
      }
      continue;
    }
    const up = upgrade(now) || (slot(code)[0] && { try: `Trade it once or twice a week for ${lower1(slot(code)[0].m.name)}.`, adds: gentle ? "variety" : counted(slot(code)[0].m), refs: "FOOD-096 FOOD-001" });
    if (up) { L.usual.push({ meal, now: cap(oneSentence(now)), try: gentle ? cap(noAmount(up.try)) : up.try, adds: gentle ? up.adds.replace(/about [\d–]+ (g|mg) /g, "") : up.adds }); use("Your usual meals", `${meal}: ${up.try}`, `Usually: ${oneSentence(now)}`, q, up.refs); }
  }

  // -- meals
  const shown = new Set();
  L.meal_groups = [["Breakfast", "B", 4], ["Lunch and dinner", "LD", 8], ["Snacks", "S", 4]].map(([name, codes, n]) => {
    const list = pool.filter((x) => x.m.slots.some((c) => codes.includes(c)) && !shown.has(x.m.id)).slice(0, n); list.forEach((x) => shown.add(x.m.id));
    return { slot: name, cards_html: list.map((x) => cardHtml(x)).join("") };
  }).filter((g) => g.cards_html);
  function mealRefs(m) { return uniq([m.from.protein.length && (m.from.protein.every((f) => GUIDE[f].deck) ? "FOOD-005" : "FOOD-096"), m.from.protein.some((f) => GUIDE[f].deck) && "FOOD-005", m.from.fiber.length && "FOOD-095", "FOOD-001"]).join(" "); }
  function amounts(m, q = 1) { return [m.n.protein * q >= 1 && `${Math.round(m.n.protein * q)} g protein`, m.n.fiber * q >= 1 && `${Math.round(m.n.fiber * q)} g fiber`].filter(Boolean); }
  function cardHtml({ m, reasons }) {
    use("Meals that fit you", m.name, reasons.slice(0, 3).join("; ") || "fits the food limits and targets", "Q31, Q36, Q38, Q53, Q66, Q77, Q83, labs", `${mealRefs(m)}${highK ? " KID-017" : ""}${bloat && !m.avoid.includes("onion") && !m.avoid.includes("legume") ? " GUT-030" : ""}`);
    return `<div class="ts"><div class="ts-top"><h4>${esc(m.name)}</h4><span class="ts-cat ff">${m.minutes} min</span></div><p>${esc(cap(items(m).join(", ")))}.</p>${gentle || !amounts(m).length ? "" : `<p class="small muted">≈ ${amounts(m).join(" · ")}</p>`}<p class="for-you"><b>Why it fits you:</b> ${esc(cap(reasons.slice(0, 3).join(", ") || "it fits your food limits and your targets"))}.</p></div>`;
  }
  const matched = [minutes < 60 && `about ${minutes} minutes or less of cooking`, budgetTight && "a careful food budget", likes.filter((l) => l !== "american").length && "the food traditions you named", avoid.items.length && "the foods you leave out", chewing && "soft textures", highK && "your potassium", textures.some((t) => /textures|smells/.test(t)) && "your sensory needs"].filter(Boolean);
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
  if (helpful.includes("Pre-chopped / Frozen staples")) E.push({ title: "Let the freezer do the prep", chip: "Frozen counts", text: "Frozen vegetables, rice, and fruit are ready when you are, and nothing goes to waste." });
  L.easy_cards = E;
  E.forEach((e) => use("Low-energy days", e.title, e.text, "Q52–Q57, Q17, Q83", OWN));
  X.easy_lead = exec.length ? `You told us ${joinAnd(exec.slice(0, 2).map((x) => ({ "Decision fatigue choosing meals": "deciding what to eat wears you out", "Forget to eat when focused": "you forget to eat when you're focused", "Overwhelmed by multi-step recipes": "long recipes are too much", "Grocery shopping overwhelm": "grocery shopping is overwhelming" }[x] || lower1(x))))}. That's common, and it has nothing to do with willpower. This page is for those days.` : "Some days cooking isn't going to happen. This page is for those days.";

  // -- skip or pause
  const badge = { strict: '<span class="st pri">Leave out</span>', pause: '<span class="st watch">Pause</span>', preference: '<span class="st info">Your choice</span>' };
  L.pause = [...strict, ...pauses, ...prefs].map((i) => {
    const swaps = arr(i.instead).filter(([text, tags]) => okOption(tags, text)).map(([t]) => t), lactose = i.id === "dairy" && i.kind !== "strict" && /lactose/i.test(i.words);
    if (lactose) swaps.unshift("lactose-free milk or yogurt");
    const back = i.kind === "strict" ? i.id === "gluten" ? "Not with celiac disease." : "Not at home. Only with your allergy team." : i.kind === "preference" ? "Only if you want to." : i.id === "gluten" ? "Please ask us about testing first. We'll decide together." : "When your gut is calm, bring back a small amount of one food at a time and watch how you feel.";
    if (i.kind === "pause" && i.id !== "gluten") gap("GUT-117");
    if (i.kind === "pause" && i.id === "gluten") checks.push("Wheat or gluten is paused without celiac disease in the chart. The Blueprint template says testing comes before a gluten-free diet.");
    use("Skip or pause", i.label, `${i.kind === "strict" ? "Allergy or celiac" : i.kind === "pause" ? "Intolerance or trigger" : "Preference"}: “${oneSentence(str(i.words))}”`, i.source.includes("Blueprint") ? "Blueprint" : i.source.includes("asked") ? "Q54" : i.kind === "strict" ? "Q58, chart" : "Q59–Q60", i.kind === "strict" ? (i.id === "gluten" ? "GUT-038 GUT-109" : "GUT-099") : i.kind === "preference" ? OWN : i.id === "gluten" ? "GUT-109" : `GUT-042${lactose ? " GUT-037" : ""}`);
    return { food: i.label, badge_html: badge[i.kind], why: `${i.source}.`, instead: swaps.slice(0, 2).join(", or ") || "Pick another food from the same table.", back };
  });
  X.hides = uniq([...strict, ...pauses].map((i) => i.hides && `${i.label.toLowerCase()}: ${i.hides}`)).join("; ");
  if (X.hides) { X.hides = cap(X.hides) + "."; kept("The list of foods where an allergen can hide on a label (in Skip or pause and in Tips)."); }
  flags.strict_note = strict.some((i) => i.id !== "gluten");
  if (flags.strict_note) kept("Allergy reaction: hives, swelling, vomiting, or trouble breathing after eating is an emergency; use epinephrine if they have it, and call 911.");

  // -- heritage
  const keep = `${said(a["culture.heritage_keep"])}; ${said(a["culture.familiar_cuisines"])}`;
  L.heritage = HERITAGE.filter((h) => h.re.test(keep) && fits(h.tags) && !(histamine && h.tags.includes("ferment")) && !(h.food === "Collard greens" && !/collard|greens/i.test(keep))).slice(0, 7).map((h) => ({ food: h.food, how: highK && h.kidney ? h.kidney : h.how, refs: highK && h.kidney ? h.krefs : h.refs }));
  L.heritage.forEach((h) => use("Foods you love", h.food, h.how, "Q66–Q67", h.refs));
  X.heritage_lead = said(a["culture.heritage_keep"]) ? `You asked us to keep ${oneSentence(lower1(toYou(said(a["culture.heritage_keep"]))))}. Food is family and memory too, so here's how ${/,| and /.test(said(a["culture.heritage_keep"])) ? "they fit" : "it fits"}.` : "The foods you grew up with belong in this plan. Here's how they fit.";
  X.practice_note = avoid.practiceNotes.join(" ");
  if (avoid.practice) use("Foods you love", X.practice_note, `“${oneSentence(avoid.practice)}”`, "Q68", OWN);

  // -- gut: Lord's gut chapter, the SIBO guide, Human Microbiota, then the BHW guide and template
  const G = [];
  const gut = (tag, title, text, tip1, tip2, source, refs) => { G.push({ tag, title, text, tip1, tip2 }); use("Calmer gut", tag, title, source, refs); };
  const thinner = /warfarin|coumadin|apixaban|eliquis|rivaroxaban|xarelto|dabigatran|clopidogrel|plavix/i.test(meds), gingerOk = !thinner && !pregnant;
  if (!gingerOk && (gi.includes("Nausea") || gi.includes("Constipation"))) checks.push("Ginger was left out of the gut tips: the Blueprint template says to ask first with a blood thinner or in pregnancy.");
  if (early) {
    if (bariatric) gut("Full early", "Your stomach holds less at one time", "After your surgery, small meals work best.", "Eat your protein first, about ½ to 1 cup of food at a meal, 5 to 6 times a day.", "Keep drinks 30 minutes away from meals, before and after.", "Q15, Q16, chart", "GUT-108");
    else gut("Full early", "Your stomach fills before you've had enough", `A very full stomach can push acid back up, and big, rushed meals are harder to digest. ${ppi || (age !== null && age >= 60) ? "Heavy fullness can also go with low stomach acid, which is more common with acid-lowering medicine and with age." : ""}`.trim(), "Keep meals small and unhurried.", "Chew each bite well.", "Q15, Q16, Q98", `GUT-001 GUT-002 GUT-105${ppi || age >= 60 ? " GUT-106 GUT-007" : ""}`);
    gap("GUT-111"); if (bariatric) gap("GUT-118");
  }
  if (bloat) {
    gut("Bloating", "Some foods may be fermenting before you absorb them", "When your gut doesn't absorb some carbs well, bacteria ferment them and make gas. Wheat, onions, beans, and sorbitol are common ones.", "Cut back on the ones you notice, see if it eases, then bring them back one type at a time.", reflux ? "Add fiber slowly, since more fiber can bring gas at first." : "Add fiber slowly, and try a cup of peppermint tea after meals.", "Q61", `GUT-016 GUT-017 GUT-020 GUT-030 GUT-032${reflux ? " GUT-123" : " GUT-122"}`);
    gap("GUT-112");
    checks.push("Bloating: Lord's gut chapter and the SIBO guide say symptoms can't confirm overgrowth, so consider a breath test. Bloating within 30 to 90 minutes of a meal points toward it.");
  }
  if (gi.includes("Constipation") || /Hard stools|Alternating/.test(str(a["gi.bowel_pattern"]))) {
    gut("Constipation", "Things are moving slowly", "A lot of meat with little fiber can slow the bowel. So can iron pills, low magnesium, and a low thyroid.", kidney && highK ? "Ask us which fiber food fits your potassium." : avoidTags.has("kiwi") ? "Try 4 prunes a day, or ground flaxseed on oatmeal." : "Try 2 green kiwis or 4 prunes a day.", gingerOk ? "Water, ginger, and moving your body help too." : "Water and moving your body help too.", "Q61, Q63", `GUT-025 GUT-102 GUT-103 FOOD-071${gingerOk ? "" : " GUT-121"}`);
    gap("GUT-113");
  }
  if (gi.includes("Loose stools / Urgency") || /Loose stools \(/.test(str(a["gi.bowel_pattern"]))) {
    gut("Loose stools", "Things are moving too fast", "Sugars that aren't absorbed well, such as lactose in milk and fructose, can bring on gas and loose stools. So can a very large amount of fiber.", "Skip gum and candy sweetened with sorbitol or mannitol.", avoidTags.has("dairy") ? "Notice which fruits or sweet drinks bring it on, and tell us." : "If milk brings it on, try lactose-free milk and see if it eases.", "Q61, Q63", "GUT-016 GUT-026 GUT-028 GUT-030 GUT-037 GUT-042");
    gap("GUT-114");
    if (metformin) outside("Metformin: “It can cause loose stools. Tell us, since the dose or the form can change.”");
  }
  if (reflux) gut("Reflux", "Acid is coming back up", "A full stomach can push acid upward, more so when the valve at the top doesn't close well.", "Keep meals smaller, and finish about 3 hours before bed.", "Raise the head of your bed, and leave out only the foods that bother you.", "Q17, Q61", "GUT-002 GUT-101");
  if (gi.includes("Nausea") || eatBarriers.includes("Nausea")) {
    gut("Nausea", "Your stomach is unsettled", "Nausea has many causes, so when it comes matters.", gingerOk ? "Try ginger tea: steep ½ to 1 inch of fresh ginger in hot water." : "Ask us before you try ginger, because of your medicine or pregnancy.", "Write down when it comes, what you ate, and what you took, and show us.", "Q17, Q61", gingerOk ? "GUT-120" : "GUT-121");
    gap("GUT-115");
  }
  if (gi.length || early) gap("GUT-119");
  L.gut_cards = G;
  X.gut_lead = `You told us about ${joinAnd(uniq([...gi.map(lower1), early ? "getting full early" : "", reflux && !gi.includes("Reflux / Heartburn") ? "reflux" : ""])) || "some gut symptoms"}. This page is the food side of the plan.`;
  X.gut_match = supps.length || bp ? "Your Health Blueprint has the full gut plan, step by step, with any supplements. If the two ever differ, follow the Blueprint and let us know." : "If your care team gave you a gut plan in your Health Blueprint, follow that week by week. This page goes with it.";

  // -- blood sugar: Precision Nutrition and Metabolic Syndrome, Handbook of Obesity, then the BHW template
  const lows = MED_NOTES.some((m) => m.lows && m.re.test(meds)), crashAfterEffort = /24\+ hrs|1–3\+ days/.test(`${str(a["energy.exertion_recovery"])} ${str(a["energy.rest_response"])}`);
  const S = [], sugar = (title, chip, text, refs) => { S.push({ title, chip, text, refs }); };
  sugar("Protein and fiber first", "Order matters", "Eat your protein and vegetables first, then your rice, bread, or potato.", "BSW-095 BSW-138");
  sugar("Keep carbs steady", "About the same each meal", "A similar portion of starch at each meal is easier on your sugar than a little at one and a lot at the next.", "BSW-095");
  if (/Daily|Multiple/.test(str(a["carbs.refined_frequency"])) || /Mostly refined/.test(str(a["carbs.grain_profile"]))) sugar("Smaller scoops of rice, bread, and pasta", "Smaller portions", `You told us you have refined starches ${lower1(str(a["carbs.refined_frequency"]) || "often")}. Keep them, in a smaller scoop, and trade one a day for a whole grain${highK ? "" : " or beans"}.`, `BSW-002 BSW-003 BSW-030${highK ? "" : " BSW-032"}`);
  const slow = [["rolled oats", ["gluten"]], ["barley", ["gluten"]], ...(/chapati|\brotis?\b/i.test(`${str(a["culture.heritage_keep"])} ${str(a["meals.usual_dinner"])}`) ? [["chapati", ["gluten"]]] : []), ...(highK ? [] : [["beans and lentils", ["legume"]]])].filter(([, t]) => fits(t)).map(([n]) => n);
  if (!unplannedLoss && !highPhos && slow.length > 1) sugar("Pick slower starches", "Same scoop, slower kind", `${cap(joinAnd(slow))} raise your sugar more slowly than instant oats, white rice, and white bread.`, "BSW-142 BSW-149");
  if (/Daily|4–6/.test(str(a["sweets.frequency"]))) { sugar("Sweets, a little less", "Small and less often", "A smaller portion, a day or two less each week, is a good place to start.", "BSW-003 BSW-030"); gap("BSW-109"); }
  sugar("Walk after you eat", "10–15 minutes", `An easy walk after a meal helps your body use the sugar.${crashAfterEffort ? " Stop well before you feel worn out." : " Strength work 2 to 3 times a week helps too."}`, "BSW-096 BSW-016");
  L.sugar_cards = S.map(({ refs, ...x }) => x);
  X.sugar_lead = `${labs.a1c ? `Your A1C was ${labs.a1c}%. ${diabetes ? `It shows your average over about the past 6 to 8 weeks. ${ownA1c ? `Your goal is ${ownA1c.replace(/%?$/, "%")}.` : "Your goal is one we'll set with you."} ` : `Our goal is ${goalText("a1c")}. `}` : ""}${sugarSyms.length ? `You told us you get ${joinAnd(sugarSyms.slice(0, 4).map(lower1))}. ` : ""}These small habits help keep your sugar steadier.`;
  X.low_plan = `That can mean your sugar is low. Check it if you have a meter. ${lows ? "Have the fast sugar you carry, and call us the same day, since your medicine can cause lows." : "Have something with fast sugar, then tell us when it happened and what you had eaten."} Call 911 if you can't swallow, or someone can't wake you.`;
  if (sugarOn) {
    S.forEach((x) => use("Blood sugar", x.title, x.text, "Labs, Q36–Q37, Q46, Q103", x.refs));
    use("Blood sugar", "If they feel shaky, sweaty, or confused", X.low_plan, [diabetes && "diabetes or prediabetes in chart", isHigh("a1c") && labWords("a1c"), sugarSyms.length && `symptoms: ${sugarSyms.join(", ")}`].filter(Boolean).join("; ") || "Q98 answer", "BSW-097");
    if (labs.a1c && diabetes) use("Blood sugar", ownA1c ? `A1C goal: ${ownA1c.replace(/%?$/, "%")} (set by you)` : "A1C with no goal next to it", "Diabetes in the chart, so the goal is set for this patient", "Lab, chart", ownA1c ? OWN : "BSW-093");
    outside(`Low blood sugar numbers: “If it's under 70, have 15 g of fast sugar: 4 glucose tablets or ½ cup of juice${highK ? " (apple or cranberry, not orange, while potassium is up)" : ""}. Check again in 15 minutes, and repeat if you're still under 70.”`);
    kept("Low blood sugar: call 911 if they can't swallow or can't be woken.");
    gap("BSW-105");
  }
  if (diabetes) {
    if (!ownA1c) alerts.push(`A1C goal: none is on the patient's page, because diabetes${ckd ? " and kidney disease are" : " is"} in the chart. Set one for this patient on the studio card if you want it printed.`);
    gap("BSW-104"); gap("BSW-112");
  }

  // -- kidneys: Nutrition Therapy for Chronic Kidney Disease (readable into chapter 8), then the BHW template
  const K = [], kid = (title, chip, text, refs) => K.push({ title, chip, text, refs });
  if (highK) kid("Beans, fruit, and dairy in small portions", "One at a meal", "These are some of the richer sources of potassium. You can keep them. Have a small portion, and pick one of the three at a meal.", "KID-013 KID-017");
  if (ckd) kid("A planned amount of protein", T && !gentle ? `${proText} g a day` : "Steady portions", `It protects your muscle without extra work for your kidneys. ${cap(joinAnd([["eggs", ["egg"]], ["soy foods such as tofu", ["soy"]], ["fish", ["fish"]]].filter(([, t]) => fits(t)).map(([n]) => n)) || "plant proteins")} are good picks.`, "KID-003 KID-004 KID-007 KID-008");
  if (highPhos) kid("Look for “phos” on labels", "Added phosphorus", "Words with “phos” in them mean added phosphorus, which your body may take in more easily. Fast food, packaged meals, and some drinks often have it.", "KID-027 KID-029 KID-030 KID-031");
  if (ckd) kid("Ask before you take something new", "Pain relievers count", "Check with us before ibuprofen or naproxen, products with magnesium, extra vitamin C, vitamins A, E, or K, and herbal remedies.", "KID-090 KID-082 KID-078 KID-079 KID-081");
  if (ckd) kid("A dietitian who knows kidneys", "Ask us for a referral", "Working with one is a recommended part of kidney care, and they can fine-tune this plan with you.", "KID-094");
  L.kidney_cards = K.map(({ refs, ...x }) => x);
  X.kidney_lead = `${labs.egfr ? `Your eGFR was ${labs.egfr}, which tells us your kidneys are filtering more slowly. ` : ""}${highK ? `Your potassium was ${labs.k}. We limit potassium in food when it's above 5.0. ` : labs.k ? "Your potassium is in range, so you don't need to limit it in food right now. " : ""}These steps keep your meals full while your kidneys do less work.`;
  if (kidney) {
    K.forEach((x) => use("Kidneys", x.title, x.text, `eGFR ${labs.egfr ?? "not drawn"}, potassium ${labs.k ?? "not drawn"}`, x.refs));
    outside("Salt substitutes: “Many are made with potassium chloride. Please don't use one unless we've told you to.”");
    if (highK) {
      alerts.push(`Potassium ${labs.k}: the kidney book limits it in food above 5.0 and says to check it along with medicines that raise it${MED_NOTES.some((m) => m.raisesK && m.re.test(meds)) ? " (this patient takes one)" : ""}.`);
      outside("Potassium: the readable kidney chapters name only beans, fruit, and dairy. As a precaution, this patient's meals and tables also leave out spinach, chard, collards, potatoes, tomatoes, avocado, winter squash, Brussels sprouts, bananas, kiwi, prunes, plantain, corn, and pumpkin seeds. Lord's mineral chapter (ch 3, p 86) lists some of these as potassium foods: avocado, banana, corn, potatoes, and tomatoes. The patient's page doesn't list them.");
      gap("KID-100"); gap("KID-102"); gap("KID-109");
    }
    gap("KID-103"); if (ckd) { gap("KID-106"); gap("KID-108"); }
    if (ckd && (avoidTags.has("meat") || avoidTags.has("animal"))) gap("KID-105");
    if (ckd && diabetes) gap("KID-107");
    if (labs.egfr && labs.egfr < 30) alerts.push(`eGFR ${labs.egfr}: the kidney book advises a kidney specialist visit under 30.`);
    if (ckd && labs.phos === undefined || ckd && labs.phos === null) checks.push("Phosphorus isn't on file. The plan's “phos” advice appears only when it is above 4.6.");
  }

  // -- muscle
  const harder = arr(a["function.limitations"]).filter((x) => x !== "None");
  const muscleOn = goals.includes("Muscle Strength / Preservation") || unplannedLoss || cond.includes("frailty") || older || harder.length > 0;
  X.muscle_lead = `${harder.length ? `You told us ${joinAnd(harder.map(lower1))} ${harder.length > 1 ? "have" : "has"} gotten harder. ` : ""}Muscle is built from the protein you eat and the work you ask it to do. It needs both.`;
  const perM = !T ? 25 : ckd ? span(T.protein / 3, proTop / 3) : round5(T.protein * 0.28);
  const protFoods = [["3 oz chicken or fish", ["poultry", "fish"]], ["2 eggs plus a cup of yogurt", ["egg", "dairy"]], ["½ cup firm tofu", ["soy"]], ["1 can of tuna or salmon", ["fish"]], ["2 eggs", ["egg"]]].filter(([n, t]) => fits(t) && !nameBlocked(n) && !(highK && /yogurt/.test(n))).map(([n]) => n).slice(0, 3);
  const MC = [{ title: "Protein at each meal", chip: gentle ? "Each meal" : `About ${perM} g`, text: `Spread it across the day. Good choices are ${joinAnd(protFoods).replace(" and ", " or ").replace(", or", ", or")}.`, refs: "FOOD-116 FOOD-096" }, { title: "Give your muscles some work", chip: "2 to 3 times a week", text: `Strength work can build muscle at older ages too. Start small: stand up from a chair a few times, holding the counter if you need to.${older && !ckd ? " Then have a protein food soon after. In a study of older men, that built more thigh muscle than waiting 2 hours." : ""} Follow the movement plan in your Blueprint.`, refs: `BSW-082 BSW-096 FOOD-116${older && !ckd ? " FOOD-154" : ""}` }];
  if (unplannedLoss) MC.push({ title: "Tell us if the weight keeps dropping", chip: "Don't wait", text: "Losing weight without trying is something we want to look into with you, along with the food plan.", refs: "BSW-079" });
  L.muscle_cards = MC.map(({ refs, ...x }) => x);
  const BOOST = [["1 Tbsp olive oil", "soup, grits, rice, vegetables", "Energy without a bigger plate", "", "BSW-075"], ["6 oz plain Greek yogurt", "fruit, smoothies, grits", "≈ 17 g protein", "dairy", "FOOD-096"], ["1 egg, beaten in", "rice, soup, or grits while hot, cooked through", "≈ 6 g protein", "egg", "FOOD-096"], ["Peanut or almond butter", "oatmeal, toast, smoothies, banana", "Energy, protein, and healthy fat", "peanut treenut", "BSW-075"], ["½ cup firm tofu", "soups, smoothies, stir-fries", "≈ 10–20 g protein", "soy", "FOOD-096"], ["½ avocado", "eggs, toast, tacos", "Energy and healthy fat", "avocado", "BSW-075"], ["1 oz pumpkin seeds", "oatmeal, yogurt", "≈ 8 g protein", "seed", "FOOD-096"]].filter(([n]) => !(chewing && /seeds/.test(n)));
  const boosters = (goalKind === "gain" || unplannedLoss || (lowIntake && !kidney)) && !gentle && !kidney ? BOOST.filter(([n, , , t]) => okOption(t, n)).slice(0, 5) : [];
  L.boosters = boosters.map(([add, to, gives]) => ({ add, to, gives }));
  if (muscleOn) {
    const because_ = [goals.includes("Muscle Strength / Preservation") && "strength goal", unplannedLoss && "unplanned weight loss", older && `age ${age}`, harder.length && `harder: ${harder.join(", ")}`].filter(Boolean).join("; ");
    MC.forEach((x) => use("Strength", x.title, because_, "Q1, Q5–Q11, Q123", x.refs));
    if (boosters.length) use("Strength", `Small add-ins: ${boosters.map(([n]) => n).join("; ")}`, because_, "Q5–Q14", `BSW-100 ${uniq(boosters.map((b) => b[4])).join(" ")}`);
    if (unplannedLoss) gap("BSW-111");
  }

  // -- drinks
  const Dk = [], drinkCard = (title, chip, text, source, refs) => { Dk.push({ title, chip, text }); use("Drinks", title, text, source, refs); };
  drinkCard("Your water goal", waterText, hf ? "Your heart team set your fluid amount. Please follow that number, and count soup, ice, and coffee." : `${T?.waterOz ? `That's about ${Math.round(T.waterOz / 8)} cups. ` : ""}${lowWater ? "You're at less than 3 cups now, so add one cup every few days." : midWater ? "You're part of the way there. One or two more cups gets you close." : "Sip through the day. Pale yellow urine is a simple sign you're drinking enough."}`, `Now: ${str(a["hydration.plain_water"]) || "not answered"}`, hf ? OWN : fromBlueprint ? `${BLUEPRINT} FOOD-039` : `FOOD-038 FOOD-073 FOOD-039${ckd ? " KID-045" : ""}`);
  const wb = arr(a["hydration.barriers"]);
  if (!hf) {
    if (wb.includes("Dislike plain water")) drinkCard("Give water some flavor", "Try this", "Add cucumber, berries, mint, or ginger. Sparkling water and herbal tea count.", "Q51", OWN);
    if (wb.includes("Forget to drink")) drinkCard("Tie it to something", "Habit", "Drink a cup when you wake, with each medicine time, and with each meal or snack.", "Q51", OWN);
    if (wb.some((x) => /urination/.test(x)) || arr(a["rhythm.sleep_quality"]).includes("Nighttime urination")) drinkCard("Drink more of it early", "Earlier in the day", "Have most of your water before evening, so you may be up less at night. Tell us if you still go often.", "Q51, Q116", OWN);
  }
  if (sweetDrinks) drinkCard("Step down the sweet drinks", "One at a time", `You told us you drink ${oneSentence(lower1(str(a["hydration.other_beverages"])))}. ${juice ? `Start with the juice. ${highK ? "It's fruit, so it adds potassium along with the sugar. " : ""}For the rest, go half sweet, then unsweet.` : "Start with half sweet, half unsweet. Then move to unsweet with lemon or berries."}`, "Q49", `FOOD-020 FOOD-021 BSW-004 BSW-005${highK && juice ? " KID-017" : ""}`);
  const coffeeText = /coffee|\btea\b|chai/i.test(`${str(a["hydration.other_beverages"])} ${str(a["meals.usual_breakfast"])} ${str(a["meals.first_food_time"])}`);
  if (coffeeText) drinkCard("Coffee and tea", why.iron ? "2 hours from iron" : lateCaf ? "Earlier in the day" : "With food", `${why.iron ? `They can block iron from your meal${suppFor("iron") ? " and your supplement" : ""}. Have them between meals. ` : "Coffee can bother an empty stomach, so have it with some food. "}${lateCaf ? `You told us your last caffeine is around ${clock(lastCaf)}. If it affects your sleep, move it to noon or earlier. ` : ""}Herbal tea is fine later on.`, "Q22, Q49, Q50", `${why.iron ? "FOOD-076" : "FOOD-042"}${lateCaf ? " FOOD-041 FOOD-193" : ""}`);
  L.drink_cards = Dk;
  X.drinks_lead = `${said(a["hydration.plain_water"]) ? `You told us you drink ${lower1(str(a["hydration.plain_water"]))} of plain water most days. ` : ""}${hf ? "Your fluid amount comes from your heart team." : `Your goal is ${waterText}.`}`;

  // -- medicines
  const seen = new Set();
  L.meds = [];
  for (const note of MED_NOTES) {
    const m = meds.match(note.re);
    if (!m) continue;
    if (note.outside) outside(note.outside);
    if (note.gap) gap(note.gap);
    if (!note.effect || seen.has(note.effect)) continue;
    seen.add(note.effect);
    L.meds.push({ name: cap(note.name(m[0]).toLowerCase()), effect: note.effect, todo: note.todo });
    use("Food and your medicines", cap(m[0].toLowerCase()), note.todo, "Medicine list, Q119", note.refs);
  }
  if (metformin) gap("BSW-108");
  if (iron && !L.meds.some((m) => m.name === "Iron")) { const n = MED_NOTES.find((x) => /ferrous/.test(String(x.re))); L.meds.push({ name: "Iron (in your Blueprint)", effect: n.effect, todo: n.todo }); use("Food and your medicines", "Iron (in your Blueprint)", n.todo, "Blueprint", n.refs); }
  const listed = str(input.meds).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  const noNote = listed.filter((x) => !MED_NOTES.some((n) => n.re.test(x)));
  if (noNote.length) checks.push(`No food note on file for: ${joinAnd(noNote)}. Please check these by hand.`);

  // -- powders
  const using = arr(a["products.currently_using"]).filter((x) => x !== "None"), prefsP = arr(a["products.preferences"]);
  const Pw = [], powder = (html, refs) => { Pw.push(html); use("Shakes, powders, and bars", untag(html), using.join(", ") || "Backup for low intake", "Q89–Q92", refs); };
  const bad = said(a["products.side_effects"]);
  const powdersOn = using.length > 0 || Boolean(bad) || ((lowIntake || unplannedLoss) && !ckd);
  if (powdersOn) {
    const plant = avoidTags.has("dairy") || prefsP.includes("Dairy-free / Plant-based");
    if (ckd) powder("<b>Ask us first:</b> powders and shakes can push your protein past your kidney goal.", "KID-008 FOOD-013");
    else if (T && (using.length || lowIntake || unplannedLoss)) powder(`<b>When to use one:</b> on days food falls short.${gentle ? "" : ` Check the label for the protein, and count it toward your ${proText} g.`}`, "FOOD-013");
    if (!ckd) powder(`<b>Pick:</b> ${plant ? `a plant protein${avoidTags.has("soy") ? " made from pea or rice" : " such as pea, rice, or soy"}, with` : "one with"} simple ingredients you can name, under 5 grams of sugar, and no artificial sweeteners.`, "FOOD-012");
    if (bad) powder(`<b>You told us:</b> ${esc(oneSentence(lower1(toYou(bad))))}. ${/whey/i.test(bad) && plant ? "Whey comes from milk, so a pea or rice protein skips the lactose." : /whey/i.test(bad) ? "Whey comes from milk, so lactose may be part of it. A pea protein skips it." : "Stop that one for a while and see if it settles."}`, /whey/i.test(bad) ? "GUT-037" : "GUT-042");
    if (prefsP.includes("No artificial sweeteners / gums") || bloat) powder("<b>Read the label:</b> sugar alcohols such as sorbitol, xylitol, and mannitol can cause bloating and cramps. Inulin can too if your gut is unsettled.", "FOOD-022 GUT-060");
    if (prefsP.includes("Third-party tested (NSF/USP)") || using.length) powder("<b>Look for:</b> the USP Verified mark.", "FOOD-057");
    if (using.includes("Collagen peptides")) powder("<b>Collagen:</b> it isn't a complete protein, so count about half of it toward your protein goal.".replace(gentle ? ", so count about half of it toward your protein goal" : "\u0000", ""), "FOOD-136");
    if (using.includes("Electrolyte / Hydration mix") && (kidney || hf || cond.includes("htn"))) checks.push("They use an electrolyte mix, and many have sodium. Please check the label against this patient's limits.");
    if (using.includes("Electrolyte / Hydration mix")) powder(kidney || hf || cond.includes("htn") ? `<b>Electrolyte mixes:</b> many have ${kidney ? "potassium" : "minerals"} that can add up. Check with us before you keep using yours.` : "<b>Electrolyte mixes:</b> check with us on whether you need one.", kidney ? "KID-019" : cond.includes("htn") ? "FOOD-113" : OWN);
    if (prefsP.includes("Budget-friendly")) powder(`<b>Lower-cost swap:</b> ${joinAnd([!avoidTags.has("fish") && "canned fish", !avoidTags.has("egg") && "eggs", !avoidTags.has("peanut") && "peanut butter", "lentils"].filter(Boolean))} give you protein for less.`, "FOOD-096");
  }
  L.powders = Pw.map((text_html) => ({ text_html }));
  X.powders_lead = using.length ? `You told us you use ${joinAnd(using.map((x) => lower1(x.split(" / ")[0])))}. Food comes first, and this helps you choose well when you need a backup.` : "Food comes first. If a shake would help you reach your goal, here's how to choose one.";

  // -- shopping
  const SHOP = { Protein: "egg eggwhite chicken thigh turkeyg turkeyb salmon salmoncan sardine cod tuna trout shrimp beef pork tofu edamame lentils blackbeans bep kidneybeans chickpeas whitebeans greekyog yogurt cottage", "Vegetables": "spinach collards kale cabbage broccoli cauliflower greenbeans carrots carrotsraw okra zucchini butternut redpepper tomcan tomato cucumber romaine peas onion", "Fruit": "blueberries strawberries raspberries banana apple applesauce orange kiwi pear grapes prunes pineapple peach avocado lemon", "Grains and starches": "oats grits creamrice farina rice brownrice quinoa bulgur wwpasta pasta wwbread whitebread corntort chapati sweetpotato potato plantain crackers popcorn ricecake", "Pantry and fats": "oliveoil pb almondbutter almonds walnuts pumpkinseeds chia flax coconutmilk hummus broth milk1 soymilk" };
  const LABEL = { egg: "Eggs", eggwhite: "Egg whites", chicken: "Chicken breast", thigh: "Chicken thighs", turkeyg: "Ground turkey", turkeyb: "Turkey breast", salmon: "Salmon, fresh or frozen", salmoncan: "Canned salmon", sardine: "Canned sardines", cod: "Cod, frozen is fine", tuna: "Canned light tuna", trout: "Trout", shrimp: "Frozen shrimp", beef: "Lean beef", pork: "Pork tenderloin", tofu: "Firm tofu", edamame: "Frozen edamame", lentils: "Lentils", blackbeans: "Black beans", bep: "Black-eyed peas", kidneybeans: "Kidney beans", chickpeas: "Chickpeas", whitebeans: "White beans", greekyog: "Plain Greek yogurt", yogurt: "Plain yogurt", cottage: "Cottage cheese", greenbeans: "Green beans", carrotsraw: "Carrots", butternut: "Butternut squash", redpepper: "Red peppers", tomcan: "Canned tomatoes, no salt added", romaine: "Romaine", collards: "Collard greens", spinach: "Spinach, frozen is fine", oats: "Oats", creamrice: "Cream of rice", farina: "Semolina (sooji)", rice: "Rice", brownrice: "Brown rice", wwpasta: "Whole-grain pasta", wwbread: "Whole-grain bread", whitebread: "Bread", corntort: "Corn tortillas", chapati: "Chapati or whole-wheat flour", sweetpotato: "Sweet potatoes", crackers: "Whole-grain crackers", popcorn: "Plain popcorn", ricecake: "Plain rice cakes, no salt", oliveoil: "Olive oil", pb: "Peanut butter", almondbutter: "Almond butter", pumpkinseeds: "Pumpkin seeds", chia: "Chia seeds", flax: "Ground flaxseed", coconutmilk: "Coconut milk", broth: "Low-sodium broth", milk1: "Milk", soymilk: "Fortified soy milk", prunes: "Prunes", applesauce: "Unsweetened applesauce", blueberries: "Blueberries, fresh or frozen", strawberries: "Strawberries, fresh or frozen", raspberries: "Raspberries, fresh or frozen" };
  const listMeals = uniq([...(day ? day.parts.map(([x]) => x) : []), ...["B", "L", "D", "S"].flatMap((c) => slot(c).slice(0, 3))]);
  const buy = new Set(listMeals.flatMap((x) => x.m.foods));
  L.shop_groups = Object.entries(SHOP).map(([group, keys]) => { const items = uniq(keys.split(" ").filter((k) => buy.has(k)).map((k) => plainFood(LABEL[k] || cap(k)))); return { group, items_html: items.map((i) => `<li><label><input type="checkbox"><span>${esc(i)}</span></label></li>`).join("") }; }).filter((g) => g.items_html);
  const tips = [];
  const plantBars = arr(a["plants.barriers"]), protBars = arr(a["protein.barriers"]);
  if (plantBars.includes("Spoilage / Waste") || /Difficult/.test(str(a["access.grocery_ease"])) || /Limited/.test(str(a["access.transportation"]))) tips.push(`Buy frozen vegetables and fruit, and canned beans${avoidTags.has("fish") ? "" : " and fish"}. They keep, so one big trip can last a few weeks.`);
  if (budgetTight || protBars.includes("Cost / Budget") || plantBars.includes("Cost")) tips.push(`Lowest-cost protein: ${joinAnd([["eggs", ["egg"]], ["dried beans and lentils", ["legume"]], ["canned fish", ["fish"]], ["chicken thighs", ["poultry"]], ["tofu", ["soy"]], ["peanut butter", ["peanut"]]].filter(([, t]) => fits(t)).slice(0, 4).map(([n]) => n))}. Store brands are fine.`);
  if (plantBars.includes("Prep / Chopping time") || protBars.includes("Prep time") || helpful.includes("Pre-chopped / Frozen staples")) tips.push("Buy pre-cut or frozen vegetables, and cook protein once for two or three meals.");
  if (helpful.includes("Visual grocery list") || exec.includes("Grocery shopping overwhelm")) tips.push("Take a picture of this list. Shop one box at a time, or save it as a repeat pickup order.");
  if (/Curbside|Online|delivery/i.test(`${str(a["access.shopping_method"])} ${str(a["access.transportation"])}`)) tips.push("Save this list as a repeat order in your grocery app.");
  if (/Partner|Shared|caregiver/i.test(str(a["prep.who_cooks"])) || said(a["prep.who_helps"]) && !/^self/i.test(str(a["prep.who_helps"]))) tips.push("Share this page and the meals page with the person who cooks or shops with you.");
  if (/children|kids|spouse|husband|wife|family|partner/i.test(str(a["culture.household_influences"]))) tips.push("Cook one base for the whole house, like rice and a protein. Then each person adds their own sides and sauce.");
  if (older || ckd || diabetes) {
    tips.push(`Keep cold foods cold, and put leftovers in the fridge soon after you eat. Germs in food can hit harder ${ckd && diabetes ? "with kidney disease or diabetes" : ckd ? "with kidney disease" : diabetes ? "with diabetes" : "as we get older"}.`);
    use("Shopping", "Food safety", [older && `age ${age}`, ckd && "kidney disease", diabetes && "diabetes"].filter(Boolean).join(", "), "Chart", "FOOD-145");
  }
  L.shop_tips = tips.map((text) => ({ text }));
  flags.food_help = /Sometimes|Often/.test(str(a["access.food_worry_12mo"])) || /Sometimes|Often/.test(str(a["access.food_ran_out_12mo"])) || /^No/.test(str(a["access.enough_48h"])) || /^Yes/.test(str(a["access.want_resource_help"]));
  X.food_help_note = `${/^No/.test(str(a["access.enough_48h"])) ? "If you don't have enough food for the next two days, please call us today. " : ""}${/SNAP/i.test(str(a["access.support_programs"])) && !/none/i.test(str(a["access.support_programs"])) ? "You already use SNAP. Ask 2-1-1 about markets that stretch SNAP dollars on fruits and vegetables. " : ""}${pregnant ? "WIC can help during pregnancy and with children under 5. " : ""}Our front desk can help you make the call.`;
  if (flags.food_help) { use("Shopping", "Help with groceries", `Food worry: ${str(a["access.food_worry_12mo"]) || "–"}; ran out: ${str(a["access.food_ran_out_12mo"]) || "–"}; wants help: ${str(a["access.want_resource_help"]) || "–"}`, "Q70–Q72, Q80", OWN); gap("FOOD-125"); alerts.push("Food access: the patient reports food worry or asked for help with food. Assign a staff follow-up call."); }
  if (/^No/.test(str(a["access.enough_48h"]))) alerts.push("URGENT: not enough food for the next 48 hours (Q72). Call today.");
  X.shop_lead = `This covers the sample day and your top meals. ${budgetTight ? "We leaned on low-cost staples." : ""}`.trim();
  use("Shopping", "List built from the meals above", [budgetTight && "tight budget", said(a["prep.dinner_time_minutes"])].filter(Boolean).join("; "), "Q73–Q85", OWN);

  // -- food tables: rows and amounts are the BHW Food Serving Guide's own
  // With dairy left out, the rows that say "milk or plant milk" name only the plant milk.
  const page = avoidTags.has("dairy") ? template.replace(/<td>(?:Fortified milk or|Milk or fortified) plant milk<\/td>/g, "<td>Fortified plant milk</td>") : template;
  const tables = readFoodRows(page);
  const rowAllowed = ({ name, avoid: tags }) => fits(tags.filter((t) => !/^(kgroup|kquiet|caffeine|liver)$/.test(t))) && !nameBlocked(name) && !(highK && tags.includes("kquiet")) && !(pregnant && tags.includes("liver")) && !(histamine && (tags.includes("ferment") || HISTAMINE.test(name))) && !(/grapefruit/i.test(name) && MED_NOTES.some((m) => m.noGrapefruit && m.re.test(meds)));
  if (pregnant) kept("Pregnancy: liver is left out of the food tables, and the pattern page says to avoid alcohol.");
  // Listed under a table: foods left out for a reason the patient knows. A food practice isn't news to them, and the potassium precautions
  // are for the provider sheet. While potassium is up, beans, fruit, and dairy stay in the table and are marked as small portions.
  for (const [id, rows] of Object.entries(tables)) {
    L[`${id}_skip`] = rows.filter((x) => !rowAllowed(x) && !x.avoid.some((t) => avoid.practiceTags.has(t)) && !(highK && x.avoid.includes("kquiet"))).map((x) => ({ food: x.name }));
    L[`${id}_small`] = highK ? rows.filter((x) => rowAllowed(x) && x.avoid.includes("kgroup")).map((x) => ({ food: x.name.replace(/, (cooked|canned|plain)$/, "") })) : [];
  }
  const nutrients = gentle ? [] : Object.keys(why).filter((id) => id in tables);
  const NAMES = { fiber: "Fiber", protein: "Protein", iron: "Iron", magnesium: "Magnesium", zinc: "Zinc", b12: "Vitamin B12", folate: "Folate", vitc: "Vitamin C", vitd: "Vitamin D", calcium: "Calcium", omega: "Omega-3 (EPA + DHA)", quercetin: "Quercetin", ferment: "Probiotic strains" };
  const chip = (cls, text) => `<span class="lc${cls ? ` ${cls}` : ""}">${esc(text)}</span>`;
  const LABOF = { iron: "ferritin", magnesium: "rbcmg", zinc: "zinc", b12: "b12", vitd: "vitd" };
  const goalLabel = (id) => (id === "protein" && T?.proteinHigh ? `${proText} g` : id === "calcium" ? "1,000–1,200 mg" : `${fmt2(RDA[id][0])} ${unitOf(RDA[id][1])}`);
  L.glance = [];
  for (const id of nutrients) {
    const s = suppFor(id), [rda, unit] = RDA[id] || [null, null], dose = unit ? doseIn(s, unit) : null;
    const goal = dose || rda;
    const chips = [];
    if (s) chips.push(chip("g", `${/^\d/.test(s.dose) ? "Dose: " : ""}${s.dose}`));
    if (id === "fiber" || id === "protein") { chips.unshift(chip("g", `Goal: about ${id === "protein" && T ? proText : goal} g a day`)); if (id === "protein") chips.push(chip("", cap(perMeal))); if (id === "fiber" && T && day) chips.push(chip("w", "Add slowly")); }
    else if (id === "ferment") chips.push(chip("g", "Goal: 1 small serving a day"), chip("w", "Start with 1 Tbsp"));
    else if (id === "omega" && !s) chips.push(chip("g", avoidTags.has("fish") ? "Plant omega-3 foods most days" : "Food goal: fish 2 to 3 times a week"));
    else if (rda && id !== "quercetin") chips.push(chip(s ? "" : "g", `Food goal: ${goalLabel(id)} a day`));
    else if (pregnant && id in RDA && id !== "vitd") chips.push(chip("w", "Your prenatal team sets the goal"));
    if (LABOF[id] && isLow(LABOF[id])) chips.push(chip("w", `Your level: ${labs[LABOF[id]]} · goal ${goalText(LABOF[id])}`));
    if (id === "iron") chips.push(chip("w", "Pair with vitamin C"));
    if (id === "quercetin" && why.iron) chips.push(chip("p", "Keep 2 hours from iron"));
    X[`${id}_goal_html`] = chips.join("");
    X[`${id}_why`] = cap(why[id].slice(0, 3).map((w) => w.text).join("; ")) + ".";
    use(`Food table: ${NAMES[id]}`, s ? `${s.name}, ${s.dose}` : rda && id !== "omega" ? `Food goal ${goalLabel(id)}` : "Food sources", why[id].map((w) => w.text).join("; "), uniq(why[id].map((w) => w.source)).join(", "), uniq([...why[id].flatMap((w) => str(w.refs).split(" ")), ...str(GOAL_REFS[id]).split(" ")]).join(" "));
    const rows = (tables[id] || []).filter((r) => r.amount && rowAllowed({ ...r, avoid: r.avoid }));
    X[`${id}_match_html`] = matchLine(id, rows, goal, unit, s);
    L.glance.push(glanceRow(id, goal, unit, s, rda));
  }
  function fmt2(v) { return v >= 100 ? fmt(v) : String(+Number(v).toFixed(1)); }
  // The example foods under a table keep to the patient's own limits: no full serving of beans, fruit, or dairy while potassium is up,
  // no juice while blood sugar needs support, no beans with bloating, and no more protein than a kidney goal.
  function inLimits(r) { return !(highK && r.avoid.includes("kgroup")) && !((sugarOn || kidney) && /juice/i.test(r.name)) && !(bloat && r.avoid.includes("legume")); }
  function matchLine(id, allRows, goal, unit, s) {
    const rows = allRows.filter(inLimits);
    if (id === "quercetin") return "<b>A quercetin-rich day</b> of these foods gives about 50 mg. That's a small part of one capsule.";
    if (id === "omega" && !rows.length) return "Your body turns less than 10% of plant omega-3 into EPA and DHA. Ask us whether algae oil, a plant source of both, makes sense for you.";
    if (!rows.length) return "Your food limits take out most of this list, so your care team will help you cover it.";
    if (id === "omega") { const fish = rows.filter((r) => r.amount >= 0.5); return fish.length ? `<b>Fish 2 to 3 times a week</b> gives about 0.5–0.8 g a day on average.${s ? " Your supplement covers the rest." : ""}` : "Your list has little EPA or DHA. Ask us about algae oil."; }
    const [base] = RDA[id], foodGoal = base && base < (goal || Infinity) && id !== "fiber" && id !== "protein" ? base : goal;
    const usable = rows.filter((r) => !foodGoal || r.amount <= foodGoal * (id === "b12" || id === "zinc" ? 3 : 0.95)).sort((x, y) => y.amount - x.amount);
    const picks = []; let sum = 0;
    const eaten = eats.flatMap(([, , w]) => w.split(/ and | or /)), pref = (r) => (eaten.some((w) => r.name.toLowerCase().includes(w.replace(/s$/, ""))) ? 1 : 0) + (day?.parts.some(([x]) => x.m.name.toLowerCase().includes(r.name.toLowerCase().split(/[ ,]/)[0])) ? 1 : 0);
    const RARE = /liver|oyster|clam|crab|herring/i, isFlesh = (r) => r.avoid.some((t) => ["poultry", "fish", "shellfish", "beef", "pork", "meat"].includes(t));
    const ordered = usable.slice().sort((x, y) => (RARE.test(x.name) - RARE.test(y.name)) || pref(y) - pref(x) || y.amount - x.amount);
    for (const r of ordered) {
      if (picks.length >= (foodGoal ? 4 : 2) || (foodGoal && sum >= foodGoal * 0.95)) break;
      if (id !== "protein" && isFlesh(r) && picks.some(isFlesh)) continue;
      if (id === "protein" && ckd && sum + r.amount > (proTop || goal)) continue;
      if (picks.some((p) => p.name.split(/[ ,]/)[0] === r.name.split(/[ ,]/)[0])) continue; picks.push(r); sum += r.amount;
    }
    if (!picks.length) picks.push(rows[0]), (sum = rows[0].amount);
    const list = picks.map((r) => {
      const serving = r.serving.replace(/\s*\(.*?\)/, "").replace(/, with skin$/, ""), name = lower1(r.name.replace(/, (cooked|canned|plain|raw|green-tipped|with skin)$/i, ""));
      const last = name.split(/[ ,]/).filter(Boolean).find((w) => serving.toLowerCase().includes(w.replace(/s$/, "")));
      return esc(last ? serving : `${serving} ${name}`);
    }).join(" + ");
    const reach = foodGoal && sum >= foodGoal * 0.9, lead = reach ? `To reach about ${fmt2(round(sum))} ${unitOf(unit)}` : picks.length > 1 ? "A good food day" : "One food from this list";
    return `<b>${lead}:</b> ${list}${reach ? "" : ` ≈ ${fmt2(round(sum))} ${unitOf(unit)}`}.${s && goal > sum * 1.15 ? " Your supplement covers the rest." : ""}`;
  }
  function round(v) { return v >= 100 ? round5(v) : v >= 10 ? Math.round(v) : +v.toFixed(1); }
  function glanceRow(id, goal, unit, s, rda) {
    if (id === "ferment") return { name: "Probiotic strains", goal: s ? "The specific strains in your capsule" : "Friendly bacteria from food", bar: s ? "low" : "part", pct: s ? 3 : 50, badge_class: s ? "attn" : "good", badge: s ? "Not found in food" : "Food can help" };
    if (id === "quercetin") return { name: NAMES[id], goal: s ? `Dose: ${s.dose}` : "", bar: "low", pct: 6, badge_class: "attn", badge: "Supplement needed" };
    const got = day ? day.n[id] || 0 : 0, share = goal ? Math.min(100, Math.round((got / goal) * 100)) : 0;
    const absorb = id === "b12" && (ppi || metformin || bariatric || isLow("b12"));
    let badgeSet = share >= 95 ? ["good", "Food can cover it"] : share >= 70 ? ["good", "Food gets you close"] : s ? [share < 25 ? "attn" : "watch", "Supplement needed"] : share >= 40 ? ["watch", "About half"] : ["watch", "Build this up"];
    if (id === "omega" && !s) badgeSet = share >= 95 ? ["good", "On fish days"] : avoidTags.has("fish") ? ["watch", "Few plant sources"] : ["watch", "Add a fish day"];
    if (id === "vitd") badgeSet = ["attn", s ? "Supplement needed" : "Hard to get from food"];
    if (absorb) badgeSet = ["attn", "Depends on absorption"];
    const goalLine = s && doseIn(s, unit) ? `Dose: ${s.dose}` : id === "omega" ? (avoidTags.has("fish") ? "Food goal: plant omega-3 foods most days" : "Food goal: fish 2 to 3 times a week") : rda ? `${id === "fiber" || id === "protein" ? "Goal" : "Food goal"}: ${goalLabel(id)} a day` : id === "vitd" && isLow("vitd") ? `Your level: ${labs.vitd} · goal ${goalText("vitd")}` : "Your care team sets the goal";
    return { name: NAMES[id], goal: goalLine, bar: share >= 95 ? "full" : share >= 70 ? "close" : share >= 25 ? "part" : "low", pct: Math.max(3, share), badge_class: badgeSet[0], badge: badgeSet[1] };
  }
  X.food_limits = bariatric ? "After your surgery, your stomach holds less and absorbs less." : ppi ? "Your stomach medicine lowers the acid that helps free B12 and take in iron and other minerals." : metformin ? "Metformin can keep some B12 from getting in." : kidney ? "Your kidney plan keeps some of the richest foods to small portions." : avoid.items.length ? "Some of the richest foods are ones you leave out." : lowIntake ? "Your appetite is small right now, so there's only so much one day can hold." : "Some nutrients, like vitamin D, are found in only a few foods.";
  flags.nac = supps.some((s) => /\bnac\b|cysteine/i.test(s.name));
  flags.mag_citrate = supps.some((s) => /magnesium.*citrate|citrate.*magnesium/i.test(`${s.name} ${s.dose}`));
  flags.iron_space = Boolean(why.iron); flags.calcium_space = true; flags.zinc_copper = Boolean(suppFor("zinc"));
  flags.tip_fiber = true; flags.tip_water = !hf; flags.tip_bariatric = bariatric; flags.tip_fish = !avoidTags.has("fish");
  X.water_goal = waterText;
  if (!gentle) use("Tips", [flags.tip_fiber && "fiber slowly", flags.tip_water && "water with fiber", flags.iron_space && "2 hours from iron", bariatric && "protein first", flags.tip_fish && "low-mercury fish"].filter(Boolean).join(", "), "Goes with the food tables", "Food guide", `FOOD-072 FOOD-073${flags.iron_space ? " FOOD-076" : ""}${bariatric ? " FOOD-093" : ""}${flags.tip_fish ? " FOOD-089" : ""}`);

  // -- foods that help, without amounts
  X.foodlist_lead = "You don't need to weigh or count anything. These are foods to lean on, chosen from your labs and what you told us.";
  L.foodlist = Object.keys(why).filter((id) => tables[id] && id !== "quercetin").map((id) => ({ id, title: NAMES[id], foods: tables[id].filter(rowAllowed).slice(0, 8).map((r) => r.name).join(" · ") })).filter((x) => x.foods);
  if (gentle) L.foodlist.forEach((f) => use("Foods that help", f.title, "Amounts left out: eating disorder history", "Chart", `FOOD-050 ${str(GOAL_REFS[f.id])}`));

  // -- sample day
  if (day) {
    const names = ["Breakfast", "Lunch", "Dinner"], times = [T1, T3, dinner];
    const rows = [0, 1, 2].map((i) => ({ part: day.parts[i], label: names[i], time: times[i] }));
    const sn = day.parts.slice(3).map((part, i) => ({ part, label: i === 0 && day.parts.length > 4 ? "Mid-morning" : "Afternoon", time: i === 0 && day.parts.length > 4 ? T1 + 150 : T4 }));
    L.day_rows = [...rows, ...sn].sort((x, y) => x.time - y.time).map(({ part: [x, q], label, time }) => {
      const n = x.m.n, got = gentle ? [] : amounts(x.m, q);
      if (!gentle) for (const [k, u, min] of [["iron", "mg iron", 2], ["magnesium", "mg magnesium", 75], ["omega", "g omega-3", 0.8], ["calcium", "mg calcium", 175], ["zinc", "mg zinc", 2]]) if (why[k] && n[k] * q >= min && got.length < 4) got.push(`${fmt2(round(n[k] * q))} ${u}`);
      const plain = cap(joinAnd(uniq([n.protein >= 9 && "protein", n.fiber >= 3 && "fiber", why.iron && n.iron >= 2 && "iron", n.omega >= 0.8 && "omega-3", x.m.groups.includes("fruit") && "fruit"].filter(Boolean))));
      return { when: shift ? label : `${label}, ${clock(time)}`, name: x.m.name + (q > 1 ? " (1½ portions)" : ""), items: items(x.m).join(", "), gives: gentle ? plain || "Steady energy" : got.join(", ") || "A small, simple bite" };
    });
    if (!gentle) {
      const tot = [["protein", "g", "Protein"], ["fiber", "g", "Fiber"]];
      for (const [k, u, n] of [["iron", "mg", "Iron"], ["magnesium", "mg", "Magnesium"], ["folate", "mcg", "Folate"], ["calcium", "mg", "Calcium"], ["zinc", "mg", "Zinc"], ["omega", "g", "Omega-3"]]) if (why[k] && tot.length < 8 && day.n[k] >= 0.1) tot.push([k, u, n]);
      L.day_totals = tot.map(([k, u, label]) => ({ value: `≈ ${day.n[k] >= 100 ? fmt(round5(day.n[k])) : fmt2(round(day.n[k]))} ${u}`, label }));
      X.day_note = "These totals count only the foods that have an amount in your food guide. Rice, oils, and other foods with no amount add more on top.";
      use("Sample day", day.parts.map(([x]) => x.m.name).join(" · "), `Counts ${Math.round(day.n.protein)} g protein and ${Math.round(day.n.fiber)} g fiber from foods with an amount in the food guide`, "Targets, food limits", uniq([...day.parts.flatMap(([x]) => mealRefs(x.m).split(" ")), "FOOD-095", "FOOD-096"]).join(" "));
    } else use("Sample day", day.parts.map(([x]) => x.m.name).join(" · "), "Amounts left out: eating disorder history", "Chart", "FOOD-001 FOOD-050");
    const inDay = new Set(day.parts.map(([x]) => x.m.id));
    L.swaps = [["breakfast", "B"], ["lunch", "L"], ["dinner", "D"]].map(([n, c]) => { const x = slot(c).find((y) => !inDay.has(y.m.id)); if (x) inDay.add(x.m.id); return [n, x]; }).filter(([, x]) => x).map(([n, x]) => ({ text: `Instead of this ${n}: ${lower1(x.m.name)}${gentle || x.m.n.protein < 1 ? "" : ` (≈ ${Math.round(x.m.n.protein)} g protein)`}.` }));
  }
  X.day_lead = `${early ? "Small plates, spread out. " : ""}${bloat ? "If fiber is new for you, start with half of the fiber foods and add one new one every 3 to 4 days. " : ""}This is one example of how a day can add up. You don't have to eat it exactly.`;

  // -- what to watch for
  const TL = [{ when: "Weeks 1–2", title: "Settling in", text: `${L.first_steps.length > 1 ? "Work on your first steps" : "Work on your first step"} only. ${gi.length ? "Some gas or bowel change can happen when you add fiber. " : ""}Notice your energy ${crash ? "between lunch and dinner" : "through the day"}.` }];
  TL.push({ when: "Weeks 3–6", title: gi.length || early ? "Calmer meals" : "Steadier days", text: [gi.length && `Look for less ${joinAnd(gi.slice(0, 2).map((x) => ({ "Post-meal bloating": "bloating", "Excess gas": "gas", "Reflux / Heartburn": "reflux" }[x] || lower1(x))))}.`, sugarOn && "Notice whether you have fewer dips and less shakiness between meals.", unplannedLoss && "Your weight should stop dropping. Tell us if it hasn't.", !gi.length && !sugarOn && !unplannedLoss && "Meals may feel more automatic, and your energy more even."].filter(Boolean).join(" ") });
  const slowLabs = [why.iron && "iron", (isLow("b12") || isHigh("homocysteine")) && "B vitamins", isLow("vitd") && "vitamin D", (isHigh("a1c") || diabetes && labs.a1c) && "A1C"].filter(Boolean);
  TL.push({ when: "At your recheck", title: slowLabs.length ? "Checking your labs" : "Checking our work", text: slowLabs.length ? `We'll look at your ${joinAnd(slowLabs)} on the schedule in your Blueprint.${slowLabs.includes("A1C") ? " A1C shows your average over about the past 6 to 8 weeks, so it takes that long to show a change." : ""}` : "We'll go over what worked and what to change." });
  if (/week/i.test(str(a["goals.desired_timeframe"])) && slowLabs.length) TL[1].text += " This is the window you hoped for. Tell us what feels better by now and what doesn't.";
  L.timeline = TL;
  use("What to watch for", TL.map((x) => x.title).join(" · "), "Follows the first steps, symptoms, and labs above", "Q95, labs", `OWN${gi.length ? " GUT-020" : ""}${slowLabs.includes("A1C") ? " BSW-093" : ""}`);
  X.success_words = said(a["goals.success_measure"]) ? oneSentence(said(a["goals.success_measure"])) : "";
  X.progress_match = gentle ? "Tell us how you feel at each visit. There's nothing you need to weigh or count." : "Log your week in the Track & report page of your Health Blueprint, so we see it in one place.";

  // -- call
  X.call_911 = `Chest pain or pressure. Severe trouble breathing. Fainting. ${strict.length ? "Throat or face swelling after eating. " : ""}Black or bloody stools, or vomiting blood. Trouble swallowing liquids.${highK ? " A racing or uneven heartbeat, or sudden muscle weakness." : ""}`;
  X.call_day = [`Vomiting or diarrhea that keeps you from drinking${/gliflozin|jardiance|farxiga|invokana/i.test(meds) ? " or eating (your diabetes medicine makes this more serious)" : ""}.`, sugarOn && "Shaky, sweaty, or confused spells.", "Dizziness when you stand.", hf && "Quick weight gain, or new swelling.", ckd && "Much less urine than usual."].filter(Boolean).join(" ");
  X.call_week = [unplannedLoss || goalKind === "gain" ? "You lose more weight." : gentle ? "Food or your body feels harder to manage. We want to hear about it." : "You lose weight without trying.", "A food on this plan makes you feel worse.", "You can't get the foods on your list.", early && "You're eating less than half your meals."].filter(Boolean).join(" ");
  use("When to call us", "911, same day, and within a week", "Matched to conditions, medicines, and symptoms", "Chart, labs", `FOOD-118 BSW-079${highK ? " KID-024 KID-025" : ""}${ckd ? " KID-047" : ""}${sugarOn ? " BSW-097" : ""}`);
  kept("When to call: black or bloody stools, vomiting blood, trouble swallowing, dizziness on standing, and vomiting or diarrhea that keeps them from drinking.");
  if (ckd) kept("When to call: much less urine than usual.");
  if (/gliflozin|jardiance|farxiga|invokana/i.test(meds)) kept("When to call: on an SGLT2 medicine, vomiting or not being able to eat is a same-day call.");
  if (diabetes) outside("Sugar numbers for a call: “Blood sugar under 70 or over 300.”");
  if (hf) outside("Heart failure numbers for a call: “Weight up 3 lb in a day or 5 lb in a week.”");

  // ---- provider alerts and checks
  if (unplannedLoss) alerts.push(`Unplanned weight loss (Q5–Q8${said(a["weight.change_amount"]) ? `: ${str(a["weight.change_amount"])}` : ""}${said(a["weight.change_duration"]) ? `, ${str(a["weight.change_duration"])}` : ""}). ${older ? "The Handbook of Obesity calls a loss of 4% or more in a year a warning sign after 65. " : ""}The cause needs a workup alongside the food plan.`);
  if (labs.ferritin !== null && labs.ferritin !== undefined && labs.ferritin < 30) alerts.push(`Ferritin ${labs.ferritin}: look for blood loss and absorption causes, not food alone.`);
  if (/heavy/i.test(str(a["rhythm.reproductive"])) && isLow("ferritin")) alerts.push(`Heavy cycles reported (Q118: “${oneSentence(str(a["rhythm.reproductive"]))}”) with ferritin ${labs.ferritin}.`);
  if (metformin && labs.egfr && labs.egfr < 45) alerts.push(`Metformin with eGFR ${labs.egfr}: please check the dose against the label's kidney limits (this check isn't from your books).`);
  if (alarm.includes("Waking at night due to GI symptoms")) alerts.push("Waking at night with GI symptoms (Q64).");
  if (pregnant) alerts.push("Pregnant or breastfeeding: confirm targets and supplements with the prenatal team.");
  if (crashAfterEffort) alerts.push("Crash a day or more after activity (Q101–Q102): keep the movement plan gentle.");
  if (said(a["glucose.measured"]) && clockTimes(a["glucose.measured"]).length === 0 && /\b([1-6]\d)\b/.test(str(a["glucose.measured"]))) alerts.push(`Measured low blood sugar reported (Q106): ${str(a["glucose.measured"])}.`);
  if (labs.ferritin !== null && labs.ferritin !== undefined && labs.ferritin < 30 && gi.length && !avoid.items.some((i) => i.id === "gluten")) checks.push("Low iron with gut symptoms: the nutraceuticals book (ch 2, p 27) lists reactions to wheat, including celiac disease, among the causes to consider.");
  if (suppFor("zinc") && (lowIntake || early)) checks.push("Low intake or early fullness, with zinc in the Blueprint: too much zinc can lower appetite (nutraceuticals book, ch 30, p 538; it sets the upper limit at 40 mg a day). Please check the total.");
  if (cond.includes("htn") || highK) differ(`Potassium: Houston's blood pressure plan in the nutraceuticals book aims for 5,000 mg a day (p 317), and it also says to be careful with potassium when kidneys are weak or a medicine holds potassium in (p 307). ${highK ? "This plan keeps the potassium limit." : "The plan sets no potassium amount."}`);
  if (T && !gentle && T.fiber < 30) differ(`Fiber: the plan uses ${T.fiber} g a day. The nutraceuticals book's goal is 30 g (ch 8, pp 132–134). Nothing was changed.`);
  if (T && !gentle && !ckd && goals.includes("Muscle Strength / Preservation")) differ("Protein for strength: the nutraceuticals book gives 1.6 to 1.7 g for each kilogram for people in regular strength training (ch 33, p 613). The plan keeps the Blueprint's amount.");
  if (sweetDrinks && sugarOn) differ("Diet drinks: the nutraceuticals book ties diet soda to more diabetes in two studies (ch 8, p 133). The Handbook of Obesity says diet sweeteners might help when they replace drinks with calories (vol 1, ch 15, p 452). The plan points to water or unsweetened tea.");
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
  const out = fillTemplate(page, view);
  const leftover = plainBody(out.html);
  for (const i of strict) for (const re of i.tags.length ? [AVOID_TERMS.find((t) => t.id === i.id).re] : [new RegExp(i.word, "i")]) {
    const m = leftover.match(re);
    if (m) checks.push(`${i.label} is an allergy or celiac food, and “${m[0]}” still appears in the plan: “…${leftover.slice(Math.max(0, m.index - 50), m.index + 50).trim()}…” Please read that line before it goes out.`);
  }
  return { stopped: false, diabetes, html: out.html, missing: out.missing, trace, alerts: uniq(alerts), checks: uniq(checks), readOnly, gaps, outsides, keeps, differs, unsourced, targets: T, fuel, fromBlueprint, day: day && { totals: day.n, meals: day.parts.map(([x, q]) => ({ id: x.m.id, name: x.m.name, portions: q })) }, avoid: { tags: [...avoidTags], words: avoid.words }, sections: Object.keys(M).filter((k) => M[k]), patientName: fullName };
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
  // Meals and low-energy tips share their sources, so each of those sections is one row here. Their reasons are on the patient's page.
  const merged = (section, because) => { const all = plan.trace.filter((r) => r.section === section); return all.length ? { section, item: all.map((r) => r.item).join("; "), because, source: all[0].source, book: uniq(all.flatMap((r) => r.book.split("; "))).join("; ") } : null; };
  const MERGE = { "Meals that fit you": "Matched on food limits, traditions, time, budget, and labs. The reason for each meal is printed under it on the patient's page.", "Low-energy days": "Answers about overwhelm, energy for cooking, and safe foods" };
  const trace = plan.trace.filter((r, i, all) => !MERGE[r.section] || all.findIndex((x) => x.section === r.section) === i).map((r) => (MERGE[r.section] ? merged(r.section, MERGE[r.section]) : r));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Provider sheet · Nutrition plan</title><style>
body{font:14px/1.5 Montserrat,system-ui,sans-serif;color:#2A3A40;background:#F8F6F1;margin:0;padding:24px}main{max-width:60rem;margin:0 auto}
h1,h2{font-family:'Playfair Display',Georgia,serif;font-weight:500;color:#1B2A30}h1{font-size:1.7rem;margin:0 0 4px}h2{font-size:1.2rem;margin:26px 0 8px;break-after:avoid}h2+p{break-after:avoid}.t{table-layout:fixed}.t th:nth-child(1){width:11%}.t th:nth-child(2){width:23%}.t th:nth-child(3){width:25%}.t th:nth-child(4){width:12%}.q th:nth-child(1){width:42%}
table{width:100%;border-collapse:collapse;background:#FEFDFB;font-size:12.5px}th,td{text-align:left;vertical-align:top;padding:7px 9px;border-bottom:1px solid #E5DAC6}th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#6E6B62}
td:first-child{font-weight:600}.box{border-radius:12px;padding:12px 16px;margin:10px 0}.a{background:#F3DED6}.c{background:#F5E8C8}.g{background:#E9EEEA}.box p{margin:4px 0}ul{margin:6px 0;padding-left:1.2rem}
@page{size:letter;margin:.5in}@media print{body{background:#fff;padding:0}tr{break-inside:avoid}thead{display:table-header-group}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body><main><h1>Nutrition plan: provider sheet</h1><p>${esc(patientLine)}${date ? ` · ${esc(date)}` : ""} · For BHW staff, not for the patient.</p>
${plan.stopped ? `<div class="box a"><b>No patient plan was made.</b><ul>${li(plan.stops)}</ul></div>` : ""}
${plan.alerts.length ? `<div class="box a"><b>Needs a provider's eyes</b><ul>${li(plan.alerts)}</ul></div>` : ""}
${plan.checks.length ? `<div class="box c"><b>Check before it goes out</b><ul>${li(plan.checks)}</ul></div>` : ""}
${plan.gaps?.length ? `<div class="box g"><b>Not in your books</b><p>The books assigned to these sections don't cover this, so the patient's page leaves it out.</p><ul>${li(plan.gaps)}</ul></div>` : ""}
${plan.outsides?.length ? `<div class="box g"><b>Cautions taken off the patient's page</b><p>No assigned book gives these. The words in quotes are ready if you want to tell the patient or add them.</p><ul>${li(plan.outsides)}</ul></div>` : ""}
${plan.differs?.length ? `<div class="box g"><b>Where your sources disagree</b><ul>${li(plan.differs)}</ul></div>` : ""}
${plan.keeps?.length ? `<div class="box g"><b>Safety wording kept on the page, though no assigned book gives it</b><ul>${li(plan.keeps)}</ul></div>` : ""}
${plan.trace.length ? `<h2>What the plan says, the finding behind it, and the book</h2><p>“BHW Blueprint template” and “BHW Food Serving Guide” are your own. A guideline named inside a line is one the book passes on.</p><table class="t"><thead><tr><th>Section</th><th>What the patient sees</th><th>Because</th><th>Where the finding came from</th><th>Book</th></tr></thead><tbody>${rows(trace, ["section", "item", "because", "source", "book"])}</tbody></table>` : ""}
${plan.readOnly?.length ? `<h2>Answers for you to read (not on the patient's page)</h2><table class="q"><thead><tr><th>Question</th><th>Answer</th><th>Why it's here</th></tr></thead><tbody>${plan.readOnly.map((r) => `<tr><td>${esc(questions[r.id] || r.id)}</td><td>${esc(r.answer)}</td><td>${esc(r.where)}</td></tr>`).join("")}</tbody></table>` : ""}
</main></body></html>`;
}
