// =====================================================================
//  Contributor app: profile -> write 0..9 -> review -> submit -> thanks
// =====================================================================
import { CONFIG, getCampaign } from './config.js';
import { LANGS, detectLang, setLang, getLang, t, applyI18n, fmt } from './i18n.js';
import { InkPad, renderPNG, renderThumb, inkStats, serializeStrokes } from './ink.js';
import { store, uuid } from './store.js';
import { COUNTRY_CODES } from './countries.js';

const $ = (sel) => document.querySelector(sel);
const LS = { writer: 'dbh.writer', profile: 'dbh.profile', sets: 'dbh.sets', total: 'dbh.total', lang: 'dbh.lang' };
const MIN_SIZE = 0.25;     // digit must span at least 25% of the box
const MIN_LENGTH = 0.15;   // total stroke length (box = 1)

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* private mode */ } },
};

const state = {
  writerId: ls.get(LS.writer) || (() => { const id = uuid(); ls.set(LS.writer, id); return id; })(),
  profile: (() => { try { return JSON.parse(ls.get(LS.profile) || '{}'); } catch (_) { return {}; } })(),
  setIndex: (Number(ls.get(LS.sets)) || 0) + 1,
  campaign: getCampaign(),
  current: 0,
  drawings: Array(10).fill(null),
  fromReview: false,
  submitted: false,
  sending: false,
  screen: 'home',
};

// ---------------------------------------------------------------------
//  Language
// ---------------------------------------------------------------------
function initLang() {
  const sel = $('#lang-select');
  for (const l of LANGS) sel.add(new Option(l.name, l.code));
  setLang(detectLang(ls.get(LS.lang)));
  sel.value = getLang();
  sel.addEventListener('change', () => {
    ls.set(LS.lang, sel.value);
    setLang(sel.value);
    refreshTexts();
  });
}

function refreshTexts() {
  applyI18n();
  buildCountries();
  $('#brand-name').textContent = CONFIG.APP_NAME;
  $('#footer').textContent = CONFIG.TEAM_LINE;
  if (state.screen === 'draw') updateDrawTexts();
  if (state.screen === 'thanks') updateThanksTexts();
}

// ---------------------------------------------------------------------
//  Profile form
// ---------------------------------------------------------------------
function guessRegion() {
  for (const l of navigator.languages || []) {
    const m = String(l).match(/-([A-Z]{2})$/i);
    if (m && COUNTRY_CODES.includes(m[1].toUpperCase())) return m[1].toUpperCase();
  }
  return null;
}

function buildCountries() {
  const sel = $('#country');
  const cur = sel.value || state.profile.country || '';
  let names = null;
  try { names = new Intl.DisplayNames([getLang()], { type: 'region' }); } catch (_) { /* old browser */ }
  const name = (c) => { try { return (names && names.of(c)) || c; } catch (_) { return c; } };
  const items = COUNTRY_CODES.map((c) => ({ c, n: name(c) })).sort((a, b) => a.n.localeCompare(b.n, getLang()));
  sel.innerHTML = '';
  sel.add(new Option(t('prefer_not'), ''));
  const guess = guessRegion();
  if (guess) {
    sel.add(new Option(name(guess), guess));
    const sep = new Option('──────────', '');
    sep.disabled = true;
    sel.add(sep);
  }
  for (const it of items) sel.add(new Option(it.n, it.c));
  sel.value = cur;
}

function initForm() {
  const form = $('#profile-form');
  const p = state.profile;
  if (p.handedness) { const r = form.querySelector(`input[value="${p.handedness}"]`); if (r) r.checked = true; }
  if (p.age_range) $('#age').value = p.age_range;
  form.addEventListener('change', () => $('#hand-error').hidden = true);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const hand = form.querySelector('input[name="hand"]:checked');
    if (!hand) {
      $('#hand-error').hidden = false;
      const f = $('#hand-field');
      f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake');
      return;
    }
    state.profile = { handedness: hand.value, age_range: $('#age').value || null, country: $('#country').value || null };
    ls.set(LS.profile, JSON.stringify(state.profile));
    startSet(state.drawings.some(Boolean) && !state.submitted);
  });
}

