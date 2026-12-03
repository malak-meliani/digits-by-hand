// =====================================================================
//  Ink: capture strokes with Pointer Events, render them, and turn them
//  into images (280x280 "scan" PNG and 28x28 MNIST-style arrays).
// =====================================================================

export const PEN_RATIO = 0.075;   // stroke width as a fraction of the box size (marker-like, close to MNIST)
export const EXPORT_SIZE = 280;   // stored PNG size = 10x MNIST

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ---------------------------------------------------------------------
//  Drawing pad
// ---------------------------------------------------------------------
export class InkPad {
  constructor(canvas, { onChange, color } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onChange = onChange || (() => {});
    this.color = color || '#15181f';
    this.strokes = [];      // [{ type: 'mouse'|'touch'|'pen', pts: [[x, y, t], ...] }]
    this.active = null;     // pointerId currently drawing
    this.t0 = null;         // timestamp of the first point
    this.penSeen = false;   // once a stylus is used, ignore touches (palm rejection)
    this.enabled = true;
    this._raf = 0;
    this._bind();
    this.resize();
    if ('ResizeObserver' in window) new ResizeObserver(() => this.resize()).observe(canvas);
    else window.addEventListener('resize', () => this.resize());
  }

  _bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this._down(e));
    c.addEventListener('pointermove', (e) => this._move(e));
    c.addEventListener('pointerup', (e) => this._up(e));
    c.addEventListener('pointercancel', (e) => this._up(e));
    c.addEventListener('lostpointercapture', (e) => this._up(e));
    c.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    c.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _pos(e) {
    const r = this.canvas.getBoundingClientRect();
    return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)];
  }

  _down(e) {
    if (!this.enabled || this.active !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerType === 'pen') this.penSeen = true;
    else if (e.pointerType === 'touch' && this.penSeen) return;
    e.preventDefault();
    try { this.canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    this.active = e.pointerId;
    if (this.t0 === null) this.t0 = e.timeStamp;
    const [x, y] = this._pos(e);
    this.strokes.push({ type: e.pointerType || 'unknown', pts: [[x, y, Math.max(0, e.timeStamp - this.t0)]] });
    this._schedule();
  }

  _move(e) {
    if (e.pointerId !== this.active) return;
    e.preventDefault();
    const s = this.strokes[this.strokes.length - 1];
    const list = (e.getCoalescedEvents && e.getCoalescedEvents()) || [];
    for (const ev of list.length ? list : [e]) {
      const [x, y] = this._pos(ev);
      const last = s.pts[s.pts.length - 1];
      if (Math.abs(x - last[0]) + Math.abs(y - last[1]) < 0.003) continue;
      s.pts.push([x, y, Math.max(last[2], ev.timeStamp - this.t0)]);
    }
    this._schedule();
  }

  _up(e) {
    if (e.pointerId !== this.active) return;
    this.active = null;
    this._schedule();
    this.onChange(this);
  }

  _schedule() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.redraw(); });
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (r.width < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.round(r.width * dpr);
    if (this.canvas.width !== w) {
      this.canvas.width = w;
      this.canvas.height = w;
    }
    this.redraw();
  }

  redraw() {
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawStrokes(ctx, this.paths, canvas.width, this.color);
  }

  get paths() { return this.strokes.map((s) => s.pts); }
  get isEmpty() { return this.strokes.length === 0; }

  undo() {
    if (this.active !== null) return;
    this.strokes.pop();
    if (!this.strokes.length) this.t0 = null;
    this.redraw();
    this.onChange(this);
  }

  clear() {
    this.active = null;
    this.strokes = [];
    this.t0 = null;
    this.redraw();
    this.onChange(this);
  }

  // Save / restore the drawing of one digit
  snapshot() {
    if (!this.strokes.length) return null;
    const counts = {};
    let tEnd = 0;
    for (const s of this.strokes) {
      counts[s.type] = (counts[s.type] || 0) + s.pts.length;
      tEnd = Math.max(tEnd, s.pts[s.pts.length - 1][2]);
    }
    const device = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    return {
      strokes: this.strokes.map((s) => ({ type: s.type, pts: s.pts.map((p) => p.slice()) })),
      device: ['mouse', 'touch', 'pen'].includes(device) ? device : 'unknown',
      drawMs: Math.round(tEnd),
    };
  }

  load(snap) {
    this.active = null;
    this.strokes = snap ? snap.strokes.map((s) => ({ type: s.type, pts: s.pts.map((p) => p.slice()) })) : [];
    this.t0 = null;
    if (this.strokes.length) {
      // keep timestamps continuing after the restored strokes
      const tEnd = Math.max(...this.strokes.map((s) => s.pts[s.pts.length - 1][2]));
      this.t0 = performance.now() - tEnd - 500;
    }
    this.redraw();
    this.onChange(this);
  }
}

// ---------------------------------------------------------------------
//  Rendering
// ---------------------------------------------------------------------
export function drawStrokes(ctx, paths, size, color = '#000', ratio = PEN_RATIO) {
  const lw = size * ratio;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lw;
  for (const pts of paths) {
    if (!pts || !pts.length) continue;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0] * size, pts[0][1] * size, lw / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0] * size, pts[0][1] * size);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = ((pts[i][0] + pts[i + 1][0]) / 2) * size;
      const my = ((pts[i][1] + pts[i + 1][1]) / 2) * size;
      ctx.quadraticCurveTo(pts[i][0] * size, pts[i][1] * size, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last[0] * size, last[1] * size);
    ctx.stroke();
  }
  ctx.restore();
}

