// netlify/functions/ops-data.js — dashboard payload, division walls enforced HERE.
// Returns only what the signed-in person's divisions permit. Admins see all.
 
const { DB, normalizeDivision, P, getSession, visibleDivisions, json } = require("./_lib");
const { queryOperational } = require("./lib/operational-store");
const { cloudRequest, listCloudPatients } = require("./lib/cloud-patients");
const { buildPatientDirectory } = require("./lib/crew-patient-directory");
const { operationsRequest } = require("./lib/operations-cloud");
const { awvStatus } = require("./lib/medicare-wellness");
const { canAccessAdminMaster, isAdminMasterView } = require("./lib/staff-access");
 
function shapeReferral(request) {
  const context = request.workflowContext || {};
  const terminal = request.statusCategory === "completed";
  const fromDivision = normalizeDivision(context.fromDivision || "Primary Care");
  const toDivision = normalizeDivision(context.toDivision || "Care Management");
  return {
    id: request.id || request.patientRequestId,
    title: `${context.referralType || "Referral"} → ${toDivision || "Referral team"}`,
    patient: request.bhwPatientId,
    from: fromDivision,
    to: toDivision,
    sentBy: request.createdBy || "",
    type: context.referralType || "Division Referral",
    device: context.device || "",
    details: context.details || request.summary || "",
    status: terminal ? (request.status === "closed_without_scheduling" ? "Declined/Redirect" : "Completed")
      : request.statusCategory === "received" ? "Sent" : "In Progress",
    completionNote: context.completionNote || "",
    sentDate: String(context.historicalReceivedAt || request.createdAt || "").slice(0, 10),
    completedDate: terminal ? String(request.resolvedAt || request.updatedAt || "").slice(0, 10) : "",
    updatedDate: String(request.updatedAt || request.createdAt || "").slice(0, 10),
    statusHistory: Array.isArray(request.statusHistory) ? request.statusHistory.map((entry) => ({
      action: entry.action || entry.status || "Updated",
      status: entry.status || "",
      at: entry.at || entry.createdAt || "",
      by: entry.actorName || entry.createdBy || "",
    })) : [],
    priority: request.priority === "urgent" ? "Urgent" : "Routine",
  };
}
 
function shapeHandoff(request) {
  const context = request.workflowContext || {};
  const fromDivision = normalizeDivision(context.fromDivision || "Primary Care");
  const toDivision = normalizeDivision(context.toDivision || "Front Desk");
  return {
    id: request.id || request.patientRequestId,
    title: `${fromDivision || "BHW"} → ${toDivision || "Front Desk"}`,
    patient: request.bhwPatientId,
    from: fromDivision,
    to: toDivision,
    fromStaff: request.createdBy || "",
    summary: context.details || request.summary || "",
    needs: context.needs || [],
    scheduledDate: context.scheduledDate || "",
    status: request.statusCategory === "completed" ? "Completed"
      : request.statusCategory === "waiting" ? "Scheduled"
        : request.statusCategory === "received" ? "New" : "Acknowledged",
    createdDate: String(context.historicalReceivedAt || request.createdAt || "").slice(0, 10),
    completedDate: request.statusCategory === "completed" ? String(request.resolvedAt || request.updatedAt || "").slice(0, 10) : "",
    updatedDate: String(request.updatedAt || request.createdAt || "").slice(0, 10),
    statusHistory: Array.isArray(request.statusHistory) ? request.statusHistory.map((entry) => ({
      action: entry.action || entry.status || "Updated",
      status: entry.status || "",
      at: entry.at || entry.createdAt || "",
      by: entry.actorName || entry.createdBy || "",
    })) : [],
  };
}
 
