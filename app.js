import { sb } from './db.js';
import { BRAND_NAME, BRAND_FULL, BRAND_TAGLINE, COACH_FIRST_NAME, LOGO_SVG } from './config.js';

/* =====================================================================
   Logic carried over from the prototype
   ===================================================================== */
const DAY = 86400000;
const CAD = { R: 1, A: 7, G: 14 };
const RAGNAME = { R: 'Red, daily', A: 'Amber, weekly', G: 'Green, fortnightly' };
// Goal types. dir decides how the weight trend is judged.
const GOALS = {
  fat_loss:    { label:'Fat loss',                 dir:'lose',     icon:'\uD83D\uDD25' },
  muscle_gain: { label:'Muscle gain',              dir:'gain',     icon:'\uD83D\uDCAA' },
  recomp:      { label:'Body recomposition',       dir:'maintain', icon:'\u2696\uFE0F' },
  strength:    { label:'Strength',                 dir:'maintain', icon:'\uD83C\uDFCB\uFE0F' },
  running:     { label:'Running / endurance',      dir:'maintain', icon:'\uD83C\uDFC3' },
  sport:       { label:'Sport performance',        dir:'maintain', icon:'\u26BD' },
  health:      { label:'General health & fitness', dir:'maintain', icon:'\u2764\uFE0F' }
};
const goalLabel = t => GOALS[t]?.label || 'Goal not set yet';
const LIFTS = [['squat','Squat'],['bench','Bench press'],['deadlift','Deadlift']];
const DISTANCES = ['5k','10k','Half marathon','Marathon','Ultra','Other'];
const POSES = [['front','Front'],['side','Side'],['back','Back']];
const PHOTO_BUCKET = 'progress-photos';
function fmtISO(d){ return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
function parseISO(s){ const [y,m,d] = s.split('-').map(Number); return new Date(y, m-1, d); }
function todayStr(){ return fmtISO(new Date()); }
function daysBetween(a, b){ return Math.round((parseISO(b) - parseISO(a)) / DAY); }
function addDays(s, n){ const d = parseISO(s); d.setDate(d.getDate() + n); return fmtISO(d); }

function checkStatus(c, today){
  if (c.pausedUntil && c.pausedUntil >= today)
    return { key:'paused', label:'Paused until ' + fmtShort(c.pausedUntil), diff:-999, since:0, rank:3 };
  // After a break, the clock restarts from the day the break ended.
  const from = (c.pausedUntil && c.pausedUntil > c.lastCheckIn) ? c.pausedUntil : c.lastCheckIn;
  const since = daysBetween(from, today);
  const diff = since - CAD[c.rag];
  if (diff > 0) return { key:'overdue', label:'Overdue by ' + diff + (diff===1?' day':' days'), diff, since, rank:0 };
  if (diff === 0) return { key:'due', label:'Due today', diff, since, rank:1 };
  return { key:'ok', label:'On track, due in ' + (-diff) + (diff===-1?' day':' days'), diff, since, rank:2 };
}
const fmtShort = s => parseISO(s).toLocaleDateString('en-GB', { day:'numeric', month:'short' });

function regressionPerWeek(pts){
  const n = pts.length; if (n < 5) return null;
  const mx = pts.reduce((a,p)=>a+p[0],0)/n, my = pts.reduce((a,p)=>a+p[1],0)/n;
  let num = 0, den = 0; pts.forEach(p => { num += (p[0]-mx)*(p[1]-my); den += (p[0]-mx)**2; });
  return den === 0 ? null : (num/den) * 7;
}
const avg = a => a.length ? a.reduce((x,y)=>x+y,0)/a.length : null;

function evaluate(c, logs, today){
  const flags = [];
  const sorted = [...logs].sort((a,b)=>a.date<b.date?-1:1);
  if (!sorted.length) return { flags:[{sev:'med', title:'No data submitted yet', detail:'This client has not filled in a check-in yet. A nudge is the first step.'}], stats:{} };
  const last = sorted[sorted.length-1];
  const gap = daysBetween(last.date, today);
  const l7 = sorted.filter(l => daysBetween(l.date, today) <= 6);
  const l14 = sorted.filter(l => daysBetween(l.date, today) <= 13);
  const num = (arr, k) => arr.map(l => l[k]).filter(v => v != null);
  const stats = {
    weight: last.weight, bf: [...sorted].reverse().find(l => l.bf != null)?.bf ?? null,
    kcal: avg(num(l7,'kcalIn')), prot: avg(num(l7,'protein')), burn: avg(num(l7,'kcalOut')),
    logged7: l7.length, gap,
    sleep: avg(num(l7,'sleep')), mood: avg(num(l7,'mood')), steps: avg(num(l7,'steps'))
  };
  const wpts = l14.filter(l => l.weight != null).map(l => [14 - daysBetween(l.date, today), l.weight]);
  const slope = regressionPerWeek(wpts);
  stats.slope = slope;
  stats.slopePct = (slope == null || !last.weight) ? null : slope / last.weight * 100;

  const onBreak = c.pausedUntil && c.pausedUntil >= last.date;
  if (onBreak && c.pausedUntil >= today) flags.push({ sev:'good', title:'On a break until ' + fmtDate(c.pausedUntil), detail:'Check-in reminders and missing-data flags are paused.' });
  else if (onBreak) { /* gap is explained by the break */ }
  else if (gap > 5) flags.push({ sev:'high', title:'No data for ' + gap + ' days', detail:'Last entry was ' + fmtDate(last.date) + '. Worth a personal message before they drift.' });
  else if (gap > 3) flags.push({ sev:'med', title:'No data for ' + gap + ' days', detail:'Entries have dropped off recently.' });

  if (c.stepsT && l7.length >= 3 && stats.steps != null){
    const sr = stats.steps / c.stepsT;
    if (sr < .8) flags.push({ sev:'med', title:'Steps below goal', detail:'Averaging ' + Math.round(stats.steps).toLocaleString('en-GB') + ' steps a day against a goal of ' + c.stepsT.toLocaleString('en-GB') + '.' });
    else if (sr >= 1) flags.push({ sev:'good', title:'Hitting step goal', detail:'Averaging ' + Math.round(stats.steps).toLocaleString('en-GB') + ' steps a day (goal ' + c.stepsT.toLocaleString('en-GB') + ').' });
  }
  if (l7.length >= 3 && stats.kcal != null && stats.prot != null){
    const kr = stats.kcal / c.kcalT, pr = stats.prot / c.protT;
    if (kr < .75) flags.push({ sev:'high', title:'Intake well below target', detail:'Averaging ' + Math.round(stats.kcal) + ' kcal against a target of ' + c.kcalT + ' over the last ' + l7.length + ' entries. Check this is intentional and sustainable.' });
    else if (kr < .88) flags.push({ sev:'med', title:'Intake under target', detail:'Averaging ' + Math.round(stats.kcal) + ' kcal against ' + c.kcalT + '.' });
    else if (kr > 1.15 && c.goal === 'lose') flags.push({ sev:'med', title:'Intake above target', detail:'Averaging ' + Math.round(stats.kcal) + ' kcal against ' + c.kcalT + ' with a fat loss goal.' });
    if (pr < .8) flags.push({ sev:'med', title:'Protein short of target', detail:'Averaging ' + Math.round(stats.prot) + 'g against ' + c.protT + 'g. Quick win: add a protein source at breakfast.' });
    if (stats.burn != null){
      const def = stats.burn - stats.kcal;
      if (def > 1000) flags.push({ sev:'high', title:'Large daily calorie deficit', detail:'Burning about ' + Math.round(def) + ' kcal more than they eat each day. Risk of under-fuelling.' });
    }
  }
  if (stats.slopePct != null){
    const w = Math.abs(slope).toFixed(1);
    if (stats.slopePct < -1) flags.push({ sev:'high', title:'Weight falling quickly', detail:'Trend is about -' + w + 'kg per week, which is faster than a sustainable rate.' });
    else if (c.goal === 'lose' && stats.slopePct > 0.1) flags.push({ sev:'med', title:'Weight trending up on a fat loss goal', detail:'Trend is about +' + w + 'kg per week over the last two weeks.' });
    else if (c.goal === 'gain' && stats.slopePct < -0.05) flags.push({ sev:'med', title:'Not gaining as planned', detail:'Weight trend is flat or slipping against a muscle gain goal.' });
    else if (c.goal === 'maintain' && Math.abs(stats.slopePct) > 0.7) flags.push({ sev:'med', title:'Weight drifting from maintenance', detail:'Trend is about ' + (slope>0?'+':'-') + w + 'kg per week.' });
  }
  [['sleep','Sleep','sleepNote'],['mood','Mood','moodNote']].forEach(([k, label, nk]) => {
    const rated = l7.filter(l => l[k] != null), low = rated.filter(l => l[k] < 6);
    if (!low.length) return;
    const latest = low[low.length-1], worst = Math.min(...low.map(l => l[k]));
    const said = latest[nk] ? ' They said: \u201C' + latest[nk] + '\u201D' : '';
    flags.push({ sev: (worst <= 3 || low.length >= 3) ? 'high' : 'med',
      title: label + ' rated low (' + latest[k] + '/10' + (low.length > 1 ? ', ' + low.length + ' times this week' : '') + ')',
      detail: 'Lowest this week ' + worst + '/10, latest on ' + fmtDate(latest.date) + '.' + said });
  });
  goalFlags(c, stats, today).forEach(f => flags.push(f));
  if (l7.length >= 6) flags.push({ sev:'good', title:'Consistent logging', detail:'Entries on ' + l7.length + ' of the last 7 days. Worth recognising.' });
  if (!flags.some(f => f.sev === 'high' || f.sev === 'med') && !(c.pausedUntil && c.pausedUntil >= today)) flags.unshift({ sev:'good', title:'On track', detail:'Intake, protein and weight trend are all within range of their targets.' });
  return { flags, stats };
}

function normalisePhone(p){
  let d = (p || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) return d.slice(1);
  if (d.startsWith('00')) return d.slice(2);
  if (d.startsWith('0')) return '44' + d.slice(1);
  return d;
}

/* =====================================================================
   State and helpers
   ===================================================================== */
const S = {
  session:null, me:null, view:null,
  people:[], staff:[], members:[], logs:{}, notes:{},
  sel:null, coachFilter:'all', search:'', showArchived:false,
  intent:null, draft:'', markDone:true, formDate:null,
  photos:{}, runs:{}, goalHist:{}, runForm:null, logRun:null, completing:false, newGoal:false, photoUrls:{}, cmp:{}, lightbox:null, photoBusy:false, editGoal:false,
  loginSent:false, loginEmail:'', verifying:false, loginErr:'', channel:null, pending:false, onboard:false, onboardErr:'', onboardBusy:false
};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const first = n => (n || '').trim().split(/\s+/)[0] || 'there';
const fmtDate = s => s ? parseISO(s).toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' }) : '';
const fmt1 = v => (Math.round(v*10)/10).toFixed(1);
const isStaff = () => !!S.me && (S.me.role === 'coach' || S.me.role === 'admin');
const isAdmin = () => !!S.me && S.me.role === 'admin';
function toast(msg){ const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(()=>t.classList.remove('show'), 2600); }
const ragChip = r => '<span class="rag ' + r + '"><i></i>' + r + '</span>';
const statusChip = st => '<span class="st ' + st.key + '">' + esc(st.label) + '</span>';
const sevTag = { high:'High', med:'Review', good:'Good' };

function toClient(p){
  return { id:p.id, name:p.full_name || p.email || 'New client', email:p.email || '', phone:p.phone || '', role:p.role,
    rag:p.rag, goalType:p.goal_type || null, goal:GOALS[p.goal_type]?.dir || 'maintain', goalDetails:p.goal_details || {},
    targetDate:p.target_date || null, targetEvent:p.target_event || '', intake:p.intake || {}, intakeDone:!!p.intake_done,
    kcalT:p.kcal_target, protT:p.protein_target, stepsT:p.steps_target || null, goalSetOn:p.goal_set_on || null,
    start:p.start_date, lastCheckIn:p.last_coach_contact, active:p.active, pausedUntil:p.paused_until || null };
}
const n = v => v == null ? null : Number(v);
const toLog = r => ({ date:r.entry_date, kcalIn:n(r.kcal_in), kcalOut:n(r.kcal_out), protein:n(r.protein), weight:n(r.weight), bf:n(r.body_fat), note:r.note || '',
  sleep:n(r.sleep_rating), mood:n(r.mood_rating), steps:n(r.steps), sleepNote:r.sleep_note || '', moodNote:r.mood_note || '' });
const byId = id => S.members.find(c => c.id === id) || S.people.map(toClient).find(c => c.id === id);
const logsOf = id => S.logs[id] || [];
const evalFor = c => { const r = evaluate(c, logsOf(c.id), todayStr()); runFlags(c, todayStr()).forEach(f => r.flags.push(f)); return r; };

/* =====================================================================
   Sign-in and data loading
   ===================================================================== */
// Sign-in links land here as ?token_hash=...&type=... (or with an error after #).
// Finishing the sign-in in the page means email scanners that open links can't use them up.
(function handleSignInLink(){
  const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
  const tokenHash = q.get('token_hash'), type = q.get('type');
  const errCode = h.get('error_code') || q.get('error_code');
  const clean = () => history.replaceState(null, '', location.pathname);
  if (errCode){
    S.loginErr = errCode === 'otp_expired'
      ? 'That sign-in link has expired or was already used. Enter your email to get a new one.'
      : 'That sign-in link didn\u2019t work. Enter your email to get a new one.';
    clean();
  }
  // Don't sign in automatically: email security scanners open links in a real browser and would use up
  // the one-time token (and the code that shares it). A real person taps the button instead.
  if (tokenHash && type){ S.pendingLink = { tokenHash, type }; clean(); }
})();

// ---------- Installable app ----------
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; if (S.me) render(); });
addEventListener('appinstalled', () => { S.installEvt = null; toast('Installed. Open it from your home screen.'); render(); });
function installHtml(){
  if (isStandalone() || (() => { try { return localStorage.getItem('hideInstall') === '1'; } catch { return false; } })()) return '';
  if (S.installEvt) return '<div class="install"><span>Get the app on your phone</span><button class="btn sm" data-act="install">Install app</button><button class="linkbtn small" data-act="hideInstall">Not now</button></div>';
  if (isIOS) return '<div class="install"><span>Add to your home screen: tap <b>Share</b> \u2191 then <b>Add to Home Screen</b></span><button class="linkbtn small" data-act="hideInstall">Hide</button></div>';
  return '';
}

