import crypto from "node:crypto";
import {
  insuranceValidationMessage,
  normalizeMedicareMbi,
  sanitizeCoverageRecords,
} from "../../shared/patient-coverage.mjs";
import { consentProblem, deskChange, isClosed, isMinor, isTemporary, recordView, sameIdentity } from "../../shared/front-desk-record.mjs";

const PATIENT_FIELDS = [
  "bhwPatientId", "legalFirstName", "legalLastName", "nameSuffix", "preferredName", "dateOfBirth",
  "phone", "email", "patientStatus", "primaryPayer", "memberId", "coverageStatus", "medicareMbi", "coverageRecords",
  "referralSource", "responsibleStaff", "lastVerifiedAt",
  "primaryCareProvider", "primaryCareProviderVerificationAttestation",
];
const CONSENT_FIELDS = [
  "sourceType", "signedAt", "formVersion", "evidenceReference", "status",
  "verificationAttestation",
];

function response(status, body) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function env(name) {
  return String(Netlify.env.get(name) || "");
}

function verifyCrewSession(request) {
  const token = String(request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const [payload, signature, extra] = token.split(".");
  const secret = env("SESSION_SECRET");
  if (!payload || !signature || extra || !secret) return null;
  try {
    const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
    const actualBytes = Buffer.from(signature);
    const expectedBytes = Buffer.from(expected);
    if (actualBytes.length !== expectedBytes.length || !crypto.timingSafeEqual(actualBytes, expectedBytes)) return null;
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!session.exp || Date.now() > Number(session.exp)) return null;
    return session;
  } catch {
    return null;
  }
}

function safeApiBase(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:") return "";
    return url.origin + url.pathname.replace(/\/$/, "");
  } catch {
    return "";
  }
}

