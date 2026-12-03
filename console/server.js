'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const QRCode = require('qrcode');
const mesh = require('./meshcentral');
const { readSecret } = require('./secrets');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.ARCH_DATA_DIR || path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'arch-console.db');
const HOST = process.env.ARCH_HOST || '127.0.0.1';
const PORT = Number(process.env.ARCH_PORT || 8090);
const PUBLIC_ORIGIN = (process.env.ARCH_PUBLIC_ORIGIN || 'https://mlcia.cn:9443').replace(/\/$/, '');
const SESSION_HOURS = Number(process.env.ARCH_SESSION_HOURS || 24);
const ADMIN_SESSION_HOURS = Number(process.env.ARCH_ADMIN_SESSION_HOURS || 4);
const SESSION_IDLE_MINUTES = Number(process.env.ARCH_SESSION_IDLE_MINUTES || 30);
const ADMIN_SESSION_IDLE_MINUTES = Number(process.env.ARCH_ADMIN_SESSION_IDLE_MINUTES || 15);
const ANDROID_SESSION_DAYS = Math.max(30, Math.min(730, Number(process.env.ARCH_ANDROID_SESSION_DAYS || 365)));
const ANDROID_SESSION_IDLE_DAYS = Math.max(30, Math.min(730, Number(process.env.ARCH_ANDROID_SESSION_IDLE_DAYS || 365)));
const DESKTOP_SESSION_DAYS = Math.max(30, Math.min(730, Number(process.env.ARCH_DESKTOP_SESSION_DAYS || 365)));
const DESKTOP_SESSION_IDLE_DAYS = Math.max(30, Math.min(730, Number(process.env.ARCH_DESKTOP_SESSION_IDLE_DAYS || 180)));
const SESSION_RETENTION_DAYS = Math.max(7, Math.min(365, Number(process.env.ARCH_SESSION_RETENTION_DAYS || 30)));
const TRUST_PROXY = process.env.ARCH_TRUST_PROXY !== 'false';
const REMOTE_ORIGIN = (process.env.ARCH_REMOTE_ORIGIN || 'https://rd.mlcia.cn:9443').replace(/\/$/, '');
const REMOTE_HOST = new URL(REMOTE_ORIGIN).host.toLowerCase();
const SESSION_EMAIL_DOMAIN = String(process.env.ARCH_SESSION_EMAIL_DOMAIN || new URL(PUBLIC_ORIGIN).hostname).trim().toLowerCase();
if (!/^[a-z0-9.-]+$/.test(SESSION_EMAIL_DOMAIN)) throw new Error('ARCH_SESSION_EMAIL_DOMAIN is invalid');
const REMOTE_SESSION_MINUTES = Math.max(5, Math.min(60, Number(process.env.ARCH_REMOTE_SESSION_MINUTES || 30)));
const REMOTE_HANDOFF_SECONDS = 60;
const SECRET_KEY = Buffer.from(readSecret('ARCH_SECRET_KEY'), 'base64');
if (SECRET_KEY.length !== 32) throw new Error('ARCH_SECRET_KEY must be 32 bytes base64');
const LIVEKIT_URL = String(process.env.ARCH_LIVEKIT_URL || 'wss://mlcia.cn:9443/livekit').replace(/\/$/, '');
const LIVEKIT_API_KEY = String(process.env.ARCH_LIVEKIT_API_KEY || '');
const LIVEKIT_API_SECRET = String(readSecret('ARCH_LIVEKIT_API_SECRET'));
const ANDROID_REMOTE_MINUTES = Math.max(5, Math.min(60, Number(process.env.ARCH_ANDROID_REMOTE_MINUTES || 30)));
const USB_RELAY_URL = String(process.env.ARCH_USB_RELAY_URL || 'wss://mlcia.cn:3241').replace(/\/$/, '');
const USB_PRESENCE_FILE = String(process.env.ARCH_USB_PRESENCE_FILE || '/run/arch-usb/presence.json');
const USB_RELAY_ADMIN_URL = String(process.env.ARCH_USB_RELAY_ADMIN_URL || 'http://127.0.0.1:3242').replace(/\/$/, '');
const USB_TICKET_SECRET = String(readSecret('ARCH_USB_TICKET_SECRET'));
const USB_TICKET_MINUTES = Math.max(10, Math.min(10080, Number(process.env.ARCH_USB_CONTROLLER_TICKET_MINUTES || 10080)));
const USB_HOST_TICKET_MINUTES = Math.max(10, Math.min(1440, Number(process.env.ARCH_USB_HOST_TICKET_MINUTES || 1440)));

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, email TEXT COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin','user')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
  force_password_change INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE, csrf_token TEXT NOT NULL, created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL, expires_at TEXT NOT NULL, ip TEXT, user_agent TEXT,
  client TEXT NOT NULL DEFAULT 'web'
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, hostname TEXT, os TEXT, app_version TEXT,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'offline' CHECK(status IN ('online','offline','pending')),
  last_seen TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  device_secret_hash TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '[]',
  latency_ms INTEGER, upload_kbps INTEGER, download_kbps INTEGER,
  group_name TEXT NOT NULL DEFAULT '默认分组',
  mesh_group_id TEXT, mesh_node_id TEXT, mesh_enrolled_at TEXT
);
CREATE TABLE IF NOT EXISTS device_access (
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_role TEXT NOT NULL DEFAULT 'viewer' CHECK(access_role IN ('owner','operator','viewer')),
  created_at TEXT NOT NULL, PRIMARY KEY(device_id, user_id)
);
CREATE TABLE IF NOT EXISTS pairing_codes (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  code_hmac TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  consumed_at TEXT, consumed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS remote_assist_codes (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL UNIQUE REFERENCES devices(id) ON DELETE CASCADE,
  code_hmac TEXT NOT NULL UNIQUE, password_hmac TEXT NOT NULL,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS remote_requests (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('desktop','usb')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','denied','expired','cancelled')),
  options_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  responded_at TEXT,
  redeemed_at TEXT
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY, actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL, target_type TEXT, target_id TEXT, ip TEXT, user_agent TEXT,
  details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, code_hmac TEXT NOT NULL UNIQUE, created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin','user')), expires_at TEXT NOT NULL,
  used_by TEXT REFERENCES users(id) ON DELETE SET NULL, used_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS releases (
  id TEXT PRIMARY KEY, platform TEXT NOT NULL CHECK(platform IN ('windows','android')),
  version TEXT NOT NULL, version_code INTEGER NOT NULL DEFAULT 0, channel TEXT NOT NULL DEFAULT 'stable', url TEXT NOT NULL,
  sha256 TEXT NOT NULL, notes TEXT, published INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, UNIQUE(platform, version, channel)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS remote_sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  mesh_user_id TEXT NOT NULL, mesh_group_id TEXT NOT NULL,
  handoff_hash TEXT UNIQUE, handoff_cipher TEXT,
  created_at TEXT NOT NULL, handoff_expires_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  handoff_used_at TEXT, closed_at TEXT, close_reason TEXT, ip TEXT, user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_hash ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_devices_owner ON devices(owner_id);
CREATE INDEX IF NOT EXISTS idx_pairing_expiry ON pairing_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_remote_assist_expiry ON remote_assist_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_remote_requests_device ON remote_requests(device_id,status,expires_at);
CREATE INDEX IF NOT EXISTS idx_remote_requests_requester ON remote_requests(requester_id,status,expires_at);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_remote_sessions_active ON remote_sessions(closed_at, expires_at);
CREATE TABLE IF NOT EXISTS android_remote_sessions (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','denied','closed','expired')),
  scopes_json TEXT NOT NULL DEFAULT '{}', room_name TEXT NOT NULL,
  viewer_hash TEXT, viewer_used_at TEXT,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, approved_at TEXT, closed_at TEXT, close_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_android_remote_device_status ON android_remote_sessions(device_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_android_remote_requester ON android_remote_sessions(requester_id, created_at DESC);
`);
const releaseColumns = db.prepare('PRAGMA table_info(releases)').all().map(x => x.name);
if (!releaseColumns.includes('version_code')) db.exec('ALTER TABLE releases ADD COLUMN version_code INTEGER NOT NULL DEFAULT 0');
const deviceColumns = db.prepare('PRAGMA table_info(devices)').all().map(x => x.name);
if (!deviceColumns.includes('mesh_group_id')) db.exec('ALTER TABLE devices ADD COLUMN mesh_group_id TEXT');
if (!deviceColumns.includes('mesh_node_id')) db.exec('ALTER TABLE devices ADD COLUMN mesh_node_id TEXT');
if (!deviceColumns.includes('mesh_enrolled_at')) db.exec('ALTER TABLE devices ADD COLUMN mesh_enrolled_at TEXT');

function migrateChatSchema() {
  db.exec(`
  CREATE TABLE IF NOT EXISTS chat_threads (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('user','assistant','system')),
    kind TEXT NOT NULL CHECK(kind IN ('message','status','approval_delta','delta','error')),
    content TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_approval_decisions (
    id TEXT PRIMARY KEY,
    event_seq INTEGER NOT NULL REFERENCES chat_events(seq) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    decision TEXT NOT NULL CHECK(decision IN ('allow','deny')),
    reason TEXT,
    created_at TEXT NOT NULL,
    agent_ack_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_chat_threads_user_updated ON chat_threads(user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_chat_threads_device_updated ON chat_threads(device_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_chat_threads_user_device_updated ON chat_threads(user_id, device_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_chat_events_thread_seq ON chat_events(thread_id, seq);
  CREATE INDEX IF NOT EXISTS idx_chat_events_thread_role_kind_seq ON chat_events(thread_id, role, kind, seq);
  CREATE INDEX IF NOT EXISTS idx_chat_events_role_kind_seq ON chat_events(role, kind, seq);
  CREATE INDEX IF NOT EXISTS idx_chat_decisions_thread_created ON chat_approval_decisions(thread_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_decisions_event_unique ON chat_approval_decisions(thread_id, event_seq);
  `);
}
migrateChatSchema();

function migrateCodexWorkspaceSchema() {
  const threadColumns = db.prepare('PRAGMA table_info(chat_threads)').all().map((row) => row.name);
  for (const [name, definition] of [
    ['codex_thread_id', 'TEXT'],
    ['project_id', 'TEXT'],
    ['project_name', 'TEXT'],
    ['cwd', 'TEXT'],
    ['preview', 'TEXT'],
    ['source_updated_at', 'TEXT'],
    ['is_codex', 'INTEGER NOT NULL DEFAULT 0'],
    ['archived', 'INTEGER NOT NULL DEFAULT 0'],
    ['provider', "TEXT NOT NULL DEFAULT 'codex'"]
  ]) {
    if (!threadColumns.includes(name)) db.exec(`ALTER TABLE chat_threads ADD COLUMN ${name} ${definition}`);
  }
  const eventColumns = db.prepare('PRAGMA table_info(chat_events)').all().map((row) => row.name);
  if (!eventColumns.includes('source_key')) db.exec('ALTER TABLE chat_events ADD COLUMN source_key TEXT');
  if (!eventColumns.includes('agent_ack_at')) db.exec('ALTER TABLE chat_events ADD COLUMN agent_ack_at TEXT');
  const decisionColumns = db.prepare('PRAGMA table_info(chat_approval_decisions)').all().map((row) => row.name);
  if (!decisionColumns.includes('agent_ack_at')) db.exec('ALTER TABLE chat_approval_decisions ADD COLUMN agent_ack_at TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS codex_projects (
      id TEXT NOT NULL,
      device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      roots_json TEXT NOT NULL DEFAULT '[]',
      position INTEGER NOT NULL DEFAULT 0,
      source_updated_at TEXT,
      synced_at TEXT NOT NULL,
      PRIMARY KEY(id, device_id)
    );
    CREATE TABLE IF NOT EXISTS codex_thread_actions (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      codex_thread_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('archive','unarchive','delete')),
      created_at TEXT NOT NULL,
      completed_at TEXT,
      error_code TEXT,
      claim_token TEXT,
      claimed_until TEXT
    );
    CREATE TABLE IF NOT EXISTS codex_thread_initializations (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      project_id TEXT,
      cwd TEXT,
      title TEXT,
      requested_at TEXT NOT NULL,
      completed_at TEXT,
      error_code TEXT,
      claim_token TEXT,
      claimed_until TEXT
    );
    CREATE TABLE IF NOT EXISTS codex_history_requests (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
      codex_thread_id TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      completed_at TEXT,
      error_code TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_threads_device_codex
      ON chat_threads(device_id, codex_thread_id) WHERE codex_thread_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_events_source_key
      ON chat_events(thread_id, source_key) WHERE source_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_codex_projects_device ON codex_projects(device_id, position);
    CREATE INDEX IF NOT EXISTS idx_codex_history_pending ON codex_history_requests(device_id, completed_at, requested_at);
    CREATE INDEX IF NOT EXISTS idx_codex_thread_actions_pending ON codex_thread_actions(device_id, completed_at, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_codex_thread_actions_one_pending
      ON codex_thread_actions(device_id, thread_id) WHERE completed_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_codex_thread_init_pending
      ON codex_thread_initializations(device_id, completed_at, requested_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_codex_thread_init_one_pending
      ON codex_thread_initializations(device_id, thread_id) WHERE completed_at IS NULL;
    CREATE TRIGGER IF NOT EXISTS trg_codex_thread_init_cleanup
      AFTER DELETE ON chat_threads
      BEGIN
        DELETE FROM codex_thread_initializations WHERE thread_id=OLD.id;
      END;
  `);
  const initColumns = db.prepare('PRAGMA table_info(codex_thread_initializations)').all().map((row) => row.name);
  if (!initColumns.includes('title')) db.exec('ALTER TABLE codex_thread_initializations ADD COLUMN title TEXT');
  if (!initColumns.includes('claim_token')) db.exec('ALTER TABLE codex_thread_initializations ADD COLUMN claim_token TEXT');
  if (!initColumns.includes('claimed_until')) db.exec('ALTER TABLE codex_thread_initializations ADD COLUMN claimed_until TEXT');
  const actionColumns = db.prepare('PRAGMA table_info(codex_thread_actions)').all().map((row) => row.name);
  if (!actionColumns.includes('claim_token')) db.exec('ALTER TABLE codex_thread_actions ADD COLUMN claim_token TEXT');
  if (!actionColumns.includes('claimed_until')) db.exec('ALTER TABLE codex_thread_actions ADD COLUMN claimed_until TEXT');
}
migrateCodexWorkspaceSchema();

const now = () => new Date().toISOString();
const uid = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
const hashToken = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
function setting(key, fallback = null) { return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? fallback; }
function setSetting(key, value) { db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value)); }
if (!setting('registration_mode')) setSetting('registration_mode', 'open');
else if (setting('registration_mode') === 'invite') setSetting('registration_mode', 'open');
if (!setting('portal_name')) setSetting('portal_name', 'ARCH远程');
const hmac = (value) => crypto.createHmac('sha256', SECRET_KEY).update(String(value)).digest('hex');
function encryptText(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SECRET_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}
function decryptText(value) {
  if (!value || !String(value).startsWith('v1:')) return String(value || '');
  const [, iv64, tag64, ciphertext64] = String(value).split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', SECRET_KEY, Buffer.from(iv64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag64, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext64, 'base64url')), decipher.final()]).toString('utf8');
}
const safeEqual = (a, b) => {
  const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
};

function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < 8) return '密码至少需要 8 位';
  if (password.length > 128) return '密码不能超过 128 位';
  return null;
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
  return `scrypt$32768$8$1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}
function verifyPassword(password, stored) {
  try {
    const [kind, N, r, p, salt64, key64] = String(stored).split('$');
    if (kind !== 'scrypt') return false;
    const expected = Buffer.from(key64, 'base64url');
    const actual = crypto.scryptSync(password, Buffer.from(salt64, 'base64url'), expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: 128 * 1024 * 1024 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}
function createUser({ username, email = null, password, role = 'user', forcePasswordChange = 0 }) {
  const t = now(); const id = uid('usr');
  db.prepare(`INSERT INTO users(id,username,email,password_hash,role,status,force_password_change,created_at,updated_at)
              VALUES(?,?,?,?,?,'active',?,?,?)`).run(id, username, email || null, hashPassword(password), role, forcePasswordChange ? 1 : 0, t, t);
  return db.prepare('SELECT id,username,email,role,status,force_password_change,created_at,updated_at FROM users WHERE id=?').get(id);
}

function getClientIp(req) {
  if (TRUST_PROXY) { const forwarded = req.headers['x-forwarded-for']; if (forwarded) return String(forwarded).split(',')[0].trim(); }
  return req.socket.remoteAddress || '';
}
function isHttps(req) { return (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') || Boolean(req.socket.encrypted); }
function parseCookies(req) {
  const result = {};
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) result[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return result;
}
function setCookie(req, res, name, value, options = {}) {
  const bits = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path || '/'}`, `SameSite=${options.sameSite || 'Strict'}`];
  if (options.httpOnly !== false) bits.push('HttpOnly');
  if (options.secure ?? isHttps(req)) bits.push('Secure');
  if (options.maxAge != null) bits.push(`Max-Age=${Math.floor(options.maxAge)}`);
  if (options.expires) bits.push(`Expires=${options.expires.toUTCString()}`);
  const existing = res.getHeader('Set-Cookie'); const list = existing ? (Array.isArray(existing) ? existing : [existing]) : [];
  res.setHeader('Set-Cookie', [...list, bits.join('; ')]);
}
function clearCookie(req, res, name) { setCookie(req, res, name, '', { maxAge: 0, expires: new Date(0) }); }
function securityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
function json(req, res, status, payload) {
  securityHeaders(req, res); const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) }); res.end(body);
}
function error(req, res, status, code, message, details = undefined) {
  json(req, res, status, { ok: false, error: { code, message, ...(details ? { details } : {}) } });
}
async function readJson(req, max = 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > max) throw Object.assign(new Error('请求过大'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }); chunks.push(chunk); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('请求格式错误'), { status: 400, code: 'INVALID_JSON' }); }
}
const rateBuckets = new Map();
function rateLimit(key, max, windowMs) {
  const t = Date.now(); let b = rateBuckets.get(key);
  if (!b || t - b.start > windowMs) { b = { count: 0, start: t }; rateBuckets.set(key, b); }
  b.count += 1;
  if (rateBuckets.size > 5000) for (const [k, v] of rateBuckets) if (t - v.start > windowMs * 2) rateBuckets.delete(k);
  return b.count <= max;
}
function validBrowserOrigin(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return true;
  const site = req.headers['sec-fetch-site']; if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin; if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
function redactUrlForLog(raw) {
  try {
    const value = new URL(String(raw || ''), 'http://localhost');
    for (const key of ['ticket', 'code', 'token', 'access_token', 'refresh_token']) {
      if (value.searchParams.has(key)) value.searchParams.set(key, '[REDACTED]');
    }
    return value.pathname + value.search;
  } catch { return '/[INVALID_URL]'; }
}
function getAuth(req) {
  const raw = parseCookies(req).arch_session; if (!raw) return null;
  const session = db.prepare(`SELECT s.*, u.username, u.email, u.role, u.status, u.force_password_change,
    u.created_at AS user_created_at FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at>?`).get(hashToken(raw), now());
  if (!session || session.status !== 'active') return null;
  const androidSession = session.client === 'android';
  const desktopSession = session.client === 'agent' && /^ARCHRemote-Agent\//i.test(String(session.user_agent || ''));
  const persistentSession = androidSession || desktopSession;
  const idleMinutes = persistentSession ? (androidSession ? ANDROID_SESSION_IDLE_DAYS : DESKTOP_SESSION_IDLE_DAYS) * 24 * 60 : (session.role === 'admin' ? ADMIN_SESSION_IDLE_MINUTES : SESSION_IDLE_MINUTES);
  const lastSeen = new Date(session.last_seen).getTime();
  if (!Number.isFinite(lastSeen) || Date.now() - lastSeen > idleMinutes * 60 * 1000) {
    db.prepare('DELETE FROM sessions WHERE id=?').run(session.id);
    return null;
  }
  if (persistentSession) {
    const persistentDays = androidSession ? ANDROID_SESSION_DAYS : DESKTOP_SESSION_DAYS;
    const extendedExpiry = new Date(Date.now() + persistentDays * 24 * 3600 * 1000).toISOString();
    db.prepare('UPDATE sessions SET last_seen=?,expires_at=? WHERE id=?').run(now(), extendedExpiry, session.id);
    session.expires_at = extendedExpiry;
  } else {
    db.prepare('UPDATE sessions SET last_seen=? WHERE id=?').run(now(), session.id);
  }
  return { rawToken: raw, session, user: { id: session.user_id, username: session.username, email: session.email, role: session.role, status: session.status, force_password_change: session.force_password_change, created_at: session.user_created_at } };
}
function requireAuth(req, res, admin = false) {
  const auth = getAuth(req);
  if (!auth) { error(req, res, 401, 'UNAUTHENTICATED', '请先登录'); return null; }
  if (admin && auth.user.role !== 'admin') { error(req, res, 403, 'FORBIDDEN', '需要管理员权限'); return null; }
  const requestPath = new URL(req.url, 'http://localhost').pathname;
  const passwordChangeAllowed = new Set(['/api/me','/api/me/password','/api/me/sessions','/api/auth/logout']);
  if (auth.user.force_password_change && !passwordChangeAllowed.has(requestPath)) {
    error(req, res, 403, 'PASSWORD_CHANGE_REQUIRED', '请先修改临时密码'); return null;
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const csrf = req.headers['x-csrf-token'];
    if (!csrf || !safeEqual(csrf, auth.session.csrf_token)) { error(req, res, 403, 'CSRF_FAILED', '安全校验失败，请刷新页面后重试'); return null; }
  }
  return auth;
}
function audit(auth, req, action, targetType = null, targetId = null, details = {}) {
  db.prepare(`INSERT INTO audit_logs(id,actor_id,action,target_type,target_id,ip,user_agent,details_json,created_at)
              VALUES(?,?,?,?,?,?,?,?,?)`).run(uid('aud'), auth?.user?.id || null, action, targetType, targetId, getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 300), JSON.stringify(details), now());
}
function publicUser(user) {
  return { id: user.id, username: user.username, email: user.email || null, role: user.role, status: user.status, forcePasswordChange: Boolean(user.force_password_change), createdAt: user.created_at, updatedAt: user.updated_at };
}
function publicDevice(d) {
  const stale = d.status === 'online' && (!d.last_seen || Date.now() - new Date(d.last_seen).getTime() > 90000);
  return { id: d.id, name: d.name, hostname: d.hostname, os: d.os, appVersion: d.app_version, status: stale ? 'offline' : d.status, lastSeen: d.last_seen, createdAt: d.created_at, updatedAt: d.updated_at, latencyMs: d.latency_ms, uploadKbps: d.upload_kbps, downloadKbps: d.download_kbps, group: d.group_name, capabilities: JSON.parse(d.capabilities_json || '[]'), remoteReady: Boolean(d.mesh_group_id && d.mesh_node_id), usbRelayOnline: isUsbRelayOnline(d.id), accessRole: d.access_role || null, owner: d.owner_name || null };
}
function accessibleDevice(userId, deviceId) {
  return db.prepare(`SELECT d.*, da.access_role, u.username AS owner_name FROM devices d
    LEFT JOIN device_access da ON da.device_id=d.id AND da.user_id=?
    LEFT JOIN users u ON u.id=d.owner_id
    WHERE d.id=? AND (d.owner_id=? OR da.user_id IS NOT NULL OR EXISTS(
      SELECT 1 FROM users admin_user WHERE admin_user.id=? AND admin_user.role='admin'
    ))`).get(userId, deviceId, userId, userId);
}