// Remember which email is signing in, so the code box survives the app restarting while you check your email.
const store = { get(k){ try { return localStorage.getItem(k); } catch { return null; } }, set(k, v){ try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
(function restorePendingSignIn(){
  const em = store.get('pendingEmail'), at = Number(store.get('pendingAt') || 0);
  if (em && Date.now() - at < 60 * 60 * 1000){ S.loginEmail = em; S.loginSent = true; S.sentAt = at; }
})();
function clearPending(){ store.set('pendingEmail', null); store.set('pendingAt', null); }

sb.auth.onAuthStateChange((event, session) => {
  const had = !!S.session;
  S.session = session;
  if (session && !had) setTimeout(load, 0);           // never await Supabase calls inside this callback
  if (!session && (had || event === 'INITIAL_SESSION')) { S.me = null; S.view = null; stopLive(); render(); }
});

async function load(){
  const { data:me, error } = await sb.from('profiles').select('*').eq('id', S.session.user.id).single();
  if (error || !me){ renderMessage('Your login works, but your profile could not be loaded. Ask ' + COACH_FIRST_NAME + ' to check your account.', error?.message); return; }
  S.me = me;
  if (isStaff()){ await loadStaffData(); startLive(); }
  else await loadMemberData();
  S.view = S.view || (isStaff() ? 'checkins' : (me.intake_done ? 'today' : 'intake'));
  render();
}

async function loadMemberData(){
  const { data, error } = await sb.from('check_ins').select('*').eq('member_id', S.me.id)
    .gte('entry_date', addDays(todayStr(), -90)).order('entry_date');
  if (error){ toast('Could not load your entries: ' + error.message); return; }
  S.logs = { [S.me.id]: data.map(toLog) };
  const [ph, rn, gh] = await Promise.all([
    sb.from('progress_photos').select('*').eq('member_id', S.me.id).order('taken_on'),
    sb.from('run_sessions').select('*').eq('member_id', S.me.id).order('run_date'),
    sb.from('goal_history').select('*').eq('member_id', S.me.id).order('ended_on')
  ]);
  S.photos = {}; (ph.data || []).forEach(r => (S.photos[r.member_id] ||= []).push(r));
  S.runs = {}; (rn.data || []).forEach(r => (S.runs[r.member_id] ||= []).push(r));
  S.goalHist = {}; (gh.data || []).forEach(r => (S.goalHist[r.member_id] ||= []).push(r));
}

async function loadStaffData(){
  const [p, c, nt, ph, rn, gh] = await Promise.all([
    sb.from('profiles').select('*').order('full_name'),
    sb.from('check_ins').select('*').gte('entry_date', addDays(todayStr(), -60)).order('entry_date'),
    sb.from('coach_notes').select('*'),
    sb.from('progress_photos').select('*').order('taken_on'),
    sb.from('run_sessions').select('*').gte('run_date', addDays(todayStr(), -180)).order('run_date'),
    sb.from('goal_history').select('*').order('ended_on')
  ]);
  const err = p.error || c.error || nt.error;
  if (err){ toast('Could not load data: ' + err.message); return; }
  S.people = p.data;
  S.staff = p.data.filter(x => x.role !== 'member').map(x => ({ id:x.id, name:x.full_name || x.email, role:x.role }));
  S.members = p.data.filter(x => x.role === 'member' && x.active).map(toClient);
  S.logs = {}; c.data.forEach(r => (S.logs[r.member_id] ||= []).push(toLog(r)));
  S.notes = {}; nt.data.forEach(r => { S.notes[r.member_id] = r.notes; });
  S.photos = {}; (ph.data || []).forEach(r => (S.photos[r.member_id] ||= []).push(r));
  S.runs = {}; (rn.data || []).forEach(r => (S.runs[r.member_id] ||= []).push(r));
  S.goalHist = {}; (gh.data || []).forEach(r => (S.goalHist[r.member_id] ||= []).push(r));
  if (!S.members.some(m => m.id === S.sel)) S.sel = S.members[0]?.id || null;
}

// The coach sees new client entries arrive without refreshing.
function startLive(){
  if (S.channel) return;
  S.channel = sb.channel('check-ins')
    .on('postgres_changes', { event:'*', schema:'public', table:'check_ins' }, () => {
      clearTimeout(startLive.t);
      startLive.t = setTimeout(async () => {
        await loadStaffData();
        const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
        if (typing) S.pending = true; else render();
        toast('New check-in data received');
      }, 800);
    }).subscribe();
}
function stopLive(){ if (S.channel){ sb.removeChannel(S.channel); S.channel = null; } }

/* =====================================================================
   Rendering
   ===================================================================== */
function navItems(){
  if (!isStaff()) return S.me.intake_done
    ? [['today','Check-in'],['goal','My goal']].concat(hasPlan(toClient(S.me)) ? [['plan','My plan']] : []).concat([['mine','My progress'],['photos','My photos']])
    : [['intake','Get started']];
  const items = [['checkins','Check-ins'],['progress','Clients'],['members','Client Database']];
  if (isAdmin()) items.push(['team','Settings']);
  return items;
}
function render(){
  S.pending = false;
  const signedIn = !!S.me;
  $('#side').hidden = !signedIn;
  $('#logo').innerHTML = LOGO_SVG;
  $('#app').classList.toggle('solo', !signedIn);
  if (!signedIn){ $('#main').innerHTML = vLogin(); return; }
  const overdue = isStaff() ? S.members.filter(c => checkStatus(c, todayStr()).key === 'overdue').length : 0;
  $('#nav').innerHTML = navItems().map(([k,l]) => '<button data-act="go" data-v="'+k+'" class="'+(S.view===k?'on':'')+'">'+l+
    (k==='checkins' && overdue ? '<span class="badge">'+overdue+'</span>' : '')+'</button>').join('');
  $('#who').innerHTML = '<div class="who"><b>'+esc(S.me.full_name || S.me.email)+'</b>'+esc({member:'Client',coach:'Coach',admin:'Coach (admin)'}[S.me.role])+
    '</div><p><button class="linkbtn" data-act="signout">Sign out</button></p>' + installHtml();
  const views = { intake:vIntake, today:vToday, goal:vGoal, plan:vPlan, mine:vMine, photos:vPhotos, checkins:vCheckins, progress:vProgress, members:vMembers, team:vTeam };
  const v = views[S.view] && navItems().some(i => i[0] === S.view) ? views[S.view] : views[navItems()[0][0]];
  $('#main').innerHTML = v() + lightboxHtml();
  hydratePhotos();
}
function renderMessage(msg, detail){
  $('#side').hidden = true; $('#app').classList.add('solo');
  $('#main').innerHTML = '<div class="login"><div class="card"><p>'+esc(msg)+'</p>'+(detail?'<p class="muted small">'+esc(detail)+'</p>':'')+
    '<button class="btn ghost" data-act="signout">Sign out</button></div></div>';
}

/* ---------- Sign in ---------- */
function vLogin(){
  const err = S.loginErr ? '<p class="err">'+esc(S.loginErr)+'</p>' : '';
  const body = S.verifying
    ? '<h2>Signing you in\u2026</h2><p class="muted">One moment.</p>'
    : S.pendingLink
    ? '<h2>'+(S.pendingLink.type === 'invite' ? 'Welcome!' : 'Almost there')+'</h2><p class="muted small">Tap the button to finish signing in.</p>' + err +
      '<button class="btn" data-act="finishLink">Finish signing in</button>'
    : S.loginSent
    ? (S.loginEmail ? '<h2>Check your email</h2><p class="muted small">We emailed a code to <b>'+esc(S.loginEmail)+'</b>'+(S.sentAt ? ' at <b>'+new Date(S.sentAt).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})+'</b>' : '')+'. Type the code from that email below. It can take a minute to arrive, so check your junk folder too. Nothing arrived? Tap <b>Send a new code</b>.</p>' : '<h2>Enter your code</h2><p class="muted small">Type your email and the code from your <b>most recent</b> sign-in email.</p>') +
      '<form id="codeForm" class="login-form"><label>Email<input type="email" name="email" autocomplete="email" value="'+esc(S.loginEmail)+'" required></label><label>Code from the email<input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" required></label>' + err +
      (isStandalone() ? '<p class="small" style="color:var(--brand2)">You\u2019re using the app, so type the code rather than tapping the email button. The button opens your browser instead.</p>' : '') +
      '<button class="btn" type="submit">Sign in with code</button></form><button class="btn ghost" data-act="resendCode">Send a new code</button><button class="linkbtn small" data-act="loginAgain">Use a different email</button>'
    : '<h2>Welcome back</h2><p class="muted small">Sign in to log your check-in and see your progress. Enter the email you gave '+esc(COACH_FIRST_NAME)+' and we\u2019ll send you a sign-in link and code. No password needed.</p>' +
      '<form id="loginForm" class="login-form"><label>Email<input type="email" name="email" autocomplete="email" placeholder="you@example.com" required></label>' +
      err + '<button class="btn" type="submit">Email me a sign-in link</button></form><button class="linkbtn small" data-act="haveCode">I already have a code</button>';
  return '<div class="landing"><div class="landing-in">' +
    '<div class="landing-logo" role="img" aria-label="'+esc(BRAND_FULL)+'">'+LOGO_SVG+'</div>' +
    '<p class="landing-tag">'+esc(BRAND_TAGLINE)+'</p>' +
    '<div class="card landing-card">'+body+'</div>' +
    '<p class="landing-foot">'+esc(BRAND_FULL)+'</p>' +
    '</div></div>';
}

/* ---------- Member: today's check-in ---------- */
function ratingHtml(name, label, value, note, prompt){
  const low = value != null && value < 6;
  return '<fieldset class="rating"><legend>'+label+' <span class="muted">1 = awful, 10 = brilliant</span></legend><div class="scale">' +
    Array.from({length:10}, (_, i) => i + 1).map(v => '<label class="pip"><input type="radio" name="'+name+'" value="'+v+'"'+(value===v?' checked':'')+' required><span>'+v+'</span></label>').join('') +
    '</div><label class="lownote" id="'+name+'NoteWrap"'+(low?'':' hidden')+'>'+prompt+'<textarea name="'+name+'Note" rows="2"'+(low?' required':'')+'>'+esc(note||'')+'</textarea></label></fieldset>';
}
function vToday(){
  const T = todayStr(); const d = S.formDate || T;
  const e = logsOf(S.me.id).find(l => l.date === d) || {};
  const val = v => v == null ? '' : esc(v);
  const done = logsOf(S.me.id).some(l => l.date === T);
  return goalStrip(toClient(S.me), T) + '<div class="top"><div><h1>Hi '+esc(first(S.me.full_name))+'</h1><p>'+(done ? 'Today\u2019s check-in is in. You can update it until midnight.' : 'Log today\u2019s numbers and '+esc(COACH_FIRST_NAME)+' will see them straight away.')+'</p></div></div>' +
    '<div class="phone"><header><h2 style="color:var(--on-brand)">Daily check-in</h2><span style="color:var(--on-brand)" class="small">Your targets: '+S.me.kcal_target+' kcal, '+S.me.protein_target+'g protein'+(S.me.steps_target ? ', '+Number(S.me.steps_target).toLocaleString('en-GB')+' steps' : '')+'</span></header>' +
    '<form id="logForm"><label>Date<input type="date" id="formDate" name="date" value="'+d+'" min="'+addDays(T,-7)+'" max="'+T+'" required></label>' +
    '<div class="two"><label>Calories tracked<input name="kcalIn" type="number" min="0" inputmode="numeric" value="'+val(e.kcalIn)+'" required></label><label>Calories burned<input name="kcalOut" type="number" min="0" inputmode="numeric" value="'+val(e.kcalOut)+'" required></label></div>' +
    '<div class="two"><label>Protein (g)<input name="protein" type="number" min="0" inputmode="numeric" value="'+val(e.protein)+'" required></label><label>Weight (kg)<input name="weight" type="number" step="0.1" min="1" inputmode="decimal" value="'+val(e.weight)+'" required></label></div>' +
    '<div class="two"><label>Steps<input name="steps" type="number" min="0" inputmode="numeric" value="'+val(e.steps)+'" required></label><label>Body fat % (optional)<input name="bf" type="number" step="0.1" min="0" max="70" inputmode="decimal" value="'+val(e.bf)+'"></label></div>' +
    ratingHtml('sleep', 'How well did you sleep?', e.sleep, e.sleepNote, 'What\u2019s been affecting your sleep?') +
    ratingHtml('mood', 'How\u2019s your mood today?', e.mood, e.moodNote, 'Want to tell '+COACH_FIRST_NAME+' what\u2019s going on?') +
    '<label>Anything '+esc(COACH_FIRST_NAME)+' should know?<textarea name="note" rows="3">'+esc(e.note||'')+'</textarea></label>' +
    '<button class="btn" type="submit">'+(e.date ? 'Update my check-in' : 'Send to '+esc(COACH_FIRST_NAME))+'</button></form></div>';
}

