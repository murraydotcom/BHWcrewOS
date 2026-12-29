// Test only. Opens the Front Desk page from main ("before") and from the layout branch ("after")
// with made-up people. The page's requests are answered in the browser and other hosts are blocked.
import { chromium } from "playwright-core";
import http from "node:http"; import { readFile, mkdir, writeFile } from "node:fs/promises"; import path from "node:path";
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const serve = async (dir) => { const root = path.resolve(dir, "BHWcrewOS-latest"); const s = http.createServer(async (q, r) => { let p = new URL(q.url, "http://x").pathname; if (p === "/crewos") p = "/index.html"; if (p === "/") p = "/hq.html"; if (!path.extname(p)) p += ".html"; try { const b = await readFile(path.join(root, path.normalize(p))); r.setHeader("content-type", TYPES[path.extname(p)] || "application/octet-stream"); r.end(b); } catch { r.statusCode = 404; r.end("not found"); } }); await new Promise((f) => s.listen(0, "127.0.0.1", f)); return `http://localhost:${s.address().port}`; };
const before = await serve("before"), after = await serve("after"), home = await serve("home"), stub = await readFile("test/front-desk-test/stub.js", "utf8");
await mkdir("out", { recursive: true });
const browser = await chromium.launch({ channel: "chrome" }), lines = []; let failed = 0;
const say = (ok, text) => { if (!ok) failed++; lines.push(`${ok ? "PASS" : "FAIL"} ${text}`); };
const SIZES = { computer: { width: 1280, height: 900 }, "inside crewOS": { width: 990, height: 650 }, phone: { width: 390, height: 844 } };
async function open(size, { flags = "", url }) {
  const phone = size === "phone", c = await browser.newContext({ viewport: SIZES[size], deviceScaleFactor: phone ? 2 : 1.5, isMobile: phone, hasTouch: phone, timezoneId: "America/New_York" });
  await c.route((u) => !["localhost", "fonts.googleapis.com", "fonts.gstatic.com"].includes(u.hostname), (r) => r.abort());
  await c.addInitScript(`${flags};${stub}`); const p = await c.newPage(); p.errors = []; p.on("pageerror", (e) => p.errors.push(e.message)); await p.goto(url); await p.waitForTimeout(1200); return p;
}
const shot = (p, name, o = {}) => p.screenshot({ path: `out/${name}.png`, ...o });
const top = (p, sel) => p.evaluate((s) => Math.round(document.querySelector(s).getBoundingClientRect().top + scrollY), sel);

