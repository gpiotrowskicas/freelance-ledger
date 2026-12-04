// First-run walkthrough for new freelancers: where things are, the "what counts" guide, home address,
// favorite categories, and (optionally) a guided first expense. app.js passes in what it needs.
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const addr = s => esc(s).replace(/([+@])/g, '<wbr>$1');   // let long addresses wrap at + and @
const wait = ms => new Promise(r => setTimeout(r, ms));
let api = null, root = null, steps = [], idx = 0, curEl = null, picked = new Set();

function buildSteps() {
  const name = api.name ? `, ${esc(api.name)}` : '';
  const list = [
    { id: 'welcome', title: `Welcome${name}! 👋`, noSkip: true,
      body: '<p>Here\'s a one-minute tour so you know where everything is. Then we\'ll set up a couple of things to save you time later.</p>',
      btns: [['Show me around', 'next', 1], ['Skip for now', 'skip']] },
    { id: 'income', view: 'home', target: '[data-tile=income]', title: 'Got paid? 💵',
      body: '<p>After a set, a hosting spot or a merch sale, tap <strong>Add income</strong>. Note who paid you and how (cash, Venmo, check…).</p>' },
    { id: 'expense', view: 'home', target: '[data-tile=expense]', title: 'Spent money on comedy? 🧾',
      body: '<p>Tap <strong>Add an expense</strong> for things like headshots, a mic, festival fees or your website. Add the receipt while you\'re at it.</p>' },
    { id: 'trip', view: 'home', target: '[data-tile=trip]', title: 'Drove to a gig? 🚗',
      body: '<p>Tap <strong>Add a trip</strong> for drives to shows, open mics and auditions. Enter where you went and the app works out the miles and what they\'re worth.</p>' },
    { id: 'settingsTile', view: 'home', target: '[data-tile=settings]', title: 'Not sure what counts? 📖',
      body: '<p><strong>Settings &amp; info</strong> has your settings, plus a guide to what you should track as a comedian.</p>' },
    { id: 'guide', view: 'settings', target: '#btnGuide', title: 'Start with the guide',
      body: '<p>Tap <strong>What counts</strong> anytime to see what to track: what usually counts, the gray areas to ask about, and what doesn\'t count.</p>' },
    { id: 'home', view: 'settings', target: () => document.querySelector('#sHome')?.closest('.card'), cardTop: true, form: 'home',
      title: 'Where do your drives start? 🏠',
      body: '<p>Save your home address and new trips start there automatically. It stays private to you and your accountant.</p>',
      btns: [['Save', 'saveHome', 1], ['Skip', 'next']] },
    { id: 'stars', view: 'settings', form: 'stars', title: 'Pick your go-to categories ⭐',
      body: '<p>Choose <strong>3 to 5</strong> expense categories you\'ll use most. They show up as one-tap buttons when you add an expense. You can change them anytime in Settings &amp; info.</p>',
      btns: [['Save favorites', 'saveStars', 1], ['Skip', 'next']] },
    { id: 'offer', view: 'home', title: 'Try adding an expense?', noSkip: true,
      body: '<p>Want a quick walkthrough of adding your first expense, including how to handle receipts that come by email?</p>',
      btns: [['Yes, show me', 'next', 1], ['Not now', 'to:allset']] },
    { id: 'x-amount', editor: true, target: '.amount-wrap', title: 'How much? 💲',
      body: '<p>Type what you spent, from the receipt.</p>' },
    { id: 'x-vendor', editor: true, target: '#vendorLabel', title: 'Where?',
      body: '<p>Who you paid, like <em>Guitar Center</em>, <em>Shell</em> or <em>Squarespace</em>. Places you\'ve used before pop up as you type.</p>' },
    { id: 'x-date', editor: true, target: () => document.querySelector('#eDate')?.closest('label'), title: 'When?',
      body: '<p>It starts as today. Change it if you\'re catching up on older receipts.</p>' },
    { id: 'x-cat', editor: true, target: '#catFields', title: 'What was it for?',
      body: '<p>Your favorite categories show as one-tap buttons. Everything else is in the menu. Not sure? Check the guide in Settings &amp; info.</p>' },
    { id: 'x-photo', editor: true, target: '#receiptsWrap', title: 'Paper receipt? 📷',
      body: '<p>Tap <strong>Take photo</strong> to snap it, or <strong>Upload file</strong> for a PDF or screenshot. It\'s saved with the expense, so you can toss the paper.</p>' },
    { id: 'x-email', editor: true, target: '#receiptsWrap', title: 'Receipt came by email? 📧', skipIf: () => !api.receiptsEmail,
      body: `<p>Forward the email to:</p>
        <div class="tour-addr"><code>${addr(api.receiptsEmail)}</code><button type="button" class="btn small" data-tcopy="${esc(api.receiptsEmail)}">Copy</button></div>
        <p class="small">Send it from <strong>${esc(api.email)}</strong>. Within about 5 minutes it shows up on Home as an emailed receipt to match, usually with the amount already filled in.</p>
        <p class="small">Forwarding from a different email? Use your personal address instead:</p>
        <div class="tour-addr"><code>${addr(api.personalEmail)}</code><button type="button" class="btn small" data-tcopy="${esc(api.personalEmail)}">Copy</button></div>
        <p class="muted small">Both are in Settings &amp; info → Email receipts.</p>` },
    { id: 'x-save', editor: true, target: '#editorActions', title: 'Save it ✅',
      body: '<p><strong>Add to my books</strong> counts it right away. If you\'ve linked your accountant, <strong>Send to accountant</strong> has them check it first.</p>' },
    { id: 'x-done', editor: true, title: 'That\'s it! 🎉', noSkip: true,
      body: '<p>Fill this one in now, or tap <strong>Cancel</strong> to come back later.</p><p class="muted small">You can replay this tour anytime from Settings &amp; info.</p>',
      btns: [['Done', 'finish', 1]] },
    { id: 'allset', view: 'home', title: 'You\'re all set! 🎉', noSkip: true,
      body: '<p>Log things as they happen and tax time gets a lot easier.</p><p class="muted small">You can replay this tour anytime from Settings &amp; info.</p>',
      btns: [['Start using the app', 'finish', 1]] },
  ];
  return list.filter(s => !s.skipIf?.());
}

