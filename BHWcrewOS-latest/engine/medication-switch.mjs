import { medications as medicationReference } from "../assets/medication-reference.mjs";

const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

// Words in the reference list that describe a product rather than name a drug.
const REFERENCE_WORDS_NOT_NAMES = new Set([
  "acid", "auto-injector", "carbonate", "chloride", "delayed-release", "esters", "ethyl", "generic",
  "glycol", "injection", "legacy", "low-dose", "monohydrate", "mononitrate", "nasal", "oral", "pamoate",
  "potassium", "sodium", "sublingual", "succinate", "sulfate", "tablets", "tartrate",
]);

const KNOWN_MEDICATION_WORDS = new Set(medicationReference
  .flatMap(([, generic, brand]) => `${generic} ${brand}`.toLowerCase().split(/[^a-z0-9-]+/))
  .filter((word) => /^[a-z][a-z-]{3,}$/.test(word) && !REFERENCE_WORDS_NOT_NAMES.has(word)));

const SWITCH_VERB = /\b(?:switch(?:ed|ing)?|chang(?:e|ed|ing)|transition(?:ed|ing)?|cross[- ]?taper(?:ed|ing)?|replac(?:e|ed|ing))\b/gi;
const NOT_DONE_OR_PAST = /(?:\b(?:not|never|no|without|declin\w*|refus\w*|defer\w*|previously|formerly)|n['’]t)\s+(?:(?:a|any|to|be|been|being|was|were|the|yet|medication)\s+)*$/i;
// "changed due to nausea to ..." : these words use "to" without naming a new drug.
const TO_BELONGS_TO_PHRASE = /\b(?:due|secondary|prior|up|able|unable|allerg(?:y|ic)|respon(?:se|d|ding)|intoleran(?:ce|t)|according|related|need(?:s|ed)?|wants?|plans?|likes?)\s+$/i;
const NON_DRUG_SUBJECT = "pharmacy|insurance|payer|coverage|provider|prescriber|clinic|appointments?|visits?|diet|schedule|school|jobs?|shifts?";
const NON_DRUG_SUBJECT_BEFORE_TARGET = new RegExp(`\\b(?:${NON_DRUG_SUBJECT})\\b`, "i");
const NON_DRUG_SUBJECT_BEFORE_VERB = new RegExp(`\\b(?:${NON_DRUG_SUBJECT})\\s+(?:(?:is|was|has|have|been|being)\\s+)*$`, "i");
const LEADING_DESCRIPTION = /^(?:a|an|the|using|taking|trial\s+of|new|generic|brand(?:[- ]name)?|oral|injectable|long[- ]acting|extended[- ]release|once[- ](?:daily|weekly))\s+/i;

const TIMING = "once|twice|three|four|every|each|daily|nightly|weekly|biweekly|monthly|hourly|bid|tid|qid|qhs|qam|qpm|qd|prn|as|at|before|after|with|without|morning|mornings|noon|afternoon|evening|evenings|night|nights|bedtime|breakfast|lunch|dinner|meals?|food|days?|weeks?|months?|am|pm";
const NOT_A_DRUG_NAME = new RegExp(`^(?:${TIMING}|${NON_DRUG_SUBJECT}|`
  + "a|an|the|this|that|it|its|them|these|those|her|his|their|my|our|same|different|another|other|any|new|alternative|either|home|"
  + "higher|lower|half|full|low|high|maximum|minimum|dose|doses|dosing|dosage|strength|frequency|timing|time|"
  + "generic|brand|brand-name|formulation|form|version|oral|liquid|solution|suspension|tablets?|capsules?|pills?|patch|cream|ointment|gel|injections?|injectable|er|xr|sr|ir|xl|cr|la|extended|extended-release|immediate|immediate-release|delayed-release|long-acting|"
  + "medications?|medicines?|meds?|drugs?|therapy|therapies|treatments?|regimen|plan|care|telehealth|virtual|remote|in-person|"
  + "medicare|medicaid|to|for|from|and|or|if|when|while|not|no|be|get|see|"
  + "reduce|improve|help|avoid|address|manage|treat|minimize|prevent|better|target|optimize|control|decrease|increase|support|allow|assess|determine|match|align|take|use|try|"
  + "mediterranean|vegetarian|vegan|gluten-free|low-sodium|low-carb|water|exercise|yoga"
  + ")$", "i");

const TARGET_ENDS_AT = /[,;]|\s(?:from|due|because|for|if|and|or|given|since|after|before|instead|starting|beginning|to|while|until|when|today|tomorrow|in|on|per|then|but|which|that|by)\s/i;
const DOSE = /\s\d[\d,.]*(?:\s*[-/]\s*\d[\d,.]*)?\s*(?:mcg|mg|g|ml|units?|iu|tablets?|capsules?|puffs?)\b.*$/i;

const words = (value) => clean(value).toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);

export function namesKnownMedication(value = "") {
  return words(value).some((word) => KNOWN_MEDICATION_WORDS.has(word));
}

const NOT_IDENTIFYING = /^(?:start|started|starting|begin|began|restart|restarted|resume|resumed|initiate|initiated|prescribe|prescribed|continue|continued|increase|increased|decrease|decreased|switch|switched|change|changed|add|added|trial|with|for|from|due|will|today|patient|prior|authorization|required|covered|formulary|step|therapy|quantity|limit)$/;

// A short key for the drug a medication line names, ignoring its dose and wording:
// "Start semaglutide 0.25 mg weekly" and "semaglutide 0.5 mg" both give "semaglutide".
// A line without a listed drug falls back to its first word that could be a name.
export function medicationIdentity(value = "") {
  const found = words(value);
  const known = [...new Set(found.filter((word) => KNOWN_MEDICATION_WORDS.has(word)))].sort();
  if (known.length) return known.join("+");
  return found.find((word) => /^[a-z][a-z-]{2,}$/.test(word) && !NOT_IDENTIFYING.test(word) && !NOT_A_DRUG_NAME.test(word)) || clean(value).toLowerCase();
}

// Reads the drug named at the start of `value`: "fluoxetine 20 mg daily for anxiety".
function readMedication(value = "") {
  // Keep "fluoxetine, 20 mg" together, and drop asides such as "(semaglutide)".
  let phrase = ` ${clean(value)} `.replace(/\([^)]*\)/g, " ").replace(/,(?=\s*\d)/g, " ").replace(/\s+/g, " ");
  phrase = clean(phrase.split(TARGET_ENDS_AT)[0]);
  while (LEADING_DESCRIPTION.test(phrase)) phrase = phrase.replace(LEADING_DESCRIPTION, "");
  phrase = phrase.replace(/[\s.:]+$/, "");
  const firstWord = phrase.match(/^[a-z][a-z0-9-]*/i)?.[0] || "";
  // No drug name ends in "ing" ("started having headaches").
  if (firstWord.length < 3 || /ing$/i.test(firstWord) || /^(?:once|twice)-/i.test(firstWord) || NOT_A_DRUG_NAME.test(firstWord)) return null;

  const doseFrequency = clean(phrase.match(DOSE)?.[0]);
  const nameWords = [];
  for (const word of clean(phrase.replace(DOSE, "")).split(" ")) {
    if (/^\d/.test(word) || (nameWords.length && new RegExp(`^(?:${TIMING})$`, "i").test(word))) break;
    nameWords.push(word);
  }
  // "night shift", "high school", "Main Street pharmacy"
  if (nameWords.some((word) => NON_DRUG_SUBJECT_BEFORE_TARGET.test(word)) || /\b(?:dos(?:e|es|ing)|diet|program|street)$/i.test(nameWords.join(" "))) return null;
  return { name: nameWords.slice(0, 5).join(" "), doseFrequency, text: phrase };
}

