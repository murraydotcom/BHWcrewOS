// netlify/functions/insurance-check.js — one press: which plan is active?
//
// POST { patientId, dos?, askMedicaid?, discovered? }  (signed-in CrewHQ staff only)
//   Checks Medicare and the other plans on file, then any plan those answers
//   name (a Medicare Advantage plan, for example). Returns one plain decision and
//   saves the check, with a PDF, to the patient's insurance history.
//   askMedicaid also asks Maryland Medicaid when it isn't on file: one more paid check,
//   and another when Medicaid names a managed care plan. Staff tick it; it is never on by itself.
//   discovered: the plans from a new person's insurance discovery that staff ticked as
//   theirs, by their place in the saved search. Each is asked like a plan on file, so the
//   same rules decide what is active, who pays first and what waits for a person.
//
// Each plan asked is one paid Stedi check; a press stops at MAX_CHECKS.
// The Medicare part is the existing stedi.js check, so the Medicare tracker and
// AWV dates in Care Management keep updating. The Cloud API writes a check that
// matches, or fills an empty file, to the Patient Registry as it is saved. Any other
// change waits for staff, through insurance-records.js.

const https = require("https");
const { getSession, json } = require("./_lib");
const { cloudRequest, listCloudPatients } = require("./lib/cloud-patients");
const { checkCoverage, checkRecord, personConfirmed } = require("./lib/coverage-check");
const { saveCheck } = require("./lib/insurance-check-save");
const { insurerPerson } = require("./lib/insurer-person");
const { chosenPlans } = require("./lib/insurance-discovery");
const { runCheck, shapePatient, stediRequest, stediKey, STEDI_ELIGIBILITY_PATH } = require("./stedi").internals;

const CLOSED = /deceased|archived|converted/i;
const ORDER = { primary: 0, secondary: 1, tertiary: 2, other: 3 };

const MEDICAID = { payerName: "Maryland Medicaid", planName: "", memberId: "", insuranceType: "medicaid-mco", order: "" };

function coveragesOnFile(patient) {
  const records = (Array.isArray(patient.coverageRecords) ? patient.coverageRecords : [])
    .map((r) => ({ payerName: r.payerName || r.payer || "", planName: r.planName || "", memberId: r.memberId || "", insuranceType: r.insuranceType || "", order: r.coverageOrder || "" }))
    .filter((r) => r.payerName || r.planName)
    .sort((a, b) => (ORDER[a.order] ?? 4) - (ORDER[b.order] ?? 4));
  if (records.length) return records;
  const payerName = patient.primaryPayer || patient.payer || "";
  return payerName ? [{ payerName, planName: patient.insurancePlanName || "", memberId: patient.memberId || "", insuranceType: "", order: "primary" }] : [];
}