// ---------------------------------------------------------------------
//  Screens + history (so the phone "back" button works between steps)
// ---------------------------------------------------------------------
function show(name, { push = true } = {}) {
  state.screen = name;
  for (const s of ['home', 'draw', 'review', 'thanks']) $('#screen-' + s).hidden = s !== name;
  document.body.classList.toggle('drawing', name === 'draw');
  if (push) history.pushState({ screen: name }, '');
  window.scrollTo(0, 0);
  const focusEl = name === 'review' ? $('#review-title') : name === 'thanks' ? $('#thanks-title') : null;
  if (focusEl) focusEl.focus({ preventScroll: true });
}

window.addEventListener('popstate', (e) => {
  let target = (e.state && e.state.screen) || 'home';
  if (state.submitted && (target === 'draw' || target === 'review')) {
    target = 'home';
    history.replaceState({ screen: 'home' }, '');
  }
  if (target === 'draw') { show('draw', { push: false }); showDigit(state.current); return; }
  if (target === 'review') {
    if (!state.drawings.every(Boolean)) { show('draw', { push: false }); showDigit(firstMissing()); return; }
    buildReview(); show('review', { push: false }); return;
  }
  show(target, { push: false });
});

// ---------------------------------------------------------------------
//  Drawing
// ---------------------------------------------------------------------
const pad = new InkPad($('#pad'), { onChange: onPadChange });

function buildProgress() {
  const ol = $('#progress');
  ol.innerHTML = '';
  for (let d = 0; d < 10; d++) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.digit = d;
    b.innerHTML = `<span>${d}</span><canvas></canvas>`;
    b.addEventListener('click', () => {
      if (b.disabled) return;
      commitCurrent();
      showDigit(d);
    });
    li.appendChild(b);
    ol.appendChild(li);
  }
}

function firstMissing() {
  const i = state.drawings.findIndex((d) => !d);
  return i < 0 ? 9 : i;
}

function updateProgress() {
  const reach = firstMissing();
  $('#progress').querySelectorAll('button').forEach((b) => {
    const d = Number(b.dataset.digit);
    const snap = d === state.current ? pad.snapshot() : state.drawings[d];
    b.classList.toggle('done', !!snap);
    b.classList.toggle('current', d === state.current);
    b.disabled = !(snap || d <= reach || d === state.current);
    b.setAttribute('aria-label', String(d));
    const c = b.querySelector('canvas');
    if (snap) renderThumb(c, snap.strokes.map((s) => s.pts));
    else c.getContext('2d').clearRect(0, 0, c.width, c.height);
  });
}

function updateDrawTexts() {
  const d = state.current;
  $('#prompt-count').textContent = `${d + 1} / 10`;
  const tip = $('#style-tip');
  if (state.setIndex >= 2) {
    tip.hidden = false;
    tip.textContent = `${t('style_title', { n: state.setIndex })} ${t('s' + d)}`;
  } else tip.hidden = true;
  const last = d === 9 || state.fromReview;
  $('#next-label').textContent = last ? t('review_btn') : t('next');
}

function showDigit(d) {
  state.current = d;
  pad.load(state.drawings[d]);
  const pd = $('#prompt-digit');
  pd.textContent = String(d);
  pd.classList.remove('pop'); void pd.offsetWidth; pd.classList.add('pop');
  $('#pad-msg').textContent = '';
  updateDrawTexts();
  updateProgress();
  fitPad();
}

// Make the drawing box as big as possible while keeping the buttons on screen (phones, landscape)
function fitPad() {
  if (state.screen !== 'draw') return;
  const box = $('#pad-box');
  box.style.width = '';
  box.style.minWidth = '';
  const landscape = matchMedia('(orientation: landscape) and (max-height: 520px)').matches;
  const top = box.getBoundingClientRect().top + window.scrollY;
  const controls = document.querySelector('#screen-draw .controls');
  const below = landscape ? 14 : $('#pad-msg').offsetHeight + 12 + controls.offsetHeight + 6 + 12;
  const maxW = landscape ? 460 : box.parentElement.clientWidth;
  const size = Math.round(Math.max(200, Math.min(460, maxW, window.innerHeight - top - below)));
  box.style.width = `${size}px`;
  box.style.minWidth = '0';
}
let fitRaf = 0;
const scheduleFit = () => { cancelAnimationFrame(fitRaf); fitRaf = requestAnimationFrame(fitPad); };
window.addEventListener('resize', scheduleFit);
window.addEventListener('orientationchange', () => setTimeout(fitPad, 250));

