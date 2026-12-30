// lib/coverage-check.js — "which plan is active, and who do we bill first?"
//
// The SAME file lives in murraydotcom/BHWcrewOS (Front Desk) and
// murraydotcom/bhw-rcm-platform (Insurance Discovery). Keep both copies equal.
//
// Order of work, following Stedi's guidance (plan checks before discovery):
//   1. Medicare (when a Medicare number is on file) and each other plan on file.
//   2. Any plan those answers name that was not on file. Medicare names the
//      Medicare Advantage plan this way; that plan is then asked directly.
//      A member ID the payer did not accept is retried once with name + DOB.
//   3. A plain decision: bill first, other active plans, inactive plans, next step.
//
// This file makes no network calls itself; the caller passes `send`.
// Nothing here logs patient or payer text. Source for response fields:
// https://www.stedi.com/docs/healthcare/eligibility-plan-details

const zlib = require("node:zlib");

const MAX_CHECKS = 6;
const MAX_ON_FILE = 3;
const CHECK_TIMEOUT_MS = 13000;
const TOTAL_MS = 36000; // Netlify ends a function at 60 seconds; leave time to save.

const clean = (value, max = 160) => String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
const norm = (value) => clean(value, 300).toLowerCase().replace(/[^a-z0-9]/g, "");
const isoDate = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length === 8 ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}` : "";
};

// Payer IDs already used by BHW RCM (netlify/functions/lib/payers.js there).
// `ma: true` means the same payer ID also answers for its Medicare Advantage plans.
const KNOWN_PAYERS = [
  { id: "87726", name: "UnitedHealthcare", ma: true, match: /united\s*health\s*care|^uhc\b|^united$|dual complete/i },
  { id: "61101", name: "Humana", ma: true, match: /^humana\b/i },
  { id: "60054", name: "Aetna", ma: true, match: /^aetna(?!.*better health)\b/i },
  { id: "NOQOP", name: "Kaiser Permanente Mid-Atlantic", ma: true, match: /^kaiser\b/i },
  { id: "SJXDK", name: "CareFirst Community Health Plan Maryland", match: /carefirst.*community|university of maryland health partners/i },
  { id: "GBPZQ", name: "CareFirst BCBS Maryland", match: /^(carefirst|bcbs maryland|carefirst bcbs|carefirst blue ?cross blue ?shield)( maryland| of maryland| md)?$/i },
  { id: "HGJLR", name: "Cigna", match: /^cigna( healthcare| health and life insurance company)?$/i },
  { id: "ZIJHE", name: "Maryland Physicians Care", match: /maryland physicians care|^mpc$/i },
  { id: "YSPCP", name: "Maryland Medicaid", match: /^(maryland medicaid|medicaid maryland|medicaid of maryland|medicaid|medical assistance)$/i },
  { id: "KLYNE", name: "Maryland Public Behavioral Health System", entity: "addiction", match: /public behavioral health|^pbhs$|optum maryland/i },
];

const COMMON_WORDS = new Set(["the", "of", "and", "inc", "llc", "co", "company", "corp", "health", "healthcare", "care", "plan", "plans", "insurance", "md", "maryland", "group", "services"]);
const words = (value) => clean(value, 300).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !COMMON_WORDS.has(w));

// Stedi's payer search nearly always returns something, so accept a result only
// when its name and the plan's name agree on their distinctive words.
function pickSearchedPayer(name, rows) {
  const wanted = new Set(words(name));
  if (!wanted.size) return null;
  for (const row of (Array.isArray(rows) ? rows : []).slice(0, 5)) {
    for (const label of [row.name, ...(row.aliases || [])]) {
      const got = words(label);
      if (got.length && (got.every((w) => wanted.has(w)) || [...wanted].every((w) => got.includes(w)))) {
        return { id: row.id, name: clean(row.name) };
      }
    }
  }
  return null;
}

async function resolvePayer(name, { advantage = false, searchPayer } = {}) {
  const label = clean(name);
  if (!label) return null;
  const known = KNOWN_PAYERS.find((p) => p.match.test(label) && (!advantage || p.ma));
  if (known) return { id: known.id, name: known.name, entity: known.entity || "bhw" };
  if (!searchPayer) return null;
  const query = advantage && !/medicare|advantage/i.test(label) ? `${label} Medicare Advantage` : label;
  let found = null;
  try { found = pickSearchedPayer(query, await searchPayer(query)); } catch { found = null; }
  return found ? { ...found, entity: "bhw" } : null;
}

function isOriginalMedicareName(name, insuranceType = "") {
  const type = String(insuranceType).toLowerCase();
  if (type) return type === "original-medicare";
  return /medicare|novitas|\bcms\b/i.test(name) && !/advantage|dual|complete|part\s*c|medigap|supplement|hmo|ppo|snp|healthspring/i.test(name);
}

function benefitEntries(data) {
  const entries = [];
  for (const plan of Array.isArray(data?.plans) ? data.plans : []) {
    const benefits = plan?.benefits && typeof plan.benefits === "object" ? plan.benefits : {};
    for (const [type, items] of Object.entries(benefits)) {
      if (!Array.isArray(items)) continue;
      for (const benefit of items) if (benefit && typeof benefit === "object") entries.push({ type, benefit, plan });
    }
  }
  return entries;
}

const stc = (benefit) => String(benefit?.service?.system || "STC").toUpperCase() === "STC" ? String(benefit?.service?.value || "").toUpperCase() : "";
const orgName = (entity) => clean(typeof entity?.name === "string" ? entity.name : entity?.name?.organization || "");
// Drug, dental and vision carriers are named in medical answers too. They are not
// the plan that pays an office visit.
const SIDE_BENEFITS = new Set(["35", "88", "89", "90", "91", "92", "AL", "AM", "AO"]);

function advantageEntry(entries) {
  return entries.find(({ type, benefit }) => type === "contactFollowingEntityForInformation" && ["30", "CQ"].includes(stc(benefit)) &&
    ((benefit.messages || []).some((m) => /MA\s+Bill\s+Option\s+Code/i.test(String(m))) ||
      /HEALTH_MAINTENANCE|HMO|PREFERRED_PROVIDER|PPO|POINT_OF_SERVICE|INDEMNITY/i.test(String(benefit.insuranceType || ""))) &&
    (benefit.relatedEntities || []).some((e) => e?.type === "PRIMARY_PAYER"));
}

const ERROR_TEXT = {
  41: "The payer hasn't authorized BHW's NPI for this check. Tell billing.",
  42: "The payer's system is down. Try again later.",
  71: "The birth date doesn't match the payer's record.",
  72: "The member ID wasn't accepted. Look at the card.",
  73: "The name doesn't match the payer's record.",
  75: "The payer has no member with this name and birth date.",
  79: "The payer's system could not be reached. Try again later.",
  80: "The payer's system is down. Try again later.",
};
// Codes that say something about this patient ("no such member"). The rest mean the
// payer was down or refused BHW, which is no answer to keep on a record.
const ABOUT_PATIENT = /^(58|6[4-8]|7[1-8])$/;

// Is the person in the answer the person we asked about? BHW numbers have been
// shared by two patients before, so nothing is shown as theirs until this passes.
function identityCheck(data, patient) {
  const person = data?.dependent?.name?.person || data?.dependent?.dateOfBirth ? data.dependent : data?.subscriber;
  const name = person?.name?.person || {};
  const first = norm(name.firstName), last = norm(name.lastName), dob = isoDate(person?.dateOfBirth);
  const starts = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));
  if (dob && dob !== isoDate(patient.dob)) return "mismatch";
  const firstOk = !first || starts(first, norm(patient.first)), lastOk = !last || starts(last, norm(patient.last));
  if (!firstOk && !lastOk) return "mismatch";
  return firstOk && lastOk ? "match" : "review";
}

// "match" above also passes an answer that carries no name or birth date. Before a
// patient's file can change, the payer must have sent both and both must agree.
function personConfirmed(data, patient) {
  const person = data?.dependent?.name?.person || data?.dependent?.dateOfBirth ? data.dependent : data?.subscriber;
  return Boolean(isoDate(person?.dateOfBirth) && norm(person?.name?.person?.lastName) && norm(person?.name?.person?.firstName)) && identityCheck(data, patient) === "match";
}

function planKind(name, payerName, insuranceTypes) {
  const label = `${name} ${payerName}`, types = insuranceTypes.join(" ");
  if (/medigap|medicare supplement/i.test(label)) return "supplement";
  if (/medicare|dual complete|\bd-?snp\b/i.test(label)) return "medicare-advantage";
  if (/MEDICAID/i.test(types) || /medicaid|medical assistance|community plan|community health plan|physicians care|priority partners|better health|public behavioral|healthchoice/i.test(label)) return "medicaid";
  if (/MEDICARE/i.test(types) || /advantage/i.test(label)) return "medicare-advantage";
  return "commercial";
}

// One eligibility answer (Stedi 2026-06-01 shape) → one plain row.
function readAnswer(data, { payer, patient, medicare = false }) {
  const codes = (Array.isArray(data?.errors) ? data.errors : []).map((e) => clean(e?.code, 12)).filter(Boolean);
  const base = { payer: payer.name, payerId: payer.id, source: payer.source || "file", state: "unknown", kind: medicare ? "original-medicare" : "", plan: "", memberId: "", begins: "", ends: "", namedPayers: [], reason: "" };
  if (Array.isArray(data?.errors) && data.errors.length) {
    return { ...base, state: "error", errorCode: codes[0] || "", reason: ERROR_TEXT[codes[0]] || "The payer couldn't answer. Check the details and try again." };
  }
  if (identityCheck(data, patient) === "mismatch") {
    // The other person's plan details stop here.
    return { ...base, state: "mismatch", reason: "The payer answered about a different person. Don't use it. Check the BHW number, name and birth date." };
  }
  const entries = benefitEntries(data);
  const statuses = entries.filter(({ type }) => type === "statuses");
  const main = statuses.filter(({ benefit }) => stc(benefit) === "30");
  const relevant = main.length ? main : statuses.filter(({ benefit }) => !SIDE_BENEFITS.has(stc(benefit)));
  const active = relevant.find(({ benefit }) => String(benefit.status || "").startsWith("ACTIVE"));
  const inactive = relevant.find(({ benefit }) => String(benefit.status || "").startsWith("INACTIVE"));
  let state = active ? "active" : inactive ? "inactive" : "unknown";
  if (state === "unknown" && entries.some(({ type, benefit }) => !["statuses", "cannotProcess", "exclusions", "nonCovered", "contactFollowingEntityForInformation"].includes(type) && stc(benefit) === "30")) state = "active";

  const chosen = active || inactive;
  const person = data?.dependent?.memberId ? data.dependent : data?.subscriber || {};
  const plan = clean(chosen?.benefit?.planCoverageDescription || chosen?.plan?.name || data?.plans?.[0]?.name || person.additionalInformation?.plan?.name);
  const types = statuses.map(({ benefit }) => String(benefit.insuranceType || "")).filter(Boolean);
  if (person.additionalInformation?.mbi) types.push("MEDICARE");
  const dates = chosen?.benefit?.dates?.plan || person.dates?.plan || {};
  const row = { ...base, state, plan, memberId: clean(person.memberId, 80), groupNumber: clean(person.additionalInformation?.group?.number, 80), begins: isoDate(dates.start), ends: isoDate(dates.end),
    kind: medicare ? "original-medicare" : planKind(plan, payer.name, types), nameReview: identityCheck(data, patient) === "review", personConfirmed: personConfirmed(data, patient) };
  if (state === "unknown") row.reason = "The payer answered without saying active or inactive.";

  const seen = new Set([norm(payer.name)]);
  const name = (label, role) => { const k = norm(label); if (k && !seen.has(k)) { seen.add(k); row.namedPayers.push({ name: label, role }); } };
  const ma = medicare && advantageEntry(entries);
  if (ma) {
    const entity = ma.benefit.relatedEntities.find((e) => e?.type === "PRIMARY_PAYER");
    row.advantage = orgName(entity) || "a Medicare Advantage plan";
    name(orgName(entity), "advantage");
  }
  for (const { benefit } of entries) {
    if (SIDE_BENEFITS.has(stc(benefit))) continue;
    for (const entity of Array.isArray(benefit.relatedEntities) ? benefit.relatedEntities : []) {
      if (!/PAYER|MANAGED_CARE/.test(String(entity?.type || ""))) continue;
      const label = orgName(entity);
      if (isOriginalMedicareName(label)) continue;
      name(label, entity.type === "PRIMARY_PAYER" ? "primary" : "other");
    }
  }
  return row;
}

// Maryland Medicaid itself. Most members get their care through a managed care plan
// (HealthChoice), and that plan is the one that pays an office visit.
const STATE_MEDICAID = "YSPCP";
const ORDER = { commercial: 1, "medicare-advantage": 2, "original-medicare": 2, supplement: 3, medicaid: 9 };
// What a saved check needs to compare plans later, beside the label staff read.
const planDetail = (row) => ({ payerId: row.payerId, kind: row.kind, planName: row.plan || "", groupNumber: row.groupNumber || "", begins: row.begins || "", ends: row.ends || "", personConfirmed: row.personConfirmed === true });
const label = (row) => row.kind === "original-medicare" ? "Original Medicare" : row.plan && !norm(row.plan).includes(norm(row.payer)) ? `${row.payer} (${row.plan})` : row.plan || row.payer;

// Turns the rows into one answer. The order follows ordinary payer-of-last-resort
// rules; when an employer plan and Medicare are both active, staff are told to
// confirm the order instead of being handed a guess.
function decide(rows, { onFilePrimary = "" } = {}) {
  const active = rows.filter((r) => r.state === "active");
  const medicare = active.find((r) => r.kind === "original-medicare");
  const advantage = active.find((r) => r.kind === "medicare-advantage");
  const named = medicare?.advantage || "";
  let billable = active.filter((r) => !(r === medicare && (named || advantage)));
  const carePlan = billable.find((r) => r.kind === "medicaid" && r.payerId !== STATE_MEDICAID && r.payerId !== "KLYNE");
  const throughPlan = Boolean(carePlan && billable.some((r) => r.payerId === STATE_MEDICAID));
  if (throughPlan) billable = billable.filter((r) => r.payerId !== STATE_MEDICAID);
  billable = billable.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  const inactive = rows.filter((r) => r.state === "inactive").map((r) => ({ plan: label(r), payer: r.payer, memberId: r.kind === "original-medicare" ? "" : r.memberId, ...planDetail(r) }));
  const problems = rows.filter((r) => ["error", "mismatch", "unknown", "not-checked"].includes(r.state)).map((r) => ({ plan: r.payer, payer: r.payer, reason: r.reason, answered: ABOUT_PATIENT.test(r.errorCode || "") || r.state === "unknown" }));
  const out = { state: "none", headline: "", billFirst: null, thenBill: [], inactive, problems, notes: [], nextStep: "", needsDiscovery: false };

  if (named && !advantage) {
    // Medicare is sure about the enrollment even when the plan did not confirm.
    out.state = "confirm";
    out.headline = `Medicare says this patient is in ${named}.`;
    out.billFirst = { plan: named, payer: named, memberId: "", confirmed: false };
    out.thenBill = billable.map((r) => ({ plan: label(r), payer: r.payer, memberId: r.memberId, ...planDetail(r) }));
    out.nextStep = `Ask for the ${named} card and check with that plan before the visit. Original Medicare won't pay this claim.`;
    return out;
  }
  if (billable.length) {
    const [first, ...rest] = billable;
    out.state = "active";
    out.headline = `Active: ${label(first)}`;
    out.billFirst = { plan: label(first), payer: first.payer, memberId: first.memberId, ...planDetail(first), confirmed: true };
    out.thenBill = rest.map((r) => ({ plan: label(r), payer: r.payer, memberId: r.memberId, ...planDetail(r) }));
    if (advantage) out.notes.push("This is a Medicare Advantage plan. Bill the plan, not Original Medicare.");
    if (throughPlan) out.notes.push(`Their Medicaid is through ${label(carePlan)}. Bill that plan, not Maryland Medicaid.`);
    const commercial = billable.filter((r) => r.kind === "commercial").length;
    const primaryNamed = medicare?.namedPayers.some((p) => p.role === "primary");
    if (commercial > 1 || (commercial && (medicare || advantage)) || primaryNamed) {
      out.state = "confirm";
      out.notes.push("More than one plan could be first. Ask billing to confirm the order before the claim goes out.");
    }
    if (active.some((r) => r.nameReview)) out.notes.push("The payer spells the name differently. Compare it with the card.");
    const filed = norm(onFilePrimary);
    if (filed && !filed.includes(norm(first.payer)) && !norm(first.payer).includes(filed) && !(first === medicare && isOriginalMedicareName(onFilePrimary))) {
      out.notes.push(`The file lists ${clean(onFilePrimary)} first. Look at the card.`);
    }
    out.nextStep = out.state === "confirm" ? "Send this to billing to confirm the order." : "Match the member ID to the card.";
    return out;
  }
  out.needsDiscovery = true;
  const mismatch = rows.some((r) => r.state === "mismatch");
  if (mismatch) {
    out.state = "mismatch"; out.needsDiscovery = false;
    out.headline = "Stop: the answer was for a different person.";
    out.nextStep = "Check the BHW number, name and birth date before you check again.";
  } else if (problems.length || !rows.length) {
    out.state = "unknown";
    out.headline = rows.length ? "Coverage isn't confirmed yet." : "There's no plan on file to check.";
    out.nextStep = "Ask for the insurance card. If there isn't one, search for other coverage in BHW RCM.";
  } else {
    out.headline = "No active plan found on file.";
    out.nextStep = "Ask for the insurance card. If there isn't one, search for other coverage in BHW RCM. This doesn't mean the patient is uninsured.";
  }
  return out;
}

