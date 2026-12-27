import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const crewos = await readFile(new URL("../index.html", import.meta.url), "utf8");
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const source = (text, name) => {
  const start = text.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} is missing`);
  return text.slice(start, text.indexOf("\n}", start) + 2);
};

const handoffBanner = new Function("esc", `${source(crewos, "pill")}\n${source(crewos, "handoffBanner")}\nreturn handoffBanner;`)(esc);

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
