// Signed forms, photo ID and insurance card pictures on a patient's registry record.
// Used by Front Desk and the Patient Registry page. The browser talks to the registry's
// Google Cloud service directly, so pictures never pass through this website's server.
import { createEncounterCloudClient } from "./provider/cloud-queue.mjs";
import { cardLine, formLine, formsProblem } from "./shared/patient-paperwork.mjs";

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const NOT_ON = "This turns on after the Google Cloud update.";
const MAX_BYTES = 740_000, EDGE = 1800;

/* ---- the registry --------------------------------------------------------------- */

let cloud = null;
async function send(person, action, more = {}) {
  cloud ||= await createEncounterCloudClient();
  if (!cloud) throw new Error("The Patient Registry isn't connected right now.");
  try { return await cloud.patientPaperwork(person.id, { action, identity: person.identity, ...more }); }
  catch (error) { throw error.status === 404 && /^not found$/i.test(error.message) ? new Error(NOT_ON) : error; }
}

/* ---- pictures ------------------------------------------------------------------- */

const base64Of = (blob) => new Promise((done, stop) => { const reader = new FileReader(); reader.onload = () => done(String(reader.result).split(",")[1] || ""); reader.onerror = () => stop(new Error("This file couldn't be read. Try again.")); reader.readAsDataURL(blob); });
// A phone photo is several megabytes. The card stays easy to read at this size.
async function readable(file) {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    if (file.size > MAX_BYTES) throw new Error("This PDF is too large. Take a photo of the card instead.");
    return file;
  }
  let picture;
  try { picture = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { throw new Error("This file couldn't be opened as a photo. Use a JPEG, PNG or PDF."); }
  const canvas = document.createElement("canvas");
  for (const [edge, quality] of [[EDGE, 0.85], [EDGE, 0.7], [1400, 0.7], [1100, 0.6]]) {
    const scale = Math.min(1, edge / Math.max(picture.width, picture.height));
    canvas.width = Math.round(picture.width * scale); canvas.height = Math.round(picture.height * scale);
    canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", quality));
    if (blob && blob.size <= MAX_BYTES) { picture.close?.(); return blob; }
  }
  throw new Error("This photo is too large. Take it again from a little farther away.");
}

/* ---- one patient's paperwork ---------------------------------------------------- */

// `person`: { id, identity: { first, last, dob } }. `changed(message)` runs after a save,
// `say(message)` shows a problem without redrawing.
export function createPaperwork(person, { changed, say }) {
  const at = { view: null, problem: "", practice: false, second: false, local: new Map(), busy: false };
  const take = (answer) => { at.view = answer.paperwork; at.practice = answer.practice; at.problem = ""; };
  // BHW0000: shows how it would look, in this tab only.
  const pretend = (action, sent) => {
    const entry = (more) => ({ id: `practice-${Math.random()}`, savedAt: new Date().toISOString(), savedBy: "you", ...more });
    if (action === "save-forms") for (const form of at.view.forms) if (sent.formIds.includes(form.id)) form.entry = entry({ date: sent.formDate });
    if (action === "save-card") { const card = at.view.cards.find((item) => item.id === sent.kind); card.entry = entry({ mimeType: sent.mimeType }); at.local.set(card.entry.id, sent); }
    if (/^remove/.test(action)) for (const item of [...at.view.forms, ...at.view.cards]) if (item.entry?.id === sent.id) item.entry = null;
  };
  const act = async (action, sent, words) => {
    if (at.busy) return false; at.busy = true;
    try {
      if (at.practice) pretend(action, sent); else { const { mimeType, ...rest } = sent; take(await send(person, action, rest)); }
      changed(at.practice ? "Practice record. This is how it would look. Nothing was stored." : words); return true;
    } catch (error) { say(`Not saved. ${error.message}`); return false; } finally { at.busy = false; }
  };
  Object.assign(at, {
    async load() { try { take(await send(person, "read")); } catch (error) { at.view = null; at.problem = error.message; } },
    saveForms: (formIds, formDate) => act("save-forms", { formIds, formDate }, `${formIds.length === 1 ? "Form" : `${formIds.length} forms`} saved to the Patient Registry.`),
    async saveCard(kind, file) {
      const label = at.view.cards.find((card) => card.id === kind).label; say(`Saving ${label}…`);
      try { const blob = await readable(file); return await act("save-card", { kind, mimeType: blob.type || "application/pdf", base64: await base64Of(blob) }, `${label} saved to the Patient Registry.`); }
      catch (error) { say(`Not saved. ${error.message}`); return false; }
    },
    remove: (kind, id) => act(`remove-${kind}`, { id }, kind === "card" ? "Picture taken off the record." : "Form taken off the record."),
    open: async (id) => at.local.get(id) || (await send(person, "open-card", { id })).file,
  });
  return at;
}

/* ---- drawing -------------------------------------------------------------------- */

const other = (at) => at.view.otherIdentity ? `<p class="pw-warn">${at.view.otherIdentity === 1 ? "1 item is" : `${at.view.otherIdentity} items are`} saved under this number for a different name or birth date. Tell Amaris.</p>` : "";

