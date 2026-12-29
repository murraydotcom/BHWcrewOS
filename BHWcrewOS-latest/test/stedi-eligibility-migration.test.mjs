import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const coverageCheck = require("../netlify/functions/lib/coverage-check.js");
const hetsPreventive = require("../netlify/functions/lib/hets-preventive.js");

const syntheticPatient = {
  bhwPatientId: "BHWTEST1",
  name: "Synthetic Medicare",
  legalFirstName: "Synthetic",
  legalLastName: "Medicare",
  dateOfBirth: "1950-01-02",
  medicareMbi: "1EG4TE5MK73",
  primaryPayer: "Medicare",
  patientStatus: "Active",
};

async function loadHarness({ response, statusCode = 200, patients = [syntheticPatient],neverRespond=false, enrollments = [] }) {
  const source = await readFile(new URL("../netlify/functions/stedi.js", import.meta.url), "utf8");
  const httpCalls = [];
  const cloudCalls = [];
  const https = {
    request(options, callback) {
      const call = { options, body: "" };
      httpCalls.push(call);
      const request = {
        on(event, handler) { if (event === "error") call.onError = handler; return request; },
        setTimeout(ms,handler){call.timeoutMs=ms;call.onTimeout=handler;return request;},
        destroy(error){call.onError(error);},
        write(chunk) { call.body += String(chunk); },
        end() {
          if(neverRespond)return;
          const res = new EventEmitter();
          res.statusCode = statusCode;
          callback(res);
          res.emit("data", JSON.stringify(response));
          res.emit("end");
        },
      };
      return request;
    },
  };
  const exports = {};
  const context = {
    Buffer,
    exports,
    process: { env: { STEDI_KEY_PREFIX: "synthetic-", STEDI_KEY_SUFFIX: "key" } },
    require(id) {
      if (id === "https") return https;
      if (id === "./_lib") return {
        getSession: () => ({ staffId: "synthetic-test" }),
        json: (code, body) => ({ statusCode: code, body: JSON.stringify(body) }),
      };
      if (id === "./lib/cloud-patients") return {
        cloudRequest: async (path, options) => {
          cloudCalls.push({ path, options: JSON.parse(JSON.stringify(options)) });
          if (path.startsWith("/v1/care-program-enrollments")) return { enrollments };
          return { profile: { id: "synthetic-profile" } };
        },
        listCloudPatients: async () => patients,
        normalizeMedicareMbi: (value) => value,
        isValidMedicareMbi: () => true,
        resolveMedicareMbi: (patient) => patient.medicareMbi || "",
      };
      if (id === "./lib/hets-preventive") return hetsPreventive;
      if (id === "./lib/coverage-check") return coverageCheck;
      if (id === "./lib/medicare-wellness") return require("../netlify/functions/lib/medicare-wellness.js");
      if (id === "./lib/insurance-check-save") return { saveCheck: async () => ({ check: null, note: "" }) };
      throw new Error(`Unexpected require: ${id}`);
    },
  };
  vm.runInNewContext(source, context);
  return { handler: exports.handler, httpCalls, cloudCalls };
}

function checkEvent() {
  return {
    httpMethod: "POST",
    headers: {
      "x-nf-client-connection-ip": "192.0.2.44",
    },
    body: JSON.stringify({ action: "check", patientId: syntheticPatient.bhwPatientId }),
  };
}

test("an inconclusive HTTP 200 response remains Unknown in the saved tracker", async () => {
  const harness = await loadHarness({ response: { errors: [], plans: [] } });
  const result = JSON.parse((await harness.handler(checkEvent())).body);
  assert.equal(result.active, null);
  const tracker = harness.cloudCalls[0].options.body;
  assert.equal(tracker.coverage, "Unknown");
  assert.equal(tracker.awvStatus, "Unknown");
  assert.match(tracker.coverageNotes, /could not be determined/);
});

test("explicit inactive coverage remains Inactive rather than Unknown", async () => {
  const harness = await loadHarness({ response: { plans: [{ benefits: { statuses: [{ status: "INACTIVE_COVERAGE", service: { system: "STC", value: "30" } }] } }] } });
  const result = JSON.parse((await harness.handler(checkEvent())).body);
  assert.equal(result.active, false);
  assert.equal(harness.cloudCalls[0].options.body.coverage, "Inactive");
  assert.equal(harness.cloudCalls[0].options.body.coverageNotes, "");
});

test("CrewOS check notification preserves unknown, active and inactive outcomes", async () => {
  const page = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const source = page.slice(page.indexOf('async function prevCheck('), page.indexOf('function prevMbi('));
  for (const [active, expected] of [[null, 'unknown — needs review'], [true, 'coverage active'], [false, 'coverage inactive']]) {
    const notices = [];
    const context = { API_STEDI: '/stedi', api: async () => ({ active, awvStatus: 'Unknown' }), toast: message => notices.push(message), refreshSoft: async () => {} };
    vm.runInNewContext(source, context);
    await context.prevCheck('BHWTEST1');
    assert.ok(notices.at(-1).includes(expected));
  }
});

