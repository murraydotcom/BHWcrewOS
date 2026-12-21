// WatchPAT is a staff-only operational rehearsal, not an ordering integration.
// The boundary is intentionally hard-coded until BHW approves a live release.
export const WATCHPAT_TYPE = 'watchpat';
export const WATCHPAT_PATIENT = 'BHW0000';
export const WATCHPAT_ROLES = Object.freeze(['front-desk','ma-bha','care-manager','operations-manager','executive','provider']);
export const WATCHPAT_STAGES = Object.freeze([
  {id:'wp_candidate',label:'Candidate identified — provider review',category:'received',days:2},
  {id:'wp_provider_approved',label:'Provider order approved in chart',category:'in_progress',days:2,provider:true,evidence:'signed-order'},
  {id:'wp_order_submitted',label:'CloudPAT submission recorded',category:'waiting',days:3,evidence:'portal-confirmation'},
  {id:'wp_coverage_checked',label:'ZOLL coverage / authorization checked',category:'waiting',days:3,evidence:'coverage-status'},
  {id:'wp_shipped',label:'Kit shipped / instructions arranged',category:'waiting',days:7,evidence:'shipping-confirmation'},
  {id:'wp_test_complete',label:'Home study completed',category:'waiting',days:3,evidence:'study-completion'},
  {id:'wp_report_received',label:'Interpreted report received and filed',category:'waiting',days:2,evidence:'interpreted-report'},
  {id:'wp_reviewed',label:'Provider reviewed report and documented plan',category:'in_progress',days:2,provider:true,evidence:'chart-review'},
  {id:'wp_followup_documented',label:'Patient notified / follow-up documented',category:'in_progress',days:2,evidence:'follow-up-charted'},
  {id:'wp_closed',label:'Closed — loop complete',category:'completed',days:0,evidence:'closure-confirmed'},
]);
export const WATCHPAT_REDIRECT = {id:'wp_redirected',label:'Closed — provider redirected / deferred',category:'completed',days:0,provider:true,evidence:'alternative-plan-charted'};
export const WATCHPAT_BLOCKERS = Object.freeze(['none','portal-access','provider-review','coverage-authorization','patient-contact','shipment','test-completion','report','clinical-escalation','other']);
export const WATCHPAT_REPORT_OUTCOMES = Object.freeze(['positive','negative','inconclusive','technically-inadequate','other']);
export const WATCHPAT_FOLLOWUP_DAYS = Object.freeze([1,2,3,7,14]);
export const WATCHPAT_DEFINITION = Object.freeze({
  label:'WatchPAT home sleep test', serviceLine:'care-coordination', assignedTeam:'sleep-testing', allowedRoles:WATCHPAT_ROLES,
  received:WATCHPAT_STAGES[0].id, inProgress:WATCHPAT_STAGES[1].id, defaultResolution:'',
  statuses:Object.fromEntries([...WATCHPAT_STAGES,WATCHPAT_REDIRECT].map(({id,label,category})=>[id,{label,category,notify:false,message:''}])),
  cardOutcomes:[],cardMilestones:[],
});
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const due=(timestamp,days)=>days?new Date(Date.parse(timestamp)+days*86400000).toISOString():'';
export const isWatchpat = request => request?.requestType === WATCHPAT_TYPE || request?.source === WATCHPAT_TYPE;

export function validateWatchpatCreate(input, role, patientId) {
  if (!WATCHPAT_ROLES.includes(role)) fail(403,'Authorized BHW sleep workflow staff only');
  if (patientId !== WATCHPAT_PATIENT) fail(403,'WatchPAT is limited to synthetic BHW0000 until clinical and portal readiness sign-off');
  if (!/^watchpat-[a-z0-9-]{8,80}$/.test(String(input.id || ''))) fail(400,'A dedicated WatchPAT case identifier is required');
  if (input.status && input.status !== WATCHPAT_STAGES[0].id) fail(400,'WatchPAT cases must start with candidate identification');
  if (input.source && input.source !== WATCHPAT_TYPE) fail(400,'WatchPAT must use its dedicated staff workflow');
}
export function initialWatchpat(timestamp) {
  return { mode:'synthetic', externalSubmissionEnabled:false, blocker:'portal-access', dueAt:due(timestamp,2), reportOutcome:'', checkpoints:[] };
}

