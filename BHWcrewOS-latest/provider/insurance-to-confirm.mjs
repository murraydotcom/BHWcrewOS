// Insurance checks that wait for a person, for the top of the Patient Registry page.
// Each row opens that patient, where the plans and the yes or no are. It reads saved
// checks and never contacts an insurer.
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = (value) => String(value || "").replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, "$2/$3/$1");
const NEXT = {
  answer: () => "Compare with the card, then answer on the patient's record.",
  billing: () => "Billing confirms which plan pays first in BHW RCM.",
  "check-again": () => "The insurance on file changed since this check. Check insurance again.",
  later: (row) => `This plan starts ${day(row.notBefore)}. Answer on or after that day.`,
};
const ORDER = ["answer", "check-again", "billing", "later"];

export function insuranceToConfirmHtml({ waiting = [], more = 0 } = {}) {
  const rows = [...waiting].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || String(b.checkedAt).localeCompare(String(a.checkedAt)));
  const head = `<div class="card-head"><div><h3>Insurance to confirm${rows.length ? ` (${rows.length}${more ? "+" : ""})` : ""}</h3><div class="privacy" style="margin-top:4px">The insurer's answer differs from what is on file for these patients.</div></div></div>`;
  if (!rows.length) return `${head}<div class="card-body" style="padding:16px 17px"><div class="privacy" style="margin:0">Nothing to confirm right now.</div></div>`;
  return `${head}<div class="card-body" style="padding:4px 17px 14px">${rows.map((row, index) => `<div style="display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;justify-content:space-between;padding:12px 0;${index ? "border-top:1px solid var(--line)" : ""}">
    <div style="flex:1 1 260px;min-width:0"><b>${esc(row.last)}, ${esc(row.first)}</b><span class="privacy" style="margin:0"> · ${esc(day(row.dateOfBirth))} · ${esc(row.bhwPatientId)}</span>
      <div style="margin-top:4px">${esc(row.changes?.[0] || row.headline)}</div><div class="privacy" style="margin-top:4px">${esc((NEXT[row.state] || NEXT.answer)(row))} Checked ${esc(new Date(row.checkedAt).toLocaleDateString("en-US", { timeZone: "America/New_York" }))} by ${esc(row.checkedBy)}.</div></div>
    <button type="button" class="btn${row.state === "answer" ? " primary" : ""}" style="min-height:44px" data-ins-open="${esc(row.bhwPatientId)}">Open patient</button></div>`).join("")}${more ? `<div class="privacy">More are saved. They show here as these are answered.</div>` : ""}</div>`;
}

/* slot: the card on the page. load(): { waiting, more }, with waiting null while the
 * Google Cloud part isn't on yet. open(id): show that patient's record. */
export function createInsuranceToConfirm({ slot, load, open }) {
  let turn = 0;
  slot.onclick = (event) => { const press = event.target.closest("[data-ins-open]"); if (press) open(press.dataset.insOpen); };
  return async function refresh() {
    const mine = ++turn;
    let html = "";
    try { const data = await load(); if (Array.isArray(data?.waiting)) html = insuranceToConfirmHtml(data); }
    catch { html = '<div class="card-head"><h3>Insurance to confirm</h3></div><div class="card-body" style="padding:16px 17px"><div class="privacy" style="margin:0">This list isn\'t available right now. Refresh the page to try again.</div></div>'; }
    if (mine !== turn) return;
    slot.innerHTML = html; slot.hidden = !html;
  };
}
