/* Does the visit source say the patient or caregiver agreed with the plan?
 * Kept identical in bhw-rcm-platform and BHWcrewOS. Deliberately strict: a "no"
 * only means the note says agreement is not documented, which a provider can
 * correct. A wrong "yes" would put words in the patient's mouth. */
const WHO = /\b(?:patient|pt|caregiver|parents?|mother|mom|father|dad|guardian|daughter|son|spouse|wife|husband|family|he|she|they)\b/i;
const AGREES = /\b(?:agree[sd]?|agreeable|agreeing|in agreement|amenable|on board|consent(?:s|ed) to)\b/i;
const PLAN = /\b(?:plan|treatment|recommendations?|management)\b/i;
const NOT = /\b(?:not|never|disagree[sd]?|declin\w*|refus\w*|unsure|hesitant|if|unless|whether)\b|n't\b|\?/i;

export const sentencesOf = (text) => String(text ?? "").split(/\r?\n|(?<=[.!?;])\s+(?=[A-Z0-9"“(•-])/)
  .map((line) => line.trim()).filter(Boolean);

export const isAgreementStatement = (sentence) => AGREES.test(sentence) && PLAN.test(sentence)
  && (WHO.test(sentence) || /^\W*(?:agree|in agreement|amenable)/i.test(sentence));

export const documentsPlanAgreement = (text) => sentencesOf(text)
  .some((sentence) => isAgreementStatement(sentence) && !NOT.test(sentence));
