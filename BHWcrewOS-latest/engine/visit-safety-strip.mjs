import { clinicalAuditSummary } from "./clinical-audit.mjs";
import { requiresProviderCodingResolution } from "./coding-opportunities.mjs";
import { medicationEpaSummary } from "./medication-epa-workbench.mjs";
import { startedPriorAuths, suggestedPriorAuths } from "./prior-auth-state.mjs";

const count = (total, one, many = `${one}s`) => `${total} ${total === 1 ? one : many}`;

// What still needs attention on one visit, as short labels for the strip beside the
// note. It reports the same checks that provider sign-off uses and decides nothing.
// "Clear" is used only after the audit has run on the current note.
export function visitSafetyStrip(encounter = {}, { auditRunning = false, renewals = 0 } = {}) {
  const audit = clinicalAuditSummary(encounter.clinicalAudit);
  const auditRan = !auditRunning && audit.status !== "not_run";
  const coding = [].concat(encounter.codingRecommendations || []).filter(requiresProviderCodingResolution).length;
  // Only cases a person started count. A suggestion gets a quiet mention and no alarm.
  const pa = medicationEpaSummary(startedPriorAuths(encounter.medicationEpaCases));
  const suggested = suggestedPriorAuths(encounter.medicationEpaCases).length;
  const openWarnings = [].concat(encounter.noteDraftMeta?.warnings || []).length > 0 && !encounter.noteDraftMeta?.warningsResolved;

  const items = [
    auditRunning ? { id: "audit", level: "warning", label: "Audit running" }
      : !auditRan ? { id: "audit", level: "warning", label: "Audit needed" }
        : audit.blocking ? { id: "audit", level: "overdue", label: count(audit.blocking, "required fix", "required fixes") }
          : audit.pending ? { id: "audit", level: "warning", label: `${count(audit.pending, "finding")} to review` }
            : { id: "audit", level: "complete", label: "Audit clear" },
    coding ? { id: "coding", level: "warning", label: count(coding, "coding check") }
      : auditRan ? { id: "coding", level: "complete", label: "Coding clear" }
        : { id: "coding", level: "warning", label: "Coding not checked" },
    {
      id: "pa",
      level: pa.overdue ? "overdue" : pa.readyForStaff || renewals ? "warning" : pa.open ? "ontrack" : "complete",
      label: [
        pa.open ? `PA: ${pa.open} open` : "No open PA",
        pa.overdue ? `${pa.overdue} overdue` : "",
        pa.readyForStaff ? `${pa.readyForStaff} for staff` : "",
        renewals ? `${renewals} to renew` : "",
      ].filter(Boolean).join(" · "),
    },
  ];
  if (suggested) items.push({ id: "pa-suggested", level: "quiet", label: `${count(suggested, "possible PA", "possible PAs")} to look at` });
  if (openWarnings) items.push({ id: "warnings", level: "overdue", label: "Source warnings to review" });

  const hasNote = Boolean(String(encounter.note || "").trim());
  const hasCodes = [].concat(encounter.codes || []).length > 0;
  const nothingBlocks = auditRan && !audit.blocking && !coding && !openWarnings && hasNote && hasCodes;
  return {
    items,
    message: encounter.providerApproved ? "Provider sign-off is saved."
      : nothingBlocks ? "Nothing is blocking provider sign-off." : "",
  };
}
