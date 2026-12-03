// =====================================================================
//  Storage backend: Supabase (free Postgres) through its REST API.
//  No SDK needed. In DEMO mode everything stays in localStorage.
// =====================================================================
import { CONFIG, isDemo } from './config.js';

const DEMO_KEY = 'dbh.demo.samples';
const PAGE = 500;

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function rest(path, body, prefer) {
  const key = CONFIG.SUPABASE_KEY;
  const headers = { 'Content-Type': 'application/json', apikey: key };
  // Legacy anon keys are JWTs and also go in Authorization; new sb_publishable_ keys do not.
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  if (prefer) headers.Prefer = prefer;
  const url = CONFIG.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/' + path;
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  } catch (e) {
    throw new Error('Network error: ' + e.message);
  }
  if (!res.ok) {
    let msg = res.status + ' ' + res.statusText;
    try { const j = await res.json(); msg = j.message || j.msg || j.error || msg; } catch (_) { /* not JSON */ }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// ---------------- demo helpers ----------------
function demoRead() {
  try { return JSON.parse(localStorage.getItem(DEMO_KEY) || '[]'); } catch (_) { return []; }
}
function demoWrite(rows) {
  try {
    localStorage.setItem(DEMO_KEY, JSON.stringify(rows));
  } catch (e) {
    throw new Error('Demo storage is full (browser limit ~5 MB). Clear it from the admin page.');
  }
}

export const store = {
  demo: isDemo(),

  /** Insert the 10 digits of one set in a single request. */
  async saveSet(rows) {
    if (this.demo) {
      await new Promise((r) => setTimeout(r, 450));
      const now = new Date().toISOString();
      const all = demoRead();
      for (const r of rows) all.push({ id: uuid(), created_at: now, status: 'pending', reviewed_at: null, ...r });
      demoWrite(all);
      return;
    }
    await rest('samples', rows, 'return=minimal');
  },

  /** Public counter for the home page. */
  async stats() {
    if (this.demo) {
      const rows = demoRead().filter((r) => r.status !== 'rejected');
      return {
        samples: rows.length,
        writers: new Set(rows.map((r) => r.writer_id)).size,
        countries: new Set(rows.map((r) => r.country).filter(Boolean)).size,
      };
    }
    return rest('rpc/public_stats', {});
  },

  /** Admin: download every sample (paged). */
  async adminList(pass, { campaign = null, withStrokes = false, onProgress } = {}) {
    if (this.demo) {
      let rows = demoRead();
      if (campaign) rows = rows.filter((r) => r.campaign === campaign);
      rows = rows.map((r) => (withStrokes ? r : { ...r, strokes: null }));
      onProgress && onProgress(rows.length);
      return rows;
    }
    const out = [];
    let after = null, afterId = null;
    for (;;) {
      const page = await rest('rpc/admin_list_samples', {
        p_pass: pass, p_campaign: campaign, p_after: after, p_after_id: afterId, p_limit: PAGE, p_strokes: withStrokes,
      });
      out.push(...page);
      onProgress && onProgress(out.length);
      if (page.length < PAGE) break;
      after = page[page.length - 1].created_at;
      afterId = page[page.length - 1].id;
    }
    return out;
  },

  /** Admin: approve / reject / reset samples. */
  async adminSetStatus(pass, ids, status) {
    if (!ids.length) return 0;
    if (this.demo) {
      const set = new Set(ids);
      const all = demoRead();
      const now = new Date().toISOString();
      let n = 0;
      for (const r of all) if (set.has(r.id)) { r.status = status; r.reviewed_at = status === 'pending' ? null : now; n++; }
      demoWrite(all);
      return n;
    }
    let total = 0;
    for (let i = 0; i < ids.length; i += 500) {
      total += await rest('rpc/admin_set_status', { p_pass: pass, p_ids: ids.slice(i, i + 500), p_status: status });
    }
    return total;
  },

  demoClear() { localStorage.removeItem(DEMO_KEY); },
};
