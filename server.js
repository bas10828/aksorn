// สำนักอักษร: เกมฝึกเขียนอักษรจีน พร้อมระบบสมาชิก
// Node 22+ ไม่มี dependency ภายนอก (ใช้ node:sqlite และ crypto ในตัว)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 8080;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, '');
const SECURE = BASE_URL.startsWith('https://');
const PUB = path.join(__dirname, 'public');
const LINE = { id: process.env.LINE_CHANNEL_ID, secret: process.env.LINE_CHANNEL_SECRET };
const GOOGLE = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET };
const SESSION_DAYS = 60;

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'aksorn.db'));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE,
  pass_hash TEXT,
  display TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'local',
  provider_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(provider, provider_id)
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS progress(
  user_id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,
  stars INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  boss INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);`);

// ---------- รหัสผ่าน ----------
function hashPass(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return 'scrypt$' + salt.toString('hex') + '$' + h.toString('hex');
}
function checkPass(pw, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, s, h] = stored.split('$');
  const got = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(h, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// ---------- session ----------
function newSession(res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)').run(token, userId, Date.now() + SESSION_DAYS * 864e5);
  setCookie(res, 'sid', token, SESSION_DAYS * 86400);
}
function setCookie(res, name, val, maxAge) {
  const c = `${name}=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE ? '; Secure' : ''}`;
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
}
function cookies(req) {
  const o = {};
  (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return o;
}
function currentUser(req) {
  const t = cookies(req).sid;
  if (!t) return null;
  const r = db.prepare('SELECT u.id,u.username,u.display,u.provider FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?').get(t, Date.now());
  return r || null;
}

// ---------- ความคืบหน้า ----------
const MAX_DATA = 60000;
function cleanProgress(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const out = { done: [], setStars: {}, words: {}, ch: {}, streak: 0, last: '', boss: 0 };
  if (Array.isArray(p.done)) out.done = [...new Set(p.done.filter(n => Number.isInteger(n) && n >= 0 && n < 100))];
  if (p.setStars && typeof p.setStars === 'object') for (const [k, v] of Object.entries(p.setStars)) if (/^\d{1,2}$/.test(k)) out.setStars[k] = clamp(v, 0, 3);
  if (p.words && typeof p.words === 'object') for (const [k, v] of Object.entries(p.words)) if (/^\d{1,2}$/.test(k)) out.words[k] = clamp(v, 0, 3);
  if (p.ch && typeof p.ch === 'object') for (const [k, v] of Object.entries(p.ch).slice(0, 5000)) {
    if ([...k].length === 1 && v && typeof v === 'object') out.ch[k] = { best: clamp(v.best, 0, 3), weak: !!v.weak };
  }
  out.streak = clamp(p.streak, 0, 100000);
  out.boss = clamp(p.boss, 0, 100000);
  out.last = typeof p.last === 'string' && /^\d{4}-\d{1,2}-\d{1,2}$/.test(p.last) ? p.last : '';
  return out;
}
function clamp(v, a, b) { v = Math.floor(+v || 0); return Math.max(a, Math.min(b, v)); }
function starsOf(p) {
  return Object.values(p.setStars).reduce((a, b) => a + b, 0) + Object.values(p.words || {}).reduce((a, b) => a + b, 0) + Object.values(p.ch).reduce((a, c) => a + (c.best || 0), 0);
}
function dateNum(s) { if (!s) return 0; const [y, m, d] = s.split('-').map(Number); return y * 10000 + m * 100 + d; }
function mergeProgress(a, b) { // รวมของสองเครื่อง เก็บค่าที่ดีกว่า
  if (!a) return b; if (!b) return a;
  const o = cleanProgress(a);
  o.done = [...new Set(o.done.concat(b.done))];
  for (const [k, v] of Object.entries(b.setStars)) o.setStars[k] = Math.max(o.setStars[k] || 0, v);
  for (const [k, v] of Object.entries(b.words)) o.words[k] = Math.max(o.words[k] || 0, v);
  for (const [k, v] of Object.entries(b.ch)) { const x = o.ch[k]; o.ch[k] = x ? { best: Math.max(x.best, v.best), weak: x.weak || v.weak } : v; }
  o.streak = Math.max(o.streak, b.streak); o.boss = Math.max(o.boss, b.boss);
  if (dateNum(b.last) > dateNum(o.last)) o.last = b.last;
  return o;
}
function getProgress(uid) {
  const r = db.prepare('SELECT data FROM progress WHERE user_id=?').get(uid);
  return r ? JSON.parse(r.data) : null;
}
function putProgress(uid, p) {
  const s = JSON.stringify(p);
  db.prepare(`INSERT INTO progress(user_id,data,stars,streak,boss,updated_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET data=excluded.data,stars=excluded.stars,streak=excluded.streak,boss=excluded.boss,updated_at=excluded.updated_at`)
    .run(uid, s, starsOf(p), p.streak, p.boss, Date.now());
}

// ---------- จำกัดการเดารหัส ----------
const tries = new Map();
function ipOf(req) { return req.headers['cf-connecting-ip'] || req.socket.remoteAddress || ''; }
function limited(req) {
  const ip = ipOf(req), now = Date.now();
  const t = (tries.get(ip) || []).filter(x => now - x < 15 * 60e3);
  t.push(now); tries.set(ip, t);
  return t.length > 20;
}

// ---------- ตัวช่วย HTTP ----------
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function body(req) {
  return new Promise((ok, bad) => {
    let n = 0, chunks = [];
    req.on('data', c => { n += c.length; if (n > 100000) { bad(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { bad(e); } });
    req.on('error', bad);
  });
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
function serveStatic(req, res, urlPath) {
  let p = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB + path.sep)) return json(res, 404, { error: 'not found' });
  fs.readFile(file, (err, buf) => {
    if (err) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': p.endsWith('.html') ? 'no-cache' : 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
    res.end(buf);
  });
}
function redirect(res, to) { res.writeHead(302, { Location: to }); res.end(); }

// ---------- OAuth (LINE / Google) ----------
function oauthStart(res, kind) {
  const state = crypto.randomBytes(16).toString('hex');
  setCookie(res, 'oauth_state', state, 600);
  const cb = `${BASE_URL}/auth/${kind}/callback`;
  if (kind === 'line') return redirect(res, 'https://access.line.me/oauth2/v2.1/authorize?' + new URLSearchParams({ response_type: 'code', client_id: LINE.id, redirect_uri: cb, state, scope: 'profile openid' }));
  return redirect(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ response_type: 'code', client_id: GOOGLE.id, redirect_uri: cb, state, scope: 'openid profile', prompt: 'select_account' }));
}
async function oauthCallback(req, res, kind, q) {
  if (!q.get('code') || q.get('state') !== cookies(req).oauth_state) return redirect(res, '/#login-failed');
  setCookie(res, 'oauth_state', '', 0);
  const cb = `${BASE_URL}/auth/${kind}/callback`;
  const cfg = kind === 'line' ? LINE : GOOGLE;
  const tokenUrl = kind === 'line' ? 'https://api.line.me/oauth2/v2.1/token' : 'https://oauth2.googleapis.com/token';
  const tr = await fetch(tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: cb, client_id: cfg.id, client_secret: cfg.secret }) });
  if (!tr.ok) return redirect(res, '/#login-failed');
  const tok = await tr.json();
  let pid, name;
  if (kind === 'line') {
    const pr = await fetch('https://api.line.me/v2/profile', { headers: { Authorization: 'Bearer ' + tok.access_token } });
    if (!pr.ok) return redirect(res, '/#login-failed');
    const p = await pr.json(); pid = p.userId; name = p.displayName;
  } else {
    const pr = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: 'Bearer ' + tok.access_token } });
    if (!pr.ok) return redirect(res, '/#login-failed');
    const p = await pr.json(); pid = p.sub; name = p.name;
  }
  if (!pid) return redirect(res, '/#login-failed');
  let u = db.prepare('SELECT id FROM users WHERE provider=? AND provider_id=?').get(kind, pid);
  if (!u) {
    const r = db.prepare('INSERT INTO users(display,provider,provider_id,created_at) VALUES(?,?,?,?)').run(String(name || 'ศิษย์ใหม่').slice(0, 30), kind, pid, Date.now());
    u = { id: Number(r.lastInsertRowid) };
  }
  newSession(res, u.id);
  redirect(res, '/#merge');
}

// ---------- เส้นทาง ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/api/config' && req.method === 'GET') return json(res, 200, { line: !!(LINE.id && LINE.secret && BASE_URL), google: !!(GOOGLE.id && GOOGLE.secret && BASE_URL) });
    if (p === '/api/me' && req.method === 'GET') {
      const u = currentUser(req);
      return json(res, 200, u ? { user: { display: u.display, username: u.username, provider: u.provider }, progress: getProgress(u.id) } : { user: null });
    }
    if ((p === '/api/register' || p === '/api/login') && req.method === 'POST') {
      if (limited(req)) return json(res, 429, { error: 'ลองหลายครั้งเกินไป รอ 15 นาทีแล้วค่อยลองใหม่' });
      const b = await body(req);
      const username = String(b.username || '').trim().toLowerCase();
      const password = String(b.password || '');
      if (!/^[a-z0-9_.-]{3,20}$/.test(username)) return json(res, 400, { error: 'ชื่อผู้ใช้ใช้ a-z 0-9 _ . - ได้ 3 ถึง 20 ตัว' });
      if (password.length < 6 || password.length > 100) return json(res, 400, { error: 'รหัสผ่านต้องยาว 6 ตัวขึ้นไป' });
      let uid;
      if (p === '/api/register') {
        const display = String(b.display || username).trim().slice(0, 30) || username;
        if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) return json(res, 409, { error: 'ชื่อผู้ใช้นี้มีคนใช้แล้ว' });
        const r = db.prepare('INSERT INTO users(username,pass_hash,display,provider,created_at) VALUES(?,?,?,?,?)').run(username, hashPass(password), display, 'local', Date.now());
        uid = Number(r.lastInsertRowid);
      } else {
        const u = db.prepare("SELECT id,pass_hash FROM users WHERE username=? AND provider='local'").get(username);
        if (!u || !checkPass(password, u.pass_hash)) return json(res, 401, { error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        uid = u.id;
      }
      const merged = mergeProgress(getProgress(uid), cleanProgress(b.progress));
      if (merged) putProgress(uid, merged);
      newSession(res, uid);
      const u = db.prepare('SELECT display,username,provider FROM users WHERE id=?').get(uid);
      return json(res, 200, { user: u, progress: merged });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      const t = cookies(req).sid;
      if (t) db.prepare('DELETE FROM sessions WHERE token=?').run(t);
      setCookie(res, 'sid', '', 0);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/progress' && req.method === 'PUT') {
      const u = currentUser(req);
      if (!u) return json(res, 401, { error: 'ยังไม่ได้เข้าสู่ระบบ' });
      const b = await body(req);
      const clean = cleanProgress(b.progress);
      if (!clean || JSON.stringify(clean).length > MAX_DATA) return json(res, 400, { error: 'ข้อมูลไม่ถูกต้อง' });
      const merged = b.merge ? mergeProgress(getProgress(u.id), clean) : clean;
      putProgress(u.id, merged);
      return json(res, 200, { ok: true, progress: merged });
    }
    if (p === '/api/leaderboard' && req.method === 'GET') {
      const rows = db.prepare('SELECT u.display,p.stars,p.streak,p.boss FROM progress p JOIN users u ON u.id=p.user_id WHERE p.stars>0 ORDER BY p.stars DESC,p.boss DESC,p.updated_at ASC LIMIT 50').all();
      const u = currentUser(req);
      let me = null;
      if (u) { const mp = db.prepare('SELECT stars FROM progress WHERE user_id=?').get(u.id); if (mp) me = { stars: mp.stars, rank: db.prepare('SELECT COUNT(*)+1 n FROM progress WHERE stars>?').get(mp.stars).n }; }
      return json(res, 200, { rows, me });
    }
    const m = p.match(/^\/auth\/(line|google)(\/callback)?$/);
    if (m) {
      const cfg = m[1] === 'line' ? LINE : GOOGLE;
      if (!cfg.id || !cfg.secret || !BASE_URL) return redirect(res, '/#login-off');
      return m[2] ? await oauthCallback(req, res, m[1], url.searchParams) : oauthStart(res, m[1]);
    }
    if (p.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method' });
    serveStatic(req, res, decodeURIComponent(p));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'server error' });
  }
});
setInterval(() => { db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now()); tries.clear(); }, 3600e3).unref();
server.listen(PORT, () => console.log('สำนักอักษร listening on', PORT));