function commitCurrent() {
  state.drawings[state.current] = pad.snapshot();
}

function onPadChange() {
  $('#pad-box').classList.toggle('has-ink', !pad.isEmpty);
  $('#btn-undo').disabled = pad.isEmpty;
  $('#btn-clear').disabled = pad.isEmpty;
  if (!pad.isEmpty) $('#pad-msg').textContent = '';
  if (state.screen === 'draw') updateProgress();
}

function flash(msg) {
  const m = $('#pad-msg');
  m.textContent = msg;
  const box = $('#pad-box');
  box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
}

function next() {
  const s = inkStats(pad.paths);
  if (!s.points || s.length < MIN_LENGTH && s.maxDim < MIN_SIZE) return flash(t('too_little'));
  if (s.maxDim < MIN_SIZE) return flash(t('too_small'));
  commitCurrent();
  if (state.fromReview || state.current === 9) {
    state.fromReview = false;
    const miss = state.drawings.findIndex((x) => !x);
    if (miss >= 0) return showDigit(miss);
    buildReview();
    return show('review');
  }
  showDigit(state.current + 1);
}

function back() {
  commitCurrent();
  if (state.current > 0 && !state.fromReview) return showDigit(state.current - 1);
  if (state.fromReview) { state.fromReview = false; buildReview(); return show('review'); }
  history.back();
}

function startSet(resume) {
  state.submitted = false;
  state.fromReview = false;
  if (!resume) state.drawings = Array(10).fill(null);
  show('draw');
  showDigit(resume ? firstMissing() : 0);
}

function initDraw() {
  buildProgress();
  $('#btn-next').addEventListener('click', next);
  $('#btn-back').addEventListener('click', back);
  $('#btn-undo').addEventListener('click', () => pad.undo());
  $('#btn-clear').addEventListener('click', () => pad.clear());
  document.addEventListener('keydown', (e) => {
    if (state.screen !== 'draw' || e.target.closest('select, input, textarea')) return;
    if (e.key === 'Enter') { e.preventDefault(); next(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); pad.undo(); }
    else if (e.key === 'Backspace') { e.preventDefault(); pad.undo(); }
    else if (e.key === 'Escape') { e.preventDefault(); pad.clear(); }
  });
}

// ---------------------------------------------------------------------
//  Review + submit
// ---------------------------------------------------------------------
function buildReview() {
  const grid = $('#review-grid');
  grid.innerHTML = '';
  $('#send-error').hidden = true;
  state.drawings.forEach((snap, d) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'review-tile';
    b.style.animationDelay = `${d * 35}ms`;
    b.setAttribute('aria-label', `${t('redraw')} ${d}`);
    b.innerHTML = `<canvas></canvas><span class="tag">${d}</span><span class="redo">${t('redraw')}</span>`;
    b.addEventListener('click', () => {
      state.fromReview = true;
      show('draw');
      showDigit(d);
    });
    grid.appendChild(b);
    requestAnimationFrame(() => renderThumb(b.querySelector('canvas'), snap ? snap.strokes.map((s) => s.pts) : []));
  });
}

async function submit() {
  if (state.sending) return;
  const miss = state.drawings.findIndex((x) => !x);
  if (miss >= 0) { show('draw'); return showDigit(miss); }
  state.sending = true;
  const btn = $('#btn-submit');
  btn.disabled = true;
  $('#submit-label').textContent = t('sending');
  $('#send-error').hidden = true;

  const p = state.profile;
  const rows = state.drawings.map((snap, digit) => {
    const paths = snap.strokes.map((s) => s.pts);
    return {
      campaign: state.campaign,
      writer_id: state.writerId,
      set_index: state.setIndex,
      digit,
      handedness: p.handedness,
      age_range: p.age_range || null,
      country: p.country || null,
      input_device: snap.device,
      ui_lang: getLang(),
      image_png: renderPNG(paths),
      strokes: serializeStrokes(paths),
      draw_ms: Math.min(snap.drawMs, 3600000),
    };
  });

  try {
    await store.saveSet(rows);
  } catch (err) {
    console.error(err);
    const box = $('#send-error');
    box.textContent = t('send_error') + (err && err.message ? ` (${err.message})` : '');
    box.hidden = false;
    state.sending = false;
    btn.disabled = false;
    $('#submit-label').textContent = t('submit');
    return;
  }

  ls.set(LS.sets, String(state.setIndex));
  ls.set(LS.total, String((Number(ls.get(LS.total)) || 0) + 10));
  state.submitted = true;
  state.sending = false;
  btn.disabled = false;
  $('#submit-label').textContent = t('submit');
  buildThanks();
  show('thanks');
  history.replaceState({ screen: 'thanks' }, '');
  confetti();
  loadStats();
}

