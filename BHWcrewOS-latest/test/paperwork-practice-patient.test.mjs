import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const page = await readFile(new URL("../bhw-paperwork.html", import.meta.url), "utf8");
const between = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)) + end.length);

// Runs the page's own Load button code with stand-in page parts.
function load(typed, patients) {
  const elements = { patientSearch: { value: typed }, patientHint: { textContent: "" }, patientPickBtn: { addEventListener: (_, run) => { elements.run = run; } } };
  const chosen = {};
  const studio = (key) => ({ then: (use) => use({ setPatient: (p) => { chosen[key] = p; }, disconnect: () => { chosen[key] = null; } }) });
  const context = vm.createContext({
    $: (id) => elements[id], state: {}, ICD10: {}, packet: () => ({ fields: ["mrn", "member", "payer"] }), payerMatch: (v) => v, fmtDate: (v) => v,
    clearMtaAnswers() {}, buildForm() {}, renderAll() {}, marylandReady: studio("maryland"), fmlaReady: studio("fmla"), disabilityReady: studio("disability"),
  });
  vm.runInContext(between("let PATIENTS = [];", "icds:[] });") + "\n" + between("function patientChoice(p)", "\n") + "\n" + between('$("patientPickBtn").addEventListener("click", ()=>{', "\n});"), context);
  vm.runInContext(`PATIENTS=${JSON.stringify(patients)}`, context);
  elements.run();
  return { chosen, hint: elements.patientHint.textContent, state: context.state };
}

const listed = [{ bhwPatientId: "BHW9998", bhwId: "BHW9998", name: "Listed Person", dob: "1970-02-03", selectable: true, icds: [] }];

test("typing BHW0000 loads the made-up practice record for FMLA and Disability", () => {
  const { chosen, hint, state } = load("bhw0000", listed);
  assert.equal(chosen.fmla.bhwPatientId, "BHW0000");
  assert.equal(chosen.disability.bhwPatientId, "BHW0000");
  assert.equal(state.fields.patient, "Synthetic QA");
  assert.match(hint, /^Loaded Synthetic QA \(BHW0000\)/);
});

test("a listed patient still loads by ID, and an unknown ID still loads nobody", () => {
  assert.equal(load("BHW9998", listed).chosen.fmla.name, "Listed Person");
  const unknown = load("BHW9997", listed);
  assert.equal(unknown.chosen.fmla, null);
  assert.match(unknown.hint, /No unique Registry match/);
});

test("the practice record is found by its exact ID, not by name", () => {
  assert.equal(load("Synthetic QA", listed).chosen.fmla, null);
});
