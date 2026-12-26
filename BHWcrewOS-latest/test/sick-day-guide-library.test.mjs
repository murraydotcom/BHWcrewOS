import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const staffPage = fs.readFileSync(path.join(root, "bhw-patient-materials.html"), "utf8");
const launcher = fs.readFileSync(path.join(root, "bhw-already-sick.html"), "utf8");

function inlineScripts(html) {
  return [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim()).filter(Boolean);
}

test("reviewed HTML library lists the sick-day guide and tracker", () => {
  assert.match(staffPage, /value="\/bhw-already-sick\.html" data-kind="guide"/);
  assert.match(staffPage, /id="guideGuidance"/);
  assert.match(staffPage, /sick_day_guide_tracker/);
  assert.match(staffPage, /libraryResource\.kind==='guide'\?SICK_DAY_WORKFLOW/);
});

test("staff page fills Text 1 with the private link and Text 2 with the tracker address", () => {
  assert.match(staffPage, /resource\?\.kind==='guide'\)return sickDayFirstText\(patientFirstName\(\),link\)/);
  assert.match(staffPage, /I am sorry to hear you're not feeling well\. Here's your Already Sick guide and symptom tracker: \$\{link\}/);
  assert.match(staffPage, /BHW checking in\. Please add today's symptoms and meds to your tracker and tap Send: \$\{SICK_DAY_TRACKER_URL\}/);
  assert.match(staffPage, /SICK_DAY_TRACKER_URL='https:\/\/bhw-already-sick-tracker\.netlify\.app\/#tracker'/);
  assert.match(staffPage, /id="reminderMessage"/);
  assert.match(staffPage, /id="copyReminderButton"/);
  assert.match(staffPage, /Monday to Friday, 9:30 AM to 4 PM/);
});

test("sick-day launcher validates the private assignment and never forwards its token", () => {
  assert.match(launcher, /noindex,nofollow,noarchive/);
  assert.match(launcher, /data-content-path="\/bhw-already-sick\.html"/);
  assert.match(launcher, /\/v1\/public\/content-assignments/);
  assert.match(launcher, /data\.contentPath !== expectedPath/);
  assert.match(launcher, /https:\/\/bhw-already-sick-tracker\.netlify\.app\//);
  assert.match(launcher, /href="\$\{esc\(GUIDE \+ "#tracker"\)\}"/);
  assert.doesNotMatch(launcher, /GUIDE \+[^)]*token/);
  assert.doesNotMatch(launcher, /searchParams\.set/);
  assert.match(launcher, /call 911/);
  for (const [index, script] of inlineScripts(launcher).entries()) {
    assert.doesNotThrow(() => new vm.Script(script), `launcher script ${index + 1}`);
  }
});

test("staff page inline scripts still compile", () => {
  for (const [index, script] of inlineScripts(staffPage).entries()) {
    assert.doesNotThrow(() => new vm.Script(script), `staff script ${index + 1}`);
  }
});
