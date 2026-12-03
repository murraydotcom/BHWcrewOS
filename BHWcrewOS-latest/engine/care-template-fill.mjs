// Fill the Care Management Monthly Documentation Template from the Care
// Management Log.
//
// Coordinators log each encounter in the Care Management Log, which saves the
// patient's monthly rows to BHW Cloud. This turns one patient's rows for one
// service month into a fill plan for the Toolkit template, so nobody types the
// same month twice. The plan only names element ids, data-field keys and table
// rows; the page applies it. Anything the log doesn't hold is listed in
// `notFromLog` so the coordinator knows what is still theirs to complete.

import { codesFromPath, diagnosesFrom } from "./care-charm-packet.mjs";

const clean = (value, maximum = 4000) => String(value ?? "").trim().slice(0, maximum);
const unique = (values) => [...new Set(values.filter(Boolean))];

function month(value) {
  const match = clean(value, 10).match(/^(\d{4})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}` : "";
}

function dateOnly(value) {
  const match = clean(value, 20).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : "";
}

const programOf = (value) => clean(value, 40).toUpperCase().replaceAll(" ", "");

const PROGRAM_BOX = Object.freeze({ APCM: "prog-apcm", BHI: "prog-bhi", RPM: "prog-rpm", CCM: "prog-ccm", PCM: "prog-pcm", COCM: "prog-cocm" });
const APCM_RADIO = Object.freeze({ G0556: "code556", G0557: "code557", G0558: "code558" });
const BHI_RADIO = Object.freeze({ G0568: "bhi568", G0569: "bhi569", G0570: "bhi570" });
const CODE_BOX = Object.freeze({
  RPM: ["99453", "99445", "99454", "99470", "99457", "99458", "99091"],
  CCM: ["99490", "99439", "99491", "99437", "99487", "99489"],
  PCM: ["99424", "99425", "99426", "99427"],
  COCM: ["99492", "99493", "99494", "G2214"],
});

export function buildTemplateFill(entries, { serviceMonth, bhwPatientId } = {}) {
  const monthValue = month(serviceMonth);
  const patientId = clean(bhwPatientId, 20).toUpperCase();
  if (!monthValue) throw new Error("Choose the service month to fill from the care log.");
  if (!/^BHW\d{4}$/.test(patientId)) throw new Error("Choose a Patient Registry record first.");

  const rows = (Array.isArray(entries) ? entries : []).filter((entry) => (
    clean(entry?.bhwPatientId || entry?.patientId || entry?.ctlNo, 20).toUpperCase() === patientId
      && month(entry?.serviceMonth || entry?.month) === monthValue
  ));

  const checks = new Set();
  const radios = new Set();
  const fields = {};
  const tables = { conditionsTable: [], ccmConditionsTable: [], commLogTable: [] };
  const notFromLog = new Set([
    "condition names (the log keeps ICD-10 codes only)",
    "whether each condition is expected to last 12 months or more, and its risk",
    "care plan goals and transitions",
  ]);
  const set = (key, value) => {
    const text = clean(value, 2000);
    if (text && !fields[key]) fields[key] = text;
  };

  const diagnoses = unique(rows.flatMap((entry) => diagnosesFrom(entry.icd || entry.primaryDx)));
  const programs = unique(rows.map((entry) => programOf(entry.program)));

  for (const entry of rows) {
    const program = programOf(entry.program);
    const evidence = entry.billingReadinessEvidence || {};
    const codes = codesFromPath(evidence.billingPath);
    const minutes = Number(entry.minutes) || 0;

    if (PROGRAM_BOX[program]) checks.add(PROGRAM_BOX[program]);
    for (const code of codes) {
      if (APCM_RADIO[code]) radios.add(APCM_RADIO[code]);
      if (BHI_RADIO[code]) { radios.add(BHI_RADIO[code]); checks.add("prog-bhi"); }
      if ((CODE_BOX[program] || []).includes(code)) checks.add(`${program.toLowerCase()}-${code.toLowerCase()}`);
    }

    if (dateOnly(evidence.consentDate)) set("consent-date", dateOnly(evidence.consentDate));
    if (evidence.initiatingVisitStatus === "complete") {
      radios.add("init-done");
      set("initvisit-date", dateOnly(evidence.initiatingVisitDate));
    } else if (evidence.initiatingVisitStatus === "not-required") {
      radios.add("init-na");
    }

    if (program === "CCM" && minutes) set("ccm-minutes", String(minutes));
    if (program === "PCM") {
      if (minutes) set("pcm-minutes", String(minutes));
      set("pcm-icd10", diagnosesFrom(entry.icd || entry.primaryDx)[0]);
    }
    if (program === "COCM" && minutes) set("cocm2-minutes", String(minutes));
    if (program === "RPM" && Number(evidence.deviceDataDays)) set("rpm-txdays", String(Number(evidence.deviceDataDays)));

    const activities = clean(entry.activities, 1200);
    if (activities || dateOnly(entry.lastContact)) {
      tables.commLogTable.push([
        dateOnly(entry.lastContact),
        `${program}${minutes ? ` · ${minutes} min` : ""}`,
        clean(evidence.assignedPerson, 120),
        activities,
      ]);
    }
  }

  for (const code of diagnoses) {
    tables.conditionsTable.push(["", code, "", ""]);
    if (programs.includes("CCM")) tables.ccmConditionsTable.push(["", code, "", ""]);
  }

  const [year, monthNumber] = monthValue.split("-");
  set("svcmonth", `${monthNumber}/${year}`);

  if (!rows.length) notFromLog.add("everything: no care log rows for this patient and month");
  if (programs.includes("RPM")) notFromLog.add("RPM device and monitoring period");
  if (programs.includes("BHI") || programs.includes("COCM")) notFromLog.add("behavioral care team roles and rating scale");

  return Object.freeze({
    patientId,
    serviceMonth: monthValue,
    rowCount: rows.length,
    programs: Object.freeze(programs),
    checks: Object.freeze([...checks]),
    radios: Object.freeze([...radios]),
    fields: Object.freeze(fields),
    tables: Object.freeze(tables),
    sourceLogIds: Object.freeze(unique(rows.map((entry) => clean(entry.id, 160)))),
    notFromLog: Object.freeze([...notFromLog]),
  });
}