const NPI = {
  bhw: { npi: "1306511597", name: { organization: "BALTIMORE HEALTHCARE AND WELLNESS LLC" } },
  addiction: { npi: "1114626363", name: { organization: "BHW ADDICTION MANAGEMENT" } },
};

function buildRequest(patient, payer, { memberId = "", dos = "", today = "" } = {}) {
  return {
    externalPatientId: patient.id,
    payerId: payer.id,
    provider: NPI[payer.entity] || NPI.bhw,
    subscriber: { ...(memberId ? { memberId } : {}), name: { person: { firstName: patient.first.toUpperCase(), lastName: patient.last.toUpperCase() } }, dateOfBirth: isoDate(patient.dob) },
    encounter: { services: [{ system: "STC", value: "30" }], ...(dos && dos !== today ? { dates: { service: { start: dos } } } : {}) },
  };
}

/* patient: { id, first, last, dob, mbi, coverages:[{ payerName, planName, memberId, insuranceType }] }
 * send(request, timeoutMs) → { ok, status, data }
 * medicare(timeoutMs) → same shape; optional, for callers that already have their own CMS check
 * searchPayer(name) → [{ id, name, aliases }]; optional
 * onlyPayer: ask just this plan (a plan that insurance discovery named), with
 *   onlyMemberId when discovery returned one */
