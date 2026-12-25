// lib/medicare-wellness.js — what one Medicare (CMS HETS) answer says about the
// Annual Wellness Visit, screenings and the Medicare Advantage plan, and which
// parts of it belong on the patient's care-management record.
//
// The SAME file lives in murraydotcom/BHWcrewOS and murraydotcom/bhw-rcm-platform,
// so a check pressed in either app fills the same AWV work queue. Keep both equal.
// It makes no network calls and logs nothing.

// Only the AWV codes set AWV history. G0402 (the Welcome to Medicare IPPE) is a
// different once-per-lifetime benefit: its dates stay in preventiveServices as
// evidence but no longer count as an AWV visit or AWV eligibility date.
const AWV_CODES = ["G0438", "G0439"];

// Everything one Medicare check can ask for. A single paid request returns coverage,
// the wellness visit and the screenings together, and also hospital, skilled nursing,
// hospice, home health, kidney, therapy, rehab and mental health details. Medicare
// sends those only when they are asked for by code (CMS HETS 270/271 Companion Guide
// 16-0, November 2026, sections 7.2 to 7.28; it accepts many codes in one request). BHWcrewOS builds the same list
// from its screening catalog (lib/hets-preventive.js); a test there keeps them equal.
const MEDICARE_SERVICES = Object.freeze([
  ...["30", "MH", "47", "48", "49", "AG", "A5", "A7", "42", "45", "RN", "10", "64", "AD", "AE", "AF", "BF", "BG", "BZ", "71", "BT", "67", "CQ", "80", "CO", "BD"].map((value) => ({ system: "STC", value })),
  ...("G0101 G0476 G0402 G0403 G0404 G0405 0421U 0464U 74263 81528 G0104 G0105 G0121 G0327 G0328 82270 77078 77080 77081 G0130 " +
  "76977 80061 82465 83718 84478 G0446 82947 82950 82951 83036 71271 77067 76706 G0444 G0442 G0443 G0447 " +
  "G0473 G0445 G0102 G0103 86704 86706 87340 87341 G0499 G0472 G0567 80081 G0011 G0013 G0432 G0433 G0435 " +
  "G0475 90670 90671 90677 90684 90732 G0117 G0118").split(" ").map((value) => ({ system: "HCPCS", value })),
]);

const dashDate = (d) => {
  if (!d) return null;
  const s = String(d).replace(/[^0-9]/g, "");
  return s.length === 8 ? `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}` : null;
};
const today = () => new Date().toISOString().slice(0, 10);

function planBenefitEntries(response) {
  const entries = [];
  for (const plan of Array.isArray(response.plans) ? response.plans : []) {
    const benefits = plan && typeof plan.benefits === "object" ? plan.benefits : {};
    const invalidEntries = benefits.invalidEntries && typeof benefits.invalidEntries === "object"
      ? benefits.invalidEntries : {};
    for (const [type, items] of Object.entries(benefits)) {
      if (type === "invalidEntries" || !Array.isArray(items)) continue;
      for (const benefit of items) {
        if (benefit && typeof benefit === "object") entries.push({ type, benefit, plan });
      }
    }
    // The legacy endpoint passed through invalid payer data. Keep those entries visible
    // so the migration does not silently discard an AWV date or MA plan indicator.
    for (const [type, items] of Object.entries(invalidEntries)) {
      if (!Array.isArray(items)) continue;
      for (const benefit of items) {
        if (benefit && typeof benefit === "object") entries.push({ type, benefit, plan });
      }
    }
  }
  return entries;
}

function benefitDates(dates, prefix = "") {
  const found = [];
  if (!dates || typeof dates !== "object") return found;
  for (const [key, value] of Object.entries(dates)) {
    const kind = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      const date = dashDate(value);
      if (date) found.push({ kind, date });
    } else if (value && typeof value === "object") {
      found.push(...benefitDates(value, kind));
    }
  }
  return found;
}

function serviceIs(benefit, system, value) {
  const service = benefit && benefit.service;
  return String(service?.system || "").toUpperCase() === system &&
    String(service?.value || "").toUpperCase() === value;
}