/* ---------- Goals ---------- */
// Works out how a client is doing against a weight target and/or a date.
function goalProgress(c, stats, today){
  const d = c.goalDetails || {}, dir = GOALS[c.goalType]?.dir;
  const latest = stats?.weight ?? (d.current_weight ? Number(d.current_weight) : null);
  const start = d.current_weight ? Number(d.current_weight) : latest;
  const target = (c.goalType === 'fat_loss' || c.goalType === 'muscle_gain') && d.target_weight ? Number(d.target_weight) : null;
  const daysLeft = c.targetDate ? daysBetween(today, c.targetDate) : null;
  const out = { latest, start, target, daysLeft, dir };
  if (target != null && latest != null){
    out.toGo = target - latest;
    out.reached = dir === 'lose' ? latest <= target : latest >= target;
    out.pct = start != null && start !== target ? Math.max(0, Math.min(1, (start - latest) / (start - target))) : (out.reached ? 1 : 0);
    if (daysLeft != null && daysLeft > 0 && !out.reached) out.needed = out.toGo / (daysLeft / 7);
    const slope = stats?.slope;
    if (out.needed != null && slope != null){
      out.behind = out.needed < 0 ? slope > out.needed * 0.6 : slope < out.needed * 0.6;
    }
    out.aggressive = out.needed != null && (dir === 'lose' ? out.needed < -1 : out.needed > 0.5);
  }
  return out;
}
function goalFlags(c, stats, today){
  if (!c.goalType) return [];
  const g = goalProgress(c, stats, today), f = [], what = c.targetEvent || 'their target date';
  if (g.daysLeft != null && g.daysLeft < 0) f.push({ sev:'med', title:'Target date has passed', detail:(c.targetEvent || 'The target date') + ' was ' + fmtDate(c.targetDate) + '. Time to set the next goal.' });
  if (g.reached) f.push({ sev:'good', title:'Target weight reached', detail:'Now ' + fmt1(g.latest) + ' kg against a target of ' + fmt1(g.target) + ' kg.' });
  else if (g.behind) f.push({ sev: g.daysLeft <= 21 ? 'high' : 'med', title:'Behind pace for ' + what,
    detail:'Needs about ' + fmt1(Math.abs(g.needed)) + ' kg a week to reach ' + fmt1(g.target) + ' kg by ' + fmtDate(c.targetDate) + ', but trending ' + (stats.slope > 0 ? '+' : '') + fmt1(stats.slope) + ' kg a week.' });
  if (g.aggressive) f.push({ sev:'med', title:'Target pace is very aggressive', detail:'Reaching the target in time needs about ' + fmt1(Math.abs(g.needed)) + ' kg a week. Worth agreeing a realistic target.' });
  return f;
}
function countdownText(c, today){
  if (!c.targetDate) return '';
  const n = daysBetween(today, c.targetDate);
  if (n < 0) return (c.targetEvent || 'Target date') + ' was ' + fmtDate(c.targetDate);
  if (n === 0) return (c.targetEvent || 'Target date') + ' is today!';
  const w = Math.floor(n / 7), d = n % 7;
  const left = (w ? w + (w === 1 ? ' week' : ' weeks') : '') + (w && d ? ' ' : '') + (d ? d + (d === 1 ? ' day' : ' days') : '');
  return (c.targetEvent || 'Target date') + ' in ' + left;
}
function goalSummary(c){
  const d = c.goalDetails || {}, kg = v => v ? fmt1(Number(v)) + ' kg' : '';
  switch (c.goalType){
    case 'fat_loss': case 'muscle_gain': return d.target_weight ? 'Target ' + kg(d.target_weight) + (d.current_weight ? ' (started at ' + kg(d.current_weight) + ')' : '') : '';
    case 'recomp': return d.target_bf ? 'Target body fat ' + d.target_bf + '%' : '';
    case 'strength': return LIFTS.filter(([k]) => d[k + '_target']).map(([k, l]) => l + ' ' + (d[k + '_now'] ? d[k + '_now'] + ' \u2192 ' : '') + d[k + '_target'] + ' kg').join(' \u00B7 ');
    case 'running': return [d.distance, d.target_time && 'target ' + d.target_time, d.current_best && 'current best ' + d.current_best].filter(Boolean).join(', ');
    case 'sport': return [d.sport, d.focus].filter(Boolean).join(': ');
    default: return '';
  }
}
// Small banner at the top of the client's check-in page.
function goalStrip(c, T){
  if (!c.targetDate || daysBetween(T, c.targetDate) < 0) return '';
  return '<div class="goalstrip"><span>'+(GOALS[c.goalType]?.icon || '\uD83C\uDFAF')+'</span><b>'+esc(countdownText(c, T))+'</b><span class="muted small">'+esc(fmtDate(c.targetDate))+'</span></div>';
}
function pastGoalsHtml(c){
  const h = (S.goalHist[c.id] || []).slice().reverse();
  if (!h.length) return '';
  const OUT = { achieved:['ok','Achieved'], partly:['due','Partly'], not_achieved:['overdue','Not this time'], changed:['paused','Changed'] };
  return '<details class="mt pastgoals"><summary class="small">Past goals ('+h.length+')</summary>' + h.map(g => { const o = OUT[g.outcome] || OUT.changed;
    return '<div class="pg"><div><b>'+(GOALS[g.goal_type]?.icon||'')+' '+esc(goalLabel(g.goal_type))+'</b>'+(g.target_event ? ' \u00B7 '+esc(g.target_event) : '')+' <span class="st '+o[0]+'">'+o[1]+'</span></div>' +
      '<div class="muted small">'+(g.started_on ? esc(fmtDate(g.started_on))+' to ' : 'Ended ')+esc(fmtDate(g.ended_on))+(goalSummary({ goalType:g.goal_type, goalDetails:g.goal_details||{} }) ? ' \u00B7 '+esc(goalSummary({ goalType:g.goal_type, goalDetails:g.goal_details||{} })) : '')+'</div>' +
      (g.note ? '<div class="small">\u201C'+esc(g.note)+'\u201D</div>' : '') + '</div>'; }).join('') + '</details>';
}
function completeHtml(c, forCoach){
  return '<form id="completeForm" data-id="'+c.id+'" class="goalform"><h3>How did it go?</h3><p class="muted small">This goal will be saved under Past goals'+(forCoach ? '' : ' so you can look back on it')+'. Then you\u2019ll set the next one.</p>' +
    '<div class="goalpick">'+[['achieved','\uD83C\uDFC6 Achieved it'],['partly','\uD83D\uDC4D Partly there'],['not_achieved','\uD83D\uDD01 Not this time'],['changed','\u21AA\uFE0F Changing direction']].map(([k,l],i) => '<label class="gopt"><input type="radio" name="outcome" value="'+k+'"'+(i===0?' checked':'')+'><span>'+l+'</span></label>').join('')+'</div>' +
    '<label class="mt">'+(forCoach ? 'Note (optional, e.g. finish time)' : 'Anything to note? (optional, e.g. your finish time)')+'<input name="note" placeholder="e.g. Finished in 1:47:20"></label>' +
    '<div class="bar mt"><button class="btn" type="submit">Save and set next goal</button><button class="btn ghost" type="button" data-act="cancelComplete">Cancel</button></div></form>';
}
function goalCard(c, L, stats, T, forCoach){
  if (S.completing === c.id) return '<div class="card goalcard">'+completeHtml(c, forCoach)+'</div>';
  if (!c.goalType) return '<div class="card goalcard"><h3>Goal</h3><p class="muted small">'+(forCoach ? esc(first(c.name)) + ' doesn\u2019t have a current goal. ' + ((S.goalHist[c.id]||[]).length ? 'Set their next one now, or they can do it themselves on their My goal page.' : 'They\u2019re asked when they first sign in, or you can set it now.') : 'You don\u2019t have a current goal. Set your next one and ' + esc(COACH_FIRST_NAME) + ' will see it.')+'</p>' +
    '<button class="btn sm" data-act="editGoal" data-id="'+c.id+'">Set '+((S.goalHist[c.id]||[]).length ? 'next' : '')+' goal</button>' + pastGoalsHtml(c) + '</div>';
  const g = goalProgress(c, stats, T), sum = goalSummary(c);
  let bar = '';
  if (g.target != null && g.latest != null){
    const chip = g.reached ? '<span class="st ok">Target reached</span>' : g.behind ? '<span class="st overdue">Behind pace</span>' : g.needed != null && stats.slope != null ? '<span class="st ok">On pace</span>' : '';
    bar = '<div class="gbar"><div class="gfill" style="width:'+Math.round((g.pct||0)*100)+'%"></div></div>' +
      '<div class="kv"><span>Now <b>'+fmt1(g.latest)+' kg</b></span><span>Target <b>'+fmt1(g.target)+' kg</b></span>' +
      (g.reached ? '' : '<span><b>'+fmt1(Math.abs(g.toGo))+' kg</b> to go</span>') +
      (g.needed != null ? '<span>Needs <b>'+fmt1(Math.abs(g.needed))+' kg</b>/week</span>' : '') +
      (stats.slope != null ? '<span>Trending <b>'+(stats.slope>0?'+':'')+fmt1(stats.slope)+' kg</b>/week</span>' : '') + chip + '</div>';
  }
  const intake = c.intake || {};
  const about = forCoach ? '<details class="mt"><summary class="small">About '+esc(first(c.name))+'</summary><div class="kv">' +
      [['Experience', intake.experience], ['Trains', intake.days ? intake.days + ' days a week' : ''], ['Where', intake.where]].filter(x => x[1]).map(x => '<span>'+x[0]+': <b>'+esc(x[1])+'</b></span>').join('') + '</div>' +
      (intake.injuries ? '<p class="small"><b>Injuries or limits:</b> '+esc(intake.injuries)+'</p>' : '') +
      (intake.notes ? '<p class="small"><b>Notes:</b> '+esc(intake.notes)+'</p>' : '') + '</details>' : '';
  return '<div class="card goalcard"><div class="bar"><div class="grow"><span class="muted small">Goal</span><h3>'+(GOALS[c.goalType]?.icon||'')+' '+esc(goalLabel(c.goalType))+'</h3>' +
      (sum ? '<p class="small">'+esc(sum)+'</p>' : '') + (c.goalSetOn ? '<p class="muted small">Set '+esc(fmtDate(c.goalSetOn))+'</p>' : '') + '</div><div class="gbtns"><button class="btn ghost sm" data-act="editGoal" data-id="'+c.id+'">Edit goal</button><button class="btn sm'+(c.targetDate && daysBetween(T, c.targetDate) < 0 ? '' : ' ghost')+'" data-act="completeGoal" data-id="'+c.id+'">Goal complete</button></div></div>' +
      (c.targetDate && daysBetween(T, c.targetDate) < 0 ? '<p class="nudge">\uD83C\uDFC1 '+esc(c.targetEvent || 'The target date')+' has passed. Tap <b>Goal complete</b> to record how it went and set the next goal.</p>' : '') +
    (c.targetDate ? '<div class="countdown'+(g.daysLeft < 0 ? ' past' : '')+'"><b>'+esc(countdownText(c, T))+'</b><span class="muted small">'+esc(fmtDate(c.targetDate))+'</span></div>' : '') +
    bar + about + pastGoalsHtml(c) + '</div>';
}

