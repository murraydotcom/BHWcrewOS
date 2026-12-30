// Front Desk: the chosen patient's registry record. Four rows (insurance, contact, forms,
// ID and cards) say what is on file and what still needs someone; a tap opens one to update.
// Rules live in shared/front-desk-record.mjs; saving goes through the Patient Registry.
import { PAYER_DIRECTORY, INSURANCE_TYPES, INSURANCE_TYPE_LABELS, payerDirectoryEntry } from "./shared/patient-coverage.mjs";
import { ADDRESS_FIELDS, PLAN_FIELDS, insurerSuggestions, isClosed, recordRows, usDay } from "./shared/front-desk-record.mjs";
import { paperworkRows } from "./shared/patient-paperwork.mjs";
import { cardsEditor, createPaperwork, formsEditor, wirePaperwork } from "./patient-paperwork.mjs";

const API = "/.netlify/functions/patient-registry";
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const PERSON_ID = /^(?:BHW\d{4}|TMP-\d{8}-\d{4})$/;
const ORDER_TITLE = { primary: "Pays first", secondary: "Pays second", other: "Pays third" };
const PLAN_LABEL = { payerName: "Insurance name", insuranceType: "Kind of plan", planName: "Plan name", memberId: "Member ID", groupNumber: "Group number" };

let state = null; // the patient on screen; a late answer for an earlier one is dropped

async function registry(action, values) {
  const response = await window.crewFetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...values }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw Object.assign(new Error(String(data.error || "The Patient Registry isn't available right now. Try again in a few minutes.").slice(0, 260)), { status: response.status });
  return data;
}
const target = (at) => ({ bhwPatientId: at.id, identity: at.identity });
const registryLink = (at) => `/provider/patient-registry.html?patient=${encodeURIComponent(at.id)}`;

/* ---- drawing ------------------------------------------------------------------ */

const input = (name, label, value = "", extra = "") => `<label>${esc(label)}<input name="${name}" value="${esc(value)}" autocomplete="off" ${extra}></label>`;
const select = (name, label, value, options) => `<label>${esc(label)}<select name="${name}">${options.map(([id, words]) => `<option value="${esc(id)}"${id === value ? " selected" : ""}>${esc(words)}</option>`).join("")}</select></label>`;
const CLOSE = '<button class="btn quiet" type="button" data-rec-close>Close</button>';
const actions = (at, label) => `<div class="rec-actions"><button class="btn" type="submit">${esc(label)}</button>${CLOSE}</div>`;

