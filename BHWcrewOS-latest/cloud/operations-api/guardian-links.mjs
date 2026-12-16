import crypto from "node:crypto";
import { apiError, cleanText } from "./schema.mjs";
import { ageAt, normalizePatientEmail, normalizePatientPhone } from "./patient-identity.mjs";

// Parent / guardian (proxy) access to a child's My BHW record.
// Staff link a verified adult to one child in Crew HQ. Nothing links on its
// own, and every link stays off until the organization proxy switch
// (PATIENT_PORTAL_PROXY_ENABLED) is on. Children under 13 get the full parent
// view; teens 13 to 17 get the limited view ("teen-limited"), where Health Core
// leaves out care a teen can keep private. Health Core decides the view from
// the child's age, so a full link narrows on the 13th birthday by itself.
export const GUARDIAN_LINK_SCHEMA_VERSION = "bhw.patient-guardian-link.v1";
export const GUARDIAN_LINK_STATUSES = Object.freeze(["not-invited", "approved", "invited", "active", "paused", "revoked"]);
export const GUARDIAN_RELATIONSHIPS = Object.freeze(["parent", "legal-guardian", "authorized-caregiver"]);
export const GUARDIAN_FULL_ACCESS_MAX_AGE = 12;
export const GUARDIAN_ACCESS_LEVELS = Object.freeze(["full", "teen-limited"]);
const STAFF_SETTABLE = new Set(["not-invited", "approved", "invited", "paused", "revoked"]);
const CHANNELS = new Set(["email", "sms"]);

function isoDateTime(value) {
  const parsed = new Date(value || "");
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : "";
}

function notFuture(value, now) {
  const parsed = new Date(value || "");
  return Number.isFinite(parsed.getTime()) && parsed.getTime() <= now.getTime() ? parsed.toISOString() : "";
}

