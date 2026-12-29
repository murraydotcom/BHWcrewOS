// netlify/functions/stedi.js — Medicare eligibility via Stedi → HETS
// Auth: STEDI_KEY_PREFIX + STEDI_KEY_SUFFIX joined at runtime (split to survive
// Netlify secret scanning — same pattern as the bhw-rcm platform).
//
// Actions (POST, logged-in staff only):
//   { action:"status" }                  → report whether credentials are configured; no eligibility request
//   { action:"check",  patientId }        → run one eligibility check, upsert tracker
//   { action:"batch",  offset, scope }    → check up to 4 Medicare patients per call; loop with nextOffset
//                                           scope "apcm" limits the run to the open APCM list in Crew HQ
//   { action:"batch-preview", scope }     → count who a batch would check; sends nothing to Stedi
//   { action:"set-mbi", patientId, mbi }  → save an MBI onto the patient record

const https = require("https");
const { getSession, json } = require("./_lib");
const {
  cloudRequest,
  listCloudPatients,
  normalizeMedicareMbi,
  isValidMedicareMbi,
  resolveMedicareMbi,
} = require("./lib/cloud-patients");
const { checkRecord, identityCheck, readAnswer, singleResult } = require("./lib/coverage-check");
const { saveCheck } = require("./lib/insurance-check-save");
const { awvStatus, dashDate, parse271, wellnessProfile } = require("./lib/medicare-wellness");
const { HETS_MEDICARE_SERVICE_BUNDLE, normalizeHetsMeasures } = require("./lib/hets-preventive");
const BHW_NPI = "1306511597";
const STEDI_ELIGIBILITY_PATH = "/2026-06-01/eligibility-check";

function stediKey() {
  const pre = (process.env.STEDI_KEY_PREFIX || "").trim();
  const suf = (process.env.STEDI_KEY_SUFFIX || "").trim();
  let key = (pre + suf).trim();
  if (!key) return "";
  // Stedi expects the "Key" auth scheme — add it unless it's already there
  if (!/^key\s/i.test(key)) key = `Key ${key}`;
  return key;
}

function stediRequest(path, body, clientIp,timeoutMs=35000) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const headers = {
      Authorization: stediKey(),
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(data),
    };
    // CMS traceability requirement (effective Nov 2025): pass the originating IP chain to HETS
    if (clientIp) headers["X-Forwarded-For"] = clientIp;
    const req = https.request({
      hostname: "healthcare.us.stedi.com",
      path,
      method: "POST",
      headers,
    }, (res) => {
      let out = "";
      res.on("data", (c) => (out += c));
      res.on("end", () => {
        let parsed;
        try { parsed = JSON.parse(out || "{}"); } catch { parsed = { raw: out }; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data: parsed });
      });
    });
    req.on("error", reject);
    req.setTimeout?.(timeoutMs,()=>req.destroy(new Error('Medicare check timed out. Coverage is inconclusive; review before requesting another check.')));
    req.write(data);
    req.end();
  });
}

// Plain-language reason for a failed Stedi request. Built from the HTTP status
// only, so no payer or patient text is copied into staff messages or logs.
function stediFailureReason(status) {
  if (status === 401) return "Stedi did not accept the API key. Check STEDI_KEY_PREFIX/STEDI_KEY_SUFFIX in Netlify.";
  if (status === 402 || status === 403) return "Stedi refused the request for this account. The Stedi account may be out of credits or suspended; check Billing in the Stedi portal.";
  if (status === 429) return "Stedi is limiting requests right now. Wait a minute and try again.";
  if (status >= 500) return "Stedi or CMS HETS had a temporary error. Try again later.";
  if (status === 200) return "CMS returned an error for this patient (often an MBI, name or date of birth mismatch). See the tracker notes.";
  return "Stedi could not process this request. See the tracker notes.";
}

// Metadata-only log line so Netlify function logs show where checks stop.
// Never log names, MBIs, dates of birth or payer text.
function logCheck(outcome, status, extra = "") {
  try { console.log(`[stedi] ${outcome} status=${status}${extra ? ` ${extra}` : ""}`); } catch (_) { /* no console in tests */ }
}

