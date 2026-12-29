// The part of a Patient Registry record that Front Desk shows and updates. Pure rules,
// used by the page and by netlify/functions/patient-registry.mjs. Nothing is stored
// here: every change goes back through the registry's own save.
import {
  COVERAGE_ORDERS, INSURANCE_TYPES, coverageSlotsForPatient, hasCoverageIdentity, insuranceEditorLimitMessage, insuranceReviewFlags,
  insuranceValidationMessage, isMedicareType, isValidMedicareMbi, medicareMbiForPatient, normalizeCoverageRecord, normalizeMedicareMbi,
} from "./patient-coverage.mjs";

const stop = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const text = (value, max = 200) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const key = (value) => text(value, 400).toLowerCase().replace(/[^a-z0-9]/g, "");
const CLOSED = new Set(["deceased", "archived", "converted"]);
export const ADDRESS_FIELDS = ["address1", "address2", "city", "state", "postalCode"];
export const PLAN_FIELDS = ["payerName", "insuranceType", "planName", "memberId", "groupNumber"];
export const isTemporary = (id) => /^TMP-/.test(String(id || ""));
export const isClosed = (record) => CLOSED.has(text(record?.patientStatus).toLowerCase());

/* Some BHW numbers have been shared by two people, so the number alone never picks the
 * record: the name and birth date on screen must be the ones saved under it now. */
export function sameIdentity(patient, identity = {}) {
  const same = (a, b) => Boolean(key(a)) && key(a) === key(b);
  return same(patient?.legalFirstName, identity.first) && same(patient?.legalLastName, identity.last) && same(patient?.dateOfBirth, identity.dob);
}

