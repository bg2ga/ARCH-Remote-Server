'use strict';

const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { readSecret } = require('./secrets');

const MESHCTRL = process.env.ARCH_MESHCTRL_BIN || '/srv/arch-remote/meshcentral/node_modules/meshcentral/meshctrl.js';
const MESH_URL = process.env.ARCH_MESHCTRL_URL || 'ws://127.0.0.1:8443';
const MESH_USER = readSecret('ARCH_MESHCTRL_USER');
const MESH_PASS = readSecret('ARCH_MESHCTRL_PASS');
const MESH_HTTP = process.env.ARCH_MESH_HTTP || 'http://127.0.0.1:8443';
const MESH_DOWNLOAD_URL = process.env.ARCH_MESH_DOWNLOAD_URL || process.env.ARCH_REMOTE_ORIGIN || 'wss://rd.mlcia.cn:9443';
const MESH_PUBLIC_HOST = process.env.ARCH_MESH_HOST || (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(MESH_HTTP) ? 'rd.mlcia.cn:9443' : new URL(MESH_HTTP).host);
const SESSION_EMAIL_DOMAIN = String(process.env.ARCH_SESSION_EMAIL_DOMAIN || new URL(process.env.ARCH_PUBLIC_ORIGIN || 'https://mlcia.cn').hostname).trim().toLowerCase();
function isSessionEmail(value) {
  const email = String(value || '').toLowerCase();
  const suffix = '@' + SESSION_EMAIL_DOMAIN;
  return email.endsWith(suffix) && /^archsession-[a-z0-9_-]{8,80}$/.test(email.slice(0, -suffix.length));
}
function isSessionUserId(value) { return String(value || '').startsWith('user//') && isSessionEmail(String(value).slice(7)); }
const MAX_OUTPUT = 2 * 1024 * 1024;

function assertConfig() {
  if (!/^wss?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(MESH_URL)) throw new Error('MeshCentral 管理地址必须指向本机');
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(MESH_HTTP)) throw new Error('MeshCentral HTTP 地址必须指向本机');
  if (!MESH_USER || !MESH_PASS) throw new Error('MeshCentral 服务账号未配置');
}

function validArg(value, name) {
  const text = String(value ?? '');
  if (!text || text.length > 512 || /[\r\n\0]/.test(text)) throw new Error(`${name} 不合法`);
  return text;
}

function runMesh(args, credentials = null, cwd = '/srv/arch-remote/meshcentral', meshUrl = MESH_URL) {
  assertConfig();
  const credential = credentials || { user: MESH_USER, pass: MESH_PASS };
  const safeArgs = args.map((value, index) => validArg(value, `参数 ${index + 1}`));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MESHCTRL, '--url', meshUrl, ...safeArgs], {
      cwd,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/tmp',
        NODE_ENV: 'production',
        MESHCTRL_URL: meshUrl,
        MESHCTRL_LOGINUSER: credential.user,
        MESHCTRL_LOGINPASS: credential.pass
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const append = (current, chunk) => (current + chunk.toString('utf8')).slice(0, MAX_OUTPUT);
    child.stdout.on('data', (chunk) => { stdout = append(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = append(stderr, chunk); });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(Object.assign(new Error('远程管理服务响应超时'), { code: 'MESH_TIMEOUT' }));
    }, 15000);
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(Object.assign(new Error('远程管理服务不可用'), { code: 'MESH_UNAVAILABLE', cause: error }));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const output = `${stdout}\n${stderr}`.trim();
      if ((code !== 0 && !/Downloaded\s+\d+\s+byte/i.test(output)) || /invalid login|unable to connect|permission denied|access denied|invalid password|does not exist/i.test(output)) {
        reject(Object.assign(new Error('远程管理操作失败：' + output.slice(0, 300)), { code: 'MESH_OPERATION_FAILED' }));
        return;
      }
      resolve(output);
    });
  });
}

async function createDeviceGroup(deviceId) {
  const suffix = String(deviceId).replace(/[^A-Za-z0-9_-]/g, '').slice(-40);
  if (!suffix) throw new Error('设备标识无效');
  const name = `ARCH_${suffix}`;
  const output = await runMesh(['AddDeviceGroup', '--name', name, '--desc', 'ARCH Remote managed device']);
  const match = output.match(/(?:^|\s)(mesh\/\/\S+)/);
  if (!match) throw Object.assign(new Error('未能创建远程设备组'), { code: 'MESH_GROUP_FAILED' });
  return { id: match[1], name };
}

