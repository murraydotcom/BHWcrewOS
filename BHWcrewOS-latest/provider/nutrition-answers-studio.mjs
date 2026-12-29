// Brings one patient's saved questionnaire answers into the Nutrition Plan Studio, with a list of what staff still have to check.
// It reads from Health Core and changes nothing there. The answers stay in this tab.
import { CREW_SESSION_EXPIRED, createEncounterCloudClient } from "./cloud-queue.mjs";
import { answersFromFile, studioPatient, withFileAnswers } from "./nutrition-answers-to-studio.mjs";
import { escapeHtml } from "./nutrition-plan-template.mjs";

const STAGES = [["", "Choose one"], ["female", "Female, still having periods"], ["female_post", "Female, after menopause"], ["pregnant_lactating", "Pregnant or breastfeeding"], ["male", "Male"]];

export function loadProblem(error) {
  if (error?.code === CREW_SESSION_EXPIRED) return "Your CrewHQ sign-in ended. Sign in again in this tab, then load the answers.";
  if (error?.status === 403 && /synthetic|BHW0000/i.test(error.message || "")) return "Health Core isn't set to share real patients' answers with CrewHQ yet. Nothing was loaded.";
  return error?.message || "The answers couldn't be loaded. Try again in a moment.";
}

export function renderAnswersReview({ patient, urgent, check, close, source, chartWarnings, file = null }) {
  const e = escapeHtml, row = (x) => `<li><b>${e(x.question)}</b><br/>${e(x.answer)}${x.used ? ` <span class="hint" style="display:inline;">(shown here as “${e(x.used)}”)</span>` : ""}</li>`;
  const fold = (title, items) => (items.length ? `<details style="margin:8px 0;"><summary><strong>${title}</strong> (${items.length})</summary><ul>${items.join("")}</ul></details>` : "");
  const when = source.savedAt ? new Date(source.savedAt).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }) : "";
  const from = file ? "answers from a file" : source.patient && source.staff ? "the patient's answers, plus what staff added in Health Core" : source.staff ? "answers staff entered in Health Core" : "the patient's own answers";
  const missing = [patient.age == null && "age", patient.weight == null && "weight", patient.height == null && "height"].filter(Boolean);
  const stale = chartWarnings.map((w) => `<li>${e(w.label)}${w.date ? ` from ${e(w.date)}` : ""} wasn't used, because ${w.code === "same-date-conflict" ? "two values on that date disagree" : w.code === "future-dated-chart-fact" ? "its date is in the future" : "it's too old"}.</li>`);
  return `<h2><span>Answers loaded for ${e(patient.name)}</span><span class="tag tag-teal">${e(patient.id)}</span></h2>
    <p class="hint">These are ${from}${when ? `, saved ${e(when)}` : ""}. Nothing in Health Core was changed.${source.staffChanged ? ` Staff changed ${source.staffChanged} of the patient's answers, and the staff version is used.` : ""}</p>
    ${file ? `<div class="alert alert-warn">These came from ${e(file.from || "a file")} and aren't saved in Health Core. Go over them with the patient before you give them the plan.${file.notes.length ? `<ul>${file.notes.map((n) => `<li>${e(n)}</li>`).join("")}</ul>` : ""}</div>` : ""}
    ${!file && source.patient && !source.submitted ? '<div class="alert alert-warn">The patient saved these answers but hasn\'t submitted the questionnaire yet, so some may be missing.</div>' : ""}
    ${urgent.length ? `<div class="alert alert-danger"><strong>Check these first</strong><ul>${urgent.map((x) => `<li>${e(x)}</li>`).join("")}</ul></div>` : ""}
    <div class="alert alert-warn"><strong>Add these before you build the plan</strong><ul>
      <li>On the labs tab: tick their conditions, and enter medicines and labs. Those don't come over with the answers.</li>
      ${missing.length ? `<li>Not in Health Core: ${missing.join(", ")}. The daily amounts need ${missing.length > 1 ? "them" : "it"}.</li>` : ""}${stale.join("")}</ul>
      <label for="answers-life-stage">Life stage (it sets the nutrient goals)</label>
      <select id="answers-life-stage" style="max-width:320px;">${STAGES.map(([v, t]) => `<option value="${v}"${v === patient.sex ? " selected" : ""}>${t}</option>`).join("")}</select></div>
    ${fold("Answers with no matching question or choice here", check.map(row))}
    ${fold("Answers shown as the closest choice", close.map(row))}
    <p class="hint">The patient's questionnaire doesn't ask about a goal in their own words, yesterday's food, energy, blood sugar dips, sleep, activity, or other supplements (Q94 to Q124). You can ask those below. The plan also builds without them.</p>`;
}

export function mountAnswersLoader({ loadPatient, getState, evaluateSafety, showTab, doc = document, win = window, clientFactory = createEncounterCloudClient }) {
  const card = doc.getElementById("answers-review-card");
  let busy = false;

  async function load(patientId, listed, say = () => {}, chosen = null) {
    if (busy) return false;
    const now = getState().patient;
    if (now && !win.confirm(`Load ${listed?.legalFirstName || "this patient"}'s answers? What's on the page for ${now.name} will be cleared.`)) return false;
    if (chosen && !win.confirm(`Load this file's answers for ${[listed?.legalFirstName, listed?.legalLastName].filter(Boolean).join(" ")} (${patientId})? The file has no name on it, so make sure it's theirs.`)) return false;
    busy = true;
    say("Loading the saved answers…");
    try {
      if (chosen && chosen.size > 300000) throw new Error("That file is too large to be a questionnaire answers file, so nothing was loaded.");
      const file = chosen ? answersFromFile(await chosen.text()) : null;
      const client = await clientFactory();
      if (!client) throw new Error("CrewHQ isn't connected to Health Core right now.");
      const body = await client.patientNutritionIntelligence(patientId);
      const read = { ...studioPatient(file ? withFileAnswers(body, file) : body, patientId, listed), file };
      loadPatient(read.patient);
      const state = getState();
      state.route = "health_core";
      state.intakeProvenance = file ? `Loaded from ${file.from || "a file"}` : `Loaded from Health Core (${read.source.patient ? "patient" : "staff"} answers${read.source.savedAt ? `, ${new Date(read.source.savedAt).toLocaleDateString()}` : ""})`;
      for (const flag of read.redFlags) { const box = doc.querySelector(`#red-flag-group input[value="${flag}"]`); if (box) box.checked = true; }
      evaluateSafety();
      card.innerHTML = renderAnswersReview(read);
      card.hidden = false;
      doc.getElementById("answers-life-stage").addEventListener("change", (event) => { if (getState().patient?.id === read.patient.id) getState().patient.sex = event.target.value; });
      say("");
      showTab("tab-questionnaire");
      card.scrollIntoView?.({ behavior: "smooth", block: "start" });
      return true;
    } catch (error) {
      say(loadProblem(error), true);
      return false;
    } finally { busy = false; }
  }
  return { load, hide() { card.hidden = true; card.innerHTML = ""; } };
}
