// The patient-plan card in the Nutrition Plan Studio: builds the file the patient receives and the provider sheet.
// Everything stays in this browser. Nothing is uploaded or saved to a link, because a filled plan holds patient information.
import { buildNutritionPlan, planFileName, readBlueprint, renderProviderSheet } from "./nutrition-patient-plan.mjs";
import { OPTIMAL } from "./nutrition-plan-rules.mjs";
import { escapeHtml } from "./nutrition-plan-template.mjs";

const TEMPLATE_URL = new URL("./nutrition-patient-plan-template.html", import.meta.url);
const MADE_UP = new Set(["BHW0000", "BHW0001", "BHW0002"]);

export function mountPatientPlan({ getState, getContext, questions, doc = document, win = window, loadTemplate }) {
  const $ = (id) => doc.getElementById(id);
  let blueprint = null, skipMeals = [], plan = null;
  const templateReady = (loadTemplate || (() => fetch(TEMPLATE_URL).then((res) => { if (!res.ok) throw new Error("Template not found"); return res.text(); })))();
  templateReady.catch(() => say("The plan template didn't load. Refresh the page and try again."));

  const say = (text) => { $("patient-plan-message").textContent = text; };
  // A real patient can have the same number as a made-up one here, so a record from Health Core counts as made up only for the test patient.
  const isMadeUp = (patient) => (patient.fromHealthCore ? patient.id === "BHW0000" : /^PRACTICE-/.test(patient.id) || (MADE_UP.has(patient.id) && /\.test$|bhwmedical\.org$/.test(patient.contact || "")));
  const input = (d = getContext()) => {
    const state = getState(), p = state.patient;
    return {
      patient: { name: p.name, sex: p.sex, age: d.age, weightKg: d.weight, heightCm: d.height },
      answers: state.answers, conditions: d.conditions, labs: d.labs, meds: d.chartMeds, redFlags: d.redFlags,
      blueprint, skipMeals, a1cGoal: $("patient-plan-a1c").value.trim(), sodiumGoal: $("patient-plan-sodium").value.trim(), sample: isMadeUp(p), draft: state.currentDraftStatus !== "finalized",
      date: new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }),
    };
  };

  function targets(d) {
    const made = buildNutritionPlan(input(d), "");
    return made.targets && { ...made.targets, fromBlueprint: Boolean(made.fromBlueprint) };
  }

  async function refresh() {
    const state = getState(), card = $("patient-plan-card");
    if (!state.patient || !state.latestAnalysis) { card.hidden = true; return null; }
    const patientId = state.patient.id, template = await templateReady;
    if (getState().patient?.id !== patientId) return null;
    plan = buildNutritionPlan(input(), template);
    card.hidden = false;
    const status = $("patient-plan-status");
    status.textContent = plan.stopped ? "On hold" : state.currentDraftStatus === "finalized" ? "Ready to give to the patient" : "Draft";
    const list = (title, items, tone) => (items.length ? `<div class="alert ${tone}"><strong>${title}</strong><ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></div>` : "");
    const fold = (title, items) => (items.length ? `<details style="margin:8px 0;"><summary><strong>${title}</strong> (${items.length})</summary><ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></details>` : "");
    $("patient-plan-a1c-row").hidden = !plan.diabetes;
    $("patient-plan-review").innerHTML = [
      plan.stopped ? list("No patient plan yet. These come first:", plan.stops, "alert-danger") : "",
      list("Needs a provider's eyes", plan.alerts, "alert-danger"),
      list("Check before it goes out", plan.checks, "alert-warn"),
      fold("Not in the assigned books", plan.gaps),
      fold("Cautions no assigned book gives, left off the patient's page", plan.outsides),
      plan.day ? `<p style="margin:8px 0 4px;"><strong>Sample day in the plan</strong> (about ${Math.round(plan.day.totals.protein)} g protein and ${Math.round(plan.day.totals.fiber)} g fiber, counting the foods with an amount in the food guide)</p><div class="btn-row">${plan.day.meals.map((m) => `<button class="btn btn-sm btn-secondary" data-swap-meal="${escapeHtml(m.id)}" title="Leave this meal out and pick another">${escapeHtml(m.name)} · swap</button>`).join("")}${skipMeals.length ? '<button class="btn btn-sm btn-secondary" data-swap-meal="">Bring back swapped meals</button>' : ""}</div>` : "",
    ].join("");
    ["patient-plan-open", "patient-plan-print", "patient-plan-download"].forEach((id) => { $(id).disabled = plan.stopped; });
    return plan;
  }

  const sheetHtml = () => renderProviderSheet(plan, { patientLine: `${getState().patient.name} (${isMadeUp(getState().patient) ? "made-up patient" : getState().patient.id})`, date: input().date, questions });
  const show = (html, print) => {
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const tab = win.open(url, "_blank");
    if (!tab) { say("The browser blocked the new tab. Allow pop-ups for this page, or use Download."); return; }
    if (print) tab.addEventListener("load", () => (tab.document.fonts?.ready || Promise.resolve()).then(() => tab.print()));
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  const withPlan = (use) => async () => { if ((await refresh()) && (use === openSheet || !plan.stopped)) use(); };
  const openSheet = () => show(sheetHtml());
  const print = withPlan(() => show(plan.html, true));

  $("patient-plan-open").addEventListener("click", withPlan(() => show(plan.html)));
  $("patient-plan-print").addEventListener("click", print);
  $("patient-plan-sheet").addEventListener("click", withPlan(openSheet));
  $("patient-plan-download").addEventListener("click", withPlan(() => {
    const url = URL.createObjectURL(new Blob([plan.html], { type: "text/html" }));
    Object.assign(doc.createElement("a"), { href: url, download: planFileName(getState().patient.name) }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    say(`Saved ${planFileName(getState().patient.name)}. It holds patient information, so send it as a file and not a public link.`);
  }));
  $("patient-plan-review").addEventListener("click", (event) => {
    const button = event.target.closest("[data-swap-meal]");
    if (!button) return;
    skipMeals = button.dataset.swapMeal ? [...skipMeals, button.dataset.swapMeal] : [];
    refresh();
  });
  $("patient-plan-a1c").addEventListener("change", refresh);
  $("patient-plan-sodium").addEventListener("change", refresh);
  $("patient-plan-blueprint").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const read = readBlueprint(await file.text());
    const label = $("patient-plan-blueprint-name");
    if (!read.fuel && !read.supplements.length) { label.textContent = `${file.name} doesn't look like a finished Health Blueprint.`; return; }
    const words = (text) => String(text || "").toLowerCase().split(/[^a-z'-]+/).filter(Boolean);
    const name = words(read.fuel?.patientName), chart = words(getState().patient?.name);
    if (!name.length || !chart.length || name[0] !== chart[0] || (name.length > 1 && name.at(-1) !== chart.at(-1))) { label.textContent = `${file.name} is ${name.length ? "for another patient" : "missing a patient name"}, so it wasn't loaded.`; return; }
    blueprint = read;
    label.textContent = `${file.name}: ${read.supplements.length} supplements${read.fuel ? ", daily targets" : ""}${read.pattern ? ", eating pattern" : ""}`;
    win.processAssessment?.();
  });

  function reset() {
    blueprint = null; skipMeals = []; plan = null;
    $("patient-plan-card").hidden = true;
    $("patient-plan-a1c").value = "";
    $("patient-plan-sodium").value = "";
    $("patient-plan-a1c-row").hidden = true;
    $("patient-plan-review").innerHTML = "";
    $("patient-plan-blueprint-name").textContent = "No Blueprint loaded";
    say("");
  }
  return { OPTIMAL, targets, refresh, reset, print };
}
