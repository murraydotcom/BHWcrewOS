// Front Desk: insurance discovery for a new patient. One paid search looks for plans by
// name, birth date and state. Staff tick the ones that are the patient's, and the
// insurance check asks those plans before anything reaches the record.
const API = "/.netlify/functions/insurance-discovery", START = "/.netlify/functions/insurance-discovery-background";
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const usDay = (value) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || ""); return m ? `${m[2]}/${m[3]}/${m[1]}` : ""; };
const NEW_PERSON = /^TMP-\d{8}-\d{4}$/;
const EVERY_MS = 4000, GIVE_UP_MS = 200000, NOT_STARTED_MS = 20000;
const STATE = { active: ["Active", "good"], inactive: ["Not active", "quiet"], unknown: ["Not clear", "check"] };

let at = null; // the new patient on screen; a late answer for an earlier one is dropped
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function ask(url, body) {
  const response = await window.crewFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw Object.assign(new Error(String(data.error || "The search isn't available right now.").slice(0, 260)), { off: data.off });
  return data;
}

function planRow(plan) {
  const [words, tone] = STATE[plan.state], open = plan.state !== "inactive" && !plan.onFile;
  const small = [plan.plan, plan.memberId && `Member ID ${plan.memberId}`, plan.state === "inactive" ? plan.ends && `Ended ${usDay(plan.ends)}` : plan.begins && `Since ${usDay(plan.begins)}`, plan.onFile && "Already on the record", plan.person !== "match" && "The name or birth date needs a look"].filter(Boolean);
  const text = `<span><b>${esc(plan.payer)}</b>${small.map((line) => `<small>${esc(line)}</small>`).join("")}</span><span class="rec-badge ${tone}">${words}</span>`;
  return open ? `<label class="dis-plan"><input type="checkbox" name="plan" value="${plan.index}">${text}</label>` : `<div class="dis-plan">${text}</div>`;
}

function searchForm(label) {
  return `<div class="dis-start"><label>State they live in<input id="dis-state" value="${esc(at.state)}" maxlength="2" autocomplete="off"></label><button type="button" class="btn" data-dis-start>${label}</button></div>`;
}

function draw() {
  const box = $("ins-discover"); box.hidden = !at; if (!at) { box.innerHTML = ""; return; }
  const { search } = at, open = (search?.plans || []).filter((plan) => plan.state !== "inactive" && !plan.onFile);
  const others = search?.others ? `<p class="when">${search.others === 1 ? "1 result was" : `${search.others} results were`} for a different person and left out.</p>` : "";
  let body;
  if (at.off) body = `<p class="when">${esc(at.off)}</p>`;
  else if (!search) body = '<p class="when">Loading…</p>';
  else if (search.status === "searching") body = '<p><b>Searching…</b> This usually takes about 10 seconds and can take 2 minutes. You can leave this page. The answer is kept for today.</p>';
  else if (search.status === "unsure") body = "<p><b>No answer came back.</b> The search may still have been charged. Ask billing to look for it in Stedi before anyone searches again.</p>";
  else if (search.status === "done" && search.plans.length) body = `<form data-dis-form><p>${open.length ? "Ask the patient which of these are theirs, then tick them." : "Nothing new to add."}</p>${search.plans.map(planRow).join("")}${others}
      ${open.length ? '<button type="submit" class="btn">Check the ticked plans</button><p class="when">This asks the ticked plans and any on the record, one paid check each. It then shows who pays first.</p>' : ""}</form><details class="ins-more"><summary>Search again</summary>${searchForm("Search again")}<p class="when">This is another paid search.</p></details>`;
  else body = `${search.status === "done" ? `<p><b>No plans found.</b> This doesn't mean the patient is uninsured. Ask for the card.</p>${others}` : search.status === "failed" ? "<p><b>The search didn't finish.</b> You can try once more.</p>" : "<p>Looks for plans the patient didn't mention. Check insurance first when there's a card: it costs less and is more reliable.</p>"}${searchForm(search.status === "none" ? "Find other plans" : "Search again")}<p class="when">One search is $1.50 at Stedi's list price. A plan check is $0.30.</p>`;
  box.innerHTML = `<h3>Insurance discovery <span>New patients only</span></h3>${body}<p class="when" id="dis-note" role="status" aria-live="polite">${esc(at.note)}</p>`;
}
const say = (words) => { if (at) at.note = words; const note = $("dis-note"); if (note) note.textContent = words; };

