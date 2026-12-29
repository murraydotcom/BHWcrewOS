// netlify/functions/frontdesk-data.js
// Live patient lookup for bhw-front-desk.html
// Patient identity and Patient Requests come from protected Google Cloud.
// The non-patient specialist reference directory is served by the CrewOS
// operational store (temporarily Notion until the verified database cutover).

const { listCloudPatients, findCloudPatient, searchCloudPatients } = require('./lib/cloud-patients');
const { createIFaxClient } = require('./lib/ifax');
const { DB, getSession } = require('./_lib');
const { queryOperational } = require('./lib/operational-store');
const { operationsRequest, createFrontDeskIntake } = require('./lib/operations-cloud');
const crypto = require('crypto');
const digits = s => (s || '').replace(/\D/g, '');
const text = p => (p?.rich_text?.[0]?.plain_text) || (p?.title?.[0]?.plain_text) || '';
const sel = p => p?.select?.name || p?.status?.name || '';

// Reserved, de-identified production smoke-test patient. This fixture is
// intentionally available only by its exact ID so it never appears in normal
// staff searches or patient lists.
const BHW0000 = Object.freeze({
  id: 'BHW0000',
  bhwPatientId: 'BHW0000',
  bhwId: 'BHW0000',
  ctl: 'BHW0000',
  name: 'Synthetic QA',
  dob: '1980-01-01',
  phone: '',
  payer: 'Synthetic test coverage',
  member: 'BHW0000',
  status: 'synthetic-test',
  allergies: 'Synthetic test record — no real patient data',
  meds: '',
  lastVisit: '',
  nextVisit: '',
  pageUrl: '',
});

const actionKey = (prefix) => `${prefix}:${crypto.randomUUID()}`;
const requestRows = (result) => result.requests || result.patientRequests || [];
const shapeRequest = (request) => ({
  id: request.id || request.patientRequestId,
  cursorId: request.cursorDocumentId || request.id || request.patientRequestId,
  type: request.requestType || 'general',
  source: request.source || 'crewos',
  priority: request.priority || 'routine',
  status: request.statusLabel || request.status || '',
  statusCategory: request.statusCategory || '',
  sla: '',
  received: request.workflowContext?.historicalReceivedAt || request.createdAt || request.receivedAt || '',
  updatedAt: request.updatedAt || request.createdAt || request.receivedAt || '',
  summary: request.summary || '',
  fromCheckIn: request.requestType === 'medication' && request.sourceMetadata?.sourcePage === 'care-connect-check-in',
  sourceUrl: '',
  name: request.patientName || request.bhwPatientId || '',
  patientMatchStatus: request.patientMatchStatus || (request.bhwPatientId ? 'matched' : 'unmatched'),
  bhwPatientId: request.bhwPatientId || '',
  version: Math.max(1, Number(request.version) || 1),
  canSms: Boolean(request.canSms),
  assigned: request.assignedToName || '',
});

async function fetchRequests(bhwPatientId, session) {
  const result = await operationsRequest(`/v1/patient-requests?bhwPatientId=${encodeURIComponent(bhwPatientId)}&limit=100`, { actor: session });
  return requestRows(result).slice(0, 8).map(shapeRequest);
}