function isContinued(text, name) {
  const first = words(name)[0];
  return new RegExp(`\\bcontinu(?:e|es|ed|ing)\\s+(?:on\\s+|taking\\s+|with\\s+)?${first}\\b`, "i").test(text);
}

/**
 * The new drug in a documented switch, or null when the text is not a switch to
 * a different drug. A new dose, time of day or form of the same drug is not one.
 */
export function medicationSwitchTarget(value = "") {
  const text = clean(value);
  for (const match of text.matchAll(SWITCH_VERB)) {
    const before = text.slice(0, match.index);
    if (NOT_DONE_OR_PAST.test(before) || NON_DRUG_SUBJECT_BEFORE_VERB.test(before)) continue;
    const rest = text.slice(match.index + match[0].length).split(/;|\.(?=\s|$)/)[0];
    const connector = /^replac/i.test(match[0]) ? /\b(?:with|by)\b/gi
      : /^cross/i.test(match[0]) ? /\b(?:to|onto|with)\b/gi
        : /\b(?:to|onto)\b/gi;
    const link = [...rest.matchAll(connector)].find((item) => !TO_BELONGS_TO_PHRASE.test(rest.slice(0, item.index)));
    if (!link) continue;
    const replaced = rest.slice(0, link.index);
    if (NON_DRUG_SUBJECT_BEFORE_TARGET.test(replaced)) continue;
    const after = rest.slice(link.index + link[0].length);
    const target = readMedication(after);
    if (!target || isContinued(text, target.name)) continue;
    const targetWord = words(target.name)[0];
    const oldDrug = `${replaced} ${after.match(/\bfrom\s+(.*)$/i)?.[1] || ""}`;
    // "Metoprolol switched to metoprolol succinate": the old drug opens the sentence.
    if (words(oldDrug).includes(targetWord) || (!clean(replaced) && words(before)[0] === targetWord)) continue;
    return target;
  }
  return null;
}

/**
 * The new drug when one sentence stops a drug and starts another without the
 * word "switch": "Stop sertraline and start fluoxetine 20 mg". Only drugs in the
 * medication reference, or text with a dose, count here.
 */
export function medicationStartedAfterStop(value = "") {
  const text = clean(value);
  const match = text.match(/\b(?:stop(?:ped|ping)?|discontinu(?:e|ed|ing)|hold(?:ing)?)\b(.*?)\b(?:start(?:ed|ing)?|begin(?:ning)?|began|initiat(?:e|ed|ing))\s+(.+)$/i);
  if (!match || NOT_DONE_OR_PAST.test(text.slice(0, text.length - match[2].length).replace(/\S+\s*$/, ""))) return null;
  const target = readMedication(match[2]);
  if (!target || (!target.doseFrequency && !namesKnownMedication(target.name))) return null;
  return words(match[1]).includes(words(target.name)[0]) ? null : target;
}

/** A switch sentence that names a recognized drug, for finding medication lines in a note. */
export function isRecognizedMedicationSwitch(value = "") {
  return Boolean(medicationSwitchTarget(value)) && namesKnownMedication(value);
}
