import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {sign}=require('../netlify/functions/_lib.js');
const {handler}=require('../netlify/functions/disability-analyze.js');
// Every name, date and detail here is made up.
const PACKET={program:'private',packetText:'How long can the patient stand?',guidelines:'Own occupation.',notes:'Observed antalgic gait.',patientReport:'I need breaks.',questions:[{id:'core-0',question:'Function?',answer:''}]};
const REVIEW={summary:'Synthetic review',strengths:'',gaps:'',conflicts:'',
 requirements:[{question:'Stand?',audience:'clinician',source:'packet',quote:'How long can the patient stand?',location:'Page 1'},{question:'Invented?',audience:'clinician',source:'packet',quote:'Nonexistent text',location:''}],
 suggestions:[{id:'core-0',answer:'Antalgic gait observed.',evidence:[{source:'clinical-note',quote:'Observed antalgic gait.'}]},{id:'core-0',answer:'Cannot work.',evidence:[{source:'clinical-note',quote:'Cannot work.'}]}],
 followups:[{audience:'patient',question:'How long do breaks last?'}]};
const KEYS=['SESSION_SECRET','OPENAI_API_KEY','RCM_CLOUD_API_URL','CREWHQ_CLOUD_TOKEN_SECRET','USE_GOOGLE_DISABILITY_ANALYZE'];
async function ask({setting,payload={},google=()=>Response.json({ok:true,review:REVIEW}),unset=[],signedIn=true}={}) {
 const saved=KEYS.map(k=>[k,process.env[k]]),fetchBefore=global.fetch,calls={google:[],openai:0};
 try {
  Object.assign(process.env,{SESSION_SECRET:'s',OPENAI_API_KEY:'synthetic',RCM_CLOUD_API_URL:'https://cloud.example',CREWHQ_CLOUD_TOKEN_SECRET:'c'});
  delete process.env.USE_GOOGLE_DISABILITY_ANALYZE;if(setting!==undefined)process.env.USE_GOOGLE_DISABILITY_ANALYZE=setting;
  for(const k of unset)delete process.env[k];
  global.fetch=async(url,options)=>{
   if(url==='https://cloud.example/v1/disability/analyze'){calls.google.push({body:JSON.parse(options.body),claims:JSON.parse(Buffer.from(options.headers.Authorization.slice(7).split('.')[0],'base64url'))});return google();}
   assert.equal(url,'https://api.openai.com/v1/chat/completions');calls.openai++;return Response.json({choices:[{finish_reason:'stop',message:{content:'{"summary":"From OpenAI"}'}}]});
  };
  const response=await handler({httpMethod:'POST',headers:signedIn?{authorization:`Bearer ${sign({staffId:'test-staff',role:'MA',exp:Date.now()+60000})}`}:{},body:JSON.stringify({patientId:'BHW0000',identityConfirmed:true,...PACKET,...payload})});
  return {status:response.statusCode,body:JSON.parse(response.body),calls};
 }finally{global.fetch=fetchBefore;for(const [k,v] of saved)if(v===undefined)delete process.env[k];else process.env[k]=v;}
}
const readers=({calls})=>[calls.google.length,calls.openai];
test('with the disability switch missing or off, the packet is reviewed by OpenAI as before',async()=>{
 for(const setting of [undefined,'','false']){const result=await ask({setting});assert.equal(result.body.summary,'From OpenAI');assert.deepEqual(readers(result),[0,1]);}
 assert.equal((await ask({unset:['OPENAI_API_KEY']})).status,503);
});
test('with the switch on, the packet goes to Google and the page gets quote-checked results',async()=>{
 const {status,body,calls}=await ask({setting:'true',unset:['OPENAI_API_KEY']});
 assert.equal(status,200);assert.equal(calls.openai,0);
 assert.deepEqual(body.requirements.map(r=>r.question),['Stand?']);assert.deepEqual(body.suggestions.map(s=>s.answer),['Antalgic gait observed.']);
 assert.deepEqual(body.followups,REVIEW.followups.map(({question,audience})=>({question,audience})));assert.equal(body.requiresClinicianReview,true);
 const [{body:sent,claims}]=calls.google;
 assert.deepEqual(sent,PACKET);assert.deepEqual([claims.iss,claims.staffId],['bhw-crewhq','test-staff']);
});
test('test mode sends only BHW0000 packets to Google',async()=>{
 assert.deepEqual(readers(await ask({setting:'test'})),[1,0]);
 assert.deepEqual(readers(await ask({setting:'test',payload:{patientId:'BHW0001'}})),[0,1]);
});
test('when Google fails, staff see an error and the packet never goes to OpenAI',async()=>{
 for(const [options,status] of [
  [{google:()=>{throw Error(PACKET.notes);}},502],[{google:()=>{throw new DOMException('late','TimeoutError');}},504],
  [{google:()=>Response.json({error:'The AI reader is busy.'},{status:429})},429],[{google:()=>Response.json({error:'authentication required'},{status:401})},502],
  [{google:()=>Response.json({ok:true})},502],[{unset:['RCM_CLOUD_API_URL']},503],[{unset:['CREWHQ_CLOUD_TOKEN_SECRET']},503],
  [{payload:{identityConfirmed:false}},400],[{payload:{notes:'x'.repeat(60001)}},400],[{signedIn:false},401],
 ]) {
  const result=await ask({setting:'true',...options});
  assert.equal(result.status,status);assert.equal(result.calls.openai,0);assert.doesNotMatch(JSON.stringify(result.body),/antalgic/);
  if(status>=429)assert.match(result.body.error,/Your answers have not changed\.$/);
 }
});