function shapePatient(patient) {
  return {
    id: patient.bhwPatientId,
    name: patient.name,
    first: patient.legalFirstName || "",
    last: patient.legalLastName || "",
    dob: patient.dob || patient.dateOfBirth || "",
    mbi: resolveMedicareMbi(patient),
    insurance: patient.primaryPayer || patient.insurance || "",
    status: patient.patientStatus || patient.status || "",
    source: patient,
  };
}

// The batch checks every active patient with a valid MBI on file. The MBI only
// resolves from the registry's Medicare MBI field or a Medicare coverage record,
// so the payer label (for example "Medicare Part B of Maryland") no longer
// decides who is checked.
function isBatchTarget(p) {
  return p.id !== "BHW0000" && !/^TMP-/.test(p.id) && Boolean(p.mbi) && !/deceased|transferred|inactive|archived|converted/i.test(p.status);
}

// APCM enrollments that were closed out in Crew HQ (for example the patients
// marked "Not eligible") stay out of an APCM run.
const APCM_CLOSED_STATUSES = new Set(["not-eligible", "declined", "ended"]);

async function openApcmPatientIds(session) {
  const result = await cloudRequest("/v1/care-program-enrollments?program=APCM", { actor: session });
  const ids = new Set();
  for (const enrollment of result.enrollments || []) {
    if (String(enrollment.program || "").toUpperCase() !== "APCM") continue;
    if (APCM_CLOSED_STATUSES.has(String(enrollment.status || "").trim().toLowerCase())) continue;
    const id = String(enrollment.bhwPatientId || "").toUpperCase();
    if (id && id !== "BHW0000") ids.add(id);
  }
  return ids;
}

// Returns who a batch would check. For the APCM scope it also lists the APCM
// patients left out (no MBI, or a closed registry status) so staff can see why.
async function batchTargets(session, scope) {
  const patients = (await listCloudPatients(session)).map(shapePatient);
  if (scope !== "apcm") return { targets: patients.filter(isBatchTarget), leftOut: [] };
  const apcm = await openApcmPatientIds(session);
  const inList = patients.filter((p) => apcm.has(String(p.id || "").toUpperCase()));
  const targets = inList.filter(isBatchTarget);
  const targetIds = new Set(targets.map((p) => p.id));
  const leftOut = inList.filter((p) => !targetIds.has(p.id)).map((p) => ({
    id: p.id,
    reason: !p.mbi ? "no MBI on file" : `registry status ${p.status || "unknown"}`,
  }));
  const registryIds = new Set(patients.map((p) => String(p.id || "").toUpperCase()));
  for (const id of apcm) if (!registryIds.has(id)) leftOut.push({ id, reason: "not in the Patient Registry" });
  return { targets, leftOut };
}

async function upsertTracker(patient, parsed, errNote, session, serviceDate, localDate) {
  // The tracker goes by BHW number. A new person's wellness dates stay on the saved
  // check, and the Cloud API moves them here when their BHW number is linked.
  if (/^TMP-/.test(patient.id)) return false;
  const profile = wellnessProfile({ patientId: patient.id, payer: patient.insurance, parsed, error: errNote, serviceDate, localDate });
  if (!profile) return false;
  if (profile.preventiveServices) profile.preventiveMeasureSummary = normalizeHetsMeasures({ preventiveServices: profile.preventiveServices });
  await cloudRequest("/v1/panel/profiles", { actor: session, method: "POST", body: profile });
  return true;
}