function planFields(order, plan) {
  return `<fieldset data-plan="${order}"><legend>${ORDER_TITLE[order]}</legend><div class="rec-grid">
    ${input(`${order}-payerName`, PLAN_LABEL.payerName, plan.payerName, 'list="rec-payers"')}
    ${select(`${order}-insuranceType`, PLAN_LABEL.insuranceType, plan.insuranceType, INSURANCE_TYPES.map((type) => [type, type ? INSURANCE_TYPE_LABELS[type] : "Not sure yet"]))}
    ${input(`${order}-memberId`, PLAN_LABEL.memberId, plan.memberId)}${input(`${order}-planName`, PLAN_LABEL.planName, plan.planName)}${input(`${order}-groupNumber`, PLAN_LABEL.groupNumber, plan.groupNumber)}
  </div></fieldset>`;
}
function insuranceForm(at) {
  const { record } = at;
  if (record.limit) return `<p>This record holds more plans than fit here.</p><p><a class="btn quiet" href="${registryLink(at)}">Update it in the Patient Registry</a></p>`;
  const shown = Object.keys(ORDER_TITLE).filter((order, index) => !index || record.plans[order].onFile), next = Object.keys(ORDER_TITLE).find((order) => !shown.includes(order));
  return `${record.flags.length ? `<ul class="rec-flags">${record.flags.map((flag) => `<li>${esc(flag)}</li>`).join("")}</ul>` : ""}
    ${shown.map((order) => planFields(order, record.plans[order])).join("")}
    ${next ? `<button class="ins-link" type="button" data-rec-plan="${next}">Add another plan</button>` : ""}
    <div class="rec-grid">${input("medicareMbi", "Medicare number, if they have one", record.medicareMbi)}</div>
    <label class="rec-tick"><input type="checkbox" name="confirmed"><span>I compared this with the card today</span></label>
    <p class="rec-hint">Without the tick, a changed plan is saved as not verified. Check insurance can verify it with the insurer.</p>
    <datalist id="rec-payers">${PAYER_DIRECTORY.filter((entry) => !entry.generic && entry.insuranceType).map((entry) => `<option value="${esc(entry.name)}"></option>`).join("")}</datalist>${actions(at, "Save insurance")}`;
}
function contactForm(at) {
  const { record } = at, older = record.address && !record.address1;
  return `${older ? `<p class="rec-hint">Address on file: ${esc(record.address)}</p>` : ""}<div class="rec-grid">${input("phone", "Phone", record.phone, 'type="tel" inputmode="tel"')}${input("email", "Email", record.email, 'type="email"')}
    ${input("address1", "Street", record.address1)}${input("address2", "Apartment or unit", record.address2)}${input("city", "City", record.city)}
    <div class="rec-two">${input("state", "State", record.state, 'maxlength="2"')}${input("postalCode", "ZIP", record.postalCode, 'inputmode="numeric" maxlength="10"')}</div></div>
    <p class="rec-hint">Texts and myBHW sign-in keep using the contact they were set up with.</p>${actions(at, "Save contact")}`;
}
function editor(at) {
  if (at.open === "insurance") return `<form data-rec-form="insurance">${insuranceForm(at)}</form>`;
  if (at.open === "contact") return `<form data-rec-form="contact">${contactForm(at)}</form>`;
  return at.open === "forms" ? formsEditor(at.paperwork, CLOSE) : cardsEditor(at.paperwork, CLOSE);
}

function draw(at, { focus = "" } = {}) {
  if (at !== state) return;
  const box = $("p-record"), { record } = at;
  if (!record) { box.innerHTML = `<div class="rec-head"><h3>Patient record</h3></div><p class="rec-note" role="status">${esc(at.message || "Loading the registry record…")}</p>`; return; }
  const rows = [...recordRows(record), ...paperworkRows(at.paperwork.view, at.paperwork.problem, at.paperwork.portal)], open = rows.filter((row) => row.tone === "check").length, closed = isClosed(record);
  box.innerHTML = `<div class="rec-head"><h3>Patient record</h3><span>${closed ? "Closed record" : open ? `${open} to update` : "Up to date"}${record.lastVerifiedAt ? `, insurance last verified ${esc(usDay(record.lastVerifiedAt))}` : ""}</span></div>
    ${at.practice ? '<p class="rec-note">Practice record. You can try each part. Nothing is stored.</p>' : ""}
    ${at.others.length ? `<p class="rec-note warn">This person also has a record under ${esc(at.others.join(" and "))}. Tell Amaris before updating either one.</p>` : ""}
    ${rows.map((row) => `<div class="rec-row"><button type="button" class="rec-tap" data-rec-open="${row.id}" aria-expanded="${at.open === row.id}" aria-controls="rec-${row.id}" ${closed ? "disabled" : ""}><b>${row.title}</b><span class="rec-lines">${row.lines.map((line) => `<span>${esc(line)}</span>`).join("")}</span><span class="rec-badge ${row.tone}">${esc(row.badge)}</span></button>
      <div class="rec-edit" id="rec-${row.id}" ${at.open === row.id ? "" : "hidden"}>${at.open === row.id ? editor(at) : ""}</div></div>`).join("")}
    <p class="rec-note" id="rec-message" role="status" aria-live="polite">${esc(at.message)}</p>
    <p class="rec-foot">${record.provider.name ? `Main provider: ${esc(record.provider.name)}${record.provider.verified ? "" : " (not verified)"}. ` : ""}<a href="${registryLink(at)}">Name, birth date and the rest are in the Patient Registry</a></p>`;
  $("profile").classList.add("has-record");
  if (focus) box.querySelector(focus)?.focus({ preventScroll: true });
}

/* ---- loading ------------------------------------------------------------------- */