await Promise.all(Object.keys(SIZES).flatMap((size) => [["before", before], ["after", after]].map(async ([which, base]) => {
    const p = await open(size, { url: `${base}/bhw-front-desk.html` });
    lines.push(`INFO ${size} ${which}: a second after opening, the page has moved ${await p.evaluate(() => Math.round(scrollY))} down by itself`);
    lines.push(`INFO ${size} ${which}: page is ${await p.evaluate(() => document.documentElement.scrollHeight)} tall, ${await p.evaluate(() => document.documentElement.scrollWidth)} wide on ${SIZES[size].width}; Patient lookup starts at ${await top(p, "#q")}, Check insurance at ${await top(p, "#ins-run")}, messages at ${await top(p, "#inboxsection")}, refills at ${await top(p, "#medication-dashboard")}`);
    await shot(p, `${size.replace(" ", "-")}-${which}`); await shot(p, `${size.replace(" ", "-")}-${which}-full`, { fullPage: true });
    if (which === "after") { for (const r of await p.evaluate(() => window.DEMO_RUN())) say(r.startsWith("PASS"), `${size}: ${r.slice(5)}`); say(!p.errors.length, `${size}: no script errors ${p.errors.join("; ")}`); }
    if (which === "after") lines.push(`INFO ${size}: a myBHW question that isn't a refill shows in the inbox: ${await p.evaluate(() => /parking/.test(document.getElementById("inboxcols").textContent))}`);
    await p.context().close();
})));
/* A patient looked up and checked, pressed the way a person would. */
for (const size of ["computer", "phone"]) {
  const p = await open(size, { url: `${after}/bhw-front-desk.html` });
  await p.fill("#q", "madeup rivera"); await p.press("#q", "Enter"); await p.waitForSelector("#profile.show"); await p.click("#ins-run"); await p.waitForSelector(".ins-card.active"); await p.evaluate(() => scrollTo(0, 0)); await shot(p, `${size}-checked`);
  say(await p.isVisible("text=Bill first"), `${size}: look up, press Check insurance, see who to bill`); await p.context().close();
}
/* Signed out, signed in again, ended, and a lost connection. */
for (const size of ["computer", "phone"]) {
  const p = await open(size, { flags: "window.DEMO_SIGNED_OUT=1", url: `${after}/bhw-front-desk.html` });
  say(await p.isVisible("#signin") && !(await p.isVisible("#q")), `${size}: a signed-out tab shows only the sign-in prompt`); await shot(p, `${size}-signed-out`);
  await p.click("#signin-go"); await p.waitForURL(/\/crewos\?next=/); await p.waitForSelector("#loginStaff option[value=s1]", { state: "attached" }); await p.selectOption("#loginStaff", "s1"); await p.fill("#loginPin", "0000"); await p.press("#loginPin", "Enter");
  await p.waitForURL(/bhw-front-desk\.html$/); await p.waitForSelector("#col-voice .inb"); say(!(await p.isVisible("#signin")) && await p.isVisible("#q"), `${size}: signing in brings them back to Front Desk, working`);
  await p.fill("#q", "madeup rivera"); await p.press("#q", "Enter"); await p.waitForSelector("#profile.show"); say(true, `${size}: lookup works after signing in`);
  const kept = await p.evaluate(() => sessionStorage.getItem("crewos_token")); await p.fill("#g-reason", "Typed text"); await p.evaluate(() => { window.DEMO_ENDED = 1; scrollTo(0, 0); }); await p.fill("#q", "madeup"); await p.press("#q", "Enter"); await p.waitForSelector("#signin:visible"); await shot(p, `${size}-ended`);
  say(/has ended/.test(await p.textContent("#signin-title")) && await p.inputValue("#g-reason") === "Typed text" && kept === await p.evaluate(() => sessionStorage.getItem("crewos_token")), `${size}: an ended sign-in asks again and keeps the page and stored sign-in`); await p.context().close();
  const d = await open(size, { flags: "window.DEMO_DOWN=1", url: `${after}/bhw-front-desk.html` }); await d.fill("#q", "madeup"); await d.press("#q", "Enter"); await d.waitForTimeout(400);
  say(/check the connection/.test(await d.textContent("#lkstatus")) && !(await d.isVisible("#signin")), `${size}: a lost connection still says so`); await d.context().close();
}
{ const p = await open("computer", { flags: "window.DEMO_SIGNED_OUT=1", url: `${before}/bhw-front-desk.html` }); await p.fill("#q", "madeup"); await p.press("#q", "Enter"); await p.waitForTimeout(400); lines.push(`INFO before, signed out: "${await p.textContent("#lkstatus")}"`); await p.context().close(); }
{ const p = await open("computer", { url: `${before}/crewos` }); const c = p.context(); await p.setContent(`<a id=a href="${before}/bhw-front-desk.html" target="_blank" rel="noopener">x</a>`); const [n] = await Promise.all([c.waitForEvent("page"), p.click("#a")]); await n.waitForLoadState(); lines.push("INFO a new tab gets its own storage; crewOS links here with target=_blank rel=noopener"); await c.close(); }
/* Home page link keeps the sign-in, because it opens in the same tab. */
for (const size of ["computer", "phone"]) {
  const p = await open(size, { flags: "window.DEMO_SIGNED_OUT=1", url: `${home}/hq.html` }); await p.evaluate(() => sessionStorage.setItem("crewos_token", btoa(JSON.stringify({ exp: Date.now() + 9e6 })) + ".sig")); await p.reload(); await p.waitForTimeout(600);
  await p.locator(".shortcuts").scrollIntoViewIfNeeded(); await shot(p, `${size}-home`); await p.fill("#toolSearch", "insurance"); say(await p.isVisible("#toolList a[href='/bhw-front-desk.html']"), `${size}: tool search finds Front Desk`);
  await p.click(".shortcut[href='/bhw-front-desk.html']"); await p.waitForURL(/bhw-front-desk/); say(p.context().pages().length === 1 && await p.evaluate(() => Boolean(sessionStorage.getItem("crewos_token"))), `${size}: the home link keeps the person signed in`); await p.context().close();
}
/* Side by side pictures. */
const pair = async (name, a, b, w) => { const img = async (f) => `data:image/png;base64,${(await readFile(`out/${f}.png`)).toString("base64")}`; const p = await browser.newPage({ viewport: { width: w * 2 + 120, height: 600 }, deviceScaleFactor: 1.5 }); await p.setContent(`<style>body{margin:0;background:#e6e0d8;font:700 22px Montserrat,Arial,sans-serif;color:#22303a}main{display:flex;gap:40px;padding:22px 40px 40px;align-items:flex-start}img{width:${w}px;display:block;border-radius:12px;margin-top:10px}</style><main><div>Before<img src="${await img(a)}"></div><div>After<img src="${await img(b)}"></div></main>`); await p.waitForTimeout(300); await p.screenshot({ path: `out/${name}.png`, fullPage: true }); await p.close(); };
await pair("pair-computer", "computer-before", "computer-after", 900); await pair("pair-phone", "phone-before", "phone-after", 390); await pair("pair-whole-page", "computer-before-full", "computer-after-full", 620);
await browser.close(); lines.unshift(`${lines.filter((l) => l.startsWith("PASS")).length} pass, ${failed} fail`); await writeFile("out/results.txt", lines.join("\n")); console.log(lines.join("\n")); process.exit(failed ? 1 : 0);