/** 280x280 PNG data URL: black ink on a WHITE background (like a scanned paper box). */
export function renderPNG(paths, size = EXPORT_SIZE) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  drawStrokes(ctx, paths, size, '#000000');
  return c.toDataURL('image/png');
}

/** Draw a small preview of a drawing into a (possibly CSS-sized) canvas. */
export function renderThumb(canvas, paths, color = '#15181f') {
  const r = canvas.getBoundingClientRect();
  const css = r.width || canvas.width || 64;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = canvas.height = Math.max(16, Math.round(css * dpr));
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawStrokes(ctx, paths || [], canvas.width, color);
}

/** Simple quality numbers used to refuse empty or tiny drawings. */
export function inkStats(paths) {
  let n = 0, length = 0, x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const pts of paths) {
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = pts[i];
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (i) length += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1]);
    }
  }
  return { points: n, length, maxDim: n ? Math.max(x1 - x0, y1 - y0) : 0 };
}

/** Compact JSON for the database: [[[x, y, t], ...], ...], 4 decimals, t in ms. */
export function serializeStrokes(paths) {
  return paths.map((pts) => pts.map(([x, y, t]) => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4, Math.round(t)]));
}

// ---------------------------------------------------------------------
//  MNIST-style preprocessing (same steps as preprocess_digit() in the
//  notebook): ink intensity -> crop bounding box -> longest side = 20 px
//  (keep aspect ratio) -> paste in 28x28 -> centre of mass at (13.5, 13.5)
//  -> scale to 0..255. Output: white digit on black, Uint8Array(784).
// ---------------------------------------------------------------------

/** Ink intensity (0 = paper, 255 = ink) of an image/canvas with dark ink on light paper. */
export function inkFromImage(img) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, w, h).data;
  const a = new Float32Array(w * h);
  for (let i = 0; i < a.length; i++) {
    const lum = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    a[i] = 255 - lum;
  }
  return { a, w, h };
}

function resizeArea(src, sw, sh, dw, dh) {
  const out = new Float32Array(dw * dh);
  const fx = sw / dw, fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const ya = y * fy, yb = (y + 1) * fy;
    for (let x = 0; x < dw; x++) {
      const xa = x * fx, xb = (x + 1) * fx;
      let sum = 0, area = 0;
      for (let yy = Math.floor(ya); yy < Math.min(Math.ceil(yb), sh); yy++) {
        const wy = Math.min(yy + 1, yb) - Math.max(yy, ya);
        if (wy <= 0) continue;
        for (let xx = Math.floor(xa); xx < Math.min(Math.ceil(xb), sw); xx++) {
          const wx = Math.min(xx + 1, xb) - Math.max(xx, xa);
          if (wx <= 0) continue;
          sum += src[yy * sw + xx] * wx * wy;
          area += wx * wy;
        }
      }
      out[y * dw + x] = area ? sum / area : 0;
    }
  }
  return out;
}

export function mnistify({ a, w, h }) {
  const out = new Uint8Array(28 * 28);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (a[y * w + x] > 40) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return out;

  // crop
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const crop = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = a[(y + y0) * w + (x + x0)];

  // longest side -> 20 px
  const scale = 20 / Math.max(cw, ch);
  const nw = Math.max(1, Math.round(cw * scale)), nh = Math.max(1, Math.round(ch * scale));
  const small = resizeArea(crop, cw, ch, nw, nh);

  // paste in the middle of 28x28
  const canvas = new Float32Array(28 * 28);
  const top = Math.floor((28 - nh) / 2), left = Math.floor((28 - nw) / 2);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) canvas[(y + top) * 28 + (x + left)] = small[y * nw + x];

  // centre of mass -> (13.5, 13.5) with bilinear shift
  let m = 0, my = 0, mx = 0;
  for (let y = 0; y < 28; y++) for (let x = 0; x < 28; x++) { const v = canvas[y * 28 + x]; m += v; my += v * y; mx += v * x; }
  const dy = m ? 13.5 - my / m : 0, dx = m ? 13.5 - mx / m : 0;
  const shifted = new Float32Array(28 * 28);
  let max = 0;
  for (let y = 0; y < 28; y++) {
    for (let x = 0; x < 28; x++) {
      const sy = y - dy, sx = x - dx;
      const iy = Math.floor(sy), ix = Math.floor(sx), fy = sy - iy, fx = sx - ix;
      const px = (yy, xx) => (yy >= 0 && yy < 28 && xx >= 0 && xx < 28 ? canvas[yy * 28 + xx] : 0);
      const v = px(iy, ix) * (1 - fy) * (1 - fx) + px(iy, ix + 1) * (1 - fy) * fx +
                px(iy + 1, ix) * fy * (1 - fx) + px(iy + 1, ix + 1) * fy * fx;
      shifted[y * 28 + x] = v;
      if (v > max) max = v;
    }
  }
  for (let i = 0; i < 784; i++) out[i] = max ? Math.round((shifted[i] / max) * 255) : 0;
  return out;
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image'));
    img.src = src;
  });
}
