// Toolkit template: "Fill from care log".
// Reads the selected patient's Care Management Log rows for one service month
// (BHW Cloud, through the protected care-log-data function) and fills the
// Monthly Documentation Template, so coordinators don't re-type the month.
// It only fills blank fields and adds rows; it never saves or sends anything.

import { buildTemplateFill } from "./engine/care-template-fill.mjs";

function previousMonth(now = new Date()) {
  const date = new Date(Date.UTC(now.getFullYear(), now.getMonth() - 1, 1));
  return date.toISOString().slice(0, 7);
}

async function careLogEntries(token, serviceMonth) {
  const response = await fetch("/.netlify/functions/care-log-data", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "list", program: "All", month: serviceMonth, includeSynthetic: true }),
  });
  const result = await response.json().catch(() => ({}));
  if (response.status === 401) throw new Error("CrewHQ session expired. Sign in again.");
  if (!response.ok) throw new Error(result.error || "The care log could not be read.");
  return Array.isArray(result.entries) ? result.entries : [];
}

export function applyTemplateFill(plan, doc = document) {
  let filled = 0;
  for (const id of [...plan.checks, ...plan.radios]) {
    const input = doc.getElementById(id);
    if (input && !input.checked) { input.checked = true; filled += 1; }
  }
  for (const [key, value] of Object.entries(plan.fields)) {
    const input = doc.querySelector(`#tab-template [data-field="${key}"]`);
    if (input && !String(input.value || "").trim()) { input.value = value; filled += 1; }
  }
  for (const [tableId, rows] of Object.entries(plan.tables)) {
    const table = doc.getElementById(tableId);
    if (!table) continue;
    table.querySelectorAll("tbody tr[data-from-care-log]").forEach((row) => row.remove());
    for (const values of rows) {
      window.addSimpleRow(tableId, values.length);
      const row = table.querySelector("tbody tr:last-child");
      row.dataset.fromCareLog = "true";
      row.querySelectorAll("td input[type=text]").forEach((input, index) => { input.value = values[index] || ""; });
      filled += 1;
    }
  }
  return filled;
}

function mount() {
  const monthInput = document.getElementById("careLogFillMonth");
  const button = document.getElementById("careLogFillButton");
  const status = document.getElementById("careLogFillStatus");
  const select = document.getElementById("billingPatientSelect");
  if (!monthInput || !button || !status || !select) return;
  monthInput.value = previousMonth();
  button.addEventListener("click", async () => {
    const token = sessionStorage.getItem("crewos_token") || "";
    if (!token) { status.textContent = "CrewHQ session expired. Sign in again."; return; }
    button.disabled = true;
    status.textContent = "Reading the care log…";
    try {
      const entries = await careLogEntries(token, monthInput.value);
      const plan = buildTemplateFill(entries, { serviceMonth: monthInput.value, bhwPatientId: select.value });
      if (!plan.rowCount) {
        status.textContent = `No care log rows for ${plan.patientId} in ${plan.serviceMonth}.`;
        return;
      }
      const filled = applyTemplateFill(plan);
      status.textContent = `Filled ${filled} item${filled === 1 ? "" : "s"} from ${plan.rowCount} care log row${plan.rowCount === 1 ? "" : "s"} (${plan.programs.join(", ")}). Still to complete: ${plan.notFromLog.join("; ")}.`;
    } catch (error) {
      status.textContent = error.message || String(error);
    } finally {
      button.disabled = false;
    }
  });
}

if (typeof document !== "undefined" && typeof window !== "undefined") mount();
