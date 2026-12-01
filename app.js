'use strict';
/* Freelance Ledger: all data stays on this device (IndexedDB). */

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
const monthLabel = s => new Date(s.slice(0, 7) + '-01T00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
const num = v => parseFloat(String(v ?? '').replace(/[^0-9.]/g, ''));
const lc = s => String(s || '').trim().toLowerCase();

const INCOME_CATS = ['Client payment', 'Platform payout (1099-K)', 'Royalties / licensing', 'Tips', 'Refund / reimbursement', 'Other income'];
const EXPENSE_CATS = ['Advertising & marketing', 'Car expenses (gas, repairs)', 'Commissions & fees', 'Contract labor', 'Education & training',
  'Equipment', 'Home office', 'Insurance', 'Legal & professional', 'Meals (50%)', 'Office supplies', 'Phone & internet',
  'Rent / coworking', 'Software & subscriptions', 'Taxes & licenses', 'Travel', 'Utilities', 'Other expense'];
const TRIP_CAT = 'Mileage (standard rate)';
const TYPE_LABEL = { income: 'Income', expense: 'Expense', trip: 'Mileage' };
const TITLES = { home: 'Overview', entries: 'Entries', report: 'Accountant report', settings: 'Settings' };
// IRS standard mileage rates: each rate applies to trips on or after its start date, until the next one.
const DEFAULT_MILE_RATES = [{ from: '2026-01-01', rate: 0.725 }, { from: '2026-07-01', rate: 0.76 }];
const DEFAULTS = { name: '', biz: '', taxRate: 15, mileRates: DEFAULT_MILE_RATES, lastBackup: null };
function rateFor(date) {
  const list = [...(settings.mileRates?.length ? settings.mileRates : DEFAULT_MILE_RATES)].sort((a, b) => a.from.localeCompare(b.from));
  let r = list[0];
  for (const x of list) if (x.from <= date) r = x;
  return r.rate;
}
const tripAmount = (miles, rate) => Math.round(miles * rate * 100);

// ---------- storage ----------
let dbp;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('freelance-ledger', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('entries', { keyPath: 'id' });
      d.createObjectStore('receipts', { keyPath: 'id' });
      d.createObjectStore('meta', { keyPath: 'key' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    let out;
    if (req) req.onsuccess = () => { out = req.result; };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const dbAll = s => tx(s, 'readonly', st => st.getAll());
const dbGet = (s, k) => tx(s, 'readonly', st => st.get(k));
const dbPut = (s, v) => tx(s, 'readwrite', st => st.put(v));
const dbDel = (s, k) => tx(s, 'readwrite', st => st.delete(k));
const dbClear = s => tx(s, 'readwrite', st => st.clear());

let entries = [];
let settings = { ...DEFAULTS };

async function saveSettings() { await dbPut('meta', { key: 'settings', ...settings }); }

// ---------- UI basics ----------
let currentView = 'home';
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, ms);
}
function show(view) {
  currentView = view;
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  $$('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  document.body.className = document.body.className.replace(/\bon-\w+/g, '').trim() + ' on-' + view;
  $('#viewTitle').textContent = TITLES[view];
  render();
  window.scrollTo(0, 0);
}
function render() {
  refreshDatalists();
  if (currentView === 'home') renderHome();
  if (currentView === 'entries') renderEntries();
  if (currentView === 'report') renderReport();
  if (currentView === 'settings') renderSettings();
}
const sorted = list => [...list].sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));

function entryRow(e) {
  const n = e.receiptIds?.length || 0;
  let title, sign;
  if (e.type === 'trip') { title = `${e.miles} mi${e.notes ? ' · ' + e.notes : ''}`; sign = '−'; }
  else if (e.type === 'income') { title = e.client || e.category; sign = '+'; }
  else { title = e.vendor || e.category; sign = '−'; }
  const sub = [prettyDate(e.date), e.type === 'trip' ? 'Trip' : e.category, e.client, e.project]
    .filter((v, i, a) => v && a.indexOf(v) === i && v !== title).join(' · ');
  const missing = e.type === 'expense' && !n;
  return `<li class="entry ${e.type}" data-id="${e.id}">
    <div class="e-main"><div class="e-title">${esc(title)}</div>
    <div class="e-sub">${esc(sub)} ${missing ? '<span class="tag warn">no receipt</span>' : ''}${n ? `<span class="tag">📎 ${n}</span>` : ''}</div></div>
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
  const se = Math.round(n * 0.9235 * 0.153);           // self-employment tax (Social Security + Medicare)
  const inc = Math.round((n - se / 2) * ((settings.taxRate || 0) / 100)); // half of SE tax is deductible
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
    `DTSTART;VALUE=DATE:${ymd(d.date).replace(/-/g, '')}`,
    `SUMMARY:Estimated tax payment due (${d.q} ${d.taxYear})`,
    'DESCRIPTION:Quarterly estimated tax payment (IRS Form 1040-ES). Check your Freelance Ledger set-aside amount.',
    'BEGIN:VALARM', 'TRIGGER:-P7D', 'ACTION:DISPLAY', 'DESCRIPTION:Estimated tax payment due in 1 week', 'END:VALARM',
    'END:VEVENT'].join('\r\n'));
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Freelance Ledger//EN', ...evs, 'END:VCALENDAR'].join('\r\n');
  downloadBlob(new Blob([ics], { type: 'text/calendar' }), 'estimated-tax-due-dates.ics');
}

// ---------- OVERVIEW ----------
function renderHome() {
  const sel = $('#homeYear');
  const thisYear = new Date().getFullYear();
  const years = [...new Set([thisYear, ...entries.map(e => +e.date.slice(0, 4))])].sort((a, b) => b - a);
  const keep = sel.value || String(thisYear);
  sel.innerHTML = years.map(y => `<option value="${y}">${y}</option>`).join('');
  sel.value = years.includes(+keep) ? keep : String(thisYear);
  const year = sel.value;
  const list = entries.filter(e => e.date.startsWith(year));
  const t = totals(list);
  $('#statIncome').textContent = fmt(t.inc);
  $('#statExpense').textContent = fmt(t.exp + t.mile);
  $('#statMileage').textContent = t.mile ? `incl. ${fmt(t.mile)} mileage (${t.miles} mi)` : '';
  $('#statNet').textContent = fmt(t.net);

  // tax card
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
      <tr><td>Income tax at ${settings.taxRate}% <a href="#" data-go="settings">change</a></td><td>${fmt(tax.inc)}</td></tr>
    </table>
    ${next ? `<div class="due"><span>Next estimated payment: <strong>${next.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</strong> (${next.q} ${next.taxYear})${days <= 21 ? ` · <strong>${days === 0 ? 'today' : days + ' days'}</strong>` : ''}</span><button class="btn small" id="btnIcsHome">Remind me</button></div>` : ''}
    <p class="muted small">Rough estimate for planning only, not tax advice.</p>`;

  // nudges
  const nudges = [];
  const missing = entries.filter(e => e.type === 'expense' && !e.receiptIds?.length).length;
  if (missing) nudges.push(`<div class="nudge">📎 ${missing} expense${missing > 1 ? 's' : ''} without a receipt<button class="btn small" data-nudge="missing">Review</button></div>`);
  if (days !== null && days <= 14) nudges.push(`<div class="nudge">🗓️ Estimated tax payment due in ${days} day${days === 1 ? '' : 's'}</div>`);
  const lastB = settings.lastBackup ? new Date(settings.lastBackup) : null;
  if (entries.length >= 5 && (!lastB || Date.now() - lastB > 30 * 864e5))
    nudges.push(`<div class="nudge">💾 ${lastB ? 'No backup in over a month' : 'You haven\'t backed up yet'}<button class="btn small" data-nudge="backup">Back up</button></div>`);
  $('#nudges').innerHTML = nudges.join('');

  const recent = sorted(entries).slice(0, 6);
  $('#recentList').innerHTML = recent.length ? recent.map(entryRow).join('')
    : `<li class="empty">No entries yet.<br>Tap <strong>+</strong> to log your first income or expense.</li>`;
}

// ---------- ENTRIES ----------
let entryFilter = '';
function renderEntries() {
  const q = lc($('#search').value);
  let list = sorted(entries);
  if (entryFilter === 'noreceipt') list = list.filter(e => e.type === 'expense' && !e.receiptIds?.length);
  else if (entryFilter) list = list.filter(e => e.type === entryFilter);
  if (q) list = list.filter(e => [e.client, e.project, e.vendor, e.notes, e.category, String(e.amount / 100)].some(v => lc(v).includes(q)));
  if (!list.length) { $('#entriesList').innerHTML = `<p class="empty">${entries.length ? 'Nothing matches.' : 'No entries yet. Tap + to add one.'}</p>`; return; }
  const groups = new Map();
  for (const e of list) { const k = e.date.slice(0, 7); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  $('#entriesList').innerHTML = [...groups].map(([k, items]) => {
    const t = totals(items);
    return `<div class="month-h"><span>${monthLabel(k)}</span><span>net ${fmt(t.net)}</span></div>
      <ul class="entry-list">${items.map(entryRow).join('')}</ul>`;
  }).join('');
}

// ---------- autocomplete ----------
const uniq = key => [...new Set(entries.map(e => (e[key] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
function refreshDatalists() {
  const opt = v => `<option value="${esc(v)}"></option>`;
  $('#dlClients').innerHTML = uniq('client').map(opt).join('');
  $('#dlProjects').innerHTML = uniq('project').map(opt).join('');
  $('#dlVendors').innerHTML = uniq('vendor').map(opt).join('');
}

// ---------- EDITOR ----------
let ed = null;          // { e, isNew, existing:[{id,url,type}], added:[{id,blob,name,type,url}], removed:[] }
let curType = 'expense';
let lastType = 'expense';

async function openEditor(id, preset = {}) {
  const base = { id: uid(), type: preset.type || lastType, date: preset.date || today(), client: preset.client || '', project: preset.project || '', receiptIds: [] };
  const e = id ? structuredClone(entries.find(x => x.id === id)) : base;
  ed = { e, isNew: !id, existing: [], added: [], removed: [] };
  $('#sheetTitle').textContent = id ? 'Edit entry' : 'New entry';
  $('#btnDelete').hidden = !id;
  $('#btnSaveAnother').hidden = !!id;
  $('#eAmount').value = id ? (e.type === 'trip' ? e.miles : (e.amount / 100).toFixed(2)) : '';
  $('#eDate').value = e.date;
  $('#eClient').value = e.client || '';
  $('#eProject').value = e.project || '';
  $('#eVendor').value = e.vendor || '';
  $('#eNotes').value = e.notes || '';
  $('#eOdoStart').value = e.odoStart ?? '';
  $('#eOdoEnd').value = e.odoEnd ?? '';
  setType(e.type, e.category);
  for (const rid of e.receiptIds || []) {
    const r = await dbGet('receipts', rid);
    if (r) ed.existing.push({ id: r.id, type: r.type, name: r.name, url: URL.createObjectURL(r.blob) });
  }
  renderReceiptGrid();
  $('#sheet').hidden = false;
  $('#sheet').scrollTop = 0;
  document.body.classList.add('noscroll');
  if (!id) setTimeout(() => $('#eAmount').focus(), 80);
}
function closeEditor() {
  if (!ed) return;
  [...ed.existing, ...ed.added].forEach(r => r.url && URL.revokeObjectURL(r.url));
  ed = null;
  $('#sheet').hidden = true;
  document.body.classList.remove('noscroll');
}
function setType(t, category) {
  curType = t;
  $$('#seg button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  const trip = t === 'trip';
  $('#amtPrefix').hidden = trip;
  $('#amtSuffix').hidden = !trip;
  $('#eAmount').placeholder = trip ? '0' : '0.00';
  $('#tripFields').hidden = !trip;
  $('#catFields').hidden = trip;
  $('#vendorLabel').hidden = t !== 'expense';
  $('#notesLabel').textContent = trip ? 'Trip purpose & route' : 'Notes';
  $('#eNotes').placeholder = trip ? 'e.g. Client meeting, home → Acme office and back' : t === 'income' ? 'Invoice #, what it was for…' : 'Business purpose, who attended…';
  if (!trip) {
    const cats = t === 'income' ? INCOME_CATS : EXPENSE_CATS;
    const sel = $('#eCategory');
    const current = category && !cats.includes(category) ? [category, ...cats] : cats;
    sel.innerHTML = current.map(c => `<option>${esc(c)}</option>`).join('');
    sel.value = category && current.includes(category) ? category : (topCats(t)[0] || cats[0]);
    renderRecentCats();
  }
  updateTripCalc();
}
function topCats(t) {
  const counts = {};
  for (const e of entries) if (e.type === t) counts[e.category] = (counts[e.category] || 0) + 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([c]) => c).slice(0, 5);
}
function renderRecentCats() {
  const tops = topCats(curType);
  const val = $('#eCategory').value;
  $('#recentCats').innerHTML = tops.map(c => `<button type="button" class="chip ${c === val ? 'on' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
}
function updateTripCalc() {
  if (curType !== 'trip') return;
  const miles = num($('#eAmount').value);
  const rate = rateFor($('#eDate').value || today());
  $('#tripCalc').textContent = miles > 0 ? `= ${fmt(tripAmount(miles, rate))} deduction at $${rate}/mile` : `Deduction rate: $${rate}/mile`;
}
function renderReceiptGrid() {
  const all = [...ed.existing, ...ed.added];
  $('#receiptGrid').innerHTML = all.map(r => `<div class="thumb" data-rid="${r.id}">
      ${r.type === 'application/pdf' ? 'PDF' : `<img src="${r.url}" alt="Receipt">`}
      <button type="button" class="x" data-remove="${r.id}" aria-label="Remove">×</button></div>`).join('');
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
  for (const f of files) {
    const blob = await compressImage(f);
    ed.added.push({ id: uid(), blob, name: f.name || 'receipt.jpg', type: blob.type || f.type, url: URL.createObjectURL(blob) });
  }
  renderReceiptGrid();
}
async function saveEntry(again) {
  const e = ed.e;
  const raw = num($('#eAmount').value);
  if (!(raw > 0)) { toast(curType === 'trip' ? 'Enter the miles driven' : 'Enter an amount'); $('#eAmount').focus(); return; }
  if (!$('#eDate').value) { toast('Pick a date'); return; }
  e.type = curType;
  e.date = $('#eDate').value;
  e.client = $('#eClient').value.trim();
  e.project = $('#eProject').value.trim();
  e.notes = $('#eNotes').value.trim();
  if (curType === 'trip') {
    e.miles = Math.round(raw * 10) / 10;
    e.rate = rateFor(e.date);
    e.amount = tripAmount(e.miles, e.rate);
    e.category = TRIP_CAT;
    e.vendor = '';
    e.odoStart = num($('#eOdoStart').value) || null;
    e.odoEnd = num($('#eOdoEnd').value) || null;
  } else {
    e.amount = Math.round(raw * 100);
    e.category = $('#eCategory').value;
    e.vendor = curType === 'expense' ? $('#eVendor').value.trim() : '';
    delete e.miles; delete e.rate; delete e.odoStart; delete e.odoEnd;
  }
  for (const rid of ed.removed) await dbDel('receipts', rid);
  for (const r of ed.added) await dbPut('receipts', { id: r.id, entryId: e.id, blob: r.blob, type: r.type, name: r.name });
  e.receiptIds = [...ed.existing.map(r => r.id), ...ed.added.map(r => r.id)];
  e.createdAt ||= Date.now();
  e.updatedAt = Date.now();
  await dbPut('entries', e);
  const i = entries.findIndex(x => x.id === e.id);
  if (i >= 0) entries[i] = e; else entries.push(e);
  lastType = e.type;
  requestPersist();
  const preset = { type: e.type, date: e.date, client: e.client, project: e.project };
  closeEditor();
  render();
  toast(again ? 'Saved. Add the next one.' : 'Saved');
  if (again) openEditor(null, preset);
}
async function deleteEntry() {
  if (!confirm('Delete this entry and its receipts?')) return;
  const e = ed.e;
  for (const rid of e.receiptIds || []) await dbDel('receipts', rid);
  await dbDel('entries', e.id);
  entries = entries.filter(x => x.id !== e.id);
  closeEditor(); render(); toast('Deleted');
}
let persistAsked = false;
function requestPersist() {
  if (persistAsked) return; persistAsked = true;
  navigator.storage?.persist?.().catch(() => {});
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
function fillSelect(sel, values, allLabel) {
  const cur = sel.value;
  sel.innerHTML = `<option value="">${allLabel}</option>` + values.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  if (cur && !values.includes(cur)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(cur)}">${esc(cur)}</option>`);
  sel.value = cur;
}
function currentFilters() {
  const [from, to] = periodRange($('#fPeriod').value);
  return { from, to, type: $('#fType').value, client: $('#fClient').value, project: $('#fProject').value, category: $('#fCategory').value, group: $('#fGroup').value };
}
function filtered(f = currentFilters()) {
  return sorted(entries).filter(e =>
    e.date >= f.from && e.date <= f.to &&
    (!f.type || e.type === f.type) &&
    (!f.client || lc(e.client).includes(lc(f.client))) &&
    (!f.project || lc(e.project).includes(lc(f.project))) &&
    (!f.category || lc(e.category).includes(lc(f.category)))
  ).reverse(); // oldest first for reports
}
const GROUP_KEY = {
  category: e => e.category || 'Uncategorized',
  client: e => e.client || '(no client)',
  project: e => e.project || '(no project)',
  month: e => e.date.slice(0, 7),
  vendor: e => e.type === 'income' ? (e.client || '(no client)') : e.type === 'trip' ? 'Mileage' : (e.vendor || '(no vendor)'),
};
function groupRows(list, group) {
  const m = new Map();
  for (const e of list) {
    const k = GROUP_KEY[group](e);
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
  const label = { client: 'Client', project: 'Project', month: 'Month', vendor: 'Vendor / payer' }[group];
  return `<table${cls}><thead><tr><th>${label}</th><th${n}>Income</th><th${n}>Expenses</th><th${n}>Net</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(r.label)}</td><td${n}>${r.inc ? fmt(r.inc) : '–'}</td><td${n}>${r.exp ? fmt(r.exp) : '–'}</td><td${n}>${fmt(r.inc - r.exp)}</td></tr>`).join('')}
    </tbody><tfoot><tr><td>Total</td><td${n}>${fmt(t.inc)}</td><td${n}>${fmt(t.exp + t.mile)}</td><td${n}>${fmt(t.net)}</td></tr></tfoot></table>`;
}
function filterSummary(f) {
  const parts = [];
  if (f.type) parts.push(TYPE_LABEL[f.type] + ' only');
  if (f.client) parts.push('Client: ' + f.client);
  if (f.project) parts.push('Project: ' + f.project);
  if (f.category) parts.push('Category: ' + f.category);
  return parts.join(' · ');
}
function renderReport() {
  fillSelect($('#fClient'), uniq('client'), 'All clients');
  fillSelect($('#fProject'), uniq('project'), 'All projects');
  const usedCats = uniq('category');
  fillSelect($('#fCategory'), [...new Set([...usedCats])], 'All categories');
  $('#customDates').hidden = $('#fPeriod').value !== 'custom';

  const f = currentFilters();
  const list = filtered(f);
  const t = totals(list);
  const receipts = list.reduce((s, e) => s + (e.receiptIds?.length || 0), 0);
  const fs = filterSummary(f);
  if (!list.length) { $('#reportOut').innerHTML = `<div class="card empty">No entries match these filters.</div>`; return; }
  $('#reportOut').innerHTML = `
    <div class="card">
      <div class="rep-meta">${esc(periodLabel())}${fs ? ' · ' + esc(fs) : ''} · ${list.length} entries · ${receipts} receipt${receipts === 1 ? '' : 's'}</div>
      <div class="rep-stats">
        <div><span>Income</span><strong style="color:var(--income)">${fmt(t.inc)}</strong></div>
        <div><span>Expenses</span><strong style="color:var(--expense)">${fmt(t.exp)}</strong></div>
        <div><span>Mileage (${t.miles} mi)</span><strong style="color:var(--trip)">${fmt(t.mile)}</strong></div>
        <div><span>Net</span><strong>${fmt(t.net)}</strong></div>
      </div>
    </div>
    <div class="card">${groupTableHtml(list, f.group, false)}</div>
    <details class="card txns"><summary>All ${list.length} entries</summary><ul class="entry-list" style="margin-top:10px">${[...list].reverse().map(entryRow).join('')}</ul></details>`;
}

// CSV
function csvCell(v) { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function buildCsv(list) {
  const head = ['Date', 'Type', 'Category', 'Amount', 'Client', 'Project', 'Vendor', 'Miles', 'Mileage rate', 'Notes', 'Receipts attached'];
  const rows = list.map(e => [e.date, TYPE_LABEL[e.type], e.category, (e.type === 'income' ? '' : '-') + (e.amount / 100).toFixed(2),
    e.client, e.project, e.vendor, e.miles ?? '', e.rate ?? '', e.notes, e.receiptIds?.length || 0]);
  return '﻿' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
}
function reportFileBase() {
  const who = (settings.biz || settings.name || 'freelance').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  const [a, b] = periodRange($('#fPeriod').value);
  const span = a.startsWith('0000') ? 'all' : `${a}_to_${b.startsWith('9999') ? today() : b}`;
  return `${who}-report-${span}`;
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
  await shareOrDownload(new Blob([buildCsv(list)], { type: 'text/csv' }), reportFileBase() + '.csv', 'Income & expense report');
}

// PDF (print)
async function printReport() {
  const f = currentFilters();
  const list = filtered(f);
  if (!list.length) return toast('Nothing to print');
  const t = totals(list);
  const withReceipts = $('#fReceipts').checked;
  const urls = [];
  let receiptHtml = '';
  if (withReceipts) {
    const blocks = [];
    for (const e of list) {
      for (const [i, rid] of (e.receiptIds || []).entries()) {
        const r = await dbGet('receipts', rid);
        if (!r) continue;
        const cap = `${prettyDate(e.date)} · ${esc(e.vendor || e.client || e.category)} · ${fmt(e.amount)}${e.receiptIds.length > 1 ? ` (${i + 1}/${e.receiptIds.length})` : ''}`;
        if (r.type === 'application/pdf') { blocks.push(`<div class="rcpt"><strong>${cap}</strong><div class="meta">PDF receipt "${esc(r.name)}": send separately from the entry in the app.</div></div>`); continue; }
        const u = URL.createObjectURL(r.blob); urls.push(u);
        blocks.push(`<div class="rcpt"><strong>${cap}</strong><img src="${u}" alt=""></div>`);
      }
    }
    if (blocks.length) receiptHtml = `<h2 style="break-before:page">Receipts</h2>${blocks.join('')}`;
  }
  const fs = filterSummary(f);
  const tripRows = list.filter(e => e.type === 'trip');
  $('#print').innerHTML = `
    <h1>${esc(settings.biz || settings.name || 'Income & Expense Report')}</h1>
    <div class="meta">${settings.biz && settings.name ? esc(settings.name) + ' · ' : ''}${esc(periodLabel())}${fs ? ' · ' + esc(fs) : ''} · Prepared ${prettyDate(today())}</div>
    <div class="sum">
      <div><span>Income</span><strong>${fmt(t.inc)}</strong></div>
      <div><span>Expenses</span><strong>${fmt(t.exp)}</strong></div>
      <div><span>Mileage (${t.miles} mi)</span><strong>${fmt(t.mile)}</strong></div>
      <div><span>Net profit</span><strong>${fmt(t.net)}</strong></div>
    </div>
    <h2>Summary by ${esc($('#fGroup').selectedOptions[0].text.toLowerCase())}</h2>
    ${groupTableHtml(list, f.group, true)}
    ${tripRows.length ? `<h2>Mileage log</h2><table><thead><tr><th>Date</th><th>Purpose</th><th>Client / project</th><th class="n">Odometer</th><th class="n">Miles</th><th class="n">Rate</th><th class="n">Deduction</th></tr></thead><tbody>
      ${tripRows.map(e => `<tr><td>${e.date}</td><td>${esc(e.notes)}</td><td>${esc([e.client, e.project].filter(Boolean).join(' / '))}</td><td class="n">${e.odoStart && e.odoEnd ? `${e.odoStart}–${e.odoEnd}` : ''}</td><td class="n">${e.miles}</td><td class="n">$${e.rate}</td><td class="n">${fmt(e.amount)}</td></tr>`).join('')}
      </tbody><tfoot><tr><td colspan="4">Total</td><td class="n">${t.miles}</td><td></td><td class="n">${fmt(t.mile)}</td></tr></tfoot></table>` : ''}
    <h2>All transactions</h2>
    <table><thead><tr><th>Date</th><th>Type</th><th>Category</th><th>Client / project</th><th>Vendor / notes</th><th class="n">Amount</th><th class="n">📎</th></tr></thead><tbody>
      ${list.map(e => `<tr><td>${e.date}</td><td>${TYPE_LABEL[e.type]}</td><td>${esc(e.category)}</td><td>${esc([e.client, e.project].filter(Boolean).join(' / '))}</td><td>${esc([e.vendor, e.notes].filter(Boolean).join(' · '))}</td><td class="n">${e.type === 'income' ? '' : '−'}${fmt(e.amount)}</td><td class="n">${e.receiptIds?.length || ''}</td></tr>`).join('')}
    </tbody></table>
    ${receiptHtml}
    <p class="note">Generated by Freelance Ledger. Mileage uses the IRS standard rate in effect on each trip's date.</p>`;
  await Promise.all($$('#print img').map(i => i.decode().catch(() => {})));
  const prevTitle = document.title;
  document.title = reportFileBase();
  window.print();
  setTimeout(() => { document.title = prevTitle; urls.forEach(URL.revokeObjectURL); }, 1500);
}

// request links
function reportParams() {
  const p = new URLSearchParams();
  const period = $('#fPeriod').value;
  p.set('period', period);
  if (period === 'custom') { if ($('#fFrom').value) p.set('from', $('#fFrom').value); if ($('#fTo').value) p.set('to', $('#fTo').value); }
  for (const [k, id] of [['type', '#fType'], ['client', '#fClient'], ['project', '#fProject'], ['category', '#fCategory'], ['group', '#fGroup']])
    if ($(id).value) p.set(k, $(id).value);
  return p;
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Link copied'); }
  catch { prompt('Copy this link:', text); }
}
function appUrl() { return location.href.split('#')[0].split('?')[0].replace(/request\.html$/, '').replace(/index\.html$/, ''); }
function applyRequest(paramString, fromLink) {
  const p = new URLSearchParams(paramString);
  if (![...p.keys()].length) return false;
  const setSel = (id, v) => {
    const sel = $(id);
    if (v && ![...sel.options].some(o => o.value === v)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(v)}">${esc(v)}</option>`);
    sel.value = v || '';
  };
  const period = p.get('period') || (p.get('from') || p.get('to') ? 'custom' : 'ytd');
  $('#fPeriod').value = [...$('#fPeriod').options].some(o => o.value === period) ? period : 'ytd';
  $('#fFrom').value = p.get('from') || '';
  $('#fTo').value = p.get('to') || '';
  $('#fType').value = ['income', 'expense', 'trip'].includes(p.get('type')) ? p.get('type') : '';
  $('#fGroup').value = GROUP_KEY[p.get('group')] ? p.get('group') : 'category';
  fillSelect($('#fClient'), uniq('client'), 'All clients'); setSel('#fClient', p.get('client'));
  fillSelect($('#fProject'), uniq('project'), 'All projects'); setSel('#fProject', p.get('project'));
  fillSelect($('#fCategory'), uniq('category'), 'All categories'); setSel('#fCategory', p.get('category'));
  if (fromLink) {
    const who = p.get('from_name');
    const note = p.get('note');
    $('#requestBanner').innerHTML = `<strong>📨 Report request${who ? ' from ' + esc(who) : ''}</strong>${note ? `“${esc(note)}”<br>` : ''}The filters below are filled in. Check the totals, then tap <b>PDF / Print</b> (save as PDF) or <b>Share CSV</b> to send it back.`;
    $('#requestBanner').hidden = false;
  }
  show('report');
  return true;
}
function handleHash() {
  const h = location.hash;
  if (!h.startsWith('#report')) return;
  const qs = h.split('?')[1] || '';
  history.replaceState(null, '', location.pathname + location.search);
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
  const list = [...settings.mileRates].sort((a, b) => a.from.localeCompare(b.from));
  $('#rateList').innerHTML = list.map((r, i) => `<div class="rate-row" data-i="${i}">
      <span>${rateRange(list, i)}</span>
      <input type="date" value="${r.from}" aria-label="Starts on">
      <input type="number" inputmode="decimal" step="0.005" min="0" value="${r.rate}" aria-label="Rate per mile">
      <button type="button" data-del-rate aria-label="Remove rate" ${list.length < 2 ? 'disabled' : ''}>×</button>
    </div>`).join('');
}
async function saveRatesFromUi() {
  const rows = $$('#rateList .rate-row').map(row => {
    const [d, r] = $$('input', row);
    return { from: d.value, rate: num(r.value) };
  });
  if (rows.some(r => !r.from || !(r.rate > 0))) return toast('Each rate needs a start date and an amount');
  if (new Set(rows.map(r => r.from)).size !== rows.length) return toast('Two rates can\'t start on the same date');
  settings.mileRates = rows.sort((a, b) => a.from.localeCompare(b.from));
  await saveSettings();
  const n = await recalcTrips();
  renderRates();
  toast(n ? `Saved. ${n} trip${n === 1 ? '' : 's'} recalculated.` : 'Saved');
}
// Re-apply the rate schedule to every trip; returns how many changed.
async function recalcTrips() {
  let n = 0;
  for (const e of entries) {
    if (e.type !== 'trip') continue;
    const rate = rateFor(e.date), amount = tripAmount(e.miles, rate);
    if (e.rate !== rate || e.amount !== amount) { e.rate = rate; e.amount = amount; await dbPut('entries', e); n++; }
  }
  return n;
}
function renderSettings() {
  $$('[data-setting]').forEach(inp => { inp.value = settings[inp.dataset.setting] ?? ''; });
  renderRates();
  $('#backupInfo').textContent = 'Everything is stored privately on this phone only. Back up regularly, and always before switching phones. ' +
    (settings.lastBackup ? `Last backup: ${new Date(settings.lastBackup).toLocaleDateString()}.` : 'No backup yet.');
}
const blobToDataUrl = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
async function backup() {
  toast('Preparing backup…');
  const receipts = await dbAll('receipts');
  const out = { app: 'freelance-ledger', version: 1, exportedAt: new Date().toISOString(), settings, entries,
    receipts: await Promise.all(receipts.map(async r => ({ id: r.id, entryId: r.entryId, type: r.type, name: r.name, data: await blobToDataUrl(r.blob) }))) };
  const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  await shareOrDownload(blob, `ledger-backup-${today()}.json`, 'Ledger backup');
  settings.lastBackup = Date.now();
  await saveSettings();
  renderSettings();
}
async function restore(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { return toast('That file isn\'t a valid backup'); }
  if (data.app !== 'freelance-ledger' || !Array.isArray(data.entries)) return toast('That file isn\'t a Ledger backup');
  if (!confirm(`Restore ${data.entries.length} entries and ${data.receipts?.length || 0} receipts? Entries with the same ID will be replaced. Others are kept.`)) return;
  for (const r of data.receipts || []) {
    const blob = await (await fetch(r.data)).blob();
    await dbPut('receipts', { id: r.id, entryId: r.entryId, type: r.type, name: r.name, blob });
  }
  for (const e of data.entries) await dbPut('entries', e);
  if (data.settings) { settings = { ...DEFAULTS, ...data.settings, ...{ lastBackup: settings.lastBackup } }; await saveSettings(); }
  entries = await dbAll('entries');
  await recalcTrips();
  render(); toast('Backup restored');
}
async function wipe() {
  if (!confirm('Permanently delete ALL entries and receipts on this phone? This cannot be undone.')) return;
  if (prompt('Type DELETE to confirm') !== 'DELETE') return toast('Cancelled');
  await dbClear('entries'); await dbClear('receipts');
  entries = []; render(); toast('All data deleted');
}

// ---------- events ----------
function wire() {
  $$('.tabbar button').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));
  $('#fab').addEventListener('click', () => openEditor(null));
  document.addEventListener('click', ev => {
    const row = ev.target.closest('.entry[data-id]');
    if (row) return openEditor(row.dataset.id);
    const go = ev.target.closest('[data-go]');
    if (go) { ev.preventDefault(); return show(go.dataset.go); }
    const nudge = ev.target.closest('[data-nudge]');
    if (nudge) {
      if (nudge.dataset.nudge === 'backup') return show('settings');
      entryFilter = 'noreceipt';
      $$('#typeChips .chip').forEach(c => c.classList.toggle('on', c.dataset.type === 'noreceipt'));
      return show('entries');
    }
    if (ev.target.id === 'btnIcsHome') return downloadIcs();
  });
  $('#homeYear').addEventListener('change', renderHome);
  $('#search').addEventListener('input', renderEntries);
  $('#typeChips').addEventListener('click', ev => {
    const c = ev.target.closest('.chip'); if (!c) return;
    entryFilter = c.dataset.type;
    $$('#typeChips .chip').forEach(x => x.classList.toggle('on', x === c));
    renderEntries();
  });

  // editor
  $('#seg').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) setType(b.dataset.t); });
  $('#recentCats').addEventListener('click', ev => {
    const c = ev.target.closest('[data-cat]'); if (!c) return;
    $('#eCategory').value = c.dataset.cat; renderRecentCats();
  });
  $('#eCategory').addEventListener('change', renderRecentCats);
  $('#eAmount').addEventListener('input', updateTripCalc);
  const odo = () => {
    const a = num($('#eOdoStart').value), b = num($('#eOdoEnd').value);
    if (a >= 0 && b > a) { $('#eAmount').value = Math.round((b - a) * 10) / 10; updateTripCalc(); }
  };
  $('#eOdoStart').addEventListener('input', odo);
  $('#eOdoEnd').addEventListener('input', odo);
  $('#entryForm').addEventListener('submit', ev => { ev.preventDefault(); saveEntry(false); });
  $('#btnSaveAnother').addEventListener('click', () => saveEntry(true));
  $('#btnCancel').addEventListener('click', closeEditor);
  $('#btnDelete').addEventListener('click', deleteEntry);
  for (const id of ['#eCamera', '#eUpload']) $(id).addEventListener('change', async ev => { await addFiles([...ev.target.files]); ev.target.value = ''; });
  $('#receiptGrid').addEventListener('click', ev => {
    const rm = ev.target.closest('[data-remove]');
    if (rm) {
      const id = rm.dataset.remove;
      if (ed.existing.some(r => r.id === id)) { ed.removed.push(id); ed.existing = ed.existing.filter(r => r.id !== id); }
      ed.added = ed.added.filter(r => r.id !== id);
      return renderReceiptGrid();
    }
    const th = ev.target.closest('.thumb'); if (!th) return;
    const r = [...ed.existing, ...ed.added].find(x => x.id === th.dataset.rid);
    if (r.type === 'application/pdf') return window.open(r.url, '_blank');
    $('#viewerImg').src = r.url; $('#viewer').hidden = false;
  });
  $('#viewer').addEventListener('click', () => { $('#viewer').hidden = true; });

  // report
  for (const id of ['#fPeriod', '#fFrom', '#fTo', '#fType', '#fGroup', '#fClient', '#fProject', '#fCategory'])
    $(id).addEventListener('change', () => { $('#requestBanner').hidden = true; renderReport(); });
  $('#btnPdf').addEventListener('click', printReport);
  $('#btnCsv').addEventListener('click', shareCsv);
  $('#btnLink').addEventListener('click', () => copyText(appUrl() + '#report?' + reportParams().toString()));
  $('#btnApplyLink').addEventListener('click', () => {
    const v = $('#pasteLink').value.trim();
    const qs = v.includes('?') ? v.slice(v.indexOf('?') + 1) : v;
    if (applyRequest(qs, true)) { $('#pasteLink').value = ''; $('.paste').open = false; }
    else toast('That doesn\'t look like a request link');
  });

  // settings
  $$('[data-setting]').forEach(inp => inp.addEventListener('change', async () => {
    const k = inp.dataset.setting;
    if (inp.hasAttribute('data-num')) {
      const v = num(inp.value);
      if (!(v >= 0)) { inp.value = settings[k]; return toast('Enter a number'); }
      settings[k] = v;
    } else settings[k] = inp.value.trim();
    await saveSettings(); toast('Saved');
  }));
  $('#rateList').addEventListener('change', saveRatesFromUi);
  $('#rateList').addEventListener('click', ev => {
    const b = ev.target.closest('[data-del-rate]'); if (!b) return;
    b.closest('.rate-row').remove(); saveRatesFromUi();
  });
  $('#btnAddRate').addEventListener('click', () => {
    const last = [...settings.mileRates].sort((a, b) => a.from.localeCompare(b.from)).at(-1);
    const nextYear = String(+last.from.slice(0, 4) + 1) + '-01-01';
    settings.mileRates = [...settings.mileRates, { from: nextYear, rate: last.rate }];
    saveSettings(); renderRates(); toast('Set the new start date and rate');
  });
  $('#eDate').addEventListener('change', updateTripCalc);
  $('#btnIcs').addEventListener('click', downloadIcs);
  $('#btnBackup').addEventListener('click', backup);
  $('#restoreFile').addEventListener('change', ev => { if (ev.target.files[0]) restore(ev.target.files[0]); ev.target.value = ''; });
  $('#btnWipe').addEventListener('click', wipe);
  $('#btnShareRequestPage').addEventListener('click', async () => {
    const url = appUrl() + 'request.html';
    if (navigator.share) { try { await navigator.share({ title: 'Request a report', url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    copyText(url);
  });
  window.addEventListener('hashchange', handleHash);
}

// ---------- start ----------
(async function init() {
  wire();
  try {
    const s = await dbGet('meta', 'settings');
    if (s) { delete s.key; delete s.mileRate; settings = { ...DEFAULTS, ...s }; }
    if (!settings.mileRates?.length) settings.mileRates = DEFAULT_MILE_RATES;
    entries = await dbAll('entries');
    await recalcTrips();
  } catch (err) {
    console.error(err);
    toast('Storage is unavailable. Private browsing may block saving.', 6000);
  }
  show('home');
  handleHash();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
