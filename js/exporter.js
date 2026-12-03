// =====================================================================
//  Dataset export: ZIP (no library) with
//    <folder>/<digit>/<writer>_<digit>_s<set>.png   (notebook layout)
//    <folder>.npz   X (N,28,28) uint8 MNIST-style, y, writer, ...
//    metadata.csv, strokes.jsonl (optional), README.txt
// =====================================================================
import { CONFIG, folderFor } from './config.js';
import { loadImage, inkFromImage, mnistify } from './ink.js';

// ---------------- ZIP (store method, UTF-8 names) ----------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function makeZip(files) {
  if (files.length > 65000) throw new Error('Too many files for one ZIP (max 65,000). Export one round at a time.');
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = f.data;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true);
    lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true);
    lh.setUint16(28, 0, true);
    parts.push(lh.buffer, name, data);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true);
    ch.setUint16(14, dosDate, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + (p.byteLength || p.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

// ---------------- NumPy .npy / .npz ----------------
function npy(descr, shape, bytes) {
  const shapeStr = shape.length === 1 ? `(${shape[0]},)` : `(${shape.join(', ')})`;
  let header = `{'descr': '${descr}', 'fortran_order': False, 'shape': ${shapeStr}, }`;
  const pad = (64 - ((10 + header.length + 1) % 64)) % 64;
  header += ' '.repeat(pad) + '\n';
  const out = new Uint8Array(10 + header.length + bytes.length);
  out.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0], 0);   // \x93NUMPY v1.0
  out[8] = header.length & 0xff;
  out[9] = header.length >> 8;
  for (let i = 0; i < header.length; i++) out[10 + i] = header.charCodeAt(i);
  out.set(bytes, 10 + header.length);
  return out;
}

const u8 = (typed) => new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);

function npyStrings(list) {
  const width = Math.max(1, ...list.map((s) => s.length));
  const buf = new Uint32Array(list.length * width);   // UTF-32 little-endian ('<U')
  list.forEach((s, i) => { for (let k = 0; k < s.length; k++) buf[i * width + k] = s.codePointAt(k); });
  return npy(`<U${width}`, [list.length], u8(buf));
}

function npz(arrays) {
  return makeZipBytes(Object.entries(arrays).map(([name, data]) => ({ name: name + '.npy', data })));
}

async function makeZipBytes(files) {
  return new Uint8Array(await makeZip(files).arrayBuffer());
}

// ---------------- helpers ----------------
function dataUrlBytes(url) {
  const b64 = url.slice(url.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function grayPng(pixels, size = 28) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < pixels.length; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = pixels[i];
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function seededShuffle(arr, seed = 42) {
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Writers of a round who also wrote in an EARLIER round (order = CONFIG.CAMPAIGNS). */
export function overlappingWriters(rows) {
  const order = (c) => { const i = CONFIG.CAMPAIGNS.indexOf(c); return i < 0 ? 999 : i; };
  const firstRound = new Map();
  for (const r of rows) {
    const o = order(r.campaign);
    if (!firstRound.has(r.writer_id) || o < firstRound.get(r.writer_id)) firstRound.set(r.writer_id, o);
  }
  const drop = new Set();
  for (const r of rows) if (order(r.campaign) > firstRound.get(r.writer_id)) drop.add(r.id);
  return drop;   // sample ids to drop
}

/** Select the rows that go into the export. */
export function selectRows(rows, { campaigns, statuses, independent, balance }) {
  let sel = rows.filter((r) => campaigns.includes(r.campaign) && statuses.includes(r.status));
  if (independent) {
    const drop = overlappingWriters(sel);
    sel = sel.filter((r) => !drop.has(r.id));
  }
  if (balance) {
    const out = [];
    for (const c of campaigns) {
      const byDigit = Array.from({ length: 10 }, () => []);
      sel.filter((r) => r.campaign === c).forEach((r) => byDigit[r.digit].push(r));
      const min = Math.min(...byDigit.map((l) => l.length));
      byDigit.forEach((l) => out.push(...seededShuffle(l).slice(0, min)));
    }
    sel = out;
  }
  return sel.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.digit - b.digit));
}

// ---------------- main export ----------------
export async function buildExport(rows, opts, onProgress = () => {}) {
  const { imageStyle = 'raw', withNpz = true, withStrokes = false, strokesById = null } = opts;
  if (!rows.length) throw new Error('Nothing to export with these options.');

  // writer ids -> short names w001, w002 ... (order of first contribution)
  const writerName = new Map();
  for (const r of rows) if (!writerName.has(r.writer_id)) writerName.set(r.writer_id, 'w' + String(writerName.size + 1).padStart(3, '0'));

  const files = [];
  const meta = [];
  const used = new Set();
  const perFolder = new Map();   // folder -> { X:[], y:[], writer:[], set:[], hand:[], file:[] }
  const handCode = { right: 0, left: 1, ambidextrous: 2 };
  const strokesLines = [];
  const needMnist = withNpz || imageStyle === 'mnist';

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const folder = folderFor(r.campaign);
    const w = writerName.get(r.writer_id);
    let base = `${w}_${r.digit}_s${r.set_index}`;
    let name = `${folder}/${r.digit}/${base}.png`;
    for (let k = 2; used.has(name); k++) name = `${folder}/${r.digit}/${base}_${k}.png`;
    used.add(name);

    let mnist = null;
    if (needMnist) mnist = mnistify(inkFromImage(await loadImage(r.image_png)));
    const bytes = imageStyle === 'mnist' ? await grayPng(mnist) : dataUrlBytes(r.image_png);
    files.push({ name, data: bytes });

    if (withNpz) {
      if (!perFolder.has(folder)) perFolder.set(folder, { X: [], y: [], writer: [], set: [], hand: [], file: [] });
      const p = perFolder.get(folder);
      p.X.push(mnist); p.y.push(r.digit); p.writer.push(Number(w.slice(1))); p.set.push(r.set_index);
      p.hand.push(handCode[r.handedness] ?? -1); p.file.push(name);
    }
    meta.push([name, folder, r.campaign, r.digit, w, r.writer_id, r.set_index, r.handedness, r.age_range, r.country,
      r.input_device, r.ui_lang, r.draw_ms, r.status, r.created_at, r.id]);
    if (withStrokes && strokesById && strokesById.get(r.id)) {
      strokesLines.push(JSON.stringify({ file: name, digit: r.digit, writer: w, strokes: strokesById.get(r.id) }));
    }
    if (i % 20 === 0) { onProgress(i / rows.length); await new Promise((res) => setTimeout(res, 0)); }
  }
  onProgress(1);

  const enc = new TextEncoder();
  const header = ['file', 'folder', 'campaign', 'digit', 'writer', 'writer_id', 'set_index', 'handedness', 'age_range',
    'country', 'input_device', 'ui_lang', 'draw_ms', 'status', 'created_at', 'id'];
  const csv = [header, ...meta].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  files.push({ name: 'metadata.csv', data: enc.encode(csv) });

  for (const [folder, p] of perFolder) {
    const n = p.y.length;
    const X = new Uint8Array(n * 784);
    p.X.forEach((img, i) => X.set(img, i * 784));
    files.push({
      name: `${folder}.npz`,
      data: await npz({
        X: npy('|u1', [n, 28, 28], X),
        y: npy('|u1', [n], Uint8Array.from(p.y)),
        writer: npy('<i4', [n], u8(Int32Array.from(p.writer))),
        set_index: npy('<i4', [n], u8(Int32Array.from(p.set))),
        handedness: npy('<i4', [n], u8(Int32Array.from(p.hand))),
        filenames: npyStrings(p.file),
      }),
    });
  }
  if (strokesLines.length) files.push({ name: 'strokes.jsonl', data: enc.encode(strokesLines.join('\n') + '\n') });
  files.push({ name: 'README.txt', data: enc.encode(readme(rows, perFolder, imageStyle, writerName.size)) });

  return makeZip(files);
}

