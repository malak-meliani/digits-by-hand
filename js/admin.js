// =====================================================================
//  Admin console: load all samples, stats, review (approve / reject),
//  export ZIP. Access is protected by the passphrase checked in Postgres.
// =====================================================================
import { CONFIG, folderFor } from './config.js';
import { store } from './store.js';
import { buildExport, selectRows, overlappingWriters } from './exporter.js';

const $ = (s) => document.querySelector(s);
const PASS_KEY = 'dbh.admin.pass';
const GOAL = 20;          // images per class recommended by the lab (Step 2)
const PAGE = 240;

const S = {
  pass: '',
  rows: [],
  campaign: 'all',
  view: 'digit',
  status: 'pending',
  digit: 'all',
  selected: new Set(),
  shown: PAGE,
  order: [],              // ids currently displayed (for shift-click ranges)
  anchor: null,
};

const nf = new Intl.NumberFormat('en');
const n = (x) => nf.format(x);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const regionNames = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch (_) { return null; } })();
const countryName = (c) => { try { return (regionNames && regionNames.of(c)) || c; } catch (_) { return c; } };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2400);
}

// ---------------------------------------------------------------------
//  Loading / login
// ---------------------------------------------------------------------
async function load(pass) {
  const btn = $('#login-btn');
  btn.disabled = true;
  $('#login-err').hidden = true;
  $('#loaded-info').textContent = 'Loading…';
  try {
    S.rows = await store.adminList(pass, { onProgress: (k) => { $('#loaded-info').textContent = `Loading… ${n(k)} images`; } });
  } catch (e) {
    btn.disabled = false;
    sessionStorage.removeItem(PASS_KEY);
    $('#dash').hidden = true;
    $('#login').hidden = false;
    const err = $('#login-err');
    err.textContent = /passphrase/i.test(e.message) ? 'Wrong passphrase.' : `Could not load the data: ${e.message}`;
    err.hidden = false;
    return;
  }
  btn.disabled = false;
  S.pass = pass;
  if (!store.demo) sessionStorage.setItem(PASS_KEY, pass);
  $('#login').hidden = true;
  $('#dash').hidden = false;
  $('#loaded-info').textContent = `${n(S.rows.length)} images loaded · ${new Date().toLocaleTimeString()}`;
  S.selected.clear();
  buildCampaignFilter();
  buildExportCampaigns();
  renderAll();
}

function campaignsInData() {
  const set = new Set(CONFIG.CAMPAIGNS);
  S.rows.forEach((r) => set.add(r.campaign));
  return [...set];
}

function buildCampaignFilter() {
  const sel = $('#f-campaign');
  const cur = S.campaign;
  sel.innerHTML = '';
  sel.add(new Option('All rounds', 'all'));
  for (const c of campaignsInData()) sel.add(new Option(`${c}  →  ${folderFor(c)}/`, c));
  sel.value = [...sel.options].some((o) => o.value === cur) ? cur : 'all';
  S.campaign = sel.value;
}

const scoped = () => (S.campaign === 'all' ? S.rows : S.rows.filter((r) => r.campaign === S.campaign));
const kept = (rows) => rows.filter((r) => r.status !== 'rejected');

function renderAll() {
  renderTiles();
  renderChart();
  renderBreakdowns();
  renderReviewFilters();
  renderGallery();
  renderExportSummary();
}

