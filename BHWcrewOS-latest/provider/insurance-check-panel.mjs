// Insurance checks on a patient's registry record: the latest one, its PDF, what the
// insurer returned, any change that waits for a yes, and past checks.
//
// The SAME file lives in murraydotcom/BHWcrewOS and murraydotcom/bhw-rcm-platform.
// Keep both copies equal. It never contacts an insurer; it reads saved checks.
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = (value) => String(value || "").replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, "$2/$3/$1");
const when = (value) => new Date(value).toLocaleDateString("en-US", { timeZone: "America/New_York" });
const plain = (error) => String(error?.message || error).slice(0, 200);
const button = (label, data, primary = false) => `<button type="button" class="btn${primary ? " primary" : ""}" style="min-height:40px" ${data}>${esc(label)}</button>`;
const list = (rows) => `<ul style="margin:6px 0 0 18px;padding:0;line-height:1.6">${rows.map((row) => `<li>${esc(row)}</li>`).join("")}</ul>`;

function outcome(check) {
  const { decision, file = {} } = check;
  if (check.type === "cob") return "";
  if (decision?.auto) return file.why;
  if (decision) return `${decision.action === "apply" ? "The Patient Registry was updated" : "The Patient Registry was left as it was"} by ${decision.by}.`;
  if (file.status === "waiting" && file.notBefore && !check.canDecide) return `This plan starts ${day(file.notBefore)}. Update the registry on or after that day.`;
  return file.status === "waiting" && !check.canDecide ? "A newer check replaced this one." : file.why || "";
}

function plans(result = {}) {
  const row = (label, plan) => `<div style="display:grid;grid-template-columns:90px 1fr;gap:4px 12px;margin-top:6px"><span class="privacy" style="margin:0">${esc(label)}</span><b>${esc(plan.plan)}${plan.memberId ? `<br><span style="font-weight:500">Member ID ${esc(plan.memberId)}</span>` : ""}${plan.ends ? `<br><span style="font-weight:500">Ends ${esc(day(plan.ends))}</span>` : ""}</b></div>`;
  return [...(result.billFirst ? [row("Bill first", result.billFirst)] : []), ...(result.thenBill || []).map((plan) => row("Then", plan)), ...(result.inactive || []).map((plan) => row("Not active", plan))].join("");
}

function everything(insurers = []) {
  return insurers.map((insurer) => `<div style="margin-top:10px"><b>${esc(insurer.payer)}</b>${insurer.note ? `<div class="privacy">${esc(insurer.note)}</div>` : ""}${insurer.sections.map((section) => `<details style="border-top:1px solid var(--line)"><summary style="cursor:pointer;font-weight:600;padding:9px 0">${esc(section.title)}</summary>${section.rows.map((row) => `<div style="display:grid;grid-template-columns:minmax(100px,190px) 1fr;gap:4px 12px;padding:6px 0;overflow-wrap:anywhere"><span class="privacy" style="margin:0">${esc(row.label)}</span><span>${[row.value && `<b>${esc(row.value)}</b>`, [row.services.join(", "), ...row.lines].filter(Boolean).map(esc).join(" · ")].filter(Boolean).join("<br>") || "Listed"}</span></div>`).join("")}</details>`).join("") || '<div class="privacy">The answer held no details.</div>'}</div>`).join("");
}

export function insurancePanelHtml({ checks = [], otherIdentity = 0 } = {}, { message = "" } = {}) {
  const head = '<div class="card-head" style="padding:0 0 12px;border:0"><h3>Insurance checks</h3></div>';
  const foot = otherIdentity ? `<div class="privacy">${otherIdentity} older check${otherIdentity === 1 ? " is" : "s are"} saved under this number with a different name or birth date, so not shown.</div>` : "";
  if (!checks.length) return `${head}<div class="privacy">No saved checks yet.</div>${foot}`;
  const newest = checks[0], waiting = checks.find((check) => check.canDecide && !check.decision);
  const detail = (check) => `${check.hasDetails ? `<details data-ins-all="${esc(check.id)}" style="margin-top:10px"><summary style="cursor:pointer;font-weight:700;padding:8px 0">What the insurer returned</summary><div role="status" aria-live="polite"></div></details>` : ""}`;
  const line = (check) => `${esc(when(check.checkedAt))} · ${esc(check.reason?.label || "")} · ${esc(check.checkedBy)}`;
  const ask = waiting ? `<div class="notice" style="margin:0 0 14px"><b>${waiting.file.status === "billing" ? "More than one plan could pay first. Is this the right order?" : "New insurance to confirm. Does the card match this?"}</b>${list(waiting.file.changes || [])}<div class="actions" style="margin-top:10px">${button("Yes, update the registry", `data-ins-answer="apply" data-ins-check="${esc(waiting.id)}"`, true)}${button("No, keep it as it is", `data-ins-answer="keep" data-ins-check="${esc(waiting.id)}"`)}</div></div>` : "";
  const said = newest === waiting ? "" : outcome(newest);
  const open = !newest.decision && newest !== waiting && newest.type !== "cob" && (newest.file?.changes || []).length ? list(newest.file.changes) : "";
  const past = checks.slice(1);
  return `${head}${ask}<div><b>${esc(newest.result?.headline || "")}</b><div class="privacy" style="margin-top:3px">${line(newest)}</div>${plans(newest.result)}${open}${said ? `<div style="margin-top:8px">${esc(said)}</div>` : ""}<div class="actions" style="margin-top:10px">${button("Open the PDF", `data-ins-pdf="${esc(newest.id)}"`)}</div>${detail(newest)}</div>
    ${past.length ? `<details style="margin-top:10px;border-top:1px solid var(--line)"><summary style="cursor:pointer;font-weight:700;padding:10px 0">Past checks (${past.length})</summary>${past.map((check) => `<div style="padding:10px 0;border-top:1px solid var(--line)"><b>${esc(check.result?.headline || "")}</b><div class="privacy" style="margin-top:3px">${line(check)}${outcome(check) ? `<br>${esc(outcome(check))}` : ""}</div><div class="actions" style="margin-top:8px">${button("Open the PDF", `data-ins-pdf="${esc(check.id)}"`)}</div>${detail(check)}</div>`).join("")}</details>` : ""}
    <div role="status" aria-live="polite" class="privacy">${esc(message)}</div>${foot}`;
}