function validDate(value) {
  const text = cleanText(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const parsed = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : "";
}

function sameReference(left, right) {
  const a = Buffer.from(cleanText(left, 128));
  const b = Buffer.from(cleanText(right, 128));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function eighteenthBirthday(dateOfBirth) {
  const dob = validDate(dateOfBirth);
  if (!dob) return "";
  const [year, month, day] = dob.split("-").map(Number);
  const birthday = new Date(Date.UTC(year + 18, month - 1, day));
  return birthday.toISOString();
}

export function assertGuardianLinkId(value) {
  const id = cleanText(value, 40);
  if (!/^GL-[a-f0-9]{12}$/.test(id)) throw apiError(400, "validation_error", "guardian link id is invalid");
  return id;
}

export function newGuardianLinkId(randomUUID = crypto.randomUUID) {
  return `GL-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export function guardianContact(channel, input = {}) {
  if (channel === "email") return normalizePatientEmail(input.guardianEmail);
  if (channel === "sms") return normalizePatientPhone(input.guardianPhone);
  return "";
}

export function maskGuardianContact(channel, contact) {
  if (!contact) return "";
  if (channel === "sms") return `phone ending ${contact.slice(-4)}`;
  const [local, domain] = contact.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

// Staff write path. `verifiedContactReference` is the HMAC of the guardian's
// exact email or phone, computed by the repository from what staff typed.
export function sanitizeGuardianLink(input = {}, {
  child,
  existing = {},
  actor = {},
  linkId,
  verifiedContactReference = "",
  contactHint = "",
  now = new Date(),
} = {}) {
  if (!child?.bhwPatientId) throw apiError(404, "patient_not_found", "child was not found in the protected registry");
  const clock = now instanceof Date ? now : new Date(now);
  const nowIso = clock.toISOString();
  const actorId = cleanText(actor.id || actor.staffId || actor.sub, 180);
  const status = cleanText(input.linkStatus || existing.linkStatus || "not-invited", 40).toLowerCase();
  if (!STAFF_SETTABLE.has(status) && !(status === "active" && existing.linkStatus === "active")) {
    throw apiError(400, "validation_error", "parent access status is not supported");
  }
  const guardianName = cleanText(input.guardianName ?? existing.guardianName, 160);
  const relationship = cleanText(input.relationship ?? existing.relationship, 40).toLowerCase();
  if (relationship && !GUARDIAN_RELATIONSHIPS.includes(relationship)) {
    throw apiError(400, "validation_error", "relationship must be parent, legal guardian or authorized caregiver");
  }
  const paperworkReference = cleanText(input.paperworkReference ?? existing.paperworkReference, 500);
  const guardianDateOfBirth = validDate(input.guardianDateOfBirth ?? existing.guardianDateOfBirth);
  const preferredChannel = cleanText(input.preferredChannel ?? existing.preferredChannel, 20).toLowerCase();
  if (preferredChannel && !CHANNELS.has(preferredChannel)) throw apiError(400, "validation_error", "preferred channel must be email or sms");
  const contactConfirmed = input.contactVerificationConfirmed === true;
  if (contactConfirmed && !verifiedContactReference) {
    throw apiError(409, "contact_verification_required", "enter the parent's own email or phone for the selected channel");
  }
  const consentStatus = cleanText(input.consentStatus ?? existing.consentStatus, 20).toLowerCase();
  const requestedConsentedAt = input.consentedAt ?? existing.consentedAt;
  const consentedAt = notFuture(requestedConsentedAt, clock);
  if (requestedConsentedAt && !consentedAt) throw apiError(400, "validation_error", "consent time must be a valid time that is not in the future");
  const consentEvidenceReference = cleanText(input.consentEvidenceReference ?? existing.consentEvidenceReference, 500);
  const endsAt = eighteenthBirthday(child.dateOfBirth);
  const childAge = ageAt(child.dateOfBirth, clock);
  const protectedStatus = ["paused", "revoked"].includes(status);

  const record = {
    schemaVersion: GUARDIAN_LINK_SCHEMA_VERSION,
    linkId,
    childBhwPatientId: child.bhwPatientId,
    guardianName,
    relationship,
    paperworkReference,
    guardianDateOfBirth,
    linkStatus: status,
    accessType: "proxy",
    accessLevel: childAge !== null && childAge > GUARDIAN_FULL_ACCESS_MAX_AGE ? "teen-limited" : "full",
    preferredChannel,
    contactVerifiedAt: contactConfirmed ? nowIso : isoDateTime(existing.contactVerifiedAt),
    contactVerifiedBy: contactConfirmed ? actorId : cleanText(existing.contactVerifiedBy, 180),
    contactVerifiedChannel: contactConfirmed ? preferredChannel : cleanText(existing.contactVerifiedChannel, 20).toLowerCase(),
    verifiedContactReference: contactConfirmed ? cleanText(verifiedContactReference, 128) : cleanText(existing.verifiedContactReference, 128),
    contactHint: contactConfirmed ? cleanText(contactHint, 120) : cleanText(existing.contactHint, 120),
    consentStatus,
    consentedAt,
    consentEvidenceReference,
    startsAt: isoDateTime(existing.startsAt) || nowIso,
    endsAt,
    portalInvitedAt: isoDateTime(existing.portalInvitedAt),
    invitedBy: cleanText(existing.invitedBy, 180),
    activatedAt: isoDateTime(existing.activatedAt),
    lastAuthenticatedAt: isoDateTime(existing.lastAuthenticatedAt),
    disabledAt: protectedStatus ? nowIso : "",
    disabledBy: protectedStatus ? actorId : "",
    disableReason: protectedStatus ? cleanText(input.disableReason || status, 240) : "",
    createdAt: isoDateTime(existing.createdAt) || nowIso,
    createdBy: cleanText(existing.createdBy, 180) || actorId,
    updatedAt: nowIso,
    updatedBy: actorId,
  };

  if (!protectedStatus && status !== "not-invited") {
    if (child.patientStatus !== "active") throw apiError(409, "patient_not_active", "only active patients can have parent access");
    if (childAge === null || childAge >= 18) throw apiError(409, "minor_only", "parent access is only for patients under 18");
    if (!guardianName || !relationship) throw apiError(409, "guardian_required", "enter the parent's name and relationship");
    if (relationship !== "parent" && !paperworkReference) throw apiError(409, "paperwork_required", "a legal guardian or caregiver needs a paperwork reference on file");
    if (!guardianDateOfBirth) throw apiError(409, "guardian_dob_required", "enter the parent's own date of birth; they confirm it at sign-in");
    if (!record.preferredChannel || !record.contactVerifiedAt || !record.contactVerifiedBy
      || !record.verifiedContactReference || record.contactVerifiedChannel !== record.preferredChannel) {
      throw apiError(409, "contact_verification_required", "verify the parent's own email or phone before approval");
    }
    if (consentStatus !== "current" || !consentedAt || !consentEvidenceReference) {
      throw apiError(409, "consent_required", "current parent access consent and its protected evidence reference are required");
    }
  }

  if (status === "invited" && !record.portalInvitedAt) {
    if (input.invitationDeliveryConfirmed !== true) {
      throw apiError(409, "invitation_confirmation_required", "confirm the invitation was delivered before marking this parent invited");
    }
    record.portalInvitedAt = nowIso;
    record.invitedBy = actorId;
  }
  return record;
}

export function evaluateGuardianLink(link = {}, child = {}, {
  verifiedChannel = "",
  identityReference = "",
  dateOfBirth = "",
  proxyEnabled = false,
  now = new Date(),
} = {}) {
  const clock = now instanceof Date ? now : new Date(now);
  if (!proxyEnabled) return { eligible: false, reason: "proxy-disabled" };
  if (link.schemaVersion !== GUARDIAN_LINK_SCHEMA_VERSION || link.accessType !== "proxy") return { eligible: false, reason: "link-schema-mismatch" };
  if (!child?.bhwPatientId || child.bhwPatientId !== link.childBhwPatientId) return { eligible: false, reason: "link-record-mismatch" };
  if (child.patientStatus !== "active") return { eligible: false, reason: "patient-not-active" };
  const age = ageAt(child.dateOfBirth, clock);
  if (age === null || age >= 18) return { eligible: false, reason: "minor-only" };
  if (!GUARDIAN_ACCESS_LEVELS.includes(link.accessLevel)) return { eligible: false, reason: "access-level-unknown" };
  if (!["invited", "active"].includes(link.linkStatus)) return { eligible: false, reason: "not-invited-or-disabled" };
  const starts = new Date(link.startsAt || "").getTime();
  const ends = new Date(link.endsAt || "").getTime();
  if (!Number.isFinite(starts) || starts > clock.getTime() || !Number.isFinite(ends) || ends <= clock.getTime()) return { eligible: false, reason: "outside-link-dates" };
  if (!GUARDIAN_RELATIONSHIPS.includes(link.relationship) || !cleanText(link.guardianName, 160)) return { eligible: false, reason: "guardian-incomplete" };
  if (link.relationship !== "parent" && !cleanText(link.paperworkReference, 500)) return { eligible: false, reason: "paperwork-missing" };
  if (!validDate(link.guardianDateOfBirth) || link.guardianDateOfBirth !== dateOfBirth) return { eligible: false, reason: "guardian-dob-mismatch" };
  if (!CHANNELS.has(verifiedChannel) || link.preferredChannel !== verifiedChannel || link.contactVerifiedChannel !== verifiedChannel) return { eligible: false, reason: "verified-channel-mismatch" };
  if (!notFuture(link.contactVerifiedAt, clock) || !cleanText(link.contactVerifiedBy, 180)
    || !sameReference(link.verifiedContactReference, identityReference)) return { eligible: false, reason: "contact-not-verified" };
  if (link.consentStatus !== "current" || !notFuture(link.consentedAt, clock) || !cleanText(link.consentEvidenceReference, 500)) return { eligible: false, reason: "consent-not-current" };
  if (!notFuture(link.portalInvitedAt, clock) || !cleanText(link.invitedBy, 180)) return { eligible: false, reason: "invitation-not-recorded" };
  return { eligible: true, reason: "eligible" };
}

export function activateGuardianLink(link = {}, now = new Date()) {
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  return {
    ...link,
    linkStatus: "active",
    activatedAt: isoDateTime(link.activatedAt) || nowIso,
    lastAuthenticatedAt: nowIso,
    updatedAt: nowIso,
    updatedBy: "care-connect",
  };
}

// What Care Connect may carry in its session for one linked child.
export function guardianProxyAuthorization(link = {}, child = {}, verifiedChannel = "") {
  return {
    schemaVersion: GUARDIAN_LINK_SCHEMA_VERSION,
    accessType: "proxy",
    accessLevel: link.accessLevel,
    linkId: link.linkId,
    bhwPatientId: link.childBhwPatientId,
    // A teen's chosen name can be private; the parent sees the legal first name.
    preferredName: cleanText((link.accessLevel === "teen-limited" ? child.legalFirstName || child.firstName : child.preferredName || child.legalFirstName) || "Child", 100),
    relationship: link.relationship,
    linkStatus: link.linkStatus,
    preferredChannel: link.preferredChannel,
    verifiedChannel,
    contactVerifiedAt: link.contactVerifiedAt,
    consentedAt: link.consentedAt,
    portalInvitedAt: link.portalInvitedAt,
    endsAt: link.endsAt,
    authorizationUpdatedAt: link.updatedAt,
  };
}

export function guardianLinkForStaff(link = null) {
  if (!link) return null;
  const { verifiedContactReference, guardianDateOfBirth, ...safe } = link;
  return { ...safe, exactContactBound: Boolean(verifiedContactReference), guardianDateOfBirthOnFile: Boolean(guardianDateOfBirth) };
}