// The goal form: used for the client's first-time intake, and for editing a goal later.
function goalForm(c, mode){
  const d = c.goalDetails || {}, it = c.intake || {}, type = c.goalType || '';
  const v = x => esc(x ?? '');
  const sec = (types, html) => '<div class="gsec" data-for="'+types+'"'+(types.split(' ').includes(type)?'':' hidden')+'>'+html+'</div>';
  const num = (name, label, val, extra) => '<label>'+label+'<input type="number" step="0.1" min="0" inputmode="decimal" name="'+name+'" value="'+v(val)+'"'+(extra||'')+'></label>';
  const sel = (name, label, opts, val) => '<label>'+label+'<select name="'+name+'"><option value="">Choose\u2026</option>'+opts.map(o => '<option'+(o===val?' selected':'')+'>'+esc(o)+'</option>').join('')+'</select></label>';
  const hasDate = !!c.targetDate;
  return '<form id="goalForm" data-id="'+c.id+'" data-mode="'+mode+'" class="goalform">' +
    '<fieldset><legend>What\u2019s the main goal?</legend><div class="goalpick">' +
      Object.entries(GOALS).map(([k, g]) => '<label class="gopt"><input type="radio" name="goal_type" value="'+k+'"'+(k===type?' checked':'')+' required><span>'+g.icon+' '+g.label+'</span></label>').join('') +
    '</div></fieldset>' +
    sec('fat_loss muscle_gain', '<div class="two">'+num('current_weight','Current weight (kg)', d.current_weight)+num('target_weight','Target weight (kg, optional)', d.target_weight)+'</div>') +
    sec('recomp', '<div class="two">'+num('current_weight_r','Current weight (kg)', d.current_weight)+num('target_bf','Target body fat % (optional)', d.target_bf)+'</div>') +
    sec('strength', '<p class="muted small">Current best and target, in kg. Fill in the lifts that matter.</p>' +
      LIFTS.map(([k,l]) => '<div class="two">'+num(k+'_now', l+' now', d[k+'_now'])+num(k+'_target', l+' target', d[k+'_target'])+'</div>').join('')) +
    sec('running', '<div class="two">'+sel('distance','Distance', DISTANCES, d.distance)+'<label>Target time<input name="target_time" placeholder="e.g. 1:45:00" value="'+v(d.target_time)+'"></label></div>' +
      '<label>Current best (optional)<input name="current_best" placeholder="e.g. 1:58:30" value="'+v(d.current_best)+'"></label>') +
    sec('sport', '<label>Which sport?<input name="sport" value="'+v(d.sport)+'"></label><label>What do you want to improve?<input name="focus" placeholder="e.g. speed, stamina, power" value="'+v(d.focus)+'"></label>') +
    '<fieldset class="mt"><legend>Working towards a date?</legend><label class="check"><input type="checkbox" id="hasDate" name="has_date"'+(hasDate?' checked':'')+'> Yes, I have a holiday, event or deadline</label>' +
      '<div id="dateFields" class="two"'+(hasDate?'':' hidden')+'><label>What is it?<input name="target_event" placeholder="e.g. Holiday to Spain" value="'+v(c.targetEvent)+'"></label><label>Date<input type="date" name="target_date" min="'+todayStr()+'" value="'+v(c.targetDate)+'"></label></div></fieldset>' +
    (mode === 'intake' || S.me.role !== 'member' ? '<fieldset class="mt"><legend>About you</legend><div class="two">' +
      sel('experience','Training experience', ['Beginner','Some experience','Experienced'], it.experience) +
      sel('days','Days a week you can train', ['1','2','3','4','5','6','7'], it.days) + '</div>' +
      sel('where','Where do you train?', ['Gym','Home','Both','Outdoors'], it.where) +
      '<label>Any injuries or limitations?<textarea name="injuries" rows="2" placeholder="Leave blank if none">'+v(it.injuries)+'</textarea></label>' +
      '<label>Anything else '+esc(COACH_FIRST_NAME)+' should know?<textarea name="notes" rows="2">'+v(it.notes)+'</textarea></label></fieldset>' : '') +
    '<div class="bar mt"><button class="btn" type="submit">'+(mode === 'intake' ? 'Save and get started' : 'Save goal')+'</button>' +
    (mode === 'intake' ? '' : '<button class="btn ghost" type="button" data-act="cancelGoal">Cancel</button>') + '</div></form>';
}
async function completeGoal(form){
  const id = form.dataset.id, f = new FormData(form);
  const c = isStaff() ? S.members.find(m => m.id === id) : toClient(S.me);
  const hist = { member_id:id, goal_type:c.goalType, goal_details:c.goalDetails || {}, target_date:c.targetDate, target_event:c.targetEvent || '',
    outcome:f.get('outcome'), note:String(f.get('note') || '').trim(), started_on:c.goalSetOn || null, ended_on:todayStr() };
  const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
  const ins = await sb.from('goal_history').insert(hist).select().single();
  if (ins.error){ btn.disabled = false; toast('Not saved: ' + ins.error.message); return; }
  const clear = { goal_type:null, goal_details:{}, target_date:null, target_event:'', goal_set_on:null };
  const up = await sb.from('profiles').update(clear).eq('id', id);
  if (up.error){ btn.disabled = false; toast('Not saved: ' + up.error.message); return; }
  (S.goalHist[id] ||= []).push(ins.data);
  S.completing = false; S.editGoal = true;
  if (isStaff()) await loadStaffData(); else Object.assign(S.me, clear);
  render(); toast(hist.outcome === 'achieved' ? 'Brilliant, goal saved! Now set the next one.' : 'Saved. Now set the next goal.');
}
async function saveGoal(form){
  const f = new FormData(form), id = form.dataset.id, mode = form.dataset.mode, t = f.get('goal_type');
  const g = k => String(f.get(k) ?? '').trim(), gn = k => g(k) === '' ? undefined : Number(g(k));
  const details = {};
  if (t === 'fat_loss' || t === 'muscle_gain'){ details.current_weight = gn('current_weight'); details.target_weight = gn('target_weight'); }
  if (t === 'recomp'){ details.current_weight = gn('current_weight_r'); details.target_bf = gn('target_bf'); }
  if (t === 'strength') LIFTS.forEach(([k]) => { details[k + '_now'] = gn(k + '_now'); details[k + '_target'] = gn(k + '_target'); });
  if (t === 'running'){ details.distance = g('distance'); details.target_time = g('target_time'); details.current_best = g('current_best'); }
  if (t === 'sport'){ details.sport = g('sport'); details.focus = g('focus'); }
  Object.keys(details).forEach(k => (details[k] === undefined || details[k] === '') && delete details[k]);
  const dated = f.get('has_date') && g('target_date');
  const row = { goal_type:t, goal_details:details, target_date: dated ? g('target_date') : null, target_event: dated ? g('target_event') : '' };
  const before = isStaff() ? S.members.find(m => m.id === id) : toClient(S.me);
  if (mode === 'intake' || !before?.goalType || before.goalType !== t) row.goal_set_on = todayStr();
  if (form.querySelector('[name=experience]')){
    row.intake = { experience:g('experience'), days:g('days'), where:g('where'), injuries:g('injuries'), notes:g('notes') };
  }
  if (mode === 'intake') row.intake_done = true;
  const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
  const { error } = await sb.from('profiles').update(row).eq('id', id);
  if (error){ btn.disabled = false; toast('Not saved: ' + error.message); return; }
  S.editGoal = false;
  if (isStaff()){ await loadStaffData(); }
  else { Object.assign(S.me, row); }
  if (mode === 'intake'){ S.view = 'today'; toast('All set. ' + COACH_FIRST_NAME + ' can see your goals now.'); }
  else toast('Goal saved');
  render();
}
function vIntake(){
  return '<div class="top"><div><h1>Welcome, '+esc(first(S.me.full_name))+'</h1><p>Before your first check-in, tell '+esc(COACH_FIRST_NAME)+' what you\u2019re working towards. It takes about two minutes, and you can change it later.</p></div></div>' +
    '<div class="card narrow">'+goalForm(toClient(S.me), 'intake')+'</div>';
}
function vGoal(){
  const c = toClient(S.me), T = todayStr(), L = [...logsOf(c.id)].sort((a,b)=>a.date<b.date?-1:1);
  const { stats } = evaluate(c, L, T);
  return '<div class="top"><div><h1>My goal</h1><p>Booked a holiday or got a new target? Update it here and '+esc(COACH_FIRST_NAME)+' will see it.</p></div></div>' +
    (S.editGoal ? '<div class="card narrow">'+goalForm(c, 'edit')+'</div>' : goalCard(c, L, stats, T, false));
}

/* ---------- Member: my progress ---------- */
function vMine(){
  const c = toClient(S.me); const T = todayStr();
  const L = [...logsOf(c.id)].sort((a,b)=>a.date<b.date?-1:1);
  const { stats } = evaluate(c, L, T);
  return '<div class="top"><div><h1>My progress</h1><p>Daily targets: '+c.kcalT+' kcal, '+c.protT+'g protein'+(c.stepsT ? ' and '+c.stepsT.toLocaleString('en-GB')+' steps' : '')+'.</p></div></div>' +
    goalCard(c, L, stats, T, false) + metricsHtml(stats, c) + chartsHtml(L, c, T) + entriesTable(L);
}

function metricsHtml(stats, c){
  return '<div class="metrics">' +
    '<div class="metric"><b>'+(stats.weight!=null?fmt1(stats.weight)+' kg':'No data')+'</b><span>Latest weigh-in'+(stats.slope!=null?', trend '+(stats.slope>0?'+':'')+fmt1(stats.slope)+' kg/week':'')+'</span></div>' +
    '<div class="metric"><b>'+(stats.bf!=null?fmt1(stats.bf)+'%':'No data')+'</b><span>Latest body fat</span></div>' +
    '<div class="metric"><b>'+(stats.kcal!=null?Math.round(stats.kcal):'No data')+'</b><span>Avg calories in (7 days)</span></div>' +
    '<div class="metric"><b>'+(stats.burn!=null?Math.round(stats.burn):'No data')+'</b><span>Avg calories burned</span></div>' +
    '<div class="metric"><b>'+(stats.prot!=null?Math.round(stats.prot)+'g':'No data')+'</b><span>Avg protein</span></div>' +
    '<div class="metric"><b>'+(stats.sleep!=null?fmt1(stats.sleep)+'/10':'No data')+'</b><span>Avg sleep rating</span></div>' +
    '<div class="metric"><b>'+(stats.mood!=null?fmt1(stats.mood)+'/10':'No data')+'</b><span>Avg mood rating</span></div>' +
    '<div class="metric"><b>'+(stats.steps!=null?Math.round(stats.steps).toLocaleString('en-GB'):'No data')+'</b><span>Avg daily steps'+(c && c.stepsT ? ' (goal '+c.stepsT.toLocaleString('en-GB')+')' : '')+'</span></div>' +
    '<div class="metric"><b>'+(stats.logged7||0)+' / 7</b><span>Days logged this week</span></div></div>';
}
function chartsHtml(L, c, T){
  const pts = k => L.filter(l => l[k] != null).map(l => [20 - daysBetween(l.date, T), l[k]]);
  return '<div class="charts">' +
    chart('Weight (kg)', [{name:'Weight',color:'var(--brand)',pts:pts('weight')}], {fmt:fmt1}) +
    chart('Body fat (%)', [{name:'Body fat',color:'var(--brand2)',pts:pts('bf')}], {fmt:fmt1}) +
    chart('Calories in and out', [{name:'In',color:'var(--green)',pts:pts('kcalIn')},{name:'Burned',color:'var(--amber)',pts:pts('kcalOut')}], {target:c.kcalT}) +
    chart('Protein (g)', [{name:'Protein',color:'var(--brand)',pts:pts('protein')}], {target:c.protT}) +
    chart('Sleep and mood (1 to 10)', [{name:'Sleep',color:'var(--brand2)',pts:pts('sleep')},{name:'Mood',color:'var(--amber)',pts:pts('mood')}], {target:6, targetLabel:'Dashed line: 6, below this is flagged'}) +
    chart('Steps', [{name:'Steps',color:'var(--green)',pts:pts('steps')}], c.stepsT ? {target:c.stepsT, targetLabel:'Dashed line: step goal'} : {}) + '</div>';
}
function entriesTable(L){
  const rt = v => v == null ? '' : '<span class="'+(v < 6 ? 'bad' : '')+'">'+v+'/10</span>';
  const notes = l => [l.sleepNote && 'Sleep: ' + l.sleepNote, l.moodNote && 'Mood: ' + l.moodNote, l.note].filter(Boolean).map(esc).join('<br>');
  const rows = [...L].reverse().slice(0, 14).map(l => '<tr><td data-label="Date" class="who"><b>'+fmtDate(l.date)+'</b></td><td data-label="Calories in">'+(l.kcalIn??'')+'</td><td data-label="Burned">'+(l.kcalOut??'')+'</td><td data-label="Protein">'+(l.protein!=null?l.protein+'g':'')+'</td><td data-label="Weight">'+(l.weight!=null?l.weight+' kg':'')+'</td><td data-label="Body fat">'+(l.bf!=null?l.bf+'%':'')+'</td><td data-label="Steps">'+(l.steps!=null?l.steps.toLocaleString('en-GB'):'')+'</td><td data-label="Sleep">'+rt(l.sleep)+'</td><td data-label="Mood">'+rt(l.mood)+'</td><td data-label="Notes" class="muted small notes">'+notes(l)+'</td></tr>').join('');
  return '<details class="card mt" open><summary>Recent entries</summary><div class="wrap"><table class="entries resp"><thead><tr><th>Date</th><th>Calories in</th><th>Burned</th><th>Protein</th><th>Weight</th><th>Body fat</th><th>Steps</th><th>Sleep</th><th>Mood</th><th>Notes</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="10" class="empty">No entries yet.</td></tr>') + '</tbody></table></div></details>';
}

function chart(title, series, o = {}){
  const W = 320, H = 130, pl = 36, pr = 8, pt = 8, pb = 20, fmt = o.fmt || (v => Math.round(v));
  const cut = series.map(s => ({...s, pts: s.pts.filter(p => p[0] >= 0 && p[0] <= 20)}));
  const all = cut.flatMap(s => s.pts.map(p => p[1])); if (o.target != null) all.push(o.target);
  if (!cut.some(s => s.pts.length)) return '<div class="chart"><h4>'+title+'</h4><p class="muted small">No data yet</p></div>';
  let mn = Math.min(...all), mx = Math.max(...all); if (mn === mx){ mn -= 1; mx += 1; }
  const pad = (mx - mn) * .12; mn -= pad; mx += pad;
  const X = d => pl + (d/20) * (W-pl-pr), Y = v => pt + (1 - (v-mn)/(mx-mn)) * (H-pt-pb);
  let svg = '<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc(title)+' over the last 21 days">';
  svg += '<line x1="'+pl+'" y1="'+(H-pb)+'" x2="'+(W-pr)+'" y2="'+(H-pb)+'" style="stroke:var(--line)"/>';
  svg += '<text x="2" y="'+(pt+8)+'" font-size="10" style="fill:var(--muted)">'+fmt(mx)+'</text><text x="2" y="'+(H-pb)+'" font-size="10" style="fill:var(--muted)">'+fmt(mn)+'</text>';
  svg += '<text x="'+pl+'" y="'+(H-5)+'" font-size="10" style="fill:var(--muted)">21 days ago</text><text x="'+(W-pr)+'" y="'+(H-5)+'" font-size="10" text-anchor="end" style="fill:var(--muted)">today</text>';
  if (o.target != null) svg += '<line x1="'+pl+'" y1="'+Y(o.target)+'" x2="'+(W-pr)+'" y2="'+Y(o.target)+'" stroke-dasharray="4 4" style="stroke:var(--muted)"/>';
  cut.forEach(s => { if (!s.pts.length) return;
    svg += '<polyline fill="none" stroke-width="2" stroke-linejoin="round" points="'+s.pts.map(p=>X(p[0]).toFixed(1)+','+Y(p[1]).toFixed(1)).join(' ')+'" style="stroke:'+s.color+'"/>';
    const lp = s.pts[s.pts.length-1]; svg += '<circle cx="'+X(lp[0]).toFixed(1)+'" cy="'+Y(lp[1]).toFixed(1)+'" r="3.5" style="fill:'+s.color+'"/>'; });
  svg += '</svg>';
  const lg = '<div class="legend">'+cut.map(s=>'<span><i style="background:'+s.color+'"></i>'+s.name+'</span>').join('')+(o.target!=null?'<span>'+(o.targetLabel||'Dashed line: target')+'</span>':'')+'</div>';
  return '<div class="chart"><h4>'+title+'</h4>'+lg+svg+'</div>';
}

