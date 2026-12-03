'use strict';
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const dataDir = process.env.ARCH_DATA_DIR || '/srv/arch-remote/console/data';
const db = new DatabaseSync(dataDir + '/arch-console.db');
db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
const uid = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
const now = () => new Date().toISOString();
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$8$1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}
const suffix = crypto.randomBytes(4).toString('hex');
const username = 'thread_' + suffix;
const password = 'ThreadTest!9aA2026';
const userId = uid('usr');
const createdAt = now();
db.prepare("INSERT INTO users(id,username,email,password_hash,role,status,force_password_change,created_at,updated_at) VALUES(?,?,?,?,'user','active',0,?,?)")
  .run(userId, username, null, hashPassword(password), createdAt, createdAt);
const base = process.env.ARCH_TEST_BASE || 'http://127.0.0.1:8090';
const local = base.startsWith('http://127.0.0.1');
const origin = local ? 'http://127.0.0.1:8090' : 'https://mlcia.cn:9443';
async function api(method, path, body, cookie, csrf) {
  const headers = { Origin: origin, 'Content-Type': 'application/json', Accept: 'application/json', 'X-Forwarded-Proto': 'https' };
  if (local) headers.Host = '127.0.0.1:8090';
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const text = await response.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { response, json, text };
}
async function agent(path, secret, method = 'GET', body) {
  const headers = { 'X-Forwarded-Proto': 'https', Authorization: 'Bearer ' + secret, Accept: 'application/json' };
  if (local) headers.Host = '127.0.0.1:8090';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { response, json, text };
}
function assert(value, message) { if (!value) throw new Error(message); }
(async () => {
  try {
    const login = await api('POST', '/api/auth/login', { identity: username, password, client: 'web' });
    assert(login.response.ok, 'login ' + login.text);
    const cookie = (login.response.headers.getSetCookie() || []).find((value) => value.startsWith('arch_session=')).split(';')[0];
    const csrf = login.json.csrfToken;
    const registration = await api('POST', '/api/devices/register', { name: 'Thread Actions Audit', hostname: 'THREAD-AUDIT', os: 'Windows 11', appVersion: 'audit', capabilities: ['heartbeat', 'pairing', 'codex'] }, cookie, csrf);
    assert(registration.response.ok, 'register ' + registration.text);
    const deviceId = registration.json.device.id;
    const secret = registration.json.deviceSecret;
    const created = await api('POST', `/api/devices/${deviceId}/chat/thread`, { title: 'Thread action audit' }, cookie, csrf);
    assert(created.response.ok, 'create ' + created.text);
    const threadId = created.json.thread.id;
    const pendingInit = await agent('/api/agent/codex/init/pending', secret);
    const initialization = (pendingInit.json.initializations || []).find((item) => item.threadId === threadId);
    assert(initialization && initialization.title === 'Thread action audit' && initialization.claimToken, 'initialization request missing ' + pendingInit.text);
    const duplicateInit = await agent('/api/agent/codex/init/pending', secret);
    assert(!(duplicateInit.json.initializations || []).some((item) => item.id === initialization.id), 'init lease duplicated');
    const initComplete = await agent(`/api/agent/codex/init/${initialization.id}/complete`, secret, 'POST', { errorCode: null, claimToken: initialization.claimToken });
    assert(initComplete.response.ok, 'initialization complete ' + initComplete.text);
    const codexThreadId = crypto.randomUUID();
    const bound = await agent('/api/agent/codex/bind', secret, 'POST', { threadId, codexThreadId, cwd: 'D:\\Codex\\ARCH远程' });
    assert(bound.response.ok, 'bind ' + bound.text);

    const archive = await api('POST', `/api/chat/threads/${threadId}/archive`, {}, cookie, csrf);
    assert(archive.response.ok && archive.json.archived === true && /^cta_/.test(archive.json.actionId || ''), 'archive ' + archive.text);
    let pending = await agent('/api/agent/codex/actions/pending', secret);
    let action = (pending.json.actions || []).find((item) => item.id === archive.json.actionId);
    assert(action && action.action === 'archive' && action.codexThreadId === codexThreadId, 'archive action missing ' + pending.text);
    const duplicateAction = await agent('/api/agent/codex/actions/pending', secret);
    assert(!(duplicateAction.json.actions || []).some((item) => item.id === action.id), 'action lease duplicated');
    let complete = await agent(`/api/agent/codex/actions/${action.id}/complete`, secret, 'POST', { errorCode: null, claimToken: action.claimToken });
    assert(complete.response.ok, 'archive complete ' + complete.text);

    const unarchive = await api('POST', `/api/chat/threads/${threadId}/unarchive`, {}, cookie, csrf);
    assert(unarchive.response.ok && unarchive.json.archived === false, 'unarchive ' + unarchive.text);
    pending = await agent('/api/agent/codex/actions/pending', secret);
    action = (pending.json.actions || []).find((item) => item.id === unarchive.json.actionId);
    assert(action && action.action === 'unarchive', 'unarchive action missing');
    complete = await agent(`/api/agent/codex/actions/${action.id}/complete`, secret, 'POST', { claimToken: action.claimToken });
    assert(complete.response.ok, 'unarchive complete ' + complete.text);

    const deleted = await api('DELETE', `/api/chat/threads/${threadId}`, undefined, cookie, csrf);
    assert(deleted.response.ok && deleted.json.deleted === true, 'delete ' + deleted.text);
    pending = await agent('/api/agent/codex/actions/pending', secret);
    action = (pending.json.actions || []).find((item) => item.id === deleted.json.actionId);
    assert(action && action.action === 'delete', 'delete action missing');
    complete = await agent(`/api/agent/codex/actions/${action.id}/complete`, secret, 'POST', { errorCode: null, claimToken: action.claimToken });
    assert(complete.response.ok, 'delete complete ' + complete.text);

    const afterDelete = await api('GET', `/api/chat/threads/${threadId}`, undefined, cookie, csrf);
    assert(afterDelete.response.status === 404, 'deleted thread remained visible');
    const sync = await agent('/api/agent/codex/sync', secret, 'POST', {
      projects: [],
      threads: [{ codexThreadId, projectId: null, projectName: null, title: 'Must stay deleted', preview: '', cwd: '', createdAt: 1, updatedAt: 2, archived: false }]
    });
    assert(sync.response.ok, 'sync ' + sync.text);
    assert(!(sync.json.bindings || []).some((item) => item.codexThreadId === codexThreadId), 'delete tombstone was ignored');
    const list = await api('GET', '/api/chat/threads', undefined, cookie, csrf);
    assert(list.response.ok && !(list.json.threads || []).some((item) => item.codexThreadId === codexThreadId), 'deleted thread reappeared after sync');
    console.log('thread-actions-e2e-ok', { threadId, archive: archive.json.actionId, unarchive: unarchive.json.actionId, delete: deleted.json.actionId });
    const cleanup = await api('DELETE', `/api/devices/${deviceId}`, undefined, cookie, csrf);
    assert(cleanup.response.ok, 'cleanup ' + cleanup.text);
  } finally {
    db.prepare('DELETE FROM users WHERE id=?').run(userId);
    db.close();
  }
})().catch((error) => { console.error(error.stack || error); process.exit(1); });