test("Stedi eligibility check uses the redesigned request and preserves the BHW tracker contract", async () => {
  const response = {
    id: "ec_synthetic",
    payerId: "CMS",
    payer: { identification: "CMS", name: { organization: "Centers for Medicare and Medicaid Services" } },
    errors: [],
    plans: [{
      name: "Medicare",
      benefits: {
        statuses: [{
          coverageLevel: "INDIVIDUAL",
          status: "ACTIVE_COVERAGE",
          service: { system: "STC", value: "30", definition: "Health Benefit Plan Coverage" },
        }],
        deductible: [
          {
            amount: "240",
            coverageLevel: "INDIVIDUAL",
            timePeriod: "CALENDAR_YEAR",
            service: { system: "STC", value: "30", definition: "Health Benefit Plan Coverage" },
          },
          {
            amount: "85",
            coverageLevel: "INDIVIDUAL",
            timePeriod: "REMAINING",
            service: { system: "STC", value: "30", definition: "Health Benefit Plan Coverage" },
          },
        ],
        contactFollowingEntityForInformation: [{
          coverageLevel: "INDIVIDUAL",
          service: { system: "STC", value: "30", definition: "Health Benefit Plan Coverage" },
          messages: ["MA Bill Option Code - A"],
          relatedEntities: [{ type: "PRIMARY_PAYER", name: { organization: "Synthetic MA Plan" } }],
        }],
        benefitDescription: [{
          coverageLevel: "INDIVIDUAL",
          service: { system: "HCPCS", value: "G0439", definition: "Subsequent annual wellness visit" },
          dates: {
            latestVisit: { start: "2000-01-15" },
            benefit: { start: "2099-01-15", end: "2099-12-31" },
          },
        }],
        invalidEntries: {
          deductible: [{
            coverageLevel: "INDIVIDUAL",
            service: { system: "HCPCS", value: "G0402", definition: "Initial preventive physical exam" },
            dates: { latestVisit: { start: "1999-02-20" } },
            invalidReasons: [{ code: "SYNTHETIC_NON_STANDARD", description: "Synthetic fixture" }],
          }],
        },
      },
    }],
  };
  const harness = await loadHarness({ response });

  const result = await harness.handler(checkEvent());

  assert.equal(result.statusCode, 200);
  assert.equal(JSON.parse(result.body).ok, true);
  assert.equal(harness.httpCalls.length, 1);
  assert.equal(JSON.parse(result.body).planType, "Medicare Advantage");
  assert.equal(JSON.parse(result.body).advantagePlan, "Synthetic MA Plan");
  const request = harness.httpCalls[0];
  assert.equal(request.options.hostname, "healthcare.us.stedi.com");
  assert.equal(request.options.path, "/2026-06-01/eligibility-check");
  assert.equal(request.options.headers.Authorization, "Key synthetic-key");
  assert.equal(request.options.headers["X-Forwarded-For"], "192.0.2.44");
  const submitted = JSON.parse(request.body);
  assert.equal(submitted.payerId, "CMS");
  assert.equal(submitted.externalPatientId, "BHWTEST1");
  assert.deepEqual(submitted.provider, {
    name: { organization: "BALTIMORE HEALTHCARE AND WELLNESS LLC" },
    npi: "1306511597",
  });
  assert.deepEqual(submitted.subscriber, {
    memberId: "1EG4TE5MK73",
    name: { person: { firstName: "SYNTHETIC", lastName: "MEDICARE" } },
    dateOfBirth: "1950-01-02",
  });
  const requested = new Set(submitted.encounter.services.map(({ system, value }) => `${system}:${value}`));
  for (const code of ["STC:30", "STC:BZ", "STC:71", "STC:BT", "HCPCS:77067", "HCPCS:G0444"]) {
    assert.equal(requested.has(code), true, `missing ${code}`);
  }

  assert.equal(harness.cloudCalls.length, 1);
  const tracker = harness.cloudCalls[0];
  assert.equal(tracker.path, "/v1/panel/profiles");
  assert.equal(tracker.options.method, "POST");
  assert.equal(tracker.options.body.bhwPatientId, "BHWTEST1");
  assert.equal(tracker.options.body.coverage, "Active");
  assert.equal(tracker.options.body.planType, "Medicare Advantage");
  assert.equal(tracker.options.body.medicareAdvantagePlanName, "Synthetic MA Plan");
  assert.equal(tracker.options.body.deductibleRemaining, "$85 (Remaining)");
  assert.equal(tracker.options.body.awvLastDate, "2000-01-15");
  assert.equal(tracker.options.body.awvNextEligibleDate, "2099-01-15");
  assert.equal(tracker.options.body.sourceSystem, "Stedi HETS");
  assert.equal(tracker.options.body.coverageNotes, "");
  assert.equal(tracker.options.body.sourceRulesVersion, "cms-hets-2026-2-v15.1");
  assert.deepEqual(tracker.options.body.preventiveServices.map(({ code }) => code), ["G0439", "G0402"]);
});