async function handle(event, { queryOperationalImpl = queryOperational } = {}) {
  try {
    const session = getSession(event);
    if (!session) return { statusCode: 401, body: JSON.stringify({ error: 'Sign in to CrewOS again' }) };

    // ---- WRITE-BACK: Patient Requests update the protected Operations queue ----
    if (event.httpMethod === 'POST') {
      const payload = JSON.parse(event.body || '{}');
      const { pageId, action } = payload;
      if (!action) return { statusCode: 400, body: JSON.stringify({ error: 'missing action' }) };
      // Fax can be sent without a request row for authorized ad-hoc work.
      if (!pageId && !['sms', 'fax', 'fax_status', 'medication_refill'].includes(action)) return { statusCode: 400, body: JSON.stringify({ error: 'missing pageId' }) };
      if (action === 'medication_refill') {
        // A refill request is an operational handoff only. It never creates,
        // alters, signs, or transmits a prescription.
        const compact = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
        const bhwPatientId = compact(payload.bhwPatientId, 20).toUpperCase();
        const medication = compact(payload.medication, 160);
        const pharmacy = compact(payload.pharmacy, 160);
        const requestSource = compact(payload.requestSource, 40).toLowerCase();
        let medicationPath = compact(payload.medicationPath, 40).toLowerCase();
        let screeningPlan = compact(payload.screeningPlan, 40).toLowerCase();
        const patientReport = compact(payload.patientReport, 2000);
        if (!/^BHW\d{4}$/.test(bhwPatientId) || bhwPatientId === 'BHW0000') {
          return { statusCode: 400, body: JSON.stringify({ error: 'choose an existing non-synthetic Patient Registry record' }) };
        }
        if (!medication || !pharmacy) {
          return { statusCode: 400, body: JSON.stringify({ error: 'medication and verified pharmacy are required' }) };
        }
        const isBuprenorphineMoud = /\b(?:suboxone|buprenorphine|zubsolv|bunavail|cassipa)\b/i.test(medication);
        if (isBuprenorphineMoud) {
          medicationPath = 'controlled';
          screeningPlan = 'substance';
        }
        const patient = await findCloudPatient(bhwPatientId, session);
        if (!patient || String(patient.bhwPatientId || '').toUpperCase() !== bhwPatientId) {
          return { statusCode: 404, body: JSON.stringify({ error: 'the selected Patient Registry record could not be verified' }) };
        }
        const paths = {
          established: 'Established continuation request',
          controlled: 'Controlled medication / EPCS workflow',
          'new-or-changed': 'New, changed, acute, or infection treatment',
          'clinical-review': 'Clinical concern or monitoring review',
        };
        if (!paths[medicationPath]) {
          return { statusCode: 400, body: JSON.stringify({ error: 'choose a valid medication pathway' }) };
        }
        if (!['none', 'controlled', 'substance', 'clinician'].includes(screeningPlan)) screeningPlan = 'none';
        if (medicationPath === 'controlled' && screeningPlan === 'none') screeningPlan = 'controlled';
        const needs = [];
        if (medicationPath === 'controlled') needs.push('Prescriber-controlled medication workflow required.');
        if (isBuprenorphineMoud) needs.push('Buprenorphine / Suboxone request recognized: use the treating prescriber’s controlled-MOUD workflow and complete the required substance-use follow-up; staff must not prepare, change, or transmit the prescription.');
        if (medicationPath === 'new-or-changed') needs.push('Prescriber-directed medication decision required; staff must not modify the prescription.');
        if (medicationPath === 'clinical-review') needs.push('Clinical review is required before preparation.');
        if (screeningPlan === 'controlled') needs.push('Complete the current controlled-medication follow-up screen per BHW protocol.');
        if (screeningPlan === 'substance') needs.push('Send the BHW recovery stability follow-up assessment through myBHW; complete clinician review of cravings, recovery engagement, treatment/group participation, practical barriers, and safety, then document follow-through.');
        if (screeningPlan === 'clinician') needs.push('Send the clinician-directed follow-up questionnaire / screen through myBHW.');
        const sourceLabels = { patient: 'Patient / caregiver', pharmacy: 'Pharmacy request', mybhw: 'myBHW message', phone: 'Phone call', staff: 'Care team' };
        const source = sourceLabels[requestSource] || 'Front desk';
        const submissionId = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(String(payload.submissionId || '').trim())
          ? String(payload.submissionId).trim()
          : actionKey('medication-refill');
        const requestBody = {
          bhwPatientId,
          patientMatchStatus: 'matched',
          requestType: 'medication',
          priority: 'routine',
          summary: 'Medication refill request: ' + medication,
          message: [
            'Medication refill request received through FrontDeskOS.',
            'Medication: ' + medication,
            'Verified pharmacy: ' + pharmacy,
            'Request source: ' + source,
            'Pathway: ' + paths[medicationPath],
            patientReport ? 'Patient-reported request: ' + patientReport : '',
          ].filter(Boolean).join('\n'),
          requester: { displayName: source, preferredChannel: requestSource },
          routing: { targetSystem: 'medication-service', assignedTeam: 'clinical', ownerRole: 'prescriber' },
          notificationMode: 'none',
          manualNotifyOnly: true,
          sourceMetadata: { sourceRecordId: submissionId, sourcePage: 'medrefill', sourceUrl: '/medrefill.html' },
          workflowContext: { kind: 'patient-request', details: 'Medication refill workflow: ' + paths[medicationPath], needs },
        };
        const created = await createFrontDeskIntake({ submissionId, body: requestBody });
        if (!created?.patientRequest) {
          return { statusCode: 503, body: JSON.stringify({ error: 'the protected medication request service is not configured' }) };
        }
        const saved = created.patientRequest;
        if (saved.bhwPatientId !== bhwPatientId || saved.requestType !== 'medication') {
          return { statusCode: 502, body: JSON.stringify({ error: 'the medication request was not confirmed after save' }) };
        }
        return {
          statusCode: 201,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ ok: true, requestId: saved.patientRequestId || saved.id, savedAt: saved.updatedAt || saved.createdAt, storage: 'BHW Cloud', screeningPlan }),
        };
      } else if (['start', 'done', 'reopen'].includes(action)) {
        const current = await operationsRequest(`/v1/patient-requests/${encodeURIComponent(pageId)}`, { actor: session });
        const request = current.request || current.patientRequest || {};
        const requestAction = action === 'done' ? 'resolve' : action;
        const body = {
          action: requestAction,
          idempotencyKey: actionKey(`frontdesk-${action}`),
          ...(requestAction === 'resolve' ? { outcome: request.requestType === 'referral' ? 'referral_completed' : 'completed' } : {}),
        };
        const result = await operationsRequest(`/v1/patient-requests/${encodeURIComponent(pageId)}/actions`, { actor: session, method: 'POST', body });
        return { statusCode: 200, body: JSON.stringify({ ok: true, savedAt: result.request?.updatedAt, storage: 'BHW Cloud' }) };
      } else if (action === 'link_patient') {
        const { bhwPatientId, expectedVersion } = JSON.parse(event.body || '{}');
        const targetId = String(bhwPatientId || '').trim().toUpperCase();
        if (!/^BHW\d{4}$/.test(targetId) || targetId === 'BHW0000') {
          return { statusCode: 400, body: JSON.stringify({ error: 'choose an existing non-synthetic Patient Registry record' }) };
        }
        const result = await operationsRequest(`/v1/patient-requests/${encodeURIComponent(pageId)}/actions`, {
          actor: session,
          method: 'POST',
          body: {
            action: 'link-patient',
            bhwPatientId: targetId,
            expectedVersion: Number(expectedVersion) || undefined,
            idempotencyKey: actionKey('frontdesk-link-patient'),
          },
        });
        if (result.request?.bhwPatientId !== targetId || result.request?.patientMatchStatus !== 'matched') {
          return { statusCode: 502, body: JSON.stringify({ error: 'the Patient Registry connection was not confirmed after save' }) };
        }
        return { statusCode: 200, body: JSON.stringify({ ok: true, bhwPatientId: targetId, savedAt: result.request.updatedAt, storage: 'BHW Cloud' }) };
      } else if (action === 'sms') {
        const { text: msg, noPhiAttestation, idempotencyKey } = JSON.parse(event.body || '{}');
        if (!pageId || !msg) return { statusCode: 400, body: JSON.stringify({ error: 'missing request/text' }) };
        if (noPhiAttestation !== true) return { statusCode: 400, body: JSON.stringify({ error: 'confirm that the message contains no PHI before sending' }) };
        const suppliedKey = String(idempotencyKey || '').trim();
        const replyKey = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(suppliedKey) ? suppliedKey : actionKey('frontdesk-sms');
        const result = await operationsRequest(`/v1/patient-requests/${encodeURIComponent(pageId)}/messages`, {
          actor: session,
          method: 'POST',
          body: { message: msg, noPhiAttestation, idempotencyKey: replyKey },
        });
        const deliveryStatus = String(result.status || '').toLowerCase();
        const accepted = ['sent', 'queued', 'delivered'].includes(deliveryStatus) && result.communicationId;
        if (!accepted) {
          return { statusCode: 202, body: JSON.stringify({ ok: true, ...result, movedToCommunicationLog: false }) };
        }
        const moved = await operationsRequest(`/v1/patient-requests/${encodeURIComponent(pageId)}/actions`, {
          actor: session,
          method: 'POST',
          body: {
            action: 'start',
            responseCommunicationId: result.communicationId,
            idempotencyKey: `${replyKey}:move-to-communication-log`,
          },
        });
        if (!moved.request || moved.request.statusCategory === 'received') {
          return { statusCode: 502, body: JSON.stringify({ error: 'The reply was saved, but moving it off the Front Desk queue was not confirmed. Retry safely to finish the move.', communicationSaved: true, movedToCommunicationLog: false }) };
        }
        return { statusCode: deliveryStatus === 'sent' || deliveryStatus === 'delivered' ? 200 : 202, body: JSON.stringify({ ok: true, ...result, movedToCommunicationLog: true, requestStatus: moved.request.status }) };
      } else if (action === 'fax') {
        // Fax a document through iFax. Two inputs:
        //   pdf  — base64 of a real PDF (referral, filled paperwork, uploaded doc)
        //   text — a short typed note, rendered onto a 1-page BHW cover sheet
        // `pdf` wins when both are present. Acceptance creates an iFax job; callers
        // must use fax_status and wait for `delivered` before advancing a referral.
        const { to, text: msg, pdf: pdfB64, filename, subject, fromName, toName } = JSON.parse(event.body || '{}');
        if (!to) return { statusCode: 400, body: JSON.stringify({ error: 'missing to' }) };
        if (!pdfB64 && !msg) return { statusCode: 400, body: JSON.stringify({ error: 'missing pdf/text' }) };
        if (!process.env.IFAX_API_KEY) return { statusCode: 503, body: JSON.stringify({ ok: false, detail: 'IFAX_API_KEY not set' }) };
        let pdfBytes, faxName = filename || 'document.pdf';
        if (pdfB64) {
          try { pdfBytes = Buffer.from(String(pdfB64).replace(/^data:.*?;base64,/, ''), 'base64'); }
          catch (e) { return { statusCode: 400, body: JSON.stringify({ ok: false, detail: 'bad pdf base64' }) }; }
        } else {
          try {
            const { PDFDocument, StandardFonts } = require('pdf-lib');
            const doc = await PDFDocument.create();
            const page = doc.addPage([612, 792]);
            const font = await doc.embedFont(StandardFonts.Helvetica);
            const bold = await doc.embedFont(StandardFonts.HelveticaBold);
            page.drawText('BHW Medical Group', { x: 54, y: 726, size: 20, font: bold });
            page.drawText('443-762-5343', { x: 54, y: 706, size: 11, font });
            const words = String(msg).split(/\s+/); const maxW = 500, size = 12; const lines = []; let line = '';
            for (const w of words) { const t = line ? line + ' ' + w : w; if (font.widthOfTextAtSize(t, size) > maxW) { lines.push(line); line = w; } else line = t; }
            if (line) lines.push(line);
            let y = 656; for (const ln of lines) { if (y < 60) break; page.drawText(ln, { x: 54, y, size, font }); y -= 18; }
            pdfBytes = await doc.save();
            faxName = 'cover.pdf';
          } catch (e) { return { statusCode: 500, body: JSON.stringify({ ok: false, detail: 'pdf: ' + String(e.message || e) }) }; }
        }
        try {
          const ifax = createIFaxClient({
            apiKey: process.env.IFAX_API_KEY,
            callerId: process.env.IFAX_CALLER_ID,
          });
          const accepted = await ifax.sendPdf({
            to,
            pdfBytes,
            filename: faxName,
            subject,
            fromName,
            toName,
            message: msg,
          });
          return { statusCode: 202, body: JSON.stringify({ ok: true, accepted: true, delivered: false, provider: 'iFax', ...accepted }) };
        } catch (e) { return { statusCode: 502, body: JSON.stringify({ ok: false, detail: 'fax: ' + String(e.message || e) }) }; }
      } else if (action === 'fax_status') {
        const { jobId } = JSON.parse(event.body || '{}');
        if (!jobId) return { statusCode: 400, body: JSON.stringify({ error: 'missing jobId' }) };
        if (!process.env.IFAX_API_KEY) return { statusCode: 503, body: JSON.stringify({ ok: false, detail: 'IFAX_API_KEY not set' }) };
        try {
          const ifax = createIFaxClient({ apiKey: process.env.IFAX_API_KEY });
          const status = await ifax.getStatus(jobId);
          return { statusCode: 200, body: JSON.stringify({ ok: true, provider: 'iFax', ...status }) };
        } catch (e) { return { statusCode: 502, body: JSON.stringify({ ok: false, detail: 'fax status: ' + String(e.message || e) }) }; }
      } else if (action === 'publish') {
        return { statusCode: 410, body: JSON.stringify({ ok: false, error: 'The retired patient-page publisher is disabled. Use the protected Patient Requests communication workflow.' }) };
      } else {
        return { statusCode: 400, body: JSON.stringify({ error: 'unknown action' }) };
      }
    }

    // ---- SPECIALIST DIRECTORY: ?dir=1 -> the CrewOS-owned referral directory ----
    if (event.queryStringParameters?.dir) {
      const SPEC_DB = process.env.SPECIALIST_DB_ID || DB.specialistDirectory;
      const specialists = [];
      const directoryPages = await queryOperationalImpl('specialistDirectory', SPEC_DB);
      for (const r of directoryPages) {
          const p = r.properties;
          const name = text(p['Specialist']);
          if (!name) continue;
          specialists.push({
            name,
            specialty: sel(p['Specialty']),
            org: text(p['Practice / Institution']),
            address: text(p['Address']),
            phone: p['Phone']?.phone_number || '',
            fax: p['Fax']?.phone_number || '',
            networks: (p['Networks Accepted']?.multi_select || []).map(m => m.name),
            preferred: !!p['⭐ Preferred']?.checkbox,
            accepting: !!p['Accepting New Patients']?.checkbox,
            wait: sel(p['Typical Wait']),
            notes: text(p['Notes']),
          });
      }
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ specialists }),
      };
    }

    const q = (event.queryStringParameters?.q || '').trim();
    const pid = (event.queryStringParameters?.pid || '').trim();

    // BHW0000 is reserved outside the live patient registry. Expose it only
    // for an exact protected smoke test so Front Desk can exercise the same
    // Health Core referral path without creating a duplicate patient record.
    if (pid.toUpperCase() === 'BHW0000') {
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ patient: BHW0000, requests: [] }),
      };
    }
    if (q.toUpperCase() === 'BHW0000') {
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          matches: [{ id: BHW0000.id, name: BHW0000.name, ctl: BHW0000.ctl, dob: BHW0000.dob, phone: '', status: BHW0000.status }],
          patient: BHW0000,
          requests: [],
        }),
      };
    }

    // ---- DIRECT PATIENT: ?pid=<pageId> -> full detail for one chosen match ----
    if (pid) {
      const patient = await findCloudPatient(pid, session);
      if (!patient) return { statusCode: 200, body: JSON.stringify({ patient: null }) };
      const requests = await fetchRequests(patient.bhwPatientId, session);
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ patient, requests }),
      };
    }

    // ---- PAGED FAX MODE: keep the large fax queue out of the general feed ----
    const faxMode = event.queryStringParameters?.faxHistory ? 'completed'
      : event.queryStringParameters?.faxPage ? 'open' : '';
    if (!q && faxMode) {
      const before = String(event.queryStringParameters?.before || '').trim();
      const beforeId = String(event.queryStringParameters?.beforeId || '').trim();
      const params = new URLSearchParams({ source: 'fax', status: faxMode, limit: '25' });
      if (before) params.set('before', before);
      if (beforeId) params.set('beforeId', beforeId);
      const result = await operationsRequest(`/v1/patient-requests?${params}`, { actor: session });
      const faxItems = requestRows(result).map(shapeRequest);
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ faxItems, faxMode, faxNextBefore: faxItems.length === 25 ? faxItems.at(-1).updatedAt : '', faxNextBeforeId: faxItems.length === 25 ? faxItems.at(-1).cursorId : '' }),
      };
    }

    // ---- INBOX MODE: no q -> return non-fax activity plus one fax page ----
    if (!q) {
      const [result, faxResult] = await Promise.all([
        operationsRequest('/v1/patient-requests?excludeSources=fax,ifax&limit=100', { actor: session }),
        operationsRequest('/v1/patient-requests?source=fax&status=open&limit=25', { actor: session }),
      ]);
      const items = requestRows(result).map(shapeRequest);
      const faxItems = requestRows(faxResult).map(shapeRequest);
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ items, faxItems, faxMode: 'open', faxNextBefore: faxItems.length === 25 ? faxItems.at(-1).updatedAt : '', faxNextBeforeId: faxItems.length === 25 ? faxItems.at(-1).cursorId : '' }),
      };
    }

    const results = searchCloudPatients(await listCloudPatients(session), q, 25).filter(r => r.name && r.status !== 'converted');
    if (!results.length) return { statusCode: 200, body: JSON.stringify({ matches: [], patient: null }) };

    // Return EVERY match so the desk can pick the right person when names
    // collide (e.g. two "Amaris"). Sorted by name for a stable chooser.
    const matches = results.map(p => ({
      id: p.id,
      name: p.name,
      ctl: p.bhwPatientId,
      dob: p.dob || '',
      phone: p.phone || '',
      status: p.status || '',
    })).sort((a, b) => a.name.localeCompare(b.name));

    // Exactly one match -> include full detail, so single-hit search is unchanged.
    if (results.length === 1) {
      const patient = results[0];
      const requests = await fetchRequests(patient.bhwPatientId, session);
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ matches, patient, requests }),
      };
    }

    // Multiple matches -> return the list; the page shows a chooser and then
    // requests full detail for the chosen patient via ?pid=<id>.
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ matches, patient: null }),
    };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ error: String(e) }) };
  }
}

exports.handler = handle;
exports._test = { handle };