// ---------------------------------------------------------------------
//  Stat tiles
// ---------------------------------------------------------------------
function renderTiles() {
  const rows = scoped();
  const k = kept(rows);
  const by = (st) => rows.filter((r) => r.status === st).length;
  const counts = Array.from({ length: 10 }, (_, d) => k.filter((r) => r.digit === d).length);
  const min = Math.min(...counts), max = Math.max(...counts);
  const sets = new Set(k.map((r) => `${r.campaign}|${r.writer_id}|${r.set_index}`)).size;
  const tiles = [
    { label: 'Images', value: n(rows.length), note: `${n(sets)} complete sets` },
    { label: 'Approved', value: n(by('approved')), note: `${pct(by('approved'), rows.length)}% reviewed OK`, dot: 'var(--ok)' },
    { label: 'Pending review', value: n(by('pending')), note: 'not checked yet', dot: 'var(--muted)' },
    { label: 'Rejected', value: n(by('rejected')), note: 'never exported', dot: 'var(--bad)' },
    { label: 'Writers', value: n(new Set(k.map((r) => r.writer_id)).size), note: `${n(new Set(k.map((r) => r.country).filter(Boolean)).size)} countries` },
    { label: 'Class balance', value: max ? (max / Math.max(min, 1)).toFixed(2) : '–', note: `max/min · min ${n(min)}, max ${n(max)}` },
  ];
  const box = $('#tiles');
  box.innerHTML = '';
  for (const t of tiles) {
    const d = el('div', 'tile');
    const lab = el('div', 'label');
    if (t.dot) { const i = el('i', 'ico'); i.style.background = t.dot; lab.appendChild(i); }
    lab.appendChild(document.createTextNode(t.label));
    d.append(lab, el('div', 'value', t.value), el('div', 'note', t.note));
    box.appendChild(d);
  }
}

