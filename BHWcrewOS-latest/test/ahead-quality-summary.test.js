const test=require("node:test");
const assert=require("node:assert/strict");
const {createAheadSummaryHandler}=require("../netlify/functions/ahead-quality-summary")._test;
const env={SYNTHETIC_AHEAD_QUALITY_ENABLED:"true",HEALTH_CORE_API_URL:"https://health.example.test",CREWHQ_CLOUD_TOKEN_SECRET:"test-only"};
const session={staffId:"test",role:"provider"};
const ev={httpMethod:"GET",queryStringParameters:{performanceYear:"2027"}};
const fixture=()=>({
  schemaVersion:"bhw.ahead-quality-readiness.v1",measureSetVersion:"md-medicaid-py2027-catalog-2026-12-31.v1",
  performanceYear:2027,scope:"synthetic-BHW0000-only",reportingMode:"readiness-only",generatedAt:"2027-01-01T00:00:00.000Z",
  externalSubmissionEnabled:false,officialResultsAvailable:false,privateName:"NEVER RETURN",
  measures:["CDF","HBA1C","CBP","COL","EDU","AHU","WCV","DEV-CH"].map((id,i)=>({
    id,track:i<4?"clinical-reporting":"medicaid-claims-performance",evidenceStatus:i<4?(i===0?"candidate-evidence-present":"evidence-unresolved"):"awaiting-state-claims",
    numerator:null,denominator:null,exclusions:null,performanceRate:null,officialResult:null,submissionReady:false,privateEvidence:"NEVER RETURN"
  }))
});
test("only authenticated approved staff get exact aggregate metadata; signed token bounded to 60 seconds",async()=>{
  let observed;
  const handler=createAheadSummaryHandler({environment:env,sessionImpl:()=>session,fetchImpl:async(url,options)=>{
    observed={url,options};return Response.json({ok:true,summary:fixture(),clinical:"NEVER RETURN"});
  }});
  const response=await handler(ev);assert.equal(response.statusCode,200);
  assert.equal(response.headers["Cache-Control"],"no-store, private");assert.doesNotMatch(response.body,/NEVER RETURN/);
  const body=JSON.parse(response.body);assert.equal(body.summary.tracking.clinicalEvidencePresent,1);
  assert.equal(body.summary.measures.length,8);
  const token=JSON.parse(Buffer.from(observed.options.headers.Authorization.slice(7).split(".")[0],"base64url"));
  assert.equal(token.scope,"synthetic-ahead-quality-summary");assert.equal(token.exp-token.iat,60);
  assert.equal(observed.url,"https://health.example.test/v1/quality/ahead/summary?performanceYear=2027");
  assert.equal(observed.options.redirect,"error");
});
test("disabled, unauthenticated, wrong role, writes and patient filters fail before network",async()=>{
  let calls=0;
  const fetchImpl=async()=>{calls++;return Response.json({ok:true,summary:fixture()});};
  const create=(environment=env,viewer=session)=>createAheadSummaryHandler({environment,sessionImpl:()=>viewer,fetchImpl});
  assert.equal((await create(env,null)(ev)).statusCode,401);
  assert.equal((await create(env,{...session,role:"staff"})(ev)).statusCode,403);
  assert.equal((await create({...env,SYNTHETIC_AHEAD_QUALITY_ENABLED:"false"})(ev)).statusCode,503);
  assert.equal((await create()( {...ev,httpMethod:"POST"} )).statusCode,405);
  assert.equal((await create()( {...ev,queryStringParameters:{patient:"BHW1234"}} )).statusCode,400);
  assert.equal((await create({...env,HEALTH_CORE_API_URL:"https://user:secret@health.example.test"})(ev)).statusCode,503);
  assert.equal(calls,0);
});
test("malformed, official-looking, duplicate or incompatible upstream results fail closed",async()=>{
  for(const change of [
    s=>{s.measures[0].performanceRate=100;},
    s=>{s.measures[1].id="CDF";},
    s=>{s.scope="all-patients";},
    s=>{s.externalSubmissionEnabled=true;},
    s=>{s.generatedAt="patient name";}
  ]){
    const summary=fixture();change(summary);
    const handler=createAheadSummaryHandler({environment:env,sessionImpl:()=>session,fetchImpl:async()=>Response.json({ok:true,summary})});
    assert.equal((await handler(ev)).statusCode,502);
  }
});
