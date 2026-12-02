import { CONFIG } from './config.js';

// ランキングの保存先を抽象化したクラス。
// VITE_SUPABASE_URL と VITE_SUPABASE_ANON_KEY が両方あれば Supabase（REST API）、無ければこの端末の localStorage。
// 通信失敗時も例外は投げず、{ ok: false } を返す。

const clean = (name) => String(name).trim();

// 距離の降順で上位 size 件にする（同じ名前の記録もまとめず、1 回の登録を 1 行として並べる）
export function topRecords(records, size = CONFIG.ranking.size) {
  const list = [];
  for (const r of records) {
    const name = clean(r.name);
    const distance = Number(r.distance);
    if (!name || !Number.isFinite(distance)) continue;
    list.push({ name, distance });
  }
  return list.sort((a, b) => b.distance - a.distance).slice(0, size);
}

export class Ranking {
  constructor() {
    const env = import.meta.env || {};
    const url = (env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const key = (env.VITE_SUPABASE_ANON_KEY || '').trim();
    this.url = url;
    this.key = key;
    // 'online'（Supabase）| 'local'（この端末だけ）
    this.mode = url && key ? 'online' : 'local';
  }

  get isOnline() {
    return this.mode === 'online';
  }

  // 戻り値: { ok: true, entries: [{name, distance}] } | { ok: false }
  async fetchTop() {
    try {
      const R = CONFIG.ranking;
      const rows = this.isOnline ? await this._remoteList() : this._localList();
      return { ok: true, entries: topRecords(rows, R.size) };
    } catch {
      return { ok: false };
    }
  }

  // 戻り値: { ok: boolean, distance, rank }。距離は小数 1 桁に丸めて保存する
  // rank は登録した記録の順位（自分より遠い記録の数 + 1。同じ距離は同順位）。取得できなければ null
  async submit(name, distance) {
    const R = CONFIG.ranking;
    const n = clean(name).slice(0, R.nameMaxLength);
    const d = Math.round(distance * 10) / 10;
    if (!n || !Number.isFinite(d) || d < 0) return { ok: false };
    try {
      if (this.isOnline) await this._remoteAdd(n, d);
      else this._localAdd(n, d);
    } catch {
      return { ok: false };
    }
    let rank = null;
    try {
      const above = this.isOnline ? await this._remoteCountAbove(d) : this._localCountAbove(d);
      rank = above + 1;
    } catch {
      /* 順位が取れなくても登録は成功 */
    }
    return { ok: true, distance: d, rank };
  }

  // ---- Supabase（PostgREST）----
  // 旧形式の anon key（JWT）は Authorization にも入れる。新形式の publishable key（sb_publishable_…）は apikey だけ
  _headers(extra = {}) {
    const auth = this.key.startsWith('eyJ') ? { Authorization: `Bearer ${this.key}` } : {};
    return { apikey: this.key, ...auth, ...extra };
  }

  async _fetch(path, init) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CONFIG.ranking.timeoutMs);
    try {
      const res = await fetch(`${this.url}/rest/v1/${path}`, { ...init, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } finally {
      clearTimeout(timer);
    }
  }

  async _remoteList() {
    const q = `scores?select=name,distance,created_at&order=distance.desc&limit=${CONFIG.ranking.size}`;
    const res = await this._fetch(q, { method: 'GET', headers: this._headers() });
    const rows = await res.json();
    if (!Array.isArray(rows)) throw new Error('bad response');
    return rows;
  }

  async _remoteAdd(name, distance) {
    await this._fetch('scores', {
      method: 'POST',
      headers: this._headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
      body: JSON.stringify({ name, distance }),
    });
  }

  // distance より遠い記録の数。件数だけを Content-Range ヘッダーで受け取る
  async _remoteCountAbove(distance) {
    const res = await this._fetch(`scores?select=id&distance=gt.${distance}`, {
      method: 'HEAD',
      headers: this._headers({ Prefer: 'count=exact' }),
    });
    const total = Number((res.headers.get('Content-Range') || '').split('/')[1]);
    if (!Number.isFinite(total)) throw new Error('bad count');
    return total;
  }

  // ---- この端末だけ（localStorage）----
  _localList() {
    try {
      const rows = JSON.parse(localStorage.getItem(CONFIG.ranking.localKey) || '[]');
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }

  _localCountAbove(distance) {
    return this._localList().filter((r) => Number(r.distance) > distance).length;
  }

  // 記録は消さずにすべて残す
  _localAdd(name, distance) {
    const rows = this._localList();
    rows.push({ name, distance, created_at: new Date().toISOString() });
    localStorage.setItem(CONFIG.ranking.localKey, JSON.stringify(rows));
  }
}
