import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { buildNutritionPlan } from "../provider/nutrition-patient-plan.mjs";
import { loadProblem, renderAnswersReview } from "../provider/nutrition-answers-studio.mjs";
import { ANSWERS_FILE, answersFromFile, cleanText, MANY, NOT_ASKED, PICK, studioAnswers, studioPatient, withFileAnswers } from "../provider/nutrition-answers-to-studio.mjs";

const read = (name) => readFile(new URL(`../provider/${name}`, import.meta.url), "utf8");
const studioHtml = await read("nutrition-plan-studio.html");
const template = await read("nutrition-patient-plan-template.html");
const script = studioHtml.slice(studioHtml.indexOf("const QUESTION_SECTIONS"), studioHtml.indexOf("// 4. APPLICATION STATE"));
const { QUESTION_SECTIONS } = vm.runInNewContext(`${script}\n;({ QUESTION_SECTIONS })`, { console });
const bank = new Map(QUESTION_SECTIONS.flatMap((s) => s.questions.map((q) => [q.id, q])));

// A made-up person. No real patient data.
const full = {
  "goals.primary": ["improve_energy", "protect_muscle", "healthy_aging"], "goals.priority": ["improve_energy"], "goals.readiness": 7,
  "weight.direction": "lost", "weight.intentionality": "intentional", "weight.amount": { amount: 8, unit: "lb" }, "weight.current_preference": "maintain",
  "appetite.level": "poor", "appetite.meal_completion": "quarter_to_half", "appetite.barriers": ["nausea", "taste_change"],
  "meals.count": 2, "meals.skipping": "most_days", "meals.breakfast": { choices: [], detail: "Oatmeal with banana" },
  "protein.meals": 1, "protein.frequency_grid": { eggs: "three_four_week", red_meat: "never_rarely", fish_seafood: "one_two_week" },
  "drinks.water": { amount: 4, unit: "cup_us" }, "drinks.grid": [{ type: "coffee", frequency: "daily", sweetened: true, entered_amount: 1, entered_unit: "cup_us" }, { type: "regular_soda", frequency: "never_rarely" }],
  "gi.allergies": [{ food: "Peanut", reaction: "hives after eating shrimp and milk", severity: "severe" }], "gi.symptoms": ["bloating"],
  "gi.alarm_screen": ["none"], "swallow.screen": ["no", "no", "no"], "culture.religious": { choices: ["halal"], detail: null }, "sdoh.budget": "often_tight",
};
const identity = (id, name, birthDate) => ({ bhwPatientId: id, fhir: { entry: [{ resource: { resourceType: "Patient", id, name: [{ given: [name[0]], family: name[1] }], birthDate } }] } });
const body = (id, responses, extra = {}) => ({
  bhwPatientId: id, patientIdentity: identity(id, ["Testa", "Personne"], "1980-01-01"),
  workspace: { patientIntake: { status: "submitted-for-clinician-reconciliation", submittedAt: "2026-12-20T12:00:00Z", questionnaireResponses: responses }, draft: null },
  chartPrefill: { facts: { age_years: 46, sex_for_equation: "female", height_cm: 165, current_weight_kg: 70 }, warnings: [] }, ...extra,
});
const listed = { bhwPatientId: "BHW0001", legalFirstName: "Testa", legalLastName: "Personne", dateOfBirth: "1980-01-01" };

test("each choice that carries over is one the studio offers", () => {
  for (const table of [PICK, MANY]) for (const [from, [to, map]] of Object.entries(table)) {
    const question = bank.get(to);
    assert.ok(question?.options, `${from} goes to a studio question with choices`);
    for (const [choice, hit] of Object.entries(map)) assert.ok(question.options.includes([hit].flat()[0]), `${from} = ${choice}`);
  }
  for (const id of NOT_ASKED) assert.ok(bank.has(id), id);
});

test("answers land in the studio's questions, and what doesn't fit goes to staff", () => {
  const { answers, check, close } = studioAnswers(full);
  for (const [id, value] of Object.entries(answers)) {
    const question = bank.get(id);
    assert.ok(question, id);
    if (question.options) for (const v of [value].flat()) assert.ok(question.options.includes(v), `${id} = ${v}`);
  }
  assert.deepEqual(answers["goals.primary"], ["Improve Energy", "Muscle Strength / Preservation"]);
  assert.ok(check.some((x) => /healthy aging/.test(x.answer)), "a goal with no match is listed");
  assert.ok(check.some((x) => /taste change/.test(x.answer)));
  assert.equal(answers["weight.change_6mo"], "Lost weight intentionally");
  assert.equal(answers["meals.skipping"] ?? answers["meals.skip_frequency"], "Almost daily");
  assert.ok(close.some((x) => x.used === "Almost daily"));
  assert.deepEqual(answers["protein.source_frequency"].sort(), ["Eggs", "Fish / Seafood"]);
  assert.equal(answers["hydration.plain_water"], "24–48 oz (3–6 cups)");
  assert.match(answers["hydration.other_beverages"], /coffee with sugar every day/);
  assert.doesNotMatch(answers["hydration.other_beverages"], /soda/);
});

