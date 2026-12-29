import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const page = readFileSync(new URL("../bhw-front-desk.html", import.meta.url), "utf8");
const token = (exp) => `${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.sig`;
function desk({ session = token(Date.now() + 60000), reply = () => Response.json({ matches: [] }) } = {}) {
  const els = new Map(), $ = (id) => { if (!els.has(id)) els.set(id, { value: "", textContent: "", hidden: id === "signin", classList: { remove() {} } }); return els.get(id); };
  const classes = new Set(), sent = [], store = { crewos_token: session };
  const context = {
    $, document: { getElementById: $, body: { classList: { toggle: (n, on) => (on ? classes.add(n) : classes.delete(n)), remove: (n) => classes.delete(n) } } },
    location: { pathname: "/bhw-front-desk.html", search: "", hash: "" }, sessionStorage: { getItem: (k) => store[k] || null },
    fetch: async (url) => { sent.push(url); return reply(url); }, atob, Response, Date,
  };
  vm.runInNewContext(page.slice(page.indexOf("const API ="), page.indexOf("async function faxRequest(")) + page.slice(page.indexOf("async function lookup(){"), page.indexOf("// When a name matches more than one patient")) + "\nthis.lookup=lookup;this.crewFetch=crewFetch;", context);
  return { $, classes, sent, store, context, look: async () => { $("q").value = "madeup"; await context.lookup(); return $("lkstatus").textContent; } };
}

test("a tab with no sign-in asks for one, and says how to come back", async () => {
  const d = desk({ session: "" }), status = await d.look();
  assert.equal(d.sent.length, 0); assert.equal(d.$("signin").hidden, false); assert.ok(d.classes.has("signed-out"));
  assert.match(d.$("signin-title").textContent, /signed out/); assert.match(status, /Sign in first/); assert.doesNotMatch(status, /connection/);
  assert.equal(d.$("signin-go").href, "/crewos?next=%2Fbhw-front-desk.html");
});

test("a sign-in that ends mid-shift asks again, keeps the page in view and leaves the stored sign-in alone", async () => {
  let ended = false; const d = desk({ reply: () => (ended ? new Response("{}", { status: 401 }) : Response.json({ matches: [] })) });
  await d.look(); assert.equal(d.$("signin").hidden, true);
  ended = true; const before = d.store.crewos_token; await d.look();
  assert.equal(d.$("signin").hidden, false); assert.match(d.$("signin-title").textContent, /has ended/); assert.equal(d.classes.has("signed-out"), false); assert.equal(d.store.crewos_token, before);
});

test("a lost connection or a server fault still says so, with no sign-in prompt", async () => {
  for (const reply of [() => { throw new TypeError("Failed to fetch"); }, () => new Response("{}", { status: 500 })]) {
    const d = desk({ reply }); assert.match(await d.look(), /check the connection/); assert.equal(d.$("signin").hidden, true);
  }
});

test("another service's 401 is not taken for this person signing out", async () => {
  const d = desk({ reply: () => new Response("{}", { status: 401 }) });
  assert.equal((await d.context.crewFetch("/.netlify/functions/referral-sync")).status, 401); assert.equal(d.$("signin").hidden, true);
  const old = desk({ session: token(1), reply: () => new Response("{}", { status: 401 }) });
  await assert.rejects(old.context.crewFetch("/.netlify/functions/referral-sync"), /Sign in/); assert.equal(old.$("signin").hidden, false);
});