const CHAT_EVENT_MAX_BYTES = 32 * 1024;
const CHAT_AGENT_BATCH_MAX = 20;
const CHAT_THREAD_ID_RE = /^cht_[a-f0-9]{24}$/;
const CHAT_SENSITIVE_METADATA_KEY_RE = /(?:device[_-]?secret|authorization|password|passwd|credential|bearer|access[_-]?token|refresh[_-]?token|client[_-]?secret)/i;

function chatInputError(code, message) {
  return Object.assign(new Error(message), { status: 400, code });
}
function parseChatCursor(value) {
  if (value == null || value === '') return 0;
  const text = String(value);
  if (!/^\d{1,15}$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
function parseChatMetadata(json) {
  try {
    const parsed = JSON.parse(json || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}
function sanitizeChatMetadata(value, depth = 0) {
  if (value == null) return null;
  if (depth > 4) throw chatInputError('INVALID_METADATA', '会话元数据层级过深');
  if (typeof value === 'string') {
    if (value.length > 4096) throw chatInputError('INVALID_METADATA', '会话元数据字段过长');
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw chatInputError('INVALID_METADATA', '会话元数据包含无效数字');
    return value;
  }
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    if (value.length > 50) throw chatInputError('INVALID_METADATA', '会话元数据数组过长');
    return value.map((item) => sanitizeChatMetadata(item, depth + 1));
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length > 50) throw chatInputError('INVALID_METADATA', '会话元数据字段过多');
    const result = {};
    for (const key of keys) {
      if (!key || key.length > 64 || key === '__proto__' || key === 'prototype' || key === 'constructor') throw chatInputError('INVALID_METADATA', '会话元数据字段名无效');
      if (CHAT_SENSITIVE_METADATA_KEY_RE.test(key)) throw chatInputError('SENSITIVE_METADATA_REJECTED', '会话元数据不能包含密钥或凭据字段');
      result[key] = sanitizeChatMetadata(value[key], depth + 1);
    }
    return result;
  }
  throw chatInputError('INVALID_METADATA', '会话元数据格式无效');
}
function serializeChatMetadata(value) {
  const normalized = value == null ? {} : sanitizeChatMetadata(value);
  const json = JSON.stringify(normalized);
  if (Buffer.byteLength(json, 'utf8') > 8192) throw chatInputError('INVALID_METADATA', '会话元数据不能超过 8 KB');
  return { json, value: normalized };
}
function publicChatEvent(row) {
  return { seq: Number(row.seq), threadId: row.thread_id, role: row.role, kind: row.kind, content: row.content, metadata: parseChatMetadata(row.metadata_json), createdAt: row.created_at };
}
function publicChatThread(row) {
  return {
    id: row.id, userId: row.user_id, deviceId: row.device_id, title: row.title,
    createdAt: row.created_at, updatedAt: row.updated_at, deviceName: row.device_name || null,
    deviceStatus: row.device_status || null, accessRole: row.effective_access_role || null,
    codexThreadId: row.codex_thread_id || null, projectId: row.project_id || null,
    projectName: row.project_name || null, cwd: row.cwd || null,
    preview: row.preview || null, isCodex: Number(row.is_codex || 0) === 1,
    provider: row.provider || 'codex',
    archived: Number(row.archived || 0) === 1
  };
}
function isoFromUnixSeconds(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return now();
  const date = new Date(numeric * 1000);
  return Number.isNaN(date.getTime()) ? now() : date.toISOString();
}
function codexText(value, maxLength) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/\u0000/g, '').trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}
function insertCodexThreadAction(deviceId, threadId, codexThreadId, action, createdAt) {
  if (!codexThreadId) return null;
  const id = uid('cta');
  // The latest user intent supersedes any action that has not reached the device yet.
  db.prepare('DELETE FROM codex_thread_actions WHERE device_id=? AND thread_id=? AND completed_at IS NULL')
    .run(deviceId, threadId);
  db.prepare('INSERT INTO codex_thread_actions(id,device_id,thread_id,codex_thread_id,action,created_at) VALUES(?,?,?,?,?,?)')
    .run(id, deviceId, threadId, codexThreadId, action, createdAt);
  return id;
}

function queueCodexThreadAction(deviceId, threadId, codexThreadId, action) {
  if (!codexThreadId) return null;
  const createdAt = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const id = insertCodexThreadAction(deviceId, threadId, codexThreadId, action, createdAt);
    db.exec('COMMIT');
    return id;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

function deviceForChat(user, deviceId) {
  const device = accessibleDevice(user.id, deviceId);
  if (device) {
    device.effective_access_role = user.role === 'admin' ? 'admin' : (device.owner_id === user.id ? 'owner' : device.access_role);
    return device;
  }
  if (user.role === 'admin') {
    const adminDevice = db.prepare(`SELECT d.*, u.username AS owner_name FROM devices d JOIN users u ON u.id=d.owner_id WHERE d.id=?`).get(deviceId);
    if (adminDevice) { adminDevice.effective_access_role = 'admin'; return adminDevice; }
  }
  return null;
}
function chatRoleCanControl(role) {
  return role === 'admin' || role === 'owner' || role === 'operator';
}
function loadChatThread(user, threadId) {
  const row = db.prepare(`SELECT t.*, d.owner_id AS device_owner_id, d.name AS device_name, d.status AS device_status, da.access_role
    FROM chat_threads t JOIN devices d ON d.id=t.device_id
    LEFT JOIN device_access da ON da.device_id=d.id AND da.user_id=?
    WHERE t.id=?`).get(user.id, threadId);
  if (!row) return null;
  const accessRole = row.device_owner_id === user.id ? 'owner' : row.access_role;
  if (user.role !== 'admin' && !accessRole) return null;
  if (user.role !== 'admin' && row.user_id !== user.id && !(Number(row.is_codex || 0) === 1 && ['owner', 'operator'].includes(accessRole))) return null;
  row.effective_access_role = user.role === 'admin' ? 'admin' : accessRole;
  return row;
}
function requireDeviceBearer(req, res) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  if (!match) { error(req, res, 401, 'UNAUTHENTICATED', '缺少设备凭据'); return null; }
  const token = match[1];
  if (token.length < 20 || token.length > 256) { error(req, res, 401, 'BAD_DEVICE_TOKEN', '设备凭据无效'); return null; }
  const device = db.prepare('SELECT d.* FROM devices d JOIN users owner ON owner.id=d.owner_id WHERE d.device_secret_hash=? AND owner.status=\'active\'').get(hashToken(token));
  if (!device) { error(req, res, 401, 'BAD_DEVICE_TOKEN', '设备凭据无效'); return null; }
  return device;
}
function liveKitReady() { return Boolean(LIVEKIT_API_KEY && LIVEKIT_API_SECRET && LIVEKIT_URL); }
function usbTicketReady() { return Boolean(USB_TICKET_SECRET && USB_TICKET_SECRET.length >= 32); }
let usbPresenceCache = { mtimeMs: -1, entries: [] };
function usbPresenceClients() {
  try {
    const stat = fs.statSync(USB_PRESENCE_FILE);
    if (stat.mtimeMs !== usbPresenceCache.mtimeMs) {
      const payload = JSON.parse(fs.readFileSync(USB_PRESENCE_FILE, 'utf8'));
      usbPresenceCache = { mtimeMs: stat.mtimeMs, entries: Array.isArray(payload.clients) ? payload.clients : [] };
    }
    const nowSeconds = Date.now() / 1000;
    const clients = new Map();
    for (const item of usbPresenceCache.entries) {
      const id = String(item.device_id || '');
      const lastSeen = Number(item.last_seen || 0);
      if (id && Number.isFinite(lastSeen) && nowSeconds - lastSeen <= 45) clients.set(id, item);
    }
    return clients;
  } catch {
    usbPresenceCache = { mtimeMs: -1, entries: [] };
    return new Map();
  }
}
function isUsbRelayOnline(deviceId) { return usbPresenceClients().has(String(deviceId)); }
async function revokeUsbRelayDevice(deviceId, revokeHost = false) {
  try {
    const response = await fetch(`${USB_RELAY_ADMIN_URL}/revoke?device_id=${encodeURIComponent(deviceId)}&host=${revokeHost ? '1' : '0'}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + USB_TICKET_SECRET },
      signal: AbortSignal.timeout(3000)
    });
    if (!response.ok) console.error('usb.revoke_failed', deviceId, response.status);
  } catch (error) {
    console.error('usb.revoke_failed', deviceId, error?.name || 'NETWORK');
  }
}
async function revokeRealtimeAccessForUser(userId) {
  const devices = db.prepare(`SELECT DISTINCT d.id FROM devices d
    LEFT JOIN device_access da ON da.device_id=d.id
    WHERE d.owner_id=? OR da.user_id=?`).all(userId, userId);
  for (const device of devices) await revokeUsbRelayDevice(device.id, false);
  db.prepare(`UPDATE android_remote_sessions SET status='closed',closed_at=?,close_reason='access_revoked'
    WHERE requester_id=? AND status IN ('pending','approved')`).run(now(), userId);
  db.prepare(`UPDATE remote_requests SET status='cancelled'
    WHERE (requester_id=? OR owner_id=?) AND status IN ('pending','approved') AND redeemed_at IS NULL`).run(userId, userId);
}
function usbTicket(role, deviceId, subject, ttlSeconds = USB_TICKET_MINUTES * 60) {
  if (!usbTicketReady()) throw new Error('USB_TICKET_NOT_CONFIGURED');
  const issued = Math.floor(Date.now() / 1000);
  const payload = { iss: 'arch-console', aud: 'arch-usb', sub: String(subject), role, deviceId: String(deviceId),
    iat: issued, nbf: issued - 5, exp: issued + ttlSeconds, jti: crypto.randomBytes(18).toString('base64url') };
  const unsigned = b64url(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', USB_TICKET_SECRET).update(unsigned).digest('base64url');
  return unsigned + '.' + signature;
}
function b64url(value) { return Buffer.from(value).toString('base64url'); }
function liveKitToken(identity, roomName, role, ttlSeconds = 900) {
  if (!liveKitReady()) throw new Error('LIVEKIT_NOT_CONFIGURED');
  const issued = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const video = {
    room: roomName, roomJoin: true, canSubscribe: true, canPublishData: true,
    canPublish: role === 'target',
    canPublishSources: role === 'target' ? ['screen_share', 'screen_share_audio'] : []
  };
  const payload = { iss: LIVEKIT_API_KEY, sub: identity, nbf: issued - 5, exp: issued + ttlSeconds, jti: identity + ':' + crypto.randomBytes(6).toString('hex'), video };
  const unsigned = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', LIVEKIT_API_SECRET).update(unsigned).digest('base64url');
  return unsigned + '.' + signature;
}
function publicAndroidSession(row) {
  return { id: row.id, deviceId: row.device_id, requesterId: row.requester_id, status: row.status,
    scopes: (() => { try { return JSON.parse(row.scopes_json || '{}'); } catch { return {}; } })(),
    createdAt: row.created_at, expiresAt: row.expires_at, approvedAt: row.approved_at };
}
function createSession(req, res, userId, client = 'web') {
  const raw = crypto.randomBytes(32).toString('base64url'); const id = uid('ses'); const csrf = crypto.randomBytes(24).toString('base64url');
  const role = db.prepare('SELECT role FROM users WHERE id=?').get(userId)?.role || 'user';
  client = ['web', 'agent', 'android'].includes(client) ? client : 'web';
  const hours = client === 'android' ? ANDROID_SESSION_DAYS * 24 : client === 'agent' ? DESKTOP_SESSION_DAYS * 24 : (role === 'admin' ? ADMIN_SESSION_HOURS : SESSION_HOURS);
  const t = new Date(); const expires = new Date(t.getTime() + hours * 3600 * 1000);
  db.prepare(`INSERT INTO sessions(id,user_id,token_hash,csrf_token,created_at,last_seen,expires_at,ip,user_agent,client)
              VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, userId, hashToken(raw), csrf, t.toISOString(), t.toISOString(), expires.toISOString(), getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 300), client);
  setCookie(req, res, 'arch_session', raw, { maxAge: hours * 3600, expires });
  return { raw, sessionId: id, csrf, expiresAt: expires.toISOString() };
}
function generatePairingCode() { return String(crypto.randomInt(0, 100000000)).padStart(8, '0'); }
function assistCodeForDevice(deviceId) {
  const digest = crypto.createHmac('sha256', SECRET_KEY).update('arch-remote-assist-device:' + String(deviceId)).digest();
  return String(digest.readUInt32BE(0) % 1000000000).padStart(9, '0');
}
function generateAssistPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let value = '';
  for (let i = 0; i < 8; i += 1) value += alphabet[crypto.randomInt(0, alphabet.length)];
  return value;
}
function requestTargetDevice(target, kind, requesterId) {
  const value = String(target || '').trim();
  let devices = [];
  if (/^\d{9}$/.test(value)) {
    const row = db.prepare(`SELECT d.* FROM remote_assist_codes rc JOIN devices d ON d.id=rc.device_id
      JOIN users u ON u.id=d.owner_id WHERE rc.code_hmac=? AND rc.used_at IS NULL AND rc.expires_at>? AND u.status='active'
      LIMIT 1`).get(hmac('arch-remote-assist-code:' + value), now());
    if (row) devices = [row];
  } else {
    if (!/^[A-Za-z0-9_]{3,32}$/.test(value)) return null;
    const user = db.prepare("SELECT id FROM users WHERE username=? COLLATE NOCASE AND status='active'").get(value);
    if (!user) return null;
    devices = db.prepare("SELECT * FROM devices WHERE owner_id=? AND status='online' ORDER BY COALESCE(last_seen,created_at) DESC").all(user.id);
  }
  devices = devices.filter(device => device.status === 'online' && device.last_seen && Date.now() - new Date(device.last_seen).getTime() <= 90_000);
  for (const device of devices) {
    let capabilities = []; try { capabilities = JSON.parse(device.capabilities_json || '[]'); } catch {}
    if (kind === 'desktop' && capabilities.includes('desktop') && device.mesh_node_id && device.mesh_group_id) return device;
    if (kind === 'usb' && capabilities.includes('usb_host') && isUsbRelayOnline(device.id)) return device;
  }
  return null;
}
function publicRemoteRequest(row, requesterName = null, deviceName = null) {
  let options = {}; try { options = JSON.parse(row.options_json || '{}'); } catch {}
  return { id: row.id, kind: row.kind, status: row.status, options,
    requesterName: requesterName || row.requester_name || null,
    deviceName: deviceName || row.device_name || null,
    createdAt: row.created_at, expiresAt: row.expires_at, respondedAt: row.responded_at };
}
function assistPasswordHmac(deviceId, code, password) {
  return hmac('arch-remote-assist-password:' + String(deviceId) + ':' + String(code) + ':' + String(password));
}

