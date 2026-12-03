// Monthly care-management -> Charm entry packets.
//
// Turns the completed Care Management Log rows for one service month into one
// Charm entry packet per patient, across every monthly program (APCM and its
// behavioral add-ons, CCM, PCM, BHI, CoCM, CHI/PIN, RPM, RTM). Each packet
// carries what a biller needs to key the claim in Charm: payer and member ID,
// the patient's condition ICD-10 codes, the CPT/HCPCS lines with units, the
// documented minutes, the date of service and the rendering provider.
//
// Nothing here talks to Charm or a payer. A packet is "ready" only when the
// source rows are Complete, carry no open evidence gaps and pass the code
// rules below; everything else is "held" with the reason, so a person fixes
// the source row instead of the claim. Units for add-on codes are never added
// on our own: they are counted only when the row's billing path names the
// add-on, and a warning flags minutes that would support one.

import { validNpi } from "./care-billing-batch.mjs";

export const CHARM_ENTRY_SCHEMA = "bhw.care-management.charm-entry.v1";
export const CHARM_DRAFT_SCHEMA = "bhw-charm-draft/v1";

const clean = (value, maximum = 4000) => String(value ?? "").trim().slice(0, maximum);
const unique = (values) => [...new Set(values.filter(Boolean))];

// Base-code rules. minutes / deviceDays mirror CODE_REQUIREMENTS in
// netlify/functions/care-log-data.js (a test keeps the two in step).
// minDx is the fewest distinct ICD-10 codes the line must carry.
const BASE_CODES = Object.freeze({
  // Advanced Primary Care Management (APCM)
  G0556: { program: "APCM", minDx: 1 },
  G0557: { program: "APCM", minDx: 2 },
  G0558: { program: "APCM", minDx: 2, qmb: true },
  // APCM behavioral add-ons (billed only with an APCM base code)
  G0568: { program: "COCM", minutes: 70, minDx: 1, apcmAddOn: true },
  G0569: { program: "COCM", minutes: 60, minDx: 1, apcmAddOn: true },
  G0570: { program: "BHI", minutes: 20, minDx: 1, apcmAddOn: true },
  // Chronic Care Management (CCM)
  99490: { program: "CCM", minutes: 20, minDx: 2 },
  99491: { program: "CCM", minutes: 30, minDx: 2 },
  99487: { program: "CCM", minutes: 60, minDx: 2 },
  // Principal Care Management (PCM)
  99424: { program: "PCM", minutes: 30, minDx: 1 },
  99426: { program: "PCM", minutes: 30, minDx: 1 },
  // General Behavioral Health Integration (BHI)
  99484: { program: "BHI", minutes: 20, minDx: 1 },
  // Psychiatric Collaborative Care (CoCM)
  99492: { program: "COCM", minutes: 70, minDx: 1 },
  99493: { program: "COCM", minutes: 60, minDx: 1 },
  G2214: { program: "COCM", minutes: 30, minDx: 1 },
  // Community Health Integration / Principal Illness Navigation
  G0019: { program: "CHI", minutes: 60, minDx: 1 },
  G0023: { program: "PIN", minutes: 60, minDx: 1 },
  G0140: { program: "PIN-PS", minutes: 60, minDx: 1 },
  // Remote Physiologic Monitoring (RPM)
  99453: { program: "RPM", minDx: 1 },
  99445: { program: "RPM", deviceDays: 2, minDx: 1 },
  99454: { program: "RPM", deviceDays: 16, minDx: 1 },
  99470: { program: "RPM", minutes: 10, interactive: true, minDx: 1 },
  99457: { program: "RPM", minutes: 20, interactive: true, minDx: 1 },
  // Remote Therapeutic Monitoring (RTM)
  98975: { program: "RTM", minDx: 1 },
  98976: { program: "RTM", deviceDays: 16, minDx: 1 },
  98977: { program: "RTM", deviceDays: 16, minDx: 1 },
  98978: { program: "RTM", deviceDays: 16, minDx: 1 },
  98984: { program: "RTM", deviceDays: 2, minDx: 1 },
  98985: { program: "RTM", deviceDays: 2, minDx: 1 },
  98986: { program: "RTM", deviceDays: 2, minDx: 1 },
  98979: { program: "RTM", minutes: 10, interactive: true, minDx: 1 },
  98980: { program: "RTM", minutes: 20, interactive: true, minDx: 1 },
});