async function checkCoverage({ patient, dos = "", today = "", send, medicare, searchPayer, onlyPayer = "", onlyMemberId = "" }) {
  let used = 0;
  const deadline = Date.now() + TOTAL_MS;
  const asked = new Set(), rows = [], answers = [];
  const take = () => (used < MAX_CHECKS ? (used += 1, true) : false);

  const ask = async (payer, memberId, again = false) => {
    const timeoutMs = Math.min(CHECK_TIMEOUT_MS, deadline - Date.now());
    if (timeoutMs < 3000) return { payer: payer.name, payerId: payer.id, source: payer.source, state: "not-checked", namedPayers: [], reason: "Not checked: the other plans took too long. Check again in a few minutes." };
    if (!take()) return { payer: payer.name, payerId: payer.id, source: payer.source, state: "not-checked", namedPayers: [], reason: "Not checked: this press reached its limit of paid checks." };
    let answer;
    try {
      answer = payer.id === "CMS" && medicare
        ? await medicare(timeoutMs)
        : await send(buildRequest(patient, payer, { memberId, dos, today }), timeoutMs);
    } catch { answer = { ok: false, status: 0, data: {} }; }
    if (!answer.ok) {
      const reason = answer.status === 401 ? "Stedi didn't accept the key. Tell Amaris."
        : [402, 403].includes(answer.status) ? "Stedi refused the request. The account may be out of credits."
        : "No answer came back in time. Try again in a few minutes.";
      return { payer: payer.name, payerId: payer.id, source: payer.source, state: "error", namedPayers: [], reason };
    }
    answers.push({ payer: payer.name, payerId: payer.id, note: again ? "Asked again without the member ID on file." : "", data: answer.data });
    return readAnswer(answer.data, { payer, patient, medicare: payer.id === "CMS" });
  };

  const run = async (targets) => {
    const results = await Promise.all(targets.map(async (t) => {
      if (!t.payer) return { payer: t.name, payerId: "", source: t.source, state: "not-checked", namedPayers: [], reason: "Stedi's directory has no clear match for this plan name. Check it on the plan's own site." };
      const row = await ask({ ...t.payer, source: t.source }, t.memberId);
      // A rejected member ID is often a typo or an old card. Name + DOB can still match.
      // One check stays in reserve for a plan that Medicare names.
      if (t.memberId && t.payer.id !== "CMS" && ["72", "75"].includes(row.errorCode) && used < MAX_CHECKS - 1) {
        const again = await ask({ ...t.payer, source: t.source }, "", true);
        if (again.state === "active" || again.state === "inactive") return { ...again, memberIdCorrected: true };
      }
      return row;
    }));
    rows.push(...results);
    return results;
  };

  const target = async (name, source, memberId = "", advantage = false) => {
    const payer = await resolvePayer(name, { advantage, searchPayer });
    const key = payer ? payer.id : norm(name);
    if (!key || asked.has(key)) return null;
    asked.add(key);
    return { name: clean(name), payer, source, memberId };
  };

  const first = [];
  if (onlyPayer) {
    const t = await target(onlyPayer, "named", clean(onlyMemberId, 80), /medicare|advantage|dual/i.test(onlyPayer));
    if (t) first.push(t);
  } else {
    if (patient.mbi) { asked.add("CMS"); first.push({ name: "Medicare", payer: { id: "CMS", name: "Medicare" }, source: "file", memberId: patient.mbi }); }
    let missingMbi = false;
    for (const c of patient.coverages || []) {
      const name = clean(c.payerName || c.planName);
      if (!name) continue;
      if (isOriginalMedicareName(`${name} ${clean(c.planName)}`, c.insuranceType)) { if (!patient.mbi) missingMbi = true; continue; }
      if (first.filter((t) => t.payer?.id !== "CMS").length >= MAX_ON_FILE) break;
      const t = await target(name, "file", clean(c.memberId, 80), c.insuranceType === "medicare-advantage" || /medicare|advantage|dual/i.test(`${name} ${clean(c.planName)}`));
      if (t) first.push(t);
    }
    if (missingMbi) rows.push({ payer: "Medicare", payerId: "CMS", source: "file", state: "not-checked", namedPayers: [], reason: "No Medicare number on file. Add it from the red, white and blue card, then check again." });
  }
  const firstRows = await run(first);

  // Follow the plans those answers named.
  const second = [];
  for (const row of firstRows) {
    if (!["active", "inactive"].includes(row.state)) continue;
    for (const p of row.namedPayers) {
      if (second.length >= 2) break;
      const t = await target(p.name, "named", "", p.role === "advantage");
      if (t) second.push(t);
    }
  }
  if (second.length) await run(second);

  // The plan Medicare named is the Advantage plan, whatever its own label says.
  const maName = firstRows.find((r) => r.advantage)?.advantage;
  if (maName) {
    const maPayer = await resolvePayer(maName, { advantage: true, searchPayer });
    for (const r of rows) if (maPayer && r.payerId === maPayer.id && r.kind === "commercial") r.kind = "medicare-advantage";
  }
  const primary = (patient.coverages || [])[0];
  const out = { ...decide(rows, { onFilePrimary: onlyPayer ? "" : clean(primary?.payerName) }), checksUsed: used,
    checked: rows.map((r) => ({ payer: r.payer, payerId: r.payerId, state: r.state, plan: r.plan || "", memberId: r.payerId === "CMS" ? "" : r.memberId || "", source: r.source })) };
  // The insurers' whole answers go to the patient's record and nowhere else. Not
  // enumerable, so sending or copying the result to a screen leaves them out.
  Object.defineProperty(out, "answers", { value: answers });
  return out;
}

