// Whether a prior authorization (PA) is a suggestion, was started by a person, or was
// marked not needed. CrewHQ suggests; only a person starts one.
//
// The decision is kept in the case's own history ("Started by ..."), because BHW Cloud
// already saves that history with who and when.

const clean = (value, max = 160) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const minute = (value) => Math.floor(new Date(value || "").getTime() / 6e4);

const MARKS = [
  ["started", "Started by "],
  ["dismissed", "Marked not needed by "],
  ["suggested", "Suggestion shown again by "],
];
const markOf = (event) => MARKS.find(([, prefix]) => String(event?.text || "").startsWith(prefix));

export function priorAuthMark(item = {}) {
  for (const event of [].concat(item.events || []).slice().reverse()) {
    const mark = markOf(event);
    if (mark) return { state: mark[0], by: clean(event.text.slice(mark[1].length)), at: event.at || "" };
  }
  return null;
}

// Anything a person entered. Cases opened by CrewHQ before staff could start one count
// as started when they hold any of this, so no work is lost from the list.
export function hasPriorAuthWork(item = {}) {
  const evidence = item.coverageEvidence || {};
  const submission = item.submission || {};
  const typedDueDate = Number.isFinite(minute(item.nextActionAt)) && Number.isFinite(minute(item.createdAt))
    && minute(item.nextActionAt) !== minute(item.createdAt) + 24 * 60;
  return (item.status || "draft") !== "draft"
    || Boolean(item.providerReview?.attested)
    || (evidence.status || "not_checked") !== "not_checked"
    || (evidence.sourceType || "none") !== "none"
    || Boolean(evidence.sourceLabel || evidence.sourceUrl || evidence.notes || evidence.verifiedBy || evidence.checkedAt)
    || (submission.method || "none") !== "none"
    || ["reference", "submittedAt", "followUpAt", "decisionAt", "expirationAt", "decisionReason", "notes"].some((field) => Boolean(submission[field]))
    || Boolean(item.payerQuestionnaire?.rawText || item.payerQuestionnaire?.source)
    || [].concat(item.questions || []).some((question) => ["provider", "staff", "staff_question"].includes(question.source) || question.disposition === "not_applicable")
    || [].concat(item.events || []).some((event) => event?.text && !markOf(event))
    || typedDueDate;
}

// "Not needed" is a person's latest word, so it also covers a case taken back after a start.
// What was entered stays on the case and returns with "Show again".
export const isPriorAuthDismissed = (item = {}) => priorAuthMark(item)?.state === "dismissed";
export const isPriorAuthStarted = (item = {}) => !isPriorAuthDismissed(item) && (priorAuthMark(item)?.state === "started" || hasPriorAuthWork(item));
export const startedPriorAuths = (cases = []) => [].concat(cases || []).filter(isPriorAuthStarted);
export const suggestedPriorAuths = (cases = []) => [].concat(cases || []).filter((item) => !isPriorAuthStarted(item) && !isPriorAuthDismissed(item));

function marked(item, state, person, now) {
  const at = new Date(now).toISOString();
  const text = `${MARKS.find(([name]) => name === state)[1]}${clean(person) || "BHW staff"}`;
  return { ...item, updatedAt: at, events: [...[].concat(item.events || []), { at, text }].slice(-50) };
}

// The 24 hours to the first follow-up run from when someone starts it, not from the visit.
export function startPriorAuth(item, person, now = new Date()) {
  if (isPriorAuthStarted(item)) return item;
  const at = new Date(now).toISOString();
  return { ...marked(item, "started", person, now), createdAt: at, nextActionAt: new Date(new Date(now).getTime() + 24 * 36e5).toISOString() };
}
export const dismissPriorAuth = (item, person, now = new Date()) => (isPriorAuthStarted(item) ? item : marked(item, "dismissed", person, now));
export const restorePriorAuth = (item, person, now = new Date()) => (isPriorAuthDismissed(item) ? marked(item, "suggested", person, now) : item);

// A case started by mistake can come off the list until a provider signs it or it goes to
// the plan. After that it ends through its stage, with the outcome recorded.
export function canTakeBackPriorAuth(item = {}) {
  const submission = item.submission || {};
  return isPriorAuthStarted(item)
    && ["draft", "provider_review"].includes(item.status || "draft")
    && !item.providerReview?.attested
    && (submission.method || "none") === "none"
    && !["reference", "submittedAt", "decisionAt", "expirationAt"].some((field) => Boolean(submission[field]));
}
export const takeBackPriorAuth = (item, person, now = new Date()) => (canTakeBackPriorAuth(item) ? marked(item, "dismissed", person, now) : item);
