// Nutrition questionnaire invitations (Health Core issue #242, test stage).
//
// The page never holds the Paubox key. It asks this module, through the
// session-gated nutrition-invite function, to:
//   create  -> mint an opaque token, record a bounded invite record, and either
//              send a no-PHI Paubox notice or return the payload as a dry run
//   revoke  -> mark the invite revoked so later checks fail closed
//   status  -> read the bounded record
//   check   -> server-to-server lookup for mybhw.com (shared secret, fails closed)
//
// BHW0000 stays a test patient: a real send goes only to addresses listed in
// NUTRITION_INVITE_TEST_RECIPIENTS.
//
// A real patient that staff pick (BHW####) can be invited only when
// NUTRITION_INVITE_REAL_PATIENTS_ENABLED is "true". The email address then comes
// from the Patient Registry on the server, never from the page, and the patient's
// mybhw.com access has to be approved, invited or active with current consent,
// so the link can open after they sign in.
const crypto = require("crypto");

const TEST_PATIENT_ID = "BHW0000";
const REAL_PATIENT_PATTERN = /^BHW\d{4}$/;
const OPENABLE_PORTAL_STATUSES = new Set(["approved", "invited", "active"]);
const DEFAULT_PAUBOX_URL = "https://api.paubox.com/v1/email/messages";
const PORTAL_BASE = "https://mybhw.com/patient";
const ALLOWED_HOURS = new Set([24, 72, 168]);
const OFFICE_PHONE = "443.762.5343";
const EMAIL_PATTERN = /^[^\s@<>"',;]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;

class InviteError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function envFlag(env, name) {
  return String(env[name] || "").trim().toLowerCase() === "true";
}

function testRecipients(env) {
  return new Set(String(env.NUTRITION_INVITE_TEST_RECIPIENTS || "")
    .split(",").map((value) => value.trim().toLowerCase()).filter(Boolean));
}

function tokenKey(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function cleanToken(value) {
  const token = String(value || "").trim();
  return /^[A-Za-z0-9_-]{40,64}$/.test(token) ? token : "";
}

function formatExpiry(date) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

// Generic clinic notice: no name, no condition, no form type, no patient ID.
function buildPaubox({ recipient, portalUrl, expiresAt, from, inviteId }) {
  const expiry = formatExpiry(expiresAt);
  const text = [
    "Hi,",
    "",
    "Your BHW care team has something ready for you to fill out.",
    "",
    `Open it here: ${portalUrl}`,
    "",
    `The link works until ${expiry}. You'll confirm who you are before anything opens.`,
    "",
    `Questions? Call us at ${OFFICE_PHONE}.`,
    "",
    "BHW Medical Group",
  ].join("\n");
  const html = [
    "<p>Hi,</p>",
    "<p>Your BHW care team has something ready for you to fill out.</p>",
    `<p><a href="${portalUrl}">Open it here</a></p>`,
    `<p>The link works until ${expiry}. You'll confirm who you are before anything opens.</p>`,
    `<p>Questions? Call us at ${OFFICE_PHONE}.</p>`,
    "<p>BHW Medical Group</p>",
  ].join("");
  return {
    data: {
      message: {
        recipients: [recipient],
        headers: { subject: "A message from your BHW care team", from },
        content: { "text/plain": text, "text/html": html },
        allowNonTLS: false,
        externalId: inviteId,
      },
    },
  };
}

function publicRecord(record) {
  if (!record) return null;
  const expired = record.status !== "revoked" && Date.now() > Date.parse(record.expiresAt);
  return {
    inviteId: record.inviteId,
    patientId: record.patientId,
    status: expired ? "expired" : record.status,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    sentAt: record.sentAt || null,
    revokedAt: record.revokedAt || null,
    deliveredVia: record.deliveredVia,
  };
}

async function postPaubox(env, payload, inviteId, fetchImpl) {
  const response = await fetchImpl(env.PAUBOX_API_URL || DEFAULT_PAUBOX_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.PAUBOX_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": inviteId,
    },
    body: JSON.stringify(payload),
  });
  let body = {};
  try { body = await response.json(); } catch { /* empty body */ }
  if (!response.ok) throw new InviteError(502, `Paubox did not accept the message (HTTP ${response.status}).`);
  return body.sourceTrackingId || null;
}

// Looks the patient up in the Patient Registry and checks their mybhw.com access.
// Returns the address on file; refuses when the link couldn't open for them.
async function realPatientRecipient(patientId, lookupPatient) {
  if (typeof lookupPatient !== "function") throw new InviteError(503, "The Patient Registry lookup isn't available, so nothing was sent.");
  let found;
  try {
    found = await lookupPatient(patientId);
  } catch (error) {
    if (error instanceof InviteError) throw error;
    throw new InviteError(502, "The Patient Registry didn't answer, so nothing was sent.");
  }
  if (!found || !found.patient) throw new InviteError(404, "That patient isn't in the Patient Registry.");
  const email = String(found.patient.email || "").trim();
  if (!EMAIL_PATTERN.test(email)) throw new InviteError(400, "There's no usable email for this patient in the Patient Registry. Add it there first.");
  const access = found.access || {};
  const status = String(access.portalAccessStatus || "not-invited");
  if (!OPENABLE_PORTAL_STATUSES.has(status) || access.consentStatus !== "current") {
    throw new InviteError(409, "This patient's mybhw.com access isn't turned on yet, so the link couldn't open for them. Set it up in the Patient Registry first.");
  }
  if (access.preferredChannel && access.preferredChannel !== "email") {
    throw new InviteError(409, "This patient's mybhw.com sign-in is set to text, not email. Change it in the Patient Registry to email them.");
  }
  return email;
}

