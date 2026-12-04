/* The Comedian's Calculator v2: accounts (freelancer / accountant), review workflow, tags, route-based mileage. */
import { FIREBASE_CONFIG } from './config.js';
import { startTour } from './tour.js';

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const fmt = c => money.format((c || 0) / 100);
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const uid = () => (self.crypto?.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const prettyDate = s => new Date(s + 'T00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const shortDate = ms => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const monthLabel = s => new Date(s.slice(0, 7) + '-01T00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
const num = v => parseFloat(String(v ?? '').replace(/[^0-9.]/g, ''));
const lc = s => String(s || '').trim().toLowerCase();
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const INCOME_CATS = ['Income'];
const VIA = ['Cash', 'Check', 'Venmo / Zelle', 'ACH', 'Other'];
const EXPENSE_CATS = ['Advertising & marketing', 'Car expenses (gas, repairs)', 'Commissions & fees', 'Contract labor', 'Education & training',
  'Equipment', 'Home office', 'Insurance', 'Legal & professional', 'Meals (50%)', 'Office supplies', 'Phone & internet',
  'Rent / coworking', 'Software & subscriptions', 'Taxes & licenses', 'Travel', 'Utilities', 'Other expense'];
const TRIP_CAT = 'Mileage (standard rate)';
const TYPE_LABEL = { income: 'Income', expense: 'Expense', trip: 'Mileage' };
const STATUS_LABEL = { submitted: 'With accountant', approved: 'Approved', rejected: 'Sent back' };
const DEFAULT_MILE_RATES = [{ from: '2026-01-01', rate: 0.725 }, { from: '2026-07-01', rate: 0.76 }];
const TABS = {
  freelancer: [['home', '⌂', 'Home'], ['entries', '☰', 'Entries'], ['report', '▤', 'Report']],
  accountant: [['clients', '◎', 'Clients'], ['review', '✓', 'Review'], ['entries', '☰', 'Entries'], ['report', '▤', 'Report'], ['settings', '⚙', 'Settings']],
};
const TITLES = { home: 'The Comedian\'s Calculator', year: 'Year at a glance', entries: 'Entries', report: 'Report', settings: 'Settings & info', inbox: 'Emailed receipts', clients: 'Clients', review: 'Review' };
// Contact Grace tile. sms: add the Google Voice number when it's set up, e.g. '+15555550123'.
const CONTACT = { email: 'grace@creative-admin-services.com', sms: '+17169838612' };
// Emailed receipts: the Gmail address the receipts script runs in (see setup/EMAIL-RECEIPTS.md). Empty hides the feature.
const RECEIPTS_EMAIL = 'creativeadminreceipts@gmail.com';
const receiptsEmail = () => RECEIPTS_EMAIL || (DEMO ? 'receipts.demo@example.com' : '');
const SUB_VIEWS = ['year', 'settings', 'inbox'];  // freelancer screens opened from a home tile
const TOUR_SINCE = Date.UTC(2026, 11, 4);   // accounts created after this see the welcome tour once

// Counted in totals: all income, plus expenses/trips added directly or approved.
const counts = e => e.type === 'income' || !e.status || e.status === 'final' || e.status === 'approved';

// ---------- state ----------
let cloud, maps;
let me = null;            // signed-in user {uid,email}
let profile = null;       // my profile
let role = null;          // 'freelancer' | 'accountant'
let ledgerId = null;      // whose books are on screen
let ledger = null;        // that person's profile (settings, tags…)
let entries = [];
let clients = [];
const pendingByClient = {};
const unsubs = {};
let currentView = 'home';
let pendingHash = '';
let sentInvites = [];   // accountant: client emails invited, not yet accepted
let myInvites = [];     // freelancer: accountants asking to link
let inbox = [];         // freelancer: emailed receipts waiting to be matched

const L = () => ledger || {};
const tagsList = () => L().tags || [];
const starred = () => L().starredCats || [];
// Mileage rates are set by the accountant (saved on their profile and copied to each client's).
const myRates = () => (profile?.mileRates?.length ? profile.mileRates : DEFAULT_MILE_RATES);
const mileRates = () => (role === 'accountant' ? myRates() : L().mileRates?.length ? L().mileRates : DEFAULT_MILE_RATES);
const sameRates = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);
function rateFor(date) {
  const list = [...mileRates()].sort((a, b) => a.from.localeCompare(b.from));
  let r = list[0];
  for (const x of list) if (x.from <= date) r = x;
  return r.rate;
}
const tripAmount = (miles, rate) => Math.round(miles * rate * 100);

// ---------- UI basics ----------
function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, ms);
}
function showGate(name) {
  document.body.classList.remove('booting');
  for (const g of ['Loading', 'Setup', 'Auth', 'Role']) $('#gate' + g).hidden = g.toLowerCase() !== name;
  $('#app').hidden = name !== 'app';
}
function buildTabbar() {
  const tabs = TABS[role];
  $('#tabbar').style.setProperty('--tabs', tabs.length);
  $('#tabbar').innerHTML = tabs.map(([v, ic, label]) => `<button data-view="${v}"><span class="ic">${ic}</span>${label}</button>`).join('');
}
function show(view) {
  currentView = view;
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view || (view === 'settings' && v.id === 'view-info')));
  const sub = role === 'freelancer' && SUB_VIEWS.includes(view);
  $$('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === view || (sub && b.dataset.view === 'home')));
  $('#btnBack').hidden = !sub;
  $('#viewSub').hidden = view !== 'home';
  $('#contactCard').hidden = true;
  document.body.classList.remove(...[...document.body.classList].filter(c => c.startsWith('on-')));
  document.body.classList.add('on-' + view);
  $('#viewTitle').textContent = TITLES[view];
  $('#fab').hidden = role !== 'freelancer' || !['entries', 'year'].includes(view);
  $('#clientBar').hidden = role !== 'accountant' || ['clients', 'settings'].includes(view) || !clients.length;
  render();
  window.scrollTo(0, 0);
}
function render() {
  if (!role) return;
  refreshDatalists();
  ({ home: renderHome, year: renderHome, inbox: renderInbox, entries: renderEntries, report: renderReport, settings: renderSettings, clients: renderClients, review: renderReview }[currentView] || (() => {}))();
}
const sorted = list => [...list].sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));
const errMsg = err => {
  const c = err?.code || '';
  return ({
    'auth/invalid-credential': 'Email or password is incorrect.', 'auth/wrong-password': 'Email or password is incorrect.',
    'auth/user-not-found': 'No account with that email.', 'auth/email-already-in-use': 'An account with that email already exists. Sign in instead.',
    'auth/weak-password': 'Use at least 6 characters for the password.', 'auth/invalid-email': 'That email address doesn\'t look right.',
    'auth/too-many-requests': 'Too many tries. Wait a minute and try again.', 'auth/network-request-failed': 'No internet connection.',
    'permission-denied': 'You don\'t have access to that.',
  })[c] || err?.message || 'Something went wrong.';
};

function statusTag(e) {
  if (e.type === 'income' || !e.status || e.status === 'final') return '';
  const label = role === 'accountant' && e.status === 'submitted' ? 'To review' : STATUS_LABEL[e.status];
  return `<span class="tag ${e.status === 'submitted' ? 'pending' : e.status}">${label}</span>`;
}
function entryRow(e) {
  const n = e.receipts?.length || 0;
  let title, sign;
  if (e.type === 'trip') { title = e.notes || (e.toAddr ? 'Trip to ' + e.toAddr.split(',')[0] : 'Trip'); sign = '−'; }
  else if (e.type === 'income') { title = e.client || 'Income'; sign = '+'; }
  else { title = e.vendor || e.category; sign = '−'; }
  const sub = [prettyDate(e.date), e.type === 'trip' ? `${e.miles} mi${e.roundTrip ? ' round trip' : ''}` : e.type === 'income' ? (e.via ? 'via ' + e.via : '') : e.category]
    .filter((v, i, a) => v && a.indexOf(v) === i && v !== title).join(' · ');
  const missing = e.type === 'expense' && !n;
  const tags = (e.tags || []).slice(0, 2).map(t => `<span class="tag t">#${esc(t)}</span>`).join(' ');
  return `<li class="entry ${e.type}${counts(e) ? '' : ' uncounted'}" data-id="${e.id}">
    <div class="e-main"><div class="e-title">${esc(title)}</div>
    <div class="e-sub">${esc(sub)} ${statusTag(e)} ${missing ? '<span class="tag warn">no receipt</span>' : ''}${n ? `<span class="tag">📎 ${n}</span>` : ''} ${tags}</div></div>
    <div class="e-amt">${sign}${fmt(e.amount)}</div></li>`;
}
function totals(list) {
  const t = { inc: 0, exp: 0, mile: 0, miles: 0 };
  for (const e of list) {
    if (e.type === 'income') t.inc += e.amount;
    else if (e.type === 'trip') { t.mile += e.amount; t.miles += e.miles || 0; }
    else t.exp += e.amount;
  }
  t.net = t.inc - t.exp - t.mile;
  t.miles = Math.round(t.miles * 10) / 10;
  return t;
}

