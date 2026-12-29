/* TEST ONLY. Made-up people. Every request the page makes is answered here; nothing leaves the browser. */
(function(){
  if(!location.protocol.startsWith('http'))return;
  const token=exp=>btoa(JSON.stringify({exp,staffId:'s1',name:'Sample Staff',role:'Admin'}))+'.sig';
  if(!window.DEMO_SIGNED_OUT)try{sessionStorage.setItem('crewos_token',token(Date.now()+9e6));}catch(e){}
  const day=new Date().toISOString().slice(0,10),now=day+'T14:05:00Z';
  const msg=(id,name,type,source,summary,x={})=>({id,name,type,source,summary,status:'New',statusCategory:'received',received:now,version:1,bhwPatientId:'BHW9001',patientMatchStatus:'matched',...x});
  let items=[
    msg('v1','Sample Patient A','callback','voicemail','Asks to move a visit to next week.'),
    msg('v2','Unmatched caller','question','phone','Asks for office hours.',{bhwPatientId:'',patientMatchStatus:'unmatched'}),
    msg('t1','Sample Patient B','question','sms','Asks if forms are ready.',{canSms:true}),
    msg('w1','Sample Patient D','question','care-connect','Asks about parking.'),
    msg('t2','Sample Patient C','portal','portal','Sent a new address.'),
    ...['A','B','C','D','E','F'].map((n,i)=>msg('m'+i,'Sample Patient '+n,'medication','care-connect','Refill request, made-up medicine '+(i+1),{fromCheckIn:i%2===0,...(i>3?{status:'In progress',statusCategory:'in_progress'}:{}),...(i===1?{workflowContext:{details:'controlled'}}:{}),...(i===2?{workflowContext:{details:'follow-up'}}:{})}))];
  let faxes=[msg('f1','Sample Lab','fax','fax','Results, 3 pages.'),msg('f2','Sample Specialist','fax','fax','Visit note, 2 pages.')];
  const people=[
    {id:'p1',name:'Madeup Rivera',ctl:'BHW9001',dob:'1956-02-03',phone:'410-555-0101',payer:'Medicare',mco:'Sample Dual Plan',member:'SAMPLE123',status:'active',lastVisit:'2026-11-02',nextVisit:'2027-01-11'},
    {id:'p2',name:'Madeup Rivers',ctl:'BHW9002',dob:'1988-05-06',phone:'410-555-0102',payer:'Sample Health Plan',member:'SAMPLE456',status:'active'}];
  const saved={id:'c1',canDecide:true,hasDetails:true,decision:null,reason:{label:'Change of insurance'},file:{status:'waiting',changes:['New: Sample Dual Plan.']}};
  const check=id=>({patientId:id,state:'active',headline:'Active: Sample Dual Plan',billFirst:{plan:'Sample Dual Plan',memberId:'SAMPLE123',confirmed:true},thenBill:[{plan:'Sample Medicaid'}],inactive:[],problems:[],notes:[],nextStep:'Match the member ID to the card.',dateOfService:day,checkedAt:new Date().toISOString(),wellness:{status:'Upcoming',next:'2027-02-01',sentToCareManagement:true},saved:{check:{...saved}}});
  const pdf=btoa('%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj trailer<</Root 1 0 R>>');
  const calls=window.DEMO_CALLS=[];
  window.fetch=async function(url,o={}){
    url=String(url);const u=new URL(url,location.origin),body=o.body?JSON.parse(o.body):null,q=u.searchParams;
    if(!u.pathname.startsWith('/.netlify/functions/'))return new Response('',{status:404});
    const fn=u.pathname.split('/').pop();calls.push({fn,q:u.search,body});
    const J=(d,s=200)=>Response.json(JSON.parse(JSON.stringify(d)),{status:s});
    await new Promise(r=>setTimeout(r,60));
    if(fn==='auth'){
      if(body.action==='roster')return J({staff:[{id:'s1',name:'Sample Staff',role:'Front Desk'}]});
      if(body.action==='login')return J({token:token(Date.now()+9e6)});
      return J({error:'expired'},401);}
    if(window.DEMO_DOWN)throw new TypeError('Failed to fetch');
    if(window.DEMO_ENDED||!sessionStorage.getItem('crewos_token')||!/^Bearer .+/.test((o.headers||{}).Authorization||''))return J({error:'Sign in to CrewOS again'},401);
    if(fn==='frontdesk-data'&&!body){
      if(q.get('dir'))return J({specialists:[{name:'Sample Heart Doctor',specialty:'Cardiology',org:'Sample Heart Group',phone:'410-555-0110',fax:'410-555-0111',address:'1 Sample St',networks:['Sample Dual Plan'],preferred:true,wait:'2 weeks'},{name:'Sample Skin Doctor',specialty:'Dermatology',org:'Sample Skin Group',phone:'410-555-0120',fax:'410-555-0121',networks:['Sample Health Plan']}]});
      if(q.get('q')){const m=people.filter(p=>p.name.toLowerCase().includes(q.get('q').toLowerCase())||p.phone.replace(/\D/g,'').includes(q.get('q').replace(/\D/g,'')||'x'));return J(m.length===1?{matches:m,patient:m[0],requests:[]}:{matches:m});}
      if(q.get('pid')){const p=people.find(x=>x.id===q.get('pid'));return J({patient:p,requests:[{type:'Question',source:'sms',received:day,summary:'Asks if forms are ready.',status:'New'}]});}
      if(q.get('faxHistory'))return J({faxItems:[msg('f9','Sample Lab','fax','fax','Older results.',{status:'Done',statusCategory:'completed'})]});
      if(q.get('faxPage'))return J({faxItems:faxes});
      return J({items,faxItems:faxes});
    }
    if(fn==='frontdesk-data'){
      if(body.action==='start'||body.action==='done'){const set=i=>i.id===body.pageId?{...i,status:body.action==='start'?'In progress':'Done',statusCategory:body.action==='start'?'in_progress':'completed'}:i;items=items.map(set);faxes=faxes.map(set);return J({ok:true});}
      if(body.action==='sms')return J({status:'queued',movedToCommunicationLog:true});
      if(body.action==='link_patient')return J({bhwPatientId:body.bhwPatientId});
      if(body.action==='fax')return J({jobId:'demo-job'});
      if(body.action==='fax_status')return J({delivered:true});
      return J({ok:true});}
    if(fn==='insurance-check')return J(check(body.patientId));
    if(fn==='insurance-records'){
      if(body.action==='list')return J({patientId:body.patientId,checks:[{...saved,result:check(body.patientId),checkedAt:now,dateOfService:day,app:'CrewHQ',checkedBy:'Sample Staff',changes:[]}]});
      if(body.action==='details')return J({insurers:[{payer:'Sample Dual Plan',sections:[{title:'Copays',rows:[{label:'Office visit',value:'$0',services:[],lines:[]}]}]}]});
      if(body.action==='decide')return J({check:{...saved,canDecide:false,decision:{action:body.answer}}});
      return J({name:'sample.pdf',base64:pdf});}
    if(fn==='stedi')return J({active:true,planType:'',awvStatus:'Upcoming',awvNext:'2027-02-01',requestScope:'Sample',checkedAt:now,dateOfService:day,saved:{note:'Demo.'}});
    if(fn==='action'){const id='TMP-20261229-0001';people.push({id:'p9',name:body.name,ctl:id,dob:body.dob,phone:'',payer:body.insurance,member:body.memberId,status:'prospective'});return J({ok:true,id:'p9',bhwId:id});}
    if(fn==='referral-pdf')return J({pdf});
    if(fn==='referral-sync')return J({requestId:'demo-request',version:1,savedAt:now});
    return J({error:'demo'},404);
  };
  window.DEMO_RUN=async()=>{
  /* Drives every control in the real browser and prints what happened. */
  window.open=()=>null;
    const $=i=>document.getElementById(i),wait=ms=>new Promise(r=>setTimeout(r,ms)),out=[];
    const until=async f=>{for(let i=0;i<60;i++){let v;try{v=f();}catch(e){}if(v)return v;await wait(100);}return false;};
    const t=async(name,f)=>{let ok=false,why='';try{ok=await f();}catch(e){why=' '+e.message;}out.push((ok?'PASS ':'FAIL ')+name+why);};
    /* A press only counts if the control is on screen and nothing covers it. */
    const press=async el=>{if(!el)throw Error('missing control');el.scrollIntoView({block:'center'});await wait(60);const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,top=document.elementFromPoint(x,y);if(!r.width||!(el===top||el.contains(top)||top?.contains(el)))throw Error('covered or hidden: '+(el.id||el.textContent.slice(0,30)));if(r.right>innerWidth+1)throw Error('off the side');el.click();};
    const last=(fn,f=()=>true)=>calls.filter(c=>c.fn===fn&&f(c)).pop(),n=fn=>calls.filter(c=>c.fn===fn).length,type=(i,v)=>{$(i).value=v;$(i).dispatchEvent(new Event('input',{bubbles:true}));$(i).dispatchEvent(new Event('change',{bubbles:true}));};
    const btn=(root,text)=>[...document.querySelectorAll(root+' button')].find(b=>b.textContent.includes(text));
    await t('page is not wider than the screen',()=>document.documentElement.scrollWidth<=innerWidth);
    await t('messages load in three columns',()=>until(()=>$('col-voice').querySelector('.inb')&&$('col-text').querySelector('.inb')&&$('col-fax').querySelector('.inb')));
    await t('page opens at the top',()=>scrollY===0);
    await t('buttons stay inside their cards',()=>[...document.querySelectorAll('section button,section input,section select')].every(b=>{const r=b.getBoundingClientRect(),c=b.closest('section').getBoundingClientRect();return !r.width||r.right<=c.right-8;}));
    await t('no paid check runs by itself',()=>!n('insurance-check')&&!n('stedi'));
    await t('jump bar counts match the queue',()=>!$('jump-messages')||($('jump-messages').textContent==='6 waiting'&&$('jump-refills').textContent==='4 received'));
    await t('refill counts',()=>['received','controlled','followup','review'].map(k=>$('med-queue-'+k).textContent).join()==='4,1,1,2');
    for(const a of document.querySelectorAll('.jump a'))await t('jump to '+a.firstChild.textContent,async()=>{await press(a);await wait(150);const r=document.querySelector(a.hash).getBoundingClientRect();return r.top>=-2&&r.top<innerHeight-60&&(a.hash!=='#medication-dashboard'||$('medication-log').open);});
    await t('check with no patient asks for a patient, no request',async()=>{await press($('ins-run'));return /Look up a patient first/.test($('ins-result').textContent)&&!n('insurance-check');});
    await t('refill log lists all six',()=>$('medication-queue-list').querySelectorAll('.inb').length===6);
    if($('medication-log'))await t('refill log folds and opens',async()=>{$('medication-log').open=false;await press($('medication-log').querySelector('summary'));return $('medication-log').open&&$('medication-queue-list').getBoundingClientRect().height>100;});
    await t('refill Open request points at that request',()=>[...$('medication-queue-list').querySelectorAll('.open-request')].every((b,i)=>b.dataset.id==='m'+i));
    await t('medication guide opens and loads',async()=>{const f=document.querySelector('#medication-dashboard iframe'),d=f.closest('details');if(!d.open)await press(d.querySelector('summary'));f.scrollIntoView();const ok=await until(()=>f.contentDocument&&f.contentDocument.readyState==='complete'&&f.contentDocument.body.textContent.length>400);await wait(500);return ok;});
    await t('New refill request link',()=>!!document.querySelector('#medication-dashboard a[href="/medrefill.html"]'));
    await t('lookup by name offers both matches',async()=>{type('q','madeup');await press($('go'));return until(()=>/2 patients match/.test($('lkstatus').textContent));});
    await t('choosing a match shows the patient',async()=>{await press($('lkstatus').querySelector('button'));return until(()=>$('profile').classList.contains('show')&&/BHW9001/.test($('ins-patient').textContent));});
    await t('referral form fills from lookup',()=>$('g-pname').value==='Madeup Rivera');
    await t('Check insurance shows who to bill first',async()=>{await press($('ins-run'));return until(()=>/Bill first/.test($('ins-result').textContent)&&n('insurance-check')===1&&last('insurance-check').body.patientId==='BHW9001');});
    await t('saved PDF button',async()=>{await press($('ins-result').querySelector('[data-ins-pdf]'));return until(()=>last('insurance-records',c=>c.body.action==='pdf'));});
    await t('what the insurer returned',async()=>{await press($('ins-result').querySelector('.ins-all summary'));return until(()=>/Office visit/.test($('ins-result').textContent));});
    await t('Yes, update the file',async()=>{await press(btn('#ins-result','Yes, update'));return until(()=>/Patient Registry is updated/.test($('ins-result').textContent));});
    await t('Past checks',async()=>{await press($('ins-history').querySelector('summary'));return until(()=>/Sample Staff/.test($('ins-past').textContent));});
    await t('visit date clears the old answer',()=>{type('ins-dos',day);return $('ins-result').innerHTML==='';});
    await t('Medicare-only check',async()=>{await press($('verify-run').closest('details').querySelector('summary'));await press($('verify-run'));return until(()=>/AWV: Upcoming/.test($('verify-result').textContent));});
    await t('Medicare fresh check',async()=>{await press($('verify-refresh'));return until(()=>n('stedi')===2);});
    await t('new patient form asks for the missing fields',async()=>{await press($('new-person').querySelector('summary'));await press($('np-add'));return /Enter the legal first name/.test($('np-note').textContent)&&!n('action');});
    await t('new patient is added and chosen, no paid check',async()=>{const b=n('insurance-check');type('np-first','Madeup');type('np-last','Newcomer');type('np-dob','1990-01-02');type('np-payer','Sample Health Plan');await press($('np-add'));return until(()=>/Added and chosen/.test($('np-note').textContent)&&/no BHW number yet/.test($('ins-patient').textContent)&&n('insurance-check')===b);});
    await t('Check insurance for the new patient',async()=>{await press($('ins-run'));return until(()=>last('insurance-check').body.patientId==='TMP-20261229-0001'&&/Bill first/.test($('ins-result').textContent));});
    await t('no match opens the new patient form',async()=>{$('new-person').open=false;type('q','nobody');await press($('go'));return until(()=>$('new-person').open);});
    await t('Start moves a message out of the queue',async()=>{await press($('col-voice').querySelector('[data-id=v1][data-a=start]'));return until(()=>!$('col-voice').querySelector('[data-id=v1]'));});
    await t('Done moves a message out of the queue',async()=>{await press($('col-text').querySelector('[data-id=t2][data-a=done]'));return until(()=>!$('col-text').querySelector('[data-id=t2]'));});
    await t('Reply by text opens, needs the tick, sends',async()=>{await press($('col-text').querySelector('.reply'));const b=document.querySelector('.replybox');await press(b.querySelector('.quick-reply'));const s=b.querySelector('.send');if(!s.disabled)return false;await press(b.querySelector('.no-phi'));await press(s);return until(()=>last('frontdesk-data',c=>c.body&&c.body.action==='sms'));});
    await t('Review completed faxes, then back',async()=>{await press($('fax-history'));if(!await until(()=>/Older results/.test($('col-fax').textContent)))return false;await press($('fax-history'));return until(()=>/Visit note/.test($('col-fax').textContent));});
    await wait(1500);
    await t('Connect existing patient',async()=>{await press($('col-voice').querySelector('.link-patient'));await wait(700);type('q','rivera');await press($('go'));if(!await until(()=>!$('p-link-panel').hidden&&!$('p-link-confirm').disabled))return false;await press($('p-link-cancel'));return $('p-link-panel').hidden;});
    await t('referral snapshot counts',()=>$('c-spec').textContent==='2'&&$('c-pref').textContent==='1');
    await t('referral finder and Use in referral',async()=>{await press($('f-go'));await press(btn('#results','Use in referral'));return $('g-sname').value==='Sample Heart Doctor';});
    await wait(700);
    await t('Generate referral PDF',async()=>{await press($('g-make'));return until(()=>/Referral generated/.test($('g-status').textContent)&&$('g-fax').style.display==='block');});
    await t('Fax to specialist',async()=>{await press($('g-fax'));return until(()=>/confirmed delivery/.test($('g-status').textContent));});
    await t('reference links',()=>document.querySelectorAll('.links a').length===2);
    await t('page is still not wider than the screen',()=>document.documentElement.scrollWidth<=innerWidth);
    return out;
  };
})();
