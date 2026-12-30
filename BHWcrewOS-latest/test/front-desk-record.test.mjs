// Made-up people only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { deskChange, insurerSuggestions, recordRows, recordView, sameIdentity, usDay } from "../shared/front-desk-record.mjs";
import { formsProblem, paperworkRows } from "../shared/patient-paperwork.mjs";

const { insurerPerson } = createRequire(import.meta.url)("../netlify/functions/lib/insurer-person.js");
const now = new Date("2026-12-29T15:00:00Z");
const patient = {
  bhwPatientId: "BHW9001", legalFirstName: "Madeup", legalLastName: "Rivera", dateOfBirth: "1956-02-03", phone: "410-555-0101", updatedAt: "2026-12-01T00:00:00Z", notes: "private note",
  coverageRecords: [{ coverageOrder: "primary", payerName: "UHC Community", insuranceType: "medicaid-mco", memberId: "SAMPLE123", payerId: "87726", effectiveFrom: "2025-01-01", coverageStatus: "verified" }],
};
const slots = (primary, more = {}) => ({ plans: { primary: { payerName: "UHC Community", insuranceType: "medicaid-mco", planName: "", memberId: "SAMPLE123", groupNumber: "", ...primary }, ...more } });
const row = (record, id) => recordRows(record).find((item) => item.id === id);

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

test("the forms and card rows say what is missing", () => {
  const forms = (...on) => ["treatment-consent", "privacy-notice", "office-policies"].map((id) => ({ id, label: id, verb: "Signed", group: "packet", entry: on.includes(id) ? { id: "1", date: "2026-12-01" } : null }));
  const cards = (...on) => ["photo-id", "insurance-front", "insurance-back"].map((id) => ({ id, label: id, group: "id", entry: on.includes(id) ? { id: "1", savedAt: "2026-12-01T15:00:00Z" } : null }));
  const badges = (view) => paperworkRows(view).map((item) => item.badge);
  assert.deepEqual(badges({ forms: forms(), cards: cards() }), ["3 missing", "ID, insurance card missing"]);
  assert.deepEqual(badges({ forms: forms("treatment-consent", "privacy-notice"), cards: cards("photo-id", "insurance-front") }), ["1 missing", "Card back missing"]);
  assert.deepEqual(badges({ forms: forms("treatment-consent", "privacy-notice", "office-policies"), cards: cards("photo-id", "insurance-front", "insurance-back") }), ["On file", "On file"]);
  assert.ok(paperworkRows(null, "This turns on later.").every((item) => item.tone === "quiet" && item.lines[0] === "This turns on later."));
  assert.match(formsProblem({ formIds: [], formDate: "2026-12-01" }, "2026-12-29"), /Tick the forms/); assert.match(formsProblem({ formIds: ["a"] }, "2026-12-29"), /Enter the date/);
  assert.match(formsProblem({ formIds: ["a"], formDate: "2027-01-01" }, "2026-12-29"), /in the future/); assert.equal(formsProblem({ formIds: ["a"], formDate: "2026-12-29" }, "2026-12-29"), "");
});

test("pictures go straight to Google Cloud, not through this site's functions", () => {
  const page = readFileSync(new URL("../patient-paperwork.mjs", import.meta.url), "utf8"); assert.doesNotMatch(page, /netlify|crewFetch|localStorage|sessionStorage/);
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

test("the insurance row shows the Medicare number and a time as the day in Baltimore", () => {
  const mbi = recordView({ ...patient, medicareMbi: "1EG4TE5MK73", coverageRecords: [{ coverageOrder: "primary", payerName: "Medicare", insuranceType: "original-medicare" }, { coverageOrder: "secondary", payerName: "Maryland Medicaid", memberId: "MD22", insuranceType: "medicaid-mco" }] });
  assert.deepEqual(recordRows(mbi)[0].lines, ["Medicare", "Second: Maryland Medicaid, ID MD22", "Medicare number: 1EG4TE5MK73"]);
  assert.equal(usDay("2026-12-30T00:16:04.000Z"), "12/29/2026"); assert.equal(usDay("2026-12-30"), "12/30/2026");
});