test("payer errors inside an HTTP 200 response say so, ignore stub benefits and leave saved wellness dates alone", async () => {
  const harness = await loadHarness({
    response: {
      payerId: "CMS",
      errors: [{ code: "75", description: "Subscriber not found" }],
      plans: [{ benefits: { statuses: [{
        coverageLevel: "INDIVIDUAL",
        status: "ACTIVE_COVERAGE",
        service: { system: "STC", value: "30" },
      }] } }],
    },
  });

  const result = await harness.handler(checkEvent());

  assert.equal(JSON.parse(result.body).error, "Stedi 200");
  assert.equal(harness.cloudCalls.length, 1);
  const tracker = harness.cloudCalls[0].options.body;
  assert.equal(tracker.coverage, "Error — see notes");
  // The Cloud API keeps any field that isn't sent, so a failed check blanks nothing.
  for (const field of ["planType", "awvStatus", "awvLastDate", "awvNextEligibleDate", "preventiveServices", "deductibleRemaining"]) assert.ok(!(field in tracker), field);
  assert.equal(tracker.coverageNotes, "Stedi 200: Subscriber not found");
});

test("non-success Stedi responses write the error and leave saved wellness dates alone", async () => {
  const harness = await loadHarness({
    statusCode: 422,
    response: { message: "Synthetic request rejected" },
  });

  const result = await harness.handler(checkEvent());

  assert.equal(JSON.parse(result.body).error, "Stedi 422");
  assert.equal(harness.cloudCalls.length, 1);
  const tracker = harness.cloudCalls[0].options.body;
  assert.equal(tracker.coverage, "Error — see notes");
  assert.ok(!("planType" in tracker) && !("awvStatus" in tracker) && !("awvNextEligibleDate" in tracker));
  assert.equal(tracker.coverageNotes, "Stedi 422: Synthetic request rejected");
  assert.equal(tracker.sourceSystem, "Stedi HETS");
});

test("BHW0000 never becomes a production CMS HETS request", async () => {
  const fixture = { ...syntheticPatient, bhwPatientId: "BHW0000" };
  const harness = await loadHarness({ response: {}, patients: [fixture] });
  const result = await harness.handler({
    ...checkEvent(),
    body: JSON.stringify({ action: "check", patientId: "BHW0000" }),
  });
  assert.equal(result.statusCode, 409);
  assert.match(JSON.parse(result.body).error, /approved Stedi mock or local fixture/);
  assert.equal(harness.httpCalls.length, 0);
  assert.equal(harness.cloudCalls.length, 0);
});

test('a selected future service date uses the modern encounter schema and cannot overwrite current tracker coverage',async()=>{
  const harness=await loadHarness({response:{plans:[]}});
  const response=await harness.handler({...checkEvent(),body:JSON.stringify({action:'check',patientId:syntheticPatient.bhwPatientId,dos:'2027-01-05'})});
  assert.equal(response.statusCode,200);assert.equal(harness.cloudCalls.length,0);
  const sent=JSON.parse(harness.httpCalls[0].body);assert.equal(sent.encounter.dates.service.start,'2027-01-05');
  const result=JSON.parse(response.body);assert.equal(result.dateOfService,'2027-01-05');assert.equal(result.appointmentVerified,false);assert.equal(result.trackerUpdated,false);
});

test('invalid dates make no payer call and a payer timeout remains unverified',async()=>{
  const invalid=await loadHarness({response:{}});
  assert.equal((await invalid.handler({...checkEvent(),body:JSON.stringify({action:'check',patientId:syntheticPatient.bhwPatientId,dos:'2026-02-30'})})).statusCode,400);
  assert.equal(invalid.httpCalls.length,0);
  const timeout=await loadHarness({response:{},neverRespond:true}),pending=timeout.handler(checkEvent());
  await new Promise(resolve=>setImmediate(resolve));assert.equal(timeout.httpCalls[0].timeoutMs,35000);timeout.httpCalls[0].onTimeout();
  const result=await pending;assert.equal(result.statusCode,500);assert.match(JSON.parse(result.body).error,/inconclusive/);assert.equal(timeout.cloudCalls.length,0);
});

