// What Front Desk and the Patient Registry page say about a patient's paperwork. Pure
// rules. The list of forms, the dates and the pictures come from the registry itself.
const usDay = (value) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || ""); return m ? `${m[2]}/${m[3]}/${m[1]}` : ""; };
const savedDay = (value) => { const date = new Date(value || ""); return Number.isFinite(date.getTime()) ? date.toLocaleDateString("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }) : ""; };
export const formLine = (form) => form.entry ? `${form.verb} ${usDay(form.entry.date)}` : "Not on file";
export const cardLine = (card) => card.entry ? `Added ${savedDay(card.entry.savedAt)}${card.entry.savedBy ? ` by ${card.entry.savedBy}` : ""}` : "Not on file";

/* tone: "good" on file, "check" needs someone, "quiet" nothing to do here */
export function paperworkRows(view, problem = "") {
  const row = (id, title, lines, badge, tone) => ({ id, title, lines, badge, tone });
  if (!view) return [["forms", "Forms"], ["cards", "ID and cards"]].map(([id, title]) => row(id, title, [problem || "Loading…"], problem ? "Not available" : "Loading", "quiet"));
  const packet = view.forms.filter((form) => form.group === "packet"), missing = packet.filter((form) => !form.entry), extra = view.forms.filter((form) => form.group !== "packet" && form.entry);
  const forms = missing.length === packet.length ? ["No new patient forms on file"] : [missing.length ? `${packet.length - missing.length} of ${packet.length} new patient forms on file` : "New patient packet on file"];
  if (missing.length && missing.length <= 2) forms.push(`Missing: ${missing.map((form) => form.label).join(", ")}`);
  if (extra.length) forms.push(`Also on file: ${extra.map((form) => form.label).join(", ")}`);
  const has = (id) => view.cards.some((card) => card.id === id && card.entry), photo = has("photo-id"), front = has("insurance-front"), back = has("insurance-back");
  const need = [!photo && "ID", !front && !back ? "insurance card" : !front ? "card front" : !back ? "card back" : ""].filter(Boolean), words = need.join(", ");
  return [
    row("forms", "Forms", forms, missing.length ? `${missing.length} missing` : "On file", missing.length ? "check" : "good"),
    row("cards", "ID and cards", [`Photo ID: ${photo ? "on file" : "not on file"}`, `Insurance card: ${front && back ? "front and back on file" : front ? "front only" : back ? "back only" : "not on file"}`],
      need.length ? `${words[0].toUpperCase()}${words.slice(1)} missing` : "On file", need.length ? "check" : "good"),
  ];
}

// Says what is wrong with the form entry before it is sent. The registry checks again.
export function formsProblem({ formIds = [], formDate = "" } = {}, today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date())) {
  if (!formIds.length) return "Tick the forms that were signed or filled out.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(formDate)) return "Enter the date on the form.";
  return formDate > today ? "The date is in the future. Check the form." : "";
}