export function formsEditor(at, close = "") {
  if (!at.view) return `<p class="pw-hint">${esc(at.problem || "Loading…")}</p>`;
  const line = (form) => `<div class="pw-form${form.entry ? " on" : ""}"><label><input type="checkbox" name="form" value="${esc(form.id)}"><span><b>${esc(form.label)}</b><small>${esc(formLine(form))}</small></span></label>${form.entry ? `<button type="button" class="pw-link" data-pw-remove="form" data-id="${esc(form.entry.id)}" aria-label="Remove ${esc(form.label)}">Remove</button>` : ""}</div>`;
  const packet = at.view.forms.filter((form) => form.group === "packet"), rest = at.view.forms.filter((form) => form.group !== "packet");
  return `<form class="pw" data-pw-forms>${other(at)}<div class="pw-head"><h4>New patient packet</h4><button type="button" class="pw-link" data-pw-all>Tick all</button></div><div data-pw-packet>${packet.map(line).join("")}</div>
    <details ${rest.some((form) => form.entry) ? "open" : ""}><summary>Other forms</summary>${rest.map(line).join("")}</details>
    <label class="pw-date">Date on the ticked forms<input type="date" name="formDate"></label>
    <div class="pw-actions"><button class="btn primary" type="submit">Save forms</button>${close}</div></form>`;
}

export function cardsEditor(at, close = "") {
  if (!at.view) return `<p class="pw-hint">${esc(at.problem || "Loading…")}</p>`;
  const cards = at.view.cards, second = at.second || cards.some((card) => card.group === "second" && card.entry);
  const pick = (card, words, camera) => `<label class="pw-pick${camera ? " camera" : ""}">${words}<input type="file" data-pw-file="${esc(card.id)}" aria-label="${words}: ${esc(card.label)}" ${camera ? 'accept="image/*" capture="environment"' : 'accept="image/*,application/pdf"'}></label>`;
  const tile = (card) => `<div class="pw-card${card.entry ? " on" : ""}"><b>${esc(card.label)}</b><small>${esc(cardLine(card))}</small><div>${card.entry ? `<button type="button" class="pw-pick open" data-pw-open="${esc(card.entry.id)}" data-label="${esc(card.label)}">Open</button>` : ""}${pick(card, card.entry ? "Retake" : "Take photo", true)}${pick(card, card.entry ? "Replace" : "Choose file", false)}${card.entry ? `<button type="button" class="pw-link" data-pw-remove="card" data-id="${esc(card.entry.id)}" aria-label="Remove ${esc(card.label)}">Remove</button>` : ""}</div></div>`;
  return `<div class="pw">${other(at)}<div class="pw-cards">${cards.filter((card) => card.group !== "second" || second).map(tile).join("")}</div>${second ? "" : '<button type="button" class="pw-link" data-pw-second>Add a second insurance card</button>'}${close ? `<div class="pw-actions">${close}</div>` : ""}</div>`;
}

function showPicture(label, file) {
  const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0)), url = URL.createObjectURL(new Blob([bytes], { type: file.mimeType }));
  const box = document.createElement("dialog"); box.className = "pw-view"; box.setAttribute("aria-label", label);
  box.innerHTML = `<div class="pw-head"><h4>${esc(label)}</h4><button type="button" class="pw-pick open">Close</button></div>${file.mimeType === "application/pdf" ? `<iframe title="${esc(label)}"></iframe>` : `<img alt="${esc(label)}">`}`;
  box.querySelector("img,iframe").src = url; box.querySelector("button").onclick = () => box.close();
  box.addEventListener("close", () => { URL.revokeObjectURL(url); box.remove(); });
  document.body.append(box); box.showModal();
}

// `get()` gives the paperwork on screen now, or null.
export function wirePaperwork(box, get, { say, redraw }) {
  addStyles();
  box.addEventListener("click", async (event) => {
    const at = get(), hit = (name) => event.target.closest(`[data-pw-${name}]`); if (!at?.view) return;
    if (hit("all")) { box.querySelectorAll("[data-pw-packet] input").forEach((tick) => { tick.checked = true; }); hit("all").dispatchEvent(new Event("input", { bubbles: true })); }
    else if (hit("second")) { at.second = true; redraw(); }
    else if (hit("remove")) { const { pwRemove: kind, id } = hit("remove").dataset; if (confirm(kind === "card" ? "Take this picture off the patient's record?" : "Take this form off the patient's record?")) await at.remove(kind, id); }
    else if (hit("open")) {
      const button = hit("open"), { pwOpen: id, label } = button.dataset; if (button.disabled) return; button.disabled = true; say("");
      try { const file = await at.open(id); if (get() === at) showPicture(label, file); } catch (error) { say(error.message); } finally { button.disabled = false; }
    }
  });
  box.addEventListener("change", (event) => {
    const at = get(), input = event.target.closest("[data-pw-file]"); if (!input) return;
    const file = input.files?.[0]; input.value = ""; if (at?.view && file) void at.saveCard(input.dataset.pwFile, file);
  });
  box.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-pw-forms]"), at = get(); if (!form) return; event.preventDefault(); if (!at?.view) return;
    const formIds = [...form.querySelectorAll("[name=form]:checked")].map((tick) => tick.value), formDate = form.elements.formDate.value, problem = formsProblem({ formIds, formDate });
    if (problem) { say(problem); return; }
    const button = form.querySelector("[type=submit]"); button.disabled = true; button.textContent = "Saving…";
    if (!await at.saveForms(formIds, formDate)) { button.disabled = false; button.textContent = "Save forms"; }
  });
}