async function createInvite({ session, input, env, store, fetchImpl, lookupPatient, now = () => new Date() }) {
  const patientId = String(input.patientId || "").trim().toUpperCase();
  const isTestPatient = patientId === TEST_PATIENT_ID;
  if (!isTestPatient) {
    if (!REAL_PATIENT_PATTERN.test(patientId)) throw new InviteError(400, "Pick a patient with a BHW#### ID.");
    if (!envFlag(env, "NUTRITION_INVITE_REAL_PATIENTS_ENABLED")) {
      throw new InviteError(403, "Invites to real patients are switched off (NUTRITION_INVITE_REAL_PATIENTS_ENABLED). Nothing was sent.");
    }
  }
  const hours = Number(input.hours);
  if (!ALLOWED_HOURS.has(hours)) throw new InviteError(400, "Choose a link length of 24 hours, 72 hours, or 7 days.");
  const recipient = isTestPatient
    ? String(input.recipient || "").trim()
    : await realPatientRecipient(patientId, lookupPatient);
  if (!EMAIL_PATTERN.test(recipient)) throw new InviteError(400, "The recipient email doesn't look right.");

  const wantsSend = input.send === true;
  const sendEnabled = envFlag(env, "NUTRITION_INVITE_SEND_ENABLED");
  const configured = Boolean(env.PAUBOX_API_KEY && env.PAUBOX_FROM);
  const allowedRecipient = !isTestPatient || testRecipients(env).has(recipient.toLowerCase());
  let dryRunReason = "";
  if (!wantsSend) dryRunReason = "Preview only. Nothing was sent.";
  else if (!sendEnabled) dryRunReason = "Sending is switched off (NUTRITION_INVITE_SEND_ENABLED). Nothing was sent.";
  else if (!configured) dryRunReason = "Paubox isn't set up on the server yet (PAUBOX_API_KEY, PAUBOX_FROM). Nothing was sent.";
  else if (!allowedRecipient) dryRunReason = "That address isn't on the test recipient list (NUTRITION_INVITE_TEST_RECIPIENTS). Nothing was sent.";
  else if (!isTestPatient && String(input.confirmRecipient || "").trim().toLowerCase() !== recipient.toLowerCase()) {
    dryRunReason = "Preview the email first, then send to the address it shows. Nothing was sent.";
  }

  const created = now();
  const expiresAt = new Date(created.getTime() + hours * 3600 * 1000);
  const token = crypto.randomBytes(32).toString("base64url");
  const inviteId = `ni_${crypto.randomBytes(9).toString("base64url")}`;
  const portalUrl = `${PORTAL_BASE}?invite=${token}`;
  const payload = buildPaubox({ recipient, portalUrl, expiresAt, from: env.PAUBOX_FROM || "sender@your-verified-domain", inviteId });

  // Bounded operational record only: no name, no email, no answers.
  const record = {
    inviteId,
    patientId,
    kind: "nutrition-questionnaire-v1.4",
    status: dryRunReason ? "preview" : "assigned",
    createdAt: created.toISOString(),
    expiresAt: expiresAt.toISOString(),
    createdBy: session.staffId || null,
    deliveredVia: dryRunReason ? "none" : "paubox",
  };
  // Write the binding before any email leaves, so a sent link always resolves.
  await store.setJSON(tokenKey(token), record);

  if (dryRunReason) {
    return { sent: false, reason: dryRunReason, recipient, portalUrl, invite: publicRecord(record), pauboxPayload: payload };
  }

  let trackingId;
  try {
    trackingId = await postPaubox(env, payload, inviteId, fetchImpl);
  } catch (error) {
    record.status = "send_failed";
    await store.setJSON(tokenKey(token), record);
    throw error;
  }
  record.status = "sent";
  record.sentAt = new Date().toISOString();
  record.pauboxTrackingId = trackingId;
  await store.setJSON(tokenKey(token), record);
  return { sent: true, recipient, portalUrl, invite: publicRecord(record), pauboxTrackingId: trackingId };
}

async function revokeInvite({ input, store, session }) {
  const token = cleanToken(input.token);
  if (!token) throw new InviteError(400, "Missing invite token.");
  const record = await store.get(tokenKey(token), { type: "json" });
  if (!record) throw new InviteError(404, "No invite matches that link.");
  if (input.patientId && input.patientId !== record.patientId) throw new InviteError(403, "That invite belongs to a different patient.");
  record.status = "revoked";
  record.revokedAt = new Date().toISOString();
  record.revokedBy = session.staffId || null;
  await store.setJSON(tokenKey(token), record);
  return { invite: publicRecord(record) };
}

async function inviteStatus({ input, store }) {
  const token = cleanToken(input.token);
  if (!token) throw new InviteError(400, "Missing invite token.");
  const record = await store.get(tokenKey(token), { type: "json" });
  if (!record) throw new InviteError(404, "No invite matches that link.");
  return { invite: publicRecord(record) };
}

// For mybhw.com: answers only whether the link is usable and for which patient
// ID. Preview, revoked, expired, failed and unknown links come back unusable.
async function checkInvite({ input, store }) {
  const token = cleanToken(input.token);
  const record = token ? await store.get(tokenKey(token), { type: "json" }) : null;
  const view = publicRecord(record);
  const usable = Boolean(view && ["sent", "in_progress"].includes(view.status));
  return usable
    ? { usable: true, patientId: view.patientId, expiresAt: view.expiresAt, kind: record.kind }
    : { usable: false };
}

module.exports = {
  TEST_PATIENT_ID, DEFAULT_PAUBOX_URL, InviteError,
  buildPaubox, createInvite, revokeInvite, inviteStatus, checkInvite, tokenKey,
};
