import crypto from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
import { createOperationsApp } from "../cloud/operations-api/app.mjs";
import {
  activateGuardianLink,
  eighteenthBirthday,
  evaluateGuardianLink,
  guardianLinkForStaff,
  guardianProxyAuthorization,
  sanitizeGuardianLink,
} from "../cloud/operations-api/guardian-links.mjs";

// Synthetic family only: made-up IDs, names, contacts and dates.
const FIXED_NOW = new Date("2026-08-25T12:00:00.000Z");
const CHILD = { bhwPatientId: "BHW9101", patientStatus: "active", dateOfBirth: "2019-03-04", preferredName: "Synthetic Kid" };
const TEEN = { bhwPatientId: "BHW9102", patientStatus: "active", dateOfBirth: "2011-01-01", preferredName: "Synthetic Teen" };
const REF = "synthetic-parent-contact-reference";
const actor = { id: "synthetic-staff", role: "provider" };

function approvedInput(extra = {}) {
  return {
    linkStatus: "approved",
    guardianName: "Synthetic Parent",
    relationship: "parent",
    guardianDateOfBirth: "1985-06-07",
    preferredChannel: "email",
    contactVerificationConfirmed: true,
    consentStatus: "current",
    consentedAt: "2026-08-20T12:00:00.000Z",
    consentEvidenceReference: "synthetic-parent-consent",
    ...extra,
  };
}

function invitedLink(child = CHILD) {
  const approved = sanitizeGuardianLink(approvedInput(), { child, actor, linkId: "GL-aaaaaaaaaaaa", verifiedContactReference: REF, contactHint: "s***@example.test", now: FIXED_NOW });
  return sanitizeGuardianLink({ linkStatus: "invited", invitationDeliveryConfirmed: true }, { child, existing: approved, actor, linkId: "GL-aaaaaaaaaaaa", now: FIXED_NOW });
}

const signIn = { verifiedChannel: "email", identityReference: REF, dateOfBirth: "1985-06-07", proxyEnabled: true, now: FIXED_NOW };

test("a fully set up parent link for a child under 13 is eligible", () => {
  const link = invitedLink();
  assert.equal(link.accessType, "proxy");
  assert.equal(link.endsAt, eighteenthBirthday(CHILD.dateOfBirth));
  assert.deepEqual(evaluateGuardianLink(link, CHILD, signIn), { eligible: true, reason: "eligible" });
});

test("parent access fails closed on every missing safeguard", () => {
  const link = invitedLink();
  const reason = (overrides = {}, child = CHILD, link2 = link) => evaluateGuardianLink(link2, child, { ...signIn, ...overrides }).reason;
  assert.equal(reason({ proxyEnabled: false }), "proxy-disabled");
  assert.equal(reason({ identityReference: "someone-else" }), "contact-not-verified");
  assert.equal(reason({ verifiedChannel: "sms" }), "verified-channel-mismatch");
  assert.equal(reason({ dateOfBirth: "1990-01-01" }), "guardian-dob-mismatch");
  assert.equal(reason({}, { ...CHILD, patientStatus: "inactive" }), "patient-not-active");
  assert.equal(reason({}, { ...CHILD, bhwPatientId: "BHW9999" }), "link-record-mismatch");
  assert.equal(reason({ now: new Date("2037-03-04T00:00:00.000Z") }), "minor-only");
  assert.equal(reason({}, CHILD, { ...link, linkStatus: "revoked" }), "not-invited-or-disabled");
  assert.equal(reason({}, CHILD, { ...link, consentStatus: "revoked" }), "consent-not-current");
  assert.equal(reason({}, CHILD, { ...link, portalInvitedAt: "" }), "invitation-not-recorded");
  assert.equal(reason({}, CHILD, { ...link, relationship: "legal-guardian", paperworkReference: "" }), "paperwork-missing");
});

test("teens 13 to 17 get the limited parent view, under their legal first name", () => {
  const link = invitedLink(TEEN);
  assert.equal(link.accessLevel, "teen-limited");
  assert.equal(invitedLink().accessLevel, "full");
  assert.deepEqual(evaluateGuardianLink(link, TEEN, signIn), { eligible: true, reason: "eligible" });
  assert.equal(evaluateGuardianLink({ ...link, accessLevel: "everything" }, TEEN, signIn).reason, "access-level-unknown");
  const shown = guardianProxyAuthorization(link, { ...TEEN, legalFirstName: "Synthetic", preferredName: "Synthetic Chosen" }, "email");
  assert.equal(shown.accessLevel, "teen-limited");
  assert.equal(shown.preferredName, "Synthetic");
});