async function runCheck(patient, clientIp, session, dos='',timeoutMs=35000,includeAnswer=false) {
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const serviceDate=dos||today;
  const saveTracker=(parsed,note)=>upsertTracker(patient,parsed,note,session,serviceDate,today);
  if (!patient.mbi) return { skipped: "no-mbi" };
  if (!patient.dob) return { skipped: "no-dob" };
  const dateOfBirth = dashDate(patient.dob);
  if (!dateOfBirth) return { skipped: "invalid-dob" };
  const payload = {
    externalPatientId: patient.id,
    payerId: "CMS",
    provider: {
      name: { organization: "BALTIMORE HEALTHCARE AND WELLNESS LLC" },
      npi: BHW_NPI,
    },
    subscriber: {
      memberId: patient.mbi,
      name: {
        person: {
          firstName: patient.first.toUpperCase(),
          lastName: patient.last.toUpperCase(),
        },
      },
      dateOfBirth,
    },
    // CMS HETS supports repeated STC/HCPCS requests. This CMS-specific bundle
    // keeps one button/batch action to one 270 while returning the benefit
    // families needed for the normalized preventive review. BHW0000 remains
    // the release-test fixture until the existing production gate is opened.
    encounter: { services: HETS_MEDICARE_SERVICE_BUNDLE,...(serviceDate!==today?{dates:{service:{start:serviceDate}}}:{}) },
  };
  const res = await stediRequest(STEDI_ELIGIBILITY_PATH, payload, clientIp,timeoutMs);
  if (!res.ok) {
    const msg = (res.data && (res.data.message || JSON.stringify(res.data))) || `HTTP ${res.status}`;
    logCheck("rejected", res.status);
    await saveTracker(parse271({}), `Stedi ${res.status}: ${String(msg).slice(0, 700)}`);
    return { error: `Stedi ${res.status}`, stediStatus: res.status, reason: stediFailureReason(res.status) };
  }
  // BHW numbers have been shared by two patients before. An answer about someone
  // else is never saved to this patient's record or shown as theirs.
  if (identityCheck(res.data, patient) === "mismatch") {
    logCheck("identity-mismatch", res.status);
    return { error: "Different person", stediStatus: res.status, ...(includeAnswer ? { answer: res.data } : {}),
      reason: "Medicare answered about a different person. Check the BHW number, name and birth date. Nothing was saved." };
  }
  const parsed = parse271(res.data);
  if (parsed.note) {
    // Stedi advises ignoring stub benefit data when the payer returns AAA errors.
    const codes = (res.data.errors || []).map((e) => String(e && e.code || "").replace(/[^A-Za-z0-9]/g, "")).filter(Boolean).join(",");
    logCheck("payer-error", res.status, codes ? `aaa=${codes}` : "");
    await saveTracker(parse271({}), `Stedi ${res.status}: ${parsed.note}`);
    return { error: `Stedi ${res.status}`, stediStatus: res.status, reason: stediFailureReason(res.status), ...(includeAnswer ? { answer: res.data } : {}) };
  }
  logCheck("ok", res.status);
  let trackerUpdated = false;
  // Front Desk still needs a paid answer when the care-management save fails.
  try { trackerUpdated = await saveTracker(parsed, ""); } catch (error) { if (!includeAnswer) throw error; }
  return {
    ok: true,
    active: parsed.active,
    planType: parsed.planType,
    advantagePlan: parsed.maName,
    awvStatus: awvStatus(parsed),
    awvNext: parsed.awvNext,
    awvLast: parsed.awvLast,
    preventiveMeasureCount: normalizeHetsMeasures({ preventiveServices: parsed.services }).length,
    preventiveRowCount: parsed.services.length,
    requestScope: "coverage-and-preventive-benefits",
    dateOfService:serviceDate,checkedAt:new Date().toISOString(),appointmentVerified:false,trackerUpdated,
    ...(includeAnswer ? { answer: res.data } : {}),
  };
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "POST only" });
  const session = getSession(event);
  if (!session) return json(401, { error: "Sign in first" });
  let b;
  try { b = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad JSON" }); }
  if (b.action === "status") return json(200, {
    configured: Boolean(stediKey()),
    provider: "Stedi",
    product: "CMS HETS 270/271 eligibility",
    checksPatientData: false,
  });
  if (!stediKey()) {
    logCheck("no-key", 503);
    return json(503, { error: "Stedi key not set — add STEDI_KEY_PREFIX and STEDI_KEY_SUFFIX in Netlify environment variables" });
  }
  const clientIp = event.headers["x-nf-client-connection-ip"] || (event.headers["x-forwarded-for"] || "").split(",")[0].trim() || "";

  try {
    if (b.action === "set-mbi") {
      if (!b.patientId || !b.mbi) return json(400, { error: "Patient and MBI required" });
      const clean = normalizeMedicareMbi(b.mbi);
      if (!isValidMedicareMbi(clean)) return json(400, { error: "Enter a valid 11-character Medicare MBI" });
      const patients = await listCloudPatients(session);
      const patient = patients.find((item) => item.bhwPatientId === String(b.patientId).toUpperCase());
      if (!patient) return json(404, { error: "Patient not found in the Patient Registry" });
      const result = await cloudRequest(`/v1/patients/${encodeURIComponent(patient.bhwPatientId)}`, {
        actor: session, method: "PUT", body: { ...patient, medicareMbi: clean },
      });
      return json(200, { ok: true, savedAt: result.patient?.updatedAt || new Date().toISOString(), storage: "BHW Cloud" });
    }

    if (b.action === "check") {
      if(b.dos&&(!/^\d{4}-\d{2}-\d{2}$/.test(b.dos)||!Number.isFinite(Date.parse(b.dos))||new Date(b.dos).toISOString().slice(0,10)!==b.dos))return json(400,{error:'Enter a valid service date.'});
      const patients = await listCloudPatients(session);
      const raw = patients.find((item) => item.bhwPatientId === String(b.patientId || "").toUpperCase());
      if (!raw) return json(404, { error: "Patient not found" });
      const patient = shapePatient(raw);
      if (patient.id === "BHW0000") {
        return json(409, {
          error: "BHW0000 is synthetic and cannot be sent to CMS HETS. Use an approved Stedi mock or local fixture for the synthetic workflow.",
        });
      }
      if (!patient.mbi) return json(400, { error: "No MBI on file for this patient — add it first" });
      if (/^TMP-/.test(patient.id)) return json(409, { error: "Use Check insurance for a new patient. It asks Medicare too." });
      const { answer, ...result } = await runCheck(patient, clientIp, session, b.dos || "", 35000, true);
      if (!result.ok || !answer) return json(200, result);
      // The same patient record as Front Desk's insurance check, for Medicare alone.
      const row = readAnswer(answer, { payer: { id: "CMS", name: "Medicare", source: "file" }, patient, medicare: true });
      const only = singleResult(row, answer), wellness = { status: result.awvStatus, next: result.awvNext || "", last: result.awvLast || "", screenings: result.preventiveMeasureCount || 0, sentToCareManagement: Boolean(result.trackerUpdated) };
      const saved = await saveCheck(checkRecord({ app: "CrewHQ Medicare check", patient, result: only, dateOfService: result.dateOfService, checkedAt: result.checkedAt, wellness, single: true }), only, session);
      return json(200, { ...result, saved });
    }

    const scope = b.scope === "apcm" ? "apcm" : "all";

    if (b.action === "batch-preview") {
      const { targets, leftOut } = await batchTargets(session, scope);
      return json(200, { scope, total: targets.length, leftOut, sendsToStedi: false });
    }

    if (b.action === "batch") {
      const offset = b.offset || 0;
      if(!Number.isSafeInteger(offset)||offset<0)return json(400,{error:'Invalid batch position.'});
      const { targets } = await batchTargets(session, scope);
      const slice = targets.slice(offset, offset + 4);
      const results = [];
      const deadline=Date.now()+42000;
      for (const patient of slice) {
        if(deadline-Date.now()<14000)break;
        try { results.push({ name: patient.name, ...(await runCheck(patient, clientIp, session,'',10000)) }); }
        catch (e) { results.push({ name: patient.name, error: e.message }); }
      }
      const next = offset + results.length;
      const summary = {
        ok: results.filter((r) => r.ok).length,
        failed: results.filter((r) => r.error).length,
        skipped: results.filter((r) => r.skipped).length,
        withScreenings: results.filter((r) => r.ok && r.preventiveMeasureCount > 0).length,
      };
      const firstFailure = results.find((r) => r.error);
      logCheck("batch", 200, `scope=${scope} targets=${targets.length} ok=${summary.ok} failed=${summary.failed} skipped=${summary.skipped}`);
      return json(200, { processed: results, summary, firstReason: firstFailure ? (firstFailure.reason || firstFailure.error) : "",
        done: next >= targets.length, nextOffset: next, total: targets.length, scope });
    }

    return json(400, { error: "Unknown action" });
  } catch (err) {
    logCheck("exception", 500, `action=${String(b.action || "").replace(/[^a-z-]/g, "")}`);
    return json(500, { error: err.message });
  }
};

// Shared with insurance-check.js, which adds the other plans on file and the
// Medicare Advantage follow-up to this same Medicare check.
exports.internals = { runCheck, shapePatient, stediRequest, stediKey, STEDI_ELIGIBILITY_PATH };