// ---------------------------------------------------------------------
//  Column chart: images per digit (approved + pending stacked)
// ---------------------------------------------------------------------
function niceStep(range) {
  const raw = range / 4;
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

function digitCounts(rows) {
  return Array.from({ length: 10 }, (_, d) => {
    const r = rows.filter((x) => x.digit === d);
    return {
      d,
      approved: r.filter((x) => x.status === 'approved').length,
      pending: r.filter((x) => x.status === 'pending').length,
      rejected: r.filter((x) => x.status === 'rejected').length,
    };
  });
}

function renderChart() {
  const data = digitCounts(scoped());
  const maxTotal = Math.max(GOAL, ...data.map((c) => c.approved + c.pending));
  const step = Math.max(1, niceStep(maxTotal));
  const yMax = Math.ceil(maxTotal / step) * step;
  const chart = $('#colchart');
  chart.innerHTML = '';
  const plot = el('div', 'plot');
  for (let v = step; v <= yMax; v += step) {
    const g = el('div', 'gridline');
    g.style.bottom = `${(v / yMax) * 100}%`;
    g.appendChild(el('span', '', n(v)));
    plot.appendChild(g);
  }
  const zero = el('div', 'baseline');
  zero.appendChild(Object.assign(el('span', '', '0'), { style: 'position:absolute;right:calc(100% + 8px);top:-0.6em;font-size:.72rem;color:var(--muted)' }));
  plot.appendChild(zero);
  const goal = el('div', 'goal');
  goal.style.bottom = `${(GOAL / yMax) * 100}%`;
  goal.appendChild(el('span', '', `goal ${GOAL}`));
  plot.appendChild(goal);

  const cols = el('div', 'cols');
  for (const c of data) {
    const total = c.approved + c.pending;
    const col = el('div', 'col');
    col.tabIndex = 0;
    col.setAttribute('aria-label', `Digit ${c.d}: ${c.approved} approved, ${c.pending} pending, ${c.rejected} rejected`);
    if (total) col.appendChild(el('div', 'cap', n(total)));
    const stack = el('div', 'stack');
    stack.style.height = `${(total / yMax) * 100}%`;
    if (c.pending) { const p = el('div', 'part s2'); p.style.flex = `${c.pending} 1 0px`; stack.appendChild(p); }
    if (c.approved) { const a = el('div', 'part s1'); a.style.flex = `${c.approved} 1 0px`; stack.appendChild(a); }
    col.appendChild(stack);
    col.appendChild(el('span', 'xlab', String(c.d)));
    const showTip = (e) => tooltip(e, `Digit ${c.d}`, [
      { v: c.approved, label: 'approved', color: 'var(--series-1)' },
      { v: c.pending, label: 'pending', color: 'var(--series-2)' },
      { v: c.rejected, label: 'rejected (excluded)' },
    ]);
    col.addEventListener('pointerenter', showTip);
    col.addEventListener('pointermove', showTip);
    col.addEventListener('focus', showTip);
    col.addEventListener('pointerleave', hideTip);
    col.addEventListener('blur', hideTip);
    cols.appendChild(col);
  }
  plot.appendChild(cols);
  chart.appendChild(plot);
  chart.setAttribute('aria-label', 'Images per digit: ' + data.map((c) => `${c.d}: ${c.approved + c.pending}`).join(', '));

  const table = $('#balance-table');
  table.innerHTML = '<thead><tr><th>Digit</th><th>Approved</th><th>Pending</th><th>Rejected</th><th>Kept</th></tr></thead>';
  const tb = el('tbody');
  for (const c of data) {
    const tr = el('tr');
    [c.d, c.approved, c.pending, c.rejected, c.approved + c.pending].forEach((v) => tr.appendChild(el('td', '', String(v))));
    tb.appendChild(tr);
  }
  table.appendChild(tb);
}

function tooltip(e, title, rows) {
  const tt = $('#tooltip');
  tt.innerHTML = '';
  tt.appendChild(el('div', 'tt-title', title));
  for (const r of rows) {
    const row = el('div', 'tt-row');
    const key = el('i', 'tt-key');
    key.style.background = r.color || 'transparent';
    row.append(key, el('b', '', n(r.v)), el('span', '', r.label));
    tt.appendChild(row);
  }
  tt.hidden = false;
  const rect = e.currentTarget.getBoundingClientRect();
  const x = e.clientX || rect.left + rect.width / 2;
  const y = e.clientY || rect.top + rect.height / 2;
  const w = tt.offsetWidth, h = tt.offsetHeight;
  tt.style.left = `${Math.min(window.innerWidth - w - 8, Math.max(8, x + 14))}px`;
  tt.style.top = `${Math.max(8, y - h - 12)}px`;
}
function hideTip() { $('#tooltip').hidden = true; }

// ---------------------------------------------------------------------
//  Breakdowns (who wrote the digits)
// ---------------------------------------------------------------------
function renderBreakdowns() {
  const rows = kept(scoped());
  const total = rows.length;
  const count = (key, order, label) => {
    const m = new Map();
    rows.forEach((r) => { const k = r[key] || ''; m.set(k, (m.get(k) || 0) + 1); });
    let items = [...m.entries()].map(([k, v]) => ({ k, v, name: label(k) }));
    if (order) items.sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k));
    else items.sort((a, b) => b.v - a.v);
    return items;
  };
  const groups = [
    { title: 'Handedness', items: count('handedness', ['right', 'left', 'ambidextrous'], (k) => ({ right: 'Right-handed', left: 'Left-handed', ambidextrous: 'Ambidextrous' }[k] || k)) },
    { title: 'Input device', items: count('input_device', ['touch', 'pen', 'mouse', 'unknown', ''], (k) => ({ touch: 'Finger (touch)', pen: 'Stylus', mouse: 'Mouse', unknown: 'Unknown' }[k] || 'Unknown')) },
    { title: 'Age range', items: count('age_range', ['under18', '18-24', '25-34', '35-44', '45-54', '55plus', ''], (k) => ({ under18: 'Under 18', '55plus': '55+', '': 'Not given' }[k] || k)) },
    { title: 'Country', items: (() => {
      const all = count('country', null, (k) => (k ? countryName(k) : 'Not given'));
      const given = all.filter((i) => i.k), none = all.filter((i) => !i.k);
      const top = given.slice(0, 6);
      const other = given.slice(6).reduce((s, i) => s + i.v, 0);
      return [...top, ...(other ? [{ k: 'other', v: other, name: `Other (${given.length - 6})` }] : []), ...none];
    })() },
  ];
  const box = $('#breakdowns');
  box.innerHTML = '';
  for (const g of groups) {
    const d = el('div', 'bd');
    d.appendChild(el('h3', '', g.title));
    if (!g.items.length) d.appendChild(el('p', 'bd-empty', 'No data yet'));
    for (const it of g.items) {
      const row = el('div', 'bd-row');
      const val = el('span', 'val', n(it.v));
      val.appendChild(el('small', '', ` · ${pct(it.v, total)}%`));
      const track = el('div', 'track');
      const bar = el('div', 'bar');
      bar.style.width = `${total ? (it.v / total) * 100 : 0}%`;
      track.appendChild(bar);
      row.append(el('span', 'name', it.name), val, track);
      d.appendChild(row);
    }
    box.appendChild(d);
  }
}

