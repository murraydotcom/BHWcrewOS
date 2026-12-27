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
const attentionStrip = new Function("esc", `${between("function attentionStrip(", "function showHandoff(")}\nreturn attentionStrip;`)(esc);

let id = 0;
const row = (status) => ({ id: `example-${++id}`, patient: "BHW0000", summary: "Made-up summary", status });
const counts = (html) => [...html.matchAll(/class="attn-num">(\d+)</g)].map((match) => Number(match[1]));

test("the strip is empty when no handoff is new", () => {
  assert.equal(attentionStrip([]), "");
  assert.equal(attentionStrip([row("Acknowledged"), row("Scheduled")]), "");
});

test("new handoffs are counted without naming a patient", () => {
  const html = attentionStrip([row("New"), row("New"), row("Acknowledged")]);
  assert.deepEqual(counts(html), [2]);
  assert.match(html, /New warm handoffs/);
  assert.doesNotMatch(html, /BHW0000|Made-up|aria-live|role="status"/);
});

test("the strip sits above the page counts and the inbox no longer repeats it", () => {
  const view = between("function divisionView(div)", "const CC_NEEDS");
  assert.ok(view.indexOf("${attentionStrip(inbox)}") < view.indexOf('class="kpis"'));
  assert.equal(crewos.split("${attentionStrip(").length, 2);
  assert.doesNotMatch(crewos, /handoffBanner|inbox-banner/);
});