function entityName(entity) {
  if (!entity) return "";
  if (typeof entity.name === "string") return entity.name;
  if (entity.name?.organization) return entity.name.organization;
  if (entity.name?.person) {
    return [entity.name.person.firstName, entity.name.person.lastName].filter(Boolean).join(" ");
  }
  return entity.entityName || "";
}

function displayEnum(value) {
  return String(value || "").toLowerCase().split("_").filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");
}

function parse271(r) {
  const out = { active: null, planType: "Unknown", maName: "", awvLast: null, awvNext: null, awvEligibleNow: false,
                services: [], deductible: "", note: "" };
  const entries = planBenefitEntries(r);
  const statuses = entries.filter(({ type }) => type === "statuses");
  const coverageStatuses = statuses.filter(({ benefit }) => serviceIs(benefit, "STC", "30"));
  const relevantStatuses = coverageStatuses.length ? coverageStatuses : statuses;
  if (relevantStatuses.some(({ benefit }) => String(benefit.status || "").startsWith("ACTIVE"))) {
    out.active = true;
  } else if (relevantStatuses.some(({ benefit }) => String(benefit.status || "").startsWith("INACTIVE"))) {
    out.active = false;
  } else if (entries.some(({ type, benefit }) =>
    !["cannotProcess", "exclusions", "nonCovered"].includes(type) && serviceIs(benefit, "STC", "30"))) {
    out.active = true;
  }

  // CMS identifies Medicare Advantage through a service-30 contact entry carrying
  // the MA Bill Option Code and a PRIMARY_PAYER related entity.
  const payerId = String(r.payerId || r.payer?.identification || "").toUpperCase();
  const cmsMa = entries.find(({ type, benefit }) => type === "contactFollowingEntityForInformation" &&
    serviceIs(benefit, "STC", "30") &&
    (benefit.messages || []).some((message) => /MA\s+Bill\s+Option\s+Code/i.test(String(message))));
  if (payerId === "CMS" && cmsMa) {
    out.planType = "Medicare Advantage";
    const entities = Array.isArray(cmsMa.benefit.relatedEntities) ? cmsMa.benefit.relatedEntities : [];
    out.maName = entityName(entities.find((entity) => entity.type === "PRIMARY_PAYER") || entities[0]);
  }

  const deductibles = entries.filter(({ type }) => type === "deductible");
  const partBDeductibles = deductibles.filter(({ benefit }) => serviceIs(benefit, "STC", "30"));
  const deductiblePool = partBDeductibles.length ? partBDeductibles : deductibles;
  const deductible = deductiblePool.find(({ benefit }) => benefit.timePeriod === "REMAINING") || deductiblePool[0];
  if (deductible && deductible.benefit.amount !== undefined) {
    const period = displayEnum(deductible.benefit.timePeriod);
    out.deductible = `$${deductible.benefit.amount}${period ? ` (${period})` : ""}`;
  }

  const supportedStcEvidence = new Set(["67", "CQ", "80", "CO", "BD"]);
  for (const { type, benefit } of entries) {
    const service = benefit.service || {};
    const system = String(service.system || "").toUpperCase();
    const code = String(service.value || "").toUpperCase();
    if (!code || (system === "STC" && !supportedStcEvidence.has(code))) continue;
    const dates = benefitDates(benefit.dates);
    out.services.push({
      code: system === "STC" ? `STC:${code}` : code,
      serviceSystem: system,
      info: service.definition || (benefit.messages || []).join("; ") || displayEnum(type),
      dates,
    });
    if (!AWV_CODES.includes(code)) continue;
    for (const date of dates) {
      // Medicare sends past services as "service" dates (DTP 472).
      if (/^(latestVisit|service)/.test(date.kind) && !date.kind.endsWith(".end") && date.date <= today()) {
        if (!out.awvLast || date.date > out.awvLast) out.awvLast = date.date;
      } else if (!date.kind.endsWith(".end") && /benefit|eligib/i.test(date.kind)) {
        if (!out.awvNext || date.date < out.awvNext) out.awvNext = date.date;
        if (date.date <= today()) out.awvEligibleNow = true;
      }
    }
  }
  if (r.errors && r.errors.length) {
    out.note = r.errors.map((error) => error.description || error.message || error.code)
      .filter(Boolean).join(" · ").slice(0, 800);
    if (!out.note) out.note = "Eligibility request rejected by payer";
  }
  return out;
}