/* ---------- Running plans ---------- */
const RUNKINDS = {
  easy:      { label:'Easy run',       cls:'k-easy' },
  long:      { label:'Long run',       cls:'k-long' },
  tempo:     { label:'Tempo run',      cls:'k-q' },
  intervals: { label:'Intervals',      cls:'k-q' },
  recovery:  { label:'Recovery run',   cls:'k-easy' },
  race:      { label:'Race day',       cls:'k-race' },
  cross:     { label:'Cross-training', cls:'k-cross' }
};
const FEEL = { 1:'Easy', 2:'Good', 3:'Hard' };
const runsOf = id => S.runs[id] || [];
const hasPlan = c => c.goalType === 'running' || runsOf(c.id).length > 0;
const km = v => v == null || v === '' ? '' : (Math.round(Number(v) * 10) / 10) + ' km';
const mondayOf = iso => { const d = parseISO(iso); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return fmtISO(d); };
const RACE_KM = { '5k':5, '10k':10, 'Half marathon':21.1, 'Marathon':42.2 };
const PEAK_LONG = { '5k':8, '10k':14, 'Half marathon':19, 'Marathon':32, 'Ultra':32, 'Other':12 };

// Builds a simple plan from next Monday to race day: easy run, a quality session (tempo or intervals),
// a long run that builds up with an easier week every 4th week, then a taper. Coaches can edit any run after.
function buildPlan(c){
  const T = todayStr(), race = c.targetDate, dist = c.goalDetails?.distance || 'Other';
  if (!race || daysBetween(T, race) < 3) return [];
  let start = mondayOf(addDays(T, 1)); if (start <= T) start = addDays(start, 7);
  let weeks = Math.floor(daysBetween(start, mondayOf(race)) / 7);
  if (weeks > 20){ start = addDays(mondayOf(race), -140); weeks = 20; }
  const peak = PEAK_LONG[dist] || 12, base = Math.max(4, Math.round(peak * 0.5));
  const taper = weeks >= 6 ? 2 : weeks >= 3 ? 1 : 0, build = Math.max(1, weeks - taper);
  const four = Number(c.intake?.days) >= 4;
  const r5 = v => Math.max(3, Math.round(v * 2) / 2);
  const quality = (i, long) => i % 2 === 0
    ? { kind:'tempo', distance_km:r5(long * 0.4), detail:'Warm up 10 min, then a steady \u201Ccomfortably hard\u201D middle section, cool down 10 min.' }
    : { kind:'intervals', distance_km:r5(long * 0.45), detail: (dist === '5k' || dist === '10k') ? '8 x 400m fast, 90 sec easy jog between. Warm up and cool down 10 min.' : '5 x 1 km at 10k pace, 2 min easy jog between. Warm up and cool down 10 min.' };
  const out = [];
  for (let i = 0; i < weeks; i++){
    const wk = addDays(start, i * 7);
    let long;
    if (i < build) long = base + (peak - base) * (build === 1 ? 1 : i / (build - 1));
    else long = peak * (i === weeks - 1 ? 0.45 : 0.65);
    if (i < build && i % 4 === 3) long *= 0.8;
    long = r5(long);
    out.push({ run_date:addDays(wk, 1), kind:'easy', distance_km:r5(long * 0.45), detail:'Relaxed, conversational pace.' });
    out.push({ run_date:addDays(wk, 3), ...quality(i, long) });
    if (four) out.push({ run_date:addDays(wk, 5), kind:'recovery', distance_km:r5(long * 0.3), detail:'Very easy. Shake the legs out.' });
    out.push({ run_date:addDays(wk, 6), kind:'long', distance_km:long, detail:'Slow and steady. Practise drinks and fuel on longer runs.' });
  }
  // race week
  const rw = mondayOf(race);
  [[1, { kind:'easy', distance_km:r5(peak * 0.25), detail:'Short and easy.' }], [3, { kind:'easy', distance_km:r5(peak * 0.2), detail:'Easy, finishing with 4 x 20 sec strides.' }]]
    .forEach(([d, r]) => { const date = addDays(rw, d); if (date > T && date < race) out.push({ run_date:date, ...r }); });
  out.push({ run_date:race, kind:'race', distance_km:RACE_KM[dist] ?? null, detail:(c.targetEvent || 'Race day') + '. Good luck!' });
  return out.filter(r => r.run_date > T && r.run_date <= race).sort((a, b) => a.run_date < b.run_date ? -1 : 1);
}
function weekStats(id, T){
  const wk = mondayOf(T), end = addDays(wk, 6);
  const runs = runsOf(id).filter(r => r.run_date >= wk && r.run_date <= end && r.kind !== 'cross');
  return { planned:runs.length, done:runs.filter(r => r.done).length };
}
function runFlags(c, T){
  if (!hasPlan(c)) return [];
  const recent = runsOf(c.id).filter(r => r.run_date < T && daysBetween(r.run_date, T) <= 7);
  const missed = recent.filter(r => !r.done);
  const f = [];
  if (missed.length >= 2) f.push({ sev:'med', title:'Missed ' + missed.length + ' runs this week', detail:'Missed: ' + missed.map(r => RUNKINDS[r.kind].label.toLowerCase() + ' (' + fmtShort(r.run_date) + ')').join(', ') + '.' });
  else if (recent.length >= 2 && !missed.length) f.push({ sev:'good', title:'Every planned run done this week', detail:recent.length + ' of ' + recent.length + ' runs logged.' });
  const hard = recent.filter(r => r.done && Number(r.feel) === 3 && (r.kind === 'easy' || r.kind === 'recovery'));
  if (hard.length) f.push({ sev:'med', title:'Easy runs feeling hard', detail:hard.length + ' easy run' + (hard.length > 1 ? 's' : '') + ' logged as hard this week. Worth checking sleep, fuelling or pace.' });
  return f;
}
function runRow(r, coach, T){
  const k = RUNKINDS[r.kind] || RUNKINDS.easy, past = r.run_date < T, today = r.run_date === T;
  const status = r.done ? '<span class="st ok">\u2713 Done'+(r.actual_km ? ' \u00B7 '+km(r.actual_km) : '')+(r.actual_time ? ' \u00B7 '+esc(r.actual_time) : '')+(r.feel ? ' \u00B7 '+FEEL[r.feel] : '')+'</span>'
    : past ? '<span class="st overdue">Missed</span>' : today ? '<span class="st due">Today</span>' : '';
  const log = S.logRun === r.id ? '<form class="logrun" data-id="'+r.id+'"><div class="three"><label>Distance (km)<input name="actual_km" type="number" step="0.1" min="0" inputmode="decimal" value="'+esc(r.actual_km ?? r.distance_km ?? '')+'"></label><label>Time<input name="actual_time" placeholder="e.g. 32:15" value="'+esc(r.actual_time||'')+'"></label>' +
      '<label>How did it feel?<select name="feel">'+Object.entries(FEEL).map(([v,l]) => '<option value="'+v+'"'+(Number(r.feel)===Number(v)?' selected':'')+'>'+l+'</option>').join('')+'</select></label></div>' +
      '<label>Notes (optional)<input name="client_note" value="'+esc(r.client_note||'')+'"></label><div class="bar"><button class="btn sm" type="submit">Save run</button><button class="btn ghost sm" type="button" data-act="logRunCancel">Cancel</button>'+(r.done?'<button class="linkbtn small" type="button" data-act="undoRun" data-id="'+r.id+'">Mark as not done</button>':'')+'</div></form>' : '';
  const actions = coach
    ? '<button class="del inline" data-act="delRun" data-id="'+r.id+'" title="Delete run" aria-label="Delete run">\u00D7</button>'
    : (S.logRun === r.id ? '' : '<button class="btn sm'+(r.done?' ghost':'')+'" data-act="logRun" data-id="'+r.id+'">'+(r.done ? 'Edit' : 'Log run')+'</button>');
  return '<div class="run '+k.cls+(r.done?' done':'')+(today?' today':'')+'"><div class="rdate"><b>'+parseISO(r.run_date).toLocaleDateString('en-GB',{weekday:'short'})+'</b><span>'+fmtShort(r.run_date)+'</span></div>' +
    '<div class="rbody"><div><b>'+k.label+'</b>'+(r.distance_km ? ' \u00B7 '+km(r.distance_km) : '')+' '+status+'</div>'+(r.detail ? '<div class="muted small">'+esc(r.detail)+'</div>' : '')+(r.client_note ? '<div class="small">\u201C'+esc(r.client_note)+'\u201D</div>' : '')+log+'</div>' +
    '<div class="ract">'+actions+'</div></div>';
}
function planHtml(c, coach){
  const T = todayStr(), runs = runsOf(c.id), future = runs.filter(r => r.run_date >= T);
  const ws = weekStats(c.id, T), last28 = runs.filter(r => r.run_date < T && daysBetween(r.run_date, T) <= 28);
  const kmDone = last28.filter(r => r.done).reduce((a, r) => a + Number(r.actual_km || r.distance_km || 0), 0);
  const d = c.goalDetails || {};
  const head = '<div class="card planhead"><div class="bar"><div class="grow"><span class="muted small">Running plan</span><h3>\uD83C\uDFC3 '+esc(d.distance || 'Running')+(d.target_time ? ' \u00B7 target '+esc(d.target_time) : '')+'</h3>' +
      (c.targetDate ? '<div class="small" style="color:var(--brand2)"><b>'+esc(countdownText(c, T))+'</b></div>' : '') + '</div></div>' +
    '<div class="kv"><span>This week <b>'+ws.done+' of '+ws.planned+'</b> runs done</span><span>Last 4 weeks <b>'+(Math.round(kmDone*10)/10)+' km</b> logged</span><span><b>'+future.length+'</b> runs to go</span></div></div>';
  let tools = '';
  if (coach){
    const canGen = c.targetDate && daysBetween(T, c.targetDate) >= 3;
    tools = '<div class="card mt"><div class="bar"><div class="grow"><h3>Build the plan</h3><p class="muted small">'+(canGen
        ? 'Auto-builds runs from next Monday to race day, based on the race distance and how many days '+esc(first(c.name))+' can train. You can then edit, add or remove any run.'
        : 'Add a race date to '+esc(first(c.name))+'\u2019s goal (Overview, then Edit goal) to auto-build a plan. Or add runs one at a time below.')+'</p></div>' +
      (canGen ? '<button class="btn" data-act="genPlan" data-id="'+c.id+'">'+(future.some(r => !r.done) ? 'Rebuild future runs' : 'Generate plan to race day')+'</button>' : '') + '</div>' +
      (S.runForm === c.id ? '<form id="runForm" data-id="'+c.id+'" class="mt"><div class="three"><label>Date<input type="date" name="run_date" value="'+addDays(T,1)+'" required></label><label>Type<select name="kind">'+Object.entries(RUNKINDS).map(([k,v]) => '<option value="'+k+'">'+v.label+'</option>').join('')+'</select></label><label>Distance (km)<input type="number" name="distance_km" step="0.5" min="0" inputmode="decimal"></label></div><label>Details<input name="detail" placeholder="e.g. 6 x 800m at 5k pace, 90 sec jog between"></label><div class="bar"><button class="btn sm" type="submit">Add run</button><button class="btn ghost sm" type="button" data-act="runFormClose">Cancel</button></div></form>'
        : '<button class="btn ghost sm mt" data-act="runFormOpen" data-id="'+c.id+'">+ Add a run</button>') + '</div>';
  }
  const weeks = {}; runs.forEach(r => (weeks[mondayOf(r.run_date)] ||= []).push(r));
  const keys = Object.keys(weeks).sort(), thisWk = mondayOf(T);
  const pastKeys = keys.filter(k => k < thisWk), nowKeys = keys.filter(k => k >= thisWk);
  const wkHtml = k => { const rs = weeks[k], tot = rs.reduce((a, r) => a + Number(r.distance_km || 0), 0);
    return '<div class="week"><div class="wkhead"><b>'+(k === thisWk ? 'This week' : 'Week of '+fmtShort(k))+'</b><span class="muted small">'+(Math.round(tot*10)/10)+' km planned</span></div>'+rs.map(r => runRow(r, coach, T)).join('')+'</div>'; };
  const list = runs.length
    ? nowKeys.slice(0, 3).map(wkHtml).join('') + (nowKeys.length > 3 ? '<details class="mt"><summary class="small">Later weeks ('+(nowKeys.length-3)+')</summary>'+nowKeys.slice(3).map(wkHtml).join('')+'</details>' : '') + (pastKeys.length ? '<details class="mt"><summary class="small">Earlier weeks ('+pastKeys.length+')</summary>'+pastKeys.reverse().map(wkHtml).join('')+'</details>' : '')
    : '<p class="empty">'+(coach ? 'No runs planned yet.' : esc(COACH_FIRST_NAME)+' is putting your plan together. Check back soon.')+'</p>';
  return head + tools + '<div class="card mt">'+list+'</div>';
}
function vPlan(){
  return '<div class="top"><div><h1>My plan</h1><p>Tap <b>Log run</b> after each run so '+esc(COACH_FIRST_NAME)+' can see how it went.</p></div></div>' + planHtml(toClient(S.me), false);
}
async function reloadRuns(id){
  const { data } = await sb.from('run_sessions').select('*').eq('member_id', id).order('run_date');
  S.runs[id] = data || [];
}
async function generatePlan(id){
  const c = S.members.find(m => m.id === id); if (!c) return;
  const plan = buildPlan(c), T = todayStr();
  if (!plan.length){ toast('Add a race date at least 3 days away first'); return; }
  const futureOpen = runsOf(id).filter(r => r.run_date > T && !r.done);
  if (futureOpen.length && !confirm('This replaces the ' + futureOpen.length + ' upcoming runs that aren\u2019t done yet with a fresh plan. Completed runs are kept. Carry on?')) return;
  if (futureOpen.length){ const del = await sb.from('run_sessions').delete().in('id', futureOpen.map(r => r.id)); if (del.error){ toast('Not saved: ' + del.error.message); return; } }
  const ins = await sb.from('run_sessions').insert(plan.map(r => ({ ...r, member_id:id })));
  if (ins.error){ toast('Not saved: ' + ins.error.message); return; }
  await reloadRuns(id); render(); toast(plan.length + ' runs added up to ' + fmtDate(c.targetDate));
}
async function addRun(form){
  const id = form.dataset.id, f = new FormData(form), dk = f.get('distance_km');
  const ins = await sb.from('run_sessions').insert({ member_id:id, run_date:f.get('run_date'), kind:f.get('kind'), distance_km: dk === '' ? null : Number(dk), detail:String(f.get('detail')||'').trim() });
  if (ins.error){ toast('Not saved: ' + ins.error.message); return; }
  S.runForm = null; await reloadRuns(id); render(); toast('Run added');
}
async function saveRunLog(form, done = true){
  const rid = form.dataset.id, f = new FormData(form), ak = f.get('actual_km');
  const row = { done, actual_km: ak === '' ? null : Number(ak), actual_time:String(f.get('actual_time')||'').trim(), feel:Number(f.get('feel')) || null, client_note:String(f.get('client_note')||'').trim() };
  const up = await sb.from('run_sessions').update(row).eq('id', rid);
  if (up.error){ toast('Not saved: ' + up.error.message); return; }
  const r = Object.values(S.runs).flat().find(x => String(x.id) === String(rid)); if (r) Object.assign(r, row);
  S.logRun = null; render(); toast(done ? 'Run logged. Nice work!' : 'Updated');
}