/* client: { list(id), pdf(checkId), details(checkId), answer(checkId, action) }
 * mayChange(): false while the form holds unsaved edits, which a refresh would drop
 * onChanged(): reload the registry record after its insurance changed */
export function createInsurancePanel({ client, mayChange = () => true, onChanged = async () => {} }) {
  let shown = null; // { id, data, node }: kept so a background refresh doesn't close what staff are reading
  const paint = (state, message) => { state.node.innerHTML = insurancePanelHtml(state.data, { message }); };
  const openPdf = async (id, press) => {
    // The tab opens on the press itself; phones block one that opens after a wait.
    const tab = window.open("", "_blank"); press.disabled = true;
    try {
      const { name, base64 } = await client.pdf(id);
      const url = URL.createObjectURL(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name, { type: "application/pdf" }));
      if (tab) tab.location = url; else { const link = document.createElement("a"); link.href = url; link.download = name; link.click(); }
      setTimeout(() => URL.revokeObjectURL(url), 60000); press.textContent = "Open the PDF";
    } catch { tab?.close(); press.textContent = "The PDF didn't open. Try again."; } finally { press.disabled = false; }
  };
  const openDetails = async (panel) => {
    const box = panel.querySelector("div"); if (!panel.open || panel.dataset.loaded) return;
    panel.dataset.loaded = "1"; box.innerHTML = '<div class="privacy">Loading…</div>';
    try { const data = await client.details(panel.dataset.insAll); box.innerHTML = everything(data.insurers) + (data.note ? `<div class="privacy">${esc(data.note)}</div>` : ""); }
    catch (error) { delete panel.dataset.loaded; box.innerHTML = `<div class="privacy">${esc(plain(error))} Close this and open it again to retry.</div>`; }
  };
  const answer = async (state, id, action) => {
    if (state.busy) return;
    if (!mayChange()) { paint(state, "Save or discard the changes you typed on this record first."); return; }
    state.busy = true; state.node.querySelectorAll("[data-ins-answer]").forEach((item) => { item.disabled = true; });
    let message = action === "apply" ? "The Patient Registry is updated." : "The Patient Registry stays as it was.";
    try { await client.answer(id, action); state.data = await client.list(state.id); } catch (error) { message = `Not changed. ${plain(error)}`; }
    state.busy = false;
    if (shown !== state) return;
    paint(state, message);
    if (action === "apply" && !message.startsWith("Not")) await onChanged();
  };
  return async function show(slot, patient) {
    const id = patient.bhwPatientId;
    if (shown?.id === id) slot.replaceChildren(shown.node);
    else {
      const node = document.createElement("div"); node.innerHTML = '<div class="privacy">Loading insurance checks…</div>';
      shown = { id, node, data: null }; slot.replaceChildren(node);
      const state = shown;
      node.addEventListener("click", (event) => {
        const pdf = event.target.closest("[data-ins-pdf]"), reply = event.target.closest("[data-ins-answer]");
        if (pdf) void openPdf(pdf.dataset.insPdf, pdf); else if (reply) void answer(state, reply.dataset.insCheck, reply.dataset.insAnswer);
      });
      node.addEventListener("toggle", (event) => { if (event.target.matches?.("[data-ins-all]")) void openDetails(event.target); }, true);
    }
    const state = shown;
    try { const data = await client.list(id); if (shown !== state || (data.bhwPatientId || data.patientId || id) !== id) return; const same = state.data && JSON.stringify(state.data) === JSON.stringify(data); state.data = data; if (!same) paint(state); }
    catch (error) { if (shown === state && !state.data) state.node.innerHTML = `<div class="notice"><b>Insurance checks aren't available right now.</b><br>${esc(plain(error))}</div>`; }
  };
}