function shapeBooking(pg) {
  const p = pg.properties;
  return {
    id: pg.id,
    title: P.title(p["Booking"]),
    staff: P.rel(p["Staff"]),
    service: P.sel(p["Service Type"]),
    room: P.rel(p["Room"])[0] || null,
    date: P.date(p["Date"]),
    start: P.text(p["Start Time"]),
    end: P.text(p["End Time"]),
    division: P.sel(p["Division"]),
    status: P.sel(p["Status"]),
    notes: P.text(p["Notes"]),
    // Only an explicit canonical BHW ID can link a booking to clinical data.
    // Never match schedule patients by name or free-form notes.
    bhwPatientId: String(P.text(p["BHW Patient ID"]) || P.text(p["Patient BHW ID"]) || "").trim().toUpperCase(),
  };
}
 
exports.handler = async (event) => {
  const session = getSession(event);
  if (!session) return json(401, { error: "Sign in again" });
 
  const vis = visibleDivisions(session);
  const isAdmin = session.access === "Admin";
  const canAdminMaster = canAccessAdminMaster(session);
  if (isAdminMasterView(event.queryStringParameters?.view) && !canAdminMaster) {
    return json(403, { error: "You do not have access to Admin Master." });
  }
  const inVis = (d) => vis.includes(d);
  const unavailableControls = new Set();
  async function readControl(key) {
    try {
      return await queryOperational(key, DB[key]);
    } catch (error) {
      if (error.notionStatus !== 403 || error.notionCode !== "restricted_resource") throw error;
      unavailableControls.add(key);
      return [];
    }
  }
 
  try {
    const [staffPages, roomPages, schedulePages, resourcePages, patientRegistryResult, operationsRows, careLogRows, wellnessRows, programPlanRows, panelRows] =
      await Promise.all([
        queryOperational("staff", DB.staff),
        readControl("rooms"),
        readControl("schedule"),
        readControl("resources"),
        listCloudPatients(session)
          .then((patients) => ({ ready: true, patients, error: "" }))
          .catch((error) => ({ ready: false, patients: [], error: error.message || "Patient Registry unavailable" })),
        operationsRequest("/v1/patient-requests?source=crewos&limit=500", { actor: session }),
        canAdminMaster ? cloudRequest("/v1/care-management/logs", { actor: session }) : { logs: [] },
        cloudRequest("/v1/wellness-visits", { actor: session }),
        cloudRequest("/v1/program-care-plans", { actor: session }),
        cloudRequest("/v1/panel", { actor: session }),
      ]);
 
    const staff = staffPages.map((pg) => ({
      id: pg.id,
      name: P.title(pg.properties["Name"]),
      role: P.sel(pg.properties["Role"]),
      divisions: P.multi(pg.properties["Divisions"]),
      active: P.check(pg.properties["Active"]),
    }));
    const staffName = Object.fromEntries(staff.map((s) => [s.id, s.name]));
 
    const patientRegistry = patientRegistryResult.patients;
    const directory = patientRegistryResult.ready
      ? buildPatientDirectory(patientRegistry)
      : { patients: [], patientLabel: {} };
    const { patients, patientLabel } = directory;
 
    const rooms = roomPages.map((pg) => ({
      id: pg.id,
      name: P.title(pg.properties["Room"]),
      allowed: P.multi(pg.properties["Allowed Services"]),
      capacity: P.num(pg.properties["Capacity"]),
      active: P.check(pg.properties["Active"]),
    }));
 
    // Division workflows are records in the one Google Operations Patient
    // Requests queue, with their display context attached to the same record.
    const operationRequests = operationsRows.requests || operationsRows.patientRequests || [];
    const referrals = operationRequests
      .filter((request) => request.workflowContext?.kind === "referral")
      .map(shapeReferral).filter((r) => inVis(r.from) || inVis(r.to));
    const handoffs = operationRequests
      .filter((request) => request.workflowContext?.kind === "handoff")
      .map(shapeHandoff).filter((h) => inVis(h.from) || inVis(h.to));
 
    // Schedule: your divisions' bookings + Shared; admins see everything.
    const schedule = schedulePages
      .map(shapeBooking)
      .filter((b) => isAdmin || inVis(b.division) || b.division === "Shared")
      .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
 
    const monthKey = new Date().toISOString().slice(0, 7);
    const minuteRows = careLogRows.logs || [];
 
    // Crew Projects: posted by team leads and shown to assigned staff in My Space.
    let crewProjects = [];
    if (DB.crewProjects) {
      const cpPages = await readControl("crewProjects");
      crewProjects = cpPages.map((pg) => {
        const p = pg.properties;
        return {
          id: pg.id,
          title: P.title(p["Project"]),
          staff: P.rel(p["Staff"]),
          status: P.sel(p["Status"]),
          due: P.date(p["Due Date"]),
          summary: P.text(p["Summary"]),
        };
      });
    }
 
    let awv = null;
    if (isAdmin || vis.includes("Care Management") || vis.includes("Primary Care")) {
      awv = (wellnessRows.visits || []).map((visit) => ({
        id: visit.id,
        patient: visit.bhwPatientId,
        date: visit.date,
        status: visit.status,
        steps: visit.steps || Array(5).fill("Not Started"),
        flags: visit.flags || [],
        review: visit.review || "",
        signedBy: visit.signedBy || "",
        signedDate: visit.signedDate || "",
        miniCog: visit.miniCog,
        answers: visit.answers || Array.from({ length: 5 }, () => ({})),
      })).sort((a,b) => (b.date||"").localeCompare(a.date||""));
    }
 
    let charmed = null;
    let charmedAdult = null;
    let charmedProgram = null;
    if (isAdmin || vis.includes("CharmEd Minds")) {
      const [assessmentResult, enrollmentResult, responseResult] = await Promise.all([
        cloudRequest("/v1/charmed/assessments", { actor: session }),
        cloudRequest("/v1/charmed/program-enrollments", { actor: session }),
        cloudRequest("/v1/charmed/responses", { actor: session }),
      ]);
      const shapeAssessment = (assessment) => ({
        ...assessment,
        patient: assessment.bhwPatientId,
        patientBhwId: assessment.bhwPatientId,
        steps: assessment.steps || [],
        flags: assessment.flags || [],
        screeners: assessment.screeners || [],
        answers: assessment.answers || [],
      });
      const responsesByAssessment = new Map();
      for (const response of responseResult.responses || []) {
        if (!responsesByAssessment.has(response.assessmentId)) responsesByAssessment.set(response.assessmentId, []);
        responsesByAssessment.get(response.assessmentId).push(response);
      }
      const assessments = (assessmentResult.assessments || []).map((assessment) => ({
        ...shapeAssessment(assessment),
        responses: responsesByAssessment.get(assessment.id) || [],
      }));
      charmed = assessments.filter((assessment) => assessment.kind === "peds");
      charmedAdult = assessments.filter((assessment) => assessment.kind === "adult");
      charmedProgram = (enrollmentResult.enrollments || []).map((enrollment) => ({
        ...enrollment,
        patient: enrollment.bhwPatientId,
      }));
    }
 
    let phPlans = null;
    if (isAdmin || vis.includes("Elevated Wellness")) {
      phPlans = (programPlanRows.plans || []).filter((plan) => normalizeDivision(plan.program) === "Elevated Wellness").map((plan) => ({
        id: plan.id,
        patient: plan.bhwPatientId,
        moveIn: plan.moveInDate || "",
        stage: plan.stage || "",
        basePct: plan.readinessBaselinePercent ?? null,
        latestPct: plan.readinessLatestPercent ?? null,
        baseline: plan.readinessBaseline || null,
        latest: plan.readinessLatest || null,
        lrLatestDate: plan.readinessLatestDate || "",
        drivers: plan.symptomDrivers || [],
        screens: plan.behavioralHealthScreens || [],
        phq: plan.latestPhq9,
        gad: plan.latestGad7,
        screenDate: plan.latestScreenDate || "",
        goals: plan.growthGoals || [],
        notes: plan.notes || "",
        program: "Elevated Wellness",
        createdAt: plan.createdAt || "",
        updatedAt: plan.updatedAt || "",
      })).sort((a,b) => (a.moveIn||"").localeCompare(b.moveIn||""));
    }
 
    let prevention = null;
    if (isAdmin || vis.includes("Primary Care") || vis.includes("Care Management")) {
      prevention = (panelRows.profiles || []).filter((profile) => (
        profile.coverage || profile.planType || profile.awvLastDate || profile.awvNextEligibleDate
      )).map((profile) => ({
        id: profile.id || profile.bhwPatientId,
        patient: profile.bhwPatientId,
        lastChecked: String(profile.coverageCheckedAt || profile.updatedAt || "").slice(0, 10),
        coverage: profile.coverage || "Not checked for today",
        planType: profile.planType || "",
        maName: profile.medicareAdvantagePlanName || "",
        awvLast: profile.awvLastDate || "",
        awvNext: profile.awvNextEligibleDate || "",
        // A saved date keeps working after the check: "Upcoming" turns into "Due now"
        // on the day Medicare covers the visit, with no second paid check.
        awvStatus: profile.awvLastDate || profile.awvNextEligibleDate
          ? awvStatus({ awvLast: profile.awvLastDate, awvNext: profile.awvNextEligibleDate })
          : profile.awvStatus || "Unknown",
        sourceSystem: profile.sourceSystem || "",
        coverageError: /^Stedi\s+\d+/i.test(profile.coverageNotes || "") ? String(profile.coverageNotes).slice(0, 240) : "",
      }));
    }
 
    // The care-management rollup is specific to Admin Master.
    let adminRollup = null;
    let porterhouse = null;
    if (isAdmin || vis.includes("Elevated Wellness")) {
      porterhouse = (programPlanRows.plans || []).filter((plan) => normalizeDivision(plan.program) === "Elevated Wellness").map((plan) => ({
        id: plan.id,
        resident: patientLabel[plan.bhwPatientId] || plan.bhwPatientId,
        phId: plan.programPatientId || "",
        unit: plan.roomUnit || "",
        alsoReceives: plan.alsoReceives || [],
        status: plan.residentStatus || plan.stage || "Active",
        admit: plan.moveInDate || "",
      }));
    }
    if (canAdminMaster) {
      adminRollup = {};
      for (const log of minuteRows) {
        const d = log.serviceMonth || log.episodeDate || "";
        if (!d.startsWith(monthKey)) continue;
        const prog = log.program || "—";
        adminRollup[prog] = (adminRollup[prog] || 0) + (Number(log.minutes) || 0);
      }
    }
 
    const resources = resourcePages
      .map((pg) => ({
        title: P.title(pg.properties["Resource"]),
        division: P.sel(pg.properties["Division"]),
        category: P.sel(pg.properties["Category"]) || "Documentation",
        link: pg.properties["Link"]?.url || "",
        notes: P.text(pg.properties["Notes"]),
        pinned: P.check(pg.properties["Pinned"]),
      }))
      .filter((r) => r.link && (r.division === "All Divisions" || inVis(r.division)))
      .sort((a, b) => (b.pinned - a.pinned) || a.title.localeCompare(b.title));
 
    return json(200, {
      user: { name: session.name, role: session.role, divisions: session.divisions, access: session.access, landing: session.landing, canSchedule: session.canSchedule, canAdminMaster, staffId: session.staffId },
      visibleDivisions: vis,
      staff: staff.filter((s) => s.active).map(({ id, name, role, divisions }) => ({ id, name, role, divisions })),
      staffName,
      patients,
      patientLabel,
      patientRegistryReady: patientRegistryResult.ready,
      patientRegistryError: patientRegistryResult.error,
      rooms: rooms.filter((r) => r.active),
      referrals,
      handoffs,
      schedule,
      adminRollup,
      porterhouse,
      resources,
      awv,
      charmed,
      charmedAdult,
      charmedProgram,
      phPlans,
      prevention,
      crewProjects,
      unavailableControls: [...unavailableControls].sort(),
    });
  } catch (err) {
    return json(500, { error: err.message });
  }
};
 
