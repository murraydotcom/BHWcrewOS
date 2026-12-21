import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizePatientRequest, applyPatientRequestAction, defaultNotificationRules, canActOnRequest } from '../cloud/operations-api/workflow-automation.mjs';
import { WATCHPAT_STAGES } from '../cloud/operations-api/watchpat-workflow.mjs';
const now = new Date('2026-12-21T13:00:00Z');
const staff = {sub:'crew:synthetic-coordinator',name:'Synthetic Coordinator',role:'care-manager'};
const provider = {sub:'crew:synthetic-provider',name:'Synthetic Provider',role:'CRNP'};
const manager = {sub:'crew:synthetic-ops',role:'operations-manager'};
const create=(input={},user=staff)=>sanitizePatientRequest({id:'watchpat-synthetic-episode',bhwPatientId:'BHW0000',requestType:'watchpat',source:'watchpat',...input},{user,now});
let counter=0;
function action(r,a,details={},user=staff){return applyPatientRequestAction(r,{action:a,idempotencyKey:`synthetic-key-${++counter}`,expectedVersion:r.version,...details},{user,now}).request;}
function advance(r,stage,details={},user=staff){return action(r,stage.category==='completed'?'resolve':'milestone',{[stage.category==='completed'?'outcome':'status']:stage.id,attested:true,evidence:stage.evidence,...details},user);}
test('WatchPAT creates only a synthetic case at initial stage, with server-owned metadata and no notifications',()=>{
  const r=create({notificationMode:'automatic',summary:'must not persist',watchpat:{mode:'live'},workflowContext:{details:'must not persist'}});
  assert.equal(r.bhwPatientId,'BHW0000');assert.equal(r.status,'wp_candidate');assert.equal(r.notificationMode,'none');assert.equal(r.watchpat.mode,'synthetic');assert.equal(r.watchpat.externalSubmissionEnabled,false);assert.equal(r.workflowContext.details,'');assert.ok(!r.summary.includes('must not persist'));assert.ok(r.dueAt);
  assert.throws(()=>create({bhwPatientId:'BHW0001'}),/limited to synthetic/);
  assert.throws(()=>create({status:'wp_closed'}),/start with/);
  assert.throws(()=>create({id:'REQ-legacy-status-path'}),/dedicated/);
  assert.throws(()=>create({}, {role:'rcm',sub:'crew:billing'}),/Authorized/);
  assert.throws(()=>create({source:'care-connect'}),/dedicated/);
  assert.throws(()=>create({requestType:'general'}),/reserved/);
  assert.equal(defaultNotificationRules().some(r=>r.requestType==='watchpat'),false);
});
test('provider-only approval, sequential checkpoints, evidence, wrong result and stale version are enforced',()=>{
  let r=create();assert.equal(canActOnRequest(r,provider),true);
  assert.throws(()=>advance(r,WATCHPAT_STAGES[1]),/treating provider/);
  assert.throws(()=>advance(r,WATCHPAT_STAGES[1],{},manager),/treating provider/);
  assert.throws(()=>advance(r,WATCHPAT_STAGES[2]),/preceding/);
  assert.throws(()=>advance(r,WATCHPAT_STAGES[9]),/preceding/);
  assert.throws(()=>advance(r,WATCHPAT_STAGES[1],{attested:false},provider),/evidence/);
  assert.throws(()=>advance(r,WATCHPAT_STAGES[1],{expectedVersion:0},provider),/Refresh/);
  assert.throws(()=>action(r,'link-patient',{bhwPatientId:'BHW0001'}),/dedicated/);
  assert.throws(()=>action(r,'reclassify',{requestType:'general'},manager),/dedicated/);
  assert.throws(()=>action(r,'start'),/dedicated/);
  r=action(r,'assign');assert.equal(r.assignedTo,staff.sub);
  r=advance(r,WATCHPAT_STAGES[1],{},provider);assert.equal(r.watchpat.checkpoints.at(-1).actor,provider.sub);assert.equal(r.assignedTo,staff.sub);
  for(const stage of WATCHPAT_STAGES.slice(2,6))r=advance(r,stage);
  assert.throws(()=>advance(r,WATCHPAT_STAGES[6]),/report outcome/);
  r=advance(r,WATCHPAT_STAGES[6],{reportOutcome:'negative'});
  assert.throws(()=>advance(r,WATCHPAT_STAGES[7],{nextStep:'clinical-plan-documented'},provider),/polysomnography/);
  assert.throws(()=>advance(r,WATCHPAT_STAGES[7],{nextStep:'in-lab-psg-plan-documented'}),/treating provider/);
  r=advance(r,WATCHPAT_STAGES[7],{nextStep:'in-lab-psg-plan-documented'},provider);
  assert.throws(()=>advance(r,WATCHPAT_STAGES[9]),/preceding/);
  r=advance(r,WATCHPAT_STAGES[8]);r=advance(r,WATCHPAT_STAGES[9]);assert.equal(r.status,'wp_closed');assert.equal(r.statusCategory,'completed');assert.equal(r.dueAt,'');assert.equal(r.watchpat.checkpoints.length,10);assert.equal(r.watchpat.externalSubmissionEnabled,false);
  assert.throws(()=>action(r,'watchpat-follow-up',{blocker:'none',followUpDays:2}),/Closed/);
});
test('delay and next check remain auditable without advancing or closing the case',()=>{
  let r=create();r=action(r,'watchpat-follow-up',{blocker:'portal-access',followUpDays:3});assert.equal(r.status,'wp_candidate');assert.equal(r.watchpat.blocker,'portal-access');assert.equal(r.dueAt,'2026-12-24T13:00:00.000Z');assert.equal(r.watchpat.checkpoints.at(-1).actor,staff.sub);
  assert.throws(()=>action(r,'watchpat-follow-up',{blocker:'not-real',followUpDays:3}),/Select a blocker/);
  assert.throws(()=>action(r,'watchpat-follow-up',{blocker:'portal-access',followUpDays:100}),/Select a blocker/);
  assert.throws(()=>action(r,'resolve',{outcome:'wp_redirected',attested:true,evidence:'alternative-plan-charted'}),/treating provider/);
  r=action(r,'resolve',{outcome:'wp_redirected',attested:true,evidence:'alternative-plan-charted'},provider);assert.equal(r.status,'wp_redirected');
});
test('duplicate action key is a replay, not an extra checkpoint; ordinary requests cannot be converted to WatchPAT',()=>{
  const r=create(), input={action:'assign',expectedVersion:r.version,idempotencyKey:'synthetic-retry'};
  const first=applyPatientRequestAction(r,input,{user:staff,now});const second=applyPatientRequestAction(first.request,input,{user:staff,now});assert.equal(second.duplicate,true);assert.equal(second.request.watchpat.checkpoints.length,1);
  const other=sanitizePatientRequest({id:'synthetic-general-episode',bhwPatientId:'BHW0000',requestType:'general'},{user:manager,now});
  assert.throws(()=>action(other,'reclassify',{requestType:'watchpat'},manager),/dedicated/);
  assert.throws(()=>action(other,'watchpat-follow-up',{blocker:'none',followUpDays:2},manager),/reserved/);
});


