import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { matchPatients, patientDisplayName, questionnaireHref, renderInvitePanel, renderPatientMatches } from "../provider/nutrition-patient-finder.mjs";

const patients = [
  { bhwPatientId: "BHW0000", legalFirstName: "Alex", legalLastName: "Rivera", dateOfBirth: "1984-05-14", patientStatus: "active" },
  { bhwPatientId: "BHW9001", legalFirstName: "Synthetic", legalLastName: "Rivers", preferredName: "Sam", dateOfBirth: "1970-01-02", patientStatus: "active" },
  { bhwPatientId: "BHW9002", legalFirstName: "Synthetic", legalLastName: "Okafor", dateOfBirth: "1990-07-09", patientStatus: "inactive" },
  { bhwPatientId: "SYN-0001", legalFirstName: "Not", legalLastName: "Registry" },
];

test("staff find a patient by part of a name, an ID or a birth date", () => {
  assert.deepEqual(matchPatients(patients, "riv").map((p) => p.bhwPatientId), ["BHW0000", "BHW9001"]);
  assert.deepEqual(matchPatients(patients, "rivers sam").map((p) => p.bhwPatientId), ["BHW9001"]);
  assert.deepEqual(matchPatients(patients, "Okafor, Synthetic").map((p) => p.bhwPatientId), ["BHW9002"]);
  assert.deepEqual(matchPatients(patients, "bhw9002").map((p) => p.bhwPatientId), ["BHW9002"]);
  assert.deepEqual(matchPatients(patients, "1984-05").map((p) => p.bhwPatientId), ["BHW0000"]);
  assert.deepEqual(matchPatients(patients, "r"), []);
  assert.deepEqual(matchPatients(patients, "registry"), [], "records without a BHW ID are left out");
});

test("names read last, first and prefer the preferred name", () => {
  assert.equal(patientDisplayName(patients[1]), "Rivers, Sam");
  assert.equal(patientDisplayName({}), "Name not recorded");
});

test("the questionnaire link only takes a real BHW ID", () => {
  assert.equal(questionnaireHref("bhw9001"), "nutrition-intelligence.html?patient=BHW9001");
  assert.equal(questionnaireHref("SYN-0001"), "");
  assert.equal(questionnaireHref("BHW0001&x=1"), "");
});

test("only the test patient can be used inside the studio, and names are escaped", () => {
  const html = renderPatientMatches(matchPatients(patients, "riv"), "riv");
  assert.match(html, /data-studio-patient="BHW0000"/);
  assert.doesNotMatch(html, /data-studio-patient="BHW9001"/);
  assert.match(html, /data-build-plan="BHW9001">Build their nutrition plan/);
  assert.match(html, /data-email-patient="BHW9001"/);
  assert.doesNotMatch(html, /data-email-patient="BHW0000"/);
  assert.match(html, /nutrition-intelligence\.html\?patient=BHW9001/);
  const risky = renderPatientMatches([{ bhwPatientId: "BHW9003", legalLastName: "<img src=x>", legalFirstName: "A" }], "a");
  assert.doesNotMatch(risky, /<img/);
  assert.match(renderPatientMatches([], "zzz"), /No patient matches/);
});

test("the studio page shows the name search and the email panel", async () => {
  const html = await readFile(new URL("../provider/nutrition-plan-studio.html", import.meta.url), "utf8");
  assert.match(html, /id="finder-search"/);
  assert.match(html, /id="finder-invite"/);
  assert.match(html, /mountNutritionPatientFinder/);
});

test("the email panel previews first and sends only to the previewed address", () => {
  const start = renderInvitePanel({ patientId: "BHW9001", name: "Rivers, Sam" });
  assert.match(start, /data-invite-preview/);
  assert.doesNotMatch(start, /data-invite-send/);
  const preview = renderInvitePanel({
    patientId: "BHW9001", name: "Rivers, Sam",
    preview: { recipient: "sam@example.test", reason: "Preview only. Nothing was sent.", pauboxPayload: { data: { message: { content: { "text/plain": "Hi,\nOpen it here: <link>" } } } } },
  });
  assert.match(preview, /To: <b>sam@example\.test<\/b>/);
  assert.match(preview, /Send to sam@example\.test/);
  assert.match(preview, /&lt;link&gt;/);
  assert.doesNotMatch(preview, /alert-warn/);
  const done = renderInvitePanel({ patientId: "BHW9001", name: "Rivers, Sam", result: { recipient: "sam@example.test", invite: { expiresAt: "2026-12-15T14:00:00Z" } } });
  assert.match(done, /Sent to sam@example\.test/);
});