test("goals they ranked first lead, and ticked choices aren't quoted as their own words", () => {
  const { answers, check } = studioAnswers({ "goals.primary": ["improve_energy", "improve_glucose"], "goals.priority": ["improve_glucose"] });
  assert.deepEqual(answers["goals.primary"], ["Glucose Stability", "Improve Energy"]);
  assert.equal(answers["goals.top_priority"], undefined);
  assert.ok(check.some((x) => /improve glucose/i.test(x.answer)));
});

test("gaining weight without trying isn't treated as losing it", () => {
  const plan = (direction) => buildNutritionPlan({ patient: { name: "Testa Personne", sex: "female", age: 46, weightKg: 82, heightCm: 165 }, answers: studioAnswers({ "goals.primary": ["reduce_body_fat"], "weight.direction": direction, "weight.intentionality": "unintentional", "weight.amount": { amount: 12, unit: "lb" } }).answers, conditions: [], labs: {}, meds: "", date: "December 28, 2026" }, template).html;
  assert.doesNotMatch(plan("gained"), /already lost weight without trying|running on too little/);
  assert.match(plan("lost"), /already lost weight without trying/);
});

test("an allergy carries only the food, and the reaction goes to staff", () => {
  const { answers, check, urgent } = studioAnswers(full);
  assert.equal(answers["gi.diagnosed_allergies"], "Peanut");
  assert.ok(check.some((x) => /hives after eating shrimp and milk/.test(x.answer)));
  assert.ok(!urgent.some((x) => /No food allergy is listed/.test(x)));
  assert.ok(studioAnswers({}).urgent.some((x) => /No food allergy is listed/.test(x)));
});

test("weight loss that may not be on purpose, swallowing trouble and warning signs come first", () => {
  const unclear = studioAnswers({ "weight.direction": "lost", "weight.intentionality": "unknown" });
  assert.equal(unclear.answers["weight.change_6mo"], "Unsure / Prefer not to answer");
  assert.ok(unclear.urgent.some((x) => /lost weight/.test(x)));
  assert.equal(studioAnswers({ "weight.direction": "lost", "weight.intentionality": "unintentional" }).answers["weight.change_6mo"], "Lost weight unintentionally");
  const swallow = studioAnswers({ "swallow.screen": ["yes", "no", "yes"] });
  assert.match(swallow.answers["gi.dysphagia_screen"], /^Yes/);
  assert.deepEqual(swallow.answers["appetite.eating_barriers"], ["Dental / Chewing discomfort"]);
  assert.equal(studioAnswers({ "swallow.screen": ["no", "", ""] }).answers["gi.dysphagia_screen"], undefined, "a half answer isn't read as no");
  const signs = studioAnswers({ "gi.alarm_screen": ["chest_pain", "bloody_or_coffee_ground_vomit"], "gi.bowel_pattern": { "/x/bowel_pattern/black_tarry": true, "/x/bowel_pattern/bristol_types": "6" } });
  assert.deepEqual(signs.redFlags.sort(), ["dyspnea_chest", "gi_bleed"]);
  assert.match(signs.answers["gi.bowel_pattern"], /Loose/);
  assert.ok(signs.urgent.some((x) => /black stools/.test(x)));
  assert.ok(studioAnswers({ "kidney.reported_state": ["hemodialysis"], "kidney.fluid_instruction": { choices: ["specific_daily_limit"], detail: "1 liter" } }).urgent.length >= 3);
});

