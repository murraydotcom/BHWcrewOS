// Made-up people only.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { consentProblem, deskChange, insurerSuggestions, isMinor, recordRows, recordView, sameIdentity } from "../shared/front-desk-record.mjs";

const { insurerPerson } = createRequire(import.meta.url)("../netlify/functions/lib/insurer-person.js");
const now = new Date("2026-12-29T15:00:00Z");
const patient = {
  bhwPatientId: "BHW9001", legalFirstName: "Madeup", legalLastName: "Rivera", dateOfBirth: "1956-02-03", phone: "410-555-0101", updatedAt: "2026-12-01T00:00:00Z", notes: "private note",
  coverageRecords: [{ coverageOrder: "primary", payerName: "UHC Community", insuranceType: "medicaid-mco", memberId: "SAMPLE123", payerId: "87726", effectiveFrom: "2025-01-01", coverageStatus: "verified" }],
};
const slots = (primary, more = {}) => ({ plans: { primary: { payerName: "UHC Community", insuranceType: "medicaid-mco", planName: "", memberId: "SAMPLE123", groupNumber: "", ...primary }, ...more } });
const row = (record, id, consents = {}) => recordRows(record, consents, now).find((item) => item.id === id);

test("a number shared by two people never matches on the number alone", () => {
  assert.equal(sameIdentity(patient, { first: "madeup", last: "RIVERA", dob: "1956-02-03" }), true);
  assert.equal(sameIdentity(patient, { first: "Madeup", last: "Rivera", dob: "1956-02-04" }), false);
  assert.equal(sameIdentity(patient, { first: "Other", last: "Rivera", dob: "1956-02-03" }), false);
  assert.equal(sameIdentity({}, {}), false);
});

test("the page gets only what it shows, and says what needs someone", () => {
  const view = recordView(patient); assert.doesNotMatch(JSON.stringify(view), /private note/);
  assert.equal(row(view, "insurance").badge, "Verified"); assert.equal(row(view, "contact").badge, "Address missing");
  assert.equal(row(recordView({ ...patient, coverageRecords: [] }), "insurance").badge, "Missing");
  assert.equal(row(recordView({ ...patient, coverageRecords: [{ ...patient.coverageRecords[0], coverageStatus: "needs-review" }] }), "insurance").badge, "Not verified");
  assert.equal(row(view, "consents", { recording: { current: true, signedAt: "2026-12-01T15:30:00Z" }, portal: { status: "missing" } }).badge, "1 not on file");
  assert.equal(row(view, "consents", { recording: { failed: true }, portal: { failed: true } }).badge, "Didn't load");
  assert.equal(row(recordView({ ...patient, bhwPatientId: "TMP-20261229-0001" }), "consents").tone, "quiet");
  assert.equal(isMinor("2012-05-06", now), true); assert.equal(isMinor("1956-02-03", now), false);
});

test("a typed plan is not verified until staff compare it with the card, and a new insurer starts clean", () => {
  const typed = deskChange(patient, "insurance", slots({ memberId: "SAMPLE999" }), now).coverageRecords[0];
  assert.equal(typed.memberId, "SAMPLE999"); assert.equal(typed.coverageStatus, "needs-review"); assert.equal(typed.payerId, "87726");
  const compared = deskChange(patient, "insurance", { ...slots({ payerName: "Aetna Better Health of Maryland" }), confirmed: true }, now);
  assert.equal(compared.coverageRecords[0].coverageStatus, "verified"); assert.equal(compared.coverageRecords[0].payerId || "", ""); assert.equal(compared.coverageRecords[0].effectiveFrom || "", ""); assert.ok(compared.lastVerifiedAt);
});

test("a contact change touches contact only, and refuses a short phone number", () => {
  const change = deskChange(patient, "contact", { phone: "(410) 555-0199", email: "Made@Example.com", address1: "12 Sample St", address2: "", city: "Baltimore", state: "md", postalCode: "21218" }, now);
  assert.equal(change.phone, "410-555-0199"); assert.equal(change.email, "made@example.com"); assert.equal(change.state, "MD"); assert.equal("coverageRecords" in change, false); assert.equal("lastVerifiedAt" in change, false);
  assert.throws(() => deskChange(patient, "contact", { phone: "555-0199" }, now), /10 digits/);
});

test("a consent needs a signed date, a place the form is kept, and the form opened", () => {
  const good = { signedAt: "2026-12-01T15:30:00Z", evidenceReference: "Charm document 48213", verificationAttestation: true, sourceType: "new-patient-packet" };
  assert.equal(consentProblem(good, now), "");
  for (const evidenceReference of ["", "yes", "on file", "verbal", "N/A"]) assert.match(consentProblem({ ...good, evidenceReference }, now), /where the signed form is kept/);
  assert.match(consentProblem({ ...good, verificationAttestation: false }, now), /Open the signed form first/);
  assert.match(consentProblem({ ...good, signedAt: "2027-01-05T15:30:00Z" }, now), /in the future/);
});

test("an insurer's address, sex and Medicare number are offered only from an answer about this person", () => {
  const data = { subscriber: { name: { person: { firstName: "MADEUP", lastName: "RIVERA" } }, dateOfBirth: "1956-02-03", gender: "FEMALE", address: { addressLine1: "12 SAMPLE ST NW", city: "BALTIMORE", state: "MD", postalCode: "212181234" } } };
  const person = { id: "BHW9001", first: "Madeup", last: "Rivera", dob: "1956-02-03" };
  const found = insurerPerson({ checked: [{ state: "active" }], answers: [{ payer: "Sample Plan", payerId: "1", data }] }, person);
  assert.deepEqual(found.address, { address1: "12 Sample St NW", address2: "", city: "Baltimore", state: "MD", postalCode: "21218-1234" }); assert.equal(found.gender, "Female"); assert.equal(found.from, "Sample Plan");
  assert.equal(insurerPerson({ checked: [{ state: "mismatch" }], answers: [{ payer: "Sample Plan", payerId: "1", data }] }, person), null);
  assert.equal(insurerPerson({ checked: [], answers: [{ payer: "Sample Plan", payerId: "1", data }] }, { ...person, dob: "1970-01-01" }), null);
  assert.deepEqual(insurerSuggestions(recordView(patient), found).map((item) => [item.id, item.tick]), [["address", true], ["gender", true]]);
  const moved = recordView({ ...patient, gender: "Female", address1: "1 Old Rd", city: "Towson", state: "MD", postalCode: "21204" });
  assert.deepEqual(insurerSuggestions(moved, found).map((item) => [item.id, item.tick]), [["address", false]]);
});