function cloudToken(session) {
  const secret = env("CREWHQ_CLOUD_TOKEN_SECRET");
  if (!secret) throw Object.assign(new Error("CrewHQ cloud access is not configured"), { status: 503 });
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    sub: `crew:${session.staffId || "server"}`,
    staffId: session.staffId || "server",
    name: session.name || "CrewOS staff",
    role: session.role || "staff",
    access: session.access || "",
    iss: "bhw-crewhq",
    aud: "bhw-rcm-cloud",
    iat: now,
    exp: now + 300,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function operationsToken(session) {
  const secret = env("CREWOS_OPERATIONS_TOKEN_SECRET");
  if (!secret) throw Object.assign(new Error("CrewHQ patient portal access is not configured"), { status: 503 });
  const now = Math.floor(Date.now() / 1000);
  const role = String(session.role || session.healthRole || session.access || "staff").trim().toLowerCase().replace(/\s+/g, "-");
  const claims = {
    sub: `crew:${session.staffId || "server"}`,
    staffId: session.staffId || "server",
    name: session.name || "CrewOS staff",
    role,
    iss: "bhw-crewhq",
    aud: "bhw-operations-cloud",
    iat: now,
    exp: now + 300,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function careToken(session) {
  const secret = env("CREWHQ_CARE_TOKEN_SECRET");
  if (!secret) throw Object.assign(new Error("CrewHQ care access is not configured"), { status: 503 });
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    sub: `crew:${session.staffId || "server"}`,
    staffId: session.staffId || "server",
    name: session.name || "CrewOS staff",
    role: session.role || "staff",
    iss: "bhw-crewhq",
    aud: "bhw-care-cloud",
    iat: now,
    exp: now + 300,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

async function cloudRequest(path, session, { method = "GET", body } = {}) {
  const base = safeApiBase(env("RCM_CLOUD_API_URL"));
  if (!base) throw Object.assign(new Error("Patient Registry cloud access is not configured"), { status: 503 });
  const cloudResponse = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${cloudToken(session)}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await cloudResponse.json().catch(() => ({}));
  if (!cloudResponse.ok) {
    throw Object.assign(new Error(result.error || `Patient Registry returned ${cloudResponse.status}`), { status: cloudResponse.status });
  }
  return result;
}

async function operationsRequest(path, session, { method = "GET", body } = {}) {
  const base = safeApiBase(env("OPERATIONS_CLOUD_API_URL"));
  if (!base) throw Object.assign(new Error("Patient portal pilot access is not configured"), { status: 503 });
  const operationsResponse = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${operationsToken(session)}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await operationsResponse.json().catch(() => ({}));
  if (!operationsResponse.ok) {
    throw Object.assign(new Error(result.message || result.error || `Patient portal access returned ${operationsResponse.status}`), { status: operationsResponse.status });
  }
  return result;
}

async function careRequest(path, session) {
  const base = safeApiBase(env("BHW_MEDICATION_API_URL") || "https://bhw-medication-api-343692256275.us-east4.run.app");
  if (!base) throw Object.assign(new Error("Patient communication history is not configured"), { status: 503 });
  let careResponse;
  try {
    careResponse = await fetch(`${base}${path}`, {
      headers: { Authorization: `Bearer ${careToken(session)}` },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw Object.assign(new Error("Patient communication history is unavailable"), { status: 502 });
  }
  const result = await careResponse.json().catch(() => ({}));
  if (!careResponse.ok) {
    throw Object.assign(new Error(result.error || `Patient communication history returned ${careResponse.status}`), { status: careResponse.status });
  }
  return result;
}

const GUARDIAN_LINK_FIELDS = [
  "linkStatus", "guardianName", "relationship", "paperworkReference", "guardianDateOfBirth",
  "preferredChannel", "guardianEmail", "guardianPhone", "contactVerificationConfirmed",
  "consentStatus", "consentedAt", "consentEvidenceReference", "invitationDeliveryConfirmed", "disableReason",
];

function patientId(value) {
  const id = String(value || "").trim().toUpperCase();
  if (!/^BHW\d{4}$/.test(id) || id === "BHW0000") {
    throw Object.assign(new Error("A verified BHW Patient ID is required"), { status: 400 });
  }
  return id;
}

// A new person's temporary number, until BHW gives them their own.
const TEMPORARY_ID = /^TMP-\d{8}-\d{4}$/;
const registryId = (value) => TEMPORARY_ID.test(String(value || "").trim().toUpperCase()) ? String(value).trim().toUpperCase() : patientId(value);

function billingToolkitPatientId(value) {
  const id = String(value || "").trim().toUpperCase();
  if (!/^BHW\d{4}$/.test(id)) throw Object.assign(new Error("A BHW Patient ID is required"), { status: 400 });
  return id;
}

export function validateHealthCoreDraftReceipt(value = {}) {
  const receipt = {
    handoffId: String(value.handoffId || "").trim().slice(0, 100),
    bhwPatientId: billingToolkitPatientId(value.bhwPatientId),
    noteId: String(value.noteId || "").trim().slice(0, 100),
    revision: Number(value.revision),
    contentHash: String(value.contentHash || "").trim().toLowerCase(),
    savedAt: String(value.savedAt || "").trim(),
  };
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$/.test(receipt.handoffId)
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$/.test(receipt.noteId)
    || !Number.isInteger(receipt.revision) || receipt.revision < 1
    || !/^[a-f0-9]{64}$/.test(receipt.contentHash)
    || !Number.isFinite(Date.parse(receipt.savedAt))) {
    throw Object.assign(new Error("A verified Health Core encounter-note draft receipt is required"), { status: 400 });
  }
  return receipt;
}

export function providerReviewRequestId(receipt) {
  return `billing-note-${crypto.createHash("sha256")
    .update([receipt.bhwPatientId, receipt.noteId, receipt.revision, receipt.contentHash].join("\u001f"))
    .digest("hex")
    .slice(0, 40)}`;
}

function syntheticProviderAssignment() {
  return {
    crewStaffId: env("SYNTHETIC_BILLING_TOOLKIT_PROVIDER_STAFF_ID").trim(),
    name: env("SYNTHETIC_BILLING_TOOLKIT_PROVIDER_NAME").trim(),
    verificationStatus: "verified",
  };
}

async function providerAssignmentFor(receipt, session) {
  if (receipt.bhwPatientId === "BHW0000") {
    const provider = syntheticProviderAssignment();
    if (!provider.crewStaffId || !provider.name) {
      throw Object.assign(new Error("Synthetic Billing Toolkit provider assignment is not configured"), { status: 503 });
    }
    return provider;
  }
  throw Object.assign(new Error("Real-patient Billing Toolkit routing is not activated"), { status: 403 });
}

async function createProviderReviewAlert(receipt, provider, session) {
  const requestId = providerReviewRequestId(receipt);
  const sourceReference = `health-core:${receipt.noteId}:r${receipt.revision}`;
  let requestRecord;
  try {
    const existing = await operationsRequest(`/v1/patient-requests/${encodeURIComponent(requestId)}`, session);
    requestRecord = existing.request || existing.patientRequest;
  } catch (error) {
    if (Number(error.status) !== 404) throw error;
  }
  if (!requestRecord) {
    const created = await operationsRequest("/v1/patient-requests", session, {
      method: "POST",
      body: {
        id: requestId,
        bhwPatientId: receipt.bhwPatientId,
        requestType: "clinical_review",
        source: "billing-toolkit-health-core",
        sourceReference,
        summary: "Health Core encounter-note draft is ready for the assigned PCP to review.",
        priority: "routine",
        notificationMode: "none",
      },
    });
    requestRecord = created.request || created.patientRequest;
  }
  if (!requestRecord?.id || requestRecord.bhwPatientId !== receipt.bhwPatientId
    || requestRecord.sourceReference !== sourceReference) {
    throw Object.assign(new Error("Provider review request could not be verified after creation"), { status: 502 });
  }
  await operationsRequest(`/v1/patient-requests/${encodeURIComponent(requestRecord.id)}/team-notes`, session, {
    method: "POST",
    body: {
      content: `Health Core encounter-note draft revision ${receipt.revision} is ready for PCP review. Open Health Core Clinical Documentation; no clinical content is copied into CrewHQ.`,
      mentions: [{ staffId: provider.crewStaffId, name: provider.name }],
      idempotencyKey: `billing-toolkit-provider-review:${requestId}`,
    },
  });
  return { requestId: requestRecord.id, providerStaffId: provider.crewStaffId, providerName: provider.name };
}

/* ---- Front Desk: one person's record, shown and updated a part at a time ---------- */

// BHW0000 is the practice record. The registry doesn't hold it, so nothing is stored.
const PRACTICE = Object.freeze({
  bhwPatientId: "BHW0000", legalFirstName: "Synthetic", legalLastName: "QA", dateOfBirth: "1980-01-01", patientStatus: "active", updatedAt: "practice", lastVerifiedAt: "",
  phone: "410-555-0100", email: "", coverageRecords: [{ coverageOrder: "primary", payerName: "Practice Health Plan", insuranceType: "commercial", memberId: "PRACTICE1", coverageStatus: "needs-review" }],
});
// Who the operations service lets record myBHW consent. It checks this again itself.
const PORTAL_CONSENT_ROLES = new Set(["admin", "executive", "operations-manager", "provider", "physician", "pmhnp", "crnp", "care-manager"]);
const operationsRole = (session) => String(session.role || session.healthRole || session.access || "staff").trim().toLowerCase().replace(/\s+/g, "-");
const DESK_STOPS = {
  gone: "This patient isn't in the Patient Registry now. Look them up again.",
  other: "This number now belongs to a record with a different name or birth date. Nothing was saved. Look the patient up again.",
  changed: "This record changed after you opened it. Nothing was saved. Close this part and open it again to see the latest.",
};
const deskStop = (why, status = 409) => { throw Object.assign(new Error(DESK_STOPS[why]), { status }); };

async function deskPatient(body, session) {
  const id = registryId(body.bhwPatientId);
  const { patients } = await cloudRequest("/v1/patients", session);
  const all = Array.isArray(patients) ? patients : [], patient = all.find((row) => row.bhwPatientId === id);
  if (!patient) deskStop("gone", 404);
  if (!sameIdentity(patient, body.identity)) deskStop("other");
  const others = all.filter((row) => row !== patient && !isClosed(row) && sameIdentity(row, body.identity)).map((row) => row.bhwPatientId);
  return { patient, others };
}

const recordingView = ({ consent, eligible } = {}) => ({ current: eligible === true, status: consent?.status || "", signedAt: consent?.signedAt || "", sourceType: consent?.sourceType || "", formVersion: consent?.formVersion || "", evidenceReference: consent?.evidenceReference || "", verifiedAt: consent?.verifiedAt || "" });
const portalView = ({ access } = {}) => ({ current: access?.consentStatus === "current" && Boolean(access.consentedAt && access.consentEvidenceReference), status: access?.consentStatus || "", signedAt: access?.consentedAt || "", evidenceReference: access?.consentEvidenceReference || "" });

async function deskRecord(body, session) {
  const canPortalConsent = PORTAL_CONSENT_ROLES.has(operationsRole(session));
  if (body.bhwPatientId === "BHW0000") return { record: recordView(PRACTICE), consents: { recording: recordingView(), portal: portalView() }, others: [], canPortalConsent, practice: true };
  const { patient, others } = await deskPatient(body, session);
  let consents = {};
  if (!isTemporary(patient.bhwPatientId)) {
    const load = async (read, view) => { try { return view(await read()); } catch { return { failed: true }; } };
    const [recording, portal] = await Promise.all([
      load(() => cloudRequest(`/v1/patients/${patient.bhwPatientId}/recording-consent`, session), recordingView),
      load(() => operationsRequest(`/v1/patient-portal-access/${patient.bhwPatientId}`, session), portalView),
    ]);
    consents = { recording, portal };
  }
  return { record: recordView(patient), consents, others, canPortalConsent, practice: false };
}

async function deskSave(body, session) {
  if (body.bhwPatientId === "BHW0000") return { record: recordView({ ...PRACTICE, ...deskChange(PRACTICE, body.section, body.values) }), practice: true };
  const { patient } = await deskPatient(body, session);
  if (String(body.expectedUpdatedAt || "") !== String(patient.updatedAt || "")) deskStop("changed");
  const change = deskChange(patient, body.section, body.values);
  // The registry refuses this save if someone else saves the record in the same moment.
  const saved = await cloudRequest(`/v1/patients/${patient.bhwPatientId}`, session, { method: "PUT", body: { ...change, bhwPatientId: patient.bhwPatientId, expectedUpdatedAt: patient.updatedAt } });
  const kept = saved.patient || {};
  // Read again for the saved time. If only that read fails, the change is still saved.
  const { patient: current } = await deskPatient(body, session).catch(() => ({ patient: { ...patient, ...kept, updatedAt: "" } }));
  if (Object.keys(change).some((field) => typeof change[field] === "string" && String(kept[field] ?? "") !== change[field] && field !== "payerId")) {
    throw Object.assign(new Error("The registry didn't keep part of this change. Open the record again and check it."), { status: 502 });
  }
  return { record: recordView(current), practice: false };
}

async function deskConsent(body, session) {
  const input = body.consent && typeof body.consent === "object" ? body.consent : {}, withdraw = input.status === "revoked";
  if (!["recording", "portal"].includes(body.kind) || (withdraw && body.kind !== "recording")) throw Object.assign(new Error("Choose which consent to record."), { status: 400 });
  const problem = withdraw ? "" : consentProblem(input);
  if (problem) throw Object.assign(new Error(problem), { status: 400 });
  const signed = { evidenceReference: String(input.evidenceReference || "").trim().slice(0, 500), signedAt: withdraw ? "" : new Date(input.signedAt).toISOString() };
  if (body.bhwPatientId === "BHW0000") return { consent: withdraw ? { current: false, status: "revoked" } : { ...signed, current: true, status: "current", sourceType: input.sourceType }, practice: true };
  const { patient } = await deskPatient(body, session), id = patientId(patient.bhwPatientId);
  if (isClosed(patient)) throw Object.assign(new Error("This record is closed. Review its status in the Patient Registry first."), { status: 409 });
  if (body.kind === "recording") {
    const consent = withdraw ? { status: "revoked" } : { ...signed, sourceType: input.sourceType, formVersion: String(input.formVersion || "").trim() || "recording-ai-consent-v1", status: "current", verificationAttestation: true };
    return { consent: recordingView(await cloudRequest(`/v1/patients/${id}/recording-consent`, session, { method: "PUT", body: consent })), practice: false };
  }
  if (isMinor(patient.dateOfBirth)) throw Object.assign(new Error("For a patient under 18, set up parent access in the Patient Registry."), { status: 409 });
  // Only the consent changes. Sign-in status, contact and the reason for a pause stay as they are.
  const { access } = await operationsRequest(`/v1/patient-portal-access/${id}`, session);
  return { consent: portalView(await operationsRequest(`/v1/patient-portal-access/${id}`, session, { method: "PUT", body: { consentStatus: "current", consentedAt: signed.signedAt, consentEvidenceReference: signed.evidenceReference, ...(access?.disableReason ? { disableReason: access.disableReason } : {}) } })), practice: false };
}

function pick(source, fields) {
  return Object.fromEntries(fields.filter((field) => source?.[field] !== undefined).map((field) => [field, source[field]]));
}

export default async (request) => {
  if (request.method !== "POST") return response(405, { ok: false, error: "POST only" });
  const session = verifyCrewSession(request);
  if (!session) return response(401, { ok: false, error: "Signed out — sign in to CrewOS again." });

  let body;
  try {
    body = await request.json();
  } catch {
    return response(400, { ok: false, error: "Bad JSON" });
  }

  try {
    switch (body.action) {
      case "list":
        return response(200, await cloudRequest("/v1/patients", session));
      case "desk-record":
        return response(200, await deskRecord(body, session));
      case "desk-save":
        return response(200, await deskSave(body, session));
      case "desk-consent":
        return response(200, await deskConsent(body, session));
      case "content-assignments": {
        const id = patientId(body.bhwPatientId);
        const limit = Math.min(100, Math.max(1, Number.parseInt(body.limit, 10) || 100));
        return response(200, await careRequest(`/v1/staff/content-assignments?patientId=${encodeURIComponent(id)}&limit=${limit}`, session));
      }
      case "save-patient": {
        const patient = pick(body.patient, PATIENT_FIELDS);
        patient.bhwPatientId = registryId(patient.bhwPatientId);
        const expectedUpdatedAt = String(body.expectedUpdatedAt || "").trim().slice(0, 40);
        try {
          if (patient.medicareMbi !== undefined) patient.medicareMbi = normalizeMedicareMbi(patient.medicareMbi);
          if (patient.coverageRecords !== undefined) patient.coverageRecords = sanitizeCoverageRecords(patient.coverageRecords);
          const insuranceError = insuranceValidationMessage(patient);
          if (insuranceError) throw new Error(insuranceError);
        } catch (error) {
          error.status = 400;
          throw error;
        }
        return response(200, await cloudRequest(`/v1/patients/${encodeURIComponent(patient.bhwPatientId)}`, session, {
          method: "PUT",
          body: { ...patient, ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) },
        }));
      }
      // The Cloud API links the number only when it is unused, or already holds the same
      // legal name and birth date.
      case "link-number": {
        const temporaryPatientId = String(body.temporaryPatientId || "").trim().toUpperCase();
        if (!TEMPORARY_ID.test(temporaryPatientId)) return response(400, { ok: false, error: "Choose a patient with a temporary number first." });
        return response(200, await cloudRequest(`/v1/prospective-patients/${temporaryPatientId}/promote`, session, { method: "POST", body: { bhwPatientId: patientId(body.bhwPatientId) } }));
      }
      case "notify-billing-toolkit-provider": {
        const receipt = validateHealthCoreDraftReceipt(body.receipt);
        const provider = await providerAssignmentFor(receipt, session);
        const notification = await createProviderReviewAlert(receipt, provider, session);
        return response(200, {
          ok: true,
          receipt: { handoffId: receipt.handoffId, noteId: receipt.noteId, revision: receipt.revision, contentHash: receipt.contentHash, savedAt: receipt.savedAt },
          notification: { ...notification, status: "created", channel: "crewhq-provider-mention" },
        });
      }
      case "recording-consent": {
        const id = patientId(body.bhwPatientId);
        return response(200, await cloudRequest(`/v1/patients/${encodeURIComponent(id)}/recording-consent`, session));
      }
      case "save-recording-consent": {
        const id = patientId(body.bhwPatientId);
        const consent = pick(body.consent, CONSENT_FIELDS);
        return response(200, await cloudRequest(`/v1/patients/${encodeURIComponent(id)}/recording-consent`, session, { method: "PUT", body: consent }));
      }
      case "portal-access": {
        const id = patientId(body.bhwPatientId);
        return response(200, await operationsRequest(`/v1/patient-portal-access/${encodeURIComponent(id)}`, session));
      }
      case "save-portal-access": {
        const id = patientId(body.bhwPatientId);
        const access = body.access && typeof body.access === "object" && !Array.isArray(body.access) ? body.access : {};
        return response(200, await operationsRequest(`/v1/patient-portal-access/${encodeURIComponent(id)}`, session, { method: "PUT", body: access }));
      }
      case "upload-verification-evidence": {
        const id = patientId(body.bhwPatientId);
        const supplied = body.evidence && typeof body.evidence === "object" && !Array.isArray(body.evidence) ? body.evidence : {};
        const evidence = {
          bhwPatientId: id,
          purpose: String(supplied.purpose || "").trim(),
          contentType: String(supplied.contentType || "").trim(),
          byteLength: Number(supplied.byteLength),
          contentBase64: String(supplied.contentBase64 || ""),
        };
        return response(200, await operationsRequest("/v1/verification-evidence", session, { method: "POST", body: evidence }));
      }
      case "guardian-links": {
        const id = patientId(body.bhwPatientId);
        return response(200, await operationsRequest(`/v1/patient-guardian-links/${encodeURIComponent(id)}`, session));
      }
      case "save-guardian-link": {
        const id = patientId(body.bhwPatientId);
        const link = pick(body.link, GUARDIAN_LINK_FIELDS);
        const linkId = String(body.linkId || "").trim();
        if (linkId && !/^GL-[a-f0-9]{12}$/.test(linkId)) return response(400, { ok: false, error: "Parent access link id is invalid" });
        const path = `/v1/patient-guardian-links/${encodeURIComponent(id)}${linkId ? `/${encodeURIComponent(linkId)}` : ""}`;
        return response(linkId ? 200 : 201, await operationsRequest(path, session, { method: linkId ? "PUT" : "POST", body: link }));
      }
      default:
        return response(400, { ok: false, error: "Unknown Patient Registry action" });
    }
  } catch (error) {
    return response(error.status || 500, { ok: false, error: error.message || "Patient Registry request failed" });
  }
};