async function load(at) {
  try {
    const data = await registry("desk-record", target(at));
    if (at !== state) return;
    // Typed changes stay on screen. An insurance form keeps its older version, so the
    // registry refuses it if a check updated the insurance meanwhile.
    if (at.dirty && at.record) {
      if (at.open === "insurance") { if (data.record.updatedAt !== at.record.updatedAt) say("The insurance on this record just changed. Close this part and open it again before you save."); return; }
      Object.assign(at, data); refreshPage(at); found(at); return;
    }
    Object.assign(at, data); draw(at); refreshPage(at); found(at);
  } catch (error) {
    if (at !== state) return;
    if (at.record) say(error.message); else { at.message = error.signIn ? "Sign in to see the registry record." : error.message; draw(at); }
  }
}
function say(message) { if (state) state.message = message; const box = $("rec-message"); if (box) box.textContent = message; }

// The rest of the page (referral form, Medicare check) reads the chosen patient.
function refreshPage(at) {
  const patient = window.lastPatient, primary = at.record.plans.primary;
  if (!patient || String(patient.ctl || patient.bhwPatientId).toUpperCase() !== at.id) return;
  Object.assign(patient, { phone: at.record.phone, payer: primary.payerName, member: primary.memberId, medicareMbi: at.record.medicareMbi, updatedAt: at.record.updatedAt });
}

document.addEventListener("frontdesk:patient", ({ detail: patient }) => {
  const id = String(patient?.ctl || patient?.bhwPatientId || "").toUpperCase(), box = $("p-record");
  state = null; $("profile").classList.remove("has-record"); $("ins-found").innerHTML = "";
  box.hidden = !PERSON_ID.test(id);
  if (box.hidden) { box.innerHTML = ""; return; }
  state = { id, identity: { first: patient.legalFirstName || "", last: patient.legalLastName || "", dob: patient.dob || patient.dateOfBirth || "" }, record: null, others: [], open: "", dirty: false, busy: false, message: "", found: null };
  const at = state;
  at.paperwork = createPaperwork({ id: at.id, identity: at.identity }, { portal: (values) => registry("paperwork-portal", values), say: (words) => { if (at === state) say(words); }, changed: (words) => { if (at !== state) return; if (at.dirty && at.open !== "forms") { say(words); return; } at.dirty = false; at.message = words; draw(at); } });
  draw(at); void load(at); void at.paperwork.load().then(() => { if (!at.dirty) draw(at); return at.paperwork.loadPortal(); }).then(() => { if (!at.dirty && at.paperwork.portal) draw(at); });
});
document.addEventListener("frontdesk:checked", ({ detail: check }) => {
  if (!state || (check?.patientId && check.patientId !== state.id)) return;
  state.found = check?.found || null; $("ins-found").innerHTML = ""; void load(state);
});

/* ---- updating ------------------------------------------------------------------ */

function values(form, section) {
  const read = (name) => form.elements[name]?.value.trim() ?? "";
  if (section === "insurance") return { medicareMbi: read("medicareMbi"), confirmed: form.elements.confirmed.checked, plans: Object.fromEntries([...form.querySelectorAll("[data-plan]")].map((set) => [set.dataset.plan, Object.fromEntries(PLAN_FIELDS.map((field) => [field, read(`${set.dataset.plan}-${field}`)]))])) };
  const sent = { phone: read("phone"), email: read("email") };
  // An older one-line address stays unless someone types a new one.
  if (ADDRESS_FIELDS.some((field) => read(field)) || state.record.address1) for (const field of ADDRESS_FIELDS) sent[field] = read(field);
  return sent;
}

async function submit(at, form, work) {
  if (at.busy) return;
  const button = form.querySelector("[type=submit]"), label = button.textContent;
  at.busy = true; button.disabled = true; button.textContent = "Saving…"; say("");
  try { at.message = await work(); at.dirty = false; at.open = ""; if (at === state) { draw(at); refreshPage(at); found(at); $("rec-message")?.scrollIntoView?.({ block: "nearest" }); } }
  catch (error) { if (at === state) { say(`Not saved. ${error.message}`); button.disabled = false; button.textContent = label; } }
  finally { at.busy = false; }
}
const stored = (at, words) => at.practice ? "Practice record. This is how it would look. Nothing was stored." : words;
async function save(at, section, sent, words) {
  const { record } = await registry("desk-save", { ...target(at), section, values: sent, expectedUpdatedAt: at.record.updatedAt });
  at.record = record; return stored(at, words);
}

