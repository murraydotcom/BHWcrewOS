import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const crewos = await readFile(new URL("../index.html", import.meta.url), "utf8");
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const between = (from, to) => {
  const start = crewos.indexOf(from);
  assert.notEqual(start, -1, `${from} is missing`);
  return crewos.slice(start, crewos.indexOf(to, start));
};
const { isUrgentLab, attentionStrip } = new Function("esc", `${between("const isUrgentLab", "function showHandoff(")}\nreturn { isUrgentLab, attentionStrip };`)(esc);

let id = 0;
const row = (status, summary = "Made-up summary", needs = []) => ({ id: `example-${++id}`, patient: "BHW0000", status, summary, needs });
const counts = (html) => [...html.matchAll(/class="attn-num">(\d+)</g)].map((match) => Number(match[1]));

test("the strip is empty when nothing is new and no urgent lab is open", () => {
  assert.equal(attentionStrip([]), "");
  assert.equal(attentionStrip([row("Acknowledged"), row("Scheduled")]), "");
});

test("new handoffs are counted without naming a patient", () => {
  const html = attentionStrip([row("New"), row("New"), row("Acknowledged")]);
  assert.deepEqual(counts(html), [2]);
  assert.match(html, /New warm handoffs/);
  assert.doesNotMatch(html, /BHW0000|Made-up|aria-live|role="status"/);
});

test("an urgent lab stays until completed and is not counted twice", () => {
  const html = attentionStrip([row("New", "URGENT LAB: made-up result"), row("Acknowledged", "Call back", ["Urgent lab"]), row("New")]);
  assert.deepEqual(counts(html), [2, 1]);
  assert.match(html, /Urgent lab handoffs/);
  assert.match(html, /1 not acknowledged yet/);
  assert.match(html, /Other new warm handoff</);
  assert.match(attentionStrip([row("Scheduled", "Urgent lab, repeat drawn")]), /Acknowledged, still open/);
});

test("words inside a summary do not raise an urgent lab", () => {
  for (const summary of ["No red-flag symptoms", "This is not an urgent lab", "Labs reviewed, nothing urgent", "Urgent laboratory form", ""]) {
    assert.equal(isUrgentLab({ summary, needs: ["Med Eval"] }), false, summary);
  }
});

test("the strip sits above the page counts and the inbox no longer repeats it", () => {
  const view = between("function divisionView(div)", "const CC_NEEDS");
  assert.ok(view.indexOf("${attentionStrip(inbox)}") < view.indexOf('class="kpis"'));
  assert.equal(crewos.split("${attentionStrip(").length, 2);
  assert.doesNotMatch(crewos, /handoffBanner|inbox-banner/);
});
