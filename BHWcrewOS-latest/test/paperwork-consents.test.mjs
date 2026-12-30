// Made-up people only.
import test from "node:test";
import assert from "node:assert/strict";
import { agreedRef, portalPlan } from "../shared/paperwork-portal.mjs";
import { consentLines, formsProblem, paperworkRows } from "../shared/patient-paperwork.mjs";
import { sanitizePatientPortalAccess } from "../cloud/operations-api/patient-identity.mjs";

const now = new Date("2026-12-29T20:00:00Z"), dob = "1956-02-03", patient = { bhwPatientId: "BHW9001", patientStatus: "active", dateOfBirth: dob };
const mark = (answer, date, formId = "f1") => ({ answer, date, formId }), plan = (access, m, more) => portalPlan(access, m, { dob, now, ...more });
// Saves a plan's change the way the operations service does.
const save = (access, change, at = now) => sanitizePatientPortalAccess(change, { patient, verifiedContactReference: "made-up", existing: access || {}, actor: { id: "crew:provider" }, now: at });
const invited = () => save(save(save(null, plan(null, mark("agreed", "2026-12-01")).change), { portalAccessStatus: "approved", allowlisted: true, preferredChannel: "email", contactVerificationConfirmed: true }), { portalAccessStatus: "invited", invitationDeliveryConfirmed: true });

test("an agreed portal section becomes the myBHW consent, and never an invitation", () => {
  const next = plan(null, mark("agreed", "2026-12-01")); assert.equal(next.state, "confirm");
  const access = save(null, next.change); assert.equal(access.consentStatus, "current"); assert.equal(access.consentedAt, "2026-12-01T17:00:00.000Z"); assert.equal(access.consentEvidenceReference, agreedRef("f1")); assert.equal(access.portalAccessStatus, "not-invited"); assert.equal(access.allowlisted, false);
  assert.deepEqual([plan(access, mark("agreed", "2026-12-01")).state, plan(access, mark("agreed", "2026-12-01")).change], ["on", null]); assert.equal(plan(null, null).state, "none"); assert.equal(plan(null, mark("declined", "2026-12-01")).state, "declined");
  assert.ok(Date.parse(plan(null, mark("agreed", "2026-12-29"), { now: new Date("2026-12-29T14:00:00Z") }).change.consentedAt) <= Date.parse("2026-12-29T14:00:00Z"), "a form signed this morning isn't in the future");
});

test("a later decline, or taking the form off, turns it off and pauses someone already invited", () => {
  const access = { ...invited() }; assert.equal(access.portalAccessStatus, "invited"); assert.equal(plan(access, mark("agreed", "2026-12-01")).invited, true);
  for (const next of [plan(access, mark("declined", "2026-12-05", "f2")), plan(access, mark("agreed", "2026-12-01"), { removing: "f1" })]) { assert.equal(next.state, "turn-off"); const after = save(access, next.change); assert.notEqual(after.consentStatus, "current"); assert.equal(after.portalAccessStatus, "paused"); assert.ok(after.disableReason); }
  assert.equal(plan(access, mark("declined", "2026-11-25")).state, "on", "an older decline doesn't undo a newer form"); assert.equal(plan(access, null, { removing: "other" }).change, null);
});

test("withdrawn, turned off and under 18 stay off", () => {
  const revoked = { ...save(null, plan(null, mark("agreed", "2026-12-01")).change), consentStatus: "revoked", updatedAt: "2026-12-10T15:00:00.000Z" };
  assert.equal(plan(revoked, mark("agreed", "2026-12-10")).state, "revoked"); assert.equal(plan(revoked, mark("agreed", "2026-12-11")).state, "confirm");
  assert.equal(plan({ portalAccessStatus: "revoked", updatedAt: "2026-12-01T15:00:00Z" }, mark("agreed", "2026-12-20")).state, "stopped");
  assert.equal(portalPlan(null, mark("agreed", "2026-12-01"), { dob: "2012-05-06", now }).state, "under-18"); assert.equal(portalPlan(null, mark("agreed", "2026-12-01"), { dob: "", now }).change, null);
  assert.equal(portalPlan(null, mark("agreed", "2026-12-01"), { dob: "2008-12-29", now }).state, "confirm");
});

test("the page says in plain words what is on and what waits", () => {
  const view = (ai, m) => ({ aiNotes: { marked: null, state: "off", reason: "not-found", ...ai }, portal: { marked: m } }), words = (...a) => consentLines(...a).map((line) => line.words);
  const agreed = mark("agreed", "2026-12-01");
  assert.deepEqual(words(view({ marked: agreed, state: "on", signed: "2026-12-01" }, agreed), { state: "confirm", mark: agreed }), ["on", "agreed, needs a manager or provider"]);
  assert.deepEqual(words(view({ marked: mark("declined", "2026-12-01") }, null), { state: "none" }), ["off, declined", "off"]); assert.deepEqual(words(view({ marked: agreed, reason: "revoked", changed: "2026-12-10" }, null), null), ["off, consent was withdrawn", "checking…"]); assert.deepEqual(consentLines(null), []);
  const forms = [{ id: "financial-consent", label: "Consents", verb: "Signed", group: "packet", entry: { id: "f1", date: "2026-12-01" } }], row = (portal) => paperworkRows({ forms, cards: [], consents: view({ marked: agreed, state: "on", signed: "2026-12-01" }, agreed) }, "", portal)[0];
  assert.equal(row({ state: "confirm", mark: agreed }).badge, "myBHW to confirm"); assert.ok(row({ state: "on", mark: agreed, signed: "2026-12-01" }).lines.includes("AI transcription: on")); assert.equal(row({ state: "on", mark: agreed }).badge, "On file");
});

test("both questions have to be answered when the consent form is ticked", () => {
  const asks = [{ id: "aiNotes", label: "AI-assisted visit notes", section: 4 }, { id: "portal", label: "Patient portal (myBHW)", section: 9 }], ask = (answers) => formsProblem({ formIds: ["financial-consent"], formDate: "2026-12-01", asks, answers }, "2026-12-29");
  assert.match(ask({ aiNotes: "agreed" }), /section 9/); assert.match(ask({}), /section 4/); assert.equal(ask({ aiNotes: "agreed", portal: "blank" }), "");
});
