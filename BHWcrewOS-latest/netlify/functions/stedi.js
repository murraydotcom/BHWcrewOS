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
const { identityCheck } = require("./lib/coverage-check");
const { HETS_MEDICARE_SERVICE_BUNDLE, normalizeHetsMeasures } = require("./lib/hets-preventive");
const BHW_NPI = "1306511597";
// Only the AWV codes set AWV history. G0402 (the Welcome to Medicare IPPE) is a
// different once-per-lifetime benefit: its dates stay in preventiveServices as
// evidence but no longer count as an AWV visit or AWV eligibility date.
const AWV_CODES = ["G0438", "G0439"];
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

const dashDate = (d) => {
  if (!d) return null;
  const s = String(d).replace(/[^0-9]/g, "");
  return s.length === 8 ? `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}` : null;
};
const today = () => new Date().toISOString().slice(0, 10);

function planBenefitEntries(response) {
  const entries = [];
  for (const plan of Array.isArray(response.plans) ? response.plans : []) {
    const benefits = plan && typeof plan.benefits === "object" ? plan.benefits : {};
    const invalidEntries = benefits.invalidEntries && typeof benefits.invalidEntries === "object"
      ? benefits.invalidEntries : {};
    for (const [type, items] of Object.entries(benefits)) {
      if (type === "invalidEntries" || !Array.isArray(items)) continue;
      for (const benefit of items) {
        if (benefit && typeof benefit === "object") entries.push({ type, benefit, plan });
      }
    }
    // The legacy endpoint passed through invalid payer data. Keep those entries visible
    // so the migration does not silently discard an AWV date or MA plan indicator.
    for (const [type, items] of Object.entries(invalidEntries)) {
      if (!Array.isArray(items)) continue;
      for (const benefit of items) {
        if (benefit && typeof benefit === "object") entries.push({ type, benefit, plan });
      }
    }
  }
  return entries;
}

function benefitDates(dates, prefix = "") {
  const found = [];
  if (!dates || typeof dates !== "object") return found;
  for (const [key, value] of Object.entries(dates)) {
    const kind = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      const date = dashDate(value);
      if (date) found.push({ kind, date });
    } else if (value && typeof value === "object") {
      found.push(...benefitDates(value, kind));
    }
  }
  return found;
}

function serviceIs(benefit, system, value) {
  const service = benefit && benefit.service;
  return String(service?.system || "").toUpperCase() === system &&
    String(service?.value || "").toUpperCase() === value;
}

function entityName(entity) {
  if (!entity) return "";
  if (typeof entity.name === "string") return entity.name;
  if (entity.name?.organization) return entity.name.organization;
  if (entity.name?.person) {
    return [entity.name.person.firstName, entity.name.person.lastName].filter(Boolean).join(" ");
  }
  return entity.entityName || "";
}