// The Patient Registry page: the same two parts, on one panel. `busy(true)` while ticks
// wait to be saved, so the page doesn't redraw over them.
export function showPaperwork(panel, patient, { busy = () => {} } = {}) {
  if (!panel) return Promise.resolve();
  let message = "";
  const say = (words) => { message = words; const note = panel.querySelector("[role=status]"); if (note) note.textContent = words; };
  const draw = () => {
    busy(false);
    panel.innerHTML = `<div class="pw"><h3>Forms, ID and insurance cards</h3><p class="pw-note" role="status" aria-live="polite">${esc(message)}</p></div>${at.view ? `${formsEditor(at)}<div class="pw-gap"></div>${cardsEditor(at)}` : formsEditor(at)}`;
  };
  const at = createPaperwork({ id: patient.bhwPatientId, identity: { first: patient.legalFirstName, last: patient.legalLastName, dob: patient.dateOfBirth } }, { say, changed: (words) => { message = words; draw(); } });
  wirePaperwork(panel, () => at, { say, redraw: draw });
  panel.addEventListener("input", (event) => { if (event.target.closest("[data-pw-forms]")) busy(true); });
  draw(); return at.load().then(draw);
}

const STYLES = `
.pw{--pw-soft:var(--ink-soft,var(--muted));--pw-fill:var(--linen,var(--base));--pw-blue:var(--river,var(--blue));font-size:.82rem;line-height:1.45}
.pw-head{display:flex;justify-content:space-between;align-items:center;gap:12px} .pw-head h4{font-size:.85rem;margin:0}
.pw-form{display:flex;align-items:center;gap:10px;border-top:1px solid var(--line)} .pw-form label{display:flex;gap:11px;align-items:center;flex:1;min-width:0;min-height:48px;padding:6px 0;cursor:pointer}
.pw-form input{width:20px;height:20px;flex:none;margin:0;accent-color:var(--pw-blue)} .pw small{display:block;font-size:.75rem;font-weight:500;color:var(--pw-soft)} .pw-form.on small{color:#5d7050;font-weight:700} [data-theme=dark] .pw-form.on small{color:var(--sage)}
.pw-link{background:none;border:0;padding:8px 2px;font:inherit;font-size:.78rem;font-weight:600;color:var(--pw-soft);text-decoration:underline;cursor:pointer}
.pw details{border-top:1px solid var(--line)} .pw summary{font-weight:700;padding:12px 0;cursor:pointer}
.pw-date{display:block;font-weight:700;font-size:.78rem;margin-top:12px} .pw-date input{display:block;width:100%;max-width:240px;margin-top:5px;padding:11px;border:1px solid var(--line);border-radius:10px;font:inherit;font-size:.86rem;font-weight:500;background:var(--pw-fill);color:var(--ink)}
.pw-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.pw-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-bottom:4px}
.pw-card{border:1px solid var(--line);border-radius:12px;padding:12px;background:var(--pw-fill);min-width:0} .pw-card.on{border-color:var(--sage)} .pw-card>div{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
.pw-pick{position:relative;display:inline-flex;align-items:center;min-height:42px;padding:0 13px;border:1px solid var(--line);border-radius:10px;background:var(--white,var(--card));color:var(--ink);font:inherit;font-size:.78rem;font-weight:700;cursor:pointer} .pw-pick.open{border-color:var(--pw-blue)}
.pw-pick input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;font-size:0} .pw-pick:focus-within,.pw-link:focus-visible{outline:2px solid var(--ink);outline-offset:1px}
@media(hover:hover) and (pointer:fine){.pw-pick.camera{display:none}}
.pw-hint{font-size:.78rem} .pw h3{margin:0;font-size:1rem} .pw-note{font-weight:600;margin:6px 0} .pw-note:empty{display:none} .pw-gap{height:18px} .pw-warn{background:#f8f1e7;color:#22363e;border:1px solid var(--sand,var(--line));border-radius:10px;padding:9px 12px;margin:0 0 8px;font-weight:600}
.pw-view{margin:auto;border:0;border-radius:14px;padding:14px;max-width:min(94vw,900px);background:var(--white,var(--card));color:var(--ink)} .pw-view::backdrop{background:rgba(36,50,57,.6)} .pw-view img{display:block;max-width:100%;max-height:76vh;margin-top:12px;border-radius:8px} .pw-view iframe{width:min(88vw,860px);height:74vh;border:0;margin-top:12px}`;
function addStyles() {
  if (document.getElementById("pw-styles")) return;
  const style = document.createElement("style"); style.id = "pw-styles"; style.textContent = STYLES; document.head.append(style);
}
