'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const QRCode = require('qrcode');
const mesh = require('./meshcentral');
const { readSecret } = require('./secrets');
const { removeLegacyChatSchema } = require('./legacy-chat-migration');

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
const REMOTE_SESSION_MINUTES = Math.max(5, Math.min(480, Number(process.env.ARCH_REMOTE_SESSION_MINUTES || 120)));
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
const USB_TICKET_MINUTES = Math.max(10, Math.min(1440, Number(process.env.ARCH_USB_CONTROLLER_TICKET_MINUTES || 720)));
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

const legacyChatMigration = removeLegacyChatSchema(db, DATA_DIR);
if (legacyChatMigration.migrated) {
  console.log(`[migration] 已备份并移除旧 AI 对话数据表 ${legacyChatMigration.tables.length} 张：${path.basename(legacyChatMigration.backupPath)}`);
}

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
  return { id: d.id, name: d.name, hostname: d.hostname, os: d.os, appVersion: d.app_version, status: stale ? 'offline' : d.status, lastSeen: d.last_seen, createdAt: d.created_at, updatedAt: d.updated_at, latencyMs: d.latency_ms, uploadKbps: d.upload_kbps, downloadKbps: d.download_kbps, group: d.group_name, capabilities: JSON.parse(d.capabilities_json || '[]'), remoteReady: Boolean(d.mesh_group_id && d.mesh_node_id), usbRelayOnline: isUsbRelayOnline(d.id) && usbRelayBoundCount(d.id) > 0, accessRole: d.access_role || null, owner: d.owner_name || null };
}
function accessibleDevice(userId, deviceId) {
  return db.prepare(`SELECT d.*, da.access_role, u.username AS owner_name FROM devices d
    LEFT JOIN device_access da ON da.device_id=d.id AND da.user_id=?
    LEFT JOIN users u ON u.id=d.owner_id
    WHERE d.id=? AND (d.owner_id=? OR da.user_id IS NOT NULL OR EXISTS(
      SELECT 1 FROM users admin_user WHERE admin_user.id=? AND admin_user.role='admin'
    ))`).get(userId, deviceId, userId, userId);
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
let usbPresenceCache = { stamp: '', entries: [] };
function usbPresenceClients() {
  try {
    const stat = fs.statSync(USB_PRESENCE_FILE);
    const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino || 0}`;
    if (stamp !== usbPresenceCache.stamp) {
      const payload = JSON.parse(fs.readFileSync(USB_PRESENCE_FILE, 'utf8'));
      usbPresenceCache = { stamp, entries: Array.isArray(payload.clients) ? payload.clients : [] };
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
    usbPresenceCache = { stamp: '', entries: [] };
    return new Map();
  }
}
function isUsbRelayOnline(deviceId) { return usbPresenceClients().has(String(deviceId)); }
function usbRelayBoundCount(deviceId) { return Number(usbPresenceClients().get(String(deviceId))?.device_info?.bound_devices || 0); }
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
  await closeRemoteSessionsForUser(userId, 'access_revoked');
  db.prepare(`UPDATE android_remote_sessions SET status='closed',closed_at=?,close_reason='access_revoked'
    WHERE requester_id=? AND status IN ('pending','approved')`).run(now(), userId);
  db.prepare(`UPDATE remote_requests SET status='cancelled'
    WHERE (requester_id=? OR owner_id=?) AND status IN ('pending','approved') AND redeemed_at IS NULL`).run(userId, userId);
}
function usbTicket(role, deviceId, subject, ttlSeconds = USB_TICKET_MINUTES * 60) {
  if (!usbTicketReady()) throw new Error('USB_TICKET_NOT_CONFIGURED');
  const issued = Math.floor(Date.now() / 1000);
  const payload = { iss: 'arch-console', aud: 'arch-usb', sub: String(subject), role, deviceId: String(deviceId),
    iat: issued, iatMs: Date.now(), nbf: issued - 5, exp: issued + ttlSeconds, jti: crypto.randomBytes(18).toString('base64url') };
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
    if (kind === 'usb' && capabilities.includes('usb_host') && isUsbRelayOnline(device.id) && usbRelayBoundCount(device.id) > 0) return device;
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
function remoteDesktopCapabilities(allowFiles, viewOnly = false) {
  const list = ['desktop'];
  if (!viewOnly) list.push('keyboard', 'mouse', 'clipboard', 'multi_monitor');
  if (allowFiles && !viewOnly) list.push('files');
  return list;
}

async function closeRemoteSession(row, reason = 'expired') {
  if (!row || row.closed_at) return true;
  const pending = remoteSessionTimers.get(row.id);
  if (pending) { clearTimeout(pending); remoteSessionTimers.delete(row.id); }
  db.prepare('UPDATE remote_sessions SET handoff_cipher=NULL,expires_at=?,close_reason=? WHERE id=? AND closed_at IS NULL').run(now(), reason, row.id);
  try {
    await mesh.removeTemporaryUser(row.mesh_user_id);
    db.prepare('UPDATE remote_sessions SET closed_at=? WHERE id=? AND closed_at IS NULL').run(now(), row.id);
    return true;
  } catch (error) {
    // Keep closed_at NULL and the row expired so the sweeper retries until MeshCentral confirms removal.
    console.error('remote.cleanup_failed', row.id, error.code || '');
    throw Object.assign(new Error('远程连接撤销尚未完成，请稍后重试'), { code: 'REMOTE_REVOKE_FAILED', status: 503, cause: error });
  }
}
async function closeRemoteSessionsForUser(userId, reason = 'access_revoked') {
  const rows = db.prepare(`SELECT rs.* FROM remote_sessions rs JOIN devices d ON d.id=rs.device_id
    WHERE rs.closed_at IS NULL AND (rs.user_id=? OR d.owner_id=?)`).all(userId, userId);
  for (const row of rows) await closeRemoteSession(row, reason);
}
async function closeRemoteSessionsRequestedByUser(userId, reason = 'logout') {
  const rows = db.prepare('SELECT * FROM remote_sessions WHERE closed_at IS NULL AND user_id=?').all(userId);
  for (const row of rows) await closeRemoteSession(row, reason);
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

let remoteSweepInFlight = false;
async function sweepRemoteSessions() {
  if (remoteSweepInFlight) return;
  remoteSweepInFlight = true;
  try {
    const rows = db.prepare('SELECT * FROM remote_sessions WHERE closed_at IS NULL AND expires_at<=?').all(now());
    for (const row of rows) {
      try { await closeRemoteSession(row, 'expired'); }
      catch (error) { console.error('remote.sweep_cleanup_failed', row.id, error.code || ''); }
    }
  } finally {
    remoteSweepInFlight = false;
  }
}
const remoteSessionTimers = new Map();
function scheduleRemoteSession(row) {
  const existing = remoteSessionTimers.get(row.id);
  if (existing) { clearTimeout(existing); remoteSessionTimers.delete(row.id); }
  const delay = Math.max(1000, Math.min(2_147_000_000, new Date(row.expires_at).getTime() - Date.now() + 1000));
  const timer = setTimeout(() => {
    remoteSessionTimers.delete(row.id);
    closeRemoteSession(row, 'expired').catch((error) => console.error('remote.close_failed', error.code || ''));
  }, delay);
  timer.unref();
  remoteSessionTimers.set(row.id, timer);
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
  if (Date.now() - last < 5_000) return;
  meshLookupAt.set(device.id, Date.now());
  mesh.listGroupDevices(device.mesh_group_id).then((rows) => {
    if (!rows.length) return;
    const nodeId = rows[0].nodeId;
    const capabilities = new Set(['desktop', 'keyboard', 'mouse', 'files', 'clipboard', 'multi_monitor']);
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
  const rows = admin ? db.prepare(sql).all(query, query) : db.prepare(sql).all(userId, query, query);
  for (const row of rows) if (row.mesh_group_id && !row.mesh_node_id) refreshMeshNode(row);
  return rows.map(publicDevice);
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
  if (p === '/api/health' && method === 'GET') return json(req, res, 200, { ok: true, service: 'arch-console', version: '2.4.81', time: now() });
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
    try { await closeRemoteSessionsRequestedByUser(auth.user.id, 'logout'); }
    catch (error) { return error(req, res, error.status || 503, error.code || 'LOGOUT_REVOKE_FAILED', '暂时无法安全结束远程会话，请稍后重试'); }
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
    try { await revokeRealtimeAccessForUser(auth.user.id); }
    catch (error) { return error(req, res, error.status || 503, error.code || 'PASSWORD_REVOKE_FAILED', '暂时无法撤销现有远程会话，密码未修改，请稍后重试'); }
    db.prepare('UPDATE users SET password_hash=?,force_password_change=0,updated_at=? WHERE id=?').run(hashPassword(next), now(), auth.user.id);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND id<>?').run(auth.user.id, auth.session.id); audit(auth, req, 'security.password_changed', 'user', auth.user.id);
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
  if (p.match(/^\/api\/devices\/[^/]+\/rotate-secret$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    const id = p.split('/')[3];
    const device = accessibleDevice(auth.user.id, id);
    if (!device) return error(req, res, 404, 'NOT_FOUND', '设备不存在');
    if (auth.user.role !== 'admin' && device.owner_id !== auth.user.id) return error(req, res, 403, 'FORBIDDEN', '只有设备所有者可以更新设备凭据');
    if (!rateLimit(`device-secret-rotate:${auth.user.id}`, 20, 60 * 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '设备凭据更新过于频繁，请稍后再试');
    const secret = crypto.randomBytes(32).toString('base64url');
    db.prepare("UPDATE devices SET device_secret_hash=?,status='offline',updated_at=? WHERE id=?").run(hashToken(secret), now(), id);
    await revokeUsbRelayDevice(id, true).catch(() => {});
    audit(auth, req, 'device.secret_rotated', 'device', id, {});
    return json(req, res, 200, { ok: true, device: publicDevice(accessibleDevice(auth.user.id, id)), deviceSecret: secret });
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
      if (!db.prepare('SELECT 1 FROM device_access WHERE device_id=? AND user_id=?').get(id, auth.user.id)) return error(req, res, 403, 'FORBIDDEN', '没有可移除的设备访问权限');
      await revokeUsbRelayDevice(id, false);
      try { await closeRemoteSessionsForUserDevice(id, auth.user.id, 'access_removed'); }
      catch (error) { return error(req, res, error.status || 503, error.code || 'ACCESS_REVOKE_FAILED', '暂时无法撤销现有远程连接，请稍后重试'); }
      db.prepare('DELETE FROM device_access WHERE device_id=? AND user_id=?').run(id, auth.user.id);
      closeAndroidSessionsForDevice(id, 'access_removed', auth.user.id);
      audit(auth, req, 'device.access_removed', 'device', id, { name: d.name });
      return json(req, res, 200, { ok: true, removedAccess: true });
    }
    await revokeUsbRelayDevice(id, true);
    try { await closeRemoteSessionsForDevice(id, 'device_deleted'); }
    catch (error) { return error(req, res, error.status || 503, error.code || 'DEVICE_REVOKE_FAILED', '暂时无法撤销设备上的远程连接，设备未删除，请稍后重试'); }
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
    if (usbRelayBoundCount(deviceId) < 1) return error(req, res, 409, 'USB_NO_SHARED_DEVICE', '对方已开启 USB 共享，但还没有选择要共享的 USB 设备');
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
    await revokeUsbRelayDevice(device.id, true);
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
    const viewOnly = body.viewOnly === true;
    const options = { allowFiles: body.allowFiles === true && !viewOnly, viewOnly };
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
      ? { allowFiles: body.allowFiles !== false && body.viewOnly !== true, viewOnly: body.viewOnly === true }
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
      if (usbRelayBoundCount(row.id) < 1) return error(req, res, 409, 'USB_NO_SHARED_DEVICE', '对方当前没有可连接的共享 USB 设备');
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
    const viewOnly = options.viewOnly === true;
    const allowFiles = options.allowFiles === true && !viewOnly;
    const ticket = crypto.randomBytes(32).toString('base64url');
    const created = new Date(); const handoffExpires = new Date(created.getTime() + REMOTE_HANDOFF_SECONDS * 1000);
    const expires = new Date(created.getTime() + REMOTE_SESSION_MINUTES * 60 * 1000);
    const redeemedAt = now();
    const claimed = db.prepare('UPDATE remote_requests SET redeemed_at=? WHERE id=? AND status=\'approved\' AND redeemed_at IS NULL').run(redeemedAt, id);
    if (!claimed.changes) return error(req, res, 409, 'REQUEST_USED', '申请已经使用');
    const sessionRow = { id: sessionId, mesh_user_id: `user//${email}`, expires_at: handoffExpires.toISOString(), closed_at: null };
    db.prepare(`INSERT INTO remote_sessions(id,user_id,device_id,mesh_user_id,mesh_group_id,handoff_hash,handoff_cipher,created_at,handoff_expires_at,expires_at,ip,user_agent)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(sessionId, auth.user.id, row.id, sessionRow.mesh_user_id, groupId, hmac(ticket),
      encryptText(JSON.stringify({ email, password: meshPassword })), now(), handoffExpires.toISOString(), handoffExpires.toISOString(), getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 300));
    try {
      await mesh.createTemporaryUser(email, meshPassword, groupId, { allowFiles, viewOnly });
      db.prepare('UPDATE remote_sessions SET expires_at=? WHERE id=? AND closed_at IS NULL').run(expires.toISOString(), sessionId);
    } catch (e) {
      try { await closeRemoteSession(sessionRow, 'mesh_create_failed'); db.prepare('UPDATE remote_requests SET redeemed_at=NULL WHERE id=? AND redeemed_at=?').run(id, redeemedAt); } catch {}
      throw e;
    }
    audit(auth, req, 'remote_request.desktop_connected', 'device', row.id, { requestId: id, sessionId });
    return json(req, res, 201, { ok: true, kind: 'desktop', desktop: { ok: true, sessionId, url: remoteUrl(sessionId, ticket), expiresAt: expires.toISOString(), handoffExpiresAt: handoffExpires.toISOString(),
      capabilities: remoteDesktopCapabilities(allowFiles, viewOnly) } });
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
    return json(req, res, 200, { ok: true, status: 'approved', sessionId: id, roomName: row.room_name, url: LIVEKIT_URL, token: targetToken, tokenExpiresAt: new Date(Date.now() + 900 * 1000).toISOString(), scopes, expiresAt: expires.toISOString() });
  }
  if (p.match(/^\/api\/agent\/android-remote\/[^/]+\/token$/) && method === 'POST') {
    const device = requireDeviceBearer(req, res); if (!device) return;
    if (!rateLimit(`android-target-token:${device.id}`, 30, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '请求过多，请稍后再试');
    const id = p.split('/')[4];
    const row = db.prepare('SELECT * FROM android_remote_sessions WHERE id=? AND device_id=?').get(id, device.id);
    if (!row || row.status !== 'approved' || new Date(row.expires_at).getTime() <= Date.now()) return error(req, res, 404, 'SESSION_EXPIRED', '手机协助会话已结束');
    const token = liveKitToken('target:' + device.id, row.room_name, 'target', 900);
    return json(req, res, 200, { ok: true, url: LIVEKIT_URL, token, tokenExpiresAt: new Date(Date.now() + 900 * 1000).toISOString(), expiresAt: row.expires_at });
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
    return json(req, res, 200, { ok: true, roomName: row.room_name, url: LIVEKIT_URL, token: liveKitToken('viewer:' + row.requester_id, row.room_name, 'viewer', 900), tokenExpiresAt: new Date(Date.now() + 900 * 1000).toISOString(), scopes: JSON.parse(row.scopes_json || '{}'), expiresAt: row.expires_at });
  }
  if (p.match(/^\/api\/android-remote\/[^/]+\/viewer-refresh$/) && method === 'POST') {
    if (!rateLimit(`android-viewer-refresh:${getClientIp(req)}`, 30, 60 * 1000)) return error(req, res, 429, 'RATE_LIMITED', '请求过多，请稍后再试');
    const id = p.split('/')[3]; const body = await readJson(req); const ticket = String(body.ticket || '');
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(ticket)) return error(req, res, 400, 'INVALID_TICKET', '查看凭据无效');
    const row = db.prepare('SELECT * FROM android_remote_sessions WHERE id=?').get(id);
    const active = row && row.status === 'approved' && new Date(row.expires_at).getTime() > Date.now() && row.viewer_used_at && safeEqual(row.viewer_hash || '', hmac(ticket));
    if (!active) return error(req, res, 404, 'VIEWER_EXPIRED', '远程协助已结束，请重新发起');
    return json(req, res, 200, { ok: true, roomName: row.room_name, url: LIVEKIT_URL, token: liveKitToken('viewer:' + row.requester_id, row.room_name, 'viewer', 900), tokenExpiresAt: new Date(Date.now() + 900 * 1000).toISOString(), expiresAt: row.expires_at });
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
    const viewOnly = body.viewOnly === true;
    const allowFiles = body.allowFiles === true && capabilities.includes('files') && !viewOnly;
    const initialMode = body.initialMode === 'files' && allowFiles ? 'files' : 'desktop';
    const groupId = await ensureMeshGroup(device);
    const sessionId = uid('rse'); const email = `archsession-${sessionId.slice(4)}@${SESSION_EMAIL_DOMAIN}`;
    const password = `ArchR!${crypto.randomBytes(24).toString('base64url')}9aA`;
    const ticket = crypto.randomBytes(32).toString('base64url');
    const created = new Date(); const handoffExpires = new Date(created.getTime() + REMOTE_HANDOFF_SECONDS * 1000);
    const expires = new Date(created.getTime() + REMOTE_SESSION_MINUTES * 60 * 1000);
    const sessionRow = { id: sessionId, mesh_user_id: `user//${email}`, expires_at: handoffExpires.toISOString(), closed_at: null };
    db.prepare(`INSERT INTO remote_sessions(id,user_id,device_id,mesh_user_id,mesh_group_id,handoff_hash,handoff_cipher,created_at,handoff_expires_at,expires_at,ip,user_agent)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(sessionId, auth.user.id, id, sessionRow.mesh_user_id, groupId, hmac(ticket), encryptText(JSON.stringify({ email, password })), now(), handoffExpires.toISOString(), handoffExpires.toISOString(), getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 300));
    try {
      await mesh.createTemporaryUser(email, password, groupId, { allowFiles, viewOnly });
      db.prepare('UPDATE remote_sessions SET expires_at=? WHERE id=? AND closed_at IS NULL').run(expires.toISOString(), sessionId);
    } catch (e) {
      try { await closeRemoteSession(sessionRow, 'mesh_create_failed'); } catch {}
      throw e;
    }
    audit(auth, req, 'remote.session_created', 'device', id, { sessionId, allowFiles, initialMode, viewOnly, expiresAt: expires.toISOString() });
    return json(req, res, 201, { ok: true, sessionId, url: remoteUrl(sessionId, ticket, initialMode), expiresAt: expires.toISOString(), handoffExpiresAt: handoffExpires.toISOString(), capabilities: remoteDesktopCapabilities(allowFiles, viewOnly) });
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
    const sharedDeviceCount = usbRelayBoundCount(record.id);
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
    const viewOnly = body.viewOnly === true;
    const allowFiles = body.allowFiles === true && capabilities.includes('files') && !viewOnly;
    const groupId = await ensureMeshGroup(record);
    const sessionId = uid('rse');
    const email = `archsession-${sessionId.slice(4)}@${SESSION_EMAIL_DOMAIN}`;
    const meshPassword = `ArchR!${crypto.randomBytes(24).toString('base64url')}9aA`;
    const ticket = crypto.randomBytes(32).toString('base64url');
    const created = new Date(); const handoffExpires = new Date(created.getTime() + REMOTE_HANDOFF_SECONDS * 1000);
    const expires = new Date(created.getTime() + REMOTE_SESSION_MINUTES * 60 * 1000);
    const consumed = db.prepare('UPDATE remote_assist_codes SET used_at=? WHERE id=? AND used_at IS NULL').run(now(), record.assist_id);
    if (!consumed.changes) return error(req, res, 409, 'ASSIST_ALREADY_USED', '该验证码已经使用，请让对方刷新');
    const sessionRow = { id: sessionId, mesh_user_id: `user//${email}`, expires_at: handoffExpires.toISOString(), closed_at: null };
    db.prepare(`INSERT INTO remote_sessions(id,user_id,device_id,mesh_user_id,mesh_group_id,handoff_hash,handoff_cipher,created_at,handoff_expires_at,expires_at,ip,user_agent)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(sessionId, auth.user.id, record.id, sessionRow.mesh_user_id, groupId,
      hmac(ticket), encryptText(JSON.stringify({ email, password: meshPassword })), now(), handoffExpires.toISOString(), handoffExpires.toISOString(), getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 300));
    try {
      await mesh.createTemporaryUser(email, meshPassword, groupId, { allowFiles, viewOnly });
      db.prepare('UPDATE remote_sessions SET expires_at=? WHERE id=? AND closed_at IS NULL').run(expires.toISOString(), sessionId);
    } catch (e) {
      try { await closeRemoteSession(sessionRow, 'mesh_create_failed'); } catch {}
      throw e;
    }
    audit(auth, req, 'remote_assist.connected', 'device', record.id, { sessionId, allowFiles, viewOnly, expiresAt: expires.toISOString() });
    return json(req, res, 201, { ok: true, sessionId, url: remoteUrl(sessionId, ticket), expiresAt: expires.toISOString(), handoffExpiresAt: handoffExpires.toISOString(), capabilities: remoteDesktopCapabilities(allowFiles, viewOnly) });
  }
  if (p.match(/^\/api\/remote-sessions\/[^/]+\/close$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    const sessionId = p.split('/')[3];
    const row = db.prepare(`SELECT rs.*,d.owner_id FROM remote_sessions rs JOIN devices d ON d.id=rs.device_id WHERE rs.id=?`).get(sessionId);
    if (!row) return error(req, res, 404, 'NOT_FOUND', '远程会话不存在');
    if (auth.user.role !== 'admin' && row.user_id !== auth.user.id && row.owner_id !== auth.user.id) return error(req, res, 403, 'FORBIDDEN', '无权关闭此远程会话');
    try { await closeRemoteSession(row, 'user_closed'); }
    catch (error) { return error(req, res, error.status || 503, error.code || 'REMOTE_REVOKE_FAILED', '远程会话正在收尾，请稍后重试'); }
    audit(auth, req, 'remote.session_closed', 'device', row.device_id, { sessionId });
    return json(req, res, 200, { ok: true });
  }
  if (p.match(/^\/api\/remote-sessions\/[^/]+\/extend$/) && method === 'POST') {
    const auth = requireAuth(req, res); if (!auth) return;
    const sessionId = p.split('/')[3];
    const row = db.prepare(`SELECT rs.*,d.owner_id FROM remote_sessions rs JOIN devices d ON d.id=rs.device_id WHERE rs.id=?`).get(sessionId);
    if (!row) return error(req, res, 404, 'NOT_FOUND', '远程会话不存在');
    if (row.closed_at || new Date(row.expires_at).getTime() <= Date.now()) return error(req, res, 410, 'SESSION_EXPIRED', '远程会话已结束，请重新发起');
    if (auth.user.role !== 'admin' && row.user_id !== auth.user.id && row.owner_id !== auth.user.id) return error(req, res, 403, 'FORBIDDEN', '无权续期此远程会话');
    const expires = new Date(Date.now() + REMOTE_SESSION_MINUTES * 60 * 1000);
    const expiresIso = expires.toISOString();
    const updated = db.prepare('UPDATE remote_sessions SET expires_at=? WHERE id=? AND closed_at IS NULL').run(expiresIso, sessionId);
    if (!updated.changes) return error(req, res, 410, 'SESSION_EXPIRED', '远程会话已结束，请重新发起');
    scheduleRemoteSession({ ...row, expires_at: expiresIso });
    return json(req, res, 200, { ok: true, expiresAt: expiresIso });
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
    if (status === 'disabled') {
      try { await revokeRealtimeAccessForUser(id); }
      catch (error) { return error(req, res, error.status || 503, error.code || 'USER_REVOKE_FAILED', '暂时无法撤销该用户的远程会话，账号状态未修改，请稍后重试'); }
    }
    db.prepare('UPDATE users SET status=?,role=?,updated_at=? WHERE id=?').run(status, role, now(), id);
    if (status === 'disabled') db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    audit(auth, req, 'admin.user_updated', 'user', id, { status, role });
    return json(req, res, 200, { ok: true, user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)) });
  }
  if (p.match(/^\/api\/admin\/users\/[^/]+\/reset-password$/) && method === 'POST') {
    const auth = requireAuth(req, res, true); if (!auth) return; const id = p.split('/')[3]; const target = db.prepare('SELECT * FROM users WHERE id=?').get(id);
    if (!target) return error(req, res, 404, 'NOT_FOUND', '用户不存在');
    let temporary; do { temporary = `Arch!${crypto.randomBytes(8).toString('hex')}A9`; } while (passwordProblem(temporary));
    try { await revokeRealtimeAccessForUser(id); }
    catch (error) { return error(req, res, error.status || 503, error.code || 'RESET_REVOKE_FAILED', '暂时无法撤销该用户的远程会话，密码未重置，请稍后重试'); }
    db.prepare('UPDATE users SET password_hash=?,force_password_change=1,updated_at=? WHERE id=?').run(hashPassword(temporary), now(), id); db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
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
  sweepRemoteSessions().catch((error) => console.error('remote.sweep_failed', error.code || ''));
}, 60_000); remoteSweep.unref();
setTimeout(() => { sweepExpiredSessions(); sweepRemoteSessions().catch(() => {}); }, 5_000).unref();
process.on('SIGTERM', () => server.close(() => { db.close(); process.exit(0); }));
process.on('SIGINT', () => server.close(() => { db.close(); process.exit(0); }));