async function look(mine) {
  try { const search = await ask(API, { patientId: mine.id }); if (mine === at) { mine.search = search; return search; } }
  catch (error) { if (mine === at) { if (error.off || error.signIn) mine.off = error.signIn ? "Sign in to use insurance discovery." : error.message; else throw error; } }
  return null;
}
// Reads the same search until it ends. Looking is free and never starts another.
async function follow(mine, started = false) {
  const from = Date.now();
  while (mine === at && Date.now() - from < GIVE_UP_MS) {
    await wait(window.DISCOVERY_WAIT_MS || EVERY_MS); if (mine !== at) return;
    let search; try { search = await look(mine); } catch { continue; }
    if (mine !== at || !search) return draw();
    // Until the new search is under way, the read still shows none, or the one before it.
    const notYet = started && search.status !== "searching" && (search.status === "none" || search.checkedAt === mine.before);
    if (notYet && Date.now() - from < NOT_STARTED_MS) { mine.search = { status: "searching", plans: [] }; continue; }
    if (search.status !== "searching") { mine.note = notYet ? "The search didn't start, so nothing was charged. Try again." : ""; return draw(); }
  }
  if (mine === at) { mine.note = "Still searching. Open this patient again in a few minutes."; draw(); }
}

document.addEventListener("frontdesk:patient", async ({ detail: patient }) => {
  const id = String(patient?.ctl || patient?.bhwPatientId || "").toUpperCase();
  at = NEW_PERSON.test(id) ? { id, state: /^[A-Z]{2}$/.test(patient.state || "") ? patient.state : "MD", search: null, note: "", off: "" } : null;
  draw(); const mine = at; if (!mine) return;
  try { const search = await look(mine); if (mine !== at) return; draw(); if (search?.status === "searching") void follow(mine); }
  catch (error) { if (mine === at) { mine.off = error.message; draw(); } }
});
document.addEventListener("frontdesk:checked", async () => { const mine = at; if (mine?.search?.status !== "done") return; try { await look(mine); } catch { return; } if (mine === at) draw(); });

$("ins-discover").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-dis-start]"), mine = at; if (!button || !mine || button.disabled) return;
  const state = $("dis-state").value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) { say("Enter the state as two letters, like MD."); return; }
  const again = mine.search.status !== "none"; button.disabled = true; mine.state = state; mine.before = mine.search.checkedAt || "";
  try { const response = await window.crewFetch(START, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ patientId: mine.id, state, ...(again ? { again: true } : {}) }) }); if (!response.ok) throw new Error(); }
  catch (error) { if (mine === at) { button.disabled = false; say(error.signIn ? "Sign in first. Nothing was searched." : "The search may not have started. Open this patient again before you press it a second time."); } return; }
  if (mine !== at) return;
  mine.note = ""; mine.search = { status: "searching", plans: [] }; draw(); void follow(mine, true);
});
$("ins-discover").addEventListener("submit", (event) => {
  event.preventDefault();
  const picked = [...event.target.querySelectorAll("[name=plan]:checked")].map((tick) => Number(tick.value));
  if (!picked.length) { say("Tick the patient's plans first."); return; }
  if (picked.length > 3) { say("Tick up to three plans at a time."); return; }
  say(""); void window.checkInsurance({ discovered: picked });
  $("insurance-verification").scrollIntoView({ block: "start", behavior: "smooth" });
});
