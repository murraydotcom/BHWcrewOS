import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mtaAnswersHtml } from "../assets/mta-answers.mjs";

// Every answer and quote here is made up.
const QA = [
  { id: "hills", label: "Hills?", answer: "Yes. Stops after one block.", status: "documented", evidenceQuote: "stops after one block <b>uphill</b>" },
  { id: "memory", label: "Memory?", answer: "No", status: "needs-review", evidenceQuote: "" },
  { id: "last_seen", label: "Last seen?", answer: "", status: "missing", evidenceQuote: "" },
];
const ASKS = [
  { id: "memory", audience: "provider", question: "Please confirm: Memory?" },
  { id: "last_seen", audience: "staff", question: "When was the last visit?" },
];
const page = readFileSync(new URL("../bhw-paperwork.html", import.meta.url), "utf8");

test("each draft answer shows its quote, and the rest is listed as still needed", () => {
  const html = mtaAnswersHtml({ qa: QA, needsInput: ASKS });
  assert.match(html, /2 of 3 questions have a draft answer/);
  assert.match(html, /Yes\. Stops after one block\..*In the note: “stops after one block &lt;b&gt;uphill&lt;\/b&gt;”/);
  assert.match(html, /No matching words in the note\. Check this one\./);
  assert.match(html, /Still needed.*look up in the chart.*When was the last visit\?.*certifying provider<.*Please confirm: Memory\?/);
  assert.doesNotMatch(html, /<b>|undefined/);
});

test("a reading without draft answers shows nothing", () => {
  for (const reading of [undefined, {}, { fields: {}, icds: [] }, { qa: [], needsInput: [] }, { qa: "x" }]) assert.equal(mtaAnswersHtml(reading), "");
});

// Runs the page's own AI Prefill code with stand-ins for the page and the server.
function openPage(packet, answer) {
  const nodes = {}, sent = [], fields = [];
  const $ = (id) => nodes[id] ||= { id, value: "Made-up note for BHW0000", textContent: "", innerHTML: "", hidden: true };
  const code = page.slice(page.indexOf("let mtaRead=0;"), page.indexOf("function applyExtract("))
    .replace('import("/assets/mta-answers.mjs")', "load()");
  const load = async () => ({ mtaAnswersHtml });
  const run = new Function("$", "state", "post", "load", "applyExtract", "TOKEN", "expire", "localScan", "openSignin", `${code}; return { aiExtract, clearMtaAnswers };`);
  const post = async (name, body) => { sent.push([name, body]); return answer(); };
  return { ...run($, { packet }, post, load, (f) => fields.push(f), "synthetic", () => {}, () => {}, () => {}), $, sent, fields };
}
const reading = (d) => () => ({ ok: true, status: 200, d: { fields: { patient: "Testa Sample" }, icds: [], ...d } });

test("the MTA packet asks for the form questions and shows them when Google answers", async () => {
  const { aiExtract, $, sent, fields } = openPage("mta", reading({ qa: QA, needsInput: ASKS }));
  await aiExtract();
  assert.deepEqual(sent, [["note-extract", { note: "Made-up note for BHW0000", formType: "mta_mobility_part_b" }]]);
  assert.equal($("mtaAnswers").hidden, false);
  assert.match($("mtaAnswers").innerHTML, /Hills\?/);
  assert.equal(fields.length, 1);
});

test("with OpenAI, or on another packet, the page works as before", async () => {
  const openai = openPage("mta", reading());
  await openai.aiExtract();
  assert.deepEqual([openai.$("mtaAnswers").hidden, openai.fields.length], [true, 1]);
  assert.match(openai.$("prefillNote").textContent, /AI prefilled 1 field/);
  const other = openPage("pa", reading());
  await other.aiExtract();
  assert.deepEqual(other.sent, [["note-extract", { note: "Made-up note for BHW0000" }]]);
  assert.equal(other.$("mtaAnswers").hidden, true);
});

test("answers for one patient or packet never show on the next", async () => {
  let release;
  const slow = openPage("mta", () => new Promise((done) => { release = () => done(reading({ qa: QA, needsInput: ASKS })()); }));
  const pending = slow.aiExtract();
  slow.clearMtaAnswers();
  release();
  await pending;
  assert.deepEqual([slow.$("mtaAnswers").hidden, slow.$("mtaAnswers").innerHTML], [true, ""]);

  const failed = openPage("mta", () => ({ ok: false, status: 502, d: { error: "The AI reader is unavailable." } }));
  failed.$("mtaAnswers").innerHTML = "old answers"; failed.$("mtaAnswers").hidden = false;
  await failed.aiExtract();
  assert.deepEqual([failed.$("mtaAnswers").hidden, failed.$("mtaAnswers").innerHTML], [true, ""]);
  assert.equal(page.match(/clearMtaAnswers\(\);/g).length, 4);
});

test("documents print the practice's own phone number", () => {
  const documents = readFileSync(new URL("../bhw-documents.html", import.meta.url), "utf8");
  assert.match(documents, /const CLINIC_PHONE = "\(443\) 762-5343";/);
  assert.doesNotMatch(documents, /\b555-01\d\d\b/);
});