const packAnswers = (answers) => answers?.length ? zlib.gzipSync(JSON.stringify(answers), { level: 9 }).toString("base64") : "";

// Should this check go on the patient's record? Only when an insurer answered, and
// never when one of the answers was about someone else.
function saveable(result) {
  if ((result.checked || []).some((row) => row.state === "mismatch")) return "One answer was about a different person, so nothing was saved.";
  const answered = result.billFirst || (result.thenBill || []).length || (result.inactive || []).length || (result.problems || []).some((p) => p.answered);
  return answered ? "" : "No insurer answered, so nothing was saved.";
}

// What the RCM Cloud API needs to keep a finished check. `single`: one plan was asked
// by itself, so the check can't say who pays first.
function checkRecord({ app, patient, result, dateOfService, checkedAt, wellness = null, single = false }) {
  const { state, headline, billFirst, thenBill, inactive, problems, notes, nextStep, checked } = result;
  return { ...(single ? { type: "single" } : {}), bhwPatientId: patient.id, app, identity: { first: patient.first, last: patient.last, dob: patient.dob }, dateOfService, checkedAt, wellness,
    checked: (checked || []).map((row) => ({ state: row.state })), result: { state, headline, billFirst, thenBill, inactive, problems, notes, nextStep },
    fullAnswers: packAnswers(result.answers) };
}

// One answer from a check that asked a single plan, in the same shape as a full check.
function singleResult(row, answer) {
  const result = { ...decide([row]), checked: [{ state: row.state }] };
  Object.defineProperty(result, "answers", { value: [{ payer: row.payer, payerId: row.payerId, note: "", data: answer }] });
  return result;
}

module.exports = { MAX_CHECKS, singleResult, personConfirmed, planKind, saveable, packAnswers, checkRecord, KNOWN_PAYERS, checkCoverage, decide, readAnswer, resolvePayer, pickSearchedPayer, identityCheck, isOriginalMedicareName };
