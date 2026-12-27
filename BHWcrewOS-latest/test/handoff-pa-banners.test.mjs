import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { medicationEpaSummary } from "../engine/medication-epa-workbench.mjs";

const crewos = await readFile(new URL("../index.html", import.meta.url), "utf8");
const app = await readFile(new URL("../provider/workflow-app.mjs", import.meta.url), "utf8");
const page = await readFile(new URL("../provider/workflow.html", import.meta.url), "utf8");
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const source = (text, name) => {
  const start = text.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} is missing`);
  return text.slice(start, text.indexOf("\n}", start) + 2);
};

const handoffBanner = new Function("esc", `${source(crewos, "pill")}\n${source(crewos, "handoffBanner")}\nreturn handoffBanner;`)(esc);
const paBanner = new Function("esc", "medicationEpaSummary", `${source(app, "renderPaQueueBanner")}\nreturn renderPaQueueBanner;`)(esc, medicationEpaSummary);

const later = new Date(Date.now() + 3 * 864e5).toISOString();
const earlier = new Date(Date.now() - 864e5).toISOString();
const visit = (...cases) => ({ bhwPatientId: "BHW0000", medicationEpaCases: cases.map(([status, nextActionAt = later]) => ({ status, nextActionAt, medicationName: "fluoxetine" })) });

test("the handoff banner counts new and open handoffs without naming a patient", () => {
  const row = (status) => ({ id: "example", patient: "BHW0000", summary: "Made-up summary", status });
  assert.equal(handoffBanner([]), "");
  const fresh = handoffBanner([row("New"), row("Acknowledged"), row("Scheduled")]);
  assert.match(fresh, /1 new/);
  assert.match(fresh, /3 open handoffs in this inbox/);
  const seen = handoffBanner([row("Acknowledged")]);
  assert.match(seen, /inbox-banner ack/);
  assert.match(seen, /1 open/);
  assert.doesNotMatch(fresh + seen, /BHW0000|Made-up|aria-live|role="status"/);
});

test("the prior authorization banner color follows the most urgent case", () => {
  assert.equal(paBanner([]), "");
  assert.equal(paBanner([{}, visit(["approved"], ["closed"])]), "");
  assert.match(paBanner([visit(["draft"])]), /class="pa-banner"/);
  assert.match(paBanner([visit(["ready_for_staff"])]), /pa-banner ready/);
  const mixed = paBanner([visit(["ready_for_staff"], ["pending"]), visit(["draft", earlier])]);
  assert.match(mixed, /pa-banner overdue/);
  assert.match(mixed, /3 open · 1 overdue · 1 ready for MA \/ front desk · 1 waiting on payer/);
  assert.doesNotMatch(mixed, /BHW0000|fluoxetine|aria-live|role="status"/);
});

test("the prior authorization banner counts the rows on screen and stays above the list", () => {
  assert.match(app, /const list = filteredRows\(\);\s+if \(\$\("paQueueBanner"\)\) \$\("paQueueBanner"\)\.innerHTML = renderPaQueueBanner\(list\);/);
  assert.match(page, /<div id="paQueueBanner"><\/div><div class="queue" id="queue">/);
  assert.match(app, /medicationPa\.readyForStaff \? "warning" : medicationPa\.open \? "ontrack"/);
});