test("staff must verify the parent's own contact, consent and paperwork before approval", () => {
  assert.throws(() => sanitizeGuardianLink(approvedInput(), { child: CHILD, actor, linkId: "GL-cccccccccccc", now: FIXED_NOW }), /email or phone/);
  assert.throws(() => sanitizeGuardianLink(approvedInput({ consentStatus: "" }), { child: CHILD, actor, linkId: "GL-cccccccccccc", verifiedContactReference: REF, now: FIXED_NOW }), /consent/);
  assert.throws(() => sanitizeGuardianLink(approvedInput({ relationship: "legal-guardian" }), { child: CHILD, actor, linkId: "GL-cccccccccccc", verifiedContactReference: REF, now: FIXED_NOW }), /paperwork/);
  assert.throws(() => sanitizeGuardianLink(approvedInput({ guardianDateOfBirth: "" }), { child: CHILD, actor, linkId: "GL-cccccccccccc", verifiedContactReference: REF, now: FIXED_NOW }), /date of birth/);
  const approved = sanitizeGuardianLink(approvedInput(), { child: CHILD, actor, linkId: "GL-cccccccccccc", verifiedContactReference: REF, now: FIXED_NOW });
  assert.throws(() => sanitizeGuardianLink({ linkStatus: "invited" }, { child: CHILD, existing: approved, actor, linkId: "GL-cccccccccccc", now: FIXED_NOW }), /invitation/);
  assert.throws(() => sanitizeGuardianLink(approvedInput(), { child: { ...CHILD, dateOfBirth: "2000-01-01" }, actor, linkId: "GL-cccccccccccc", verifiedContactReference: REF, now: FIXED_NOW }), /under 18/);
});

test("staff and session views never expose the parent's contact reference or date of birth", () => {
  const link = activateGuardianLink(invitedLink(), FIXED_NOW);
  const staff = guardianLinkForStaff(link);
  assert.equal(staff.verifiedContactReference, undefined);
  assert.equal(staff.guardianDateOfBirth, undefined);
  assert.equal(staff.exactContactBound, true);
  const auth = guardianProxyAuthorization(link, CHILD, "email");
  assert.equal(auth.accessType, "proxy");
  assert.equal(auth.bhwPatientId, CHILD.bhwPatientId);
  assert.equal(auth.preferredName, "Synthetic Kid");
  assert.equal(auth.authorizationUpdatedAt, link.updatedAt);
  assert.equal(JSON.stringify(auth).includes(REF), false);
});

