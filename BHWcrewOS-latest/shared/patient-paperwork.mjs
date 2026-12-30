// What Front Desk and the Patient Registry page say about a patient's paperwork. Pure
// rules. The list of forms, the dates and the pictures come from the registry itself.
const usDay = (value) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || ""); return m ? `${m[2]}/${m[3]}/${m[1]}` : ""; };
const savedDay = (value) => { const date = new Date(value || ""); return Number.isFinite(date.getTime()) ? date.toLocaleDateString("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }) : ""; };
export const formLine = (form) => form.entry ? `${form.verb} ${usDay(form.entry.date)}` : "Not on file";
export const cardLine = (card) => card.entry ? `Added ${savedDay(card.entry.savedAt)}${card.entry.savedBy ? ` by ${card.entry.savedBy}` : ""}` : "Not on file";

// What the consent form switched on: AI transcription, and the myBHW consent. `on`: working now.
// `act`: a manager or provider still has to do something. `more` is shown beside the form.
export function consentLines(consents, portal) {
  if (!consents) return [];
  const ai = consents.aiNotes, agreed = ai.marked?.answer === "agreed", when = usDay(ai.marked?.date), signed = usDay(ai.signed);
  const notes = { id: "aiNotes", title: "AI transcription", on: false };
  if (ai.state === "on") Object.assign(notes, { on: true, words: "on", more: `Signed ${signed}. Patients are still asked at each visit.` });
  else if (ai.state === "waits-for-number") Object.assign(notes, { words: agreed ? "agreed" : ai.marked ? "declined" : "off", more: agreed ? `Agreed ${when}. It turns on when they get a BHW number.` : "" });
  else if (ai.marked?.answer === "declined") Object.assign(notes, { words: "off, declined", more: `Declined ${when}.` });
  else if (agreed && ai.reason === "revoked") Object.assign(notes, { words: "off, consent was withdrawn", more: `It was turned off ${usDay(ai.changed)}. A form signed after that day turns it back on.` });
  else Object.assign(notes, { words: "off", more: agreed ? "The form says they agreed. Save it again to turn this on." : "No signed form says they agreed." });
  const line = { id: "portal", title: "myBHW", on: false }, on = usDay(portal?.mark?.date), done = (words, more = "", act = "") => Object.assign(line, { words, more, act });
  switch (portal?.state) {
    case "on": line.on = true; done("consent on file", `Signed ${usDay(portal.signed)}. ${portal.invited ? "They have been invited." : "Inviting them is a separate step."}`); break;
    case "confirm": done("agreed, needs a manager or provider", `Agreed ${on}. A manager or provider confirms it before they can be invited.`, "Confirm myBHW consent"); break;
    case "turn-off": done("declined, still on", `Declined ${on}. A manager or provider has to turn it off.`, "Turn off myBHW"); break;
    case "declined": done("declined", on ? `Declined ${on}.` : ""); break;
    case "waits-for-number": done("agreed", `Agreed ${on}. It can be confirmed when they get a BHW number.`); break;
    case "under-18": done("under 18", `Agreed ${on}. For someone under 18, a parent gets access from the Patient Registry page.`); break;
    case "stopped": done("access was turned off", "A manager or provider can turn it back on in the Patient Registry."); break;
    case "revoked": done("consent was withdrawn", "A form signed after that day can be confirmed."); break;
    case "none": done("off", "No signed form says they agreed."); break;
    default: done(portal?.problem ? "not available right now" : "checking…", portal?.problem || "");
  }
  return [notes, line];
}

/* tone: "good" on file, "check" needs someone, "quiet" nothing to do here */
export function paperworkRows(view, problem = "", portal = null) {
  const row = (id, title, lines, badge, tone) => ({ id, title, lines, badge, tone });
  if (!view) return [["forms", "Forms"], ["cards", "ID and cards"]].map(([id, title]) => row(id, title, [problem || "Loading…"], problem ? "Not available" : "Loading", "quiet"));
  const packet = view.forms.filter((form) => form.group === "packet"), missing = packet.filter((form) => !form.entry), extra = view.forms.filter((form) => form.group !== "packet" && form.entry);
  const forms = missing.length === packet.length ? ["No new patient forms on file"] : [missing.length ? `${packet.length - missing.length} of ${packet.length} new patient forms on file` : "New patient packet on file"];
  if (missing.length && missing.length <= 2) forms.push(`Missing: ${missing.map((form) => form.label).join(", ")}`);
  if (extra.length) forms.push(`Also on file: ${extra.map((form) => form.label).join(", ")}`);
  const consents = consentLines(view.consents, portal).filter((line) => line.on || line.act || (line.id === "aiNotes" ? view.consents.aiNotes : portal)?.marked || portal?.mark), waits = consents.find((line) => line.act);
  forms.push(...consents.map((line) => `${line.title}: ${line.words}`));
  const has = (id) => view.cards.some((card) => card.id === id && card.entry), photo = has("photo-id"), front = has("insurance-front"), back = has("insurance-back");
  const need = [!photo && "ID", !front && !back ? "insurance card" : !front ? "card front" : !back ? "card back" : ""].filter(Boolean), words = need.join(", ");
  return [
    row("forms", "Forms", forms, missing.length ? `${missing.length} missing` : waits ? (portal.state === "confirm" ? "myBHW to confirm" : "myBHW still on") : "On file", missing.length || waits ? "check" : "good"),
    row("cards", "ID and cards", [`Photo ID: ${photo ? "on file" : "not on file"}`, `Insurance card: ${front && back ? "front and back on file" : front ? "front only" : back ? "back only" : "not on file"}`],
      need.length ? `${words[0].toUpperCase()}${words.slice(1)} missing` : "On file", need.length ? "check" : "good"),
  ];
}

// Says what is wrong with the form entry before it is sent. The registry checks again.
export const PACKET_FROM = "2026-11-23"; // the packet in use now, by the date on its file
export function formsProblem({ formIds = [], formDate = "", asks = [], answers = {} } = {}, today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date())) {
  if (!formIds.length) return "Tick the forms that were signed.";
  const open = asks.find((ask) => !answers[ask.id]);
  if (open) return `Choose what they marked in section ${open.section}, ${open.label}.`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(formDate)) return "Enter the date on the form.";
  return formDate > today ? "The date is in the future. Check the form." : "";
}
