import assert from 'node:assert/strict';
import test from 'node:test';
import {sanitizePatientRequest,applyPatientRequestAction} from '../cloud/operations-api/workflow-automation.mjs';
import {WATCHPAT_STAGES,WATCHPAT_REDIRECT,WATCHPAT_BLOCKERS,WATCHPAT_REPORT_OUTCOMES,WATCHPAT_FOLLOWUP_DAYS} from '../cloud/operations-api/watchpat-workflow.mjs';

// A minimal DOM harness checks the real client/module against the real pure domain
// functions, without authenticating to a live instance or relying on a browser binary.
class Element {
  constructor(tag='div'){this.tag=tag;this.children=[];this.dataset={};this.listeners={};this.checked=false;this.disabled=false;this.value='';this.classList={add(){},toggle(){}};}
  set textContent(value){this.text=String(value);this.children=[];}
  get textContent(){return (this.text||'')+this.children.map(c=>c.textContent).join('');}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;this.text='';}
  addEventListener(name,fn){this.listeners[name]=fn;}
  click(){assert.equal(this.disabled,false,`Button ${this.textContent} is disabled`);return this.listeners.click?.();}
  descendants(tag){return this.children.flatMap(node=>[...(node.tag===tag?[node]:[]),...node.descendants(tag)]);}
}
const waitFor=async(predicate)=>{for(let i=0;i<100;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,3));}throw Error('Timed out waiting for UI state');};
test('WatchPAT UI connects, creates, claims, saves a blocker, refreshes under provider role, and records simulated checkpoints',async()=>{
  const originals={document:globalThis.document,fetch:globalThis.fetch,sessionStorage:globalThis.sessionStorage};
  let role='care-manager',rows=[];let nodes;
  const setup=()=>{nodes=new Map();const get=id=>{if(!nodes.has(id))nodes.set(id,new Element(['create','refresh'].includes(id)?'button':'div'));return nodes.get(id);};get('filter').value='open';globalThis.document={getElementById:get,createElement:tag=>new Element(tag),querySelectorAll:()=>[...get('case-detail').descendants('button'),...get('cases').descendants('button')]};return get;};
  globalThis.sessionStorage={getItem:()=> 'synthetic-session'};
  globalThis.fetch=async(url,options={})=>{
    const path=String(url).split('?')[0], method=options.method||'GET', body=options.body&&JSON.parse(options.body),user={sub:`crew:synthetic-${role}`,name:`Synthetic ${role}`,role};
    try{
      if(path.endsWith('operations-cloud-config'))return Response.json({enabled:true,apiBase:'https://synthetic.invalid'});
      if(path.endsWith('operations-cloud-token'))return Response.json({token:'synthetic',expiresIn:300,role});
      if(path.endsWith('/watchpat/contract'))return Response.json({mode:'synthetic',patientId:'BHW0000',externalSubmissionEnabled:false,canApprove:role==='provider',role,stages:WATCHPAT_STAGES,redirect:WATCHPAT_REDIRECT,blockers:WATCHPAT_BLOCKERS,reportOutcomes:WATCHPAT_REPORT_OUTCOMES,followUpDays:WATCHPAT_FOLLOWUP_DAYS});
      if(path.endsWith('/patient-requests')&&method==='GET')return Response.json({requests:rows.map(r=>({...r,canAct:true}))});
      if(path.endsWith('/patient-requests')&&method==='POST'){const request=sanitizePatientRequest(body,{user});rows.push(request);return Response.json({request});}
      if(path.endsWith('/actions')){const index=rows.findIndex(r=>r.id===decodeURIComponent(path.split('/').at(-2)));const result=applyPatientRequestAction(rows[index],body,{user});rows[index]=result.request;return Response.json(result);}
      return Response.json({error:'Unknown synthetic request'},{status:404});
    }catch(error){return Response.json({error:error.message},{status:error.status||500});}
  };
  try{
    let get=setup();await import('../bhw-watchpat.mjs?staff');await waitFor(()=>get('connection').textContent.startsWith('Connected'));
    const button=label=>get('case-detail').descendants('button').find(b=>b.text===label);
    const saved=()=>waitFor(()=>get('connection').textContent.startsWith('Saved and read back')&&!get('create').disabled);
    get('create').click();await saved();assert.equal(rows[0].status,'wp_candidate');assert.ok(get('case-detail').textContent.includes('Awaiting a treating-provider account'));assert.equal(button('Record checkpoint'),undefined);
    assert.equal(get('cases').children[0].disabled,false);
    button('Claim case').click();await saved();assert.equal(rows[0].assignedTo,'crew:synthetic-care-manager');
    const selectors=get('case-detail').descendants('select');selectors[0].value='portal-access';selectors[1].value='3';button('Record follow-up').click();await saved();assert.equal(rows[0].watchpat.blocker,'portal-access');
    role='provider';get=setup();await import('../bhw-watchpat.mjs?provider');await waitFor(()=>get('connection').textContent.startsWith('Connected'));
    get('case-detail').descendants('input')[0].checked=true;button('Record checkpoint').click();await saved();assert.equal(rows[0].status,'wp_provider_approved');assert.equal(rows[0].watchpat.checkpoints.at(-1).role,'provider');
    role='care-manager';get=setup();await import('../bhw-watchpat.mjs?staff-again');await waitFor(()=>get('connection').textContent.startsWith('Connected'));
    get('case-detail').descendants('input')[0].checked=true;button('Record checkpoint').click();await saved();assert.equal(rows[0].status,'wp_order_submitted');assert.equal(rows[0].watchpat.externalSubmissionEnabled,false);
  }finally{Object.assign(globalThis,originals);}
});
