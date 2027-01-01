// Read-only synthetic aggregate bridge. Uses only the established staff session verifier;
// no legacy storage calls, patient roster downloads, chart writes or external submissions.
const crypto = require("node:crypto");
const { getSession } = require("./_lib");
const PATH = "/v1/quality/ahead/summary";
const SCOPE = "synthetic-ahead-quality-summary";
const VERSION = "md-medicaid-py2027-catalog-2026-12-31.v1";
const ROLES = new Set(["admin","executive","provider","physician","crnp","care-manager","operations"]);
const EXPECTED = ["CDF","HBA1C","CBP","COL","EDU","AHU","WCV","DEV-CH"];
const json = (statusCode, body) => ({statusCode, headers:{"Content-Type":"application/json","Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff"}, body:JSON.stringify(body)});
function qualityToken(session, secret, now) {
  const role=String(session.healthRole || session.role || "").trim().toLowerCase();
  if (!secret || !session.staffId || !ROLES.has(role)) throw Error("Quality authorization unavailable");
  const iat=Math.floor(now/1000);
  const payload=Buffer.from(JSON.stringify({iss:"bhw-crewhq",aud:"bhw-rcm-cloud",sub:`crew:${session.staffId}`,staffId:session.staffId,role,scope:SCOPE,iat,exp:iat+60})).toString("base64url");
  return payload+"."+crypto.createHmac("sha256",secret).update(payload).digest("base64url");
}
function project(summary) {
  if (summary?.schemaVersion!=="bhw.ahead-quality-readiness.v1" || summary.measureSetVersion!==VERSION
    || summary.performanceYear!==2027 || summary.scope!=="synthetic-BHW0000-only" || summary.reportingMode!=="readiness-only"
    || summary.externalSubmissionEnabled!==false || summary.officialResultsAvailable!==false
    || typeof summary.generatedAt!=="string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(summary.generatedAt)
    || !Number.isFinite(Date.parse(summary.generatedAt)) || !Array.isArray(summary.measures) || summary.measures.length!==8) throw Error("Unverified summary");
  const measures=EXPECTED.map((id,i)=>{
    const matches=summary.measures.filter(m=>m?.id===id);
    if(matches.length!==1) throw Error("Unverified measure");
    const m=matches[0],track=i<4?"clinical-reporting":"medicaid-claims-performance";
    const states=i<4?["candidate-evidence-present","evidence-unresolved"]:["awaiting-state-claims"];
    if(m.track!==track || !states.includes(m.evidenceStatus) || m.numerator!==null || m.denominator!==null || m.exclusions!==null
      || m.performanceRate!==null || m.officialResult!==null || m.submissionReady!==false) throw Error("Unverified result");
    return {id,track,evidenceStatus:m.evidenceStatus,performanceRate:null,submissionReady:false};
  });
  return {schemaVersion:summary.schemaVersion,measureSetVersion:VERSION,performanceYear:2027,scope:summary.scope,reportingMode:summary.reportingMode,
    generatedAt:summary.generatedAt,externalSubmissionEnabled:false,officialResultsAvailable:false,measures,
    tracking:{clinicalEvidencePresent:measures.filter(m=>m.evidenceStatus==="candidate-evidence-present").length,
      clinicalEvidenceUnresolved:measures.filter(m=>m.evidenceStatus==="evidence-unresolved").length,
      stateClaimsPending:4,rosterStatus:"unverified",reportingFormatStatus:"qrda-not-validated"}};
}
function createAheadSummaryHandler({sessionImpl=getSession,fetchImpl=fetch,environment=process.env,now=Date.now}={}) {
  return async event=>{
    if(event.httpMethod!=="GET")return json(405,{ok:false,error:"GET only."});
    const session=sessionImpl(event);
    if(!session?.staffId)return json(401,{ok:false,error:"Sign in to CrewHQ again."});
    if(!ROLES.has(String(session.healthRole||session.role||"").trim().toLowerCase()))return json(403,{ok:false,error:"Quality reporting role required."});
    if(environment.SYNTHETIC_AHEAD_QUALITY_ENABLED!=="true")return json(503,{ok:false,error:"Synthetic AHEAD quality reporting is disabled."});
    const query=event.queryStringParameters||{};
    if(Object.keys(query).some(k=>k!=="performanceYear") || (query.performanceYear && query.performanceYear!=="2027")
      || (event.multiValueQueryStringParameters?.performanceYear?.length||0)>1) return json(400,{ok:false,error:"Only the PY2027 aggregate shadow report is supported."});
    let base;
    try {base=new URL(environment.HEALTH_CORE_API_URL);if(base.protocol!=="https:"||base.username||base.password||base.search||base.hash||base.pathname!=="/")throw Error();}
    catch{return json(503,{ok:false,error:"Health Core quality reporting is unavailable."});}
    try {
      const response=await fetchImpl(base.origin+PATH+"?performanceYear=2027",{
        method:"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000),
        headers:{Authorization:"Bearer "+qualityToken(session,environment.CREWHQ_CLOUD_TOKEN_SECRET,now()),Accept:"application/json"}
      });
      if(!response.ok)return json([401,403,503].includes(response.status)?response.status:502,{ok:false,error:"Health Core quality reporting is unavailable."});
      const data=await response.json();
      if(data?.ok!==true)throw Error("Unconfirmed response");
      const summary=project(data.summary);
      return json(200,{ok:true,summary});
    } catch {return json(502,{ok:false,error:"Health Core quality report could not be verified."});}
  };
}
exports.handler=createAheadSummaryHandler();
exports._test={createAheadSummaryHandler,project,qualityToken};