// Time add-ons: each unit needs a full `step` of minutes past the base code's
// threshold. `base` lists the codes the add-on may follow.
const ADD_ON_CODES = Object.freeze({
  99439: { base: ["99490"], step: 20, maxUnits: 2 },
  99437: { base: ["99491"], step: 30 },
  99489: { base: ["99487"], step: 30 },
  99425: { base: ["99424"], step: 30 },
  99427: { base: ["99426"], step: 30 },
  99494: { base: ["99492", "99493"], step: 30 },
  99458: { base: ["99457"], step: 20 },
  98981: { base: ["98980"], step: 20 },
});

const SUPPORTED_PROGRAMS = new Set(["APCM", "CCM", "PCM", "BHI", "COCM", "CHI", "PIN", "PIN-PS", "RPM", "RTM"]);
const CCM_CODES = new Set(["99490", "99491", "99487", "99439", "99437", "99489"]);
const PCM_CODES = new Set(["99424", "99425", "99426", "99427"]);
const APCM_BASE = new Set(["G0556", "G0557", "G0558"]);
const NAVIGATION_CODES = new Set(["G0019", "G0023", "G0140"]);
const COCM_CODES = new Set(["99492", "99493", "99494", "G2214"]);
const ICD10 = /^[A-TV-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?$/;

function month(value) {
  const match = clean(value, 10).match(/^(\d{4})-(\d{2})/);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return "";
  return `${match[1]}-${match[2]}`;
}

function dateOnly(value) {
  const match = clean(value, 20).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return "";
  const normalized = `${match[1]}-${match[2]}-${match[3]}`;
  const parsed = new Date(`${normalized}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === normalized ? normalized : "";
}

export function monthEndDate(serviceMonth) {
  const value = month(serviceMonth);
  if (!value) return "";
  const date = new Date(`${value}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}

function programOf(value) {
  return clean(value, 40).toUpperCase().replaceAll(" ", "");
}

export function codesFromPath(value) {
  return unique((clean(value, 200).toUpperCase().match(/\b(?:G\d{4}|\d{5})\b/g) || []));
}

export function diagnosesFrom(value) {
  return unique(clean(value, 500)
    .split(/[;,|\s]+/)
    .map((code) => clean(code, 12).toUpperCase())
    .map((code) => (/^[A-Z]\d{2}[0-9A-Z]{1,4}$/.test(code) ? `${code.slice(0, 3)}.${code.slice(3)}` : code)));
}

function patientIdOf(entry = {}) {
  return clean(entry.bhwPatientId || entry.patientId || entry.ctlNo, 20).toUpperCase();
}

function patientNameOf(entry = {}) {
  return clean(entry.patientName || clean(entry.entry, 240).split(" — ")[0], 160) || patientIdOf(entry);
}

function isMedicare(entry = {}) {
  return Boolean(entry.hasMbi) || /medicare/i.test(clean(entry.payer, 160));
}

function qmbStatusOf(entry = {}) {
  const evidence = entry.billingReadinessEvidence || {};
  return clean(entry.qmbStatus || evidence.qmbStatus, 40).toLowerCase();
}

function sourceHolds(entry, label) {
  const readiness = entry?.billingReadiness || {};
  const status = clean(entry?.status || "Open", 40).toLowerCase();
  const holds = [];
  if (status === "billed") holds.push(`${label} is already marked Billed.`);
  else if (status !== "complete") holds.push(`${label} is not marked Complete yet.`);
  for (const blocker of Array.isArray(readiness.blockers) ? readiness.blockers : []) holds.push(`${label}: ${clean(blocker, 240)}`);
  const missing = Array.isArray(readiness.missing) ? readiness.missing : (Array.isArray(entry?.gaps) ? entry.gaps : []);
  for (const gap of missing) {
    if (clean(gap, 120).toLowerCase() === "claim processing") continue;
    holds.push(`${label} is missing ${clean(gap, 240)}.`);
  }
  return holds;
}

function linesForEntry(entry, label) {
  const holds = [];
  const warnings = [];
  const evidence = entry.billingReadinessEvidence || {};
  const minutes = Number(entry.minutes) || 0;
  const deviceDays = Number(evidence.deviceDataDays) || 0;
  const diagnoses = diagnosesFrom(entry.icd || entry.primaryDx);
  const codes = codesFromPath(evidence.billingPath);
  const lines = [];

  if (!codes.length) holds.push(`${label} has no billing code selected.`);
  const badDx = diagnoses.filter((code) => !ICD10.test(code));
  if (badDx.length) holds.push(`${label} has diagnosis codes that don't look like ICD-10: ${badDx.join(", ")}.`);
  const goodDx = diagnoses.filter((code) => ICD10.test(code));

  const baseCodes = codes.filter((code) => BASE_CODES[code]);
  for (const code of codes) {
    if (BASE_CODES[code]) {
      const rule = BASE_CODES[code];
      if (rule.program !== programOf(entry.program) && !(rule.apcmAddOn && programOf(entry.program) === "APCM")) {
        holds.push(`${label}: ${code} belongs to ${rule.program}, not ${programOf(entry.program)}.`);
      }
      if (rule.minutes && minutes < rule.minutes) holds.push(`${label}: ${code} needs ${rule.minutes} minutes; ${minutes} documented.`);
      if (rule.deviceDays && deviceDays < rule.deviceDays) holds.push(`${label}: ${code} needs ${rule.deviceDays} device-data days; ${deviceDays} documented.`);
      if (rule.interactive && evidence.interactiveCommunicationCompleted !== true) holds.push(`${label}: ${code} needs an interactive communication with the patient.`);
      if (goodDx.length < rule.minDx) {
        holds.push(rule.minDx > 1
          ? `${label}: ${code} needs at least ${rule.minDx} chronic condition ICD-10 codes; ${goodDx.length} on the row.`
          : `${label}: ${code} needs a diagnosis code.`);
      }
      if (rule.qmb) {
        const qmb = qmbStatusOf(entry);
        if (qmb && qmb !== "qmb" && qmb !== "yes") holds.push(`${label}: G0558 is only for QMB patients, and the row says ${qmb}.`);
        else if (!qmb) warnings.push(`${label}: confirm QMB status before billing G0558.`);
      }
      if (["BHI", "COCM"].includes(rule.program) && goodDx.length && !goodDx.some((dx) => dx.startsWith("F"))) {
        warnings.push(`${label}: ${code} has no behavioral health (F) diagnosis on the row.`);
      }
      lines.push({ code, units: 1, rule });
    } else if (ADD_ON_CODES[code]) {
      const rule = ADD_ON_CODES[code];
      const base = baseCodes.find((value) => rule.base.includes(value));
      if (!base) {
        holds.push(`${label}: add-on ${code} needs its base code (${rule.base.join(" or ")}) on the same row.`);
        continue;
      }
      const extra = minutes - (BASE_CODES[base].minutes || 0);
      let units = Math.floor(extra / rule.step);
      if (rule.maxUnits) units = Math.min(units, rule.maxUnits);
      if (units < 1) {
        holds.push(`${label}: add-on ${code} needs ${rule.step} more minutes past ${base}; ${Math.max(extra, 0)} documented.`);
        continue;
      }
      lines.push({ code, units, rule: { program: BASE_CODES[base].program } });
    } else {
      holds.push(`${label}: ${code} isn't a code this packet knows how to check.`);
    }
  }

  // Minutes that would support an add-on the row doesn't name.
  for (const [addOn, rule] of Object.entries(ADD_ON_CODES)) {
    if (codes.includes(addOn)) continue;
    const base = baseCodes.find((value) => rule.base.includes(value));
    if (!base) continue;
    const units = Math.min(Math.floor((minutes - (BASE_CODES[base].minutes || 0)) / rule.step), rule.maxUnits || Infinity);
    if (units >= 1) warnings.push(`${label}: ${minutes} minutes could support ${units} unit${units === 1 ? "" : "s"} of ${addOn}; it isn't on the billing path, so it wasn't added.`);
  }

  return {
    holds,
    warnings,
    diagnoses: goodDx,
    lines: lines.map(({ code, units, rule }) => Object.freeze({
      sourceLogId: clean(entry.id, 160),
      program: rule.program || programOf(entry.program),
      code,
      units,
      minutes,
      deviceDays: deviceDays || 0,
      diagnoses: goodDx,
    })),
  };
}

function overlapHolds(lines) {
  const codes = new Set(lines.map((line) => line.code));
  const has = (set) => [...codes].some((code) => set.has(code));
  const holds = [];
  if (has(APCM_BASE) && (has(CCM_CODES) || has(PCM_CODES) || has(NAVIGATION_CODES))) {
    holds.push("APCM can't be billed in the same month as CCM, PCM or navigation services.");
  }
  if (has(CCM_CODES) && has(PCM_CODES)) holds.push("CCM and PCM are both on this month; bill one of them.");
  if (codes.has("99484") && has(COCM_CODES)) holds.push("BHI (99484) and CoCM are both on this month; bill one of them.");
  if (lines.some((line) => ["G0568", "G0569", "G0570"].includes(line.code)) && !has(APCM_BASE)) {
    holds.push("The APCM behavioral add-ons need an APCM base code in the same month.");
  }
  const apcmBases = [...codes].filter((code) => APCM_BASE.has(code));
  if (apcmBases.length > 1) holds.push(`More than one APCM level is on this month (${apcmBases.join(", ")}).`);
  const repeated = [...codes].filter((code) => lines.filter((line) => line.code === code).length > 1);
  if (repeated.length) holds.push(`The same code is on more than one row this month: ${repeated.join(", ")}.`);
  return holds;
}

function careNote(group, serviceMonth) {
  const label = new Date(`${serviceMonth}-01T12:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const parts = [`Care management services, ${label}.`];
  for (const entry of group.entries) {
    const program = programOf(entry.program);
    const minutes = Number(entry.minutes) || 0;
    const evidence = entry.billingReadinessEvidence || {};
    const head = [program, minutes ? `${minutes} min` : "", evidence.providerReviewedAt ? `provider reviewed ${dateOnly(evidence.providerReviewedAt)}` : ""].filter(Boolean).join(" · ");
    const activities = clean(entry.activities, 1200);
    parts.push(activities ? `${head}: ${activities}` : head);
  }
  return parts.join("\n");
}

export function buildCharmEntryPackets(entries, config = {}) {
  const serviceMonth = month(config.serviceMonth);
  if (!serviceMonth) throw new Error("A valid service month is required.");
  const dateOfService = dateOnly(config.dateOfService) || monthEndDate(serviceMonth);
  const providerName = clean(config.renderingProviderName, 160);
  const providerNpi = clean(config.renderingProviderNpi, 20).replace(/\D/g, "");
  const setupHolds = [];
  if (month(dateOfService) !== serviceMonth) setupHolds.push("The date of service must fall inside the service month.");
  if (!providerName) setupHolds.push("Enter the rendering provider.");
  if (!validNpi(providerNpi)) setupHolds.push("Enter a valid 10-digit provider NPI.");

  const groups = new Map();
  const skipped = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const program = programOf(entry?.program);
    if (month(entry?.serviceMonth || entry?.month) !== serviceMonth) continue;
    if (!SUPPORTED_PROGRAMS.has(program)) {
      if (program) skipped.push({ patientId: patientIdOf(entry), program, reason: program === "TCM" ? "TCM is billed from its face-to-face visit, not at month close." : "Not a monthly care-management program." });
      continue;
    }
    const patientId = patientIdOf(entry);
    if (!/^BHW\d{4}$/.test(patientId)) {
      skipped.push({ patientId: patientId || "unknown", program, reason: "Row isn't linked to a Patient Registry ID." });
      continue;
    }
    if (!groups.has(patientId)) groups.set(patientId, []);
    groups.get(patientId).push(entry);
  }

  const packets = [...groups.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([patientId, rows]) => {
    const holds = [];
    const warnings = [];
    const lines = [];
    for (const entry of rows) {
      const label = programOf(entry.program);
      holds.push(...sourceHolds(entry, label));
      const result = linesForEntry(entry, label);
      holds.push(...result.holds);
      warnings.push(...result.warnings);
      lines.push(...result.lines);
    }
    holds.push(...overlapHolds(lines));
    const first = rows[0] || {};
    const payer = clean(rows.map((row) => row.payer).find(Boolean), 160);
    const memberId = clean(rows.map((row) => row.memberId).find(Boolean), 80);
    if (!payer) holds.push("Insurance isn't on the Patient Registry record.");
    if (!memberId) holds.push("Member ID isn't on the Patient Registry record.");
    if (lines.some((line) => APCM_BASE.has(line.code)) && !isMedicare(first)) {
      warnings.push("APCM is a Medicare service; check that this plan covers it.");
    }
    if (lines.length) warnings.push("Check that each ICD-10 code is a current chronic condition (expected to last 12 months or more).");
    const diagnoses = unique(lines.flatMap((line) => line.diagnoses)).slice(0, 12);
    const group = { entries: rows };
    const note = careNote(group, serviceMonth);
    const status = holds.length || setupHolds.length || !lines.length ? "held" : "ready";
    if (!lines.length && !holds.length) holds.push("No billable lines on this month's rows.");
    return Object.freeze({
      patientId,
      patientName: patientNameOf(first),
      payer,
      memberId,
      medicare: isMedicare(first),
      status,
      holds: Object.freeze(unique(holds)),
      warnings: Object.freeze(unique(warnings)),
      diagnoses: Object.freeze(diagnoses),
      lines: Object.freeze(lines),
      sourceLogIds: Object.freeze(unique(rows.map((row) => clean(row.id, 160)))),
      note,
      charmDraft: Object.freeze({
        schema: CHARM_DRAFT_SCHEMA,
        approved: false,
        bhwPatientId: patientId,
        provider: providerName,
        completedAt: dateOfService,
        payer,
        visitType: "Care management (monthly)",
        note,
        codes: unique(lines.map((line) => line.code)),
        diagnoses,
        medications: [],
        orders: [],
        referrals: [],
        followUp: [],
        patientInstructions: [],
        pendingResults: [],
        returnPrecautions: [],
      }),
    });
  });

  const ready = packets.filter((packet) => packet.status === "ready");
  return Object.freeze({
    schema: CHARM_ENTRY_SCHEMA,
    serviceMonth,
    dateOfService,
    provider: Object.freeze({ name: providerName, npi: providerNpi }),
    setupHolds: Object.freeze(setupHolds),
    packets: Object.freeze(packets),
    skipped: Object.freeze(skipped),
    summary: Object.freeze({
      patients: packets.length,
      ready: setupHolds.length ? 0 : ready.length,
      held: setupHolds.length ? packets.length : packets.length - ready.length,
      readyLines: setupHolds.length ? 0 : ready.reduce((total, packet) => total + packet.lines.length, 0),
    }),
  });
}

function csv(rows) {
  if (!rows.length) return "";
  const columns = Object.keys(rows[0]);
  const value = (input) => {
    const text = String(input ?? "");
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [columns.join(","), ...rows.map((row) => columns.map((column) => value(row[column])).join(","))].join("\r\n");
}

// One row per claim line for Charm entry; held patients get one row each with
// the reasons, so the sheet doubles as the month's to-fix list.
export function charmEntryCsv(batch) {
  if (!batch || batch.schema !== CHARM_ENTRY_SCHEMA) throw new Error("A Charm entry batch is required.");
  const rows = [];
  for (const packet of batch.packets) {
    const ready = packet.status === "ready" && !batch.setupHolds.length;
    const base = {
      service_month: batch.serviceMonth,
      date_of_service: batch.dateOfService,
      patient_name: packet.patientName,
      bhw_patient_id: packet.patientId,
      payer: packet.payer,
      member_id: packet.memberId,
      rendering_provider: batch.provider.name,
      provider_npi: batch.provider.npi,
    };
    if (ready) {
      packet.lines.forEach((line, index) => rows.push({
        ...base,
        line_number: index + 1,
        program: line.program,
        cpt_hcpcs: line.code,
        units: line.units,
        minutes: line.minutes || "",
        device_days: line.deviceDays || "",
        icd10_codes: line.diagnoses.join(" "),
        entry_status: "ready-to-enter-in-charm",
        holds: "",
        review_notes: packet.warnings.join(" | "),
      }));
    } else {
      rows.push({
        ...base,
        line_number: "",
        program: unique(packet.lines.map((line) => line.program)).join(" "),
        cpt_hcpcs: packet.lines.map((line) => line.code).join(" "),
        units: "",
        minutes: "",
        device_days: "",
        icd10_codes: packet.diagnoses.join(" "),
        entry_status: "held",
        holds: [...batch.setupHolds, ...packet.holds].join(" | "),
        review_notes: packet.warnings.join(" | "),
      });
    }
  }
  return csv(rows);
}

export const careCharmPacketCodes = Object.freeze({
  base: Object.freeze(Object.keys(BASE_CODES)),
  addOns: Object.freeze(Object.keys(ADD_ON_CODES)),
  _baseRules: BASE_CODES,
});
