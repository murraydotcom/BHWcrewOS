import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {nurseBrief} from '../assets/fmla-studio.mjs';
const require=createRequire(import.meta.url);
const {sign}=require('../netlify/functions/_lib.js');
const {handler}=require('../netlify/functions/fmla-analyze.js');
// Every name, date and detail here is made up.
const NOTES='Flares 2 times per month.',INTAKE={requestId:'synthetic-request',bhwPatientId:'BHW0000',formType:'WH-380-F',answers:{leavePattern:'Intermittent'}};
const READING={summary:'Synthetic review',nursePreBrief:'Joint flares.\nPatient asks for leave.',leaveOptions:[{type:'intermittent',detail:'2 times per month',source:'clinical-note',evidence:'2 times per month'}],questions:[{audience:'clinician',question:'Confirm necessity'}],suggestions:[{field:'episodeFrequency',value:'2',source:'clinical-note',evidence:'2 times per month'}]};
const KEYS=['SESSION_SECRET','OPENAI_API_KEY','RCM_CLOUD_API_URL','CREWHQ_CLOUD_TOKEN_SECRET','USE_GOOGLE_FMLA_ANALYZE'];
async function ask({setting,payload={},google=()=>Response.json({ok:true,...READING,model:'synthetic'}),env={},signedIn=true}={}) {
 const saved=KEYS.map(k=>[k,process.env[k]]),fetchBefore=global.fetch,calls={google:[],openai:0};
 try {
  Object.assign(process.env,{SESSION_SECRET:'s',OPENAI_API_KEY:'synthetic',RCM_CLOUD_API_URL:'https://cloud.example',CREWHQ_CLOUD_TOKEN_SECRET:'c'});
  delete process.env.USE_GOOGLE_FMLA_ANALYZE;if(setting!==undefined)process.env.USE_GOOGLE_FMLA_ANALYZE=setting;
  for(const k in env)delete process.env[k];
  global.fetch=async(url,options)=>{
   if(url.endsWith('/leave-requests'))return Response.json({requests:[INTAKE]});
   if(url==='https://cloud.example/v1/fmla/analyze'){calls.google.push({body:JSON.parse(options.body),claims:JSON.parse(Buffer.from(options.headers.Authorization.slice(7).split('.')[0],'base64url'))});return google();}
   assert.equal(url,'https://api.openai.com/v1/chat/completions');calls.openai++;return Response.json({choices:[{message:{content:'{"summary":"From OpenAI"}'}}]});
  };
  const response=await handler({httpMethod:'POST',headers:signedIn?{authorization:`Bearer ${sign({staffId:'test-staff',role:'MA',exp:Date.now()+60000})}`}:{},body:JSON.stringify({patientId:'BHW0000',requestId:'synthetic-request',formType:'WH-380-F',notes:NOTES,...payload})});
  return {status:response.statusCode,body:JSON.parse(response.body),calls};
 }finally{global.fetch=fetchBefore;for(const [k,v] of saved)if(v===undefined)delete process.env[k];else process.env[k]=v;}
}
test('with the FMLA switch missing or off, the review stays on OpenAI and today’s shape',async()=>{
 for(const setting of [undefined,'','false']) {
  const {status,body,calls}=await ask({setting});
  assert.equal(status,200);assert.deepEqual([calls.google.length,calls.openai],[0,1]);
  assert.deepEqual(body,{summary:'From OpenAI',questions:[],suggestions:[],requiresClinicianReview:true});
 }
 assert.equal((await ask({env:{OPENAI_API_KEY:1}})).status,503);
});
test('with the switch on, notes, intake and certification fields go to Google',async()=>{
 const {status,body,calls}=await ask({setting:'true',env:{OPENAI_API_KEY:1}});
 assert.equal(status,200);assert.equal(calls.openai,0);assert.deepEqual(body,{...READING,requiresClinicianReview:true});
 const [{body:sent,claims}]=calls.google;
 assert.deepEqual([sent.formType,sent.notes,sent.intakeAnswers],['WH-380-F',NOTES,INTAKE.answers]);
 assert.deepEqual([claims.iss,claims.staffId,claims.role],['bhw-crewhq','test-staff','MA']);
 assert.ok(sent.fields.length>50);
 assert.deepEqual(sent.fields.find(f=>f.key==='perMonth'),{key:'perMonth',label:'Episodes per month',checkbox:true});
 for(const key of ['carePatient','patientName','employeeName'])assert.equal(sent.fields.some(f=>f.key===key),false);
});
test('test mode sends only BHW0000 to Google',async()=>{
 assert.deepEqual((({calls})=>[calls.google.length,calls.openai])(await ask({setting:'test'})),[1,0]);
 assert.deepEqual((({calls})=>[calls.google.length,calls.openai])(await ask({setting:'test',payload:{patientId:'BHW0001',requestId:undefined}})),[0,1]);
});
test('when Google fails, staff see an error and the notes never go to OpenAI',async()=>{
 for(const [options,status] of [
  [{google:()=>{throw Error(NOTES);}},502],[{google:()=>{throw new DOMException('late','TimeoutError');}},504],
  [{google:()=>Response.json({error:'The AI reader is busy.'},{status:429})},429],[{google:()=>Response.json({error:'authentication required'},{status:401})},502],
  [{google:()=>Response.json({error:'not found'},{status:404})},502],[{google:()=>new Response('<html>')},502],
  [{env:{CREWHQ_CLOUD_TOKEN_SECRET:1},payload:{requestId:undefined}},503],[{payload:{requestId:'wrong-request'}},409],[{signedIn:false},401],[{payload:{notes:' '}},400],
 ]) {
  const result=await ask({setting:'true',...options});
  assert.equal(result.status,status);assert.equal(result.calls.openai,0);assert.doesNotMatch(JSON.stringify(result.body),/Flares/);
  if(status>=429)assert.match(result.body.error,/Your draft has not changed\.$/);
 }
});
test('the nurse brief shows only for a Google reading and escapes what the record says',()=>{
 assert.equal(nurseBrief({summary:'From OpenAI'}),'');
 const html=nurseBrief({nursePreBrief:'<img src=x>',leaveOptions:[{type:'reduced',detail:'4 hours <b>',source:'patient-report',evidence:'"4 hours"'}]});
 assert.doesNotMatch(html,/<img|<b>/);assert.match(html,/Reduced schedule:.*4 hours &lt;b&gt;.*Patient says: &quot;4 hours&quot;/);
 assert.match(html,/suggested for provider review/);assert.match(nurseBrief({leaveOptions:[]}),/do not describe a leave pattern/);
});