// ---------- taxes ----------
function taxEstimate(netCents) {
  const n = Math.max(0, netCents);
  const se = Math.round(n * 0.9235 * 0.153);
  const inc = Math.round((n - se / 2) * ((L().taxRate ?? 15) / 100));
  return { se, inc, total: se + inc };
}
function dueDates(year) {
  return [[year, 3, 15, 'Q1'], [year, 5, 15, 'Q2'], [year, 8, 15, 'Q3'], [year + 1, 0, 15, 'Q4']].map(([y, m, d, q]) => {
    const dt = new Date(y, m, d);
    while (dt.getDay() === 0 || dt.getDay() === 6) dt.setDate(dt.getDate() + 1);
    return { q, taxYear: year, date: dt };
  });
}
function upcomingDue() {
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const y = now.getFullYear();
  return [...dueDates(y - 1), ...dueDates(y), ...dueDates(y + 1)].filter(d => d.date >= now);
}
function downloadIcs() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const evs = upcomingDue().slice(0, 4).map(d => [
    'BEGIN:VEVENT', `UID:est-tax-${d.taxYear}-${d.q}@freelance-ledger`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${ymd(d.date).replace(/-/g, '')}`, `SUMMARY:Estimated tax payment due (${d.q} ${d.taxYear})`,
    'DESCRIPTION:Quarterly estimated tax payment (IRS Form 1040-ES).',
    'BEGIN:VALARM', 'TRIGGER:-P7D', 'ACTION:DISPLAY', 'DESCRIPTION:Estimated tax payment due in 1 week', 'END:VALARM', 'END:VEVENT'].join('\r\n'));
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Comedians Calculator//EN', ...evs, 'END:VCALENDAR'].join('\r\n');
  downloadBlob(new Blob([ics], { type: 'text/calendar' }), 'estimated-tax-due-dates.ics');
}

// ---------- OVERVIEW (freelancer) ----------
function renderHome() {
  const sel = $('#homeYear');
  const thisYear = new Date().getFullYear();
  const years = [...new Set([thisYear, ...entries.map(e => +e.date.slice(0, 4))])].sort((a, b) => b - a);
  const keep = sel.value || String(thisYear);
  sel.innerHTML = years.map(y => `<option value="${y}">${y}</option>`).join('');
  sel.value = years.includes(+keep) ? keep : String(thisYear);
  const year = sel.value;
  const inYear = entries.filter(e => e.date.startsWith(year));
  const t = totals(inYear.filter(counts));
  $('#statIncome').textContent = fmt(t.inc);
  $('#statExpense').textContent = fmt(t.exp + t.mile);
  $('#statMileage').textContent = t.mile ? `incl. ${fmt(t.mile)} mileage (${t.miles} mi)` : '';
  $('#statNet').textContent = fmt(t.net);

  const pend = inYear.filter(e => e.status === 'submitted');
  $('#pendingLine').innerHTML = pend.length
    ? `<div class="pending-line"><span>⏳ Waiting for accountant: ${pend.length} item${pend.length > 1 ? 's' : ''}</span><strong>${fmt(pend.reduce((s, e) => s + e.amount, 0))}</strong><button class="btn small" data-filter="submitted">View</button></div>` : '';

  const tax = taxEstimate(t.net);
  const pct = t.inc ? Math.round((tax.total / t.inc) * 100) : 0;
  const next = upcomingDue()[0];
  const days = next ? Math.round((next.date - new Date().setHours(0, 0, 0, 0)) / 864e5) : null;
  $('#taxCard').innerHTML = `
    <h3>Set aside for taxes (${year})</h3>
    <div class="big">${fmt(tax.total)}</div>
    <p class="muted">${t.inc ? `About ${pct}% of your income so far. Moving that share of each payment into savings keeps you covered.` : 'Log income to see how much to save.'}</p>
    <table>
      <tr><td>Self-employment tax (15.3%)</td><td>${fmt(tax.se)}</td></tr>
      <tr><td>Income tax at ${L().taxRate ?? 15}% <a href="#" data-go="settings">change</a></td><td>${fmt(tax.inc)}</td></tr>
    </table>
    ${next ? `<div class="due"><span>Next estimated payment: <strong>${next.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</strong> (${next.q} ${next.taxYear})${days <= 21 ? ` · <strong>${days === 0 ? 'today' : days + ' days'}</strong>` : ''}</span><button class="btn small" id="btnIcsHome">Remind me</button></div>` : ''}
    <p class="muted small">Rough estimate for planning only, not tax advice. Items waiting for your accountant aren't included.</p>`;

  const nudges = [];
  if (inbox.length) nudges.push(`<div class="nudge">📥 ${inbox.length} emailed receipt${inbox.length > 1 ? 's' : ''} to match<button class="btn small" data-go="inbox">Match</button></div>`);
  for (const inv of myInvites) nudges.push(inviteHtml(inv));
  const rejected = entries.filter(e => e.status === 'rejected').length;
  if (rejected) nudges.push(`<div class="nudge">↩️ Your accountant sent back ${rejected} item${rejected > 1 ? 's' : ''}<button class="btn small" data-filter="rejected">Fix</button></div>`);
  const missing = entries.filter(e => e.type === 'expense' && !e.receipts?.length).length;
  if (missing) nudges.push(`<div class="nudge">📎 ${missing} expense${missing > 1 ? 's' : ''} without a receipt<button class="btn small" data-filter="noreceipt">Review</button></div>`);
  if (days !== null && days <= 14) nudges.push(`<div class="nudge">🗓️ Estimated tax payment due in ${days} day${days === 1 ? '' : 's'}</div>`);
  $('#nudges').innerHTML = nudges.join('');

  const recent = sorted(entries).slice(0, 6);
  $('#recentList').innerHTML = recent.length ? recent.map(entryRow).join('')
    : `<li class="empty">No entries yet.<br>Tap <strong>+</strong> to log your first income, expense or trip.</li>`;
}

// ---------- EMAILED RECEIPTS (freelancer) ----------
let inboxOpen = '';          // item whose "attach to an expense" list is showing
const inboxUrls = {};        // storage path → download URL
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function ensureReceiptCode() {
  if (profile.receiptCode) return profile.receiptCode;
  const r = crypto.getRandomValues(new Uint32Array(6));
  const code = [...r].map(n => CODE_CHARS[n % CODE_CHARS.length]).join('');
  profile.receiptCode = code;
  cloud.saveProfile(me.uid, { receiptCode: code }).catch(err => toast(errMsg(err)));
  return code;
}
const personalReceiptsEmail = () => receiptsEmail().replace('@', '+' + ensureReceiptCode() + '@');
function matchScore(it, e) {
  let s = 0;
  if (it.amount && e.amount === it.amount) s += 50;
  else if (it.amount && Math.abs(e.amount - it.amount) <= Math.max(100, it.amount * 0.05)) s += 15;
  if (it.date && e.date) {
    const d = Math.abs(new Date(e.date + 'T00:00') - new Date(it.date + 'T00:00')) / 864e5;
    s += d <= 1 ? 25 : d <= 4 ? 15 : d <= 14 ? 6 : 0;
  }
  const v = lc(it.vendor), ev = lc(e.vendor);
  if (v && ev && (ev.includes(v) || v.includes(ev))) s += 30;
  if (!e.receipts?.length) s += 5;
  return s;
}
const inboxMatches = it => entries.filter(e => e.type === 'expense').map(e => ({ e, s: matchScore(it, e) }))
  .filter(x => x.s >= 15).sort((a, b) => b.s - a.s || b.e.date.localeCompare(a.e.date)).slice(0, 6).map(x => x.e);
function renderInbox() {
  const list = [...inbox].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const addr = receiptsEmail();
  $('#inboxHelp').innerHTML = addr
    ? `Receipts you forward to <strong>${esc(addr)}</strong> land here. Check the details, then make a new expense or attach the receipt to one you already logged.`
    : '';
  $('#inboxList').innerHTML = list.length ? list.map(it => {
    const files = (it.receipts || []).map(r =>
      `<button class="chip" data-ib-file="${esc(r.path)}" data-type="${esc(r.type)}">${r.type === 'application/pdf' ? '📄' : '🖼️'} ${esc(r.name || 'Receipt')}</button>`).join('');
    let more = '';
    if (inboxOpen === it.id) {
      const m = inboxMatches(it);
      more = `<div class="ib-matches"><p class="muted small">Tap the expense this receipt belongs to:</p>${m.length
        ? `<ul class="entry-list">${m.map(e => `<li class="entry expense" data-ib-attach="${esc(it.id)}" data-eid="${e.id}">
            <div class="e-main"><div class="e-title">${esc(e.vendor || e.category)}</div>
            <div class="e-sub">${esc(prettyDate(e.date))} · ${esc(e.category)} ${e.receipts?.length ? `<span class="tag">📎 ${e.receipts.length}</span>` : '<span class="tag warn">no receipt</span>'}</div></div>
            <div class="e-amt">−${fmt(e.amount)}</div></li>`).join('')}</ul>`
        : '<p class="muted">No expenses look like a match. Use <strong>New expense</strong> instead.</p>'}</div>`;
    }
    const sub = [it.date ? prettyDate(it.date) : '', it.subject && it.subject !== it.vendor ? it.subject : ''].filter(Boolean).join(' · ');
    return `<li class="card inbox-item">
      <div class="ib-head"><div class="e-main"><div class="e-title">${esc(it.vendor || it.subject || 'Emailed receipt')}</div><div class="e-sub">${esc(sub)}</div></div>
        <div class="e-amt">${it.amount ? fmt(it.amount) : '<span class="muted small">no amount found</span>'}</div></div>
      <div class="ib-files">${files}<button class="link ib-dismiss" data-ib-dismiss="${esc(it.id)}">Dismiss</button></div>
      <div class="actions">
        <button class="btn primary small" data-ib-new="${esc(it.id)}">New expense</button>
        <button class="btn small" data-ib-match="${esc(it.id)}">${inboxOpen === it.id ? 'Hide matches' : 'Attach to expense'}</button>
      </div>${more}</li>`;
  }).join('') : '<li class="empty">No emailed receipts waiting.</li>';
  for (const it of list) for (const r of it.receipts || []) if (!(r.path in inboxUrls)) {
    inboxUrls[r.path] = '';
    cloud.receiptUrl(r.path).then(u => { inboxUrls[r.path] = u; }).catch(err => console.warn(err));
  }
}
function openInboxFile(path, type) {
  const u = inboxUrls[path];
  if (!u) return toast('Still loading. Try again in a moment.');
  if (type === 'application/pdf') return window.open(u, '_blank');
  $('#viewerImg').src = u; $('#viewer').hidden = false;
}
function newExpenseFromInbox(id) {
  const it = inbox.find(x => x.id === id); if (!it) return;
  openEditor(null, { type: 'expense', amount: it.amount, vendor: it.vendor, date: it.date, receipts: it.receipts, inboxId: it.id });
}
function attachInbox(id, eid) {
  const it = inbox.find(x => x.id === id), e = entries.find(x => x.id === eid);
  if (!it || !e) return;
  const ne = { ...structuredClone(e), receipts: [...(e.receipts || []), ...(it.receipts || [])], updatedAt: Date.now(), updatedBy: me.uid };
  cloud.putEntry(ledgerId, ne).catch(err => toast('Not saved: ' + errMsg(err), 5000));
  entries = entries.map(x => (x.id === eid ? ne : x));
  inbox = inbox.filter(x => x.id !== id); inboxOpen = '';
  cloud.deleteInboxItem(me.uid, id).catch(err => toast(errMsg(err)));
  render();
  toast(`Receipt attached to ${e.vendor || e.category}`);
}
function dismissInbox(id) {
  const it = inbox.find(x => x.id === id); if (!it) return;
  if (!confirm('Dismiss this emailed receipt? Its saved copy will be deleted.')) return;
  for (const r of it.receipts || []) cloud.deleteReceipt(r.path);
  inbox = inbox.filter(x => x.id !== id);
  cloud.deleteInboxItem(me.uid, id).catch(err => toast(errMsg(err)));
  render();
}
function renderEmailCard() {
  const addr = receiptsEmail();
  $('#emailCard').hidden = !addr;
  if (!addr) return;
  const personal = personalReceiptsEmail();
  $('#emailAddrs').innerHTML = `
    <p class="small">From <strong>${esc(me.email)}</strong>, forward receipts to:</p>
    <div class="addr-row"><code>${esc(addr).replace(/@/, '<wbr>@')}</code><button class="btn small" data-copy="${esc(addr)}">Copy</button></div>
    <p class="small">From any other email, use your personal address:</p>
    <div class="addr-row"><code>${esc(personal).replace(/([+@])/g, '<wbr>$1')}</code><button class="btn small" data-copy="${esc(personal)}">Copy</button></div>
    <p class="muted small">Tip: save these in your contacts as “Receipts” so they're quick to pick when you forward.</p>
    ${DEMO ? '<button class="btn small" data-demo-email>Demo: pretend a receipt arrived</button>' : ''}`;
}

// ---------- WELCOME TOUR (freelancer) ----------
function runTour() {
  if (role !== 'freelancer') return;
  if (currentView !== 'home') show('home');
  startTour({
    name: (profile.name || '').trim().split(/\s+/)[0],
    email: me.email,
    receiptsEmail: receiptsEmail(),
    personalEmail: receiptsEmail() ? personalReceiptsEmail() : '',
    homeAddr: homeAddr(),
    starred: starred(),
    cats: EXPENSE_CATS,
    currentView: () => currentView,
    show,
    editorOpen: () => !!ed,
    openExpense: () => openEditor(null, { type: 'expense', noFocus: true }),
    closeEditor,
    copy: copyText,
    toast,
    saveHome(a) {
      ledger = { ...ledger, homeAddr: a }; profile = { ...profile, homeAddr: a };
      cloud.saveProfile(me.uid, { homeAddr: a }).catch(err => toast(errMsg(err)));
    },
    saveStars(list) {
      const s = new Set(list), ordered = EXPENSE_CATS.filter(c => s.has(c));
      ledger = { ...ledger, starredCats: ordered }; profile = { ...profile, starredCats: ordered };
      cloud.saveProfile(me.uid, { starredCats: ordered }).catch(err => toast(errMsg(err)));
    },
    done() {
      profile = { ...profile, tourDone: true };
      cloud.saveProfile(me.uid, { tourDone: true }).catch(err => console.warn(err));
      render();
    },
  });
}

// ---------- ENTRIES ----------
let entryFilter = '';
function setEntryFilter(f) {
  entryFilter = f;
  $$('#typeChips .chip').forEach(c => c.classList.toggle('on', c.dataset.type === f));
}
function renderEntries() {
  const q = lc($('#search').value);
  let list = sorted(entries);
  if (entryFilter === 'noreceipt') list = list.filter(e => e.type === 'expense' && !e.receipts?.length);
  else if (entryFilter === 'submitted' || entryFilter === 'rejected') list = list.filter(e => e.status === entryFilter);
  else if (entryFilter) list = list.filter(e => e.type === entryFilter);
  if (q) list = list.filter(e => [e.client, e.via, e.vendor, e.notes, e.category, e.fromAddr, e.toAddr, ...(e.tags || []), String(e.amount / 100)].some(v => lc(v).includes(q)));
  if (!list.length) { $('#entriesList').innerHTML = `<p class="empty">${entries.length ? 'Nothing matches.' : (role === 'accountant' ? 'This client has no entries yet.' : 'No entries yet. Tap + to add one.')}</p>`; return; }
  const groups = new Map();
  for (const e of list) { const k = e.date.slice(0, 7); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  $('#entriesList').innerHTML = [...groups].map(([k, items]) => `<div class="month-h"><span>${monthLabel(k)}</span><span>net ${fmt(totals(items.filter(counts)).net)}</span></div>
      <ul class="entry-list">${items.map(entryRow).join('')}</ul>`).join('');
}

// ---------- CLIENTS / REVIEW (accountant) ----------
function codeBoxHtml() {
  return profile?.code ? `<strong>${esc(profile.code)}</strong><button class="btn small" data-share-code>Share</button>` : '<span class="muted">Creating your code…</span>';
}
function renderClients() {
  $('#myCodeBox').innerHTML = codeBoxHtml();
  renderInviteList();
  $('#clientsList').innerHTML = clients.length
    ? `<ul class="entry-list">${clients.map(c => {
        const n = pendingByClient[c.uid] || 0;
        return `<li class="entry client-row" data-client="${c.uid}"><div class="e-main"><div class="e-title">${esc(c.name || 'Unnamed client')}</div><div class="e-sub">${esc([c.biz, c.email].filter(Boolean).join(' · '))}</div></div><span class="badge ${n ? '' : 'zero'}">${n ? n + ' to review' : 'Up to date'}</span></li>`;
      }).join('')}</ul>`
    : `<div class="card empty">No clients yet. Share your code below to get started.</div>`;
}
function renderReview() {
  if (!ledgerId) { $('#reviewIntro').textContent = 'No client selected.'; $('#reviewList').innerHTML = ''; return; }
  const name = L().name || 'This client';
  const waiting = [...entries.filter(e => e.status === 'submitted')].sort((a, b) => (a.submittedAt || 0) - (b.submittedAt || 0));
  const back = sorted(entries.filter(e => e.status === 'rejected'));
  const recent = sorted(entries.filter(e => e.status === 'approved')).slice(0, 10);
  $('#reviewIntro').textContent = waiting.length ? `${name} sent ${waiting.length} item${waiting.length > 1 ? 's' : ''} to review. Tap one to check it, edit if needed, then approve or send it back.` : `Nothing waiting from ${name}. 🎉`;
  const sec = (title, list) => list.length ? `<h2 class="section-h">${title}</h2><ul class="entry-list">${list.map(entryRow).join('')}</ul>` : '';
  $('#reviewList').innerHTML = sec('To review', waiting) + sec('Sent back, waiting on client', back) + sec('Recently approved', recent);
}
function selectClient(id) {
  if (!id || id === ledgerId) return;
  ledgerId = id;
  ledger = clients.find(c => c.uid === id) || null;
  try { localStorage.setItem('ledger-client', id); } catch {}
  unsubs.entries?.();
  entries = [];
  let first = true;
  unsubs.entries = cloud.watchEntries(id, (list, err) => { if (err) toast(errMsg(err)); entries = list; if (first) { first = false; recalcTrips(); } render(); });
  $('#clientSelect').value = id;
  render();
}
function onClients(list) {
  clients = list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  $('#clientSelect').innerHTML = clients.map(c => `<option value="${c.uid}">${esc(c.name || 'Unnamed')}${c.biz ? ' · ' + esc(c.biz) : ''}</option>`).join('');
  for (const c of clients) if (!unsubs['p' + c.uid]) unsubs['p' + c.uid] = cloud.watchPending(c.uid, n => { pendingByClient[c.uid] = n; if (['clients'].includes(currentView)) renderClients(); });
  if (ledgerId && !clients.some(c => c.uid === ledgerId)) { ledgerId = null; ledger = null; entries = []; unsubs.entries?.(); }
  if (ledgerId) { ledger = clients.find(c => c.uid === ledgerId); $('#clientSelect').value = ledgerId; }
  else {
    let saved = null; try { saved = localStorage.getItem('ledger-client'); } catch {}
    selectClient(clients.some(c => c.uid === saved) ? saved : clients[0]?.uid);
  }
  $('#clientBar').hidden = !clients.length || ['clients', 'settings'].includes(currentView);
  pushRatesToClients();
  render();
}

// ---------- autocomplete lists ----------
const uniq = (key, list = entries) => [...new Set(list.map(e => (e[key] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
function refreshDatalists() {
  const opt = v => `<option value="${esc(v)}"></option>`;
  const inc = entries.filter(e => e.type === 'income');
  $('#dlClients').innerHTML = uniq('client', inc).map(opt).join('');
  $('#dlVendors').innerHTML = uniq('vendor').map(opt).join('');
}

// ---------- EDITOR ----------
let ed = null; // { e, orig, isNew, mode:'own'|'review', existing:[{...receipt,url}], added:[], removed:[], tags:Set, legMiles, roundTrip }
let curType = 'expense';
let lastType = 'expense';

async function openEditor(id, preset = {}) {
  const mode = role === 'accountant' ? 'review' : 'own';
  if (mode === 'own' && !id && !navigator.onLine) toast('You\'re offline. Entries will sync later. Receipts need a connection.', 3500);
  const base = { id: uid(), type: preset.type || lastType, date: preset.date || today(), tags: [], receipts: preset.receipts ? structuredClone(preset.receipts) : [], vendor: preset.vendor || '', status: 'final' };
  const src = id ? entries.find(x => x.id === id) : null;
  if (id && !src) return;
  const e = src ? structuredClone(src) : base;
  ed = { e, orig: src ? structuredClone(src) : null, isNew: !id, mode, existing: [], added: [], removed: [],
    tags: new Set(e.tags || []), legMiles: e.legMiles || null, roundTrip: src ? !!e.roundTrip : true, inboxId: preset.inboxId || '' };
  $('#sheetTitle').textContent = mode === 'review' ? 'Review entry' : id ? 'Edit entry' : 'New entry';
  $('#eAmount').value = id ? (e.type === 'trip' ? e.miles : (e.amount / 100).toFixed(2)) : preset.amount ? (preset.amount / 100).toFixed(2) : '';
  $('#eDate').value = e.date;
  $('#eClient').value = e.client || '';
  $('#eVia').value = e.via || '';
  $('#eVendor').value = e.vendor || '';
  $('#eNotes').value = e.notes || '';
  $('#eFrom').value = e.fromAddr || '';
  $('#eTo').value = e.toAddr || '';
  $('#eReviewNote').value = mode === 'review' ? (e.review?.note || '') : '';
  $('#seg').hidden = !ed.isNew;  // type is fixed once saved
  setType(e.type, e.category);
  setTripKind(ed.roundTrip);
  renderEditorTags();
  renderStatusBanner();
  renderEditorActions();
  $('#keepAddingWrap').hidden = !(mode === 'own' && ed.isNew);
  $('#btnDelete').hidden = !(mode === 'own' && !ed.isNew);
  $('#receiptBtns').hidden = mode === 'review';
  $('#reviewNoteWrap').hidden = mode !== 'review';
  $('#receiptGrid').innerHTML = '';
  $('#sheet').hidden = false;
  $('#sheet').scrollTop = 0;
  document.body.classList.add('noscroll');
  if (ed.isNew && e.type !== 'trip' && !preset.noFocus) setTimeout(() => $('#eAmount').focus(), 80);
  const mine = ed;
  for (const r of e.receipts || []) {
    try { const url = await cloud.receiptUrl(r.path); if (ed !== mine) return; ed.existing.push({ ...r, url }); renderReceiptGrid(); }
    catch { if (ed === mine) { ed.existing.push({ ...r, url: '' }); renderReceiptGrid(); } }
  }
}
function closeEditor() {
  if (!ed) return;
  ed.added.forEach(r => URL.revokeObjectURL(r.url));
  ed = null;
  hideSuggest();
  $('#sheet').hidden = true;
  document.body.classList.remove('noscroll');
}
function renderStatusBanner() {
  const e = ed.e, b = $('#statusBanner');
  let html = '', cls = '';
  const who = e.review?.byName || 'your accountant';
  const changed = e.review?.changed?.length ? ` Changed by accountant: ${e.review.changed.join(', ')}.` : '';
  if (ed.mode === 'own') {
    if (e.status === 'submitted') html = `📨 With your accountant for review${e.submittedAt ? ' since ' + shortDate(e.submittedAt) : ''}. It counts toward your totals after it's approved.`;
    else if (e.status === 'approved') html = `✅ Approved by ${esc(who)}${e.review?.at ? ' on ' + shortDate(e.review.at) : ''}.${esc(changed)}${e.review?.note ? `<span class="note">“${esc(e.review.note)}”</span>` : ''} Editing it sends it back for review.`;
    else if (e.status === 'rejected') { cls = 'rejected'; html = `↩️ Sent back by ${esc(who)}.${e.review?.note ? `<span class="note">“${esc(e.review.note)}”</span>` : ''} Fix it, then resubmit.`; }
    else if (changed) html = esc(changed.trim());
  } else {
    if (e.status === 'submitted') html = `Sent for review${e.submittedAt ? ' on ' + shortDate(e.submittedAt) : ''}. Check it, edit if needed, then approve or send it back with a note.`;
    else if (e.status === 'approved') html = `✅ You approved this${e.review?.at ? ' on ' + shortDate(e.review.at) : ''}.`;
    else if (e.status === 'rejected') { cls = 'rejected'; html = 'Sent back to the client. Waiting for them to fix and resubmit.'; }
    else html = 'Your client added this directly (not sent for review). You can still correct it.';
  }
  b.className = 'status-banner ' + cls;
  b.innerHTML = html; b.hidden = !html;
}
function actionBtn(action, label, sub, cls = '') {
  return `<button type="button" class="btn ${cls}" data-action="${action}">${label}${sub ? `<small>${sub}</small>` : ''}</button>`;
}
function renderEditorActions() {
  const e = ed.e, deduction = curType !== 'income';
  let html = '';
  if (ed.mode === 'review') {
    if (e.status !== 'approved') html += actionBtn('approve', '✓ Approve', 'Saves any edits and adds it to their totals', 'primary');
    if (e.status !== 'rejected') html += actionBtn('reject', '↩ Send back to client', 'Add a note saying what to fix');
    html += actionBtn('save', 'Save changes only', '', 'ghost');
  } else if (ed.isNew) {
    html += actionBtn('add', deduction ? 'Add to my books' : 'Save', deduction ? 'Counts toward your totals now' : '', 'primary');
    if (deduction) html += actionBtn('submit', 'Send to accountant', 'Counts after they approve it', 'blue');
  } else if (e.status === 'rejected') {
    html += actionBtn('submit', 'Resubmit to accountant', '', 'blue');
    html += actionBtn('save', 'Save without resubmitting', '', 'ghost');
  } else if (e.status === 'submitted') {
    html += actionBtn('save', 'Save changes', 'Stays with your accountant', 'primary');
    html += actionBtn('add', 'Take back & add to my books', 'Skip the review', 'ghost');
  } else {
    html += actionBtn('save', 'Save changes', e.status === 'approved' ? 'Goes back to your accountant if changed' : '', 'primary');
    if (deduction && e.status !== 'approved') html += actionBtn('submit', 'Send to accountant for review', '', 'blue');
  }
  $('#editorActions').innerHTML = html;
}
function setType(t, category) {
  curType = t;
  $$('#seg button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  const trip = t === 'trip';
  $('#amtPrefix').hidden = trip;
  $('#amtSuffix').hidden = !trip;
  $('#eAmount').placeholder = trip ? '0' : '0.00';
  $('#tripFields').hidden = !trip;
  $('#milesHint').hidden = !trip;
  $('#catFields').hidden = t !== 'expense';
  $('#incomeFields').hidden = t !== 'income';
  $('#vendorLabel').hidden = t !== 'expense';
  const ex = t === 'expense', q = s => ` <span class="q">(${s})</span>`;
  $('#amountLabel').hidden = trip;
  $('#amountLabel').innerHTML = 'Amount' + (ex ? q('how much did you spend?') : q('how much did you get paid?'));
  $('#dateLabel').innerHTML = 'Date' + (ex ? q('when did you spend it?') : '');
  $('#catLabel').innerHTML = 'Category' + (ex ? q('what did you spend it on?') : '');
  $('#notesLabel').innerHTML = trip ? 'Trip purpose' : 'Notes' + (ex ? q('anything else we should know?') : '');
  $('#receiptsWrap').hidden = !ex;
  if (trip && ed?.isNew && ed.mode === 'own' && !$('#eFrom').value && homeAddr()) $('#eFrom').value = homeAddr();
  if (trip) renderHomeChips();
  $('#eNotes').placeholder = trip ? 'e.g. Headlining at the Laugh Factory' : t === 'income' ? 'Which show, invoice #…' : 'Business purpose, who attended…';
  if (!trip) fillCategorySelect(t, category);
  if (ed) renderEditorActions();
  updateTripCalc();
}
function fillCategorySelect(t, category) {
  const cats = t === 'income' ? INCOME_CATS : EXPENSE_CATS;
  const stars = t === 'expense' ? starred().filter(c => cats.includes(c)) : [];
  const rest = cats.filter(c => !stars.includes(c));
  const extra = category && !cats.includes(category) ? [category] : [];
  const opts = list => list.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  $('#eCategory').innerHTML = stars.length
    ? `<optgroup label="★ Starred">${opts(stars)}</optgroup><optgroup label="All categories">${opts([...extra, ...rest])}</optgroup>`
    : opts([...extra, ...cats]);
  $('#eCategory').value = category || stars[0] || topCats(t)[0] || cats[0];
  renderStarChips();
}
function topCats(t) {
  const c = {};
  for (const e of entries) if (e.type === t) c[e.category] = (c[e.category] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k]) => k).slice(0, 5);
}
function renderStarChips() {
  const list = curType === 'expense' && starred().length ? starred() : topCats(curType);
  const val = $('#eCategory').value;
  $('#starCats').innerHTML = list.map(c => `<button type="button" class="chip ${c === val ? 'on' : ''}" data-cat="${esc(c)}">${curType === 'expense' && starred().includes(c) ? '★ ' : ''}${esc(c)}</button>`).join('');
}
function renderEditorTags() {
  const all = [...new Set([...tagsList(), ...ed.tags])];
  $('#eTags').innerHTML = all.map(t => `<button type="button" class="chip ${ed.tags.has(t) ? 'on' : ''}" data-tag="${esc(t)}">#${esc(t)}</button>`).join('')
    + (ed.mode === 'own' ? `<button type="button" class="chip add" id="btnNewTag">+ New tag</button>` : '')
    + (!all.length && ed.mode === 'review' ? '<span class="muted small">No tags</span>' : '');
}
async function createTag(name) {
  name = name.trim().replace(/^#/, '');
  if (!name) return null;
  const existing = tagsList().find(t => lc(t) === lc(name));
  if (existing) return existing;
  const tags = [...tagsList(), name].sort((a, b) => a.localeCompare(b));
  ledger = { ...ledger, tags };
  cloud.saveProfile(me.uid, { tags }).catch(err => toast(errMsg(err)));
  return name;
}

// trips
function setTripKind(round) {
  if (ed) ed.roundTrip = round;
  $$('#tripKind button').forEach(b => b.classList.toggle('on', (b.dataset.k === 'round') === round));
  if (ed?.legMiles) $('#eAmount').value = Math.round(ed.legMiles * (round ? 2 : 1) * 10) / 10;
  updateTripCalc();
}
function updateTripCalc(msg) {
  if (curType !== 'trip') return;
  if (msg) { $('#tripCalc').textContent = msg; return; }
  const miles = num($('#eAmount').value);
  const rate = rateFor($('#eDate').value || today());
  if (!(miles > 0)) { $('#tripCalc').textContent = maps?.enabled() ? 'Enter both addresses to calculate miles.' : `Enter miles driven. Rate: $${rate}/mile`; return; }
  const leg = ed?.legMiles;
  const how = leg && Math.abs(leg * (ed.roundTrip ? 2 : 1) - miles) < 0.05
    ? `${leg} mi each way × ${ed.roundTrip ? 2 : 1} = ${miles} mi` : `${miles} mi`;
  $('#tripCalc').textContent = `${how} × $${rate}/mi = ${fmt(tripAmount(miles, rate))}`;
}
let routeSeq = 0;
async function calcRoute() {
  const from = $('#eFrom').value.trim(), to = $('#eTo').value.trim();
  if (!from || !to || !ed) return;
  const key = from + '|' + to;
  const cache = ed.routeCache ||= {};
  const fresh = !cache[key];
  const p = cache[key] ||= maps.drivingMiles(from, to);
  const seq = ++routeSeq;
  if (fresh) updateTripCalc('Finding the driving route…');
  try {
    const leg = await p;
    if (seq !== routeSeq || !ed) return;
    if (ed.legMiles === leg && num($('#eAmount').value) > 0) return;   // unchanged: keep any miles typed by hand
    ed.legMiles = leg;
    setTripKind(ed.roundTrip);
  } catch (err) {
    delete cache[key];
    if (seq !== routeSeq || !ed) return;
    ed.legMiles = null;
    updateTripCalc(`${err.message}. Type the miles instead.`);
  }
}
// address suggestions
let sugFor = null, sugItems = [];
function recentAddresses() {
  const seen = new Map();
  for (const e of sorted(entries)) for (const a of [e.fromAddr, e.toAddr]) if (a && !seen.has(lc(a))) seen.set(lc(a), a);
  return [...seen.values()];
}
// Saved home address: 🏠 buttons under each trip address.
const homeAddr = () => (L().homeAddr || '').trim();
function renderHomeChips() {
  const home = homeAddr();
  for (const [which, input, box] of [['from', '#eFrom', '#homeFrom'], ['to', '#eTo', '#homeTo']]) {
    const v = $(input).value.trim();
    $(box).innerHTML = home
      ? (lc(v) === lc(home) ? '' : `<button type="button" class="chip" data-home-use="${which}">🏠 Home</button>`)
      : (v && role === 'freelancer' ? `<button type="button" class="chip" data-home-save="${which}">🏠 Save as my home</button>` : '');
  }
}
function hideSuggest() { $('#sugFrom').hidden = true; $('#sugTo').hidden = true; sugFor = null; }
const fetchSuggest = debounce(async (input, which) => {
  const q = input.value.trim();
  const home = homeAddr();
  const recent = [...(home ? [home] : []), ...recentAddresses().filter(a => lc(a) !== lc(home))].filter(a => !q || lc(a).includes(lc(q))).slice(0, 3);
  let remote = [];
  if (q.length >= 3) { try { remote = await maps.suggest(q); } catch (err) { console.warn(err); } }
  if (sugFor !== which) return;
  sugItems = [...recent.map(a => ({ a, recent: true })), ...remote.filter(a => !recent.some(r => lc(r) === lc(a))).map(a => ({ a }))].slice(0, 6);
  const ul = which === 'from' ? $('#sugFrom') : $('#sugTo');
  ul.innerHTML = sugItems.map((s, i) => `<li data-i="${i}">${esc(s.a)}${s.recent ? `<small>${lc(s.a) === lc(home) ? '🏠 Home' : 'Recent'}</small>` : ''}</li>`).join('');
  ul.hidden = !sugItems.length;
}, 250);

function renderReceiptGrid() {
  const all = [...ed.existing, ...ed.added];
  $('#receiptGrid').innerHTML = all.map(r => `<div class="thumb" data-rid="${r.id}">
      ${r.type === 'application/pdf' ? 'PDF' : r.url ? `<img src="${r.url}" alt="Receipt">` : '…'}
      ${ed.mode === 'own' ? `<button type="button" class="x" data-remove="${r.id}" aria-label="Remove">×</button>` : ''}</div>`).join('');
}
async function compressImage(file) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}
async function addFiles(files) {
  const mine = ed;
  const job = (async () => {
  for (const f of files) {
    const blob = await compressImage(f);
    if (ed !== mine) return;
    ed.added.push({ id: uid(), blob, name: f.name || 'receipt.jpg', type: blob.type || f.type || 'image/jpeg', url: URL.createObjectURL(blob) });
  }
  if (ed === mine) renderReceiptGrid();
  })();
  ed.adding = Promise.all([ed.adding, job]);
  return job;
}

const REVIEW_FIELDS = { amount: 'amount', category: 'category', date: 'date', vendor: 'vendor', client: 'from', via: 'via', notes: 'notes', miles: 'miles', fromAddr: 'start address', toAddr: 'end address', roundTrip: 'trip type' };
function collectEntry() {
  const e = structuredClone(ed.e);
  const raw = num($('#eAmount').value);
  if (!(raw > 0)) { toast(curType === 'trip' ? 'Enter the miles, or both addresses' : 'Enter an amount'); $('#eAmount').focus(); return null; }
  if (!$('#eDate').value) { toast('Pick a date'); return null; }
  e.type = curType;
  e.date = $('#eDate').value;
  e.notes = $('#eNotes').value.trim();
  e.tags = [...ed.tags];
  if (curType === 'income') { e.client = $('#eClient').value.trim(); e.via = $('#eVia').value; }
  else { delete e.client; delete e.project; delete e.via; }
  if (curType === 'trip') {
    e.miles = Math.round(raw * 10) / 10;
    e.rate = rateFor(e.date);
    e.amount = tripAmount(e.miles, e.rate);
    e.category = TRIP_CAT;
    e.fromAddr = $('#eFrom').value.trim();
    e.toAddr = $('#eTo').value.trim();
    e.roundTrip = ed.roundTrip;
    e.legMiles = ed.legMiles || null;
    delete e.vendor;
  } else {
    e.amount = Math.round(raw * 100);
    e.category = $('#eCategory').value;
    if (curType === 'expense') e.vendor = $('#eVendor').value.trim(); else delete e.vendor;
    for (const k of ['miles', 'rate', 'fromAddr', 'toAddr', 'roundTrip', 'legMiles']) delete e[k];
  }
  return e;
}
const changedFields = (a, b) => Object.keys(REVIEW_FIELDS).filter(k => JSON.stringify(a?.[k] ?? '') !== JSON.stringify(b?.[k] ?? ''))
  .concat(JSON.stringify([...(a?.tags || [])].sort()) !== JSON.stringify([...(b?.tags || [])].sort()) ? ['tags'] : []);

async function commitEntry(action) {
  if (ed?.adding) await ed.adding;
  if (curType === 'trip' && !(num($('#eAmount').value) > 0) && $('#eFrom').value.trim() && $('#eTo').value.trim()) await calcRoute();
  const e = collectEntry();
  if (!e) return;
  const prev = ed.orig;
  const now = Date.now();
  if (action === 'submit' && !(profile.accountantIds || []).length) {
    toast('Link your accountant first: Settings → My accountant', 3500);
    return;
  }
  if (ed.mode === 'review') {
    const note = $('#eReviewNote').value.trim();
    if (action === 'reject' && !note) { toast('Add a note so your client knows what to fix'); $('#eReviewNote').focus(); return; }
    const diff = changedFields(prev, e).map(k => REVIEW_FIELDS[k] || k);
    const changed = [...new Set([...(prev.review?.changed || []), ...diff])];
    e.review = { ...(prev.review || {}), by: me.uid, byName: profile.name || 'Your accountant', at: now, note, changed };
    if (action === 'approve') e.status = 'approved';
    if (action === 'reject') e.status = 'rejected';
  } else {
    if (action === 'add') e.status = 'final';
    if (action === 'submit') { e.status = 'submitted'; e.submittedAt = now; }
    if (action === 'save' && prev?.status === 'approved' && (changedFields(prev, e).length || ed.added.length || ed.removed.length)) {
      e.status = 'submitted'; e.submittedAt = now;
    }
  }
  // receipts (own entries only)
  if (ed.added.length) {
    const btns = $$('#editorActions button'); btns.forEach(b => { b.disabled = true; });
    toast(`Uploading ${ed.added.length} receipt${ed.added.length > 1 ? 's' : ''}…`, 10000);
    try {
      const uploaded = [];
      for (const r of ed.added) uploaded.push(await cloud.uploadReceipt(ledgerId, e.id, r.blob, r.type, r.name));
      e.receipts = [...ed.existing.map(({ url, ...r }) => r), ...uploaded];
    } catch (err) {
      btns.forEach(b => { b.disabled = false; });
      toast('Couldn\'t upload the receipt. Check your connection and try again, or remove the photo to save without it.', 5000);
      return;
    }
  } else e.receipts = ed.existing.map(({ url, ...r }) => r);
  for (const r of ed.removed) cloud.deleteReceipt(r.path);
  e.createdAt ||= now;
  e.updatedAt = now;
  e.updatedBy = me.uid;
  cloud.putEntry(ledgerId, e).catch(err => toast('Not saved: ' + errMsg(err), 5000));
  if (ed.inboxId) { const iid = ed.inboxId; inbox = inbox.filter(x => x.id !== iid); cloud.deleteInboxItem(me.uid, iid).catch(err => console.warn(err)); }
  const i = entries.findIndex(x => x.id === e.id);
  if (i >= 0) entries[i] = e; else entries.push(e);
  lastType = e.type;
  const keep = ed.mode === 'own' && ed.isNew && $('#keepAdding').checked;
  const preset = { type: e.type, date: e.date };
  closeEditor();
  render();
  toast({ add: 'Added to your books', submit: 'Sent to your accountant', approve: 'Approved ✓', reject: 'Sent back to client', save: 'Saved' }[action]
    + (e.status === 'submitted' && action === 'save' && prev?.status === 'approved' ? '. Back with your accountant for review.' : ''));
  if (keep) openEditor(null, preset);
}
async function deleteEntry() {
  if (!confirm('Delete this entry and its receipts?')) return;
  const e = ed.e;
  for (const r of e.receipts || []) cloud.deleteReceipt(r.path);
  cloud.removeEntry(ledgerId, e.id).catch(err => toast(errMsg(err)));
  entries = entries.filter(x => x.id !== e.id);
  closeEditor(); render(); toast('Deleted');
}

// ---------- REPORT ----------
function periodRange(p) {
  const n = new Date(), y = n.getFullYear(), m = n.getMonth(), q = Math.floor(m / 3);
  switch (p) {
    case 'ytd': return [`${y}-01-01`, `${y}-12-31`];
    case 'lastyear': return [`${y - 1}-01-01`, `${y - 1}-12-31`];
    case 'thisq': return [ymd(new Date(y, q * 3, 1)), ymd(new Date(y, q * 3 + 3, 0))];
    case 'lastq': return [ymd(new Date(y, q * 3 - 3, 1)), ymd(new Date(y, q * 3, 0))];
    case 'thismonth': return [ymd(new Date(y, m, 1)), ymd(new Date(y, m + 1, 0))];
    case 'lastmonth': return [ymd(new Date(y, m - 1, 1)), ymd(new Date(y, m, 0))];
    case 'custom': return [$('#fFrom').value || '0000-01-01', $('#fTo').value || '9999-12-31'];
    default: return ['0000-01-01', '9999-12-31'];
  }
}
function periodLabel() {
  const [a, b] = periodRange($('#fPeriod').value);
  if (a.startsWith('0000') && b.startsWith('9999')) return 'All dates';
  return `${a.startsWith('0000') ? 'Start' : prettyDate(a)} – ${b.startsWith('9999') ? 'today' : prettyDate(b)}`;
}
function fillSelect(sel, values, allLabel, labelFn = v => v) {
  const cur = sel.value;
  sel.innerHTML = `<option value="">${allLabel}</option>` + values.map(v => `<option value="${esc(v)}">${esc(labelFn(v))}</option>`).join('');
  if (cur && !values.includes(cur)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(cur)}">${esc(labelFn(cur))}</option>`);
  sel.value = cur;
}
const FILTER_IDS = [['type', '#fType'], ['client', '#fClient'], ['via', '#fVia'], ['category', '#fCategory'], ['tag', '#fTag'], ['group', '#fGroup']];
function currentFilters() {
  const [from, to] = periodRange($('#fPeriod').value);
  const f = { from, to };
  for (const [k, id] of FILTER_IDS) f[k] = $(id).value;
  return f;
}
function inFilter(e, f) {
  return e.date >= f.from && e.date <= f.to &&
    (!f.type || e.type === f.type || (f.type === 'spend' && e.type !== 'income')) &&
    (!f.client || lc(e.client).includes(lc(f.client))) &&
    (!f.via || lc(e.via) === lc(f.via)) &&
    (!f.category || lc(e.category).includes(lc(f.category))) &&
    (!f.tag || (e.tags || []).some(t => lc(t) === lc(f.tag)));
}
const filtered = (f = currentFilters()) => sorted(entries).filter(e => counts(e) && inFilter(e, f)).reverse();
const pendingInFilter = (f = currentFilters()) => entries.filter(e => !counts(e) && inFilter(e, f));
const GROUP_KEY = {
  category: e => [e.category || 'Uncategorized'],
  tag: e => (e.tags?.length ? e.tags.map(t => '#' + t) : ['(no tag)']),
  client: e => [e.type === 'income' ? (e.client || '(no name)') : '(expenses)'],
  via: e => [e.type === 'income' ? (e.via || '(not set)') : '(expenses)'],
  month: e => [e.date.slice(0, 7)],
  vendor: e => [e.type === 'income' ? (e.client || '(no name)') : e.type === 'trip' ? 'Mileage' : (e.vendor || '(no vendor)')],
};
function groupRows(list, group) {
  const m = new Map();
  for (const e of list) for (const k of GROUP_KEY[group](e)) {
    const g = m.get(k) || { key: k, inc: 0, exp: 0, n: 0 };
    if (e.type === 'income') g.inc += e.amount; else g.exp += e.amount;
    g.n++; m.set(k, g);
  }
  const rows = [...m.values()];
  if (group === 'month') rows.sort((a, b) => a.key.localeCompare(b.key)).forEach(r => { r.label = monthLabel(r.key); });
  else rows.sort((a, b) => (b.inc + b.exp) - (a.inc + a.exp));
  rows.forEach(r => { r.label ||= r.key; });
  return rows;
}
function groupTableHtml(list, group, forPrint) {
  const cls = forPrint ? '' : ' class="grp"';
  const n = forPrint ? ' class="n"' : '';
  if (group === 'category') {
    const section = (title, items) => {
      if (!items.length) return '';
      const rows = groupRows(items, 'category');
      const total = rows.reduce((s, r) => s + r.inc + r.exp, 0);
      return `<table${cls}><thead><tr><th>${title}</th><th${n}>#</th><th${n}>Amount</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td>${esc(r.label)}</td><td${n}>${r.n}</td><td${n}>${fmt(r.inc + r.exp)}</td></tr>`).join('')}
        </tbody><tfoot><tr><td>Total ${title.toLowerCase()}</td><td></td><td${n}>${fmt(total)}</td></tr></tfoot></table>`;
    };
    return section('Income', list.filter(e => e.type === 'income')) + (forPrint ? '<br>' : '<div style="height:12px"></div>') +
      section('Expenses', list.filter(e => e.type !== 'income'));
  }
  const rows = groupRows(list, group);
  const t = totals(list);
  const label = { tag: 'Tag', client: 'From', via: 'Via', month: 'Month', vendor: 'Vendor / payer' }[group];
  const multi = group === 'tag' && list.some(e => (e.tags || []).length > 1);
  return `<table${cls}><thead><tr><th>${label}</th><th${n}>Income</th><th${n}>Expenses</th><th${n}>Net</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(r.label)}</td><td${n}>${r.inc ? fmt(r.inc) : '–'}</td><td${n}>${r.exp ? fmt(r.exp) : '–'}</td><td${n}>${fmt(r.inc - r.exp)}</td></tr>`).join('')}
    </tbody><tfoot><tr><td>Total</td><td${n}>${fmt(t.inc)}</td><td${n}>${fmt(t.exp + t.mile)}</td><td${n}>${fmt(t.net)}</td></tr></tfoot></table>
    ${multi ? `<p class="${forPrint ? 'note' : 'muted small'}">Entries with several tags appear under each tag. The total counts them once.</p>` : ''}`;
}
function filterSummary(f) {
  const parts = [];
  if (f.type) parts.push(f.type === 'spend' ? 'Expenses & mileage' : TYPE_LABEL[f.type] + ' only');
  if (f.tag) parts.push('Tag: #' + f.tag);
  if (f.client) parts.push('From: ' + f.client);
  if (f.via) parts.push('Via: ' + f.via);
  if (f.category) parts.push('Category: ' + f.category);
  return parts.join(' · ');
}
function renderReport() {
  $('#pasteCard').hidden = role === 'accountant';
  const inc = entries.filter(e => e.type === 'income');
  fillSelect($('#fClient'), uniq('client', inc), 'Anyone');
  fillSelect($('#fVia'), VIA.filter(v => inc.some(e => e.via === v)), 'Any way');
  fillSelect($('#fCategory'), uniq('category'), 'All categories');
  fillSelect($('#fTag'), [...new Set([...tagsList(), ...entries.flatMap(e => e.tags || [])])].sort(), 'All tags', t => '#' + t);
  $('#customDates').hidden = $('#fPeriod').value !== 'custom';
  if (role === 'accountant' && !ledgerId) { $('#reportOut').innerHTML = `<div class="card empty">No client selected.</div>`; return; }
  const f = currentFilters();
  const list = filtered(f);
  const pend = pendingInFilter(f);
  const t = totals(list);
  const receipts = list.reduce((s, e) => s + (e.receipts?.length || 0), 0);
  const fs = filterSummary(f);
  const pendNote = pend.length ? `<p class="muted small">Not included: ${pend.length} item${pend.length > 1 ? 's' : ''} (${fmt(pend.reduce((s, e) => s + e.amount, 0))}) waiting for review or sent back.</p>` : '';
  if (!list.length) { $('#reportOut').innerHTML = `<div class="card empty">No entries match these filters.${pendNote}</div>`; return; }
  $('#reportOut').innerHTML = `
    <div class="card">
      <div class="rep-meta">${role === 'accountant' ? esc(L().name || '') + ' · ' : ''}${esc(periodLabel())}${fs ? ' · ' + esc(fs) : ''} · ${list.length} entries · ${receipts} receipt${receipts === 1 ? '' : 's'}</div>
      <div class="rep-stats">
        <div><span>Income</span><strong style="color:var(--income)">${fmt(t.inc)}</strong></div>
        <div><span>Expenses</span><strong style="color:var(--expense)">${fmt(t.exp)}</strong></div>
        <div><span>Mileage (${t.miles} mi)</span><strong style="color:var(--trip)">${fmt(t.mile)}</strong></div>
        <div><span>Net</span><strong>${fmt(t.net)}</strong></div>
      </div>
      ${pendNote}
    </div>
    <div class="card">${groupTableHtml(list, f.group, false)}</div>
    <details class="card txns"><summary>All ${list.length} entries</summary><ul class="entry-list" style="margin-top:10px">${[...list].reverse().map(entryRow).join('')}</ul></details>`;
}
function csvCell(v) { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function buildCsv(list) {
  const head = ['Date', 'Type', 'Category', 'Amount', 'Vendor', 'From', 'Via', 'Tags', 'Status', 'Miles', 'Trip type', 'Start address', 'End address', 'Mileage rate', 'Notes', 'Receipts attached', 'Accountant note'];
  const rows = list.map(e => [e.date, TYPE_LABEL[e.type], e.category, (e.type === 'income' ? '' : '-') + (e.amount / 100).toFixed(2),
    e.vendor, e.client, e.via, (e.tags || []).join('; '), e.type === 'income' ? '' : (STATUS_LABEL[e.status] || 'Added directly'),
    e.miles ?? '', e.type === 'trip' ? (e.roundTrip ? 'Round trip' : 'One way') : '', e.fromAddr, e.toAddr, e.rate ?? '', e.notes, e.receipts?.length || 0, e.review?.note]);
  return '﻿' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
}
function fileBase(suffix = 'report') {
  const who = (L().biz || L().name || 'freelance').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  const [a, b] = periodRange($('#fPeriod').value);
  const span = a.startsWith('0000') ? 'all' : `${a}_to_${b.startsWith('9999') ? today() : b}`;
  return `${who}-${suffix}-${span}`;
}
function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function shareOrDownload(blob, name, title) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return; }
    catch (err) { if (err.name === 'AbortError') return; }
  }
  downloadBlob(blob, name);
  toast('Downloaded ' + name);
}
async function shareCsv() {
  const list = filtered();
  if (!list.length) return toast('Nothing to export');
  await shareOrDownload(new Blob([buildCsv(list)], { type: 'text/csv' }), fileBase() + '.csv', 'Income & expense report');
}
async function printReport() {
  const f = currentFilters();
  const list = filtered(f);
  if (!list.length) return toast('Nothing to print');
  const t = totals(list);
  let receiptHtml = '';
  if ($('#fReceipts').checked) {
    toast('Preparing receipts…');
    const blocks = [];
    for (const e of list) {
      for (const [i, r] of (e.receipts || []).entries()) {
        const cap = `${prettyDate(e.date)} · ${esc(e.vendor || e.client || e.category)} · ${fmt(e.amount)}${e.receipts.length > 1 ? ` (${i + 1}/${e.receipts.length})` : ''}`;
        let url = ''; try { url = await cloud.receiptUrl(r.path); } catch {}
        if (r.type === 'application/pdf' || !url) { blocks.push(`<div class="rcpt"><strong>${cap}</strong><div class="meta">${url ? `PDF receipt: ${esc(r.name)} (attached separately)` : 'Receipt could not be loaded (offline?)'}</div></div>`); continue; }
        blocks.push(`<div class="rcpt"><strong>${cap}</strong><img src="${url}" alt=""></div>`);
      }
    }
    if (blocks.length) receiptHtml = `<h2 style="break-before:page">Receipts</h2>${blocks.join('')}`;
  }
  const fs = filterSummary(f);
  const trips = list.filter(e => e.type === 'trip');
  const pend = pendingInFilter(f);
  $('#print').innerHTML = `
    <h1>${esc(L().biz || L().name || 'Income & Expense Report')}</h1>
    <div class="meta">${L().biz && L().name ? esc(L().name) + ' · ' : ''}${esc(periodLabel())}${fs ? ' · ' + esc(fs) : ''} · Prepared ${prettyDate(today())}${role === 'accountant' ? ' by ' + esc(profile.name || '') : ''}</div>
    <div class="sum">
      <div><span>Income</span><strong>${fmt(t.inc)}</strong></div>
      <div><span>Expenses</span><strong>${fmt(t.exp)}</strong></div>
      <div><span>Mileage (${t.miles} mi)</span><strong>${fmt(t.mile)}</strong></div>
      <div><span>Net profit</span><strong>${fmt(t.net)}</strong></div>
    </div>
    ${pend.length ? `<div class="meta">Not included: ${pend.length} item(s) totaling ${fmt(pend.reduce((s, e) => s + e.amount, 0))} awaiting accountant review.</div>` : ''}
    <h2>Summary by ${esc($('#fGroup').selectedOptions[0].text.toLowerCase())}</h2>
    ${groupTableHtml(list, f.group, true)}
    ${trips.length ? `<h2>Mileage log</h2><table><thead><tr><th>Date</th><th>Purpose</th><th>Route</th><th class="n">Miles</th><th class="n">Rate</th><th class="n">Deduction</th></tr></thead><tbody>
      ${trips.map(e => `<tr><td>${e.date}</td><td>${esc(e.notes)}</td><td>${esc([e.fromAddr, e.toAddr].filter(Boolean).join(' → '))}${e.roundTrip ? ' (round trip)' : ''}</td><td class="n">${e.miles}</td><td class="n">$${e.rate}</td><td class="n">${fmt(e.amount)}</td></tr>`).join('')}
      </tbody><tfoot><tr><td colspan="3">Total</td><td class="n">${t.miles}</td><td></td><td class="n">${fmt(t.mile)}</td></tr></tfoot></table>` : ''}
    <h2>All transactions</h2>
    <table><thead><tr><th>Date</th><th>Type</th><th>Category</th><th>Vendor / client</th><th>Tags</th><th>Notes</th><th class="n">Amount</th><th class="n">📎</th></tr></thead><tbody>
      ${list.map(e => `<tr><td>${e.date}</td><td>${TYPE_LABEL[e.type]}${e.status === 'approved' ? ' ✓' : ''}</td><td>${esc(e.category)}</td><td>${esc(e.type === 'income' ? [e.client, e.via].filter(Boolean).join(' · ') : e.vendor)}</td><td>${esc((e.tags || []).map(x => '#' + x).join(' '))}</td><td>${esc(e.notes)}</td><td class="n">${e.type === 'income' ? '' : '−'}${fmt(e.amount)}</td><td class="n">${e.receipts?.length || ''}</td></tr>`).join('')}
    </tbody></table>
    ${receiptHtml}
    <p class="note">Generated by The Comedian's Calculator. ✓ = approved by accountant. Mileage uses the IRS standard rate in effect on each trip's date.</p>`;
  await Promise.all($$('#print img').map(i => i.decode().catch(() => {})));
  const prevTitle = document.title;
  document.title = fileBase();
  window.print();
  setTimeout(() => { document.title = prevTitle; }, 1500);
}
function reportParams() {
  const p = new URLSearchParams();
  const period = $('#fPeriod').value;
  p.set('period', period);
  if (period === 'custom') { if ($('#fFrom').value) p.set('from', $('#fFrom').value); if ($('#fTo').value) p.set('to', $('#fTo').value); }
  for (const [k, id] of FILTER_IDS) if ($(id).value) p.set(k, $(id).value);
  return p;
}
async function copyText(text, msg = 'Link copied') {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { prompt('Copy this:', text); }
}
const appUrl = () => location.href.split('#')[0].split('?')[0].replace(/(request|index)\.html$/, '');
function applyRequest(qs, fromLink) {
  const p = new URLSearchParams(qs);
  if (![...p.keys()].length) return false;
  show('report');
  const setSel = (id, v) => {
    const sel = $(id);
    if (v && ![...sel.options].some(o => o.value === v)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(v)}">${esc(v)}</option>`);
    sel.value = v || '';
  };
  const period = p.get('period') || (p.get('from') || p.get('to') ? 'custom' : 'ytd');
  $('#fPeriod').value = [...$('#fPeriod').options].some(o => o.value === period) ? period : 'ytd';
  $('#fFrom').value = p.get('from') || '';
  $('#fTo').value = p.get('to') || '';
  $('#fType').value = ['income', 'expense', 'trip', 'spend'].includes(p.get('type')) ? p.get('type') : '';
  $('#fGroup').value = GROUP_KEY[p.get('group')] ? p.get('group') : 'category';
  for (const k of ['client', 'via', 'category', 'tag']) setSel('#f' + k[0].toUpperCase() + k.slice(1), p.get(k));
  if (fromLink) {
    const who = p.get('from_name'), note = p.get('note');
    $('#requestBanner').innerHTML = `<strong>📨 Report request${who ? ' from ' + esc(who) : ''}</strong>${note ? `“${esc(note)}”<br>` : ''}The filters below are filled in. Check the totals, then tap <b>PDF / Print</b> (save as PDF) or <b>Share CSV</b> to send it back.`;
    $('#requestBanner').hidden = false;
  }
  renderReport();
  return true;
}
// Overview tile → report for that year (income, expenses & mileage, or everything).
function openYearReport(type) {
  const y = $('#homeYear').value || String(new Date().getFullYear());
  const now = new Date().getFullYear();
  $('#fPeriod').value = +y === now ? 'ytd' : +y === now - 1 ? 'lastyear' : 'custom';
  $('#fFrom').value = `${y}-01-01`; $('#fTo').value = `${y}-12-31`;
  for (const id of ['#fClient', '#fVia', '#fCategory', '#fTag']) $(id).value = '';
  $('#fType').value = type; $('#fGroup').value = 'category';
  $('#requestBanner').hidden = true;
  show('report');
}
function handleHash() {
  if (!location.hash.startsWith('#report')) return;
  const qs = location.hash.split('?')[1] || '';
  history.replaceState(null, '', location.pathname + location.search);
  if (!role) { pendingHash = qs; return; }
  if (role !== 'freelancer') return;
  if (qs) applyRequest(qs, true); else show('report');
}

// ---------- SETTINGS ----------
function rateRange(list, i) {
  const next = list[i + 1];
  if (!next) return `${prettyDate(list[i].from)} onward`;
  const end = new Date(next.from + 'T00:00'); end.setDate(end.getDate() - 1);
  return `${prettyDate(list[i].from)} – ${prettyDate(ymd(end))}`;
}
function renderRates() {
  const list = [...mileRates()].sort((a, b) => a.from.localeCompare(b.from));
  if (role !== 'accountant') {
    const names = (profile.accountants || []).map(a => a.name).filter(Boolean);
    $('#rateSource').textContent = names.length ? `Set by your accountant (${names.join(', ')}).` : 'Standard IRS rates. Once you link an accountant, they set these.';
    $('#rateList').innerHTML = list.map((r, i) => `<div class="rate-row ro"><span>${rateRange(list, i)}</span><strong>$${r.rate.toFixed(3).replace(/0$/, '')}</strong></div>`).join('');
    return;
  }
  $('#rateSource').textContent = 'These rates apply to all your clients\' trips.';
  $('#rateList').innerHTML = list.map((r, i) => `<div class="rate-row">
      <span>${rateRange(list, i)}</span>
      <input type="date" value="${r.from}" aria-label="Starts on">
      <input type="number" inputmode="decimal" step="0.005" min="0" value="${r.rate}" aria-label="Rate per mile">
      <button type="button" data-del-rate aria-label="Remove rate" ${list.length < 2 ? 'disabled' : ''}>×</button>
    </div>`).join('');
}
async function saveRatesFromUi() {
  const rows = $$('#rateList .rate-row').map(row => { const [d, r] = $$('input', row); return { from: d.value, rate: num(r.value) }; });
  if (rows.some(r => !r.from || !(r.rate > 0))) return toast('Each rate needs a start date and an amount');
  if (new Set(rows.map(r => r.from)).size !== rows.length) return toast('Two rates can\'t start on the same date');
  applyRates(rows.sort((a, b) => a.from.localeCompare(b.from)));
}
// Accountant: save the rate schedule, copy it to every client, and recalculate the open client's trips.
function applyRates(mr, msg) {
  profile = { ...profile, mileRates: mr };
  cloud.saveProfile(me.uid, { mileRates: mr }).catch(err => toast(errMsg(err)));
  pushRatesToClients();
  const n = recalcTrips();
  renderRates();
  toast(msg || (n ? `Saved. ${n} trip${n === 1 ? '' : 's'} recalculated.` : 'Saved. Applies to all your clients.'));
}
function pushRatesToClients() {
  if (role !== 'accountant') return;
  for (const c of clients) if (!sameRates(c.mileRates, myRates())) {
    c.mileRates = myRates();
    cloud.saveProfile(c.uid, { mileRates: myRates() }).catch(err => console.warn('rates', c.uid, err));
  }
}
// Re-apply the rate schedule to the open books' trips. Returns how many changed.
function recalcTrips() {
  if (!ledgerId) return 0;
  let n = 0;
  for (const e of entries) {
    if (e.type !== 'trip') continue;
    const rate = rateFor(e.date), amount = tripAmount(e.miles, rate);
    if (e.rate !== rate || e.amount !== amount) { e.rate = rate; e.amount = amount; cloud.patchEntry(ledgerId, e.id, { rate, amount }).catch(() => {}); n++; }
  }
  return n;
}
function renderSettings() {
  $('#signedInAs').textContent = `Signed in as ${me.email} · ${role === 'accountant' ? 'Accountant' : 'Freelancer'}`;
  $('#sBizLabel').textContent = role === 'accountant' ? 'Firm name (optional)' : 'Business name (optional)';
  $$('[data-setting]').forEach(inp => { inp.value = profile[inp.dataset.setting] ?? (inp.dataset.setting === 'taxRate' ? 15 : ''); });
  renderStarSettings();
  renderRates();
  if (role === 'accountant') { $('#myCodeBox2').innerHTML = codeBoxHtml(); return; }
  renderEmailCard();
  renderMyInvites();
  const accts = profile.accountants || [];
  $('#acctList').innerHTML = accts.length
    ? accts.map(a => `<div class="pending-line"><span>👤 <strong>${esc(a.name || 'Accountant')}</strong></span><button class="btn small danger" data-unlink="${a.uid}">Remove</button></div>`).join('')
    : '<p class="muted small">No accountant linked yet.</p>';
  const tags = tagsList();
  $('#tagManage').innerHTML = tags.length ? tags.map(t => `<span class="chip">#${esc(t)}<button data-rename-tag="${esc(t)}" aria-label="Rename">✎</button><button data-del-tag="${esc(t)}" aria-label="Delete">×</button></span>`).join('') : '<span class="muted small">No tags yet.</span>';
  renderLegacyImport();
}
// Starred categories belong to a freelancer's books. Accountants can set them for each client.
function renderStarSettings() {
  const acct = role === 'accountant';
  if (acct) {
    $('#starClient').innerHTML = clients.map(c => `<option value="${c.uid}">${esc(c.name || 'Unnamed')}</option>`).join('');
    $('#starClient').value = ledgerId || '';
    $('#starTitle').textContent = 'Favorite categories by client';
    $('#starHelp').textContent = clients.length ? `Starred categories show first for ${L().name || 'this client'}, on their phone and yours.` : 'Add a client first.';
    if (!clients.length) { $('#starList').innerHTML = ''; return; }
  }
  const st = starred();
  $('#starList').innerHTML = EXPENSE_CATS.map(c => `<button type="button" class="star-row ${st.includes(c) ? 'on' : ''}" data-star="${esc(c)}"><span class="st">${st.includes(c) ? '★' : '☆'}</span>${esc(c)}</button>`).join('');
}
async function linkAccountant() {
  const code = $('#acctCode').value.trim();
  if (!code) return toast('Enter the code your accountant gave you');
  try {
    const found = await cloud.lookupAccountantCode(code);
    if (!found) return toast('No accountant found with that code');
    if (found.uid === me.uid) return toast('That\'s your own code');
    const ids = new Set(profile.accountantIds || []);
    if (ids.has(found.uid)) return toast('Already linked');
    ids.add(found.uid);
    const accountants = [...(profile.accountants || []), { uid: found.uid, name: found.name || 'Accountant' }];
    await cloud.saveProfile(me.uid, { accountantIds: [...ids], accountants });
    $('#acctCode').value = '';
    toast(`Linked to ${found.name || 'your accountant'}`);
  } catch (err) { toast(errMsg(err)); }
}
// ----- invites -----
const inviteHtml = inv => `<div class="nudge invite"><span>📨 <strong>${esc(inv.accountantName)}</strong> wants to be your accountant. They'd see and edit your entries and approve what you send.</span>
  <span class="actions"><button class="btn small primary" data-accept-inv="${esc(inv.id)}">Accept</button><button class="btn small" data-decline-inv="${esc(inv.id)}">Decline</button></span></div>`;
function renderMyInvites() { $('#myInvites').innerHTML = myInvites.map(inviteHtml).join(''); }
async function acceptInvite(id) {
  const inv = myInvites.find(x => x.id === id); if (!inv) return;
  const ids = new Set(profile.accountantIds || []);
  try {
    if (!ids.has(inv.accountantUid)) {
      ids.add(inv.accountantUid);
      await cloud.saveProfile(me.uid, { accountantIds: [...ids], accountants: [...(profile.accountants || []), { uid: inv.accountantUid, name: inv.accountantName }] });
    }
    await cloud.deleteInvite(id);
    toast(`Linked to ${inv.accountantName}`);
  } catch (err) { toast(errMsg(err)); }
}
async function declineInvite(id) {
  const inv = myInvites.find(x => x.id === id);
  if (!confirm(`Decline ${inv?.accountantName || 'this accountant'}'s request?`)) return;
  cloud.deleteInvite(id).catch(err => toast(errMsg(err)));
}
async function sendInvite() {
  const email = lc($('#inviteEmail').value);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('Enter your client\'s email address');
  if (email === lc(me.email)) return toast('That\'s your own email');
  if (clients.some(c => lc(c.email) === email)) return toast('They\'re already your client');
  if (sentInvites.some(i => i.email === email)) return toast('Already added. Waiting for them to accept.');
  try {
    await cloud.inviteClient(me.uid, profile.biz ? `${profile.name} (${profile.biz})` : profile.name, email);
    $('#inviteEmail').value = '';
    toast('Added. Ask them to open the app and tap Accept.', 3500);
  } catch (err) { toast(errMsg(err)); }
}
function renderInviteList() {
  const open = sentInvites.filter(i => !clients.some(c => lc(c.email) === i.email));
  $('#inviteList').innerHTML = open.length ? `<div class="muted small">Waiting to accept:</div>` + open.map(i =>
    `<div class="pending-line"><span>✉️ ${esc(i.email)}</span><button class="btn small" data-cancel-inv="${esc(i.id)}">Cancel</button></div>`).join('') : '';
}
async function unlinkAccountant(id) {
  const a = (profile.accountants || []).find(x => x.uid === id);
  if (!confirm(`Remove ${a?.name || 'this accountant'}? They will no longer see your entries.`)) return;
  await cloud.saveProfile(me.uid, { accountantIds: (profile.accountantIds || []).filter(x => x !== id), accountants: (profile.accountants || []).filter(x => x.uid !== id) })
    .catch(err => toast(errMsg(err)));
}
async function renameTag(oldName) {
  const nn = prompt('Rename tag', oldName)?.trim().replace(/^#/, '');
  if (!nn || nn === oldName) return;
  if (tagsList().some(t => lc(t) === lc(nn) && t !== oldName)) return toast('A tag with that name already exists');
  const tags = tagsList().map(t => (t === oldName ? nn : t)).sort((a, b) => a.localeCompare(b));
  cloud.saveProfile(me.uid, { tags }).catch(err => toast(errMsg(err)));
  for (const e of entries) if (e.tags?.includes(oldName)) cloud.patchEntry(me.uid, e.id, { tags: e.tags.map(t => (t === oldName ? nn : t)) }).catch(() => {});
  toast('Tag renamed');
}
async function deleteTag(name) {
  const used = entries.filter(e => e.tags?.includes(name)).length;
  if (!confirm(`Delete #${name}?${used ? ` It will be removed from ${used} entr${used === 1 ? 'y' : 'ies'}.` : ''}`)) return;
  cloud.saveProfile(me.uid, { tags: tagsList().filter(t => t !== name) }).catch(err => toast(errMsg(err)));
  for (const e of entries) if (e.tags?.includes(name)) cloud.patchEntry(me.uid, e.id, { tags: e.tags.filter(t => t !== name) }).catch(() => {});
}
function exportAll() {
  if (!entries.length) return toast('No entries yet');
  downloadBlob(new Blob([buildCsv(sorted(entries).reverse())], { type: 'text/csv' }), `ledger-all-entries-${today()}.csv`);
}
async function wipe() {
  if (!confirm('Permanently delete ALL your entries and receipts? This cannot be undone.')) return;
  if (prompt('Type DELETE to confirm') !== 'DELETE') return toast('Cancelled');
  for (const e of entries) { for (const r of e.receipts || []) cloud.deleteReceipt(r.path); cloud.removeEntry(me.uid, e.id).catch(() => {}); }
  entries = []; render(); toast('All entries deleted');
}

// Entries saved on this phone by the first (no-account) version of the app.
function openLegacyDb() {
  return new Promise(res => {
    if (!self.indexedDB) return res(null);
    let created = false;
    const r = indexedDB.open('freelance-ledger');
    r.onupgradeneeded = () => { created = true; r.transaction.abort(); };
    r.onsuccess = () => res(created ? null : r.result);
    r.onerror = () => res(null);
  });
}
const legacyAll = (d, store) => new Promise(res => { try { const q = d.transaction(store).objectStore(store).getAll(); q.onsuccess = () => res(q.result); q.onerror = () => res([]); } catch { res([]); } });
async function renderLegacyImport() {
  const box = $('#legacyImport');
  let done = false; try { done = localStorage.getItem('ledger-legacy-imported-' + me.uid) === '1'; } catch {}
  if (done || DEMO) { box.innerHTML = ''; return; }
  const d = await openLegacyDb();
  const n = d ? (await legacyAll(d, 'entries')).length : 0;
  d?.close();
  box.innerHTML = n ? `<div class="nudge">📱 ${n} entr${n === 1 ? 'y' : 'ies'} saved on this phone before accounts.<button class="btn small" id="btnLegacy">Import</button></div>` : '';
}
async function importLegacy() {
  const d = await openLegacyDb(); if (!d) return;
  const [old, receipts] = [await legacyAll(d, 'entries'), await legacyAll(d, 'receipts')];
  d.close();
  const byId = Object.fromEntries(receipts.map(r => [r.id, r]));
  toast(`Importing ${old.length} entries…`, 20000);
  const newTags = new Set(tagsList());
  try {
    for (const o of old) {
      const e = { ...o, status: 'final', tags: [], receipts: [] };
      delete e.receiptIds; delete e.odoStart; delete e.odoEnd;
      if (o.type !== 'income') {   // client/project moved to tags for expenses and trips
        for (const t of [o.client, o.project]) if (t) { e.tags.push(t); newTags.add(t); }
        delete e.client; delete e.project;
      }
      for (const rid of o.receiptIds || []) { const r = byId[rid]; if (r) e.receipts.push(await cloud.uploadReceipt(me.uid, e.id, r.blob, r.type, r.name)); }
      if (e.type === 'trip') { e.rate = rateFor(e.date); e.amount = tripAmount(e.miles, e.rate); }
      cloud.putEntry(me.uid, e).catch(() => {});
    }
    cloud.saveProfile(me.uid, { tags: [...newTags].sort() }).catch(() => {});
    try { localStorage.setItem('ledger-legacy-imported-' + me.uid, '1'); } catch {}
    toast(`Imported ${old.length} entries`);
    renderLegacyImport();
  } catch (err) { toast('Import stopped: ' + errMsg(err) + '. Try again when online.', 5000); }
}

// ---------- sign-in flow ----------
let signUpMode = false;
function setAuthMode(up) {
  signUpMode = up;
  $('#authTitle').textContent = up ? 'Create account' : 'Sign in';
  $('#authSubmit').textContent = up ? 'Create account' : 'Sign in';
  $('#authToggle').textContent = up ? 'Have an account? Sign in' : 'New here? Create an account';
  $('#authPass').autocomplete = up ? 'new-password' : 'current-password';
  $('#authError').hidden = true;
}
async function submitAuth(ev) {
  ev.preventDefault();
  const email = $('#authEmail').value.trim(), pass = $('#authPass').value;
  if (!email || !pass) { $('#authError').textContent = 'Enter your email and password.'; $('#authError').hidden = false; return; }
  $('#authSubmit').disabled = true;
  try { await (signUpMode ? cloud.signUp(email, pass) : cloud.signIn(email, pass)); }
  catch (err) { $('#authError').textContent = errMsg(err); $('#authError').hidden = false; }
  finally { $('#authSubmit').disabled = false; }
}
async function submitRole(ev) {
  ev.preventDefault();
  const r = $('input[name=role]:checked', $('#roleForm')).value;
  const name = $('#roleName').value.trim();
  if (!name) return toast('Enter your name');
  const data = { role: r, name, biz: $('#roleBiz').value.trim(), email: me.email, createdAt: Date.now() };
  if (r === 'freelancer') Object.assign(data, { taxRate: 15, tags: [], starredCats: [], accountantIds: [], accountants: [] });
  if (r === 'accountant') { data.mileRates = DEFAULT_MILE_RATES; try { data.code = await cloud.claimAccountantCode(me.uid, name); } catch (err) { return toast(errMsg(err)); } }
  await cloud.saveProfile(me.uid, data).catch(err => toast(errMsg(err)));
}
function teardown() {
  for (const k of Object.keys(unsubs)) { try { unsubs[k]?.(); } catch {} delete unsubs[k]; }
  closeEditor();
  me = profile = role = ledgerId = ledger = null;
  entries = []; clients = []; sentInvites = []; myInvites = []; inbox = []; inboxOpen = '';
  document.body.classList.remove('role-freelancer', 'role-accountant');
}
function startRole(r) {
  role = r;
  document.body.classList.add('role-' + r);
  buildTabbar();
  showGate('app');
  if (r === 'freelancer') {
    ledgerId = me.uid; ledger = profile;
    let first = true;
    unsubs.myInv = cloud.watchMyInvites(lc(me.email), (list, err) => { if (err) console.warn(err); myInvites = list; render(); });
    unsubs.inbox = cloud.watchInbox(me.uid, (list, err) => { if (err) console.warn(err); inbox = list; render(); });
    // The receipts mailbox finds your account by the email you sign in with.
    if (profile.emailLc !== lc(me.email)) cloud.saveProfile(me.uid, { emailLc: lc(me.email) }).catch(err => console.warn(err));
    unsubs.entries = cloud.watchEntries(me.uid, (list, err) => {
      if (err) toast(errMsg(err));
      entries = list;
      if (first) { first = false; recalcTrips(); }
      render();
    });
    show('home');
    if (pendingHash) { applyRequest(pendingHash, true); pendingHash = ''; }
    else if (!profile.tourDone && (profile.createdAt || 0) > TOUR_SINCE) setTimeout(runTour, 500);
  } else {
    unsubs.clients = cloud.watchClients(me.uid, (list, err) => { if (err) console.warn(err); onClients(list); });
    unsubs.sentInv = cloud.watchSentInvites(me.uid, (list, err) => { if (err) console.warn(err); sentInvites = list; if (currentView === 'clients') renderClients(); });
    show('clients');
  }
}
function onAuthChange(user) {
  teardown();
  me = user;
  if (!user) { setAuthMode(false); $('#authPass').value = ''; showGate('auth'); return; }
  showGate('loading');
  unsubs.profile = cloud.watchProfile(user.uid, (p, err) => {
    if (err) { toast(errMsg(err)); return; }
    profile = p;
    if (!p?.role) { $('#roleForm').reset(); $('#roleForm').dispatchEvent(new Event('change')); showGate('role'); return; }
    if (!role) startRole(p.role);
    else {
      if (role === 'freelancer') { const old = ledger?.mileRates; ledger = p; if (!sameRates(old, p.mileRates)) recalcTrips(); }
      if (role === 'accountant' && p.code) cloud.updateAccountantCode?.(p.code, p.name).catch?.(() => {});
      render();
    }
  });
}

// ---------- events ----------
function wire() {
  $('#authForm').addEventListener('submit', submitAuth);
  $('#authToggle').addEventListener('click', () => setAuthMode(!signUpMode));
  $('#authForgot').addEventListener('click', async () => {
    const email = $('#authEmail').value.trim();
    if (!email) { $('#authError').textContent = 'Enter your email above first.'; $('#authError').hidden = false; return; }
    try { await cloud.resetPassword(email); toast('Check your email for a reset link', 4000); } catch (err) { toast(errMsg(err)); }
  });
  $('#roleForm').addEventListener('submit', submitRole);
  $('#roleForm').addEventListener('change', () => { $('#roleBizWrap').firstChild.textContent = $('input[name=role]:checked').value === 'accountant' ? 'Firm name (optional) ' : 'Business name (optional) '; });

  $('#tabbar').addEventListener('click', ev => { const b = ev.target.closest('button[data-view]'); if (b) show(b.dataset.view); });
  $('#fab').addEventListener('click', () => openEditor(null));
  $('#view-year .stats').addEventListener('click', ev => { const b = ev.target.closest('[data-report]'); if (b) openYearReport(b.dataset.report); });
  // home tiles
  $('#view-home .tiles').addEventListener('click', ev => {
    const t = ev.target.closest('[data-tile]')?.dataset.tile; if (!t) return;
    if (['income', 'expense', 'trip'].includes(t)) return openEditor(null, { type: t });
    if (t === 'contact') {
      const card = $('#contactCard');
      $('#contactEmail').href = `mailto:${CONTACT.email}?subject=${encodeURIComponent('Question from The Comedian\'s Calculator')}`;
      $('#contactText').href = CONTACT.sms ? `sms:${CONTACT.sms}` : '#';
      $('#contactText').hidden = !CONTACT.sms;
      card.hidden = !card.hidden;
      if (!card.hidden) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    show(t);
  });
  $('#btnBack').addEventListener('click', () => show('home'));
  $('#btnGuide').addEventListener('click', () => $('#guideTop').scrollIntoView({ behavior: 'smooth' }));
  $('#clientSelect').addEventListener('change', ev => selectClient(ev.target.value));
  document.addEventListener('click', ev => {
    const t = ev.target;
    const row = t.closest('.entry[data-id]'); if (row) return openEditor(row.dataset.id);
    const cl = t.closest('[data-client]'); if (cl) { selectClient(cl.dataset.client); return show('review'); }
    const go = t.closest('[data-go]'); if (go) { ev.preventDefault(); return show(go.dataset.go); }
    const fl = t.closest('[data-filter]'); if (fl) { setEntryFilter(fl.dataset.filter); return show('entries'); }
    if (t.closest('[data-share-code]')) {
      const msg = `I review books in The Comedian's Calculator. Open ${appUrl()}, create a freelancer account, then go to Settings → My accountant and enter my code: ${profile.code}`;
      if (navigator.share) return navigator.share({ title: 'Link me as your accountant', text: msg }).catch(() => {});
      return copyText(msg, 'Invite message copied');
    }
    if (t.id === 'btnIcsHome') return downloadIcs();
    if (t.id === 'btnLegacy') return importLegacy();
    const ai = t.closest('[data-accept-inv]'); if (ai) return acceptInvite(ai.dataset.acceptInv);
    const di = t.closest('[data-decline-inv]'); if (di) return declineInvite(di.dataset.declineInv);
    const ci = t.closest('[data-cancel-inv]'); if (ci) return cloud.deleteInvite(ci.dataset.cancelInv).catch(err => toast(errMsg(err)));
    if (t.id === 'btnInvite') return sendInvite();
    const cp = t.closest('[data-copy]'); if (cp) return copyText(cp.dataset.copy, 'Address copied');
    if (t.closest('[data-demo-email]')) { cloud.demoEmailReceipt?.(me.uid); return toast('A pretend receipt arrived. See Home.'); }
    const ibf = t.closest('[data-ib-file]'); if (ibf) return openInboxFile(ibf.dataset.ibFile, ibf.dataset.type);
    const ibn = t.closest('[data-ib-new]'); if (ibn) return newExpenseFromInbox(ibn.dataset.ibNew);
    const ibm = t.closest('[data-ib-match]'); if (ibm) { inboxOpen = inboxOpen === ibm.dataset.ibMatch ? '' : ibm.dataset.ibMatch; return renderInbox(); }
    const iba = t.closest('[data-ib-attach]'); if (iba) return attachInbox(iba.dataset.ibAttach, iba.dataset.eid);
    const ibd = t.closest('[data-ib-dismiss]'); if (ibd) return dismissInbox(ibd.dataset.ibDismiss);
    const ul = t.closest('[data-unlink]'); if (ul) return unlinkAccountant(ul.dataset.unlink);
    const rn = t.closest('[data-rename-tag]'); if (rn) return renameTag(rn.dataset.renameTag);
    const dt = t.closest('[data-del-tag]'); if (dt) return deleteTag(dt.dataset.delTag);
    const st = t.closest('[data-star]');
    if (st) {
      const c = st.dataset.star, s = new Set(starred());
      s.has(c) ? s.delete(c) : s.add(c);
      const list = EXPENSE_CATS.filter(x => s.has(x));
      if (!ledgerId) return;
      ledger = { ...ledger, starredCats: list };
      if (role === 'freelancer') profile = { ...profile, starredCats: list };
      else { const c = clients.find(x => x.uid === ledgerId); if (c) c.starredCats = list; }
      cloud.saveProfile(ledgerId, { starredCats: list }).catch(err => toast(errMsg(err)));
      return renderSettings();
    }
  });
  $('#homeYear').addEventListener('change', renderHome);
  $('#search').addEventListener('input', renderEntries);
  $('#typeChips').addEventListener('click', ev => { const c = ev.target.closest('.chip'); if (c) { setEntryFilter(c.dataset.type); renderEntries(); } });

  // editor
  $('#seg').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) setType(b.dataset.t); });
  $('#starCats').addEventListener('click', ev => { const c = ev.target.closest('[data-cat]'); if (c) { $('#eCategory').value = c.dataset.cat; renderStarChips(); } });
  $('#eCategory').addEventListener('change', renderStarChips);
  $('#eAmount').addEventListener('input', () => updateTripCalc());
  $('#eDate').addEventListener('change', () => updateTripCalc());
  $('#tripKind').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) setTripKind(b.dataset.k === 'round'); });
  $('#eTags').addEventListener('click', async ev => {
    if (ev.target.id === 'btnNewTag') {
      const name = await createTag(prompt('New tag name (e.g. Acme, Conference, Q3 shoot)') || '');
      if (name) { ed.tags.add(name); renderEditorTags(); }
      return;
    }
    const c = ev.target.closest('[data-tag]'); if (!c) return;
    const t = c.dataset.tag; ed.tags.has(t) ? ed.tags.delete(t) : ed.tags.add(t); renderEditorTags();
  });
  for (const [inputId, which] of [['#eFrom', 'from'], ['#eTo', 'to']]) {
    const input = $(inputId);
    input.addEventListener('focus', () => { sugFor = which; fetchSuggest(input, which); });
    input.addEventListener('input', () => { sugFor = which; if (ed) ed.legMiles = null; fetchSuggest(input, which); });
    input.addEventListener('change', () => { calcRoute(); renderHomeChips(); });
    input.addEventListener('input', renderHomeChips);
    $(which === 'from' ? '#homeFrom' : '#homeTo').addEventListener('click', ev => {
      const use = ev.target.closest('[data-home-use]'), save = ev.target.closest('[data-home-save]');
      if (use) { input.value = homeAddr(); if (ed) ed.legMiles = null; hideSuggest(); calcRoute(); renderHomeChips(); }
      if (save) {
        const a = input.value.trim(); if (!a) return;
        ledger = { ...ledger, homeAddr: a }; profile = { ...profile, homeAddr: a };
        cloud.saveProfile(me.uid, { homeAddr: a }).catch(err => toast(errMsg(err)));
        renderHomeChips(); toast('Saved as your home. Change it in Settings → Trips.');
      }
    });
    input.addEventListener('blur', () => setTimeout(() => { if (sugFor === which) hideSuggest(); }, 200));
    $(which === 'from' ? '#sugFrom' : '#sugTo').addEventListener('mousedown', ev => {
      const li = ev.target.closest('li[data-i]'); if (!li) return;
      ev.preventDefault();
      input.value = sugItems[+li.dataset.i].a;
      hideSuggest(); maps.endSession();
      calcRoute(); renderHomeChips();
      if (which === 'from' && !$('#eTo').value) $('#eTo').focus();
    });
  }
  $('#editorActions').addEventListener('click', ev => { const b = ev.target.closest('[data-action]'); if (b) commitEntry(b.dataset.action); });
  $('#entryForm').addEventListener('submit', ev => ev.preventDefault());
  $('#btnCancel').addEventListener('click', closeEditor);
  $('#btnDelete').addEventListener('click', deleteEntry);
  for (const id of ['#eCamera', '#eUpload']) $(id).addEventListener('change', async ev => { await addFiles([...ev.target.files]); ev.target.value = ''; });
  $('#receiptGrid').addEventListener('click', ev => {
    const rm = ev.target.closest('[data-remove]');
    if (rm) {
      const id = rm.dataset.remove;
      const ex = ed.existing.find(r => r.id === id);
      if (ex) { ed.removed.push(ex); ed.existing = ed.existing.filter(r => r.id !== id); }
      ed.added = ed.added.filter(r => r.id !== id);
      return renderReceiptGrid();
    }
    const th = ev.target.closest('.thumb'); if (!th) return;
    const r = [...ed.existing, ...ed.added].find(x => x.id === th.dataset.rid);
    if (!r?.url) return;
    if (r.type === 'application/pdf') return window.open(r.url, '_blank');
    $('#viewerImg').src = r.url; $('#viewer').hidden = false;
  });
  $('#viewer').addEventListener('click', () => { $('#viewer').hidden = true; });

  // report
  for (const id of ['#fPeriod', '#fFrom', '#fTo', '#fType', '#fGroup', '#fClient', '#fVia', '#fCategory', '#fTag'])
    $(id).addEventListener('change', () => { $('#requestBanner').hidden = true; renderReport(); });
  $('#btnPdf').addEventListener('click', printReport);
  $('#btnCsv').addEventListener('click', shareCsv);
  $('#btnLink').addEventListener('click', () => copyText(appUrl() + '#report?' + reportParams().toString()));
  $('#btnApplyLink').addEventListener('click', () => {
    const v = $('#pasteLink').value.trim();
    const qs = v.includes('?') ? v.slice(v.indexOf('?') + 1) : v;
    if (applyRequest(qs, true)) { $('#pasteLink').value = ''; $('#pasteCard').open = false; }
    else toast('That doesn\'t look like a request link');
  });

  // settings
  $$('[data-setting]').forEach(inp => inp.addEventListener('change', () => {
    const k = inp.dataset.setting;
    let v = inp.value.trim();
    if (inp.hasAttribute('data-num')) { v = num(v); if (!(v >= 0)) { inp.value = profile[k] ?? ''; return toast('Enter a number'); } }
    cloud.saveProfile(me.uid, { [k]: v }).catch(err => toast(errMsg(err)));
    toast('Saved');
  }));
  $('#btnLinkAcct').addEventListener('click', linkAccountant);
  $('#btnAddTag').addEventListener('click', async () => { if (await createTag($('#newTag').value)) { $('#newTag').value = ''; renderSettings(); } });
  $('#rateList').addEventListener('change', saveRatesFromUi);
  $('#rateList').addEventListener('click', ev => { const b = ev.target.closest('[data-del-rate]'); if (b) { b.closest('.rate-row').remove(); saveRatesFromUi(); } });
  $('#btnAddRate').addEventListener('click', () => {
    const last = [...myRates()].sort((a, b) => a.from.localeCompare(b.from)).at(-1);
    applyRates([...myRates(), { from: `${+last.from.slice(0, 4) + 1}-01-01`, rate: last.rate }], 'Set the new start date and rate');
  });
  $('#btnIcs').addEventListener('click', downloadIcs);
  $('#btnExportAll').addEventListener('click', exportAll);
  $('#btnWipe').addEventListener('click', wipe);
  $('#inviteEmail').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); sendInvite(); } });
  $('#starClient').addEventListener('change', ev => { selectClient(ev.target.value); renderSettings(); });
  $('#btnTour').addEventListener('click', runTour);
  $('#btnSignOut').addEventListener('click', () => { if (confirm('Sign out?')) cloud.signOut(); });
  window.addEventListener('hashchange', handleHash);
}

// ---------- start ----------
const DEMO = new URLSearchParams(location.search).has('demo');
(async function init() {
  if (location.hash.startsWith('#report')) handleHash();
  if (!DEMO && !FIREBASE_CONFIG) { showGate('setup'); return; }
  try {
    [cloud, maps] = DEMO
      ? await Promise.all([import('./setup/cloud-fake.js'), import('./setup/maps-fake.js')])
      : await Promise.all([import('./cloud.js'), import('./maps.js')]);
  } catch (err) {
    console.error(err);
    showGate('setup');
    $('#gateSetup p').textContent = 'Couldn\'t load the app. Check your internet connection and reload.';
    return;
  }
  wire();
  setAuthMode(false);
  cloud.onAuth(onAuthChange);
  if (DEMO) window.__ledger = { get entries() { return entries; }, get profile() { return profile; }, get ledger() { return ledger; }, openEditor, commitEntry, show, selectClient, rateFor, cloud };
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
