// The myBHW consent, from the consent form on the patient's registry record. Section 9 of
// "Financial responsibility and additional consents" (BHW-FIN-001) asks for the patient
// portal. The operations service keeps the myBHW consent that invitations and sign-in
// check, and only takes it from a manager or provider. Pure rules, used by
// netlify/functions/patient-registry.mjs.
const LIVE = new Set(["approved", "invited", "active"]), STOPPED = new Set(["paused", "revoked"]);
const day = (value) => { const at = new Date(value || ""); return Number.isFinite(at.getTime()) ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(at) : ""; };
export const agreedRef = (formId) => `Consent form on this record, section 9 agreed (${formId})`;
const declinedRef = (formId) => `Consent form on this record, section 9 declined (${formId})`;
const under18 = (dob, today) => !/^\d{4}-\d{2}-\d{2}$/.test(dob || "") || `${Number(dob.slice(0, 4)) + 18}${dob.slice(4)}` > today;
// Turning it off also pauses someone who was already let in. Consent alone lets nobody in.
const off = (access, consentStatus, reference, reason) => ({ consentStatus, consentEvidenceReference: reference, ...(LIVE.has(access.portalAccessStatus) ? { portalAccessStatus: "paused", disableReason: reason } : {}) });

/* `mark`: what the newest form says, { answer, date, formId } or null. Returns what to show
 * and, when the myBHW record should change, the change a manager or provider can save. */
export function portalPlan(access, mark, { dob = "", removing = "", now = new Date() } = {}) {
  const current = access || {}, today = day(now), reference = String(current.consentEvidenceReference || ""), on = current.consentStatus === "current", signed = day(current.consentedAt);
  const show = (state, change = null) => ({ state, signed: on ? signed : "", invited: LIVE.has(current.portalAccessStatus) && current.portalAccessStatus !== "approved", change });
  if (removing) return on && reference === agreedRef(removing) ? show("turn-off", off(current, "", "", "The consent form was taken off the record")) : show("keep");
  if (!mark) return show(on ? "on" : "none");
  if (mark.answer === "declined") return on && signed <= mark.date ? show("turn-off", off(current, "revoked", declinedRef(mark.formId), "The patient declined the portal on the consent form")) : show(on ? "on" : "declined");
  if (on) return show("on");
  if (under18(dob, today)) return show("under-18");
  if (STOPPED.has(current.portalAccessStatus)) return show("stopped");
  // Marked revoked by a person: only a form signed on a later day asks for it again.
  if (current.consentStatus === "revoked" && !/^Consent form on this record, section 9 declined /.test(reference) && mark.date <= day(current.updatedAt)) return show("revoked");
  return show("confirm", { consentStatus: "current", consentedAt: new Date(Math.min(Date.parse(`${mark.date}T17:00:00Z`), now.getTime())).toISOString(), consentEvidenceReference: agreedRef(mark.formId) });
}
