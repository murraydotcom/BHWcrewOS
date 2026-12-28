import test from "node:test";
import assert from "node:assert/strict";

import {
  medicationApprovalExpiry,
  medicationApprovalReminders,
  medicationEpaCaseUrgency,
  medicationEpaDueAt,
  medicationEpaSummary,
} from "../engine/medication-epa-workbench.mjs";

// Made-up cases for the synthetic patient BHW0000 only. Dates without a zone are local, like the form.
const at = (value) => new Date(value).toISOString();
const NOW = new Date("2026-12-27T12:00:00");
const pending = (extra = {}) => ({
  id: "epa:fluoxetine", medicationName: "fluoxetine", status: "pending",
  createdAt: at("2026-12-24T09:15:42"), nextActionAt: at("2026-12-25T09:15:42"), submission: {}, ...extra,
});
const approved = (expiration, extra = {}) => ({
  id: "epa:fluoxetine", medicationName: "fluoxetine", status: "approved",
  submission: { expirationAt: expiration ? at(expiration) : "" }, ...extra,
});
const visit = (id, item, bhwPatientId = "BHW0000") => ({ id, bhwPatientId, medicationEpaCases: [item] });

test("a case with no typed date is still due 24 hours after the visit", () => {
  assert.equal(medicationEpaCaseUrgency(pending(), NOW).overdue, true);
});

test("a typed follow-up date clears the overdue badge until that date passes", () => {
  const item = pending({ submission: { followUpAt: at("2027-01-05T09:00") } });
  assert.equal(medicationEpaCaseUrgency(item, NOW).level, "ontrack");
  assert.equal(medicationEpaSummary([item], NOW).overdue, 0);
  assert.equal(medicationEpaCaseUrgency(item, new Date("2027-01-05T09:01")).overdue, true);
  // Saving the form drops the seconds from the automatic date.
  assert.equal(medicationEpaDueAt({ ...item, nextActionAt: at("2026-12-25T09:15") }), at("2027-01-05T09:00"));
});

test("a follow-up date earlier than the automatic date counts", () => {
  const item = pending({ submission: { followUpAt: at("2026-12-24T16:00") } });
  assert.equal(medicationEpaDueAt(item), at("2026-12-24T16:00"));
});

test("when both dates are typed the earlier one counts", () => {
  const item = pending({ nextActionAt: at("2026-12-30T09:00"), submission: { followUpAt: at("2027-01-05T09:00") } });
  assert.equal(medicationEpaDueAt(item), at("2026-12-30T09:00"));
  assert.equal(medicationEpaDueAt({ ...item, nextActionAt: at("2027-01-09T09:00") }), at("2027-01-05T09:00"));
});

test("an approval reminds from 30 days before, is urgent from 7 days, then expires", () => {
  const level = (date) => { const { level: value, needsRenewal, days } = medicationApprovalExpiry(approved(date), NOW); return [days, needsRenewal, value]; };
  assert.deepEqual(level("2027-01-27T00:00"), [31, false, "complete"]);
  assert.deepEqual(level("2027-01-26T23:00"), [30, true, "warning"]);
  assert.deepEqual(level("2027-01-04T00:00"), [8, true, "warning"]);
  assert.deepEqual(level("2027-01-03T00:00"), [7, true, "critical"]);
  assert.deepEqual(level("2026-12-27T00:00"), [0, true, "critical"]);
  assert.deepEqual(level("2026-12-26T23:59"), [-1, true, "overdue"]);
  assert.equal(medicationApprovalExpiry(approved("2026-12-28T00:00"), NOW).label, "Approval expires in 1 day");
});

test("days are counted correctly across a clock change", () => {
  assert.equal(medicationApprovalExpiry(approved("2027-03-20T00:00"), new Date("2027-03-10T23:30")).days, 10);
});

test("an approval without an expiration date asks for one, and other stages have no reminder", () => {
  assert.equal(medicationApprovalExpiry(approved(""), NOW).state, "date_needed");
  assert.equal(medicationApprovalReminders([visit("A", approved(""))], NOW).size, 0);
  for (const status of ["pending", "denied", "closed", "no_pa_required"]) {
    assert.equal(medicationApprovalExpiry(approved("2026-12-28T00:00", { status }), NOW).needsRenewal, false);
  }
});

test("a renewal in a later visit ends the reminder for that patient and drug only", () => {
  const old = visit("OLD", approved("2027-01-10T00:00"));
  const renewed = approved("2028-01-10T00:00");
  assert.equal(medicationApprovalReminders([old], NOW).get("OLD")[0].days, 14);
  assert.equal(medicationApprovalReminders([old, visit("NEW", renewed)], NOW).size, 0);
  assert.equal(medicationApprovalReminders([old, visit("NEW", renewed, "BHW-OTHER-SYNTH")], NOW).size, 1);
  assert.equal(medicationApprovalReminders([old, visit("NEW", { ...renewed, medicationName: "bupropion XL" })], NOW).size, 1);
  assert.equal(medicationApprovalReminders([old, visit("NEW", { ...renewed, status: "pending" })], NOW).size, 1);
  // With no patient number, two visits can't be matched, so the reminder stays.
  assert.equal(medicationApprovalReminders([visit("OLD", old.medicationEpaCases[0], ""), visit("NEW", renewed, "")], NOW).size, 1);
});
