// Hours & Schedule. The server decides whose rows are returned; this page only draws them.
const API = '/.netlify/functions/crew-hours';
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const LUNCHES = [[0, 'No lunch'], [30, '30 min'], [45, '45 min'], [60, '1 hour']];
const add = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const nice = (date, options = { month: 'short', day: 'numeric' }) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const clock = (time) => { if (!time) return ''; const h = +time.slice(0, 2); return (h % 12 || 12) + ':' + time.slice(3) + (h < 12 ? ' AM' : ' PM'); };
const hours = (minutes) => (Math.round(minutes / 0.6) / 100).toFixed(2);
const usd = (n) => Number(n || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const lunchText = (n) => n ? `, ${n} min lunch` : '';
const shiftText = (s) => s ? `${clock(s.start)} to ${s.end ? clock(s.end) : '…'}${lunchText(s.lunch)}` : 'Off';
const shiftsText = (list) => list?.length ? list.map(shiftText).join('; ') : 'No hours';
const STATUS = { open: 'Not sent', sent: 'Sent', approved: 'Approved' };

const st = { tab: '', week: '', data: null, edits: {}, open: new Set(), plan: null, code: '' };
let busy = false, timer;
function say(text) { clearTimeout(timer); $('say').textContent = text; timer = setTimeout(() => { $('say').textContent = ''; }, 6000); }

async function call(body, query = '') {
  let token = ''; try { token = sessionStorage.getItem('crewos_token') || ''; } catch { /* storage unavailable */ }
  const response = await fetch(API + query, { method: body ? 'POST' : 'GET', cache: 'no-store', headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) { try { sessionStorage.removeItem('crewos_token'); } catch { /* storage unavailable */ } location.replace('/crewos?next=' + encodeURIComponent('/bhw-hours.html')); }
  if (!response.ok) throw new Error(data.error || "That didn't go through. Try again.");
  return data;
}
async function load() {
  try {
    st.data = await call(null, st.week ? '?week=' + st.week : '');
    st.week = (st.data.team || st.data.mine.week).week; st.edits = {};
    if (!st.tab) st.tab = st.data.team ? 'review' : 'hours';
    draw();
  } catch (error) { $('view').innerHTML = `<div class="note">${esc(error.message)}</div><p style="margin-top:12px"><button data-do="reload">Try again</button></p>`; }
}
async function act(body, done) {
  if (busy) return null; busy = true;
  document.querySelectorAll('main button').forEach((b) => { b.disabled = true; });
  try { const result = await call(body); if (done) say(done); await load(); return result; }
  catch (error) { say(error.message); document.querySelectorAll('main button').forEach((b) => { b.disabled = false; }); return null; }
  finally { busy = false; }
}

// ---------- shared pieces ----------
const weekBar = (week) => `<div class="row"><button data-do="week" data-n="-7" aria-label="Earlier week">‹</button><h2>${nice(week)} to ${nice(add(week, 6))}</h2><button data-do="week" data-n="7" aria-label="Later week">›</button></div>`;
function editor(key, day, extra = '') {
  const e = st.edits[key] || (st.edits[key] = { shifts: day.shifts.length ? day.shifts.map((s) => ({ ...s })) : [{ start: '', end: '', lunch: 0 }], note: day.note, version: day.version, reason: '' });
  return `<div class="edit" data-key="${esc(key)}">${e.shifts.map((s, i) => `<div class="shift">
    <label>Started<input type="time" data-f="start" data-i="${i}" value="${esc(s.start)}"></label><label>Finished<input type="time" data-f="end" data-i="${i}" value="${esc(s.end)}"></label>
    <div class="wide"><span class="soft">Take out lunch</span><div class="chips" style="margin-top:6px">${LUNCHES.map(([n, l]) => `<button type="button" data-do="lunch" data-i="${i}" data-n="${n}" aria-pressed="${s.lunch === n}">${l}</button>`).join('')}<label style="grid-auto-flow:column;align-items:center">Other, in minutes<input style="width:84px" inputmode="numeric" data-f="lunch" data-i="${i}" value="${LUNCHES.some(([n]) => n === s.lunch) ? '' : esc(s.lunch)}"></label></div></div>
    ${e.shifts.length > 1 ? `<button type="button" class="link wide" data-do="drop" data-i="${i}">Remove these times</button>` : ''}</div>`).join('')}
    <p class="soft">Take out lunch only when you were fully off duty for at least 30 minutes. Shorter breaks count as time worked (29 CFR 785.18 and 785.19).</p>
    <button type="button" class="link" data-do="more">Add another shift on this day</button>
    <label>Note, if you need one. Leave patient details out.<input data-f="note" maxlength="300" value="${esc(e.note)}"></label>${extra}
    <div class="acts"><button type="button" class="main" data-do="save">Save this day</button>${day.shifts.length ? '<button type="button" data-do="clear">Clear this day</button>' : ''}</div></div>`;
}
const changeLine = (row) => `<div><b>${esc(row.by)}</b> ${esc(row.action)}${row.date ? ' ' + esc(nice(row.date, { weekday: 'short', month: 'short', day: 'numeric' })) : ''}${row.before?.shifts || row.after?.shifts ? `<br><span class="soft">${row.before ? esc(shiftsText(row.before.shifts)) + ' → ' : ''}${esc(shiftsText(row.after?.shifts))}</span>` : ''}${row.reason ? `<br><span class="soft">Reason: ${esc(row.reason)}</span>` : ''}<br><span class="soft">${esc(new Date(row.at).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }))}</span></div>`;

// ---------- each person's own view ----------
function hoursView() {
  const w = st.data.mine.week, today = w.days.find((d) => d.date === w.today), running = today?.shifts.find((s) => !s.end), locked = w.status !== 'open';
  return `${today && !locked ? `<section class="band"><div class="row"><div><h2>Today</h2><p class="soft">${today.scheduled.shift ? 'Scheduled ' + esc(shiftText(today.scheduled.shift)) : 'No shift scheduled'}</p></div>${running ? '' : '<button class="main" data-do="in">Start now</button>'}</div>
    ${running ? `<p>Started at <b>${clock(running.start)}</b>. Did you take lunch?</p><div class="acts">${LUNCHES.map(([n, l]) => `<button data-do="out" data-n="${n}">${n ? 'Finish now, ' + l + ' lunch' : 'Finish now, no lunch'}</button>`).join('')}</div>` : ''}</section>` : ''}
  <section class="card">${weekBar(w.week)}
    <div class="row"><div><span class="big">${hours(w.minutes)}</span> hours${w.overtime ? `<br><span class="soft">${hours(w.overtime)} over 40</span>` : ''}</div><span class="tag ${w.status}">${STATUS[w.status]}</span></div>
    ${w.message ? `<p class="note">Amaris asked for a look: ${esc(w.message)}</p>` : ''}
    <div class="days">${w.days.map((d) => { const future = d.date > w.today, key = 'me|' + d.date; return `<details data-day="${key}" ${st.open.has(key) ? 'open' : ''}><summary><div class="row"><span><b>${nice(d.date, { weekday: 'short', month: 'short', day: 'numeric' })}</b><br><span class="soft">${d.shifts.length ? esc(shiftsText(d.shifts)) : d.scheduled.shift ? 'Scheduled ' + esc(shiftText(d.scheduled.shift)) : 'No shift scheduled'}</span></span><span class="num">${d.shifts.some((s) => !s.end) ? 'Started' : d.minutes ? hours(d.minutes) : '0.00'}</span></div></summary>
      ${future ? '<p class="soft" style="padding-bottom:14px">You can add hours once this day comes.</p>' : locked ? `<p class="soft" style="padding-bottom:14px">${d.note ? 'Note: ' + esc(d.note) + '. ' : ''}${w.status === 'sent' ? 'Take the week back to change it.' : 'This week is approved.'}</p>` : editor(key, d)}</details>`; }).join('')}</div>
    <div class="acts">${w.status === 'open' ? `<button class="main" data-do="send" ${w.minutes ? '' : 'disabled'}>Send ${hours(w.minutes)} hours to Amaris</button>` : w.status === 'sent' ? '<button data-do="takeback">Take it back to change it</button>' : ''}</div>
    ${w.status === 'open' ? '<p class="soft">Send the week once your last shift is in. By sending, you\'re saying these are the hours you worked.</p>' : ''}</section>
  ${st.data.mine.changedByOthers.length ? `<section class="card"><h2>Changes to this week</h2><div class="list">${st.data.mine.changedByOthers.map(changeLine).join('')}</div></section>` : ''}`;
}
function scheduleView() {
  const rows = st.data.mine.schedule, today = st.data.mine.week.today;
  return [0, 1, 2, 3].map((n) => { const week = rows.slice(n * 7, n * 7 + 7), total = week.reduce((s, d) => s + mins(d.shift), 0);
    return `<section class="card" style="margin-bottom:16px"><div class="row"><h2>${n === 0 ? 'This week' : n === 1 ? 'Next week' : nice(week[0].date) + ' to ' + nice(week[6].date)}</h2><span class="num">${hours(total)} hours</span></div><div class="list">${week.map((d) => `<div class="row"><span>${d.date === today ? '<b>Today</b>' : nice(d.date, { weekday: 'long', month: 'short', day: 'numeric' })}${d.note ? `<br><span class="soft">${esc(d.note)}</span>` : ''}</span><span ${d.shift ? '' : 'class="soft"'}>${esc(shiftText(d.shift))}</span></div>`).join('')}</div></section>`; }).join('')
    + '<p class="soft">Your schedule is the plan. Your pay follows the hours you worked and entered.</p>';
}
const mins = (s) => s ? (+s.end.slice(0, 2) * 60 + +s.end.slice(3)) - (+s.start.slice(0, 2) * 60 + +s.start.slice(3)) - (s.lunch || 0) : 0;
function totalsView() {
  const t = st.data.mine.totals, p = t.pay;
  return `<section class="card"><h2>Hours</h2><div class="stats"><div><span class="big">${hours(t.approvedThisYear)}</span><br>approved this year</div><div><span class="big">${hours(t.leave.minutes)}</span><br>sick and safe leave hours</div></div>
    <p class="soft">Sick and safe leave is an estimate: 1 hour for each 30 approved hours, up to 40 a year, under Maryland's Labor and Employment law, section 3-1304. It counts from your first approved week here, plus anything Amaris adds. Ask Amaris how BHW's leave policy applies to you.</p>
    ${t.leaveLog.length ? `<div class="list">${t.leaveLog.map((r) => `<div class="row"><span>${nice(r.date)}${r.note ? ', ' + esc(r.note) : ''}</span><span class="num">${r.minutes > 0 ? '+' : ''}${hours(r.minutes)}</span></div>`).join('')}</div>` : ''}</section>
  <section class="card" style="margin-top:16px"><h2>Pay so far${p ? ' in ' + p.year : ''}</h2>${p ? `<p class="soft">Through ${nice(p.through, { month: 'long', day: 'numeric', year: 'numeric' })}, from BHW's payroll records.</p><div class="list">${[['Pay before taxes', p.gross], ['Maryland paid leave (FAMLI)', p.famli], ['Federal income tax', p.federal], ['Social Security', p.ss], ['Medicare', p.medicare], ['Maryland income tax', p.maryland], ...(p.retirementPretax || p.retirementRoth || p.retirementMatch ? [['Retirement, before tax', p.retirementPretax], ['Retirement, after tax', p.retirementRoth], ['Added by BHW to retirement', p.retirementMatch]] : []), ['Your checks', p.net]].map(([l, n]) => `<div class="row"><span>${l}</span><span class="num">${usd(n)}</span></div>`).join('')}</div>` : '<p>Your pay totals will show here after Amaris adds them.</p>'}</section>`;
}

// ---------- the owner's view ----------
function reviewView() {
  const t = st.data.team, ready = t.people.filter((p) => p.status === 'approved'), late = t.waiting.filter((w) => w.week !== t.week);
  return `<section class="card">${weekBar(t.week)}<div class="stats"><div><span class="big">${t.people.filter((p) => p.status === 'sent').length}</span><br>waiting for you</div><div><span class="big">${ready.length}</span><br>approved</div><div><span class="big">${hours(t.people.reduce((s, p) => s + p.minutes, 0))}</span><br>hours entered</div></div>
    ${late.length ? `<div class="note">Other weeks are waiting: ${late.map((w) => `<button class="link" data-do="goto" data-w="${w.week}">${esc(w.name)}, week of ${nice(w.week)}</button>`).join(' ')}</div>` : ''}</section>
  ${t.people.map((p) => `<section class="card" style="margin-top:16px" data-p="${esc(p.id)}"><div class="row"><h2>${esc(p.name)}</h2><span class="tag ${p.status}">${p.exportedAt ? 'Approved, code made' : p.minutes || p.status !== 'open' ? STATUS[p.status] : 'No hours yet'}</span></div>
    <div class="row"><div><span class="big">${hours(p.minutes)}</span> hours${p.overtime ? `<br><span class="soft">${hours(p.overtime)} of them over 40</span>` : ''}</div><span class="soft">${hours(p.scheduledMinutes)} scheduled</span></div>
    ${p.unfinished.length ? `<p class="note">Missing a finish time on ${p.unfinished.map((d) => nice(d, { weekday: 'long' })).join(', ')}.</p>` : ''}${p.message ? `<p class="note">You asked: ${esc(p.message)}</p>` : ''}
    <div class="days">${p.days.filter((d) => d.date <= t.today || d.scheduled.shift).map((d) => { const key = p.id + '|' + d.date; return `<details data-day="${esc(key)}" ${st.open.has(key) ? 'open' : ''}><summary><div class="row"><span><b>${nice(d.date, { weekday: 'short', month: 'short', day: 'numeric' })}</b><br>${esc(shiftsText(d.shifts))}<br><span class="soft">Scheduled: ${esc(shiftText(d.scheduled.shift))}</span>${d.note ? `<br><span class="soft">Note: ${esc(d.note)}</span>` : ''}</span><span class="num">${hours(d.minutes)}</span></div></summary>${p.status === 'approved' ? '<p class="soft" style="padding-bottom:14px">Reopen the week to change it.</p>' : d.date > t.today ? '<p class="soft" style="padding-bottom:14px">This day hasn\'t come yet.</p>' : editor(key, d, '<label>Why you\'re changing it. They can see this.<input data-f="reason" maxlength="300"></label>')}</details>`; }).join('')}</div>
    <div class="acts">${p.status === 'approved' ? '' : `<button class="main" data-do="approve" ${p.minutes && !p.unfinished.length && t.end < t.today ? '' : 'disabled'}>Approve ${hours(p.minutes)} hours</button>`}${p.status === 'open' ? '' : `<button data-do="ask">${p.status === 'approved' ? 'Reopen the week' : 'Send it back'}</button>`}</div>
    ${p.status === 'open' && p.minutes ? '<p class="soft">Not sent yet. They may still be adding hours.</p>' : ''}
    <form data-form="ask" hidden><label>What needs a look? They can see this.<input name="message" maxlength="300" required></label><div class="acts" style="margin-top:8px"><button class="main">Send</button></div></form>
    ${p.log.length ? `<details><summary class="soft">History of this week (${p.log.length})</summary><div class="list">${p.log.map(changeLine).join('')}</div></details>` : ''}</section>`).join('')}
  <section class="band" style="margin-top:16px"><h2>Send approved hours to payroll</h2><p>This makes a code with names and approved hours only. Copy it, open your BHW payroll page, and paste it under Pay.</p><div class="acts"><button class="main" data-do="export" ${ready.length ? '' : 'disabled'}>Make the hours code</button></div>${st.code ? `<textarea readonly id="code" aria-label="Hours code">${esc(st.code)}</textarea><div class="acts"><button data-do="copy">Copy the code</button></div>` : ''}</section>`;
}
const blankPlan = () => Array.from({ length: 7 }, () => null);
function planView() {
  const t = st.data.team; if (!t.people.length) return '<p class="card">Add your team in CrewOS controls first.</p>';
  if (!st.plan || !t.people.some((p) => p.id === st.plan.id)) st.plan = null;
  const p = t.people.find((x) => x.id === (st.plan?.id || t.people[0].id));
  if (!st.plan) st.plan = { id: p.id, from: t.week, days: (p.pattern?.days || blankPlan()).map((d) => d && { ...d }) };
  return `<section class="card">${weekBar(t.week)}<div class="wrap"><table><thead><tr><th>Person</th>${t.people[0].days.map((d) => `<th>${nice(d.date, { weekday: 'short', day: 'numeric' })}</th>`).join('')}<th>Hours</th></tr></thead><tbody>${t.people.map((x) => `<tr><th>${esc(x.name.split(' ')[0])}</th>${x.days.map((d) => `<td>${d.scheduled.shift ? `${clock(d.scheduled.shift.start)}<br>${clock(d.scheduled.shift.end)}` : '<span class="soft">Off</span>'}${d.scheduled.changed ? '<br><span class="soft">Changed</span>' : ''}</td>`).join('')}<td class="num">${hours(x.scheduledMinutes)}</td></tr>`).join('')}</tbody></table></div></section>
  <section class="card" style="margin-top:16px"><h2>Usual week</h2><label>Person<select id="planPerson">${t.people.map((x) => `<option value="${esc(x.id)}" ${x.id === p.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
    ${p.nextPattern ? `<p class="soft">A new usual week starts ${nice(p.nextPattern.from)}.</p>` : ''}
    ${st.plan.days.map((d, i) => `<div class="plan" data-i="${i}"><button type="button" class="link day" data-do="toggle" aria-pressed="${!!d}">${NAMES[i].slice(0, 3)}</button>${d ? `<label>Start<input type="time" data-plan="start" value="${esc(d.start)}"></label><label>Finish<input type="time" data-plan="end" value="${esc(d.end)}"></label><label>Lunch<select data-plan="lunch">${LUNCHES.map(([n, l]) => `<option value="${n}" ${n === d.lunch ? 'selected' : ''}>${n ? l : 'None'}</option>`).join('')}</select></label>` : '<button type="button" class="off" data-do="toggle">Off. Tap to add a shift</button>'}</div>`).join('')}
    <div class="acts"><button type="button" data-do="copyday">Copy the first shift to Monday through Friday</button></div>
    <label>Starts on<input type="date" id="planFrom" value="${esc(st.plan.from)}"></label>
    <div class="acts"><button class="main" data-do="saveplan">Save ${esc(p.name.split(' ')[0])}'s usual week</button></div><p class="soft">It repeats each week from that date until you save a new one. They can see it as soon as you save.</p></section>
  <form class="card" style="margin-top:16px" data-form="oneday"><h2>Change one day for ${esc(p.name.split(' ')[0])}</h2><label>Day<input type="date" name="date" required value="${esc(t.today)}"></label>
    <label>What's different<select name="kind"><option value="shift">Different times</option><option value="off">Off that day</option><option value="usual">Back to the usual week</option></select></label>
    <div class="shift"><label>Start<input type="time" name="start"></label><label>Finish<input type="time" name="end"></label><label class="wide">Lunch<select name="lunch">${LUNCHES.map(([n, l]) => `<option value="${n}">${l}</option>`).join('')}</select></label></div><label>Note they can see<input name="note" maxlength="200"></label><div class="acts"><button class="main">Save this day</button></div></form>`;
}
function teamTotalsView() {
  const t = st.data.team;
  return `<section class="band"><h2>Show each person their pay totals</h2><p>In your BHW payroll page, open Records and choose "Copy staff totals". Paste the code here. Each person sees only their own line, under My totals.</p><label>Totals code<textarea id="totalsCode"></textarea></label><div class="acts"><button class="main" data-do="totals">Save the totals</button></div></section>
  <section class="card" style="margin-top:16px"><h2>Sick and safe leave</h2><div class="list">${t.people.map((p) => `<div class="row"><span>${esc(p.name)}<br><span class="soft">${hours(p.leave.earned)} earned here, ${p.leave.adjusted >= 0 ? '+' : ''}${hours(p.leave.adjusted)} added or used</span></span><span class="num">${hours(p.leave.minutes)}</span></div>`).join('')}</div>
    <form data-form="leave" class="edit"><h3>Add earlier hours, or take off hours used</h3><label>Person<select name="staffId">${t.people.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><label>Hours. Use a minus sign for hours used.<input name="hours" inputmode="text" required placeholder="-6.5"></label><label>Date<input type="date" name="date" required value="${esc(t.today)}"></label><label>Note they can see. Leave health details out.<input name="note" maxlength="200"></label><div class="acts"><button class="main">Save</button></div></form>
    <p class="soft">Maryland's Labor and Employment law, section 3-1304, has staff earn 1 hour for each 30 worked, up to 40 a year, and asks employers to show the balance each payday. With fewer than 15 people the leave can be unpaid. Some staff may not be covered, such as those who regularly work under 12 hours a week.</p></section>`;
}

const TABS = { hours: ['My hours', hoursView], schedule: ['My schedule', scheduleView], totals: ['My totals', totalsView], review: ['Approve hours', reviewView], plan: ['Schedule', planView], team: ['Totals and leave', teamTotalsView] };
function draw() {
  const keys = st.data.team ? ['review', 'plan', 'team'] : ['hours', 'schedule', 'totals'];
  $('who').textContent = st.data.me.name || '';
  $('tabs').innerHTML = keys.map((k) => `<button data-do="tab" data-t="${k}" ${st.tab === k ? 'aria-current="page"' : ''}>${TABS[k][0]}</button>`).join('');
  $('view').innerHTML = TABS[st.tab][1]();
}

// ---------- events ----------
const keyOf = (el) => el.closest('[data-key]')?.dataset.key;
function redrawDay(key) {
  const [id, date] = key.split('|'), own = id === 'me', day = (own ? st.data.mine.week : st.data.team.people.find((p) => p.id === id)).days.find((d) => d.date === date);
  document.querySelector(`[data-key="${CSS.escape(key)}"]`).outerHTML = editor(key, day, own ? '' : `<label>Why you're changing it. They can see this.<input data-f="reason" maxlength="300" value="${esc(st.edits[key].reason)}"></label>`);
}
document.addEventListener('toggle', (event) => { const key = event.target.dataset?.day; if (key) st.open[event.target.open ? 'add' : 'delete'](key); }, true);
document.addEventListener('input', (event) => {
  const el = event.target, key = keyOf(el), plan = el.closest('.plan');
  if (key && el.dataset.f) {
    const e = st.edits[key], f = el.dataset.f;
    if (f === 'note' || f === 'reason') e[f] = el.value;
    else if (f === 'lunch') { e.shifts[el.dataset.i].lunch = parseInt(el.value, 10) || 0; el.closest('.chips').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(!el.value && b.dataset.n === '0'))); }
    else e.shifts[el.dataset.i][f] = el.value;
  } else if (plan && el.dataset.plan) st.plan.days[plan.dataset.i][el.dataset.plan] = el.dataset.plan === 'lunch' ? +el.value : el.value;
  else if (el.id === 'planFrom') st.plan.from = el.value;
  else if (el.id === 'planPerson') { const p = st.data.team.people.find((x) => x.id === el.value); st.plan = { id: p.id, from: st.week, days: (p.pattern?.days || blankPlan()).map((d) => d && { ...d }) }; draw(); }
});
document.addEventListener('click', async (event) => {
  const el = event.target.closest('[data-do]'); if (!el || el.disabled) return;
  const d = el.dataset, key = keyOf(el), person = el.closest('[data-p]')?.dataset.p, team = st.data?.team, who = person && team.people.find((p) => p.id === person);
  if (d.do === 'reload') return load();
  if (d.do === 'tab') {
    st.tab = d.t; scrollTo(0, 0);
    // Schedules look ahead and approvals look back, so each opens on the week it's about.
    const now = team && add(team.today, -new Date(team.today + 'T12:00:00Z').getUTCDay());
    if (team && ((d.t === 'plan' && st.week < now) || (d.t === 'review' && st.week >= now))) { st.week = d.t === 'plan' ? now : add(now, -7); st.code = ''; st.plan = null; return load(); }
    return draw();
  }
  if (d.do === 'week' || d.do === 'goto') { st.week = d.w || add(st.week, +d.n); st.code = ''; st.plan = null; st.open.clear(); return load(); }
  if (d.do === 'in') return act({ action: 'clock', direction: 'in' }, 'Started.');
  if (d.do === 'out') return act({ action: 'clock', direction: 'out', lunch: +d.n }, 'Saved. Check today below.');
  if (d.do === 'lunch') { st.edits[key].shifts[d.i].lunch = +d.n; return redrawDay(key); }
  if (d.do === 'drop') { st.edits[key].shifts.splice(+d.i, 1); return redrawDay(key); }
  if (d.do === 'more') { st.edits[key].shifts.push({ start: '', end: '', lunch: 0 }); return redrawDay(key); }
  if (d.do === 'save' || d.do === 'clear') {
    const [id, date] = key.split('|'), e = st.edits[key], body = { date, shifts: d.do === 'clear' ? [] : e.shifts.filter((s) => s.start || s.end), note: e.note, version: e.version };
    return act(id === 'me' ? { action: 'save-day', ...body } : { action: 'team-save-day', staffId: id, reason: e.reason, ...body }, 'Saved.');
  }
  if (d.do === 'send') return Object.values(st.edits).some((e, i) => dirty(Object.keys(st.edits)[i])) ? say('Save the day you changed first.') : act({ action: 'send-week', week: st.week, stamp: st.data.mine.week.stamp }, 'Sent to Amaris.');
  if (d.do === 'takeback') return act({ action: 'take-back', week: st.week }, 'You can change it now.');
  if (d.do === 'approve') return act({ action: 'approve', staffId: person, week: st.week, stamp: who.stamp }, who.name + "'s hours are approved.");
  if (d.do === 'ask') { const f = el.closest('[data-p]').querySelector('form'); f.hidden = !f.hidden; if (!f.hidden) f.querySelector('input').focus(); return; }
  if (d.do === 'export') { const r = await act({ action: 'export', week: st.week }); if (r) { st.code = pack(r.hours); draw(); say(r.left.length ? 'Not included yet: ' + r.left.join(', ') + '.' : 'Everyone is included.'); } return; }
  if (d.do === 'copy') { const box = $('code'); try { await navigator.clipboard.writeText(box.value); say('Copied. Paste it in your BHW payroll page.'); } catch { box.focus(); box.select(); say('Select the code and copy it.'); } return; }
  if (d.do === 'toggle') { const i = el.closest('.plan').dataset.i; st.plan.days[i] = st.plan.days[i] ? null : { start: '09:30', end: '16:00', lunch: 0 }; return draw(); }
  if (d.do === 'copyday') { const first = st.plan.days.find(Boolean); if (!first) return say('Add one shift first.'); for (let i = 1; i < 6; i++) st.plan.days[i] = { ...first }; return draw(); }
  if (d.do === 'saveplan') { const plan = st.plan; const ok = await act({ action: 'set-schedule', staffId: plan.id, from: plan.from, days: plan.days }, 'Schedule saved.'); return ok; }
  if (d.do === 'totals') { let totals; try { totals = unpack($('totalsCode').value, 'bhw-totals'); } catch (error) { return say(error.message); } return act({ action: 'save-totals', totals }, 'Totals saved.'); }
});
function dirty(key) { const [id, date] = key.split('|'); if (id !== 'me') return false; const e = st.edits[key], d = st.data.mine.week.days.find((x) => x.date === date), clean = (list) => JSON.stringify(list.filter((s) => s.start || s.end).map((s) => [s.start, s.end, s.lunch])); return clean(e.shifts) !== clean(d.shifts) || e.note !== d.note; }
document.addEventListener('submit', (event) => {
  const form = event.target, kind = form.dataset.form; if (!kind) return; event.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  if (kind === 'ask') act({ action: 'open-week', staffId: form.closest('[data-p]').dataset.p, week: st.week, message: f.message }, 'They can change it now.');
  if (kind === 'oneday') act({ action: 'set-schedule-day', staffId: st.plan.id, date: f.date, note: f.note, usual: f.kind === 'usual', shift: f.kind === 'shift' ? { start: f.start, end: f.end, lunch: +f.lunch } : null }, 'Schedule saved.');
  if (kind === 'leave') act({ action: 'add-leave', ...f }, 'Leave saved.');
});

// A code is the data plus a short check, so a partly copied one is refused. The payroll page reads and makes the same codes.
function check(text) { let h = 2166136261; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16).padStart(8, '0'); }
export function pack(data) { const text = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(data)))); return `${data.kind}.${text}.${check(text)}`; }
export function unpack(code, kind) {
  const [label, text, sum] = String(code).replace(/\s+/g, '').split('.');
  if (label !== kind || !text || sum !== check(text)) throw new Error("That code isn't complete. Copy it again and paste all of it.");
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0))));
}
load();