// ---------------------------------------------------------------------
//  Thanks
// ---------------------------------------------------------------------
function updateThanksTexts() {
  $('#thanks-total').textContent = t('thanks_total', { n: fmt(Number(ls.get(LS.total)) || 10) });
}

function buildThanks() {
  updateThanksTexts();
  const box = $('#thanks-digits');
  box.innerHTML = '';
  state.drawings.forEach((snap, d) => {
    const c = document.createElement('canvas');
    c.style.animationDelay = `${200 + d * 45}ms`;
    box.appendChild(c);
    requestAnimationFrame(() => renderThumb(c, snap.strokes.map((s) => s.pts)));
  });
}

function shareUrl() {
  const u = new URL(location.href);
  u.hash = '';
  u.search = state.campaign !== CONFIG.CAMPAIGNS[0] ? `?c=${state.campaign}` : '';
  return u.toString();
}

async function share() {
  const url = shareUrl();
  if (navigator.share) {
    try { await navigator.share({ title: CONFIG.APP_NAME, text: t('share_text'), url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(`${t('share_text')} ${url}`); } catch (_) { prompt('Copy:', url); return; }
  toast(t('copied'));
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2200);
}

function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = $('#confetti');
  const ctx = c.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  c.width = innerWidth * dpr; c.height = innerHeight * dpr;
  const colors = ['#ff5a2b', '#2b54e0', '#ffcf3d', '#16a36a', '#ff8fb1'];
  const glyphs = '0123456789';
  const parts = Array.from({ length: 90 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 120, y: innerHeight * 0.35,
    vx: (Math.random() - 0.5) * 13, vy: -Math.random() * 13 - 4,
    r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
    s: 6 + Math.random() * 8, color: colors[(Math.random() * colors.length) | 0],
    g: Math.random() < 0.35 ? glyphs[(Math.random() * 10) | 0] : null,
  }));
  const t0 = performance.now();
  (function frame(now) {
    const el = now - t0;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of parts) {
      p.vy += 0.38; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.globalAlpha = Math.max(0, 1 - el / 2600);
      ctx.fillStyle = p.color;
      if (p.g) { ctx.font = `700 ${p.s * 2.2}px Caveat, cursive`; ctx.fillText(p.g, 0, 0); }
      else ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      ctx.restore();
    }
    if (el < 2600) requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, innerWidth, innerHeight);
  })(t0);
}

// ---------------------------------------------------------------------
//  Stats on the home page
// ---------------------------------------------------------------------
async function loadStats() {
  try {
    const s = await store.stats();
    if (!s || !s.samples) return;
    $('#stat-digits').textContent = fmt(s.samples);
    $('#stat-writers').textContent = fmt(s.writers);
    $('#stat-countries').textContent = fmt(s.countries);
    $('#stats').hidden = false;
  } catch (e) {
    console.warn('Stats unavailable:', e.message);
  }
}

// ---------------------------------------------------------------------
//  Boot
// ---------------------------------------------------------------------
initLang();
initForm();
initDraw();
refreshTexts();
$('#demo-banner').hidden = !store.demo;
$('#btn-review-back').addEventListener('click', () => { show('draw'); showDigit(9); });
$('#btn-submit').addEventListener('click', submit);
$('#btn-again').addEventListener('click', () => {
  state.setIndex = (Number(ls.get(LS.sets)) || 0) + 1;
  startSet(false);
});
$('#btn-share').addEventListener('click', share);
window.addEventListener('beforeunload', (e) => {
  if (!state.submitted && state.drawings.some(Boolean) && state.screen !== 'home') { e.preventDefault(); e.returnValue = ''; }
});
history.replaceState({ screen: 'home' }, '');
loadStats();