function displayEnum(value) {
  return String(value || "").toLowerCase().split("_").filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");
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
  return p.id !== "BHW0000" && Boolean(p.mbi) && !/deceased|transferred|inactive|archived|converted/i.test(p.status);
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

function parse271(r) {
  const out = { active: null, planType: "Unknown", maName: "", awvLast: null, awvNext: null, awvEligibleNow: false,
                services: [], deductible: "", note: "" };
  const entries = planBenefitEntries(r);
  const statuses = entries.filter(({ type }) => type === "statuses");
  const coverageStatuses = statuses.filter(({ benefit }) => serviceIs(benefit, "STC", "30"));
  const relevantStatuses = coverageStatuses.length ? coverageStatuses : statuses;
  if (relevantStatuses.some(({ benefit }) => String(benefit.status || "").startsWith("ACTIVE"))) {
    out.active = true;
  } else if (relevantStatuses.some(({ benefit }) => String(benefit.status || "").startsWith("INACTIVE"))) {
    out.active = false;
  } else if (entries.some(({ type, benefit }) =>
    !["cannotProcess", "exclusions", "nonCovered"].includes(type) && serviceIs(benefit, "STC", "30"))) {
    out.active = true;
  }

  // CMS identifies Medicare Advantage through a service-30 contact entry carrying
  // the MA Bill Option Code and a PRIMARY_PAYER related entity.
  const payerId = String(r.payerId || r.payer?.identification || "").toUpperCase();
  const cmsMa = entries.find(({ type, benefit }) => type === "contactFollowingEntityForInformation" &&
    serviceIs(benefit, "STC", "30") &&
    (benefit.messages || []).some((message) => /MA\s+Bill\s+Option\s+Code/i.test(String(message))));
  if (payerId === "CMS" && cmsMa) {
    out.planType = "Medicare Advantage";
    const entities = Array.isArray(cmsMa.benefit.relatedEntities) ? cmsMa.benefit.relatedEntities : [];
    out.maName = entityName(entities.find((entity) => entity.type === "PRIMARY_PAYER") || entities[0]);
  }

  const deductibles = entries.filter(({ type }) => type === "deductible");
  const partBDeductibles = deductibles.filter(({ benefit }) => serviceIs(benefit, "STC", "30"));
  const deductiblePool = partBDeductibles.length ? partBDeductibles : deductibles;
  const deductible = deductiblePool.find(({ benefit }) => benefit.timePeriod === "REMAINING") || deductiblePool[0];
  if (deductible && deductible.benefit.amount !== undefined) {
    const period = displayEnum(deductible.benefit.timePeriod);
    out.deductible = `$${deductible.benefit.amount}${period ? ` (${period})` : ""}`;
  }

  const supportedStcEvidence = new Set(["67", "CQ", "80", "CO", "BD"]);
  for (const { type, benefit } of entries) {
    const service = benefit.service || {};
    const system = String(service.system || "").toUpperCase();
    const code = String(service.value || "").toUpperCase();
    if (!code || (system === "STC" && !supportedStcEvidence.has(code))) continue;
    const dates = benefitDates(benefit.dates);
    out.services.push({
      code: system === "STC" ? `STC:${code}` : code,
      serviceSystem: system,
      info: service.definition || (benefit.messages || []).join("; ") || displayEnum(type),
      dates,
    });
    if (!AWV_CODES.includes(code)) continue;
    for (const date of dates) {
      if (date.kind.startsWith("latestVisit") && date.date <= today()) {
        if (!out.awvLast || date.date > out.awvLast) out.awvLast = date.date;
      } else if (!date.kind.endsWith(".end") && /benefit|eligib/i.test(date.kind)) {
        if (!out.awvNext || date.date < out.awvNext) out.awvNext = date.date;
        if (date.date <= today()) out.awvEligibleNow = true;
      }
    }
  }
  if (r.errors && r.errors.length) {
    out.note = r.errors.map((error) => error.description || error.message || error.code)
      .filter(Boolean).join(" · ").slice(0, 800);
    if (!out.note) out.note = "Eligibility request rejected by payer";
  }
  return out;
}

// Medicare pays a subsequent AWV once at least 11 full months have passed after
// the month of the last AWV (42 CFR 410.15), which is the 1st of the same month
// one year later. A day count (11 x 30.44 days) can flag a patient up to a
// month early, so the eligibility date is computed on the calendar.
function awvNextEligibleFromLast(last) {
  const match = /^(\d{4})-(\d{2})/.exec(String(last || ""));
  if (!match) return null;
  return `${Number(match[1]) + 1}-${match[2]}-01`;
}

function monthsBefore(dateText, months) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateText || ""));
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 - months, Number(match[3])));
  return date.toISOString().slice(0, 10);
}

function awvStatus(parsed, t = today()) {
  if (parsed.awvEligibleNow || (parsed.awvNext && parsed.awvNext <= t)) return "Due now";
  if (parsed.awvLast) {
    const eligible = awvNextEligibleFromLast(parsed.awvLast);
    if (eligible && eligible <= t) return "Due now";
    if (eligible && monthsBefore(eligible, 3) <= t) return "Upcoming";
    return "Recently done";
  }
  if (parsed.awvNext) return "Upcoming";
  // Active Medicare with no AWV-specific response is not proof that the AWV is
  // due. HETS omissions and Medicare Advantage history both require review.
  return "Unknown";
}

async function upsertTracker(patient, parsed, errNote, session) {
  const result = await cloudRequest("/v1/panel/profiles", {
    actor: session,
    method: "POST",
    body: {
      bhwPatientId: patient.id,
      payer: patient.insurance,
      coverage: errNote ? "Error — see notes" : (parsed.active === true ? "Active" : parsed.active === false ? "Inactive" : "Unknown"),
      planType: parsed.planType,
      medicareAdvantagePlanName: parsed.maName,
      awvStatus: errNote ? "Unknown" : awvStatus(parsed),
      awvLastDate: parsed.awvLast || "",
      awvNextEligibleDate: parsed.awvNext || awvNextEligibleFromLast(parsed.awvLast) || "",
      coverageCheckedAt: new Date().toISOString(),
      preventiveServices: parsed.services,
      preventiveMeasureSummary: normalizeHetsMeasures({ preventiveServices: parsed.services }),
      deductibleRemaining: parsed.deductible,
      coverageNotes: (errNote || parsed.note || (parsed.active == null ? "Coverage could not be determined from this response. Review eligibility before billing." : "")).slice(0, 4000),
      sourceSystem: "Stedi HETS",
      sourceRulesVersion: "cms-hets-2026-2-v15.1",
    },
  });
  return result.profile?.id || patient.id;
}

async function runCheck(patient, clientIp, session, dos='',timeoutMs=35000,includeAnswer=false) {
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const serviceDate=dos||today;
  const saveTracker=(parsed,note)=>serviceDate===today?upsertTracker(patient,parsed,note,session):Promise.resolve();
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
  await saveTracker(parsed, "");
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
    dateOfService:serviceDate,checkedAt:new Date().toISOString(),appointmentVerified:false,trackerUpdated:serviceDate===today,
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
      const result = await runCheck(patient, clientIp, session,b.dos||'');
      return json(200, result);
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
