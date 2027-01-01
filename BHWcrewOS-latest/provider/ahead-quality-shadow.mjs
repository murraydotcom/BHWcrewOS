// One bounded AHEAD section within the existing Quality Command Center.
export const measures = Object.freeze([
  ["CDF","Depression screening and follow-up"],["HBA1C","HbA1c poor control (>9%)"],
  ["CBP","Controlling high blood pressure"],["COL","Colorectal cancer screening"],
  ["EDU","Emergency department utilization"],["AHU","Acute hospital utilization"],
  ["WCV","Child and adolescent well-care visits"],["DEV-CH","Developmental screening before age three"]
]);
const labels={"candidate-evidence-present":"Candidate evidence located","evidence-unresolved":"Evidence unresolved","awaiting-state-claims":"Awaiting state claims results"};
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const $=id=>document.getElementById(id);
let summary=null, requestGeneration=0;
function render() {
  const list=$("ahead-measures"); if(!list)return;
  list.replaceChildren();
  for(const [i,[id,title]] of measures.entries()){
    const row=el("div"); row.className="source-row";
    const info=el("div"); info.append(el("b",title),el("br"),el("span",i<4?"Clinical eCQM reporting · CRISP DAVE":"State claims-based performance"));
    const result=summary?.measures?.find(m=>m.id===id);
    const badge=el("span",result?labels[result.evidenceStatus]||"Unavailable":"Unavailable"); badge.className="status";
    row.append(info,badge);list.append(row);
  }
  $("ahead-download").disabled=!summary;
  $("ahead-evidence").textContent=summary?`${summary.tracking.clinicalEvidencePresent} / 4 clinical evidence signals located · 4 state claims results pending`:"No verified Health Core report. Counts and performance rates are unavailable.";
}
function clear(message) {++requestGeneration;summary=null;$("ahead-status").textContent=message;render();}
export async function refreshAhead() {
  if(document.hidden)return;
  const epoch=++requestGeneration; summary=null; render();
  $("ahead-status").textContent="Reading synthetic aggregate from Health Core…";
  try{
    const token=sessionStorage.getItem("crewos_token");
    if(!token)throw Error("Staff session required");
    const res=await fetch("/.netlify/functions/ahead-quality-summary?performanceYear=2027",{method:"GET",cache:"no-store",redirect:"error",
      headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(10000)});
    const data=await res.json();
    const s=data?.summary;
    if(!res.ok || data?.ok!==true || s?.performanceYear!==2027 || s?.scope!=="synthetic-BHW0000-only" || s?.reportingMode!=="readiness-only"
      || s?.externalSubmissionEnabled!==false || s?.officialResultsAvailable!==false || s?.measures?.length!==8)throw Error("Unavailable");
    if(epoch!==requestGeneration || document.hidden)return;
    summary=s;render();
    $("ahead-status").textContent="Synthetic readback: "+new Date(s.generatedAt).toLocaleString()+" · not a practice quality score.";
  }catch{
    if(epoch===requestGeneration)clear("Health Core AHEAD feed unavailable or not enabled. Sign in and verify the protected connection.");
  }
}
function download(){
  if(!summary)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(summary,null,2)],{type:"application/json"}));
  const link=el("a");link.href=url;link.download="BHW-AHEAD-2027-SYNTHETIC-readiness.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
if($("ahead-measures")){
  render();$("ahead-refresh").addEventListener("click",()=>void refreshAhead());
  $("ahead-download").addEventListener("click",download);
  document.addEventListener("visibilitychange",()=>document.hidden?clear("Report cleared while page is hidden."):void refreshAhead());
  window.addEventListener("pagehide",()=>clear("Report cleared."));
  setInterval(()=>{if(!document.hidden)void refreshAhead();},5*60*1000);
  void refreshAhead();
}
