'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => resolve(port)); });
  });
}

function waitForOutput(child, pattern, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { cleanup(); reject(new Error('server startup timeout: ' + output.slice(-500))); }, timeoutMs);
    function onData(chunk) { output += chunk.toString('utf8'); if (pattern.test(output)) { cleanup(); resolve(output); } }
    function onExit(code) { cleanup(); reject(new Error(`server exited early (${code}): ${output.slice(-500)}`)); }
    function cleanup() { clearTimeout(timer); child.stdout.off('data', onData); child.stderr.off('data', onData); child.off('exit', onExit); }
    child.stdout.on('data', onData); child.stderr.on('data', onData); child.once('exit', onExit);
  });
}

test('server starts pure-remote, reports 2.4.81 and removes legacy chat schema with backup', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-console-e2e-'));
  const port = await freePort();
  const dbPath = path.join(root, 'arch-console.db');
  const seed = new DatabaseSync(dbPath);
  seed.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE chat_threads (id TEXT PRIMARY KEY, body TEXT); INSERT INTO chat_threads VALUES ('legacy','kept');");
  seed.close();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      ARCH_DATA_DIR: root,
      ARCH_HOST: '127.0.0.1',
      ARCH_PORT: String(port),
      ARCH_PUBLIC_ORIGIN: 'https://mlcia.cn:9443',
      ARCH_REMOTE_ORIGIN: 'https://rd.mlcia.cn:9443',
      ARCH_LIVEKIT_URL: 'wss://mlcia.cn:9443/livekit',
      ARCH_LIVEKIT_API_KEY: 'test-key',
      ARCH_LIVEKIT_API_SECRET: 'test-livekit-secret',
      ARCH_USB_TICKET_SECRET: 'test-usb-secret',
      ARCH_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
      ARCH_MESHCTRL_USER: 'test-mesh-user',
      ARCH_MESHCTRL_PASS: 'test-mesh-pass',
      ARCH_ACCESS_LOG: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    await waitForOutput(child, /ARCH远程控制台 listening/);
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
    const payload = await health.json();
    assert.equal(payload.version, '2.4.81');
    const chat = await fetch(`http://127.0.0.1:${port}/api/chat/sessions`);
    assert.equal(chat.status, 404);
    const codex = await fetch(`http://127.0.0.1:${port}/api/agent/codex/status`);
    assert.equal(codex.status, 404);
    const backups = fs.readdirSync(path.join(root, 'backups')).filter(name => /^arch-console-pre-ai-removal-.*\.db$/.test(name));
    assert.equal(backups.length, 1);
    const check = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(check.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='chat_threads'").get().count, 0);
    check.close();
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); setTimeout(resolve, 1500); });
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { }
  }
});

test('remote route hardening markers remain in source', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(source.includes('/extend'));
  assert.ok(source.includes('/viewer-refresh'));
  assert.ok(source.includes('/token$'));
  assert.ok(source.includes('allowFiles: body.allowFiles === true && !viewOnly'));
  assert.ok(source.includes("if (remoteSweepInFlight) return;"));
});