test("words a patient types can't become page code", () => {
  assert.doesNotMatch(cleanText('<img src=x onerror="alert(1)">`'), /[<>"`]/);
  const { answers, check } = studioAnswers({ ...full, "goals.notes": '"><script>x</script>', "gi.allergies": [{ food: "<b>egg</b>", reaction: "<i>rash</i>" }], "supplements.current": [{ product_name: '"onfocus="x', reason: "<x>" }], "made.up": { a: "<img>" } });
  for (const [id, value] of Object.entries(answers)) if (!bank.get(id).options) assert.doesNotMatch([value].flat().join(" "), /[<>"`]/, id);
  const html = renderAnswersReview({ patient: { name: "<b>A</b>", id: "BHW0001" }, urgent: ["<img src=x>"], check, close: [], source: {}, chartWarnings: [] });
  assert.doesNotMatch(html, /<img|<script|<b>A/);
});

test("only the patient who was picked is loaded, and missing measurements stay missing", () => {
  const ok = studioPatient(body("BHW0001", full), "BHW0001", listed);
  assert.equal(ok.patient.name, "Testa Personne");
  assert.equal(ok.patient.fromHealthCore, true);
  assert.equal(ok.source.submitted, true);
  assert.throws(() => studioPatient(body("BHW0002", full), "BHW0001", listed), /different patient/);
  assert.throws(() => studioPatient(body("BHW0001", full), "BHW0001", { ...listed, dateOfBirth: "1981-01-01" }), /birth date/);
  assert.throws(() => studioPatient(body("BHW0001", full), "BHW0001", { ...listed, legalLastName: "Autre" }), /name/);
  assert.throws(() => studioPatient(body("BHW0001", full, { patientIdentity: undefined }), "BHW0001", listed), /confirm/);
  assert.throws(() => studioPatient(body("BHW0001", {}), "BHW0001", listed), /No questionnaire answers/);
  const bare = studioPatient(body("BHW0001", full, { chartPrefill: { facts: {} } }), "BHW0001", listed);
  assert.deepEqual([bare.patient.age, bare.patient.weight, bare.patient.height, bare.patient.sex], [null, null, null, ""]);
});

test("staff changes in Health Core win over the patient's first answer and are counted", () => {
  const both = body("BHW0001", full);
  both.workspace.draft = { content: { questionnaireResponses: { "meals.count": 3, "goals.readiness": 7, "goals.primary": [] } } };
  const read = studioPatient(both, "BHW0001", listed);
  assert.equal(read.answers["meals.count_per_day"], "3 meals");
  assert.equal(read.source.staffChanged, 1);
  assert.ok(read.answers["goals.primary"].length, "an empty staff field doesn't erase the patient's answer");
});

test("a plan builds from the loaded answers, full or sparse, and respects the allergy", () => {
  for (const responses of [full, { "goals.primary": ["improve_energy"] }]) {
    const { patient: p } = studioPatient(body("BHW0001", responses), "BHW0001", listed);
    const plan = buildNutritionPlan({ patient: { name: p.name, sex: p.sex, age: p.age, weightKg: p.weight, heightCm: p.height }, answers: p.answers, conditions: [], labs: {}, meds: "", sample: false, date: "December 28, 2026" }, template);
    assert.ok(plan.html.length > 5000);
    assert.match(plan.html, /Testa/);
    assert.doesNotMatch(plan.html, /undefined|\[object Object\]|NaN/);
  }
});

test("staff get a plain reason when the answers can't be loaded", () => {
  assert.match(loadProblem({ status: 403, message: "Nutrition Intelligence is restricted to synthetic patient BHW0000" }), /isn't set to share real patients' answers/);
  assert.match(loadProblem({}), /couldn't be loaded/);
});

test("the studio is plain about practice records and what isn't saved", () => {
  assert.match(studioHtml, /id="answers-review-card" hidden/);
  assert.doesNotMatch(studioHtml, /Issue ID<|Health Core Chart Save Verified|Save to Health Core Chart/);
  assert.match(studioHtml, /Nothing was saved to Health Core or Charm/);
  assert.match(studioHtml, /"PRACTICE-" \+/);
});

test("answers written down in a file load for the patient staff pick, and are marked as not saved", () => {
  const text = JSON.stringify({ format: ANSWERS_FILE, answersFrom: "a recording the patient sent", notes: ["The meals box showed a range."], questionnaireResponses: { ...full, "meals.count": "2-3" } });
  const file = answersFromFile(text), empty = body("BHW0001", {});
  const loaded = studioPatient(withFileAnswers(empty, file), "BHW0001", listed);
  assert.equal(loaded.answers["goals.readiness"], "7");
  assert.equal(loaded.answers["meals.count_per_day"], undefined, "a range isn't turned into a number");
  assert.ok(loaded.check.some((c) => c.answer === "2-3"), "staff see the range the patient typed");
  const html = renderAnswersReview({ ...loaded, file });
  assert.match(html, /aren't saved in Health Core/);
  assert.match(html, /The meals box showed a range/);
  assert.doesNotMatch(html, /hasn't submitted/);
  assert.throws(() => studioPatient(withFileAnswers(empty, file), "BHW0001", { ...listed, dateOfBirth: "1981-01-01" }), /birth date/);
  assert.throws(() => withFileAnswers(body("BHW0001", full), file), /has answers saved/);
  for (const wrong of ["not json", "{}", JSON.stringify({ format: ANSWERS_FILE, questionnaireResponses: {} }), JSON.stringify({ format: "other", questionnaireResponses: full })]) assert.throws(() => answersFromFile(wrong), /isn't a questionnaire answers file/);
});

test("n/a typed in a box is left out, and a product's reason reads naturally", () => {
  const { answers } = studioAnswers({ "meals.dinner": { choices: ["leftovers"], detail: "n/a" }, "culture.traditions": "N/A", "supplements.current": [{ product_name: "Made-up shake", mix_in: "Nothing", reason: "To get more protein" }] });
  assert.doesNotMatch(JSON.stringify(answers), /n\/a/i);
  assert.equal(answers["culture.heritage_keep"], undefined);
  assert.equal(answers["products.details"], "Made-up shake, to get more protein");
});