async function removeDeviceGroup(groupId) {
  if (!/^mesh\/\//.test(String(groupId || ''))) return false;
  await runMesh(['RemoveDeviceGroup', '--id', groupId]);
  return true;
}

async function createTemporaryUser(email, password, groupId, options = {}) {
  if (!isSessionEmail(email)) throw new Error('临时远程账号格式无效');
  if (!password || password.length < 20 || password.length > 128) throw new Error('临时远程凭据强度不足');
  if (!/^mesh\/\//.test(String(groupId || ''))) throw new Error('远程设备组无效');
  await runMesh(['AddUser', '--user', email, '--pass', password, '--email', email, '--rights', 'nonewgroups,notools']);
  try {
    const rights = ['AddUserToDeviceGroup', '--id', groupId, '--userid', `user//${email}`, '--remotecontrol', '--noterminal', '--noregistry', '--nosoftware', '--noamt'];
    if (!options.allowFiles) rights.push('--nofiles');
    if (options.viewOnly) rights.push('--desktopviewonly');
    await runMesh(rights);
    return { userId: `user//${email}` };
  } catch (error) {
    await removeTemporaryUser(`user//${email}`).catch(() => {});
    throw error;
  }
}

async function removeTemporaryUser(userId) {
  if (!isSessionUserId(userId)) return false;
  try {
    await runMesh(['RemoveUser', '--userid', userId]);
    return true;
  } catch (error) {
    // Removing a user that no longer exists is the desired end state and safe to retry.
    if (/does not exist|not found|unknown user/i.test(String(error?.message || ''))) return true;
    throw error;
  }
}

async function loginToMeshCentral(email, password, clientIp = null) {
  if (!isSessionEmail(email)) throw new Error('临时远程账号格式无效');
  const body = new URLSearchParams({ username: email, password });
  const response = await fetch(`${MESH_HTTP}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'ARCH-Remote-Control/2.1', 'x-forwarded-proto': 'https', ...(clientIp && net.isIP(clientIp) ? { 'x-forwarded-for': clientIp } : {}) },
    body: body.toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw Object.assign(new Error('远程桌面授权失败'), { code: 'REMOTE_LOGIN_FAILED' });
  const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  const cookies = setCookies.filter((value) => /^xid(?:\.sig)?=/i.test(value));
  const xid = cookies.find((value) => /^xid=/i.test(value));
  if (!xid) throw Object.assign(new Error('远程桌面授权失败'), { code: 'REMOTE_LOGIN_REJECTED' });
  try {
    const raw = decodeURIComponent(xid.split(';', 1)[0].slice(4));
    const payload = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
    if (payload.userid !== `user//${email}`) throw new Error('unexpected user');
  } catch {
    throw Object.assign(new Error('远程桌面授权校验失败'), { code: 'REMOTE_LOGIN_INVALID' });
  }
  return cookies.map((value) => {
    const pair = value.split(';', 1)[0];
    return `${pair}; Path=/; HttpOnly; Secure; SameSite=Strict`;
  });
}


async function loginService() {
  const body = new URLSearchParams({ username: MESH_USER, password: MESH_PASS });
  const response = await fetch(MESH_HTTP + '/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'ARCH-Remote-Control/2.1' }, body: body.toString(), redirect: 'manual', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Object.assign(new Error('远程管理服务认证失败'), { code: 'MESH_SERVICE_LOGIN_FAILED' });
  const cookies = (response.headers.getSetCookie ? response.headers.getSetCookie() : []).filter((value) => /^xid(?:\.sig)?=/i.test(value));
  if (!cookies.some((value) => /^xid=/i.test(value))) throw Object.assign(new Error('远程管理服务认证失败'), { code: 'MESH_SERVICE_LOGIN_REJECTED' });
  return cookies.map((value) => value.split(';', 1)[0]);
}
async function listGroupDevices(groupId) {
  const group = String(groupId || '');
  if (!/^mesh\/\//.test(group)) throw new Error('远程设备组无效');
  const output = await runMesh(['ListDevices', '--json']);
  let rows;
  try { rows = JSON.parse(output.slice(output.indexOf('['), output.lastIndexOf(']') + 1)); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const meshId = group.slice('mesh//'.length);
  return rows
    .filter((row) => {
      const rowMesh = String(row.meshid || row.meshId || row.mesh || '');
      return rowMesh === group || rowMesh === meshId || rowMesh === 'mesh//' + meshId;
    })
    .map((row) => ({ nodeId: row.nodeid || row._id || row.id || row.nodeId }))
    .filter((row) => typeof row.nodeId === 'string' && /^node\//.test(row.nodeId));
}
async function downloadWindowsAgent(groupId) {
  if (!/^mesh\/\//.test(String(groupId || ''))) throw new Error('远程设备组无效');
  const cookies = await loginService();
  const meshId = String(groupId).replace(/^mesh\/\//, '');
  const url = MESH_HTTP + '/meshagents?id=4&meshid=' + encodeURIComponent(meshId) + '&installflags=0';
  const response = await fetch(url, {
    headers: {
      cookie: cookies.join('; '),
      host: MESH_PUBLIC_HOST,
      'x-forwarded-proto': 'https',
      'user-agent': 'ARCH-Remote-Control/2.1'
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw Object.assign(new Error('远程安装包下载失败'), { code: 'MESH_AGENT_DOWNLOAD_FAILED' });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 1024 || bytes.length > 32 * 1024 * 1024) throw Object.assign(new Error('远程安装包大小异常'), { code: 'MESH_AGENT_INVALID' });
  return bytes;
}

async function probe() {
  const output = await runMesh(['ServerInfo']);
  return { ok: true, version: (output.match(/name:\s*(.+)/) || [])[1]?.trim() || '' };
}

module.exports = { createDeviceGroup, removeDeviceGroup, createTemporaryUser, removeTemporaryUser, loginToMeshCentral, listGroupDevices, downloadWindowsAgent, probe };