function openPart(at, id) {
  if (at.dirty && !confirm("Close this part without saving what you typed?")) return;
  at.dirty = false; at.message = "";
  at.open = at.open === id ? "" : id; draw(at, { focus: `[data-rec-open="${id}"]` });
}

$("p-record").addEventListener("click", (event) => {
  const at = state, hit = (name) => event.target.closest(`[data-rec-${name}]`); if (!at?.record) return;
  if (hit("open")) openPart(at, hit("open").dataset.recOpen);
  else if (hit("close")) openPart(at, at.open);
  else if (hit("plan")) {
    const add = hit("plan"), order = add.dataset.recPlan, orders = Object.keys(ORDER_TITLE);
    add.insertAdjacentHTML("beforebegin", planFields(order, { insuranceType: "" }));
    const next = orders[orders.indexOf(order) + 1]; if (next) add.dataset.recPlan = next; else add.remove();
    at.dirty = true;
  }
});
$("p-record").addEventListener("input", (event) => {
  if (!state || event.target.type === "file") return; state.dirty = true;
  const name = /^(\w+)-payerName$/.exec(event.target.name || ""), entry = name && payerDirectoryEntry(event.target.value);
  if (entry?.insuranceType) event.target.form.elements[`${name[1]}-insuranceType`].value = entry.insuranceType;
});
$("p-record").addEventListener("submit", (event) => {
  const at = state, form = event.target, section = form.dataset.recForm; if (!section) return;
  event.preventDefault();
  const sent = values(form, section);
  void submit(at, form, () => save(at, section, sent, section === "contact" ? "Contact saved to the Patient Registry." : sent.confirmed ? "Insurance saved and marked verified." : "Insurance saved. Press Check insurance to verify it with the insurer."));
});
wirePaperwork($("p-record"), () => state?.paperwork, { say, redraw: () => { if (state) draw(state); } });

/* ---- what the insurance check found about the person ------------------------------ */

function found(at) {
  const box = $("ins-found"), rows = at.record && !isClosed(at.record) ? insurerSuggestions(at.record, at.found) : [];
  box.innerHTML = rows.length ? `<form class="ins-card found"><h3>${esc(at.found.from)} also has</h3>${rows.map((row) => `<label class="rec-tick"><input type="checkbox" name="${row.id}" ${row.tick ? "checked" : ""}><span><b>${esc(row.label)}:</b> ${esc(row.value)}${row.now ? `<small>The record says ${esc(row.now)}</small>` : ""}</span></label>`).join("")}
    <p>Ask the patient, then add what's right.</p><button class="btn" type="submit">Add to the patient record</button><p class="when" role="status" aria-live="polite"></p></form>` : "";
}
$("ins-found").addEventListener("submit", async (event) => {
  event.preventDefault();
  const at = state, form = event.target, note = form.querySelector("[role=status]"), button = form.querySelector("[type=submit]");
  if (!at?.record || at.busy) return;
  if (at.dirty) { note.textContent = "Save or close the part you have open on the patient record first."; return; }
  const sent = { ...(form.elements.address?.checked ? { address: at.found.address } : {}), ...(form.elements.gender?.checked ? { gender: at.found.gender } : {}), ...(form.elements.medicareMbi?.checked ? { medicareMbi: at.found.medicareMbi } : {}) };
  if (!Object.keys(sent).length) { note.textContent = "Tick what to add first."; return; }
  at.busy = true; button.disabled = true; button.textContent = "Adding…";
  try {
    const words = await save(at, "insurer", sent, "Added to the patient record.");
    if (at !== state) return;
    at.message = words; at.found = null; draw(at); refreshPage(at); $("ins-found").innerHTML = `<p class="rec-note" role="status">${esc(words)}</p>`;
  } catch (error) { if (at === state) { note.textContent = `Not added. ${error.message}`; button.disabled = false; button.textContent = "Add to the patient record"; } }
  finally { at.busy = false; }
});
