import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const require=createRequire(import.meta.url);
const D=require('../assets/positive-ana-differential.js');
const centromere={anaPatterns:[{code:'LC-016303',label:'Centromere Pattern',titer:320}],antibodies:[{key:'CenB',label:'Centromere B'}],symptoms:[{group:'Renal / Vascular',label:"Raynaud's (color-changing fingers/toes)"},{group:'Skin / Mucosa',label:'Puffy fingers'},{group:'GI / Hepatic',label:'Severe reflux / regurgitation'}]};
test('retains the original 100-condition matrix and prioritizes evidence-supported clinical considerations',()=>{
 assert.equal(D.matrix.length,100);
 assert.equal(new Set(D.matrix.map(x=>x.id)).size,100);
 const result=D.assess(centromere);
 assert.equal(result.differential[0].id,7);
 assert.ok(result.differential[0].mechanism);
 assert.ok(result.differential[0].supporting.some(x=>x.type==='Antibody'));
 assert.ok(result.differential[0].supporting.some(x=>x.type==='Clinical'));
 assert.ok(result.differential.every(x=>!Object.hasOwn(x,'probability')&&!Object.hasOwn(x,'score')));
 assert.ok(result.workup.length);
});
test('lupus-related renal evidence prioritizes organ involvement',()=>{
 const result=D.assess({anaPatterns:[{code:'AC-1',label:'Homogeneous',titer:640}],antibodies:[{key:'dsDNA',label:'dsDNA'}],labs:[{key:'c3Low',label:'C3 low'},{key:'rbcCasts',label:'RBC casts present'}],symptoms:[{group:'Renal / Vascular',label:'Blood in urine'}]});
 assert.equal(result.differential[0].id,99);
 assert.ok(result.differential.some(x=>x.id===1));
 assert.ok(result.differential[0].clarify.some(x=>/urgency/.test(x)));
});
test('isolated nonspecific ANA and fatigue do not generate unsupported disease priorities',()=>{
 assert.deepEqual(D.assess({anaPatterns:[{code:'LC-016295',titer:80}],symptoms:[{label:'Fatigue'}]}).differential,[]);
});
test('historical grouped symptom selections are not inferred as individual confirmed symptoms',()=>{
 assert.deepEqual(D.assess({symptoms:[{label:'Foamy urine / edema',group:'Historical grouped symptom — clarify individual findings'}]}).differential,[]);
});
test('the worksheet retains independent symptom choices and places observations before the differential',async()=>{
 const page=(await readFile(new URL('../bhw-positive-ana.html',import.meta.url),'utf8')).replace(/\r\n?/g,'\n');
 const a=page.indexOf('const SYMPTOM_CANDIDATES='),b=page.indexOf(';\nconst SOURCE_SYMPTOM_LABELS=',a),c=b+';\nconst SOURCE_SYMPTOM_LABELS='.length,d=page.indexOf(';\nconst SOURCE_SYMPTOM_SET',c);
 assert.ok(a>=0&&b>a&&d>c);
 const groups=vm.runInNewContext('('+page.slice(a+'const SYMPTOM_CANDIDATES='.length,b)+')');
 const active=new Set(vm.runInNewContext('('+page.slice(c,d)+')'));
 const choices=Object.values(groups).flat().filter(x=>active.has(x));
 assert.ok(choices.length>=164);
 assert.equal(new Set(choices).size,choices.length);
 for(const label of ['Joint pain','Joint swelling','Foamy urine','Edema','Puffy fingers','Sclerodactyly','Oral ulcers','Nasal ulcers','Fatigue','Malaise'])assert.ok(choices.includes(label),label);
 const render=page.slice(page.indexOf("  $('results').innerHTML=hasObservations"),page.indexOf("  window._note=",page.indexOf("  $('results').innerHTML=hasObservations")));
 assert.ok(render.indexOf('symptomHtml+historicalSymptomsHtml+abHtml+labHtml')>=0);
 assert.ok(render.indexOf('symptomHtml+historicalSymptomsHtml+abHtml+labHtml')<render.indexOf('evidenceFirstHtml(analysisRecord.evidenceFirstReview)'));
 for(const match of page.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))if(match[1].trim())new vm.Script(match[1]);
});