/* ---------- Progress photos ---------- */
// Photos are stored privately in Supabase Storage under <client id>/..., so only that client and the coach can see them.
const photosOf = id => S.photos[id] || [];
function nearestWeight(id, date){
  let best = null;
  logsOf(id).forEach(l => { if (l.weight == null) return; const d = Math.abs(daysBetween(l.date, date)); if (d <= 3 && (!best || d < best.d)) best = { d, w:l.weight }; });
  return best ? best.w : null;
}
function photosHtml(id, isMe){
  const all = photosOf(id), T = todayStr();
  const byDate = {}; all.forEach(p => (byDate[p.taken_on] ||= []).push(p));
  const dates = Object.keys(byDate).sort().reverse();
  const cmp = S.cmp[id] ||= {};
  const pose = cmp.pose || 'front';
  const poseDates = [...new Set(all.filter(p => p.pose === pose).map(p => p.taken_on))].sort();
  const before = poseDates.includes(cmp.before) ? cmp.before : poseDates[0];
  const after = poseDates.includes(cmp.after) ? cmp.after : poseDates[poseDates.length - 1];
  const pick = (date) => all.find(p => p.taken_on === date && p.pose === pose);
  const side = (label, date) => { const ph = pick(date), w = date ? nearestWeight(id, date) : null;
    return '<figure class="cmpfig"><div class="ph">'+(ph ? '<img data-path="'+esc(ph.path)+'" alt="'+label+' photo, '+esc(fmtDate(date))+'" data-act="zoom" data-v="'+esc(ph.path)+'">' : '<span class="muted small">No photo</span>')+'</div>' +
      '<figcaption><b>'+label+'</b> '+esc(fmtDate(date))+(w != null ? ' \u00B7 '+fmt1(w)+' kg' : '')+'</figcaption></figure>'; };
  const dateSel = (which, val) => '<select data-cmp="'+which+'" data-id="'+id+'" aria-label="'+which+' date">'+poseDates.map(d => '<option value="'+d+'"'+(d===val?' selected':'')+'>'+esc(fmtDate(d))+'</option>').join('')+'</select>';
  let diff = '';
  if (before && after && before !== after){
    const w1 = nearestWeight(id, before), w2 = nearestWeight(id, after), wk = Math.round(daysBetween(before, after) / 7);
    diff = '<p class="small muted">'+wk+(wk===1?' week':' weeks')+' apart'+(w1 != null && w2 != null ? ' \u00B7 '+(w2-w1>0?'+':'')+fmt1(w2-w1)+' kg' : '')+'</p>';
  }
  const upload = '<details class="card photoup"'+(all.length ? '' : ' open')+'><summary><b>Add progress photos</b></summary>' +
    '<form id="photoForm" data-id="'+id+'" class="mt"><p class="muted small">Same spot, same lighting and similar clothes each time makes the comparison much clearer. Photos are private: only you and '+esc(COACH_FIRST_NAME)+' can see them.</p>' +
    '<label class="small muted">Date taken<input type="date" name="taken_on" value="'+T+'" max="'+T+'" required></label>' +
    '<div class="upgrid">'+POSES.map(([k,l]) => '<label class="upslot"><span>'+l+'</span><input type="file" name="'+k+'" accept="image/*"><em class="muted small" data-fname="'+k+'">Tap to choose</em></label>').join('')+'</div>' +
    '<button class="btn mt" type="submit"'+(S.photoBusy?' disabled':'')+'>'+(S.photoBusy?'Uploading\u2026':'Upload photos')+'</button></form></details>';
  const compare = poseDates.length ? '<div class="card mt"><div class="bar"><h3 class="grow">Before and after</h3><div class="chips">' +
      POSES.map(([k,l]) => '<button class="chip'+(k===pose?' on':'')+'" data-act="cmpPose" data-id="'+id+'" data-v="'+k+'">'+l+'</button>').join('') + '</div></div>' +
      '<div class="cmpsel"><label class="small muted">Before '+dateSel('before', before)+'</label><label class="small muted">After '+dateSel('after', after)+'</label></div>' +
      '<div class="cmpgrid">'+side('Before', before)+side('After', after)+'</div>'+diff+'</div>'
    : (all.length ? '<div class="card mt"><p class="muted small">No '+pose+' photos yet.</p></div>' : '');
  const gallery = dates.length ? '<div class="card mt"><h3>All photos</h3>' + dates.map(d => '<div class="pday"><div class="small"><b>'+esc(fmtDate(d))+'</b>'+(nearestWeight(id, d) != null ? ' <span class="muted">\u00B7 '+fmt1(nearestWeight(id, d))+' kg</span>' : '')+'</div><div class="thumbs">' +
      byDate[d].sort((a,b) => POSES.findIndex(x=>x[0]===a.pose) - POSES.findIndex(x=>x[0]===b.pose)).map(p => '<div class="thumb"><img data-path="'+esc(p.path)+'" alt="'+esc(p.pose)+' photo" data-act="zoom" data-v="'+esc(p.path)+'"><span>'+esc((POSES.find(x=>x[0]===p.pose)||['',p.pose])[1])+'</span>' +
        '<button class="del" data-act="delPhoto" data-id="'+p.id+'" title="Delete photo" aria-label="Delete photo">\u00D7</button></div>').join('') + '</div></div>').join('') + '</div>'
    : '<p class="empty">No photos yet'+(isMe ? '. Add your first set above. It\u2019s the best way to see progress the scales miss.' : '.')+'</p>';
  return upload + compare + gallery;
}
function vPhotos(){
  return '<div class="top"><div><h1>My photos</h1><p>Take front, side and back photos every few weeks to compare your progress.</p></div></div>' + photosHtml(S.me.id, true);
}
function lightboxHtml(){
  return S.lightbox ? '<div class="lightbox" data-act="unzoom"><img data-path="'+esc(S.lightbox)+'" alt="Progress photo, full size"><button class="btn ghost sm" data-act="unzoom">Close</button></div>' : '';
}
// Private photos need short-lived links; fetch any we don't have yet, then show them.
async function hydratePhotos(){
  const imgs = [...document.querySelectorAll('img[data-path]')];
  const need = [...new Set(imgs.map(i => i.dataset.path).filter(p => !S.photoUrls[p]))];
  if (need.length){
    const { data } = await sb.storage.from(PHOTO_BUCKET).createSignedUrls(need, 3600);
    (data || []).forEach(r => { if (r.signedUrl) S.photoUrls[r.path] = r.signedUrl; });
  }
  imgs.forEach(i => { const u = S.photoUrls[i.dataset.path]; if (u && i.src !== u) i.src = u; });
}
// Shrink photos on the phone before uploading: faster on mobile data and keeps storage small.
async function shrink(file){
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation:'from-image' }); }
  catch { throw new Error('That photo format isn\u2019t supported. Please choose a JPG or PNG photo.'); }
  const max = 1600, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  return await new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('Could not process that photo.')), 'image/jpeg', 0.82));
}
async function uploadPhotos(form){
  const id = form.dataset.id, f = new FormData(form), date = f.get('taken_on');
  const files = POSES.map(([k]) => [k, f.get(k)]).filter(([, file]) => file && file.size);
  if (!files.length){ toast('Choose at least one photo'); return; }
  S.photoBusy = true; render();
  let done = 0;
  try {
    for (const [pose, file] of files){
      const blob = await shrink(file);
      const path = id + '/' + date + '-' + pose + '-' + Math.random().toString(36).slice(2, 8) + '.jpg';
      const up = await sb.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType:'image/jpeg' });
      if (up.error) throw new Error(up.error.message);
      const ins = await sb.from('progress_photos').insert({ member_id:id, taken_on:date, pose, path }).select().single();
      if (ins.error){ await sb.storage.from(PHOTO_BUCKET).remove([path]); throw new Error(ins.error.message); }
      (S.photos[id] ||= []).push(ins.data); done++;
    }
    toast(done + (done === 1 ? ' photo' : ' photos') + ' uploaded');
    S.cmp[id] = { pose: files[0][0] };
  } catch (e) { toast((done ? done + ' uploaded, then: ' : 'Not uploaded: ') + e.message); }
  S.photoBusy = false; render();
}
async function deletePhoto(rowId){
  const all = Object.values(S.photos).flat(), p = all.find(x => String(x.id) === String(rowId));
  if (!p || !confirm('Delete this photo? This can\u2019t be undone.')) return;
  const d = await sb.from('progress_photos').delete().eq('id', p.id);
  if (d.error){ toast('Not deleted: ' + d.error.message); return; }
  await sb.storage.from(PHOTO_BUCKET).remove([p.path]);
  S.photos[p.member_id] = photosOf(p.member_id).filter(x => x.id !== p.id);
  render(); toast('Photo deleted');
}

/* ---------- Staff: check-in tracker ---------- */
function vCheckins(){
  const T = todayStr();
  const all = S.members.map(c => ({ c, st:checkStatus(c, T), ev:evalFor(c) }));
  const cnt = k => all.filter(x => x.st.key === k).length;
  const highs = all.filter(x => x.ev.flags.some(f => f.sev === 'high')).length;
  const list = all.sort((a,b) => a.st.rank - b.st.rank || b.st.diff - a.st.diff);
  const paused = cnt('paused');
  return '<div class="top"><div><h1>Check-in tracker</h1><p>Red clients need a check-in every day, Amber every week, Green every two weeks.</p></div></div>' +
    '<div class="tiles"><div class="tile red"><b>'+cnt('overdue')+'</b><span>Overdue</span></div><div class="tile amber"><b>'+cnt('due')+'</b><span>Due today</span></div><div class="tile green"><b>'+cnt('ok')+'</b><span>On track</span></div><div class="tile red"><b>'+highs+'</b><span>High priority flag</span></div>'+(paused?'<div class="tile"><b>'+paused+'</b><span>On a break</span></div>':'')+'</div>' +
    '<div class="card"><table class="resp tracker"><thead><tr><th>Status</th><th>Client</th><th>Level</th><th>Goal</th><th>Last check-in</th><th>Latest data</th><th></th></tr></thead><tbody>' +
    (list.map(({c,st,ev}) => {
      const h = ev.flags.filter(f=>f.sev==='high').length, m = ev.flags.filter(f=>f.sev==='med').length;
      return '<tr><td data-label="Status">'+statusChip(st)+'</td><td data-label="Client" class="who"><b>'+esc(c.name)+'</b></td><td data-label="Level">'+ragChip(c.rag)+'</td><td data-label="Goal" class="small">'+(c.goalType ? (GOALS[c.goalType].icon+' '+esc(goalLabel(c.goalType))) : '<span class="muted">Not set yet</span>')+(c.targetDate && daysBetween(T, c.targetDate) >= 0 ? '<br><span class="muted">'+esc(countdownText(c, T))+'</span>' : '')+'</td><td data-label="Last check-in" class="muted">'+fmtDate(c.lastCheckIn)+'</td>' +
        '<td data-label="Latest data"><span class="flagct">'+(h?'<span class="dot h">'+h+' high</span>':'')+(m?'<span class="dot m">'+m+' to review</span>':'')+(!h&&!m?'<span class="muted small">No concerns</span>':'')+'</span></td>' +
        '<td class="acts"><button class="btn ghost sm" data-act="open" data-id="'+c.id+'">View</button> '+(st.key==='paused'?'':'<button class="btn sm" data-act="done" data-id="'+c.id+'">Mark done</button>')+'</td></tr>';
    }).join('') || '<tr><td colspan="7" class="empty">'+'No clients yet. Use Onboard new client in the Client Database.'+'</td></tr>') +
    '</tbody></table></div>';
}