export function startTour(a) {
  stop();
  api = a;
  picked = new Set(api.starred || []);
  steps = buildSteps();
  root = document.createElement('div');
  root.className = 'tour';
  root.innerHTML = `<div class="tour-block"></div><div class="tour-spot" hidden></div>
    <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tourTitle">
      <div class="tour-top"><span class="tour-dots"></span><button type="button" class="link tour-skip" data-tact="skip">Skip tour</button></div>
      <h3 id="tourTitle"></h3><div class="tour-body"></div><div class="tour-form"></div><div class="tour-btns"></div>
    </div>`;
  document.body.append(root);
  root.addEventListener('click', onClick);
  window.addEventListener('resize', place);
  document.addEventListener('scroll', place, true);
  go(0);
}

function stop() {
  if (!root) return;
  root.remove(); root = null; curEl = null;
  window.removeEventListener('resize', place);
  document.removeEventListener('scroll', place, true);
}
function finish() { stop(); api?.done(); }

async function go(i) {
  if (!root) return;
  idx = i;
  const s = steps[i];
  if (!s) return finish();
  if (s.editor && !api.editorOpen()) { await api.openExpense(); await wait(350); }
  else if (!s.editor && api.editorOpen()) api.closeEditor();
  if (s.view && api.currentView() !== s.view) { api.show(s.view); await wait(80); }
  if (!root) return;
  const card = root.querySelector('.tour-card');
  card.querySelector('#tourTitle').innerHTML = s.title;
  card.querySelector('.tour-body').innerHTML = s.body;
  card.querySelector('.tour-skip').hidden = !!s.noSkip;
  card.querySelector('.tour-top').hidden = !!s.noSkip;
  const tourSteps = steps.filter(x => !x.noSkip);
  const n = tourSteps.indexOf(s);
  card.querySelector('.tour-dots').innerHTML = n < 0 ? '' : tourSteps.map((x, k) => `<i class="${k === n ? 'on' : ''}"></i>`).join('');
  card.querySelector('.tour-form').innerHTML = s.form === 'home' ? homeForm() : s.form === 'stars' ? starsForm() : '';
  card.querySelector('.tour-btns').innerHTML = (s.btns || [['Next', 'next', 1]])
    .map(([label, act, primary]) => `<button type="button" class="btn ${primary ? 'primary' : 'ghost'}" data-tact="${act}">${label}</button>`).join('');
  if (s.form === 'stars') updateStars();
  card.scrollTop = 0;
  curEl = typeof s.target === 'function' ? s.target() : s.target ? document.querySelector(s.target) : null;
  card.classList.toggle('force-top', !!s.cardTop);
  if (curEl) curEl.scrollIntoView({ block: 'center', behavior: 'instant' });
  place();
  setTimeout(place, 60);
  setTimeout(place, 300);
  card.querySelector('.tour-btns .primary')?.focus({ preventScroll: true });
}

