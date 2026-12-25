// netlify/functions/insurance-check.js — one press: which plan is active?
//
// POST { patientId, dos? }  (signed-in CrewHQ staff only)
//   Checks Medicare and the other plans on file, then any plan those answers
//   name (a Medicare Advantage plan, for example). Returns one plain decision and
//   saves the check, with a PDF, to the patient's insurance history.
//
// Each plan asked is one paid Stedi check; a press stops at MAX_CHECKS.
// The Medicare part is the existing stedi.js check, so the Medicare tracker and
// AWV dates in Care Management keep updating. The patient's insurance on file is
// not changed here: staff confirm a change through insurance-records.js.

const https = require("https");
const { getSession, json } = require("./_lib");
const { cloudRequest, listCloudPatients } = require("./lib/cloud-patients");
const { checkCoverage, checkRecord, saveable } = require("./lib/coverage-check");
const { runCheck, shapePatient, stediRequest, stediKey, STEDI_ELIGIBILITY_PATH } = require("./stedi").internals;

const SAVE_TIMEOUT_MS = 10000;
const CLOSED = /deceased|archived|converted/i;
const ORDER = { primary: 0, secondary: 1, tertiary: 2, other: 3 };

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

// The answer was paid for, so a failed save never hides it.
async function saveCheck(record, result, session) {
  const why = saveable(result);
  if (why) return { check: null, note: why };
  let timer;
  try {
    const saved = await Promise.race([
      cloudRequest("/v1/insurance-checks", { actor: session, method: "POST", body: record }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), SAVE_TIMEOUT_MS); }),
    ]);
    return { check: saved.check, note: "" };
  } catch (error) {
    console.log(`[insurance-check] not-saved status=${error.status || 0}`);
    // The Cloud API answers this until its version with saved checks is running.
    if (error.status === 404 && error.message === "not found") return { check: null, note: "Saving isn't turned on yet, so please write this result in the patient's chart." };
    return { check: null, note: error.status === 409 ? error.message : "Shown here, but not saved to the patient's record. Tell Amaris if this keeps happening." };
  } finally { clearTimeout(timer); }
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "POST only" });
  const session = getSession(event);
  if (!session) return json(401, { error: "Sign in first" });
  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad JSON" }); }
  const id = String(body.patientId || "").trim().toUpperCase();
  if (!/^BHW\d{4}$/.test(id)) return json(400, { error: "Choose a patient first." });
  if (id === "BHW0000") return json(409, { error: "BHW0000 is the practice record. It can't be sent to an insurer." });
  const dos = String(body.dos || "");
  if (dos && (!/^\d{4}-\d{2}-\d{2}$/.test(dos) || Number.isNaN(Date.parse(dos)) || new Date(dos).toISOString().slice(0, 10) !== dos)) return json(400, { error: "Enter a valid visit date." });
  if (!stediKey()) return json(503, { error: "Stedi isn't connected to CrewHQ. Tell Amaris." });

  try {
    const matches = (await listCloudPatients(session)).filter((p) => String(p.bhwPatientId || "").toUpperCase() === id);
    if (matches.length > 1) return json(409, { error: "Two records share this BHW number. Nothing was checked. Tell Amaris." });
    const raw = matches[0];
    if (!raw) return json(404, { error: "This patient isn't in the Patient Registry." });
    if (CLOSED.test(raw.patientStatus || raw.status || "")) return json(409, { error: "This record is closed. Review its status before checking insurance." });
    const patient = shapePatient(raw);
    if (!patient.first || !patient.last || !patient.dob) return json(400, { error: "Add the patient's full name and birth date first." });
    const ip = event.headers?.["x-nf-client-connection-ip"] || String(event.headers?.["x-forwarded-for"] || "").split(",")[0].trim() || "";
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

    const person = { id, first: patient.first, last: patient.last, dob: patient.dob };
    let wellness = null;
    const result = await checkCoverage({
      patient: { ...person, mbi: patient.mbi, coverages: coveragesOnFile(raw) },
      dos, today, searchPayer,
      send: (request, timeoutMs) => stediRequest(STEDI_ELIGIBILITY_PATH, request, ip, timeoutMs),
      medicare: async (timeoutMs) => {
        const r = await runCheck(patient, ip, session, dos, timeoutMs, true);
        if (r.ok) wellness = { status: r.awvStatus, next: r.awvNext || "", last: r.awvLast || "", screenings: r.preventiveMeasureCount || 0, sentToCareManagement: Boolean(r.trackerUpdated) };
        return r.answer ? { ok: true, status: 200, data: r.answer } : { ok: false, status: r.stediStatus || 0, data: {} };
      },
    });
    console.log(`[insurance-check] state=${result.state} checks=${result.checksUsed}`);
    const dateOfService = dos || today, checkedAt = new Date().toISOString();
    const saved = await saveCheck(checkRecord({ app: "CrewHQ Front Desk", patient: person, result, dateOfService, checkedAt, wellness }), result, session);
    return json(200, { ...result, patientId: id, dateOfService, checkedAt, wellness, saved });
  } catch {
    console.log("[insurance-check] failed");
    return json(502, { error: "The check didn't finish. Try again in a few minutes. This doesn't mean there's no coverage." });
  }
};

exports.coveragesOnFile = coveragesOnFile;