export const addressLine = (record = {}) => {
  const place = [record.city, [record.state, record.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [record.address1, record.address2, place].map((part) => text(part)).filter(Boolean).join(", ");
};

/* Only what the page shows. The rest of the record stays on the server. */
export function recordView(patient = {}) {
  const slots = coverageSlotsForPatient(patient);
  const pcp = patient.primaryCareProvider || {};
  return {
    bhwPatientId: patient.bhwPatientId, legalFirstName: patient.legalFirstName || "", legalLastName: patient.legalLastName || "",
    dateOfBirth: patient.dateOfBirth || "", patientStatus: patient.patientStatus || "", updatedAt: patient.updatedAt || "", lastVerifiedAt: patient.lastVerifiedAt || "",
    phone: patient.phone || "", email: patient.email || "", gender: patient.gender || "",
    ...Object.fromEntries(ADDRESS_FIELDS.map((field) => [field, patient[field] || ""])), address: addressLine(patient) || text(patient.address, 500),
    medicareMbi: medicareMbiForPatient(patient),
    plans: Object.fromEntries(COVERAGE_ORDERS.map((order) => [order, { ...Object.fromEntries(PLAN_FIELDS.map((field) => [field, slots[order][field]])), status: slots[order].coverageStatus, onFile: hasCoverageIdentity(slots[order]) }])),
    flags: insuranceReviewFlags(patient), limit: insuranceEditorLimitMessage(patient),
    provider: { name: text([pcp.name, pcp.credential].filter(Boolean).join(", ")), verified: pcp.verificationStatus === "verified" },
  };
}

/* ---- changes: each one returns only the registry fields it touches ------------ */

function contactChange(values = {}) {
  const change = {};
  if (values.phone !== undefined) {
    const digits = text(values.phone, 40).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
    if (digits && digits.length !== 10) stop("Enter the phone number with its area code, 10 digits.");
    change.phone = digits ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}` : "";
  }
  if (values.email !== undefined) {
    const email = text(values.email).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) stop("Check the email address.");
    change.email = email;
  }
  if (ADDRESS_FIELDS.some((field) => values[field] !== undefined)) {
    for (const field of ADDRESS_FIELDS) change[field] = text(values[field]);
    change.state = change.state.toUpperCase();
    if (ADDRESS_FIELDS.some((field) => change[field])) {
      if (!change.address1 || !change.city) stop("Enter the street and the city.");
      if (!/^[A-Z]{2}$/.test(change.state)) stop("Enter the state as two letters, like MD.");
      if (!/^\d{5}(-?\d{4})?$/.test(change.postalCode)) stop("Enter a 5-digit ZIP code.");
    }
    change.address = addressLine(change);
  }
  return change;
}

function medicareNumber(value) {
  const mbi = normalizeMedicareMbi(value);
  if (mbi && !isValidMedicareMbi(mbi)) stop("That isn't a Medicare number. It has 11 letters and numbers, from the red, white and blue card.");
  return mbi;
}

function insuranceChange(patient, values = {}, now) {
  const limit = insuranceEditorLimitMessage(patient);
  if (limit) stop(`${limit} Update this one in the Patient Registry.`, 409);
  const confirmed = values.confirmed === true, slots = coverageSlotsForPatient(patient);
  const mbi = values.medicareMbi === undefined ? medicareMbiForPatient(patient) : medicareNumber(values.medicareMbi);
  const raw = (order) => (Array.isArray(patient.coverageRecords) ? patient.coverageRecords : []).find((record) => normalizeCoverageRecord(record).coverageOrder === order) || slots[order];
  const coverageRecords = [];
  for (const order of COVERAGE_ORDERS) {
    const old = slots[order], sent = values.plans?.[order];
    const next = sent ? Object.fromEntries(PLAN_FIELDS.map((field) => [field, text(sent[field] ?? old[field])])) : Object.fromEntries(PLAN_FIELDS.map((field) => [field, old[field]]));
    if (!["payerName", "planName", "memberId", "groupNumber"].some((field) => next[field]) && (sent || !hasCoverageIdentity(old))) continue;
    if (!next.payerName && sent) stop(`Enter the insurance name for the ${order === "other" ? "third" : order} plan.`);
    if (!INSURANCE_TYPES.includes(next.insuranceType)) stop("Choose the kind of plan from the list.");
    const changed = PLAN_FIELDS.some((field) => next[field] !== text(old[field]));
    const newPlan = changed && key(next.payerName) !== key(old.payerName);
    // A different insurer starts clean: the old plan's dates, payer ID and last check aren't its own.
    const record = newPlan ? { coverageOrder: order, ...next } : { ...raw(order), coverageOrder: order, ...(changed ? { ...next, payer: next.payerName, policyGroup: next.groupNumber, lastCheckedAt: "" } : {}) };
    const type = normalizeCoverageRecord(record, order).insuranceType;
    // Typed in is not verified. Staff compare it with the card, or the insurance check confirms it.
    const status = confirmed && old.coverageStatus !== "inactive" ? "verified" : changed ? "needs-review" : old.coverageStatus;
    coverageRecords.push({ ...record, insuranceType: type, coverageStatus: status, status, medicareMbi: isMedicareType(type) ? mbi : "" });
  }
  const primary = coverageRecords.find((record) => record.coverageOrder === "primary");
  if (!primary && coverageRecords.length) stop("Enter the plan that pays first as the primary plan.");
  const problem = insuranceValidationMessage({ medicareMbi: mbi, coverageRecords });
  if (problem) stop(problem);
  return {
    medicareMbi: mbi, coverageRecords, primaryPayer: primary?.payerName || "", payerName: primary?.payerName || "", payerId: primary?.payerId || "", insurancePlanName: primary?.planName || "",
    memberId: primary?.memberId || "", policyGroup: primary?.groupNumber || "", coverageStatus: primary?.coverageStatus || "unknown", ...(confirmed && primary ? { lastVerifiedAt: now.toISOString() } : {}),
  };
}

/* What an insurer's answer can add. Insurance itself is saved with the check. */
function insurerChange(patient, values = {}) {
  const change = values.address ? contactChange(values.address) : {};
  if (values.gender) {
    if (!["Female", "Male"].includes(values.gender)) stop("That sex on record isn't one the registry can take from an insurer.");
    change.gender = values.gender;
  }
  if (values.medicareMbi) {
    if (medicareMbiForPatient(patient)) stop("A Medicare number is already on file. Compare it with the card, then change it under Insurance.", 409);
    change.medicareMbi = medicareNumber(values.medicareMbi);
  }
  return change;
}

export function deskChange(patient, section, values, now = new Date()) {
  if (isClosed(patient)) stop("This record is closed. Review its status in the Patient Registry first.", 409);
  const change = section === "contact" ? contactChange(values) : section === "insurance" ? insuranceChange(patient, values, now) : section === "insurer" ? insurerChange(patient, values) : stop("Choose what to update.");
  if (!Object.keys(change).length) stop("There's nothing to save yet.");
  return change;
}

/* ---- consents ------------------------------------------------------------------ */

// A consent on file points to a signed form that someone can open. The registry takes
// any words here, so words that point nowhere are stopped before they reach it.
const POINTS_NOWHERE = /^(yes|y|ok|okay|on ?file|in ?(the )?chart|chart|charm|see chart|verbal|verbally|told me|said yes|signed|paper|form|consent|done|none|na|n\/a|unknown|tbd|pending|x+|[\W_]+)$/i;
export function consentProblem({ signedAt, evidenceReference, verificationAttestation } = {}, now = new Date()) {
  const signed = new Date(signedAt || ""), where = text(evidenceReference, 500);
  if (!signedAt || !Number.isFinite(signed.getTime())) return "Enter the date and time on the signed form.";
  if (signed > now) return "The signed date is in the future. Check the form.";
  if (where.length < 4 || POINTS_NOWHERE.test(where)) return "Enter where the signed form is kept, like its document number in the chart.";
  return verificationAttestation === true ? "" : "Open the signed form first, then tick the box.";
}

/* ---- what the page shows for each part ------------------------------------------ */

const usDay = (value) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || ""); return m ? `${m[2]}/${m[3]}/${m[1]}` : ""; };
const localDay = (value) => { const date = new Date(value || ""); return Number.isFinite(date.getTime()) ? date.toLocaleDateString("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }) : ""; };
const planText = (plan) => [plan.payerName || plan.planName, plan.memberId ? `ID ${plan.memberId}` : "no member ID"].filter(Boolean).join(", ");
export const isMinor = (dob, now = new Date()) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob || ""); return Boolean(m) && new Date(Date.UTC(Number(m[1]) + 18, m[2] - 1, m[3])) > now; };

/* tone: "good" on file, "check" needs someone, "quiet" nothing to do here */
export function recordRows(record, consents = {}, now = new Date()) {
  const plans = COVERAGE_ORDERS.map((order) => ({ order, ...record.plans[order] })).filter((plan) => plan.onFile), unverified = plans.filter((plan) => plan.status !== "verified");
  const insurance = !plans.length ? { lines: ["No insurance on file"], badge: "Missing", tone: "check" }
    : { lines: plans.map((plan) => `${plan.order === "primary" ? "" : plan.order === "secondary" ? "Second: " : "Third: "}${planText(plan)}`),
      ...(record.flags.length || unverified.length ? { badge: unverified.length ? "Not verified" : "Details missing", tone: "check" } : { badge: "Verified", tone: "good" }) };
  const missing = [!record.phone && "phone", !record.address && "address"].filter(Boolean);
  const contact = { lines: [[record.phone || "No phone", record.email || "No email"].join(", "), record.address || "No address"], ...(missing.length ? { badge: missing.length > 1 ? "Phone, address missing" : `${missing[0] === "phone" ? "Phone" : "Address"} missing`, tone: "check" } : { badge: "On file", tone: "good" }) };
  let consent;
  if (isTemporary(record.bhwPatientId)) consent = { lines: ["Can be added once they have a BHW number"], badge: "Later", tone: "quiet" };
  else {
    const state = { recording: consentState(consents.recording), portal: isMinor(record.dateOfBirth, now) ? { word: "parent access is set in the Patient Registry", tone: "quiet" } : consentState(consents.portal) };
    const open = Object.values(state).filter((item) => item.tone === "check").length, failed = Object.values(state).some((item) => item.failed);
    consent = { lines: [`Visit recording: ${state.recording.word}`, `myBHW: ${state.portal.word}`], ...(failed ? { badge: "Didn't load", tone: "quiet" } : open ? { badge: `${open} not on file`, tone: "check" } : { badge: "On file", tone: "good" }) };
  }
  return [{ id: "insurance", title: "Insurance", ...insurance }, { id: "contact", title: "Contact", ...contact }, { id: "consents", title: "Consents", ...consent }];
}

export function consentState(consent) {
  if (!consent || consent.failed) return { word: "didn't load", tone: "quiet", failed: true };
  if (consent.current) return { word: `signed ${localDay(consent.signedAt)}`, tone: "good" };
  return consent.status === "revoked" ? { word: "withdrawn", tone: "check" } : { word: "not on file", tone: "check" };
}

/* What the insurer sent that the record lacks, or has differently. */
export function insurerSuggestions(record, found) {
  if (!record || !found) return [];
  const rows = [], address = found.address && addressLine(found.address);
  const place = (value) => key(value).replace(/(\d{5})\d{4}$/, "$1");
  if (address && place(address) !== place(record.address)) rows.push({ id: "address", label: "Address", value: address, now: record.address, tick: !record.address });
  if (found.gender && !record.gender) rows.push({ id: "gender", label: "Sex on the plan", value: found.gender, now: "", tick: true });
  if (found.medicareMbi && !record.medicareMbi) rows.push({ id: "medicareMbi", label: "Medicare number", value: found.medicareMbi, now: "", tick: true });
  return rows;
}
export { usDay };