function place() {
  if (!root) return;
  const spot = root.querySelector('.tour-spot'), card = root.querySelector('.tour-card');
  const el = curEl && curEl.isConnected && curEl.getClientRects().length ? curEl : null;
  root.classList.toggle('dim', !el);
  spot.hidden = !el;
  card.classList.remove('top', 'bottom', 'mid');
  if (!el) { card.classList.add('mid'); return; }
  const r = el.getBoundingClientRect(), p = 6;
  Object.assign(spot.style, { left: `${r.left - p}px`, top: `${r.top - p}px`, width: `${r.width + 2 * p}px`, height: `${r.height + 2 * p}px` });
  const upper = r.top + r.height / 2 < innerHeight / 2;
  card.classList.add(card.classList.contains('force-top') || !upper ? 'top' : 'bottom');
}

function homeForm() {
  return `<input class="tour-input" id="tourHome" placeholder="e.g. 123 Main St, Buffalo, NY" autocomplete="street-address" value="${esc(api.homeAddr || '')}">`;
}
function starsForm() {
  return `<p class="tour-count"></p><div class="tour-chips">${api.cats.map(c =>
    `<button type="button" class="chip${picked.has(c) ? ' on' : ''}" data-tcat="${esc(c)}">${picked.has(c) ? '★' : '☆'} ${esc(c)}</button>`).join('')}</div>`;
}
function updateStars() {
  const n = picked.size, card = root.querySelector('.tour-card');
  card.querySelector('.tour-count').textContent = n === 0 ? 'Tap 3 to 5 categories.' : n < 3 ? `${n} picked. Pick ${3 - n} more.` : `${n} picked${n === 5 ? ' (that\'s the max)' : ''}.`;
  const save = card.querySelector('[data-tact=saveStars]');
  if (save) save.disabled = n < 3 || n > 5;
}

function onClick(ev) {
  const t = ev.target;
  const cat = t.closest('[data-tcat]');
  if (cat) {
    const c = cat.dataset.tcat;
    if (picked.has(c)) picked.delete(c);
    else if (picked.size >= 5) { api.toast('Pick up to 5. Tap one to remove it first.'); return; }
    else picked.add(c);
    cat.classList.toggle('on', picked.has(c));
    cat.textContent = `${picked.has(c) ? '★' : '☆'} ${c}`;
    return updateStars();
  }
  const cp = t.closest('[data-tcopy]'); if (cp) return api.copy(cp.dataset.tcopy, 'Address copied');
  const act = t.closest('[data-tact]')?.dataset.tact;
  if (!act) return;
  if (act === 'next') return go(idx + 1);
  if (act === 'skip') return finish();
  if (act === 'finish') return finish();
  if (act.startsWith('to:')) return go(steps.findIndex(s => s.id === act.slice(3)));
  if (act === 'saveHome') {
    const v = root.querySelector('#tourHome').value.trim();
    if (v) { api.saveHome(v); api.toast('Home address saved'); }
    return go(idx + 1);
  }
  if (act === 'saveStars') {
    api.saveStars([...picked]); api.toast('Favorites saved');
    return go(idx + 1);
  }
}