// ---------------------------------------------------------------------
//  Review gallery
// ---------------------------------------------------------------------
function renderReviewFilters() {
  const rows = scoped();
  $('#f-status').querySelectorAll('.seg-btn').forEach((b) => {
    const st = b.dataset.status;
    const k = st === 'all' ? rows.length : rows.filter((r) => r.status === st).length;
    b.innerHTML = '';
    b.append(document.createTextNode(st[0].toUpperCase() + st.slice(1)), el('span', 'n', n(k)));
    b.classList.toggle('active', st === S.status);
  });
  const chips = $('#f-digit');
  chips.hidden = S.view === 'writer';
  chips.innerHTML = '';
  for (const d of ['all', 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    const c = el('button', 'chip', d === 'all' ? 'All digits' : String(d));
    c.type = 'button';
    c.classList.toggle('active', String(S.digit) === String(d));
    c.addEventListener('click', () => { S.digit = d; S.shown = PAGE; renderReviewFilters(); renderGallery(); });
    chips.appendChild(c);
  }
}

function filtered() {
  let rows = scoped();
  if (S.status !== 'all') rows = rows.filter((r) => r.status === S.status);
  if (S.view === 'digit' && S.digit !== 'all') rows = rows.filter((r) => r.digit === Number(S.digit));
  return rows;
}

function thumb(r) {
  const b = el('button', `thumb ${r.status}${S.selected.has(r.id) ? ' sel' : ''}`);
  b.type = 'button';
  b.dataset.id = r.id;
  b.title = `Digit ${r.digit} · ${r.handedness} · ${r.input_device || '?'} · ${r.country || '–'} · ${r.campaign} · ${new Date(r.created_at).toLocaleString()}`;
  b.setAttribute('aria-pressed', S.selected.has(r.id) ? 'true' : 'false');
  b.setAttribute('aria-label', `Digit ${r.digit}, ${r.status}`);
  const img = new Image();
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = '';
  img.src = r.image_png;
  b.append(img, el('span', 'd', String(r.digit)));
  if (r.status !== 'pending') b.appendChild(el('span', 'st', r.status === 'approved' ? '✓' : '✕'));
  return b;
}

function renderGallery() {
  const g = $('#gallery');
  g.innerHTML = '';
  g.classList.toggle('by-writer', S.view === 'writer');
  const rows = filtered();
  S.order = [];
  if (!rows.length) {
    g.appendChild(el('div', 'gallery-empty', S.status === 'pending' ? 'Nothing left to review here 🎉' : 'No images match these filters.'));
    $('#btn-more').hidden = true;
    updateSelInfo();
    return;
  }
  if (S.view === 'digit') {
    const list = rows.slice().sort((a, b) => a.digit - b.digit || (a.created_at < b.created_at ? -1 : 1));
    const page = list.slice(0, S.shown);
    page.forEach((r) => { g.appendChild(thumb(r)); S.order.push(r.id); });
    $('#btn-more').hidden = list.length <= S.shown;
    $('#btn-more').textContent = `Show more (${n(list.length - page.length)} left)`;
  } else {
    const groups = new Map();
    for (const r of rows) {
      const key = `${r.campaign}|${r.writer_id}|${r.set_index}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const list = [...groups.values()].sort((a, b) => (a[0].created_at < b[0].created_at ? -1 : 1));
    const nGroups = Math.max(1, Math.floor(S.shown / 10));
    for (const grp of list.slice(0, nGroups)) {
      const r0 = grp[0];
      const row = el('div', 'wrow');
      const info = el('div', 'wrow-info');
      info.appendChild(el('b', '', `Writer ${r0.writer_id.slice(0, 6)} · set ${r0.set_index}`));
      info.appendChild(el('div', '', `${r0.handedness} · ${r0.input_device || '?'} · ${r0.country ? countryName(r0.country) : 'no country'}${r0.age_range ? ' · ' + r0.age_range : ''}`));
      info.appendChild(el('div', '', `${r0.campaign} · ${new Date(r0.created_at).toLocaleDateString()}`));
      const selRow = el('button', '', 'Select this set');
      selRow.type = 'button';
      selRow.addEventListener('click', () => { grp.forEach((r) => S.selected.add(r.id)); renderGallery(); });
      info.appendChild(selRow);
      row.appendChild(info);
      for (let d = 0; d < 10; d++) {
        const r = grp.find((x) => x.digit === d);
        if (r) { row.appendChild(thumb(r)); S.order.push(r.id); } else row.appendChild(el('div', 'empty'));
      }
      g.appendChild(row);
    }
    $('#btn-more').hidden = list.length <= nGroups;
    $('#btn-more').textContent = `Show more (${n(list.length - nGroups)} sets left)`;
  }
  updateSelInfo();
}

function updateSelInfo() {
  // drop selections that are no longer loaded
  const ids = new Set(S.rows.map((r) => r.id));
  for (const id of S.selected) if (!ids.has(id)) S.selected.delete(id);
  $('#sel-info').textContent = `${n(S.selected.size)} selected`;
  $('#bulk').querySelectorAll('[data-act]').forEach((b) => { b.disabled = !S.selected.size; });
}

function onGalleryClick(e) {
  const b = e.target.closest('.thumb');
  if (!b) return;
  const id = b.dataset.id;
  if (e.shiftKey && S.anchor && S.order.includes(S.anchor)) {
    const a = S.order.indexOf(S.anchor), z = S.order.indexOf(id);
    const [lo, hi] = a < z ? [a, z] : [z, a];
    for (let i = lo; i <= hi; i++) S.selected.add(S.order[i]);
  } else {
    if (S.selected.has(id)) S.selected.delete(id); else S.selected.add(id);
    S.anchor = id;
  }
  $('#gallery').querySelectorAll('.thumb').forEach((t) => {
    const on = S.selected.has(t.dataset.id);
    t.classList.toggle('sel', on);
    t.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  updateSelInfo();
}

async function setStatus(status) {
  const ids = [...S.selected];
  if (!ids.length) return;
  const btns = $('#bulk').querySelectorAll('button');
  btns.forEach((b) => { b.disabled = true; });
  try {
    await store.adminSetStatus(S.pass, ids, status);
  } catch (e) {
    toast(`Update failed: ${e.message}`);
    btns.forEach((b) => { b.disabled = false; });
    updateSelInfo();
    return;
  }
  const set = new Set(ids);
  const now = new Date().toISOString();
  S.rows.forEach((r) => { if (set.has(r.id)) { r.status = status; r.reviewed_at = status === 'pending' ? null : now; } });
  S.selected.clear();
  btns.forEach((b) => { b.disabled = false; });
  toast(`${n(ids.length)} image${ids.length > 1 ? 's' : ''} → ${status}`);
  const y = window.scrollY;
  renderAll();
  window.scrollTo(0, y);
}

// ---------------------------------------------------------------------
//  Export
// ---------------------------------------------------------------------
function buildExportCampaigns() {
  const box = $('#x-campaigns');
  box.innerHTML = '';
  for (const c of campaignsInData()) {
    const has = S.rows.some((r) => r.campaign === c);
    const lab = el('label');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.value = c;
    cb.checked = has;
    lab.append(cb, document.createTextNode(` ${c} → `), el('code', '', `${folderFor(c)}/`));
    lab.appendChild(el('span', 'muted', ` (${n(S.rows.filter((r) => r.campaign === c).length)} images)`));
    box.appendChild(lab);
  }
}

function exportOptions() {
  const statuses = [];
  if ($('#x-approved').checked) statuses.push('approved');
  if ($('#x-pending').checked) statuses.push('pending');
  return {
    campaigns: [...$('#x-campaigns').querySelectorAll('input:checked')].map((i) => i.value),
    statuses,
    independent: $('#x-indep').checked,
    balance: $('#x-balance').checked,
    imageStyle: document.querySelector('input[name="x-style"]:checked').value,
    withNpz: $('#x-npz').checked,
    withStrokes: $('#x-strokes').checked,
  };
}

function renderExportSummary() {
  const o = exportOptions();
  const sel = selectRows(S.rows, o);
  const noIndep = selectRows(S.rows, { ...o, independent: false, balance: false });
  const dropped = overlappingWriters(noIndep).size;
  $('#x-indep-n').textContent = dropped ? `(drops ${n(dropped)} images)` : '(no overlap found)';
  const byFolder = new Map();
  sel.forEach((r) => { const f = folderFor(r.campaign); byFolder.set(f, (byFolder.get(f) || 0) + 1); });
  const parts = [...byFolder.entries()].map(([f, k]) => `${f}/ ${n(k)}`).join(' · ');
  let msg = sel.length ? `${n(sel.length)} images → ${parts}` : 'Nothing to export with these options.';
  if (!sel.length && o.statuses.length === 1 && o.statuses[0] === 'approved' && S.rows.some((r) => r.status === 'pending')) {
    msg += ' No image is approved yet: review them above, or tick "still pending review".';
  }
  $('#x-summary').textContent = msg;
  $('#btn-export').disabled = !sel.length;
}

async function doExport() {
  const o = exportOptions();
  const rows = selectRows(S.rows, o);
  if (!rows.length) return;
  const bar = $('#x-progress');
  const fill = bar.firstElementChild;
  const btn = $('#btn-export');
  $('#x-err').hidden = true;
  btn.disabled = true;
  bar.hidden = false;
  fill.style.width = '0%';
  try {
    let strokesById = null;
    if (o.withStrokes) {
      $('#x-summary').textContent = 'Downloading pen strokes…';
      const full = await store.adminList(S.pass, { withStrokes: true });
      strokesById = new Map(full.map((r) => [r.id, r.strokes]));
    }
    $('#x-summary').textContent = 'Building ZIP…';
    const blob = await buildExport(rows, { ...o, strokesById }, (p) => { fill.style.width = `${Math.round(p * 100)}%`; });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `digits_dataset_${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    toast(`ZIP ready: ${(blob.size / 1048576).toFixed(1)} MB`);
  } catch (e) {
    console.error(e);
    $('#x-err').textContent = `Export failed: ${e.message}`;
    $('#x-err').hidden = false;
  }
  btn.disabled = false;
  setTimeout(() => { bar.hidden = true; }, 800);
  renderExportSummary();
}

// ---------------------------------------------------------------------
//  Wiring
// ---------------------------------------------------------------------
$('#login-form').addEventListener('submit', (e) => { e.preventDefault(); load($('#pass').value); });
$('#f-campaign').addEventListener('change', (e) => { S.campaign = e.target.value; S.shown = PAGE; renderAll(); });
$('#btn-reload').addEventListener('click', () => load(S.pass));
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
  S.view = b.dataset.view;
  S.shown = PAGE;
  document.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === b));
  renderReviewFilters();
  renderGallery();
}));
$('#f-status').addEventListener('click', (e) => {
  const b = e.target.closest('[data-status]');
  if (!b) return;
  S.status = b.dataset.status;
  S.shown = PAGE;
  renderReviewFilters();
  renderGallery();
});
$('#gallery').addEventListener('click', onGalleryClick);
$('#bulk').querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => setStatus(b.dataset.act)));
$('#btn-sel-page').addEventListener('click', () => { S.order.forEach((id) => S.selected.add(id)); renderGallery(); });
$('#btn-sel-none').addEventListener('click', () => { S.selected.clear(); renderGallery(); });
$('#btn-more').addEventListener('click', () => { S.shown += PAGE; renderGallery(); });
$('#export').addEventListener('change', renderExportSummary);
$('#btn-export').addEventListener('click', doExport);
document.addEventListener('keydown', (e) => {
  if ($('#dash').hidden || e.target.closest('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  const map = { a: 'approved', r: 'rejected', p: 'pending' };
  if (map[e.key] && S.selected.size) { e.preventDefault(); setStatus(map[e.key]); }
});
$('#btn-demo-clear').addEventListener('click', () => {
  if (!confirm('Delete all demo drawings stored in this browser?')) return;
  store.demoClear();
  load('demo');
});

// boot
const pill = $('#mode-pill');
if (store.demo) {
  pill.textContent = 'Demo mode · data from this browser';
  pill.classList.add('demo');
  $('#demo-tools').hidden = false;
  load('demo');
} else {
  pill.textContent = 'Supabase';
  const saved = sessionStorage.getItem(PASS_KEY);
  if (saved) load(saved);
  else { $('#login').hidden = false; $('#pass').focus(); }
}