/* ---------- Staff: progress, notes and messages for one member ---------- */
function defaultIntent(c){ const f = evalFor(c).flags, st = checkStatus(c, todayStr());
  if (f.some(x => x.sev==='high' || x.sev==='med')) return 'concern'; if (st.key !== 'ok') return 'checkin'; return 'praise'; }
function templateDraft(c, intent){
  const { flags } = evalFor(c); const top = flags.find(f => f.sev==='high') || flags.find(f => f.sev==='med'); const good = flags.find(f => f.sev==='good');
  const hi = 'Hi ' + first(c.name) + ', it\u2019s ' + first(S.me.full_name || COACH_FIRST_NAME) + '. ';
  if (intent==='praise') return hi + 'I\u2019ve been looking at your numbers and I\u2019m really pleased with how consistent you\u2019ve been' + (good ? ' (' + good.title.charAt(0).toLowerCase() + good.title.slice(1) + ')' : '') + '. Keep it going, you should be proud of that.';
  if (intent==='concern') return hi + 'I was looking over your numbers and wanted to chat about ' + (top ? top.title.charAt(0).toLowerCase() + top.title.slice(1) : 'how the week has gone') + '. Nothing to worry about, I just want to make sure we\u2019re setting you up properly. Have you got five minutes for a quick call or message this week?';
  return hi + 'Just checking in. How has the week been going with food and training? Send me a quick update when you get a minute and we\u2019ll make sure you\u2019re on track.';
}

function pauseHtml(c, T){
  if (c.pausedUntil && c.pausedUntil >= T)
    return '<div class="pausebar on"><span>\u23F8 Check-ins paused until <b>'+fmtDate(c.pausedUntil)+'</b>. Reminders and missing-data flags are off until then.</span><button class="btn ghost sm" data-act="resume" data-id="'+c.id+'">Resume now</button></div>';
  return '<details class="pausebar"><summary>Away or on holiday? Pause check-ins</summary><div class="bar mt"><label class="small muted">Back on<input type="date" id="pauseDate" min="'+addDays(T,1)+'" value="'+addDays(T,7)+'"></label><button class="btn sm" data-act="pause" data-id="'+c.id+'">Pause until then</button></div></details>';
}

function vProgress(){
  const c = S.members.find(m => m.id === S.sel);
  if (!c) return '<div class="top"><div><h1>Clients</h1><p>No clients yet. Onboard your first client in the Client Database.</p></div></div>';
  const T = todayStr();
  const { flags, stats } = evalFor(c);
  const L = [...logsOf(c.id)].sort((a,b)=>a.date<b.date?-1:1);
  const st = checkStatus(c, T), wa = normalisePhone(c.phone);
  if (!S.intent){ S.intent = defaultIntent(c); S.draft = templateDraft(c, S.intent); }
  const list = S.members.map(x => { const f = evalFor(x).flags, h = f.filter(a=>a.sev==='high').length, m = f.filter(a=>a.sev==='med').length;
    return '<button class="li '+(x.id===c.id?'on':'')+'" data-act="sel" data-id="'+x.id+'"><span><b>'+esc(x.name)+'</b><br><span class="muted small">'+(x.goalType ? esc(goalLabel(x.goalType)) : 'Goal not set')+(checkStatus(x, T).key==='paused' ? ' \u00B7 on a break' : '')+'</span></span><span class="flagct">'+(h?'<span class="dot h">'+h+'</span>':'')+(m?'<span class="dot m">'+m+'</span>':'')+'</span></button>'; }).join('');
  const intents = [['checkin','Check-in nudge'],['praise','Well done'],['concern','Concern follow-up']];
  const tab = S.clientTab || 'overview';
  return '<div class="top"><div><h1>Clients</h1><p>What clients submit lands here as soon as they press send. Flags update automatically.</p></div></div>' +
  '<div class="split"><div class="list" aria-label="Clients">'+list+'</div><div class="card">' +
  '<label class="picker">Client<select id="memberPick">'+S.members.map(x => '<option value="'+x.id+'"'+(x.id===c.id?' selected':'')+'>'+esc(x.name)+'</option>').join('')+'</select></label>' +
  '<div class="bar"><div class="grow"><h2>'+esc(c.name)+'</h2><span class="muted small">Client since '+esc(fmtDate(c.start))+'</span></div>'+ragChip(c.rag)+statusChip(st)+'</div>' +
  '<div class="tabs">'+[['overview','Overview']].concat(hasPlan(c) ? [['plan','Running plan']] : []).concat([['photos','Photos ('+photosOf(c.id).length+')']]).map(([k,l]) => '<button class="tab'+(tab===k?' on':'')+'" data-act="ctab" data-v="'+k+'">'+l+'</button>').join('')+'</div>' +
  (tab === 'photos' ? photosHtml(c.id, false) + '</div></div>' :
   tab === 'plan' && hasPlan(c) ? planHtml(c, true) + '</div></div>' :
  (S.editGoal ? '<div class="card goalcard">'+goalForm(c, 'edit')+'</div>' : goalCard(c, L, stats, T, true)) +
  pauseHtml(c, T) +
  '<div class="targets"><label>Calorie target<input type="number" min="1" data-field="kcal_target" data-id="'+c.id+'" value="'+c.kcalT+'"></label><label>Protein target (g)<input type="number" min="1" data-field="protein_target" data-id="'+c.id+'" value="'+c.protT+'"></label><label>Daily step goal<input type="number" min="0" step="500" data-field="steps_target" data-id="'+c.id+'" value="'+(c.stepsT||'')+'" placeholder="e.g. 10000"></label></div>' +
  metricsHtml(stats, c) + chartsHtml(L, c, T) +
  '<h3>Flags and feedback</h3><div style="margin-top:8px">' +
  flags.map(f => '<div class="flag '+f.sev+'"><span class="tag">'+sevTag[f.sev]+'</span><div><b>'+esc(f.title)+'</b><div class="muted small">'+esc(f.detail)+'</div></div></div>').join('') + '</div>' +
  '<div class="mt"><h4>Coach notes <span class="muted small">(clients can\u2019t see these)</span></h4><textarea rows="3" id="notes" data-id="'+c.id+'" placeholder="Context, what you agreed, programme changes...">'+esc(S.notes[c.id]||'')+'</textarea></div>' +
  '<div class="mt"><h4>Message '+esc(first(c.name))+'</h4><div class="chips" style="margin:6px 0 8px">'+intents.map(([k,l])=>'<button class="chip '+(S.intent===k?'on':'')+'" data-act="intent" data-v="'+k+'">'+l+'</button>').join('')+'</div>' +
  '<textarea id="draft" rows="5">'+esc(S.draft)+'</textarea>' +
  '<div class="bar" style="margin-top:10px"><button class="btn wa" data-act="wa" '+(wa?'':'disabled')+'>Open in WhatsApp</button><button class="btn ghost" data-act="copy">Copy</button>' +
  '<label class="small muted"><input type="checkbox" id="markDone" '+(S.markDone?'checked':'')+'> Mark check-in done when I open WhatsApp</label></div>' +
  '<p class="muted small">'+(wa ? 'Opens WhatsApp with the message filled in for +'+esc(wa)+'. You press send.' : 'Add a phone number for this client in the Client Database first.')+'</p></div>' +
  entriesTable(L) + '</div></div>');
}

/* ---------- Staff: member details ---------- */
function vMembers(){
  const q = S.search.toLowerCase();
  const rows = S.people.filter(p => p.role === 'member' && (S.showArchived || p.active))
    .map(toClient).filter(c => !q || (c.name+' '+c.email+' '+c.phone+' '+goalLabel(c.goalType)).toLowerCase().includes(q));
  const ragOpts = sel => ['R','A','G'].map(r => '<option value="'+r+'"'+(r===sel?' selected':'')+'>'+RAGNAME[r]+'</option>').join('');
  const f = (c, field, label, type, val, extra) => '<label>'+label+'<input type="'+type+'" data-field="'+field+'" data-id="'+c.id+'" value="'+esc(val)+'"'+(extra||'')+'></label>';
  const T = todayStr();
  const body = c => '<div class="mbody fields2">' +
      f(c,'full_name','Full name','text',(c.name===c.email||c.name==='New client')?'':c.name,' placeholder="Add name"') +
      f(c,'phone','Phone (for WhatsApp)','tel',c.phone) +
      '<label>Accountability<select data-field="rag" data-id="'+c.id+'">'+ragOpts(c.rag)+'</select></label>' +

      f(c,'kcal_target','Calorie target','number',c.kcalT,' min="1"') + f(c,'protein_target','Protein target (g)','number',c.protT,' min="1"') + f(c,'steps_target','Daily step goal','number',c.stepsT||'',' min="0" step="500" placeholder="e.g. 10000"') +
      f(c,'start_date','Start date','date',c.start) +
      '<label class="check"><input type="checkbox" data-field="active" data-id="'+c.id+'" '+(c.active?'checked':'')+'> Active client (untick to archive)</label>' +
    '</div>';
  return '<div class="top"><div><h1>Client Database</h1><p>Tap a client to see and edit their details. Changes save as soon as you leave a box. Goals are set by the client when they first sign in, and you can edit them on the Clients page.</p></div>' +
    (S.onboard ? '' : '<button class="btn" data-act="onboardOpen">Onboard new client</button>') + '</div>' +
    (S.onboard ? onboardHtml(ragOpts) : '') +
    '<div class="card"><div class="bar"><input type="search" id="search" class="grow" placeholder="Search name, email, phone or goal" value="'+esc(S.search)+'" aria-label="Search clients">' +
    '<label class="small muted"><input type="checkbox" id="showArchived" '+(S.showArchived?'checked':'')+'> Show archived</label></div>' +
    '<div class="mlist">' + (rows.map(c => { const open = S.openMember === c.id, st = checkStatus(c, T);
      return '<div class="mrow'+(open?' open':'')+(c.active?'':' archived')+'"><button class="mhead" data-act="mtoggle" data-id="'+c.id+'" aria-expanded="'+open+'">' +
        '<span class="mname"><b>'+esc(c.name===c.email?'(no name yet)':c.name)+'</b><span class="muted small">'+esc(c.email)+(c.phone?' \u00B7 '+esc(c.phone):'')+'</span></span>' +
        '<span class="mmeta">'+ragChip(c.rag)+'<span class="small muted">'+(c.goalType?esc(goalLabel(c.goalType)):'Goal not set')+'</span>'+(st.key==='paused'?'<span class="st paused">On a break</span>':'')+(c.active?'':'<span class="st overdue">Archived</span>')+'</span>' +
        '<span class="chev">'+(open?'Close':'Edit')+'</span></button>' + (open ? body(c) : '') + '</div>'; }).join('')
     || '<p class="empty">No clients match.</p>') + '</div></div>';
}

function onboardHtml(ragOpts){
  return '<form id="onboardForm" class="card onboard"><div class="bar"><div class="grow"><h2>Onboard a new client</h2><p class="muted small">They\u2019ll get an email invite. When they first sign in, they fill in their goals, any deadline, and a few questions about their training.</p></div></div>' +
    '<div class="fields2">' +
      '<label>Full name<input name="full_name" required autocomplete="off"></label>' +
      '<label>Email<input name="email" type="email" required autocomplete="off"></label>' +
      '<label>Phone (for WhatsApp)<input name="phone" type="tel" autocomplete="off"></label>' +
      '<label>Accountability<select name="rag">'+ragOpts('G')+'</select></label>' +

      '<label>Calorie target<input name="kcal_target" type="number" min="1" value="2000" required></label>' +
      '<label>Protein target (g)<input name="protein_target" type="number" min="1" value="120" required></label>' +
      '<label>Daily step goal<input name="steps_target" type="number" min="0" step="500" value="8000"></label>' +
      '<label>Start date<input name="start_date" type="date" value="'+todayStr()+'" required></label>' +
    '</div>' + (S.onboardErr ? '<p class="err mt">'+esc(S.onboardErr)+'</p>' : '') +
    '<div class="bar mt"><button class="btn" type="submit"'+(S.onboardBusy?' disabled':'')+'>'+(S.onboardBusy?'Sending invite\u2026':'Send invite')+'</button><button class="btn ghost" type="button" data-act="onboardClose">Cancel</button></div></form>';
}

async function onboardSubmit(form){
  const f = Object.fromEntries(new FormData(form).entries());
  f.redirect_to = location.origin + location.pathname;
  S.onboardBusy = true; S.onboardErr = ''; render();
  const { data, error } = await sb.functions.invoke('invite-member', { body: f });
  S.onboardBusy = false;
  let msg = data?.error;
  if (error){
    try { msg = (await error.context.json()).error; } catch { msg = null; }
    if (!msg) msg = /fetch|not found|404/i.test(String(error.message)) || error.name === 'FunctionsFetchError'
      ? 'The invite feature isn\u2019t switched on yet. Deploy the invite-member function in Supabase (see the setup guide).'
      : error.message;
  }
  if (msg){ S.onboardErr = msg; render(); return; }
  if (data?.id && Number(f.steps_target) > 0) await sb.from('profiles').update({ steps_target:Number(f.steps_target) }).eq('id', data.id);
  S.onboard = false; await loadStaffData(); render();
  toast(data?.warning || ('Invite sent to ' + f.email));
}