function validateRemoteAssistCredentials(req, res, auth, body) {
  const code = typeof body.code === 'string' ? body.code.replace(/\D/g, '').slice(0, 9) : '';
  const password = typeof body.password === 'string' ? body.password.trim().toUpperCase().slice(0, 16) : '';
  if (!/^\d{9}$/.test(code) || !/^[A-Z0-9]{8,16}$/.test(password)) {
    error(req, res, 400, 'INVALID_ASSIST_CREDENTIALS', '请输入正确的识别码和验证码');
    return null;
  }
  const record = db.prepare(`SELECT rc.id AS assist_id, rc.device_id AS assist_device_id, rc.password_hmac AS assist_password_hmac, rc.created_at AS assist_created_at, rc.expires_at AS assist_expires_at, rc.used_at AS assist_used_at, rc.failed_attempts AS assist_failed_attempts, d.*, u.status AS owner_status FROM remote_assist_codes rc
    JOIN devices d ON d.id=rc.device_id JOIN users u ON u.id=d.owner_id WHERE rc.code_hmac=?`).get(hmac('arch-remote-assist-code:' + code));
  if (!record || record.owner_status !== 'active' || record.assist_used_at) {
    error(req, res, 404, 'ASSIST_NOT_FOUND', '识别码或验证码无效，请向对方确认');
    return null;
  }
  if (new Date(record.assist_expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM remote_assist_codes WHERE id=?').run(record.assist_id);
    error(req, res, 410, 'ASSIST_EXPIRED', '验证码已过期，请让对方刷新');
    return null;
  }
  if (Number(record.assist_failed_attempts || 0) >= 10) {
    db.prepare('DELETE FROM remote_assist_codes WHERE id=?').run(record.assist_id);
    error(req, res, 429, 'ASSIST_LOCKED', '验证码错误次数过多，请让对方刷新');
    return null;
  }
  if (!safeEqual(record.assist_password_hmac, assistPasswordHmac(record.id, code, password))) {
    db.prepare('UPDATE remote_assist_codes SET failed_attempts=failed_attempts+1 WHERE id=?').run(record.assist_id);
    audit(auth, req, 'remote_assist.bad_password', 'device', record.id, null);
    error(req, res, 403, 'ASSIST_DENIED', '识别码或验证码无效，请向对方确认');
    return null;
  }
  const stale = !record.last_seen || Date.now() - new Date(record.last_seen).getTime() > 90_000;
  if (record.status !== 'online' || stale) {
    error(req, res, 409, 'DEVICE_OFFLINE', '对方设备当前不在线');
    return null;
  }
  return { code, record };
}
async function ensureMeshGroup(device) {
  if (device.mesh_group_id) return device.mesh_group_id;
  const group = await mesh.createDeviceGroup(device.id);
  db.prepare('UPDATE devices SET mesh_group_id=?,updated_at=? WHERE id=?').run(group.id, now(), device.id);
  return group.id;
}
async function closeRemoteSession(row, reason = 'expired') {
  if (!row || row.closed_at) return;
  db.prepare('UPDATE remote_sessions SET handoff_cipher=NULL,expires_at=?,close_reason=? WHERE id=? AND closed_at IS NULL').run(now(), reason, row.id);
  try {
    await mesh.removeTemporaryUser(row.mesh_user_id);
    db.prepare('UPDATE remote_sessions SET closed_at=? WHERE id=? AND closed_at IS NULL').run(now(), row.id);
  } catch (error) {
    // Keep closed_at NULL and expire the row so the sweeper retries cleanup.
    console.error('remote.cleanup_failed', row.id, error.code || '');
  }
}
async function closeRemoteSessionsForDevice(deviceId, reason) {
  const rows = db.prepare('SELECT * FROM remote_sessions WHERE device_id=? AND closed_at IS NULL').all(deviceId);
  for (const row of rows) await closeRemoteSession(row, reason);
}
async function closeRemoteSessionsForUserDevice(deviceId, userId, reason) {
  const rows = db.prepare('SELECT * FROM remote_sessions WHERE device_id=? AND user_id=? AND closed_at IS NULL').all(deviceId, userId);
  for (const row of rows) await closeRemoteSession(row, reason);
}
function closeAndroidSessionsForDevice(deviceId, reason, requesterId = null) {
  if (requesterId) {
    db.prepare(`UPDATE android_remote_sessions SET status='closed',closed_at=?,close_reason=?
      WHERE device_id=? AND requester_id=? AND status IN ('pending','approved')`).run(now(), reason, deviceId, requesterId);
  } else {
    db.prepare(`UPDATE android_remote_sessions SET status='closed',closed_at=?,close_reason=?
      WHERE device_id=? AND status IN ('pending','approved')`).run(now(), reason, deviceId);
  }
}
function sweepExpiredSessions() {
  const cutoff = new Date(Date.now() - SESSION_RETENTION_DAYS * 24 * 3600 * 1000).toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at<=? OR last_seen<=?').run(now(), cutoff);
}

function sweepCodexHistoryRequests() {
  const cutoff = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  db.prepare("UPDATE codex_history_requests SET completed_at=?,error_code='REQUEST_EXPIRED' WHERE completed_at IS NULL AND requested_at<=?").run(now(), cutoff);
}

async function sweepRemoteSessions() {
  const rows = db.prepare('SELECT * FROM remote_sessions WHERE closed_at IS NULL AND expires_at<=?').all(now());
  for (const row of rows) await closeRemoteSession(row, 'expired');
}
function scheduleRemoteSession(row) {
  const delay = Math.max(1000, Math.min(2_147_000_000, new Date(row.expires_at).getTime() - Date.now() + 1000));
  const timer = setTimeout(() => closeRemoteSession(row, 'expired').catch((error) => console.error('remote.close_failed', error.code || '')), delay);
  timer.unref();
}
function remoteHostAllowed(req) {
  const host = String(req.headers.host || '').toLowerCase();
  return host === REMOTE_HOST || host.startsWith('127.0.0.1:') || host.startsWith('localhost:');
}
function remoteUrl(sessionId, ticket, initialMode) {
  return REMOTE_ORIGIN + '/api/remote/handoff/' + encodeURIComponent(sessionId) + '?ticket=' + encodeURIComponent(ticket) + (initialMode === 'files' ? '&mode=files' : '');
}

const meshLookupAt = new Map();
function refreshMeshNode(device) {
  if (!device || !device.mesh_group_id || device.mesh_node_id) return;
  const last = meshLookupAt.get(device.id) || 0;
  if (Date.now() - last < 10_000) return;
  meshLookupAt.set(device.id, Date.now());
  mesh.listGroupDevices(device.mesh_group_id).then((rows) => {
    if (!rows.length) return;
    const nodeId = rows[0].nodeId;
    const capabilities = new Set(['desktop', 'keyboard', 'mouse', 'files', 'audio', 'clipboard', 'multi_monitor']);
    try { for (const item of JSON.parse(device.capabilities_json || '[]')) if (typeof item === 'string') capabilities.add(item); } catch {}
    db.prepare('UPDATE devices SET mesh_node_id=?,mesh_enrolled_at=?,capabilities_json=?,updated_at=? WHERE id=?').run(nodeId, now(), JSON.stringify([...capabilities]), now(), device.id);
    audit(null, { headers: {}, socket: {} }, 'device.remote_enrolled', 'device', device.id, { nodeId });
  }).catch((error) => console.error('mesh.node_lookup_failed', device.id, error.code || ''));
}
function userRows(query = '%') {
  return db.prepare(`SELECT id,username,email,role,status,force_password_change,created_at,updated_at FROM users
    WHERE username LIKE ? OR COALESCE(email,'') LIKE ? ORDER BY created_at DESC`).all(query, query).map(publicUser);
}
function deviceRowsForUser(userId, admin = false, query = '%') {
  const sql = admin
    ? `SELECT d.*, u.username AS owner_name FROM devices d JOIN users u ON u.id=d.owner_id WHERE d.name LIKE ? OR COALESCE(d.hostname,'') LIKE ? ORDER BY d.created_at DESC`
    : `SELECT d.*, da.access_role, u.username AS owner_name FROM devices d JOIN device_access da ON da.device_id=d.id AND da.user_id=? JOIN users u ON u.id=d.owner_id WHERE d.name LIKE ? OR COALESCE(d.hostname,'') LIKE ? ORDER BY d.created_at DESC`;
  return (admin ? db.prepare(sql).all(query, query) : db.prepare(sql).all(userId, query, query)).map(publicDevice);
}
function bootstrap() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count === 0) {
    const username = process.env.ARCH_BOOTSTRAP_ADMIN_USER || 'admin';
    const password = process.env.ARCH_BOOTSTRAP_ADMIN_PASSWORD || `ArchRemote!${crypto.randomBytes(8).toString('hex')}`;
    const problem = passwordProblem(password); if (problem) throw new Error(`初始管理员密码不符合要求: ${problem}`);
    const user = createUser({ username, password, role: 'admin', forcePasswordChange: 0 });
    audit({ user: { id: user.id } }, { headers: {}, socket: {} }, 'bootstrap.admin_created', 'user', user.id);
    fs.writeFileSync(path.join(DATA_DIR, 'bootstrap-admin.txt'), `用户名: ${username}\n初始密码: ${password}\n请登录后立即修改。\n`, { mode: 0o600 });
    console.log(`[bootstrap] 已创建管理员 ${username}。凭据写入 ${path.join(DATA_DIR, 'bootstrap-admin.txt')}`);
  }
}
bootstrap();

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname; if (rel === '/docs' || rel === '/docs/') rel = '/docs.html';
  const file = path.resolve(PUBLIC_DIR, `.${rel}`);
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== path.join(PUBLIC_DIR, 'index.html')) return false;
  let stat; try { stat = fs.statSync(file); } catch { return false; } if (!stat.isFile()) return false;
  securityHeaders(req, res); const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600', 'Content-Length': stat.size });
  fs.createReadStream(file).pipe(res); return true;
}
async function route(req, res) {
  const url = new URL(req.url, PUBLIC_ORIGIN); const p = url.pathname; const method = req.method;
  if (!validBrowserOrigin(req)) return error(req, res, 403, 'ORIGIN_REJECTED', '请求来源不受信任');
  if (p === '/api/health' && method === 'GET') return json(req, res, 200, { ok: true, service: 'arch-console', version: '2.4.69', time: now() });
  if (p === '/downloads/archremote/windows/stable/manifest.json' && method === 'GET') {
    res.writeHead(302, { Location: PUBLIC_ORIGIN + '/downloads/windows-stable.json', 'Cache-Control': 'no-store', 'Content-Length': 0 });
    return res.end();
  }
  if (p === '/api/bootstrap' && method === 'GET') {
    const auth = getAuth(req);
    return json(req, res, 200, { ok: true, authenticated: Boolean(auth), user: auth ? publicUser(auth.user) : null, csrfToken: auth ? auth.session.csrf_token : null, portalName: setting('portal_name', 'ARCH远程'), registrationMode: setting('registration_mode', 'open') });
  }

  if (p === '/api/auth/login' && method === 'POST') {
    const body = await readJson(req); const identity = String(body.identity || body.username || '').trim(); const password = String(body.password || '');
    if (!rateLimit(`login-ip:${getClientIp(req)}`, 50, 15 * 60 * 1000) || !rateLimit(`login-pair:${getClientIp(req)}:${identity.toLowerCase()}`, 8, 15 * 60 * 1000)) {
      return error(req, res, 429, 'RATE_LIMITED', '登录尝试过多，请稍后再试');
    }
    if (!identity || !password) return error(req, res, 400, 'INVALID_INPUT', '请输入账号和密码');
    const user = db.prepare('SELECT * FROM users WHERE username=? OR email=?').get(identity, identity);
    if (!user || user.status !== 'active' || !verifyPassword(password, user.password_hash)) {
      db.prepare(`INSERT INTO audit_logs(id,actor_id,action,target_type,target_id,ip,user_agent,details_json,created_at) VALUES(?,NULL,?,?,?,?,?,?,?)`).run(uid('aud'), 'auth.login_failed', 'user', null, getClientIp(req), String(req.headers['user-agent'] || '').slice(0,300), JSON.stringify({ identity: identity.slice(0,80) }), now());
      return error(req, res, 401, 'BAD_CREDENTIALS', '账号或密码不正确');
    }
    const androidClient = body.client === 'android' && /^ARCHRemote-Android\//i.test(String(req.headers['user-agent'] || '')) && user.role !== 'admin';
    const session = createSession(req, res, user.id, body.client === 'agent' ? 'agent' : (androidClient ? 'android' : 'web'));
    audit({ user }, req, 'auth.login', 'user', user.id, { client: body.client || 'web' });
    return json(req, res, 200, { ok: true, user: publicUser(user), csrfToken: session.csrf, accessToken: body.client === 'agent' ? session.raw : undefined });
  }

  if (p === '/api/auth/register' && method === 'POST') {
    const mode = setting('registration_mode', 'open'); if (mode === 'closed') return error(req, res, 403, 'REGISTRATION_CLOSED', '当前未开放注册');
    if (!rateLimit(`register:${getClientIp(req)}`, 5, 60 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '注册请求过多，请稍后再试');
    const body = await readJson(req); const username = String(body.username || '').trim(); const email = String(body.email || '').trim() || null; const password = String(body.password || '');
    if (!/^[A-Za-z0-9_]{3,32}$/.test(username)) return error(req, res, 400, 'INVALID_USERNAME', '用户名需为 3–32 位字母、数字或下划线');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return error(req, res, 400, 'INVALID_EMAIL', '邮箱格式不正确');
    const problem = passwordProblem(password); if (problem) return error(req, res, 400, 'WEAK_PASSWORD', problem);
    try {
      let user;
      db.exec('BEGIN IMMEDIATE');
      user = createUser({ username, email, password, role: 'user' });
      db.exec('COMMIT');
      audit({ user }, req, 'auth.register', 'user', user.id, { registrationMode: mode });
      const session = createSession(req, res, user.id, body.client === 'android' ? 'android' : 'web');
      return json(req, res, 201, { ok: true, user: publicUser(user), csrfToken: session.csrf });
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      if (String(e.message).includes('UNIQUE')) return error(req, res, 409, 'ACCOUNT_EXISTS', '用户名或邮箱已被使用');
      throw e;
    }
  }

  if (p === '/api/auth/logout' && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    db.prepare('DELETE FROM sessions WHERE id=?').run(auth.session.id); clearCookie(req, res, 'arch_session'); audit(auth, req, 'auth.logout', 'user', auth.user.id);
    return json(req, res, 200, { ok: true });
  }
  if (p === '/api/me' && method === 'GET') {
    const auth = requireAuth(req, res); if (!auth) return;
    return json(req, res, 200, { ok: true, user: publicUser({ ...auth.user, updated_at: auth.session.updated_at }), csrfToken: auth.session.csrf_token, registrationMode: setting('registration_mode', 'open'), portalName: setting('portal_name', 'ARCH远程') });
  }
  if (p === '/api/me/password' && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!rateLimit(`password:${auth.user.id}`, 8, 60 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '操作过于频繁，请稍后再试');
    const body = await readJson(req); const current = String(body.currentPassword || ''); const next = String(body.newPassword || '');
    const row = db.prepare('SELECT password_hash FROM users WHERE id=?').get(auth.user.id);
    if (!verifyPassword(current, row.password_hash)) return error(req, res, 400, 'BAD_CURRENT_PASSWORD', '当前密码不正确');
    const problem = passwordProblem(next); if (problem) return error(req, res, 400, 'WEAK_PASSWORD', problem);
    if (current === next) return error(req, res, 400, 'PASSWORD_UNCHANGED', '新密码不能与当前密码相同');
    db.prepare('UPDATE users SET password_hash=?,force_password_change=0,updated_at=? WHERE id=?').run(hashPassword(next), now(), auth.user.id);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND id<>?').run(auth.user.id, auth.session.id); audit(auth, req, 'security.password_changed', 'user', auth.user.id);
    await revokeRealtimeAccessForUser(auth.user.id);
    return json(req, res, 200, { ok: true, message: '密码已修改，其他设备已退出登录' });
  }
  if (p === '/api/me/sessions' && method === 'GET') {
    const auth = requireAuth(req, res); if (!auth) return;
    const rows = db.prepare('SELECT id,created_at,last_seen,expires_at,ip,user_agent,client FROM sessions WHERE user_id=? ORDER BY last_seen DESC').all(auth.user.id);
    return json(req, res, 200, { ok: true, sessions: rows.map(s => ({ id: s.id, createdAt: s.created_at, lastSeen: s.last_seen, expiresAt: s.expires_at, ip: s.ip, userAgent: s.user_agent, client: s.client, current: s.id === auth.session.id })) });
  }
  if (p.match(/^\/api\/me\/sessions\/[^/]+$/) && method === 'DELETE') {
    const auth = requireAuth(req, res); if (!auth) return; const id = p.split('/').pop();
    const target = db.prepare('SELECT id FROM sessions WHERE id=? AND user_id=?').get(id, auth.user.id); if (!target) return error(req, res, 404, 'NOT_FOUND', '会话不存在');
    db.prepare('DELETE FROM sessions WHERE id=?').run(id); if (id === auth.session.id) clearCookie(req, res, 'arch_session'); audit(auth, req, 'security.session_revoked', 'session', id);
    await revokeRealtimeAccessForUser(auth.user.id);
    return json(req, res, 200, { ok: true });
  }

  if (p === '/api/devices' && method === 'GET') {
    const auth = requireAuth(req, res); if (!auth) return;
    return json(req, res, 200, { ok: true, devices: deviceRowsForUser(auth.user.id, auth.user.role === 'admin', `%${String(url.searchParams.get('q') || '').trim()}%`) });
  }
  if (p === '/api/devices/register' && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return; const body = await readJson(req);
    if (!rateLimit(`device-register:${auth.user.id}`, 10, 60 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '设备注册过于频繁，请稍后再试');
    const deviceCount = db.prepare('SELECT COUNT(*) AS n FROM devices WHERE owner_id=?').get(auth.user.id)?.n || 0;
    if (deviceCount >= 20) return error(req, res, 409, 'DEVICE_LIMIT', '每个账号最多添加 20 台设备');
    const name = String(body.name || body.hostname || '未命名设备').trim().slice(0, 80) || '未命名设备';
    const hostname = String(body.hostname || '').trim().slice(0, 120) || null; const os = String(body.os || 'Windows').trim().slice(0, 120);
    const version = String(body.appVersion || '2.1.3').trim().slice(0, 40);
    const capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter(x => typeof x === 'string').slice(0, 20) : ['heartbeat', 'pairing'];
    const secret = crypto.randomBytes(32).toString('base64url'); const t = now(); const id = uid('dev');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`INSERT INTO devices(id,name,hostname,os,app_version,owner_id,status,last_seen,created_at,updated_at,device_secret_hash,capabilities_json,group_name)
        VALUES(?,?,?,?,?,?,'offline',?,?,?,?,?,'默认分组')`).run(id, name, hostname, os, version, auth.user.id, t, t, t, hashToken(secret), JSON.stringify(capabilities));
      db.prepare('INSERT INTO device_access(device_id,user_id,access_role,created_at) VALUES(?,?,?,?)').run(id, auth.user.id, 'owner', t); db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    await ensureMeshGroup(db.prepare('SELECT * FROM devices WHERE id=?').get(id)).catch((error) => { audit(auth, req, 'device.remote_group_failed', 'device', id, { code: error.code || 'MESH_GROUP_FAILED' }); });
    audit(auth, req, 'device.registered', 'device', id, { name, hostname });
    return json(req, res, 201, { ok: true, device: publicDevice(accessibleDevice(auth.user.id, id)), deviceSecret: secret });
  }
  if (p.match(/^\/api\/devices\/[^/]+$/) && ['PATCH', 'DELETE'].includes(method)) {
    const auth = requireAuth(req, res); if (!auth) return; const id = p.split('/').pop(); const d = accessibleDevice(auth.user.id, id);
    if (!d) return error(req, res, 404, 'NOT_FOUND', '设备不存在');
    const ownsDevice = auth.user.role === 'admin' || d.owner_id === auth.user.id;
    if (method === 'PATCH') {
      if (!ownsDevice) return error(req, res, 403, 'FORBIDDEN', '只有设备所有者可以修改设备');
      const body = await readJson(req); const name = body.name == null ? d.name : String(body.name).trim().slice(0, 80); const group = body.group == null ? d.group_name : String(body.group).trim().slice(0, 40) || '默认分组';
      if (!name) return error(req, res, 400, 'INVALID_NAME', '设备名称不能为空');
      db.prepare('UPDATE devices SET name=?,group_name=?,updated_at=? WHERE id=?').run(name, group, now(), id); audit(auth, req, 'device.updated', 'device', id, { name, group });
      return json(req, res, 200, { ok: true, device: publicDevice(accessibleDevice(auth.user.id, id)) });
    }
    if (!ownsDevice) {
      const removed = db.prepare('DELETE FROM device_access WHERE device_id=? AND user_id=?').run(id, auth.user.id);
      if (!removed.changes) return error(req, res, 403, 'FORBIDDEN', '没有可移除的设备访问权限');
      await revokeUsbRelayDevice(id, false);
      await closeRemoteSessionsForUserDevice(id, auth.user.id, 'access_removed');
      closeAndroidSessionsForDevice(id, 'access_removed', auth.user.id);
      audit(auth, req, 'device.access_removed', 'device', id, { name: d.name });
      return json(req, res, 200, { ok: true, removedAccess: true });
    }
    await revokeUsbRelayDevice(id, true);
    await closeRemoteSessionsForDevice(id, 'device_deleted');
    closeAndroidSessionsForDevice(id, 'device_deleted');
    if (d.mesh_group_id) await mesh.removeDeviceGroup(d.mesh_group_id).catch((error) => console.error('mesh.group_delete_failed', error.code || ''));
    db.prepare('DELETE FROM devices WHERE id=?').run(id); audit(auth, req, 'device.deleted', 'device', id, { name: d.name });
    return json(req, res, 200, { ok: true, removedAccess: false });
  }
  if (p.match(/^\/api\/devices\/[^/]+\/pairing$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return; const id = p.split('/')[3]; const d = accessibleDevice(auth.user.id, id);
    if (!d) return error(req, res, 404, 'NOT_FOUND', '设备不存在');
    if (auth.user.role !== 'admin' && d.owner_id !== auth.user.id) return error(req, res, 403, 'FORBIDDEN', '只有设备所有者可以创建配对码');
    db.prepare('UPDATE pairing_codes SET consumed_at=? WHERE device_id=? AND consumed_at IS NULL').run(now(), id);
    let code; do { code = generatePairingCode(); } while (db.prepare('SELECT 1 FROM pairing_codes WHERE code_hmac=?').get(hmac(code)));
    const expires = new Date(Date.now() + 10 * 60 * 1000);
    db.prepare('INSERT INTO pairing_codes(id,device_id,code_hmac,created_at,expires_at) VALUES(?,?,?,?,?)').run(uid('pair'), id, hmac(code), now(), expires.toISOString());
    const payload = `${PUBLIC_ORIGIN}/pair?code=${code}`;
    const qrSvg = await QRCode.toString(payload, { type: 'svg', margin: 1, width: 260, color: { dark: '#0B1115', light: '#FFFFFF' } });
    const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
    const qrMatrix = Array.from({ length: qr.modules.size }, (_, y) => Array.from({ length: qr.modules.size }, (_, x) => Boolean(qr.modules.get(y, x))));
    audit(auth, req, 'pairing.code_created', 'device', id, { expiresAt: expires.toISOString() });
    return json(req, res, 200, { ok: true, code, expiresAt: expires.toISOString(), qrSvg, qrMatrix: { size: qr.modules.size, data: qrMatrix }, payload });
  }
  if (p === '/api/pairing/claim' && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!rateLimit(`pair:${auth.user.id}:${getClientIp(req)}`, 10, 15 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '配对尝试过多，请稍后再试');
    const body = await readJson(req); const code = String(body.code || '').replace(/\s/g, '');
    if (!/^\d{8}$/.test(code)) return error(req, res, 400, 'INVALID_CODE', '请输入 8 位数字配对码');
    const row = db.prepare('SELECT * FROM pairing_codes WHERE code_hmac=? AND consumed_at IS NULL AND expires_at>?').get(hmac(code), now());
    if (!row) return error(req, res, 404, 'PAIRING_CODE_INVALID', '配对码无效、已使用或已过期');
    const device = db.prepare('SELECT * FROM devices WHERE id=?').get(row.device_id); if (!device) return error(req, res, 404, 'NOT_FOUND', '设备不存在');
    if (device.owner_id === auth.user.id) return error(req, res, 409, 'ALREADY_OWNED', '这台设备已在你名下');
    db.exec('BEGIN IMMEDIATE');
    try {
      const claim = db.prepare('UPDATE pairing_codes SET consumed_at=?,consumed_by=? WHERE id=? AND consumed_at IS NULL AND expires_at>?').run(now(), auth.user.id, row.id, now());
      if (!claim.changes) { db.exec('ROLLBACK'); return error(req, res, 409, 'PAIRING_CODE_USED', '配对码已被使用或已过期'); }
      db.prepare(`INSERT INTO device_access(device_id,user_id,access_role,created_at) VALUES(?,?,'operator',?)
        ON CONFLICT(device_id,user_id) DO UPDATE SET access_role='operator'`).run(device.id, auth.user.id, now()); db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    audit(auth, req, 'pairing.claimed', 'device', device.id, { ownerId: device.owner_id });
    return json(req, res, 200, { ok: true, device: publicDevice(accessibleDevice(auth.user.id, device.id)) });
  }
  if (p === '/api/device/revoke' && method === 'POST') {
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const device = bearer ? db.prepare('SELECT id FROM devices WHERE device_secret_hash=?').get(hashToken(bearer)) : null;
    if (!device) return error(req, res, 401, 'BAD_DEVICE_TOKEN', '设备凭据无效');
    await revokeUsbRelayDevice(device.id, true);
    db.prepare("UPDATE devices SET device_secret_hash=?,status='offline',updated_at=? WHERE id=?").run(hashToken(crypto.randomBytes(32)), now(), device.id);
    db.prepare(`INSERT INTO audit_logs(id,actor_id,action,target_type,target_id,ip,user_agent,details_json,created_at) VALUES(?,NULL,?,?,?,?,?,?,?)`).run(uid('aud'), 'device.revoked', 'device', device.id, getClientIp(req), String(req.headers['user-agent'] || '').slice(0,300), '{}', now());
    return json(req, res, 200, { ok: true });
  }


  if (p === '/api/agent/remote-assist/code' && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`assist-code:${device.id}`, 20, 10 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '验证码刷新过于频繁，请稍后再试');
    const code = assistCodeForDevice(device.id);
    const password = generateAssistPassword();
    const created = new Date();
    const expires = new Date(created.getTime() + 10 * 60 * 1000);
    db.prepare('DELETE FROM remote_assist_codes WHERE device_id=?').run(device.id);
    db.prepare(`INSERT INTO remote_assist_codes(id,device_id,code_hmac,password_hmac,created_at,expires_at)
      VALUES(?,?,?,?,?,?)`).run(uid('rac'), device.id, hmac('arch-remote-assist-code:' + code),
      assistPasswordHmac(device.id, code, password), created.toISOString(), expires.toISOString());
    audit({ user: { id: device.owner_id } }, req, 'remote_assist.code_created', 'device', device.id, { expiresAt: expires.toISOString() });
    const usbRelay = usbPresenceClients().get(device.id);
    const usbDeviceCount = Number(usbRelay?.device_info?.bound_devices || 0);
    return json(req, res, 201, { ok: true, code, password, expiresAt: expires.toISOString(), remoteReady: Boolean(device.mesh_group_id && device.mesh_node_id), usbReady: usbDeviceCount > 0, usbDeviceCount });
  }
  if (p === '/api/agent/remote-agent' && method === 'GET') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`agent-remote-component:${device.id}`, 10, 10 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '远程组件请求过于频繁，请稍后再试');
    try {
      const groupId = await ensureMeshGroup(device);
      const bytes = await mesh.downloadWindowsAgent(groupId);
      const digest = crypto.createHash('sha256').update(bytes).digest('hex');
      audit({ user: { id: device.owner_id } }, req, 'device.remote_agent_device_downloaded', 'device', device.id, { sha256: digest });
      res.writeHead(200, { 'Content-Type': 'application/vnd.microsoft.portable-executable', 'Content-Disposition': 'attachment; filename="ARCHRemote-Agent-'+device.id+'.exe"', 'Content-Length': bytes.length, 'Cache-Control': 'no-store', 'X-ARCH-SHA256': digest, 'X-Content-Type-Options': 'nosniff' });
      return res.end(bytes);
    } catch (e) {
      console.error('remote.agent_device_download_failed', device.id, e.code || 'REMOTE_AGENT_FAILED');
      return error(req, res, 503, 'REMOTE_AGENT_UNAVAILABLE', '远程组件暂时无法生成，请稍后重试');
    }
  }
  if (p.match(/^\/api\/devices\/[^/]+\/remote-agent$/) && method === 'GET') {
    const auth = requireAuth(req, res); if (!auth) return;
    const id = p.split('/')[3]; const device = accessibleDevice(auth.user.id, id);
    if (!device) return error(req, res, 404, 'NOT_FOUND', '设备不存在');
    if (auth.user.role !== 'admin' && device.owner_id !== auth.user.id) return error(req, res, 403, 'FORBIDDEN', '只有设备所有者可以安装远程组件');
    try {
      const groupId = await ensureMeshGroup(device); const bytes = await mesh.downloadWindowsAgent(groupId);
      const digest = crypto.createHash('sha256').update(bytes).digest('hex');
      audit(auth, req, 'device.remote_agent_downloaded', 'device', id, { sha256: digest });
      res.writeHead(200, { 'Content-Type': 'application/vnd.microsoft.portable-executable', 'Content-Disposition': 'attachment; filename="ARCHRemote-Agent-'+id+'.exe"', 'Content-Length': bytes.length, 'Cache-Control': 'no-store', 'X-ARCH-SHA256': digest, 'X-Content-Type-Options': 'nosniff' });
      return res.end(bytes);
    } catch (e) { return error(req, res, 503, 'REMOTE_AGENT_UNAVAILABLE', '远程组件暂时无法生成，请稍后重试'); }
  }
  if (p.match(/^\/api\/devices\/[^/]+\/usb\/session$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!usbTicketReady()) return error(req, res, 503, 'USB_UNAVAILABLE', 'USB 共享服务尚未就绪');
    if (!rateLimit(`usb-session:${auth.user.id}:${getClientIp(req)}`, 20, 5 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '请求过于频繁，请稍后再试');
    const deviceId = p.split('/')[3]; const device = accessibleDevice(auth.user.id, deviceId);
    if (!device) return error(req, res, 404, 'NOT_FOUND', '设备不存在');
    const role = auth.user.role === 'admin' ? 'admin' : device.owner_id === auth.user.id ? 'owner' : device.access_role;
    if (!['owner', 'operator', 'admin'].includes(role)) return error(req, res, 403, 'FORBIDDEN', '没有使用此设备 USB 的权限');
    if (device.status !== 'online' || !device.last_seen || Date.now() - new Date(device.last_seen).getTime() > 90_000) return error(req, res, 409, 'DEVICE_OFFLINE', '目标设备当前不在线');
    if (!isUsbRelayOnline(deviceId)) return error(req, res, 409, 'USB_HOST_OFFLINE', '共享端 USB 隧道未连接，请先在共享端点击“启动共享”并完成升级');
    let capabilities = []; try { capabilities = JSON.parse(device.capabilities_json || '[]'); } catch {}
    if (!capabilities.includes('usb_host')) return error(req, res, 409, 'USB_NOT_ENABLED', '目标设备尚未启用 USB 共享');
    const expires = new Date(Date.now() + USB_TICKET_MINUTES * 60 * 1000);
    const ticket = usbTicket('controller', deviceId, auth.user.id);
    audit(auth, req, 'usb.session_requested', 'device', deviceId, { expiresAt: expires.toISOString() });
    return json(req, res, 200, { ok: true, relayUrl: USB_RELAY_URL, ticket, deviceId, deviceName: device.name, expiresAt: expires.toISOString() });
  }
  if (p === '/api/agent/usb/ticket' && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    const body = await readJson(req);
    if (!usbTicketReady()) return error(req, res, 503, 'USB_UNAVAILABLE', 'USB 共享服务尚未就绪');
    if (!rateLimit(`usb-host-ticket:${device.id}`, 30, 5 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '请求过于频繁，请稍后再试');
    const capabilities = new Set(); try { for (const item of JSON.parse(device.capabilities_json || '[]')) capabilities.add(item); } catch {}
    capabilities.add('usb_host');
    db.prepare("UPDATE devices SET capabilities_json=?,updated_at=? WHERE id=?").run(JSON.stringify([...capabilities]), now(), device.id);
    const refreshable = body.supportsTicketRefresh === true;
    const ttlSeconds = refreshable ? USB_HOST_TICKET_MINUTES * 60 : 24 * 60 * 60;
    const hostExpires = new Date(Date.now() + ttlSeconds * 1000);
    return json(req, res, 200, { ok: true, relayUrl: USB_RELAY_URL, ticket: usbTicket('host', device.id, 'device:' + device.id, ttlSeconds), deviceId: device.id, callsign: device.name, expiresAt: hostExpires.toISOString() });
  }
  if (p === '/api/agent/usb/offline' && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    const capabilities = new Set(); try { for (const item of JSON.parse(device.capabilities_json || '[]')) capabilities.add(item); } catch {}
    capabilities.delete('usb_host');
    db.prepare('UPDATE devices SET capabilities_json=?,updated_at=? WHERE id=?').run(JSON.stringify([...capabilities]), now(), device.id);
    return json(req, res, 200, { ok: true });
  }

  if (p === '/api/remote-requests' && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!rateLimit(`remote-request:${auth.user.id}`, 20, 10 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '申请过于频繁，请稍后再试');
    const body = await readJson(req, 16 * 1024);
    const target = String(body.target || '').trim();
    const kind = body.kind === 'usb' ? 'usb' : body.kind === 'desktop' ? 'desktop' : '';
    if (!target || !kind) return error(req, res, 400, 'INVALID_REQUEST', '请输入对方识别码或账号，并选择申请功能');
    const device = requestTargetDevice(target, kind, auth.user.id);
    if (!device) {
      const reason = kind === 'usb'
        ? '没有找到已开启 USB 共享的在线设备，请确认对方识别码或账号以及共享状态'
        : '没有找到已启用远程桌面的在线设备，请确认对方识别码或账号以及在线状态';
      return error(req, res, 404, 'TARGET_UNAVAILABLE', reason);
    }
    const active = db.prepare(`SELECT * FROM remote_requests WHERE requester_id=? AND device_id=? AND kind=?
      AND status IN ('pending','approved') AND redeemed_at IS NULL AND expires_at>? ORDER BY created_at DESC LIMIT 1`).get(auth.user.id, device.id, kind, now());
    if (active) return json(req, res, 200, { ok: true, request: publicRemoteRequest(active, null, device.name), reused: true });
    const id = uid('rrq'); const created = new Date(); const expires = new Date(created.getTime() + 2 * 60 * 1000);
    const options = { allowFiles: body.allowFiles === true, viewOnly: body.viewOnly === true };
    db.prepare(`INSERT INTO remote_requests(id,requester_id,device_id,owner_id,kind,status,options_json,created_at,expires_at)
      VALUES(?,?,?,?,?,'pending',?,?,?)`).run(id, auth.user.id, device.id, device.owner_id, kind, JSON.stringify(options), created.toISOString(), expires.toISOString());
    audit(auth, req, 'remote_request.created', 'device', device.id, { requestId: id, kind, target });
    return json(req, res, 201, { ok: true, request: { id, kind, status: 'pending', options, requesterName: auth.user.username, deviceName: device.name, createdAt: created.toISOString(), expiresAt: expires.toISOString(), respondedAt: null }, reused: false });
  }
  if (p.match(/^\/api\/remote-requests\/[^/]+$/) && method === 'GET') {
    const auth = requireAuth(req, res); if (!auth) return;
    const id = p.split('/')[3];
    const row = db.prepare(`SELECT rr.*,u.username AS requester_name,d.name AS device_name,d.owner_id AS device_owner_id
      FROM remote_requests rr JOIN users u ON u.id=rr.requester_id JOIN devices d ON d.id=rr.device_id WHERE rr.id=?`).get(id);
    if (!row) return error(req, res, 404, 'NOT_FOUND', '申请不存在');
    if (auth.user.role !== 'admin' && row.requester_id !== auth.user.id && row.device_owner_id !== auth.user.id) return error(req, res, 403, 'FORBIDDEN', '无权查看此申请');
    if (['pending','approved'].includes(row.status) && row.redeemed_at === null && new Date(row.expires_at).getTime() <= Date.now()) {
      db.prepare("UPDATE remote_requests SET status='expired' WHERE id=? AND status IN ('pending','approved') AND redeemed_at IS NULL").run(id);
      row.status = 'expired';
    }
    return json(req, res, 200, { ok: true, request: publicRemoteRequest(row, row.requester_name, row.device_name) });
  }
  if (p.match(/^\/api\/remote-requests\/[^/]+\/cancel$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    const id = p.split('/')[3];
    const result = db.prepare("UPDATE remote_requests SET status='cancelled' WHERE id=? AND requester_id=? AND status='pending'").run(id, auth.user.id);
    if (!result.changes) return error(req, res, 404, 'NOT_FOUND', '申请不存在或已经处理');
    return json(req, res, 200, { ok: true });
  }
  if (p === '/api/agent/remote-requests/pending' && method === 'GET') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    db.prepare("UPDATE remote_requests SET status='expired' WHERE device_id=? AND status='pending' AND expires_at<=?").run(device.id, now());
    const rows = db.prepare(`SELECT rr.*,u.username AS requester_name,d.name AS device_name
      FROM remote_requests rr JOIN users u ON u.id=rr.requester_id JOIN devices d ON d.id=rr.device_id
      WHERE rr.device_id=? AND rr.status='pending' AND rr.expires_at>? ORDER BY rr.created_at ASC LIMIT 10`).all(device.id, now());
    return json(req, res, 200, { ok: true, requests: rows.map(row => publicRemoteRequest(row, row.requester_name, row.device_name)) });
  }
  if (p.match(/^\/api\/agent\/remote-requests\/[^/]+\/(approve|deny)$/) && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    const action = p.endsWith('/approve') ? 'approve' : 'deny'; const id = p.split('/')[4];
    const row = db.prepare('SELECT * FROM remote_requests WHERE id=? AND device_id=?').get(id, device.id);
    if (!row || row.status !== 'pending' || new Date(row.expires_at).getTime() <= Date.now()) return error(req, res, 404, 'REQUEST_EXPIRED', '申请已失效');
    if (action === 'deny') {
      const result = db.prepare("UPDATE remote_requests SET status='denied',responded_at=? WHERE id=? AND status='pending'").run(now(), id);
      if (!result.changes) return error(req, res, 409, 'REQUEST_HANDLED', '申请已经处理');
      audit(null, req, 'remote_request.denied', 'device', device.id, { requestId: id });
      return json(req, res, 200, { ok: true, status: 'denied' });
    }
    const body = await readJson(req, 16 * 1024);
    const options = row.kind === 'desktop'
      ? { allowFiles: body.allowFiles !== false, viewOnly: body.viewOnly === true }
      : {};
    const approvedExpires = new Date(Date.now() + 5 * 60 * 1000);
    const result = db.prepare("UPDATE remote_requests SET status='approved',options_json=?,responded_at=?,expires_at=? WHERE id=? AND status='pending'")
      .run(JSON.stringify(options), now(), approvedExpires.toISOString(), id);
    if (!result.changes) return error(req, res, 409, 'REQUEST_HANDLED', '申请已经处理');
    audit(null, req, 'remote_request.approved', 'device', device.id, { requestId: id, kind: row.kind, options });
    return json(req, res, 200, { ok: true, status: 'approved', expiresAt: approvedExpires.toISOString() });
  }
  if (p.match(/^\/api\/remote-requests\/[^/]+\/connect$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    const id = p.split('/')[3];
    const row = db.prepare(`SELECT rr.*,d.* ,rr.id AS request_id,rr.kind AS request_kind,rr.options_json AS request_options,
      rr.status AS request_status,rr.expires_at AS request_expires_at,rr.redeemed_at AS request_redeemed_at
      FROM remote_requests rr JOIN devices d ON d.id=rr.device_id WHERE rr.id=?`).get(id);
    if (!row || row.requester_id !== auth.user.id) return error(req, res, 404, 'NOT_FOUND', '申请不存在');
    if (row.request_status !== 'approved' || row.request_redeemed_at || new Date(row.request_expires_at).getTime() <= Date.now()) return error(req, res, 409, 'REQUEST_NOT_READY', '申请尚未同意、已经使用或已过期');
    const stale = !row.last_seen || Date.now() - new Date(row.last_seen).getTime() > 90_000;
    if (row.status !== 'online' || stale) return error(req, res, 409, 'DEVICE_OFFLINE', '对方设备当前不在线');
    if (row.request_kind === 'usb') {
      if (!usbTicketReady()) return error(req, res, 503, 'USB_UNAVAILABLE', 'USB 共享服务尚未就绪');
      const relay = usbPresenceClients().get(row.id);
      if (!relay || Number(relay.device_info?.bound_devices || 0) < 1) return error(req, res, 409, 'USB_NO_SHARED_DEVICE', '对方当前没有可连接的共享 USB 设备');
      const claimed = db.prepare('UPDATE remote_requests SET redeemed_at=? WHERE id=? AND status=\'approved\' AND redeemed_at IS NULL').run(now(), id);
      if (!claimed.changes) return error(req, res, 409, 'REQUEST_USED', '申请已经使用');
      const expires = new Date(Date.now() + USB_TICKET_MINUTES * 60 * 1000);
      const ticket = usbTicket('controller', row.id, auth.user.id);
      audit(auth, req, 'remote_request.usb_connected', 'device', row.id, { requestId: id });
      return json(req, res, 200, { ok: true, kind: 'usb', usb: { ok: true, relayUrl: USB_RELAY_URL, ticket, deviceId: row.id, deviceName: row.name, callsign: row.name, expiresAt: expires.toISOString() } });
    }
    if (!row.mesh_node_id || !row.mesh_group_id) return error(req, res, 409, 'REMOTE_NOT_READY', '对方设备尚未启用远程协助');
    let options = {}; try { options = JSON.parse(row.request_options || '{}'); } catch {}
    const groupId = await ensureMeshGroup(row);
    const sessionId = uid('rse'); const email = `archsession-${sessionId.slice(4)}@${SESSION_EMAIL_DOMAIN}`;
    const meshPassword = `ArchR!${crypto.randomBytes(24).toString('base64url')}9aA`;
    await mesh.createTemporaryUser(email, meshPassword, groupId, { allowFiles: options.allowFiles === true, viewOnly: options.viewOnly === true });
    const ticket = crypto.randomBytes(32).toString('base64url');
    const created = new Date(); const handoffExpires = new Date(created.getTime() + REMOTE_HANDOFF_SECONDS * 1000);
    const expires = new Date(created.getTime() + REMOTE_SESSION_MINUTES * 60 * 1000);
    db.exec('BEGIN IMMEDIATE');
    try {
      const claimed = db.prepare('UPDATE remote_requests SET redeemed_at=? WHERE id=? AND status=\'approved\' AND redeemed_at IS NULL').run(now(), id);
      if (!claimed.changes) { db.exec('ROLLBACK'); return error(req, res, 409, 'REQUEST_USED', '申请已经使用'); }
      db.prepare(`INSERT INTO remote_sessions(id,user_id,device_id,mesh_user_id,mesh_group_id,handoff_hash,handoff_cipher,created_at,handoff_expires_at,expires_at,ip,user_agent)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(sessionId, auth.user.id, row.id, `user//${email}`, groupId, hmac(ticket),
        encryptText(JSON.stringify({ email, password: meshPassword })), now(), handoffExpires.toISOString(), expires.toISOString(), getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 300));
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} await mesh.removeTemporaryUser(`user//${email}`).catch(() => {}); throw e; }
    audit(auth, req, 'remote_request.desktop_connected', 'device', row.id, { requestId: id, sessionId });
    return json(req, res, 201, { ok: true, kind: 'desktop', desktop: { ok: true, sessionId, url: remoteUrl(sessionId, ticket), expiresAt: expires.toISOString(), handoffExpiresAt: handoffExpires.toISOString(),
      capabilities: ['desktop','keyboard','mouse','audio','clipboard','multi_monitor', ...(options.allowFiles ? ['files'] : [])] } });
  }

  if (p.match(/^\/api\/devices\/[^/]+\/android-remote\/request$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!liveKitReady()) return error(req, res, 503, 'ANDROID_REMOTE_UNAVAILABLE', '手机协助服务尚未就绪');
    if (!rateLimit(`android-remote-request:${auth.user.id}:${getClientIp(req)}`, 12, 5 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '发起过于频繁，请稍后再试');
    const deviceId = p.split('/')[3]; const device = accessibleDevice(auth.user.id, deviceId);
    if (!device) return error(req, res, 404, 'NOT_FOUND', '设备不存在');
    const role = auth.user.role === 'admin' ? 'admin' : device.owner_id === auth.user.id ? 'owner' : device.access_role;
    if (!['owner', 'operator', 'admin'].includes(role)) return error(req, res, 403, 'FORBIDDEN', '没有控制这台设备的权限');
    if (!String(device.os || '').toLowerCase().includes('android')) return error(req, res, 409, 'NOT_ANDROID', '这台设备不支持手机协助');
    if (device.status !== 'online' || !device.last_seen || Date.now() - new Date(device.last_seen).getTime() > 90_000) return error(req, res, 409, 'DEVICE_OFFLINE', '目标手机当前不在线');
    const active = db.prepare("SELECT id FROM android_remote_sessions WHERE device_id=? AND requester_id=? AND status IN ('pending','approved') AND expires_at>? ORDER BY created_at DESC LIMIT 1").get(deviceId, auth.user.id, now());
    if (active) return json(req, res, 200, { ok: true, requestId: active.id, status: 'pending', reused: true });
    const id = uid('ars'); const created = new Date(); const expires = new Date(created.getTime() + 2 * 60 * 1000);
    const roomName = 'arch_mobile_' + id.replace(/[^A-Za-z0-9_-]/g, '_');
    db.prepare("INSERT INTO android_remote_sessions(id,device_id,requester_id,status,scopes_json,room_name,created_at,expires_at) VALUES(?,?,?,'pending','{}',?,?,?)")
      .run(id, deviceId, auth.user.id, roomName, created.toISOString(), expires.toISOString());
    audit(auth, req, 'android_remote.requested', 'device', deviceId, { requestId: id });
    return json(req, res, 201, { ok: true, requestId: id, status: 'pending', expiresAt: expires.toISOString(), reused: false });
  }
  if (p === '/api/agent/android-remote/pending' && method === 'GET') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    db.prepare("UPDATE android_remote_sessions SET status='expired',closed_at=?,close_reason='approval_timeout' WHERE device_id=? AND status='pending' AND expires_at<=?").run(now(), device.id, now());
    const rows = db.prepare(`SELECT a.*,u.username AS requester_name FROM android_remote_sessions a JOIN users u ON u.id=a.requester_id
      WHERE a.device_id=? AND a.status='pending' AND a.expires_at>? ORDER BY a.created_at ASC LIMIT 10`).all(device.id, now());
    return json(req, res, 200, { ok: true, requests: rows.map(row => ({ ...publicAndroidSession(row), requesterName: row.requester_name })) });
  }
  if (p.match(/^\/api\/agent\/android-remote\/[^/]+\/(approve|deny)$/) && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    const action = p.endsWith('/approve') ? 'approve' : 'deny'; const id = p.split('/')[4];
    const row = db.prepare('SELECT * FROM android_remote_sessions WHERE id=? AND device_id=?').get(id, device.id);
    if (!row || row.status !== 'pending' || new Date(row.expires_at).getTime() <= Date.now()) return error(req, res, 404, 'REQUEST_EXPIRED', '协助请求已失效');
    if (action === 'deny') {
      db.prepare("UPDATE android_remote_sessions SET status='denied',closed_at=?,close_reason='target_denied' WHERE id=? AND status='pending'").run(now(), id);
      return json(req, res, 200, { ok: true, status: 'denied' });
    }
    const body = await readJson(req); const scopes = { view: true, input: body.input !== false, clipboard: body.clipboard === true, files: body.files === true, audio: body.audio === true };
    const expires = new Date(Date.now() + ANDROID_REMOTE_MINUTES * 60 * 1000);
    const claimed = db.prepare("UPDATE android_remote_sessions SET status='approved',scopes_json=?,approved_at=?,expires_at=? WHERE id=? AND status='pending'").run(JSON.stringify(scopes), now(), expires.toISOString(), id);
    if (!claimed.changes) return error(req, res, 409, 'REQUEST_ALREADY_HANDLED', '协助请求已经处理');
    const targetToken = liveKitToken('target:' + device.id, row.room_name, 'target', 900);
    audit(null, req, 'android_remote.approved', 'device', device.id, { requestId: id, scopes } );
    return json(req, res, 200, { ok: true, status: 'approved', sessionId: id, roomName: row.room_name, url: LIVEKIT_URL, token: targetToken, scopes, expiresAt: expires.toISOString() });
  }
  if (p.match(/^\/api\/agent\/android-remote\/[^/]+\/close$/) && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return; const id = p.split('/')[4];
    const result = db.prepare("UPDATE android_remote_sessions SET status='closed',closed_at=?,close_reason='target_stopped' WHERE id=? AND device_id=? AND status IN ('pending','approved')").run(now(), id, device.id);
    if (!result.changes) return error(req, res, 404, 'NOT_FOUND', '协助会话不存在或已结束');
    return json(req, res, 200, { ok: true });
  }
  if (p.match(/^\/api\/android-remote\/[^/]+$/) && method === 'GET') {
    const auth = requireAuth(req, res); if (!auth) return; const id = p.split('/')[3];
    const row = db.prepare(`SELECT a.*,d.owner_id,d.name AS device_name FROM android_remote_sessions a JOIN devices d ON d.id=a.device_id WHERE a.id=?`).get(id);
    if (!row) return error(req, res, 404, 'NOT_FOUND', '协助会话不存在');
    if (auth.user.role !== 'admin' && row.requester_id !== auth.user.id && row.owner_id !== auth.user.id) return error(req, res, 403, 'FORBIDDEN', '无权访问此协助会话');
    if (['pending','approved'].includes(row.status) && new Date(row.expires_at).getTime() <= Date.now()) {
      db.prepare("UPDATE android_remote_sessions SET status='expired',closed_at=?,close_reason='session_timeout' WHERE id=? AND status IN ('pending','approved')").run(now(), id); row.status='expired';
    }
    if (row.status !== 'approved') return json(req, res, 200, { ok: true, session: publicAndroidSession(row), deviceName: row.device_name });
    const ticket = crypto.randomBytes(32).toString('base64url');
    db.prepare('UPDATE android_remote_sessions SET viewer_hash=?,viewer_used_at=NULL WHERE id=?').run(hmac(ticket), id);
    const viewerUrl = PUBLIC_ORIGIN + '/android-remote.html?session=' + encodeURIComponent(id) + '#ticket=' + encodeURIComponent(ticket);
    return json(req, res, 200, { ok: true, session: publicAndroidSession(row), deviceName: row.device_name, viewerUrl });
  }
  if (p.match(/^\/api\/android-remote\/[^/]+\/viewer-token$/) && method === 'POST') {
    if (!rateLimit(`android-viewer:${getClientIp(req)}`, 30, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '请求过多，请稍后再试');
    const id = p.split('/')[3]; const body = await readJson(req); const ticket = String(body.ticket || '');
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(ticket)) return error(req, res, 400, 'INVALID_TICKET', '查看凭据无效');
    const row = db.prepare('SELECT * FROM android_remote_sessions WHERE id=?').get(id);
    if (!row || row.status !== 'approved' || new Date(row.expires_at).getTime() <= Date.now() || row.viewer_used_at || !safeEqual(row.viewer_hash || '', hmac(ticket))) return error(req, res, 404, 'VIEWER_EXPIRED', '远程协助已结束，请重新发起');
    const claimed = db.prepare('UPDATE android_remote_sessions SET viewer_used_at=? WHERE id=? AND viewer_used_at IS NULL').run(now(), id);
    if (!claimed.changes) return error(req, res, 409, 'VIEWER_USED', '查看凭据已经使用');
    return json(req, res, 200, { ok: true, roomName: row.room_name, url: LIVEKIT_URL, token: liveKitToken('viewer:' + row.requester_id, row.room_name, 'viewer', 900), scopes: JSON.parse(row.scopes_json || '{}'), expiresAt: row.expires_at });
  }
  if (p.match(/^\/api\/android-remote\/[^/]+\/viewer-close$/) && method === 'POST') {
    const id = p.split('/')[3]; const body = await readJson(req); const ticket = String(body.ticket || '');
    const row = db.prepare('SELECT * FROM android_remote_sessions WHERE id=?').get(id);
    if (!row || !row.viewer_hash || !safeEqual(row.viewer_hash, hmac(ticket))) return error(req, res, 404, 'VIEWER_EXPIRED', '协助会话已结束');
    db.prepare("UPDATE android_remote_sessions SET status='closed',closed_at=?,close_reason='viewer_closed' WHERE id=? AND status='approved'").run(now(), id);
    return json(req, res, 200, { ok: true });
  }
  if (p.match(/^\/api\/android-remote\/[^/]+\/close$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return; const id = p.split('/')[3];
    const row = db.prepare(`SELECT a.*,d.owner_id FROM android_remote_sessions a JOIN devices d ON d.id=a.device_id WHERE a.id=?`).get(id);
    if (!row) return error(req, res, 404, 'NOT_FOUND', '协助会话不存在');
    if (auth.user.role !== 'admin' && row.requester_id !== auth.user.id && row.owner_id !== auth.user.id) return error(req, res, 403, 'FORBIDDEN', '无权关闭此协助会话');
    db.prepare("UPDATE android_remote_sessions SET status='closed',closed_at=?,close_reason='user_closed' WHERE id=? AND status IN ('pending','approved')").run(now(), id);
    audit(auth, req, 'android_remote.closed', 'device', row.device_id, { requestId: id });
    return json(req, res, 200, { ok: true });
  }

  if (p.match(/^\/api\/devices\/[^/]+\/remote-session$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!rateLimit(`remote-create:${auth.user.id}`, 12, 10 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '远程会话请求过多，请稍后再试');
    const id = p.split('/')[3]; const device = accessibleDevice(auth.user.id, id);
    if (!device) return error(req, res, 404, 'NOT_FOUND', '设备不存在');
    if (!['owner', 'operator'].includes(device.access_role) && auth.user.role !== 'admin') return error(req, res, 403, 'FORBIDDEN', '当前账号没有远程控制权限');
    const stale = !device.last_seen || Date.now() - new Date(device.last_seen).getTime() > 90_000;
    if (device.status !== 'online' || stale) return error(req, res, 409, 'DEVICE_OFFLINE', '设备当前不在线');
    if (!device.mesh_node_id) return error(req, res, 409, 'REMOTE_NOT_READY', '远程桌面组件尚未完成注册');
    const body = await readJson(req);
    const capabilities = JSON.parse(device.capabilities_json || '[]');
    const allowFiles = body.allowFiles === true && capabilities.includes('files');
    const initialMode = body.initialMode === 'files' && allowFiles ? 'files' : 'desktop';
    const groupId = await ensureMeshGroup(device);
    const sessionId = uid('rse'); const email = `archsession-${sessionId.slice(4)}@${SESSION_EMAIL_DOMAIN}`;
    const password = `ArchR!${crypto.randomBytes(24).toString('base64url')}9aA`;
    await mesh.createTemporaryUser(email, password, groupId, { allowFiles, viewOnly: body.viewOnly === true });
    const ticket = crypto.randomBytes(32).toString('base64url');
    const created = new Date(); const handoffExpires = new Date(created.getTime() + REMOTE_HANDOFF_SECONDS * 1000);
    const expires = new Date(created.getTime() + REMOTE_SESSION_MINUTES * 60 * 1000);
    db.prepare(`INSERT INTO remote_sessions(id,user_id,device_id,mesh_user_id,mesh_group_id,handoff_hash,handoff_cipher,created_at,handoff_expires_at,expires_at,ip,user_agent)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(sessionId, auth.user.id, id, `user//${email}`, groupId, hmac(ticket), encryptText(JSON.stringify({ email, password })), now(), handoffExpires.toISOString(), expires.toISOString(), getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 300));
    audit(auth, req, 'remote.session_created', 'device', id, { sessionId, allowFiles, initialMode, viewOnly: body.viewOnly === true, expiresAt: expires.toISOString() });
    return json(req, res, 201, { ok: true, sessionId, url: remoteUrl(sessionId, ticket, initialMode), expiresAt: expires.toISOString(), handoffExpiresAt: handoffExpires.toISOString(), capabilities: ['desktop', 'keyboard', 'mouse', 'audio', 'clipboard', 'multi_monitor', ...(allowFiles ? ['files'] : [])] });
  }
  if (p === '/api/remote-assist/usb-session' && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!rateLimit(`assist-usb-user:${auth.user.id}`, 12, 10 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', 'USB 共享请求过于频繁，请稍后再试');
    if (!rateLimit(`assist-usb-ip:${getClientIp(req)}`, 30, 10 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', 'USB 共享请求过于频繁，请稍后再试');
    const body = await readJson(req, 16 * 1024);
    const validated = validateRemoteAssistCredentials(req, res, auth, body);
    if (!validated) return;
    const { record } = validated;
    if (!usbTicketReady()) return error(req, res, 503, 'USB_UNAVAILABLE', 'USB 共享服务尚未就绪');
    const relay = usbPresenceClients().get(record.id);
    if (!relay) return error(req, res, 409, 'USB_HOST_OFFLINE', '对方尚未开启 USB 共享，请让对方在每个 USB 设备后面点击“共享”');
    const sharedDeviceCount = Number(relay.device_info?.bound_devices || 0);
    if (sharedDeviceCount < 1) return error(req, res, 409, 'USB_NO_SHARED_DEVICE', '对方已开启 USB 共享，但还没有选择要共享的设备');
    const consumed = db.prepare('UPDATE remote_assist_codes SET used_at=? WHERE id=? AND used_at IS NULL').run(now(), record.assist_id);
    if (!consumed.changes) return error(req, res, 409, 'ASSIST_ALREADY_USED', '该验证码已经使用，请让对方刷新');
    const expires = new Date(Date.now() + USB_TICKET_MINUTES * 60 * 1000);
    const ticket = usbTicket('controller', record.id, auth.user.id);
    audit(auth, req, 'remote_assist.usb_connected', 'device', record.id, { sharedDeviceCount, expiresAt: expires.toISOString() });
    return json(req, res, 200, { ok: true, relayUrl: USB_RELAY_URL, ticket, deviceId: record.id, deviceName: record.name, callsign: record.name, expiresAt: expires.toISOString() });
  }
  if (p === '/api/remote-assist/connect' && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!rateLimit(`assist-connect-user:${auth.user.id}`, 12, 10 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '远程协助请求过于频繁，请稍后再试');
    if (!rateLimit(`assist-connect-ip:${getClientIp(req)}`, 30, 10 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '远程协助请求过于频繁，请稍后再试');
    const body = await readJson(req, 16 * 1024);
    const validated = validateRemoteAssistCredentials(req, res, auth, body);
    if (!validated) return;
    const { record } = validated;
    if (!record.mesh_node_id || !record.mesh_group_id) return error(req, res, 409, 'REMOTE_NOT_READY', '对方设备尚未启用远程协助');
    const capabilities = (() => { try { const value = JSON.parse(record.capabilities_json || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } })();
    const allowFiles = body.allowFiles === true && capabilities.includes('files');
    const groupId = await ensureMeshGroup(record);
    const sessionId = uid('rse');
    const email = `archsession-${sessionId.slice(4)}@${SESSION_EMAIL_DOMAIN}`;
    const meshPassword = `ArchR!${crypto.randomBytes(24).toString('base64url')}9aA`;
    await mesh.createTemporaryUser(email, meshPassword, groupId, { allowFiles, viewOnly: body.viewOnly === true });
    const ticket = crypto.randomBytes(32).toString('base64url');
    const created = new Date(); const handoffExpires = new Date(created.getTime() + REMOTE_HANDOFF_SECONDS * 1000);
    const expires = new Date(created.getTime() + REMOTE_SESSION_MINUTES * 60 * 1000);
    db.exec('BEGIN IMMEDIATE');
    try {
      const consumed = db.prepare('UPDATE remote_assist_codes SET used_at=? WHERE id=? AND used_at IS NULL').run(now(), record.assist_id);
      if (!consumed.changes) { db.exec('ROLLBACK'); return error(req, res, 409, 'ASSIST_ALREADY_USED', '该验证码已经使用，请让对方刷新'); }
      db.prepare(`INSERT INTO remote_sessions(id,user_id,device_id,mesh_user_id,mesh_group_id,handoff_hash,handoff_cipher,created_at,handoff_expires_at,expires_at,ip,user_agent)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(sessionId, auth.user.id, record.id, `user//${email}`, groupId,
        hmac(ticket), encryptText(JSON.stringify({ email, password: meshPassword })), now(), handoffExpires.toISOString(), expires.toISOString(), getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 300));
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} await mesh.removeTemporaryUser(`user//${email}`).catch(() => {}); throw e; }
    audit(auth, req, 'remote_assist.connected', 'device', record.id, { sessionId, allowFiles, viewOnly: body.viewOnly === true, expiresAt: expires.toISOString() });
    return json(req, res, 201, { ok: true, sessionId, url: remoteUrl(sessionId, ticket), expiresAt: expires.toISOString(), handoffExpiresAt: handoffExpires.toISOString(), capabilities: ['desktop', 'keyboard', 'mouse', 'audio', 'clipboard', 'multi_monitor', ...(allowFiles ? ['files'] : [])] });
  }
  if (p.match(/^\/api\/remote-sessions\/[^/]+\/close$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    const sessionId = p.split('/')[3];
    const row = db.prepare(`SELECT rs.*,d.owner_id FROM remote_sessions rs JOIN devices d ON d.id=rs.device_id WHERE rs.id=?`).get(sessionId);
    if (!row) return error(req, res, 404, 'NOT_FOUND', '远程会话不存在');
    if (auth.user.role !== 'admin' && row.user_id !== auth.user.id && row.owner_id !== auth.user.id) return error(req, res, 403, 'FORBIDDEN', '无权关闭此远程会话');
    await closeRemoteSession(row, 'user_closed');
    audit(auth, req, 'remote.session_closed', 'device', row.device_id, { sessionId });
    return json(req, res, 200, { ok: true });
  }
  if (p.match(/^\/api\/remote\/handoff\/[^/]+$/) && method === 'GET') {
    if (!remoteHostAllowed(req)) return error(req, res, 404, 'NOT_FOUND', '页面不存在');
    if (!rateLimit(`remote-handoff:${getClientIp(req)}`, 20, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '请求过多，请稍后再试');
    const sessionId = decodeURIComponent(p.split('/').pop()); const ticket = String(url.searchParams.get('ticket') || '');
    if (!/^rse_[a-f0-9]{24}$/.test(sessionId) || !/^[A-Za-z0-9_-]{40,64}$/.test(ticket)) return error(req, res, 400, 'INVALID_HANDOFF', '远程会话链接无效');
    const row = db.prepare(`SELECT rs.*,u.status AS user_status,d.mesh_node_id FROM remote_sessions rs JOIN users u ON u.id=rs.user_id JOIN devices d ON d.id=rs.device_id WHERE rs.id=?`).get(sessionId);
    if (!row || row.user_status !== 'active' || row.closed_at || row.handoff_used_at || new Date(row.handoff_expires_at).getTime() <= Date.now() || !safeEqual(hmac(ticket), row.handoff_hash || '')) return error(req, res, 404, 'HANDOFF_EXPIRED', '远程会话链接已失效，请重新发起');
    const claim = db.prepare('UPDATE remote_sessions SET handoff_used_at=? WHERE id=? AND handoff_used_at IS NULL').run(now(), sessionId);
    if (!claim.changes) return error(req, res, 409, 'HANDOFF_USED', '远程会话链接已使用');
    let credentials;
    try { credentials = JSON.parse(decryptText(row.handoff_cipher)); } catch { await closeRemoteSession(row, 'invalid_handoff'); return error(req, res, 500, 'HANDOFF_INVALID', '远程会话初始化失败'); }
    try {
      const cookies = await mesh.loginToMeshCentral(credentials.email, credentials.password, getClientIp(req));
      db.prepare('UPDATE remote_sessions SET handoff_cipher=NULL WHERE id=?').run(sessionId);
      res.setHeader('Set-Cookie', cookies);
      const nodeMatch = /^node\/\/([A-Za-z0-9+/=$@_-]{8,240})$/.exec(String(row.mesh_node_id || ''));
      const initialMode = url.searchParams.get('mode') === 'files' ? 'files' : 'desktop';
      const target = nodeMatch
        ? '/?node=' + encodeURIComponent(nodeMatch[1]) + '&viewmode=' + (initialMode === 'files' ? '13' : '11') + '&hide=31&sitestyle=3&mobile=0&arch_remote=' + (initialMode === 'files' ? '2' : '1')
        : '/?arch_remote=1';
      res.writeHead(303, { Location: target, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
      res.end();
      scheduleRemoteSession(row);
      return;
    } catch (error) {
      await closeRemoteSession(row, 'mesh_login_failed');
      return error(req, res, 502, 'REMOTE_UNAVAILABLE', '远程桌面暂时不可用，请稍后重试');
    }
  }
  if (p === '/api/agent/codex/sync' && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`agent-codex-sync:${device.id}`, 30, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '同步过于频繁，请稍后再试');
    const body = await readJson(req, 4 * 1024 * 1024);
    if (!Array.isArray(body.projects) || !Array.isArray(body.threads)) return error(req, res, 400, 'INVALID_SYNC', '同步数据格式无效');
    if (body.projects.length > 200 || body.threads.length > 1000) return error(req, res, 413, 'SYNC_TOO_LARGE', '同步条目过多');
    const syncedAt = now();
    const projectRows = [];
    for (const item of body.projects) {
      if (!item || typeof item !== 'object') continue;
      const id = codexText(item.id, 128);
      const name = codexText(item.name, 160);
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(id) || !name) continue;
      const roots = Array.isArray(item.roots)
        ? item.roots.map((root) => codexText(root, 1024)).filter(Boolean).slice(0, 32)
        : [];
      const position = Number.isSafeInteger(item.position) ? Math.max(0, Math.min(100000, item.position)) : 0;
      const sourceUpdatedAt = isoFromUnixSeconds(item.updatedAt);
      db.prepare(`INSERT INTO codex_projects(id,device_id,name,roots_json,position,source_updated_at,synced_at)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(id,device_id) DO UPDATE SET name=excluded.name,roots_json=excluded.roots_json,
        position=excluded.position,source_updated_at=excluded.source_updated_at,synced_at=excluded.synced_at`)
        .run(id, device.id, name, JSON.stringify(roots), position, sourceUpdatedAt, syncedAt);
      projectRows.push({ id, name, roots });
    }
    const bindings = [];
    const deletedThreadIds = new Set(db.prepare("SELECT codex_thread_id FROM codex_thread_actions WHERE device_id=? AND action='delete' AND (completed_at IS NULL OR error_code IS NULL)")
      .all(device.id).map((row) => row.codex_thread_id));
    const pendingArchiveStates = new Map(db.prepare(`SELECT t.codex_thread_id, a.action FROM codex_thread_actions a
      JOIN chat_threads t ON t.id=a.thread_id
      WHERE a.device_id=? AND a.completed_at IS NULL AND a.action IN ('archive','unarchive')`)
      .all(device.id).map((row) => [row.codex_thread_id, row.action === 'archive']));
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of body.threads) {
        if (!item || typeof item !== 'object') continue;
        const codexThreadId = codexText(item.codexThreadId, 128);
        if (!/^[0-9a-fA-F-]{36}$/.test(codexThreadId) || deletedThreadIds.has(codexThreadId)) continue;
        const projectId = /^[A-Za-z0-9_-]{8,128}$/.test(String(item.projectId || '')) ? String(item.projectId) : null;
        const projectName = codexText(item.projectName, 160) || null;
        const cwd = codexText(item.cwd, 1024) || null;
        const preview = codexText(item.preview, 1000) || null;
        const sourceTitle = codexText(item.title, 120);
        const usableSourceTitle = sourceTitle && !['?', 'null', 'undefined'].includes(sourceTitle.toLowerCase()) ? sourceTitle : '';
        const usablePreview = preview && !['?', 'null', 'undefined'].includes(preview.toLowerCase()) ? preview : '';
        const title = usableSourceTitle || (usablePreview ? usablePreview.slice(0, 80) : 'Codex 会话');
        const sourceUpdatedAt = isoFromUnixSeconds(item.updatedAt);
        const desiredArchived = pendingArchiveStates.has(codexThreadId) ? pendingArchiveStates.get(codexThreadId) : item.archived === true;
        const existing = db.prepare('SELECT * FROM chat_threads WHERE device_id=? AND codex_thread_id=?').get(device.id, codexThreadId);
        let threadId;
        if (existing) {
          threadId = existing.id;
          const effectiveUpdatedAt = String(existing.updated_at || '') > sourceUpdatedAt ? existing.updated_at : sourceUpdatedAt;
          db.prepare(`UPDATE chat_threads SET title=?,project_id=?,project_name=?,cwd=?,preview=?,source_updated_at=?,updated_at=?,is_codex=1,archived=? WHERE id=?`)
            .run(title, projectId, projectName, cwd, preview, sourceUpdatedAt, effectiveUpdatedAt, desiredArchived ? 1 : 0, threadId);
        } else {
          threadId = uid('cht');
          db.prepare(`INSERT INTO chat_threads(id,user_id,device_id,title,created_at,updated_at,codex_thread_id,project_id,project_name,cwd,preview,source_updated_at,is_codex,archived)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?)`)
            .run(threadId, device.owner_id, device.id, title, isoFromUnixSeconds(item.createdAt), sourceUpdatedAt,
              codexThreadId, projectId, projectName, cwd, preview, sourceUpdatedAt, desiredArchived ? 1 : 0);
        }
        bindings.push({ codexThreadId, threadId });
      }
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    return json(req, res, 200, { ok: true, syncedAt, projects: projectRows.length, threads: bindings.length, bindings });
  }

  if (p === '/api/agent/codex/bind' && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    const body = await readJson(req, 16 * 1024);
    const threadId = codexText(body.threadId, 128);
    const codexThreadId = codexText(body.codexThreadId, 128);
    if (!CHAT_THREAD_ID_RE.test(threadId) || !/^[0-9a-fA-F-]{36}$/.test(codexThreadId)) return error(req, res, 400, 'INVALID_BINDING', '会话绑定参数无效');
    let thread = null; let actionId = null; let cwd = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      thread = db.prepare('SELECT * FROM chat_threads WHERE id=? AND device_id=?').get(threadId, device.id);
      if (!thread) { db.exec('ROLLBACK'); return error(req, res, 410, 'THREAD_DELETED', '本地会话已删除'); }
      if (thread.codex_thread_id && thread.codex_thread_id !== codexThreadId) {
        db.exec('ROLLBACK'); return error(req, res, 409, 'ALREADY_BOUND', '会话已经绑定其他 Codex 线程');
      }
      cwd = codexText(body.cwd, 1024) || thread.cwd || null;
      const changed = db.prepare('UPDATE chat_threads SET codex_thread_id=?,cwd=?,is_codex=1,updated_at=? WHERE id=? AND device_id=?')
        .run(codexThreadId, cwd, now(), threadId, device.id);
      if (!changed.changes) { db.exec('ROLLBACK'); return error(req, res, 410, 'THREAD_DELETED', '本地会话已删除'); }
      if (Number(thread.archived || 0) === 1)
        actionId = insertCodexThreadAction(device.id, threadId, codexThreadId, 'archive', now());
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    return json(req, res, 200, { ok: true, threadId, codexThreadId, cwd, actionId });
  }

  if (p === '/api/agent/codex/rebind' && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    const body = await readJson(req, 32 * 1024);
    const threadId = codexText(body.threadId, 128);
    const previousCodexThreadId = codexText(body.previousCodexThreadId, 128);
    const codexThreadId = codexText(body.codexThreadId, 128);
    if (!CHAT_THREAD_ID_RE.test(threadId) || !/^[0-9a-fA-F-]{36}$/.test(previousCodexThreadId) || !/^[0-9a-fA-F-]{36}$/.test(codexThreadId)) {
      return error(req, res, 400, 'INVALID_BINDING', '会话重绑定参数无效');
    }
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id=? AND device_id=?').get(threadId, device.id);
    if (!thread) return error(req, res, 404, 'NOT_FOUND', '本地会话不存在');
    if (thread.codex_thread_id && thread.codex_thread_id !== previousCodexThreadId) return error(req, res, 409, 'BINDING_CHANGED', '会话绑定已发生变化，请刷新后重试');
    const cwd = codexText(body.cwd, 1024) || thread.cwd || null;
    db.prepare('UPDATE chat_threads SET codex_thread_id=?,cwd=?,is_codex=1,updated_at=? WHERE id=?').run(codexThreadId, cwd, now(), threadId);
    audit({ user: { id: device.owner_id } }, req, 'chat.codex_rebound', 'chat_thread', threadId, { previousCodexThreadId, codexThreadId });
    return json(req, res, 200, { ok: true, threadId, previousCodexThreadId, codexThreadId, cwd });
  }

  if (p === '/api/agent/codex/history/pending' && method === 'GET') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`agent-codex-history:${device.id}`, 120, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '请求过于频繁');
    const rows = db.prepare(`SELECT r.*, t.cwd FROM codex_history_requests r JOIN chat_threads t ON t.id=r.thread_id
      WHERE r.device_id=? AND r.completed_at IS NULL ORDER BY r.requested_at ASC LIMIT 20`).all(device.id);
    return json(req, res, 200, { ok: true, requests: rows.map((row) => ({
      id: row.id, threadId: row.thread_id, codexThreadId: row.codex_thread_id, cwd: row.cwd || null, requestedAt: row.requested_at
    })) });
  }

  if (p.match(/^\/api\/agent\/codex\/history\/[^/]+\/complete$/) && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    const requestId = decodeURIComponent(p.split('/')[5]);
    if (!/^chr_[a-f0-9]{24}$/.test(requestId)) return error(req, res, 400, 'INVALID_REQUEST', '历史同步请求无效');
    const body = await readJson(req, 8 * 1024);
    const errorCode = body.errorCode == null ? null : codexText(body.errorCode, 80) || 'SYNC_FAILED';
    const result = db.prepare('UPDATE codex_history_requests SET completed_at=?,error_code=? WHERE id=? AND device_id=? AND completed_at IS NULL').run(now(), errorCode, requestId, device.id);
    if (!result.changes) return error(req, res, 404, 'NOT_FOUND', '历史同步请求不存在或已完成');
    return json(req, res, 200, { ok: true });
  }

  if (p.match(/^\/api\/devices\/[^/]+\/codex$/) && method === 'GET') {
    const auth = requireAuth(req, res); if (!auth) return;
    const deviceId = decodeURIComponent(p.split('/')[3]);
    const device = deviceForChat(auth.user, deviceId);
    if (!device) return error(req, res, 404, 'NOT_FOUND', '设备不存在或无权访问');
    if (!chatRoleCanControl(device.effective_access_role)) return error(req, res, 403, 'FORBIDDEN', '当前账号没有查看 Codex 工作区的权限');
    const projects = db.prepare('SELECT * FROM codex_projects WHERE device_id=? ORDER BY position ASC,name COLLATE NOCASE ASC').all(deviceId).map((row) => ({
      id: row.id, name: row.name, roots: (() => { try { const value = JSON.parse(row.roots_json); return Array.isArray(value) ? value : []; } catch { return []; } })(),
      position: Number(row.position || 0), updatedAt: row.source_updated_at
    }));
    const rows = auth.user.role === 'admin'
      ? db.prepare(`SELECT t.*,d.name AS device_name,d.status AS device_status,'admin' AS effective_access_role FROM chat_threads t JOIN devices d ON d.id=t.device_id WHERE t.device_id=? ORDER BY t.updated_at DESC`).all(deviceId)
      : db.prepare(`SELECT t.*,d.name AS device_name,d.status AS device_status,CASE WHEN d.owner_id=? THEN 'owner' ELSE da.access_role END AS effective_access_role
          FROM chat_threads t JOIN devices d ON d.id=t.device_id LEFT JOIN device_access da ON da.device_id=d.id AND da.user_id=?
          WHERE t.device_id=? AND (t.user_id=? OR (t.is_codex=1 AND (d.owner_id=? OR da.access_role IN ('owner','operator'))))
          ORDER BY t.updated_at DESC`).all(auth.user.id, auth.user.id, deviceId, auth.user.id, auth.user.id);
    return json(req, res, 200, { ok: true, device: { id: device.id, name: device.name, status: device.status, lastSeen: device.last_seen },
      projects, threads: rows.map(publicChatThread), synced: rows.some((row) => Number(row.is_codex || 0) === 1) });
  }

  if (p.match(/^\/api\/chat\/threads\/[^/]+\/sync$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!rateLimit(`chat-history-sync:${auth.user.id}`, 30, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '同步请求过于频繁');
    const threadId = decodeURIComponent(p.split('/')[4]);
    if (!CHAT_THREAD_ID_RE.test(threadId)) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在');
    const thread = loadChatThread(auth.user, threadId);
    if (!thread) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在或无权访问');
    if (!chatRoleCanControl(thread.effective_access_role)) return error(req, res, 403, 'FORBIDDEN', '当前账号没有同步权限');
    if (!thread.codex_thread_id) return json(req, res, 200, { ok: true, queued: false, reason: 'UNBOUND' });
    const pending = db.prepare('SELECT id FROM codex_history_requests WHERE thread_id=? AND completed_at IS NULL ORDER BY requested_at DESC LIMIT 1').get(threadId);
    if (pending) return json(req, res, 200, { ok: true, queued: true, requestId: pending.id });
    const id = uid('chr');
    db.prepare('INSERT INTO codex_history_requests(id,device_id,thread_id,codex_thread_id,requested_at) VALUES(?,?,?,?,?)')
      .run(id, thread.device_id, threadId, thread.codex_thread_id, now());
    return json(req, res, 202, { ok: true, queued: true, requestId: id });
  }

  if (p.match(/^\/api\/devices\/[^/]+\/chat\/thread$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    const deviceId = decodeURIComponent(p.split('/')[3]);
    const device = deviceForChat(auth.user, deviceId);
    if (!device) return error(req, res, 404, 'NOT_FOUND', '设备不存在或无权访问');
    if (!chatRoleCanControl(device.effective_access_role)) return error(req, res, 403, 'FORBIDDEN', '只有设备所有者或操作员可以创建AI 对话');
    const body = await readJson(req, 8 * 1024);
    if (body.title != null && typeof body.title !== 'string') return error(req, res, 400, 'INVALID_TITLE', '会话标题必须为字符串');
    const title = body.title == null ? `${device.name} · AI 会话` : body.title.trim();
    if (!title || title.length > 120) return error(req, res, 400, 'INVALID_TITLE', '会话标题长度需为 1–120 个字符');
    const createNew = body.newThread === true;
    const requestedProjectId = typeof body.projectId === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(body.projectId) ? body.projectId : null;
    let requestedProject = null;
    if (requestedProjectId) {
      requestedProject = db.prepare('SELECT * FROM codex_projects WHERE id=? AND device_id=?').get(requestedProjectId, deviceId);
      if (!requestedProject) return error(req, res, 400, 'INVALID_PROJECT', '项目不存在或不属于当前设备');
    }
    const projectRoots = requestedProject ? (() => { try { const value = JSON.parse(requestedProject.roots_json); return Array.isArray(value) ? value : []; } catch { return []; } })() : [];
    const cwd = typeof projectRoots[0] === 'string' ? codexText(projectRoots[0], 1024) : null;
    const touched = now();
    let thread = null; let reused = false; let newThreadId = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!createNew) {
        thread = db.prepare('SELECT * FROM chat_threads WHERE user_id=? AND device_id=? ORDER BY updated_at DESC LIMIT 1').get(auth.user.id, deviceId);
      }
      if (thread) {
        reused = true;
        db.prepare('UPDATE chat_threads SET updated_at=? WHERE id=?').run(touched, thread.id);
      } else {
        const id = uid('cht');
        newThreadId = id;
        db.prepare(`INSERT INTO chat_threads(id,user_id,device_id,title,created_at,updated_at,project_id,project_name,cwd,is_codex)
          VALUES(?,?,?,?,?,?,?,?,?,0)`).run(id, auth.user.id, deviceId, title, touched, touched,
          requestedProject?.id || null, requestedProject?.name || null, cwd || null);
        db.prepare(`INSERT INTO codex_thread_initializations(id,device_id,thread_id,project_id,cwd,title,requested_at)
          VALUES(?,?,?,?,?,?,?)`).run(uid('cti'), deviceId, id, requestedProject?.id || null, cwd || null, title, touched);
      }
      thread = thread || db.prepare('SELECT * FROM chat_threads WHERE id=?').get(newThreadId);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    thread.device_name = device.name; thread.device_status = device.status; thread.effective_access_role = device.effective_access_role;
    if (!reused) audit(auth, req, 'chat.thread_created', 'chat_thread', thread.id, { deviceId });
    return json(req, res, reused ? 200 : 201, { ok: true, thread: publicChatThread(thread), reused });
  }

  if (p === '/api/chat/threads' && method === 'GET') {
    const auth = requireAuth(req, res); if (!auth) return;
    const rows = auth.user.role === 'admin'
      ? db.prepare(`SELECT t.*, d.name AS device_name, d.status AS device_status, 'admin' AS effective_access_role
          FROM chat_threads t JOIN devices d ON d.id=t.device_id ORDER BY t.updated_at DESC`).all()
      : db.prepare(`SELECT t.*, d.name AS device_name, d.status AS device_status,
          CASE WHEN d.owner_id=? THEN 'owner' ELSE da.access_role END AS effective_access_role
          FROM chat_threads t JOIN devices d ON d.id=t.device_id
          LEFT JOIN device_access da ON da.device_id=d.id AND da.user_id=?
          WHERE t.user_id=? AND (d.owner_id=? OR da.user_id IS NOT NULL)
          ORDER BY t.updated_at DESC`).all(auth.user.id, auth.user.id, auth.user.id, auth.user.id);
    return json(req, res, 200, { ok: true, threads: rows.map(publicChatThread) });
  }

  if (p.match(/^\/api\/chat\/threads\/[^/]+$/) && method === 'GET') {
    const auth = requireAuth(req, res); if (!auth) return;
    const threadId = decodeURIComponent(p.split('/').pop());
    if (!CHAT_THREAD_ID_RE.test(threadId)) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在');
    const after = parseChatCursor(url.searchParams.get('after'));
    if (after == null) return error(req, res, 400, 'INVALID_CURSOR', 'after 必须是非负整数');
    const thread = loadChatThread(auth.user, threadId);
    if (!thread) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在或无权访问');
    const rawEvents = db.prepare('SELECT * FROM chat_events WHERE thread_id=? AND seq>? ORDER BY seq ASC LIMIT 101').all(threadId, after);
    const hasMore = rawEvents.length > 100;
    if (hasMore) rawEvents.pop();
    const events = rawEvents.map(publicChatEvent);
    const threadView = publicChatThread(thread);
    const initialization = db.prepare(`SELECT requested_at,completed_at,error_code FROM codex_thread_initializations
      WHERE thread_id=? ORDER BY requested_at DESC LIMIT 1`).get(threadId);
    threadView.initialization = {
      status: thread.codex_thread_id ? 'ready' : !initialization ? 'none' : !initialization.completed_at ? 'pending' : initialization.error_code ? 'failed' : 'ready',
      errorCode: initialization?.error_code || null,
      requestedAt: initialization?.requested_at || null,
      completedAt: initialization?.completed_at || null
    };
    return json(req, res, 200, { ok: true, thread: threadView, events, hasMore, nextAfter: events.length ? events[events.length - 1].seq : after });
  }

  if (p.match(/^\/api\/chat\/threads\/[^/]+\/archive$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    const threadId = decodeURIComponent(p.split('/')[4]);
    if (!CHAT_THREAD_ID_RE.test(threadId)) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在');
    const thread = loadChatThread(auth.user, threadId);
    if (!thread) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在或无权访问');
    if (!chatRoleCanControl(thread.effective_access_role)) return error(req, res, 403, 'FORBIDDEN', '当前账号没有归档权限');
    let actionId = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      const changed = db.prepare('UPDATE chat_threads SET archived=1,updated_at=? WHERE id=?').run(now(), threadId);
      if (!changed.changes) throw new Error('归档会话状态更新失败');
      actionId = insertCodexThreadAction(thread.device_id, threadId, thread.codex_thread_id, 'archive', now());
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    audit(auth, req, 'chat.archived', 'chat_thread', threadId, { actionId });
    return json(req, res, 200, { ok: true, archived: true, actionId });
  }

  if (p.match(/^\/api\/chat\/threads\/[^/]+\/unarchive$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    const threadId = decodeURIComponent(p.split('/')[4]);
    if (!CHAT_THREAD_ID_RE.test(threadId)) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在');
    const thread = loadChatThread(auth.user, threadId);
    if (!thread) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在或无权访问');
    if (!chatRoleCanControl(thread.effective_access_role)) return error(req, res, 403, 'FORBIDDEN', '当前账号没有恢复权限');
    let actionId = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      const changed = db.prepare('UPDATE chat_threads SET archived=0,updated_at=? WHERE id=?').run(now(), threadId);
      if (!changed.changes) throw new Error('取消归档状态更新失败');
      actionId = insertCodexThreadAction(thread.device_id, threadId, thread.codex_thread_id, 'unarchive', now());
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    audit(auth, req, 'chat.unarchived', 'chat_thread', threadId, { actionId });
    return json(req, res, 200, { ok: true, archived: false, actionId });
  }

  if (p.match(/^\/api\/chat\/threads\/[^/]+$/) && method === 'DELETE') {
    const auth = requireAuth(req, res); if (!auth) return;
    const threadId = decodeURIComponent(p.split('/')[4]);
    if (!CHAT_THREAD_ID_RE.test(threadId)) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在');
    const thread = loadChatThread(auth.user, threadId);
    if (!thread) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在或无权访问');
    if (!chatRoleCanControl(thread.effective_access_role)) return error(req, res, 403, 'FORBIDDEN', '当前账号没有删除权限');
    let actionId = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      actionId = insertCodexThreadAction(thread.device_id, threadId, thread.codex_thread_id, 'delete', now());
      const changed = db.prepare('DELETE FROM chat_threads WHERE id=?').run(threadId);
      if (!changed.changes) throw new Error('删除会话记录失败');
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    audit(auth, req, 'chat.deleted', 'chat_thread', threadId, { actionId });
    return json(req, res, 200, { ok: true, deleted: true, actionId });
  }

  if (p.match(/^\/api\/chat\/threads\/[^/]+\/messages$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!rateLimit(`chat-message:${auth.user.id}`, 60, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '消息发送过于频繁，请稍后再试');
    const threadId = decodeURIComponent(p.split('/')[4]);
    if (!CHAT_THREAD_ID_RE.test(threadId)) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在');
    const thread = loadChatThread(auth.user, threadId);
    if (!thread) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在或无权访问');
    if (!chatRoleCanControl(thread.effective_access_role)) return error(req, res, 403, 'FORBIDDEN', '当前账号没有发送消息权限');
    if (Number(thread.archived || 0) === 1) return error(req, res, 409, 'ARCHIVED_READ_ONLY', '已归档会话为只读，请先恢复会话');
    const body = await readJson(req, 64 * 1024);
    const text = typeof body.text === 'string' ? body.text : '';
    if (!text.trim() || text.length > 20000) return error(req, res, 400, 'INVALID_MESSAGE', '消息长度需为 1–20000 个字符');
    const createdAt = now();
    let event = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = db.prepare('INSERT INTO chat_events(thread_id,role,kind,content,metadata_json,created_at) VALUES(?,?,?,?,?,?)').run(threadId, 'user', 'message', text, '{}', createdAt);
      const seq = Number(db.prepare('SELECT last_insert_rowid() AS seq').get().seq);
      db.prepare('UPDATE chat_threads SET updated_at=? WHERE id=?').run(createdAt, threadId);
      event = db.prepare('SELECT * FROM chat_events WHERE seq=?').get(seq);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    return json(req, res, 201, { ok: true, event: publicChatEvent(event) });
  }

  if (p.match(/^\/api\/chat\/threads\/[^/]+\/approval$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    if (!rateLimit(`chat-approval:${auth.user.id}`, 120, 10 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '审批操作过于频繁，请稍后再试');
    const threadId = decodeURIComponent(p.split('/')[4]);
    if (!CHAT_THREAD_ID_RE.test(threadId)) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在');
    const thread = loadChatThread(auth.user, threadId);
    if (!thread) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在或无权访问');
    if (!chatRoleCanControl(thread.effective_access_role)) return error(req, res, 403, 'FORBIDDEN', '只有设备所有者或操作员可以审批');
    const body = await readJson(req, 8 * 1024);
    const eventSeq = body.eventSeq;
    const decision = body.decision;
    if (!Number.isSafeInteger(eventSeq) || eventSeq < 1) return error(req, res, 400, 'INVALID_EVENT_SEQ', 'eventSeq 必须为正整数');
    if (typeof decision !== 'string' || !['allow', 'deny'].includes(decision)) return error(req, res, 400, 'INVALID_DECISION', 'decision 只能为 allow 或 deny');
    if (body.reason != null && typeof body.reason !== 'string') return error(req, res, 400, 'INVALID_REASON', '审批原因必须为字符串');
    const reason = body.reason == null ? null : body.reason.trim();
    if (reason && reason.length > 2000) return error(req, res, 400, 'INVALID_REASON', '审批原因不能超过 2000 个字符');
    const approvalEvent = db.prepare('SELECT * FROM chat_events WHERE thread_id=? AND seq=?').get(threadId, eventSeq);
    if (!approvalEvent) return error(req, res, 404, 'APPROVAL_EVENT_NOT_FOUND', '审批事件不存在');
    if (!['assistant', 'system'].includes(approvalEvent.role) || approvalEvent.kind !== 'approval_delta') return error(req, res, 400, 'INVALID_APPROVAL_EVENT', '该事件不是有效的审批请求');
    if (db.prepare('SELECT 1 FROM chat_approval_decisions WHERE thread_id=? AND event_seq=?').get(threadId, eventSeq)) return error(req, res, 409, 'APPROVAL_ALREADY_DECIDED', '该审批已经处理');
    const id = uid('cad'); const createdAt = now();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO chat_approval_decisions(id,event_seq,thread_id,decision,reason,created_at) VALUES(?,?,?,?,?,?)').run(id, eventSeq, threadId, decision, reason || null, createdAt);
      db.prepare('UPDATE chat_threads SET updated_at=? WHERE id=?').run(createdAt, threadId);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    audit(auth, req, 'chat.approval_decided', 'chat_thread', threadId, { eventSeq, decision });
    const metadata = parseChatMetadata(approvalEvent.metadata_json);
    return json(req, res, 201, { ok: true, decision: { id, eventSeq, threadId, decision, reason: reason || null, requestId: typeof metadata.requestId === 'string' ? metadata.requestId : null, createdAt } });
  }

  if (p === '/api/agent/chat/pending' && method === 'GET') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`agent-chat-pending:${device.id}`, 120, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '会话轮询过于频繁，请稍后再试');
    const after = parseChatCursor(url.searchParams.get('after'));
    if (after == null) return error(req, res, 400, 'INVALID_CURSOR', 'after 必须是非负整数');
    const rawMessages = db.prepare(`SELECT e.* FROM chat_events e
      JOIN chat_threads t ON t.id=e.thread_id JOIN devices d ON d.id=t.device_id JOIN users u ON u.id=t.user_id
      WHERE t.device_id=? AND u.status='active' AND (u.role='admin' OR d.owner_id=t.user_id OR EXISTS (
        SELECT 1 FROM device_access da WHERE da.device_id=t.device_id AND da.user_id=t.user_id
      )) AND e.role='user' AND e.kind='message' AND e.source_key IS NULL AND e.agent_ack_at IS NULL ORDER BY e.seq ASC LIMIT 501`).all(device.id);
    const hasMore = rawMessages.length > 500;
    if (hasMore) rawMessages.pop();
    const messages = rawMessages.map((row) => {
      const metadata = parseChatMetadata(row.metadata_json);
      const thread = db.prepare('SELECT codex_thread_id,cwd,project_id FROM chat_threads WHERE id=?').get(row.thread_id);
      return { threadId: row.thread_id, codexThreadId: thread?.codex_thread_id || null, cwd: thread?.cwd || null, projectId: thread?.project_id || null,
        seq: Number(row.seq), text: row.content, requestId: typeof metadata.requestId === 'string' ? metadata.requestId : null, metadata, createdAt: row.created_at };
    });
    const decisionRows = db.prepare(`SELECT d.*, e.metadata_json AS event_metadata_json FROM chat_approval_decisions d
      JOIN chat_threads t ON t.id=d.thread_id JOIN devices dv ON dv.id=t.device_id JOIN users u ON u.id=t.user_id
      JOIN chat_events e ON e.seq=d.event_seq AND e.thread_id=d.thread_id
      WHERE t.device_id=? AND u.status='active' AND (u.role='admin' OR dv.owner_id=t.user_id OR EXISTS (
        SELECT 1 FROM device_access da WHERE da.device_id=t.device_id AND da.user_id=t.user_id
      )) AND d.agent_ack_at IS NULL
      ORDER BY d.created_at ASC LIMIT 100`).all(device.id);
    const decisions = decisionRows.map((row) => {
      const metadata = parseChatMetadata(row.event_metadata_json);
      return { decisionId: row.id, threadId: row.thread_id, seq: Number(row.event_seq), decision: row.decision, reason: row.reason || null, requestId: typeof metadata.requestId === 'string' ? metadata.requestId : null, metadata, createdAt: row.created_at };
    });
    return json(req, res, 200, { ok: true, messages, decisions, hasMore, nextAfter: messages.length ? messages[messages.length - 1].seq : after });
  }

  if (p === '/api/agent/chat/ack' && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`agent-chat-ack:${device.id}`, 240, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '确认操作过于频繁');
    const body = await readJson(req, 32 * 1024);
    if (!Array.isArray(body.seqs) || body.seqs.length < 1 || body.seqs.length > 100) return error(req, res, 400, 'INVALID_ACK', '确认序号数量无效');
    const seqs = [...new Set(body.seqs.filter((value) => Number.isSafeInteger(value) && value > 0))];
    if (!seqs.length) return error(req, res, 400, 'INVALID_ACK', '确认序号无效');
    const placeholders = seqs.map(() => '?').join(',');
    const result = db.prepare(`UPDATE chat_events SET agent_ack_at=? WHERE seq IN (${placeholders}) AND source_key IS NULL
      AND EXISTS (SELECT 1 FROM chat_threads t WHERE t.id=chat_events.thread_id AND t.device_id=?)`).run(now(), ...seqs, device.id);
    return json(req, res, 200, { ok: true, acknowledged: Number(result.changes || 0) });
  }

  if (p === '/api/agent/chat/decisions/ack' && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`agent-chat-decision-ack:${device.id}`, 240, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '确认操作过于频繁');
    const body = await readJson(req, 32 * 1024);
    if (!Array.isArray(body.decisionIds) || body.decisionIds.length < 1 || body.decisionIds.length > 100) return error(req, res, 400, 'INVALID_ACK', '确认标识数量无效');
    const ids = [...new Set(body.decisionIds.filter((value) => typeof value === 'string' && /^cad_[a-f0-9]{24}$/.test(value)))];
    if (!ids.length) return error(req, res, 400, 'INVALID_ACK', '确认标识无效');
    const placeholders = ids.map(() => '?').join(',');
    const result = db.prepare(`UPDATE chat_approval_decisions SET agent_ack_at=? WHERE id IN (${placeholders})
      AND EXISTS (SELECT 1 FROM chat_threads t WHERE t.id=chat_approval_decisions.thread_id AND t.device_id=?)`).run(now(), ...ids, device.id);
    return json(req, res, 200, { ok: true, acknowledged: Number(result.changes || 0) });
  }

  if (p === '/api/agent/chat/events' && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`agent-chat-events:${device.id}`, 120, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', 'Agent 事件提交过于频繁，请稍后再试');
    const body = await readJson(req, 768 * 1024);
    const threadId = typeof body.threadId === 'string' ? body.threadId : '';
    if (!CHAT_THREAD_ID_RE.test(threadId)) return error(req, res, 400, 'INVALID_THREAD_ID', 'threadId 格式无效');
    const thread = db.prepare('SELECT * FROM chat_threads WHERE id=?').get(threadId);
    if (!thread) return error(req, res, 404, 'NOT_FOUND', 'AI 对话不存在');
    if (thread.device_id !== device.id) return error(req, res, 403, 'FORBIDDEN', '该会话不属于当前设备');
    if (!Array.isArray(body.events) || body.events.length < 1 || body.events.length > CHAT_AGENT_BATCH_MAX) return error(req, res, 400, 'INVALID_EVENTS', 'events 必须包含 1–20 条事件');
    const normalized = [];
    for (let index = 0; index < body.events.length; index += 1) {
      const item = body.events[index];
      if (!item || typeof item !== 'object' || Array.isArray(item)) return error(req, res, 400, 'INVALID_EVENT', `第 ${index + 1} 条事件格式无效`);
      if (!['user', 'assistant', 'system'].includes(item.role)) return error(req, res, 400, 'INVALID_EVENT_ROLE', `第 ${index + 1} 条事件角色无效`);
      if (!['message', 'status', 'approval_delta', 'delta', 'error'].includes(item.kind)) return error(req, res, 400, 'INVALID_EVENT_KIND', `第 ${index + 1} 条事件类型无效`);
      if (typeof item.content !== 'string' || !item.content.trim() || item.content.length > 30000) return error(req, res, 400, 'INVALID_EVENT_CONTENT', `第 ${index + 1} 条事件内容长度无效`);
      let metadata;
      try { metadata = serializeChatMetadata(item.metadata); }
      catch (e) { return error(req, res, e.status || 400, e.code || 'INVALID_METADATA', `第 ${index + 1} 条事件${e.message}`); }
      if (item.kind === 'approval_delta' && (typeof metadata.value.requestId !== 'string' || !metadata.value.requestId.trim() || metadata.value.requestId.length > 128)) {
        return error(req, res, 400, 'INVALID_APPROVAL_METADATA', `第 ${index + 1} 条审批事件必须包含有效 requestId`);
      }
      const eventSize = Buffer.byteLength(JSON.stringify({ role: item.role, kind: item.kind, content: item.content, metadata: metadata.value }), 'utf8');
      if (eventSize > CHAT_EVENT_MAX_BYTES) return error(req, res, 413, 'EVENT_TOO_LARGE', `第 ${index + 1} 条事件超过 32 KB`);
      const proposedSourceKey = typeof item.sourceKey === 'string' ? item.sourceKey
        : (typeof metadata.value.sourceKey === 'string' ? metadata.value.sourceKey : null);
      const sourceKey = proposedSourceKey && /^[A-Za-z0-9:._-]{1,256}$/.test(proposedSourceKey) ? proposedSourceKey : null;
      normalized.push({ role: item.role, kind: item.kind, content: item.content, metadataJson: metadata.json, sourceKey });
    }
    const createdAt = now(); const inserted = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of normalized) {
        if (item.sourceKey) {
          const existing = db.prepare('SELECT seq FROM chat_events WHERE thread_id=? AND source_key=?').get(threadId, item.sourceKey);
          if (existing) continue;
          if (item.role === 'user' && item.kind === 'message') {
            const recent = new Date(Date.now() - 15 * 60 * 1000).toISOString();
            const unlinked = db.prepare(`SELECT seq FROM chat_events WHERE thread_id=? AND role='user' AND kind='message'
              AND content=? AND source_key IS NULL AND created_at>=? ORDER BY seq DESC LIMIT 1`).get(threadId, item.content, recent);
            if (unlinked) {
              db.prepare('UPDATE chat_events SET source_key=? WHERE seq=?').run(item.sourceKey, unlinked.seq);
              continue;
            }
          }
        }
        db.prepare('INSERT OR IGNORE INTO chat_events(thread_id,role,kind,content,metadata_json,source_key,created_at) VALUES(?,?,?,?,?,?,?)')
          .run(threadId, item.role, item.kind, item.content, item.metadataJson, item.sourceKey, createdAt);
        const seq = Number(db.prepare('SELECT last_insert_rowid() AS seq').get().seq);
        const stored = db.prepare('SELECT * FROM chat_events WHERE seq=?').get(seq);
        if (!stored || stored.source_key !== item.sourceKey) continue;
        inserted.push(publicChatEvent(stored));
      }
      db.prepare('UPDATE chat_threads SET updated_at=? WHERE id=?').run(createdAt, threadId);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    return json(req, res, 201, { ok: true, threadId, events: inserted });
  }

  if (p === '/api/agent/codex/init/pending' && method === 'GET') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`agent-codex-init:${device.id}`, 120, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '请求过于频繁');
    const nowIso = now();
    const leaseUntil = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const rows = db.prepare(`SELECT i.*, t.codex_thread_id AS bound_codex_thread_id FROM codex_thread_initializations i
      JOIN chat_threads t ON t.id=i.thread_id
      WHERE i.device_id=? AND i.completed_at IS NULL AND (i.claimed_until IS NULL OR i.claimed_until<?)
      ORDER BY i.requested_at ASC LIMIT 20`).all(device.id, nowIso);
    const initializations = [];
    for (const row of rows) {
      const claimToken = uid('cla');
      const claimed = db.prepare('UPDATE codex_thread_initializations SET claim_token=?,claimed_until=? WHERE id=? AND completed_at IS NULL AND (claimed_until IS NULL OR claimed_until<?)')
        .run(claimToken, leaseUntil, row.id, nowIso);
      if (!claimed.changes) continue;
      initializations.push({ id: row.id, threadId: row.thread_id, codexThreadId: row.bound_codex_thread_id || null,
        projectId: row.project_id, cwd: row.cwd, title: row.title, requestedAt: row.requested_at, claimToken });
    }
    return json(req, res, 200, { ok: true, initializations });
  }

  if (p.match(/^\/api\/agent\/codex\/init\/[^/]+\/complete$/) && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    const requestId = decodeURIComponent(p.split('/')[5]);
    if (!/^cti_[a-f0-9]{24}$/.test(requestId)) return error(req, res, 400, 'INVALID_REQUEST', '会话初始化请求无效');
    const body = await readJson(req, 8 * 1024);
    const claimToken = typeof body.claimToken === 'string' && /^cla_[a-f0-9]{24}$/.test(body.claimToken) ? body.claimToken : null;
    if (!claimToken) return error(req, res, 400, 'INVALID_CLAIM', '会话初始化凭据无效');
    const errorCode = body.errorCode == null ? null : codexText(body.errorCode, 80) || 'INIT_FAILED';
    const result = db.prepare('UPDATE codex_thread_initializations SET completed_at=?,error_code=?,claim_token=NULL,claimed_until=NULL WHERE id=? AND device_id=? AND claim_token=? AND completed_at IS NULL')
      .run(now(), errorCode, requestId, device.id, claimToken);
    if (!result.changes) return error(req, res, 404, 'NOT_FOUND', '会话初始化请求不存在或已完成');
    return json(req, res, 200, { ok: true });
  }

  if (p === '/api/agent/codex/actions/pending' && method === 'GET') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`agent-codex-actions:${device.id}`, 120, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '请求过于频繁');
    const nowIso = now();
    const leaseUntil = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const rows = db.prepare('SELECT * FROM codex_thread_actions WHERE device_id=? AND completed_at IS NULL AND (claimed_until IS NULL OR claimed_until<?) ORDER BY created_at ASC LIMIT 20').all(device.id, nowIso);
    const actions = [];
    for (const row of rows) {
      const current = db.prepare('SELECT codex_thread_id FROM chat_threads WHERE id=? AND device_id=?').get(row.thread_id, device.id);
      const targetCodexThreadId = current?.codex_thread_id || row.codex_thread_id;
      if (targetCodexThreadId !== row.codex_thread_id)
        db.prepare('UPDATE codex_thread_actions SET codex_thread_id=? WHERE id=? AND completed_at IS NULL').run(targetCodexThreadId, row.id);
      const claimToken = uid('cla');
      const claimed = db.prepare('UPDATE codex_thread_actions SET claim_token=?,claimed_until=? WHERE id=? AND completed_at IS NULL AND (claimed_until IS NULL OR claimed_until<?)')
        .run(claimToken, leaseUntil, row.id, nowIso);
      if (!claimed.changes) continue;
      actions.push({ id: row.id, threadId: row.thread_id, codexThreadId: targetCodexThreadId, action: row.action, createdAt: row.created_at, claimToken });
    }
    return json(req, res, 200, { ok: true, actions });
  }

  if (p.match(/^\/api\/agent\/codex\/actions\/[^/]+\/complete$/) && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    const actionId = decodeURIComponent(p.split('/')[5]);
    if (!/^cta_[a-f0-9]{24}$/.test(actionId)) return error(req, res, 400, 'INVALID_ACTION', '会话操作无效');
    const body = await readJson(req, 8 * 1024);
    const claimToken = typeof body.claimToken === 'string' && /^cla_[a-f0-9]{24}$/.test(body.claimToken) ? body.claimToken : null;
    if (!claimToken) return error(req, res, 400, 'INVALID_CLAIM', '会话操作凭据无效');
    const errorCode = body.errorCode == null ? null : codexText(body.errorCode, 80) || 'ACTION_FAILED';
    const result = db.prepare('UPDATE codex_thread_actions SET completed_at=?,error_code=?,claim_token=NULL,claimed_until=NULL WHERE id=? AND device_id=? AND claim_token=? AND completed_at IS NULL').run(now(), errorCode, actionId, device.id, claimToken);
    if (!result.changes) return error(req, res, 404, 'NOT_FOUND', '会话操作不存在或已完成');
    return json(req, res, 200, { ok: true });
  }

  if (p === '/api/agent/heartbeat' && method === 'POST') {
    const candidate = requireDeviceBearer(req, res); if (!candidate) return;
    const body = await readJson(req); const num = (v, max) => Number.isFinite(Number(v)) ? Math.max(0, Math.min(max, Math.round(Number(v)))) : null;
    const meshNodeId = typeof body.meshNodeId === 'string' && /^node\/\/[A-Za-z0-9+/=$@_-]{8,240}$/.test(body.meshNodeId) ? body.meshNodeId : null;
    db.prepare(`UPDATE devices SET status='online',last_seen=?,updated_at=?,latency_ms=?,upload_kbps=?,download_kbps=?,app_version=COALESCE(?,app_version),mesh_node_id=COALESCE(?,mesh_node_id),mesh_enrolled_at=CASE WHEN ? IS NULL THEN mesh_enrolled_at ELSE COALESCE(mesh_enrolled_at,?) END WHERE id=?`)
      .run(now(), now(), num(body.latencyMs, 600000), num(body.uploadKbps, 10000000), num(body.downloadKbps, 10000000), body.appVersion ? String(body.appVersion).slice(0, 40) : null, meshNodeId, meshNodeId, now(), candidate.id);
    if (meshNodeId) {
      const current = db.prepare('SELECT capabilities_json FROM devices WHERE id=?').get(candidate.id);
      const capabilities = new Set(['desktop', 'keyboard', 'mouse', 'files', 'clipboard', 'multi_monitor']);
      try { for (const item of JSON.parse(current?.capabilities_json || '[]')) if (typeof item === 'string') capabilities.add(item); } catch {}
      db.prepare('UPDATE devices SET capabilities_json=?,updated_at=? WHERE id=?').run(JSON.stringify([...capabilities]), now(), candidate.id);
    }
    const updatedDevice = db.prepare('SELECT * FROM devices WHERE id=?').get(candidate.id);
    refreshMeshNode(updatedDevice);
    const revokedAndroidSessions = db.prepare(`SELECT id FROM android_remote_sessions
      WHERE device_id=? AND status='closed' AND closed_at>=?`).all(candidate.id, new Date(Date.now() - 10 * 60 * 1000).toISOString()).map(row => row.id);
    return json(req, res, 200, { ok: true, serverTime: now(), nextHeartbeatSeconds: 30, revokedAndroidSessions });
  }

  if (p === '/api/admin/overview' && method === 'GET') {
    const auth = requireAuth(req, res, true); if (!auth) return;
    return json(req, res, 200, { ok: true, stats: {
      users: db.prepare('SELECT COUNT(*) n FROM users').get().n, devices: db.prepare('SELECT COUNT(*) n FROM devices').get().n,
      online: db.prepare("SELECT COUNT(*) n FROM devices WHERE status='online' AND last_seen>?").get(new Date(Date.now() - 90_000).toISOString()).n,
      sessions: db.prepare('SELECT COUNT(*) n FROM sessions WHERE expires_at>?').get(now()).n,
      failed: db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='auth.login_failed' AND created_at>?").get(new Date(Date.now() - 86400_000).toISOString()).n
    }, registrationMode: setting('registration_mode'), portalName: setting('portal_name') });
  }
  if (p === '/api/admin/users' && method === 'GET') {
    const auth = requireAuth(req, res, true); if (!auth) return;
    return json(req, res, 200, { ok: true, users: userRows(`%${String(url.searchParams.get('q') || '').trim()}%`) });
  }
  if (p.match(/^\/api\/admin\/users\/[^/]+$/) && method === 'PATCH') {
    const auth = requireAuth(req, res, true); if (!auth) return; const id = p.split('/').pop(); const target = db.prepare('SELECT * FROM users WHERE id=?').get(id);
    if (!target) return error(req, res, 404, 'NOT_FOUND', '用户不存在');
    const body = await readJson(req); const status = body.status == null ? target.status : String(body.status); const role = body.role == null ? target.role : String(body.role);
    if (!['active','disabled'].includes(status) || !['admin','user'].includes(role)) return error(req, res, 400, 'INVALID_INPUT', '状态或角色无效');
    if (id === auth.user.id && (status !== 'active' || role !== 'admin')) return error(req, res, 400, 'SELF_LOCKOUT', '不能禁用自己或移除自己的管理员权限');
    db.prepare('UPDATE users SET status=?,role=?,updated_at=? WHERE id=?').run(status, role, now(), id);
    if (status === 'disabled') {
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      await revokeRealtimeAccessForUser(id);
    }
    audit(auth, req, 'admin.user_updated', 'user', id, { status, role });
    return json(req, res, 200, { ok: true, user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)) });
  }
  if (p.match(/^\/api\/admin\/users\/[^/]+\/reset-password$/) && method === 'POST') {
    const auth = requireAuth(req, res, true); if (!auth) return; const id = p.split('/')[3]; const target = db.prepare('SELECT * FROM users WHERE id=?').get(id);
    if (!target) return error(req, res, 404, 'NOT_FOUND', '用户不存在');
    let temporary; do { temporary = `Arch!${crypto.randomBytes(8).toString('hex')}A9`; } while (passwordProblem(temporary));
    db.prepare('UPDATE users SET password_hash=?,force_password_change=1,updated_at=? WHERE id=?').run(hashPassword(temporary), now(), id); db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    await revokeRealtimeAccessForUser(id);
    audit(auth, req, 'admin.password_reset', 'user', id);
    return json(req, res, 200, { ok: true, temporaryPassword: temporary, message: '临时密码只显示一次，用户登录后必须修改' });
  }
  if (p === '/api/admin/devices' && method === 'GET') {
    const auth = requireAuth(req, res, true); if (!auth) return;
    return json(req, res, 200, { ok: true, devices: deviceRowsForUser(auth.user.id, true, `%${String(url.searchParams.get('q') || '').trim()}%`) });
  }
  if (p === '/api/admin/audit' && method === 'GET') {
    const auth = requireAuth(req, res, true); if (!auth) return;
    const rows = db.prepare(`SELECT a.*, u.username FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC LIMIT 200`).all();
    return json(req, res, 200, { ok: true, logs: rows.map(x => ({ id: x.id, actor: x.username || '系统', action: x.action, targetType: x.target_type, targetId: x.target_id, ip: x.ip, details: JSON.parse(x.details_json || '{}'), createdAt: x.created_at })) });
  }
  if (p === '/api/admin/settings' && method === 'GET') {
    const auth = requireAuth(req, res, true); if (!auth) return;
    return json(req, res, 200, { ok: true, settings: { registrationMode: setting('registration_mode'), portalName: setting('portal_name') } });
  }
  if (p === '/api/admin/settings' && method === 'PATCH') {
    const auth = requireAuth(req, res, true); if (!auth) return; const body = await readJson(req);
    if (body.registrationMode != null) { if (!['open','closed'].includes(body.registrationMode)) return error(req, res, 400, 'INVALID_INPUT', '注册模式无效'); setSetting('registration_mode', body.registrationMode); }
    if (body.portalName != null) { const name = String(body.portalName).trim().slice(0, 40); if (!name) return error(req, res, 400, 'INVALID_INPUT', '控制台名称不能为空'); setSetting('portal_name', name); }
    audit(auth, req, 'admin.settings_updated', 'settings', null, body);
    return json(req, res, 200, { ok: true, settings: { registrationMode: setting('registration_mode'), portalName: setting('portal_name') } });
  }
  if (p === '/api/admin/releases' && method === 'GET') {
    const auth = requireAuth(req, res, true); if (!auth) return;
    return json(req, res, 200, { ok: true, releases: db.prepare('SELECT * FROM releases ORDER BY created_at DESC').all().map(r => ({ id: r.id, platform: r.platform, version: r.version, versionCode: r.version_code, channel: r.channel, url: r.url, sha256: r.sha256, notes: r.notes, published: Boolean(r.published), createdAt: r.created_at })) });
  }
  if (p === '/api/admin/releases' && method === 'POST') {
    const auth = requireAuth(req, res, true); if (!auth) return;
    const body = await readJson(req);
    const platform = String(body.platform || ''); const version = String(body.version || '').trim(); const versionCode = Number(body.versionCode || 0);
    const channel = ['stable','preview'].includes(body.channel) ? body.channel : 'stable'; const url = String(body.url || '').trim(); const sha256 = String(body.sha256 || '').toLowerCase(); const notes = String(body.notes || '').slice(0, 4000);
    if (!['android','windows'].includes(platform) || !/^\d+\.\d+\.\d+$/.test(version) || !Number.isInteger(versionCode) || versionCode < 1) return error(req, res, 400, 'INVALID_RELEASE', '版本信息不完整');
    if (!/^https:\/\//i.test(url) || !/^[a-f0-9]{64}$/.test(sha256)) return error(req, res, 400, 'INVALID_RELEASE', '下载地址必须为 HTTPS，SHA-256 必须为 64 位十六进制');
    try {
      const id = uid('rel'); const published = body.published === false ? 0 : 1;
      db.prepare('INSERT INTO releases(id,platform,version,version_code,channel,url,sha256,notes,published,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, platform, version, versionCode, channel, url, sha256, notes, published, now());
      audit(auth, req, 'admin.release_created', 'release', id, { platform, version, versionCode, channel, published });
      return json(req, res, 201, { ok: true, id });
    } catch (e) { if (String(e.message).includes('UNIQUE')) return error(req, res, 409, 'RELEASE_EXISTS', '相同平台、版本和通道已存在'); throw e; }
  }
  if (p.match(/^\/api\/releases\/(android|windows)\/latest$/) && method === 'GET') {
    const platform = p.split('/')[3];
    const row = db.prepare("SELECT * FROM releases WHERE platform=? AND published=1 AND channel='stable' ORDER BY version_code DESC, created_at DESC LIMIT 1").get(platform);
    if (!row) return error(req, res, 404, 'NO_RELEASE', '暂无可用版本');
    return json(req, res, 200, { ok: true, platform: row.platform, versionCode: row.version_code, versionName: row.version, channel: row.channel, apkUrl: row.url, url: row.url, sha256: row.sha256, notes: row.notes || '', publishedAt: row.created_at });
  }

  if (p === '/pair' && method === 'GET') {
    const code = String(url.searchParams.get('code') || '').replace(/\D/g, '').slice(0, 8);
    securityHeaders(req, res);
    const body = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>添加设备 · ARCH远程</title><style>body{margin:0;background:#0b1115;color:#eaf2f4;font-family:system-ui,-apple-system,"Microsoft YaHei",sans-serif}.wrap{max-width:520px;margin:auto;padding:48px 22px 80px}.brand{color:#2dd4bf;font-size:12px;letter-spacing:.16em}.card{margin-top:24px;padding:24px;border:1px solid #22343c;border-radius:18px;background:#10181e}h1{font-size:27px;margin:10px 0}.muted{color:#a5b7bd;line-height:1.8}.code{font:600 34px ui-monospace,monospace;letter-spacing:.16em;text-align:center;padding:18px;border-radius:12px;background:#0b1115;border:1px solid #30464f;margin:20px 0}.btn{display:block;text-align:center;padding:14px;border-radius:10px;background:#2dd4bf;color:#052522;text-decoration:none;font-weight:700;margin-top:12px}.alt{background:transparent;color:#eaf2f4;border:1px solid #30464f}</style><main class="wrap"><div class="brand">ARCH REMOTE</div><div class="card"><h1>添加设备</h1><p class="muted">如果已经安装 ARCH远程 Android App，点击下方按钮会直接打开 App。未安装时可先下载安装包，再手动输入配对码。</p>${code ? `<div class="code">${code}</div><a class="btn" href="${PUBLIC_ORIGIN}/pair?code=${code}">打开 ARCH远程 App</a>` : '<p class="muted">此链接没有有效配对码，请返回设备页面重新生成。</p>'}<a class="btn alt" href="/downloads/ARCH-Remote-2.4.15.apk">下载 Android App</a><p class="muted">配对码 10 分钟内有效，只能使用一次。请不要把此页面截图发送给他人。</p></div></main></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
    return res.end(body);
  }

  if ((p === '/admin' || p === '/admin/') && (method === 'GET' || method === 'HEAD')) {
    if (!isHttps(req)) {
      securityHeaders(req, res);
      res.writeHead(308, { Location: `${PUBLIC_ORIGIN}/admin/`, 'Cache-Control': 'no-store', 'Content-Length': 0 });
      return res.end();
    }
    if (serveStatic(req, res, '/index.html')) return;
    return error(req, res, 404, 'ADMIN_UI_NOT_FOUND', '管理员控制台页面不存在');
  }

  if (p.startsWith('/api/')) return error(req, res, 404, 'NOT_FOUND', '接口不存在');
  if ((method === 'GET' || method === 'HEAD') && serveStatic(req, res, p)) return;
  return error(req, res, 404, 'NOT_FOUND', '页面不存在');
}

const server = http.createServer((req, res) => {
  const started = Date.now();
  res.on('finish', () => { if (process.env.ARCH_ACCESS_LOG !== 'false') console.log(`${new Date().toISOString()} ${getClientIp(req)} ${req.method} ${redactUrlForLog(req.url)} ${res.statusCode} ${Date.now() - started}ms`); });
  Promise.resolve(route(req, res)).catch((err) => {
    console.error(err);
    if (!res.headersSent) error(req, res, err.status || 500, err.code || 'INTERNAL_ERROR', err.status ? err.message : '服务器暂时无法处理请求'); else res.destroy();
  });
});
server.keepAliveTimeout = 65_000; server.headersTimeout = 70_000; server.requestTimeout = 30_000; server.maxHeadersCount = 100;
server.listen(PORT, HOST, () => console.log(`ARCH远程控制台 listening on http://${HOST}:${PORT}`));
const remoteSweep = setInterval(() => {
  sweepExpiredSessions();
  sweepCodexHistoryRequests();
  sweepRemoteSessions().catch((error) => console.error('remote.sweep_failed', error.code || ''));
}, 60_000); remoteSweep.unref();
setTimeout(() => { sweepExpiredSessions(); sweepCodexHistoryRequests(); sweepRemoteSessions().catch(() => {}); }, 5_000).unref();
process.on('SIGTERM', () => server.close(() => { db.close(); process.exit(0); }));
process.on('SIGINT', () => server.close(() => { db.close(); process.exit(0); }));
