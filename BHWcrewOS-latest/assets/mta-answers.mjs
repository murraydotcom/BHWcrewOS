// The MTA Mobility Part B draft answers on the Paperwork page. Only a Google
// reading returns them, so with OpenAI this gives '' and the panel stays hidden.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const NOTES={documented:'In the note',partial:'Partly in the note','needs-review':'No matching words in the note. Check this one.'};
const WHO=[['staff','For staff to look up in the chart'],['provider','For the certifying provider']];
export function mtaAnswersHtml({qa,needsInput}={}) {
 if(!Array.isArray(qa) || !qa.length) return '';
 const answered=qa.filter(q=>q.answer), asks=Array.isArray(needsInput)?needsInput:[];
 const answers=answered.map(q=>`<li><strong>${esc(q.label)}</strong><p style="white-space:pre-line">${esc(q.answer)}</p><small>${NOTES[q.status] || NOTES['needs-review']}${q.evidenceQuote?`: “${esc(q.evidenceQuote)}”`:''}</small></li>`).join('');
 const needed=WHO.map(([audience,title])=>{
  const rows=asks.filter(a=>(a.audience==='staff'?'staff':'provider')===audience);
  return rows.length?`<p><strong>${title}</strong></p><ul>${rows.map(a=>`<li>${esc(a.question)}</li>`).join('')}</ul>`:'';
 }).join('');
 return `<h3>MTA Part B: draft answers for provider review</h3><p>${answered.length} of ${qa.length} questions have a draft answer. These come from the pasted note. They do not fill the official form, and the certifying provider decides each one.</p>${answers?`<ol>${answers}</ol>`:'<p>The note does not answer these questions.</p>'}${needed?`<h4>Still needed</h4>${needed}`:''}`;
}