test("a refused Stedi account returns a plain reason without echoing Stedi's text", async () => {
  const harness = await loadHarness({
    statusCode: 403,
    response: { message: "Synthetic account suspended" },
  });

  const body = JSON.parse((await harness.handler(checkEvent())).body);

  assert.equal(body.error, "Stedi 403");
  assert.equal(body.stediStatus, 403);
  assert.match(body.reason, /out of credits or suspended/);
  assert.doesNotMatch(body.reason, /Synthetic/);
});

test("a batch reports failed checks separately instead of counting them as checked", async () => {
  const harness = await loadHarness({
    statusCode: 403,
    response: { message: "Synthetic account suspended" },
  });

  const result = await harness.handler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "192.0.2.44" },
    body: JSON.stringify({ action: "batch", offset: 0 }),
  });
  const body = JSON.parse(result.body);

  assert.equal(result.statusCode, 200);
  assert.deepEqual({ ...body.summary }, { ok: 0, failed: 1, skipped: 0, withScreenings: 0 });
  assert.match(body.firstReason, /Billing in the Stedi portal/);
  assert.doesNotMatch(JSON.stringify(body.summary) + body.firstReason, /1EG4TE5MK73|1950-01-02/);
});

test("a batch includes Medicare patients whose payer is written out in full", async () => {
  const fullPayer = { ...syntheticPatient, bhwPatientId: "BHWTEST2", primaryPayer: "Medicare Part B of Maryland" };
  const noMbi = { ...syntheticPatient, bhwPatientId: "BHWTEST3", medicareMbi: "" };
  const inactive = { ...syntheticPatient, bhwPatientId: "BHWTEST4", patientStatus: "Inactive" };
  const synthetic = { ...syntheticPatient, bhwPatientId: "BHW0000" };
  const harness = await loadHarness({
    response: { plans: [{ benefits: { statuses: [{ status: "ACTIVE_COVERAGE", service: { system: "STC", value: "30" } }] } }] },
    patients: [fullPayer, noMbi, inactive, synthetic],
  });
  const result = await harness.handler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "192.0.2.44" },
    body: JSON.stringify({ action: "batch", offset: 0 }),
  });
  const body = JSON.parse(result.body);
  assert.equal(body.total, 1);
  assert.equal(harness.httpCalls.length, 1);
});

test("an APCM batch checks only patients on the open APCM list, and the preview sends nothing", async () => {
  const onList = { ...syntheticPatient, bhwPatientId: "BHWTEST5" };
  const notEligible = { ...syntheticPatient, bhwPatientId: "BHWTEST6" };
  const notApcm = { ...syntheticPatient, bhwPatientId: "BHWTEST7" };
  const apcmNoMbi = { ...syntheticPatient, bhwPatientId: "BHWTEST8", medicareMbi: "" };
  const apcmDeceased = { ...syntheticPatient, bhwPatientId: "BHWTEST9", patientStatus: "Deceased" };
  const enrollments = [
    { bhwPatientId: "BHWTEST5", program: "APCM", status: "potential" },
    { bhwPatientId: "BHWTEST6", program: "APCM", status: "not-eligible" },
    { bhwPatientId: "BHWTEST8", program: "APCM", status: "potential" },
    { bhwPatientId: "BHWTEST9", program: "APCM", status: "active" },
  ];
  const response = { plans: [{ benefits: { statuses: [{ status: "ACTIVE_COVERAGE", service: { system: "STC", value: "30" } }] } }] };
  const event = (body) => ({ httpMethod: "POST", headers: { "x-nf-client-connection-ip": "192.0.2.44" }, body: JSON.stringify(body) });

  const preview = await loadHarness({ response, patients: [onList, notEligible, notApcm, apcmNoMbi, apcmDeceased], enrollments });
  const previewBody = JSON.parse((await preview.handler(event({ action: "batch-preview", scope: "apcm" }))).body);
  assert.equal(previewBody.total, 1);
  assert.equal(previewBody.sendsToStedi, false);
  assert.deepEqual(previewBody.leftOut.map((x) => x.id).sort(), ["BHWTEST8", "BHWTEST9"]);
  assert.equal(preview.httpCalls.length, 0);
  assert.doesNotMatch(JSON.stringify(previewBody), /1EG4TE5MK73|1950-01-02|Synthetic/);

  const run = await loadHarness({ response, patients: [onList, notEligible, notApcm, apcmNoMbi, apcmDeceased], enrollments });
  const runBody = JSON.parse((await run.handler(event({ action: "batch", offset: 0, scope: "apcm" }))).body);
  assert.equal(runBody.total, 1);
  assert.equal(runBody.scope, "apcm");
  assert.equal(run.httpCalls.length, 1);
  assert.match(run.httpCalls[0].body, /BHWTEST5/);
});