import crypto from 'node:crypto';
import { createOperationsApp } from '../cloud/operations-api/app.mjs';
test('authenticated contract is synthetic and rejects unauthorized roles or missing workflow',async()=>{
  const secret='synthetic-test-secret';
  const environment={CREWOS_OPERATIONS_TOKEN_SECRET:secret};
  function req(role){const time=Math.floor(now.getTime()/1000);const payload=Buffer.from(JSON.stringify({aud:'bhw-operations-cloud',iss:'bhw-crewhq',sub:'crew:synthetic-role',staffId:'synthetic-role',role,iat:time-5,exp:time+60})).toString('base64url');const signature=crypto.createHmac('sha256',secret).update(payload).digest('base64url');return new Request('https://operations.example/v1/watchpat/contract',{headers:{Authorization:`Bearer ${payload}.${signature}`}});}
  const app=createOperationsApp({repository:{},workflow:{},environment,now:()=>now});
  assert.equal((await app(new Request('https://operations.example/v1/watchpat/contract'))).status,401);
  assert.equal((await app(req('rcm'))).status,403);
  const ops=await app(req('operations-manager'));assert.equal(ops.status,200);const contract=await ops.json();assert.equal(contract.mode,'synthetic');assert.equal(contract.portalAccessVerified,false);assert.equal(contract.externalSubmissionEnabled,false);assert.equal(contract.canApprove,false);assert.equal(contract.patientId,'BHW0000');assert.equal((await (await app(req('CRNP'))).json()).canApprove,true);
  const absent=createOperationsApp({repository:{},environment,now:()=>now});assert.equal((await absent(req('CRNP'))).status,503);
});