function crewToken(secret, role) {
  const nowSeconds = Math.floor(FIXED_NOW.getTime() / 1000);
  const claims = { sub: "crew:synthetic-staff-id", staffId: "synthetic-staff-id", name: "Synthetic Staff", role, iss: "bhw-crewhq", aud: "bhw-operations-cloud", iat: nowSeconds - 30, exp: nowSeconds + 300 };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${crypto.createHmac("sha256", secret).update(payload).digest("base64url")}`;
}

function guardianFixture(proxy = "false") {
  const calls = [];
  const repository = {
    async listGuardianLinks(id) { calls.push(["list", id]); return { patient: CHILD, links: [invitedLink()] }; },
    async saveGuardianLink(id, linkId, input) { calls.push(["save", id, linkId, input]); return invitedLink(); },
    async resolvePatientIdentity(identity, options) { calls.push(["resolve", options.proxyEnabled]); return { bhwPatientId: "", preferredName: "Synthetic", linkedRecords: [] }; },
  };
  const environment = {
    CREWOS_OPERATIONS_TOKEN_SECRET: "synthetic-crew-secret",
    CARE_CONNECT_PATIENT_IDENTITY_SECRET: "synthetic-patient-identity-secret",
    CARE_CONNECT_CLIENT_ID: "care-connect",
    PATIENT_PORTAL_PILOT_ENABLED: "true",
    PATIENT_PORTAL_PROXY_ENABLED: proxy,
  };
  return { app: createOperationsApp({ repository, environment, now: () => FIXED_NOW }), calls, environment };
}

test("CrewHQ lists and saves parent links without exposing contact references", async () => {
  const { app, calls, environment } = guardianFixture();
  const auth = `Bearer ${crewToken(environment.CREWOS_OPERATIONS_TOKEN_SECRET, "provider")}`;
  let response = await app(new Request("https://operations.example.test/v1/patient-guardian-links/BHW9101", { headers: { Authorization: auth } }));
  assert.equal(response.status, 200);
  const listed = await response.json();
  assert.equal(listed.organizationProxyEnabled, false);
  assert.equal(listed.links[0].verifiedContactReference, undefined);
  response = await app(new Request("https://operations.example.test/v1/patient-guardian-links/BHW9101", {
    method: "POST", headers: { Authorization: auth, "Content-Type": "application/json" }, body: JSON.stringify(approvedInput()),
  }));
  assert.equal(response.status, 201);
  response = await app(new Request("https://operations.example.test/v1/patient-guardian-links/BHW9101/GL-aaaaaaaaaaaa", {
    method: "PUT", headers: { Authorization: auth, "Content-Type": "application/json" }, body: JSON.stringify({ linkStatus: "paused" }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(calls.filter((call) => call[0] === "save").map((call) => call[2]), ["", "GL-aaaaaaaaaaaa"]);
  const frontDesk = `Bearer ${crewToken(environment.CREWOS_OPERATIONS_TOKEN_SECRET, "front-desk")}`;
  response = await app(new Request("https://operations.example.test/v1/patient-guardian-links/BHW9101", {
    method: "POST", headers: { Authorization: frontDesk, "Content-Type": "application/json" }, body: JSON.stringify(approvedInput()),
  }));
  assert.equal(response.status, 403);
});

test("patient sign-in passes the organization parent-access switch to the registry", async () => {
  for (const [value, expected] of [["false", false], ["true", true]]) {
    const { app, calls } = guardianFixture(value);
    const response = await app(new Request("https://operations.example.test/v1/patient-identity/resolve", {
      method: "POST",
      headers: { Authorization: "Bearer synthetic-patient-identity-secret", "Content-Type": "application/json", "X-BHW-Client-Id": "care-connect" },
      body: JSON.stringify({ verifiedEmail: "parent@example.test", dateOfBirth: "1985-06-07" }),
    }));
    assert.equal(response.status, 200);
    assert.deepEqual(calls.find((call) => call[0] === "resolve"), ["resolve", expected]);
  }
});

// Minimal in-memory stand-in for the Firestore calls the sign-in match uses.
function fakeFirestore(seed = {}) {
  const store = new Map(Object.entries(seed).map(([name, docs]) => [name, new Map(Object.entries(docs))]));
  const col = (name) => { if (!store.has(name)) store.set(name, new Map()); return store.get(name); };
  const snap = (name, id) => { const value = col(name).get(id); return { id, exists: value !== undefined, data: () => value }; };
  const docRef = (name, id) => ({ name, id, get: async () => snap(name, id) });
  const query = (name, filters = [], max = 100) => ({
    where: (field, _op, value) => query(name, [...filters, [field, value]], max),
    limit: (n) => query(name, filters, n),
    get: async () => ({ docs: [...col(name).entries()].filter(([, v]) => filters.every(([f, x]) => v?.[f] === x)).slice(0, max).map(([id]) => snap(name, id)) }),
  });
  return {
    store,
    collection: (name) => ({ doc: (id) => docRef(name, id), where: (...args) => query(name).where(...args) }),
    getAll: async (...refs) => refs.map((ref) => snap(ref.name, ref.id)),
    batch: () => {
      const ops = [];
      return {
        set: (ref, value, opts) => ops.push(() => col(ref.name).set(ref.id, opts?.merge ? { ...(col(ref.name).get(ref.id) || {}), ...value } : value)),
        create: (ref, value) => ops.push(() => col(ref.name).set(ref.id, value)),
        commit: async () => ops.forEach((op) => op()),
      };
    },
  };
}

test("a parent who is not a patient signs in and gets only their linked child", async () => {
  // The Firestore client is not needed: the repository gets the fake above.
  const stub = "data:text/javascript,export class Firestore {}";
  register(`data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, next) { return specifier === "@google-cloud/firestore" ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(specifier, context); }`)}`);
  const { FirestoreOperationsRepository } = await import("../cloud/operations-api/firestore-repository.mjs");
  const { patientIdentityReference } = await import("../cloud/operations-api/patient-identity.mjs");
  const secret = "synthetic-patient-identity-secret";
  const identity = { email: "parent@example.test", phone: "", dateOfBirth: "1985-06-07" };
  const reference = patientIdentityReference(identity, secret);
  const link = { ...invitedLink(), verifiedContactReference: reference };
  const firestore = fakeFirestore({
    patients: { BHW9101: { patient: CHILD } },
    patientGuardianLinks: { "BHW9101--GL-aaaaaaaaaaaa": link },
  });
  const repository = new FirestoreOperationsRepository({ firestore, patientIdentitySecret: secret });

  const off = await repository.resolvePatientIdentity(identity, { identityReference: reference, now: FIXED_NOW.toISOString(), proxyEnabled: false });
  assert.equal(off, null);

  const match = await repository.resolvePatientIdentity(identity, { identityReference: reference, now: FIXED_NOW.toISOString(), proxyEnabled: true });
  assert.equal(match.bhwPatientId, "");
  assert.equal(match.portalAuthorization, undefined);
  assert.equal(match.preferredName, "Synthetic");
  assert.equal(match.linkedRecords.length, 1);
  assert.equal(match.linkedRecords[0].bhwPatientId, "BHW9101");
  assert.equal(firestore.store.get("patientGuardianLinks").get("BHW9101--GL-aaaaaaaaaaaa").linkStatus, "active");
  assert.equal(match.linkedRecords[0].authorizationUpdatedAt, firestore.store.get("patientGuardianLinks").get("BHW9101--GL-aaaaaaaaaaaa").updatedAt);

  const wrongDob = await repository.resolvePatientIdentity({ ...identity, dateOfBirth: "1990-01-01" }, { identityReference: reference, now: FIXED_NOW.toISOString(), proxyEnabled: true });
  assert.equal(wrongDob, null);
});