function readme(rows, perFolder, imageStyle, nWriters) {
  const folders = [...new Set(rows.map((r) => folderFor(r.campaign)))];
  const lines = [];
  lines.push(`${CONFIG.APP_NAME} — handwritten digits export`, `Exported: ${new Date().toISOString()}`, '');
  lines.push(`Images: ${rows.length}   Writers: ${nWriters}`, '');
  for (const f of folders) {
    const fr = rows.filter((r) => folderFor(r.campaign) === f);
    const counts = Array.from({ length: 10 }, (_, d) => fr.filter((r) => r.digit === d).length);
    const hands = ['right', 'left', 'ambidextrous'].map((h) => `${h} ${fr.filter((r) => r.handedness === h).length}`).join(', ');
    lines.push(`${f}/  (${fr.length} images, ${new Set(fr.map((r) => r.writer_id)).size} writers)`);
    lines.push(`  per class 0-9: ${counts.join(' ')}   max/min = ${(Math.max(...counts) / Math.max(1, Math.min(...counts))).toFixed(2)}`);
    lines.push(`  handedness (images): ${hands}`, '');
  }
  lines.push('Layout', '------');
  lines.push(`<folder>/<digit>/<writer>_<digit>_s<set>.png  -> label = folder name (0-9).`);
  lines.push(imageStyle === 'mnist'
    ? 'PNG files are already MNIST-style: 28x28, white digit on black, centred by centre of mass.'
    : 'PNG files are 280x280, black ink on a white background (like a scanned paper box).\nThe notebook function load_digit_folder() / preprocess_digit() turns them into 28x28 MNIST-style images.');
  lines.push('', 'metadata.csv : one row per image (writer, set, handedness, age range, country, input device, ...).');
  lines.push('<folder>.npz : X (N,28,28) uint8 0-255 MNIST-style, y (N,), writer (N,), set_index (N,),');
  lines.push('               handedness (N,) 0=right 1=left 2=ambidextrous, filenames (N,).');
  lines.push('strokes.jsonl: (optional) raw pen trajectories, points [x, y, t_ms] with x, y in [0, 1].', '');
  lines.push('Python', '------');
  lines.push('import numpy as np');
  lines.push(`d = np.load("${folders[0]}.npz")`);
  lines.push('X = d["X"][..., None].astype("float32") / 255.0   # (N, 28, 28, 1), like x_train in Part I');
  lines.push('y = d["y"].astype("int64")');
  lines.push('# Split by WRITER (not by image) so the same person is never in train and test:');
  lines.push('# from sklearn.model_selection import GroupShuffleSplit');
  lines.push('# tr, te = next(GroupShuffleSplit(test_size=0.5, random_state=42).split(X, y, groups=d["writer"]))', '');
  lines.push('Collection method', '-----------------');
  lines.push('Each contributor wrote the digits 0 to 9 once per set, in a 280x280 box, with finger, stylus or mouse');
  lines.push('(input_device column). The label is the digit they were asked to write; each contributor checked');
  lines.push('their 10 drawings before submitting, and the team reviewed every image (status column).');
  return lines.join('\n') + '\n';
}