// Medicare pays a subsequent AWV once at least 11 full months have passed after
// the month of the last AWV (42 CFR 410.15), which is the 1st of the same month
// one year later. A day count (11 x 30.44 days) can flag a patient up to a
// month early, so the eligibility date is computed on the calendar.
function awvNextEligibleFromLast(last) {
  const match = /^(\d{4})-(\d{2})/.exec(String(last || ""));
  if (!match) return null;
  return `${Number(match[1]) + 1}-${match[2]}-01`;
}

function monthsBefore(dateText, months) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateText || ""));
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 - months, Number(match[3])));
  return date.toISOString().slice(0, 10);
}

function awvStatus(parsed, t = today()) {
  if (parsed.awvEligibleNow || (parsed.awvNext && parsed.awvNext <= t)) return "Due now";
  if (parsed.awvLast) {
    const eligible = awvNextEligibleFromLast(parsed.awvLast);
    if (eligible && eligible <= t) return "Due now";
    if (eligible && monthsBefore(eligible, 3) <= t) return "Upcoming";
    return "Recently done";
  }
  if (parsed.awvNext) return "Upcoming";
  // Active Medicare with no AWV-specific response is not proof that the AWV is
  // due. HETS omissions and Medicare Advantage history both require review.
  return "Unknown";
}

// Care-plan paperwork codes, not preventive services.
const NOT_PREVENTIVE = new Set(["G0179", "G0180"]);

// Medicare repeats a screening code for its cost, professional and technical parts.
// The tracker keeps up to 200 rows, so each code becomes one row with all its dates.
function preventiveRows(services) {
  const rows = new Map();
  for (const item of services) {
    if (NOT_PREVENTIVE.has(item.code)) continue;
    const row = rows.get(item.code);
    if (!row) { rows.set(item.code, { ...item, dates: [...item.dates] }); continue; }
    if (!row.dates.length && item.dates.length) row.info = item.info;
    for (const date of item.dates) if (!row.dates.some((d) => d.kind === date.kind && d.date === date.date)) row.dates.push(date);
  }
  return [...rows.values()];
}

// The part of a Medicare answer that belongs on the care-management record.
// The record keeps any field left out here, so nothing is blanked by accident:
//   - A failed check says so and leaves the saved wellness dates alone.
//   - A check for a coming visit saves the wellness dates, which don't depend on
//     the visit date, and leaves today's coverage status alone.
//   - A check for a past visit saves nothing: a newer answer may be on file.
function wellnessProfile({ patientId, payer = "", parsed, error = "", serviceDate = "", localDate = "", now = new Date() }) {
  if (serviceDate && localDate && serviceDate < localDate) return null;
  const forToday = !serviceDate || !localDate || serviceDate === localDate;
  const source = { bhwPatientId: patientId, payer, sourceSystem: "Stedi HETS", sourceRulesVersion: "cms-hets-2026-2-v15.1" };
  if (error) return forToday ? { ...source, coverage: "Error — see notes", coverageNotes: error.slice(0, 4000) } : null;
  const profile = { ...source };
  if (forToday) Object.assign(profile, {
    coverage: parsed.active === true ? "Active" : parsed.active === false ? "Inactive" : "Unknown",
    planType: parsed.planType,
    medicareAdvantagePlanName: parsed.maName,
    coverageCheckedAt: now.toISOString(),
    deductibleRemaining: parsed.deductible,
    coverageNotes: (parsed.note || (parsed.active == null ? "Coverage could not be determined from this response. Review eligibility before billing." : "")).slice(0, 4000),
  });
  if (forToday || parsed.awvLast || parsed.awvNext) profile.awvStatus = awvStatus(parsed);
  if (parsed.awvLast || parsed.awvNext) Object.assign(profile, {
    awvLastDate: parsed.awvLast || "",
    awvNextEligibleDate: parsed.awvNext || awvNextEligibleFromLast(parsed.awvLast) || "",
  });
  if (parsed.services.length) profile.preventiveServices = preventiveRows(parsed.services);
  return forToday || profile.awvStatus || profile.preventiveServices ? profile : null;
}

module.exports = { AWV_CODES, MEDICARE_SERVICES, dashDate, awvNextEligibleFromLast, awvStatus, parse271, planBenefitEntries, wellnessProfile };