export function applyWatchpatAction(request,input,{role,actorSub,actorName,timestamp,action,actionHash}) {
  if (request.requestType!==WATCHPAT_TYPE || request.source!==WATCHPAT_TYPE || request.bhwPatientId!==WATCHPAT_PATIENT || request.watchpat?.mode!=='synthetic') fail(403,'WatchPAT pilot is synthetic only');
  if (!WATCHPAT_ROLES.includes(role)) fail(403,'Authorized BHW sleep workflow staff only');
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion!==request.version) fail(409,'Refresh the case before updating it');
  if (request.statusCategory==='completed') fail(409,'Closed WatchPAT cases cannot be changed; create a new case for a new episode');
  const current=WATCHPAT_STAGES.findIndex(stage=>stage.id===request.status);
  if (current<0) fail(409,'Unknown WatchPAT stage; review the case');
  let stage=WATCHPAT_STAGES[current], assignedTo=request.assignedTo||'',assignedToName=request.assignedToName||'';
  let watchpat={...request.watchpat,checkpoints:[...(request.watchpat.checkpoints||[])]};
  let checkpoint={action,stage:stage.id,at:timestamp,actor:actorSub,actorName,role};
  if (action==='assign') {
    if ((input.assignedTo && input.assignedTo!==actorSub) || (assignedTo && assignedTo!==actorSub && !['operations-manager','executive'].includes(role))) fail(403,'Only the owner or operations can change a claimed case');
    assignedTo=actorSub; assignedToName=actorName;
  } else if (action==='watchpat-follow-up') {
    if (!WATCHPAT_BLOCKERS.includes(input.blocker) || !WATCHPAT_FOLLOWUP_DAYS.includes(input.followUpDays)) fail(400,'Select a blocker and next follow-up interval');
    watchpat.blocker=input.blocker;watchpat.dueAt=due(timestamp,input.followUpDays);
    checkpoint={...checkpoint,blocker:input.blocker,dueAt:watchpat.dueAt};
    assignedTo ||= actorSub; assignedToName ||= actorName;
  } else if (action==='milestone' || action==='resolve') {
    const target=action==='resolve'?input.outcome:input.status;
    stage=target===WATCHPAT_REDIRECT.id?WATCHPAT_REDIRECT:WATCHPAT_STAGES[current+1];
    if (!stage || stage.id!==target || (action==='resolve')!==(stage.category==='completed')) fail(409,'Complete the preceding WatchPAT stage first');
    if (stage.provider && role!=='provider') fail(403,'Only an authorized treating provider can attest clinical review or redirect');
    if (input.attested!==true || input.evidence!==stage.evidence) fail(400,'Confirm the required synthetic evidence before updating this stage');
    if (stage.id==='wp_report_received') {
      if (!WATCHPAT_REPORT_OUTCOMES.includes(input.reportOutcome)) fail(400,'Record the simulated interpreted report outcome');
      watchpat.reportOutcome=input.reportOutcome;
    }
    if (stage.id==='wp_reviewed') {
      if (!WATCHPAT_REPORT_OUTCOMES.includes(watchpat.reportOutcome)) fail(409,'Record the interpreted report first');
      const needsPsg=['negative','inconclusive','technically-inadequate'].includes(watchpat.reportOutcome);
      const required=needsPsg?'in-lab-psg-plan-documented':'clinical-plan-documented';
      if (input.nextStep!==required) fail(400,needsPsg?'Document the in-lab polysomnography plan for this result':'Document the clinical follow-up plan');
      watchpat.nextStep=required;
    }
    watchpat.blocker='none'; watchpat.dueAt=due(timestamp,stage.days);
    checkpoint={...checkpoint,stage:stage.id,evidence:stage.evidence,...(stage.id==='wp_report_received'?{reportOutcome:watchpat.reportOutcome}:{}),...(stage.id==='wp_reviewed'?{nextStep:watchpat.nextStep}:{})};
    // Keep operational ownership separate from provider sign-off.
    if (!stage.provider) { assignedTo ||= actorSub; assignedToName ||= actorName; }
  } else fail(400,'Use the dedicated WatchPAT workflow for stage changes');
  watchpat.checkpoints=[...watchpat.checkpoints,checkpoint];
  if(watchpat.checkpoints.length>200) fail(409,'Pilot history limit reached; have operations review this case');
  const changed=stage.id!==request.status;
  const next={...request,watchpat,dueAt:watchpat.dueAt,status:stage.id,statusCategory:stage.category,statusLabel:stage.label,
    assignedTo,assignedToName,assignedAt:assignedTo!==request.assignedTo?timestamp:request.assignedAt,
    statusChangedAt:changed?timestamp:request.statusChangedAt,firstResponseAt:request.firstResponseAt||timestamp,
    resolvedAt:stage.category==='completed'?timestamp:'',version:request.version+1,updatedAt:timestamp,updatedBy:actorSub,
    processedActionKeys:[...(request.processedActionKeys||[]).slice(-39),actionHash],
    statusHistory:changed?[...(request.statusHistory||[]),{status:stage.id,category:stage.category,at:timestamp,actor:actorSub,actorName,action}]:request.statusHistory};
  return {request:next,duplicate:false,actionHash,statusChanged:changed,previousStatus:request.status,action};
}