/* ---------- Admin: team and roles ---------- */
function vTeam(){
  const roleOpts = sel => [['member','Client'],['coach','Coach'],['admin','Coach (admin)']].map(([r,l]) => '<option value="'+r+'"'+(r===sel?' selected':'')+'>'+l+'</option>').join('');
  const staffFirst = [...S.people].sort((a,b) => (a.role==='member') - (b.role==='member') || (a.full_name||a.email).localeCompare(b.full_name||b.email));
  return '<div class="top"><div><h1>Settings</h1><p>Clients see only their own data. Coaches see every client. Admins can also change names and roles here.</p></div></div>' +
    '<div class="card"><h3>Adding someone</h3><p class="small muted">Use <b>Onboard new client</b> in the Client Database. To add another coach, onboard them the same way, then change their role here.</p></div>' +
    '<div class="card mt"><table class="resp team"><thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead><tbody>' +
    staffFirst.map(p => '<tr><td data-label="Name"><input type="text" data-field="full_name" data-id="'+p.id+'" value="'+esc(p.full_name||'')+'" placeholder="Add name" aria-label="Name for '+esc(p.email)+'"></td><td data-label="Email" class="muted small">'+esc(p.email)+'</td><td data-label="Role">'+
      (p.id === S.me.id ? '<span class="muted small">Coach (admin, you)</span>' : '<select data-field="role" data-id="'+p.id+'">'+roleOpts(p.role)+'</select>')+'</td></tr>').join('') +
    '</tbody></table></div>';
}

/* =====================================================================
   Saving
   ===================================================================== */
async function saveProfile(id, field, value){
  const { error } = await sb.from('profiles').update({ [field]: value }).eq('id', id);
  if (error){ toast('Not saved: ' + error.message); await loadStaffData(); render(); return false; }
  const p = S.people.find(x => x.id === id); if (p) p[field] = value;
  if (id === S.me.id) S.me[field] = value;
  await loadStaffData(); render(); toast('Saved');
  return true;
}

async function markDone(id, message){
  const T = todayStr();
  const r1 = await sb.from('profiles').update({ last_coach_contact:T }).eq('id', id);
  if (r1.error){ toast('Not saved: ' + r1.error.message); return; }
  await sb.from('contact_log').insert({ member_id:id, coach_id:S.me.id, contacted_on:T, message: message || '' });
  const p = S.people.find(x => x.id === id); if (p) p.last_coach_contact = T;
  S.members = S.people.filter(x => x.role === 'member' && x.active).map(toClient);
  render(); toast('Check-in recorded for ' + first(byId(id)?.name));
}

/* =====================================================================
   Events
   ===================================================================== */
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const a = el.dataset.act, id = el.dataset.id, v = el.dataset.v;
  if (a === 'go'){ S.view = v; S.onboard = false; S.onboardErr = ''; S.editGoal = false; S.completing = false; S.logRun = null; S.runForm = null; render(); }
  else if (a === 'signout'){ await sb.auth.signOut(); S.session = null; S.me = null; S.view = null; stopLive(); render(); }
  else if (a === 'install'){ S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; render(); }
  else if (a === 'hideInstall'){ try { localStorage.setItem('hideInstall', '1'); } catch {} render(); }
  else if (a === 'loginAgain'){ S.loginSent = false; S.loginErr = ''; clearPending(); render(); }
  else if (a === 'finishLink'){
    const pl = S.pendingLink; S.verifying = true; S.loginErr = ''; render();
    const { error } = await sb.auth.verifyOtp({ token_hash: pl.tokenHash, type: pl.type });
    S.verifying = false; S.pendingLink = null;
    if (error){ S.loginErr = 'That sign-in link has expired or was already used. Enter your email to get a new code.'; render(); }
    else clearPending();
  }
  else if (a === 'resendCode'){
    const em = ($('#codeForm input[name=email]')?.value || S.loginEmail || '').trim();
    if (!em){ S.loginSent = false; render(); return; }
    el.disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email:em, options:{ shouldCreateUser:false, emailRedirectTo: location.origin + location.pathname } });
    if (error){
      S.loginErr = /security purposes|rate limit|after \d+ seconds/i.test(error.message) ? 'Please wait a minute before asking for another code. Use the code from your last email if it has arrived.' : 'Could not send a new code: ' + error.message;
    } else { S.loginErr = ''; S.loginEmail = em; S.sentAt = Date.now(); store.set('pendingEmail', em); store.set('pendingAt', String(S.sentAt)); toast('New code sent to ' + em); }
    render();
  }
  else if (a === 'haveCode'){ S.loginSent = true; S.loginErr = ''; render(); }
  else if (a === 'ctab'){ S.clientTab = v; S.editGoal = false; render(); }
  else if (a === 'editGoal'){ S.editGoal = true; S.completing = false; render(); }
  else if (a === 'completeGoal'){ S.completing = id; S.editGoal = false; render(); }
  else if (a === 'cancelComplete'){ S.completing = false; render(); }
  else if (a === 'genPlan'){ el.disabled = true; await generatePlan(id); }
  else if (a === 'runFormOpen'){ S.runForm = id; render(); }
  else if (a === 'runFormClose'){ S.runForm = null; render(); }
  else if (a === 'logRun'){ S.logRun = isNaN(Number(id)) ? id : Number(id); render(); }
  else if (a === 'logRunCancel'){ S.logRun = null; render(); }
  else if (a === 'undoRun'){ const form = el.closest('form'); await saveRunLog(form, false); }
  else if (a === 'delRun'){
    const r = Object.values(S.runs).flat().find(x => String(x.id) === String(id));
    if (!r || !confirm('Delete this ' + RUNKINDS[r.kind].label.toLowerCase() + ' on ' + fmtDate(r.run_date) + '?')) return;
    const d = await sb.from('run_sessions').delete().eq('id', r.id);
    if (d.error){ toast('Not deleted: ' + d.error.message); return; }
    S.runs[r.member_id] = runsOf(r.member_id).filter(x => x.id !== r.id); render(); toast('Run deleted');
  }
  else if (a === 'cancelGoal'){ S.editGoal = false; render(); }
  else if (a === 'cmpPose'){ S.cmp[id] = { pose:v }; render(); }
  else if (a === 'zoom'){ S.lightbox = v; render(); }
  else if (a === 'unzoom'){ S.lightbox = null; render(); }
  else if (a === 'delPhoto'){ e.stopPropagation(); await deletePhoto(id); }
  else if (a === 'mtoggle'){ S.openMember = S.openMember === id ? null : id; render(); }
  else if (a === 'pause'){ const d = $('#pauseDate').value; if (!d || d <= todayStr()){ toast('Pick a date after today'); return; } await saveProfile(id, 'paused_until', d); }
  else if (a === 'resume'){ await saveProfile(id, 'paused_until', null); }
  else if (a === 'onboardOpen'){ S.onboard = true; S.onboardErr = ''; render(); document.querySelector('#onboardForm input')?.focus(); }
  else if (a === 'onboardClose'){ S.onboard = false; S.onboardErr = ''; render(); }
  else if (a === 'open' || a === 'sel'){ S.sel = id; S.intent = null; S.editGoal = false; S.completing = false; S.runForm = null; S.clientTab = 'overview'; S.view = 'progress'; render(); if (a === 'open') window.scrollTo(0, 0); }
  else if (a === 'done'){ el.disabled = true; await markDone(id); }
  else if (a === 'intent'){ S.intent = v; S.draft = templateDraft(byId(S.sel), v); render(); }
  else if (a === 'wa'){
    const c = byId(S.sel), text = $('#draft').value.trim();
    if (!text){ toast('Write a message first'); return; }
    window.open('https://wa.me/' + normalisePhone(c.phone) + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
    if ($('#markDone').checked) await markDone(c.id, text); else toast('WhatsApp opened with your message');
  }
  else if (a === 'copy'){ const t = $('#draft').value; try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { $('#draft').select(); toast('Press Ctrl+C to copy'); } }
});

document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'loginForm'){
    const email = new FormData(e.target).get('email').trim();
    const btn = e.target.querySelector('button'); btn.disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email, options:{ shouldCreateUser:false, emailRedirectTo: location.origin + location.pathname } });
    if (error){
      S.loginErr = /security purposes|rate limit|after \d+ seconds/i.test(error.message)
        ? 'A code was sent less than a minute ago. Use the code from that email: tap \u201CI already have a code\u201D below.'
        : /signups not allowed|not found|otp_disabled/i.test(error.message)
        ? 'We couldn\u2019t send a link to that email. If you\u2019ve just been invited, open your invite email and tap the button in it first. Otherwise, check the spelling or ask '+COACH_FIRST_NAME+' to check the email he has for you.' : 'Could not send the link: ' + error.message;
    } else { S.loginErr = ''; S.loginSent = true; S.loginEmail = email; S.sentAt = Date.now(); store.set('pendingEmail', email); store.set('pendingAt', String(S.sentAt)); }
    render();
  }
  else if (e.target.id === 'codeForm'){
    const fd = new FormData(e.target), token = String(fd.get('code') || '').replace(/\D/g, ''), email = String(fd.get('email') || '').trim().toLowerCase();
    S.loginEmail = email;
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    let { error } = await sb.auth.verifyOtp({ email, token, type:'email' });
    if (error && !/expired|invalid/i.test(error.message || '')) ({ error } = await sb.auth.verifyOtp({ email, token, type:'signup' }));
    if (error && /expired|invalid/i.test(error.message || '')){
      const r2 = await sb.auth.verifyOtp({ email, token, type:'signup' }); if (!r2.error) error = null;
    }
    if (error){
      const m = error.message || '';
      S.loginErr = /expired|invalid/i.test(m)
        ? 'That code has expired or isn\u2019t the latest one. Each new email cancels the codes before it, so use the code from your newest email. Codes last an hour.'
        : 'That code didn\u2019t work: ' + m;
      render();
    }
    else { S.loginErr = ''; S.loginSent = false; clearPending(); }
  }
  else if (e.target.id === 'onboardForm'){ await onboardSubmit(e.target); }
  else if (e.target.id === 'goalForm'){ await saveGoal(e.target); }
  else if (e.target.id === 'completeForm'){ await completeGoal(e.target); }
  else if (e.target.id === 'runForm'){ await addRun(e.target); }
  else if (e.target.classList.contains('logrun')){ await saveRunLog(e.target, true); }
  else if (e.target.id === 'photoForm'){ await uploadPhotos(e.target); }
  else if (e.target.id === 'logForm'){
    const f = new FormData(e.target), num = k => f.get(k) === '' ? null : Number(f.get(k));
    const row = { member_id:S.me.id, entry_date:f.get('date'), kcal_in:num('kcalIn'), kcal_out:num('kcalOut'), protein:num('protein'),
      weight:num('weight'), body_fat:num('bf'), note:String(f.get('note') || '').trim(),
      steps:num('steps'), sleep_rating:num('sleep'), mood_rating:num('mood'),
      sleep_note: num('sleep') < 6 ? String(f.get('sleepNote') || '').trim() : '',
      mood_note: num('mood') < 6 ? String(f.get('moodNote') || '').trim() : '' };
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    const { error } = await sb.from('check_ins').upsert(row, { onConflict:'member_id,entry_date' });
    if (error){ btn.disabled = false; toast('Not sent: ' + error.message); return; }
    await loadMemberData(); render(); toast('Sent. Your coach can see it now.');
  }
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'search'){ S.search = t.value; const pos = t.selectionStart; render(); const s = $('#search'); s.focus(); s.setSelectionRange(pos, pos); }
  else if (t.id === 'draft'){ S.draft = t.value; }
});

document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'formDate'){ S.formDate = t.value; render(); }
  else if (t.type === 'radio' && (t.name === 'sleep' || t.name === 'mood')){
    const wrap = $('#' + t.name + 'NoteWrap'), low = Number(t.value) < 6;
    wrap.hidden = !low; wrap.querySelector('textarea').required = low;
    if (low) wrap.querySelector('textarea').focus();
  }
  else if (t.id === 'markDone'){ S.markDone = t.checked; }
  else if (t.id === 'memberPick'){ S.sel = t.value; S.intent = null; S.editGoal = false; render(); }
  else if (t.name === 'goal_type' && t.closest('#goalForm')){
    document.querySelectorAll('#goalForm .gsec').forEach(sec => { sec.hidden = !sec.dataset.for.split(' ').includes(t.value); });
  }
  else if (t.id === 'hasDate'){ $('#dateFields').hidden = !t.checked; $('#dateFields input[name=target_date]').required = t.checked; }
  else if (t.dataset.cmp){ const c = S.cmp[t.dataset.id] ||= {}; c[t.dataset.cmp] = t.value; render(); }
  else if (t.type === 'file' && t.closest('#photoForm')){ const em = document.querySelector('[data-fname="'+t.name+'"]'); if (em) em.textContent = t.files[0] ? '\u2713 ' + t.files[0].name : 'Tap to choose'; t.closest('.upslot').classList.toggle('has', !!t.files[0]); }
  else if (t.id === 'showArchived'){ S.showArchived = t.checked; render(); }
  else if (t.id === 'notes'){
    const id = t.dataset.id, notes = t.value;
    const { error } = await sb.from('coach_notes').upsert({ member_id:id, notes, updated_by:S.me.id, updated_at:new Date().toISOString() });
    if (error) toast('Notes not saved: ' + error.message); else { S.notes[id] = notes; toast('Notes saved'); }
    if (S.pending) render();
  }
  else if (t.dataset.field){
    const field = t.dataset.field; let value = t.type === 'checkbox' ? t.checked : t.value.trim();
    if (field === 'steps_target' && value === '') value = null;
    else if (t.type === 'number'){ value = Number(value); if (!(value > 0)){ toast('Enter a number above 0'); render(); return; } }
    if (field === 'coach_id' && value === '') value = null;
    if (field === 'start_date' && !value){ render(); return; }
    await saveProfile(t.dataset.id, field, value);
  }
});

// Pick up any data that arrived while someone was typing.
document.addEventListener('focusout', () => { if (S.pending) setTimeout(() => { if (S.pending && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) render(); }, 200); });