// Stedi's payer directory. A lookup by plan name only: no patient details go out.
function searchPayer(name) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: "healthcare.us.stedi.com", method: "GET",
      path: `/2024-04-01/payers/search?query=${encodeURIComponent(name)}&eligibilityCheck=EITHER&pageSize=5`,
      headers: { Authorization: stediKey() } }, (res) => {
      let out = "";
      res.on("data", (c) => (out += c));
      res.on("end", () => {
        try {
          const items = JSON.parse(out).items || [];
          resolve(items.map((i) => i.payer || i).map((p) => ({ id: p.stediId, name: p.displayName, aliases: p.names || [] })).filter((p) => p.id && p.name));
        } catch (e) { reject(e); }
      });
    });
    req.on("error", reject);
    req.setTimeout?.(5000, () => req.destroy(new Error("payer search timed out")));
    req.end();
  });
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "POST only" });
  const session = getSession(event);
  if (!session) return json(401, { error: "Sign in first" });
  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad JSON" }); }
  const id = String(body.patientId || "").trim().toUpperCase();
  // A new person is checked under the temporary number the Patient Registry gave them.
  if (!/^(?:BHW\d{4}|TMP-\d{8}-\d{4})$/.test(id)) return json(400, { error: "Choose a patient first." });
  if (id === "BHW0000") return json(409, { error: "BHW0000 is the practice record. It can't be sent to an insurer." });
  const dos = String(body.dos || "");
  if (dos && (!/^\d{4}-\d{2}-\d{2}$/.test(dos) || Number.isNaN(Date.parse(dos)) || new Date(dos).toISOString().slice(0, 10) !== dos)) return json(400, { error: "Enter a valid visit date." });
  const discovered = body.discovered === undefined ? null : Array.isArray(body.discovered) && body.discovered.length && body.discovered.length <= 3 && body.discovered.every((n) => Number.isInteger(n) && n >= 0) ? body.discovered : false;
  if (discovered === false) return json(400, { error: "Tick one to three plans." });
  if (!stediKey()) return json(503, { error: "Stedi isn't connected to CrewHQ. Tell Amaris." });

  try {
    const matches = (await listCloudPatients(session)).filter((p) => String(p.bhwPatientId || "").toUpperCase() === id);
    if (matches.length > 1) return json(409, { error: "Two records share this BHW number. Nothing was checked. Tell Amaris." });
    const raw = matches[0];
    if (!raw) return json(404, { error: "This patient isn't in the Patient Registry." });
    if (CLOSED.test(raw.patientStatus || raw.status || "")) return json(409, { error: "This record is closed. Review its status before checking insurance." });
    const patient = shapePatient(raw);
    if (!patient.first || !patient.last || !patient.dob) return json(400, { error: "Add the patient's full name and birth date first." });
    // Ask first whether this check can be kept, so a paid answer is not lost.
    if (id.startsWith("TMP-")) {
      try { await cloudRequest(`/v1/insurance-checks?bhwPatientId=${id}`, { actor: session }); }
      catch { return json(503, { error: "This check can't be saved for a new patient right now, so no insurer was asked. Try again later." }); }
    }
    const ip = event.headers?.["x-nf-client-connection-ip"] || String(event.headers?.["x-forwarded-for"] || "").split(",")[0].trim() || "";
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

    const person = { id, first: patient.first, last: patient.last, dob: patient.dob };
    const coverages = coveragesOnFile(raw), askMedicaid = body.askMedicaid === true;
    const chosen = discovered ? await chosenPlans({ patientId: id }, session, discovered) : { mbi: "", coverages: [] };
    const newMbi = !patient.mbi && chosen.mbi;
    if (newMbi) patient.mbi = newMbi;
    const asking = [...coverages, ...chosen.coverages, ...(askMedicaid ? [MEDICAID] : [])];
    let wellness = null;
    const result = await checkCoverage({
      patient: { ...person, mbi: patient.mbi, coverages: asking },
      dos, today, searchPayer,
      send: (request, timeoutMs) => stediRequest(STEDI_ELIGIBILITY_PATH, request, ip, timeoutMs),
      medicare: async (timeoutMs) => {
        const r = await runCheck(patient, ip, session, dos, timeoutMs, true);
        if (r.ok) wellness = { status: r.awvStatus, next: r.awvNext || "", last: r.awvLast || "", screenings: r.preventiveMeasureCount || 0, sentToCareManagement: Boolean(r.trackerUpdated) };
        return r.answer ? { ok: true, status: 200, data: r.answer } : { ok: false, status: r.stediStatus || 0, data: {} };
      },
    });
    if (askMedicaid && !result.checked.some((row) => row.payerId === "YSPCP")) result.notes.push("Maryland Medicaid wasn't asked. One check fits three plans.");
    if (chosen.coverages.length && asking.filter((c) => c.insuranceType !== "original-medicare").length > 3) result.notes.push("One check fits three plans beside Medicare. Look for a plan that isn't listed here and check it on its own site.");
    console.log(`[insurance-check] state=${result.state} checks=${result.checksUsed}`);
    const dateOfService = dos || today, checkedAt = new Date().toISOString();
    // Staff said this Medicare is theirs, and Medicare confirmed the name and birth date with
    // it. The number goes to the registry's own field first, so the saved check uses it.
    if (newMbi && result.checked.some((row) => row.payerId === "CMS" && row.state === "active") && result.answers.some((a) => a.payerId === "CMS" && personConfirmed(a.data, person))) {
      await cloudRequest(`/v1/patients/${id}`, { actor: session, method: "PUT", body: { bhwPatientId: id, medicareMbi: newMbi, expectedUpdatedAt: raw.updatedAt } })
        .catch((error) => { console.log(`[insurance-check] medicare number not saved status=${error.status || 0}`); result.notes.push("The Medicare number wasn't saved. Add it under Insurance on the patient record."); });
    }
    const saved = await saveCheck(checkRecord({ app: "CrewHQ Front Desk", patient: person, result, dateOfService, checkedAt, wellness }), result, session);
    return json(200, { ...result, patientId: id, dateOfService, checkedAt, wellness, saved, found: insurerPerson(result, person) });
  } catch (error) {
    if (discovered && error.status === 409) return json(409, { error: error.message });
    console.log("[insurance-check] failed");
    return json(502, { error: "The check didn't finish. Try again in a few minutes. This doesn't mean there's no coverage." });
  }
};

exports.coveragesOnFile = coveragesOnFile;
