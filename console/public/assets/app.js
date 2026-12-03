'use strict';

const state = { user: null, csrf: null, devices: [], view: 'overview', portalName: 'ARCH远程', registrationMode: 'open' };
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const attr = (value) => esc(value).replace(/`/g, '&#96;');
const ICONS = {
  overview:'<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  devices:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  chat:'<svg viewBox="0 0 24 24"><path d="M21 11.5a8.4 8.4 0 01-9 8.4 9 9 0 01-3.3-.6L3 21l1.7-5.1A8.4 8.4 0 1121 11.5z"/><path d="M8 11h8M8 14h5"/></svg>',
  users:'<svg viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/></svg>',
  audit:'<svg viewBox="0 0 24 24"><path d="M9 3H5a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2V5a2 2 0 00-2-2h-4"/><rect x="9" y="2" width="6" height="4" rx="1"/><path d="M8 12h8M8 16h5"/></svg>',
  settings:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.34 1.88l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 00-1.88-.34 1.7 1.7 0 00-1.03 1.56V21h-4v-.09A1.7 1.7 0 009 19.37a1.7 1.7 0 00-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 004.63 15a1.7 1.7 0 00-1.56-1.03H3v-4h.09A1.7 1.7 0 004.63 9a1.7 1.7 0 00-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 009 4.63a1.7 1.7 0 001.03-1.56V3h4v.09A1.7 1.7 0 0015 4.63a1.7 1.7 0 001.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0019.37 9a1.7 1.7 0 001.56 1.03H21v4h-.09A1.7 1.7 0 0019.4 15z"/></svg>',
  account:'<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/></svg>',
  search:'<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
  plus:'<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  refresh:'<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 10-2.34 5.66M20 4v7h-7"/></svg>',
  shield:'<svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.6-2.9 8.4-7 10-4.1-1.6-7-5.4-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>',
  device:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  lock:'<svg viewBox="0 0 24 24"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 018 0v3"/></svg>',
  close:'<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  more:'<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>',
  ok:'<svg viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg>',
  warning:'<svg viewBox="0 0 24 24"><path d="M12 3L2.7 20h18.6L12 3z"/><path d="M12 9v4M12 17h.01"/></svg>',
  copy:'<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H3V3h12v2"/></svg>',
  monitor:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  phone:'<svg viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/></svg>'
};

async function api(path, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  if (state.csrf && !['GET','HEAD'].includes(options.method || 'GET')) headers['X-CSRF-Token'] = state.csrf;
  const response = await fetch(path, { credentials: 'same-origin', ...options, headers });
  let payload = null;
  try { payload = await response.json(); } catch {}
  if (!response.ok) {
    const err = new Error(payload?.error?.message || '操作失败，请稍后再试');
    err.code = payload?.error?.code; err.status = response.status; err.payload = payload;
    if (response.status === 401 && !path.includes('/auth/login')) showAuth();
    throw err;
  }
  return payload;
}
function toast(message, type = 'success') {
  const root = $('#toast-root'); const el = document.createElement('div'); el.className = `toast ${type}`;
  el.innerHTML = `${type === 'success' ? ICONS.ok : type === 'warning' ? ICONS.warning : ICONS.warning}<span>${esc(message)}</span>`;
  root.appendChild(el); setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(5px)'; setTimeout(() => el.remove(), 180); }, 3800);
}
function setError(id, message) { const el = document.getElementById(id); if (el) el.textContent = message || ''; }
function formatTime(value) {
  if (!value) return '暂无记录';
  const d = new Date(value); if (Number.isNaN(d.getTime())) return '暂无记录';
  return new Intl.DateTimeFormat('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' }).format(d);
}
function relativeTime(value) {
  if (!value) return '从未上线';
  const sec = Math.floor((Date.now() - new Date(value).getTime()) / 1000);
  if (sec < 10) return '刚刚'; if (sec < 60) return `${sec} 秒前`; if (sec < 3600) return `${Math.floor(sec/60)} 分钟前`;
  if (sec < 86400) return `${Math.floor(sec/3600)} 小时前`; if (sec < 604800) return `${Math.floor(sec/86400)} 天前`; return formatTime(value);
}
function speed(kbps) { if (!Number.isFinite(kbps) || kbps < 0) return '待上报'; return kbps >= 1000 ? `${(kbps/1000).toFixed(1)} Mbps` : `${kbps} Kbps`; }
function latency(ms) { return Number.isFinite(ms) ? `${ms} ms` : '待上报'; }
function statusLabel(status) { return status === 'online' ? '在线' : status === 'pending' ? '待连接' : '离线'; }
function showAuth() {
  closeSidebar(false);
  state.user = null; state.csrf = null; $('#boot').hidden = true; $('#app').hidden = true; $('#auth').hidden = false; $('#login-view').hidden = false; $('#register-view').hidden = true;
}
function showApp() {
  $('#boot').hidden = true; $('#auth').hidden = true; $('#app').hidden = false;
  $('#account-name').textContent = state.user.username; $('#account-role').textContent = state.user.role === 'admin' ? '管理员' : '用户';
  $('#account-avatar').textContent = state.user.username.slice(0,1).toUpperCase(); renderNav();
  if (state.user.forcePasswordChange) { toast('请先修改临时密码','warning'); navigate('account'); }
  else navigate(location.hash.replace('#','') || 'overview');
}
function renderNav() {
  const items = [
    ['overview', '概览', ICONS.overview],
    ['devices', '设备', ICONS.devices],
    ['chats', '会话', ICONS.chat],
    ['account', '账号安全', ICONS.account]
  ];
  const navButton = ([id, label, icon]) => `<button type="button" class="nav-item ${state.view === id ? 'active' : ''}" data-nav="${id}" ${state.view === id ? 'aria-current="page"' : ''}>${icon}<span>${label}</span></button>`;
  let html = `<span class="nav-section">工作区</span>`;
  html += items.map(navButton).join('');
  if (state.user.role === 'admin') {
    html += `<span class="nav-section">管理</span>`;
    html += [['users', '用户管理', ICONS.users], ['audit', '审计记录', ICONS.audit], ['settings', '系统设置', ICONS.settings]].map(navButton).join('');
  }
  $('#main-nav').innerHTML = html;
}
async function navigate(view) {
  if (!state.user) return;
  const adminOnly = ['users', 'audit', 'settings'];
  if (adminOnly.includes(view) && state.user.role !== 'admin') view = 'overview';
  state.view = view;
  location.hash = view;
  renderNav();
  closeSidebar(false);
  const root = $('#view');
  root.setAttribute('aria-busy', 'true');
  root.innerHTML = `<div class="skeleton" style="height:30px;width:180px"></div><div class="loading-list" style="margin-top:28px"><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div></div>`;
  try {
    if (view === 'overview') await renderOverview();
    else if (view === 'devices') await renderDevices();
    else if (view === 'chats') await renderChats();
    else if (view === 'account') await renderAccount();
    else if (view === 'users') await renderUsers();
    else if (view === 'audit') await renderAudit();
    else if (view === 'settings') await renderSettings();
    else await renderOverview();
  } catch (err) {
    root.innerHTML = errorState('无法加载页面', err.message, '重试', 'retry-view', ICONS.warning);
    toast(err.message, 'error');
  } finally {
    root.setAttribute('aria-busy', 'false');
    root.focus({ preventScroll: true });
  }
}
function emptyState(title, body, actionLabel = '', action = '', icon = ICONS.device) {
  return `<div class="empty-state"><div class="empty-icon">${icon}</div><h3>${esc(title)}</h3><p>${esc(body)}</p>${actionLabel ? `<button type="button" class="button secondary" data-action="${attr(action)}">${esc(actionLabel)}</button>` : ''}</div>`;
}
function loadingState(message = '正在加载…') {
  return `<div class="state-panel" role="status" aria-live="polite"><span class="state-spinner" aria-hidden="true"></span><p>${esc(message)}</p></div>`;
}
function errorState(title, body, actionLabel = '重试', action = 'retry-view', icon = ICONS.warning) {
  return `<div class="state-panel state-error" role="alert"><div class="empty-icon">${icon}</div><h3>${esc(title)}</h3><p>${esc(body)}</p>${actionLabel ? `<div class="state-actions"><button type="button" class="button secondary" data-action="${attr(action)}">${esc(actionLabel)}</button></div>` : ''}</div>`;
}
function compactEmpty(title, body) {
  return `<div class="inline-empty"><strong>${esc(title)}</strong><span>${esc(body)}</span></div>`;
}
function maskIp(value) {
  if (!value) return '—';
  const raw = String(value);
  if (raw.includes(':')) return raw.split(':').slice(0, 2).join(':') + ':…';
  const parts = raw.split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.xxx.xxx` : '来源网络已隐藏';
}
async function renderOverview() {
  const [deviceData, sessionData] = await Promise.all([api('/api/devices'), api('/api/me/sessions')]);
  state.devices = deviceData.devices || [];
  const online = state.devices.filter(d => d.status === 'online').length;
  const recent = state.devices.slice(0, 4);
  let adminStats = null;
  if (state.user.role === 'admin') adminStats = (await api('/api/admin/overview')).stats;
  const stat = (label, value, meta, icon) => `<article class="stat-card"><div class="stat-label">${icon}<span>${esc(label)}</span></div><div class="stat-value">${esc(value)}</div><div class="stat-meta">${esc(meta)}</div></article>`;
  const sessionMarkup = sessionData.sessions.length ? sessionData.sessions.slice(0, 3).map(sessionRow).join('') : compactEmpty('暂无登录记录', '当前浏览器是唯一活动会话。');
  $('#view').innerHTML = `
    <div class="page-head"><div><h1 class="page-title">${greeting()}，${esc(state.user.username)}</h1><p class="page-subtitle">查看设备、连接与账号安全状态。</p></div><div class="page-actions"><button type="button" class="button secondary" data-action="refresh-view">${ICONS.refresh}<span>刷新</span></button><button type="button" class="button primary" data-action="add-device">${ICONS.plus}<span>添加设备</span></button></div></div>
    <div class="stats-grid">
      ${stat('账号设备', state.devices.length, state.devices.length ? '已添加到此账号' : '等待第一台设备', ICONS.devices)}
      ${stat('当前在线', online, online ? '最近有连接' : '暂无在线设备', ICONS.shield)}
      ${stat('登录会话', sessionData.sessions.length, '含当前浏览器与客户端', ICONS.account)}
      ${adminStats ? stat('注册用户', adminStats.users, `${adminStats.failed} 次登录失败 / 24 小时`, ICONS.users) : stat('账号角色', state.user.role === 'admin' ? '管理员' : '普通用户', '当前账号权限', ICONS.lock)}
    </div>
    <div class="content-grid">
      <section class="panel"><div class="panel-head"><div><div class="panel-title">设备</div><div class="panel-sub">管理设备名称、配对码与访问权限</div></div><button type="button" class="text-button" data-nav="devices">查看全部</button></div><div class="panel-body">${recent.length ? `<div class="quick-list">${recent.map(quickDevice).join('')}</div>` : emptyState('还没有设备', '在 Windows 客户端登录同一账号，设备会自动出现在这里；也可以输入一次性配对码添加。', '添加设备', 'add-device', ICONS.devices)}</div></section>
      <section class="panel"><div class="panel-head"><div><div class="panel-title">安全状态</div><div class="panel-sub">账号与登录摘要</div></div></div><div class="panel-body"><div class="security-note">${ICONS.shield}<span>密码采用安全哈希保存；敏感操作会记录在审计日志中。</span></div><div class="session-list" style="margin-top:12px">${sessionMarkup}</div><button type="button" class="button secondary" style="margin-top:14px;width:100%" data-nav="account">管理登录会话</button></div></section>
    </div>`;
  bindDynamic();
}
function greeting(){ const h=new Date().getHours(); return h<6?'夜深了':h<12?'早上好':h<18?'下午好':'晚上好'; }
function quickDevice(d) {
  return `<button type="button" class="quick-item" data-device="${attr(d.id)}"><div class="device-icon">${d.os?.toLowerCase().includes('android') ? ICONS.phone : ICONS.monitor}</div><div class="quick-info"><strong>${esc(d.name || '未命名设备')}</strong><span>${esc(d.hostname || d.os || '未命名设备')} · ${relativeTime(d.lastSeen)}</span></div><span class="status ${attr(d.status)}">${statusLabel(d.status)}</span></button>`;
}
function sessionRow(s) {
  return `<div class="session-item"><div class="session-icon">${s.client === 'agent' ? ICONS.monitor : ICONS.shield}</div><div class="session-info"><strong>${s.current ? '当前会话' : s.client === 'agent' ? 'Windows 客户端' : 'Web 浏览器'}</strong><span>${maskIp(s.ip)} · ${relativeTime(s.lastSeen)}</span></div>${s.current ? '<span class="badge">当前</span>' : `<button type="button" class="text-button" data-revoke-session="${attr(s.id)}">退出</button>`}</div>`;
}
async function renderDevices() {
  $('#view').innerHTML = `<div class="page-head"><div><h1 class="page-title">设备</h1><p class="page-subtitle">管理设备、连接状态和访问权限。</p></div><div class="page-actions"><button type="button" class="button secondary" data-action="refresh-devices">${ICONS.refresh}<span>刷新</span></button><button type="button" class="button primary" data-action="add-device">${ICONS.plus}<span>添加设备</span></button></div></div>
    <div class="toolbar"><label class="search-field">${ICONS.search}<input id="device-search" placeholder="搜索设备名称或主机名" autocomplete="off" aria-label="搜索设备"></label></div>
    <div id="device-results">${loadingState('正在读取设备…')}</div>`;
  bindDynamic();
  await loadDeviceResults('');
  const input = $('#device-search');
  let timer;
  input?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => loadDeviceResults(input.value.trim()), 250);
  });
}
let deviceResultSeq = 0;
async function loadDeviceResults(query = '') {
  const results = $('#device-results');
  if (!results) return;
  const seq = ++deviceResultSeq;
  results.innerHTML = loadingState(query ? '正在搜索设备…' : '正在读取设备…');
  try {
    const data = await api(`/api/devices?q=${encodeURIComponent(query)}`);
    if (seq !== deviceResultSeq || !$('#device-results')) return;
    state.devices = data.devices || [];
    results.innerHTML = deviceGrid(state.devices, query);
  } catch (err) {
    if (seq !== deviceResultSeq || !$('#device-results')) return;
    results.innerHTML = errorState('无法加载设备', err.message, '重新加载', 'retry-device-results', ICONS.devices);
  }
}
function deviceGrid(devices, query = '') {
  if (devices.length) return `<div class="device-grid">${devices.map(deviceCard).join('')}</div>`;
  const title = query ? '没有匹配设备' : '还没有设备';
  const body = query ? '换一个关键词，或清除搜索后查看全部设备。' : '在 Windows 客户端登录同一账号，设备会自动登记；也可以输入 8 位配对码添加。';
  return emptyState(title, body, query ? '' : '添加设备', query ? '' : 'add-device', ICONS.devices);
}
function deviceCard(d) {
  return `<article class="device-card" data-device="${attr(d.id)}"><div class="device-top"><div class="device-icon">${d.os?.toLowerCase().includes('android') ? ICONS.phone : ICONS.monitor}</div><div class="device-identity"><strong class="device-name">${esc(d.name || '未命名设备')}</strong><div class="device-meta">${esc(d.hostname || '主机名待上报')} · ${esc(d.os || '系统待上报')}</div></div><span class="status ${attr(d.status)}">${statusLabel(d.status)}</span></div><div class="device-stats"><div class="device-stat"><span>延迟</span><strong>${latency(d.latencyMs)}</strong></div><div class="device-stat"><span>上行</span><strong>${speed(d.uploadKbps)}</strong></div><div class="device-stat"><span>下行</span><strong>${speed(d.downloadKbps)}</strong></div></div><div class="device-actions"><div class="capabilities">${(d.capabilities || []).slice(0, 3).map(c => `<span class="capability">${esc(capabilityLabel(c))}</span>`).join('')}</div><button type="button" class="card-link" data-device="${attr(d.id)}">管理设备</button></div></article>`;
}
function capabilityLabel(c) {
  return { desktop: '桌面', chat: '对话', files: '文件', audio: '声音', terminal: '终端', pairing: '配对' }[c] || '其他能力';
}
async function renderAccount() {
  const sessionData = await api('/api/me/sessions');
  const sessions = sessionData.sessions || [];
  const sessionMarkup = sessions.length ? sessions.map(sessionRow).join('') : compactEmpty('暂无其他登录会话', '当前浏览器是唯一活动会话。');
  $('#view').innerHTML = `<div class="page-head"><div><h1 class="page-title">账号安全</h1><p class="page-subtitle">统一管理 Web、Windows 和 Android 的登录凭据。</p></div></div><section class="panel"><div class="panel-head"><div><div class="panel-title">修改密码</div><div class="panel-sub">修改后其他登录会话会自动退出</div></div></div><div class="panel-body"><form id="password-form" class="form-stack"><label><span>当前密码</span><input name="currentPassword" type="password" autocomplete="current-password" required></label><label><span>新密码</span><input name="newPassword" type="password" autocomplete="new-password" placeholder="至少 8 位" required></label><label><span>再次输入新密码</span><input name="confirmPassword" type="password" autocomplete="new-password" required></label><p class="field-help">修改成功后，本浏览器之外的 Windows/Android 会话需要重新登录。</p><p id="password-error" class="form-error" role="alert"></p><button type="submit" class="button primary">${ICONS.lock}<span>更新密码</span></button></form></div></section><section class="panel" style="margin-top:18px"><div class="panel-head"><div><div class="panel-title">登录会话</div><div class="panel-sub">发现陌生会话时立即退出</div></div></div><div class="panel-body"><div class="session-list">${sessionMarkup}</div></div></section>`;
  bindDynamic();
  $('#password-form').addEventListener('submit', changePassword);
}
async function changePassword(event){event.preventDefault();const f=new FormData(event.currentTarget);if(f.get('newPassword')!==f.get('confirmPassword'))return setError('password-error','两次输入的新密码不一致');event.currentTarget.querySelector('button[type=submit]').disabled=true;try{const result=await api('/api/me/password',{method:'POST',body:JSON.stringify({currentPassword:f.get('currentPassword'),newPassword:f.get('newPassword')})});toast(result.message||'密码已修改');event.currentTarget.reset();}catch(e){setError('password-error',e.message)}finally{event.currentTarget.querySelector('button[type=submit]').disabled=false}}

async function renderUsers() {
  const ud = await api('/api/admin/users?q=');
  $('#view').innerHTML = `<div class="page-head"><div><h1 class="page-title">用户管理</h1><p class="page-subtitle">管理账号、角色和状态。</p></div></div><div class="toolbar"><label class="search-field">${ICONS.search}<input id="user-search" placeholder="搜索用户名或邮箱" autocomplete="off" aria-label="搜索用户"></label></div><div id="user-results">${userTable(ud.users || [], '')}</div>`;
  bindDynamic();
  const q = $('#user-search');
  let timer;
  q?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => loadUserResults(q.value.trim()), 250);
  });
}
let userResultSeq = 0;
async function loadUserResults(query = '') {
  const results = $('#user-results');
  if (!results) return;
  const seq = ++userResultSeq;
  results.innerHTML = loadingState(query ? '正在搜索用户…' : '正在读取用户…');
  try {
    const data = await api(`/api/admin/users?q=${encodeURIComponent(query)}`);
    if (seq !== userResultSeq || !$('#user-results')) return;
    results.innerHTML = userTable(data.users || [], query);
  } catch (err) {
    if (seq !== userResultSeq || !$('#user-results')) return;
    results.innerHTML = errorState('无法加载用户', err.message, '重新加载', 'retry-user-results', ICONS.users);
  }
}
function userTable(users, query = '') {
  const empty = query ? '没有匹配用户' : '还没有用户';
  return `<div class="table-wrap"><table><thead><tr><th>用户</th><th>角色</th><th>状态</th><th>创建时间</th><th style="text-align:right">操作</th></tr></thead><tbody>${users.map(userTableRow).join('') || `<tr><td colspan="5">${empty}</td></tr>`}</tbody></table></div>`;
}
function userTableRow(u) {
  return `<tr><td><div class="cell-main">${esc(u.username)}</div><div class="cell-sub">${esc(u.email || '未填写邮箱')}</div></td><td><span class="badge ${u.role === 'admin' ? 'admin' : ''}">${u.role === 'admin' ? '管理员' : '用户'}</span></td><td><span class="badge ${u.status === 'disabled' ? 'disabled' : ''}">${u.status === 'active' ? '正常' : '已禁用'}</span></td><td>${formatTime(u.createdAt)}</td><td><div class="table-actions"><button type="button" class="button secondary small" data-reset-user="${attr(u.id)}" data-username="${attr(u.username)}">重置密码</button><button type="button" class="button secondary small" data-toggle-user="${attr(u.id)}" data-status="${attr(u.status)}" data-role="${attr(u.role)}">${u.status === 'active' ? '禁用' : '启用'}</button><button type="button" class="button secondary small" data-toggle-role="${attr(u.id)}" data-status="${attr(u.status)}" data-role="${attr(u.role)}">${u.role === 'admin' ? '设为用户' : '设为管理员'}</button></div></td></tr>`;
}
async function renderChats() {
  $('#view').innerHTML = `<div class="page-head"><div><h1 class="page-title">AI 对话</h1><p class="page-subtitle">查看与授权设备的 AI 工作台对话记录。</p></div></div><div id="chat-results">${loadingState('正在读取 AI 对话…')}</div>`;
  bindDynamic();
  const results = $('#chat-results');
  try {
    const data = await api('/api/chat/threads');
    const sessions = Array.isArray(data?.sessions) ? data.sessions : Array.isArray(data?.threads) ? data.threads : [];
    if (!results) return;
    results.innerHTML = sessions.length ? `<div class="chat-list">${sessions.map(chatSessionRow).join('')}</div>` : emptyState('还没有 AI 对话', '从设备详情开始对话后，会话会显示在这里。', '查看设备', 'go-devices', ICONS.chat);
  } catch (err) {
    if (!results) return;
    if (err.status === 404) {
      results.innerHTML = `<div class="state-panel"><div class="empty-icon">${ICONS.chat}</div><h3>会话服务正在接入</h3><p>设备与远程访问已经可用；服务端会话接口接入后，这里会显示对话记录。</p><div class="state-actions"><button type="button" class="button secondary" data-nav="devices">查看设备</button><button type="button" class="button primary" data-action="retry-chats">重新检查</button></div></div>`;
      return;
    }
    results.innerHTML = errorState('会话暂时无法加载', err.message, '重新加载', 'retry-chats', ICONS.chat);
  }
}
function chatSessionRow(s) {
  const title = s.title || s.name || '未命名会话';
  const device = typeof s.device === 'string' ? s.device : (s.device?.name || s.deviceName || '未绑定设备');
  const preview = s.preview || s.lastMessage || '暂无消息';
  const time = s.updatedAt || s.lastMessageAt || s.createdAt;
  const unread = Number(s.unreadCount || 0);
  return `<button type="button" class="chat-item" data-chat="${attr(s.id || '')}"><div class="chat-icon">${ICONS.chat}</div><div class="chat-info"><strong>${esc(title)}</strong><span>${esc(device)} · ${time ? relativeTime(time) : '暂无消息'}</span><p>${esc(preview)}</p></div>${unread > 0 ? `<span class="badge">${unread > 99 ? '99+' : unread}</span>` : ''}</button>`;
}

async function openWebChat(threadId) {
  if (!threadId) return;
  if (chatPollTimer) { clearInterval(chatPollTimer); chatPollTimer = null; }
  activeWebChat = threadId;
  const data = await api('/api/chat/threads/' + encodeURIComponent(threadId) + '?after=0');
  const thread = data.thread || {};
  let after = Number(data.nextAfter || 0);
  $('#view').innerHTML = '<div class="page-head"><div><h1 class="page-title">' + esc(thread.title || 'AI 对话') + '</h1><p class="page-subtitle">' + esc(thread.deviceName || '授权设备') + ' · 消息只通过安全连接传输</p></div><div class="page-actions"><button type="button" class="button secondary" data-nav="chats">返回会话</button></div></div><section class="panel"><div class="panel-body"><div id="web-chat-messages" class="web-chat-messages"></div><form id="web-chat-form" class="web-chat-compose"><textarea id="web-chat-input" maxlength="20000" rows="2" placeholder="输入消息"></textarea><button type="submit" class="button primary">发送</button></form><p id="web-chat-status" class="field-help" role="status"></p></div></section>';
  appendWebChatEvents(data.events || []);
  bindWebChatForm(threadId);
  chatPollTimer = setInterval(async () => {
    if (!activeWebChat || !$('#web-chat-messages')) return;
    try {
      const next = await api('/api/chat/threads/' + encodeURIComponent(threadId) + '?after=' + encodeURIComponent(after));
      appendWebChatEvents(next.events || []);
      after = Math.max(after, Number(next.nextAfter || 0), ...(next.events || []).map(x => Number(x.seq || 0)));
    } catch (err) {
      const status = $('#web-chat-status'); if (status) status.textContent = err.message;
    }
  }, 1200);
}
function appendWebChatEvents(events) {
  const box = $('#web-chat-messages'); if (!box || !events.length) return;
  const scroller = box.parentElement.parentElement;
  const stick = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 40;
  for (const event of events) {
    const role = event.role === 'user' ? 'user' : event.role === 'assistant' ? 'assistant' : 'system';
    const meta = event.metadata && typeof event.metadata === 'object' ? event.metadata : {};
    let body = esc(event.content || '');
    if (event.kind === 'approval_delta') {
      body += '<div class="web-chat-meta">命令：' + esc(meta.command || '未提供') + ' · 目录：' + esc(meta.cwd || '未提供') + ' · 风险：' + esc(meta.risk || '需要确认') + '</div><div class="web-chat-actions"><button class="button secondary small" data-web-approval="' + attr(activeWebChat) + '" data-chat-seq="' + attr(event.seq) + '" data-decision="deny">拒绝</button><button class="button primary small" data-web-approval="' + attr(activeWebChat) + '" data-chat-seq="' + attr(event.seq) + '" data-decision="allow">允许</button></div>';
    }
    box.insertAdjacentHTML('beforeend', '<div class="web-chat-message ' + role + '"><div class="web-chat-role">' + (role === 'user' ? '你' : role === 'assistant' ? 'ARCH' : '状态') + '</div><div class="web-chat-text">' + body + '</div></div>');
  }
  if (stick) scroller.scrollTop = scroller.scrollHeight;
}
function bindWebChatForm(threadId) {
  const form = $('#web-chat-form'); if (!form) return;
  form.addEventListener('submit', async e => {
    e.preventDefault(); const input = $('#web-chat-input'); const text = input ? input.value.trim() : '';
    if (!text) return; const status = $('#web-chat-status'); if (status) status.textContent = '正在发送…';
    try { await api('/api/chat/threads/' + encodeURIComponent(threadId) + '/messages', { method: 'POST', body: JSON.stringify({ text }) }); input.value = ''; if (status) status.textContent = ''; }
    catch (err) { if (status) status.textContent = err.message; }
  });
}
async function decideWebApproval(threadId, eventSeq, allow) {
  await api('/api/chat/threads/' + encodeURIComponent(threadId) + '/approval', { method: 'POST', body: JSON.stringify({ eventSeq, decision: allow ? 'allow' : 'deny' }) });
  toast(allow ? '已允许' : '已拒绝');
}
async function renderAudit() {
  const data = await api('/api/admin/audit');
  const targetLabel = (type) => ({ user: '用户', device: '设备', session: '登录会话', settings: '系统设置', release: '版本' }[type] || '账号操作');
  $('#view').innerHTML = `<div class="page-head"><div><h1 class="page-title">审计记录</h1><p class="page-subtitle">最近的登录、密码、用户、设备与配对操作。</p></div><div class="page-actions"><button type="button" class="button secondary" data-action="refresh-view">${ICONS.refresh}<span>刷新</span></button></div></div><div class="table-wrap"><table><thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>对象</th><th>来源</th></tr></thead><tbody>${(data.logs || []).map(l => `<tr><td>${formatTime(l.createdAt)}</td><td>${esc(l.actor || '系统')}</td><td><div class="cell-main">${esc(auditLabel(l.action))}</div></td><td>${esc(targetLabel(l.targetType))}</td><td>${esc(maskIp(l.ip))}</td></tr>`).join('') || '<tr><td colspan="5">还没有审计记录</td></tr>'}</tbody></table></div>`;
  bindDynamic();
}
async function renderSettings() {
  const data = await api('/api/admin/settings');
  const s = data.settings;
  $('#view').innerHTML = `<div class="page-head"><div><h1 class="page-title">系统设置</h1><p class="page-subtitle">控制注册方式和门户显示名称，安全策略由平台统一执行。</p></div></div><section class="panel"><div class="panel-body"><form id="settings-form"><div class="setting-row"><div class="setting-copy"><strong>注册方式</strong><span>开放注册允许访客自助创建普通账号；关闭后仅现有账号可以登录。管理员可在用户管理中调整账号角色。</span></div><div class="segmented" data-segment><button type="button" data-value="open" aria-pressed="${s.registrationMode === 'open'}" class="${s.registrationMode === 'open' ? 'active' : ''}">开放注册</button><button type="button" data-value="closed" aria-pressed="${s.registrationMode === 'closed'}" class="${s.registrationMode === 'closed' ? 'active' : ''}">关闭注册</button></div></div><div class="setting-row"><div class="setting-copy"><strong>门户名称</strong><span>显示在登录页和控制台中的产品名称。</span></div><input name="portalName" value="${attr(s.portalName)}" style="max-width:260px"></div><div class="setting-row"><div class="setting-copy"><strong>强制安全策略</strong><span>密码长度与登录保护由平台统一执行。</span></div><span class="status online">已启用</span></div><div style="display:flex;justify-content:flex-end;margin-top:18px"><button type="submit" class="button primary">保存设置</button></div><p id="settings-error" class="form-error" role="alert"></p></form></div></section>`;
  bindDynamic();
  let selected = s.registrationMode;
  $$('[data-segment] button').forEach(b => b.addEventListener('click', () => {
    selected = b.dataset.value;
    $$('[data-segment] button').forEach(x => {
      const active = x === b;
      x.classList.toggle('active', active);
      x.setAttribute('aria-pressed', String(active));
    });
  }));
  $('#settings-form').addEventListener('submit', async e => {
    e.preventDefault();
    const button = e.currentTarget.querySelector('button[type="submit"]');
    const name = new FormData(e.currentTarget).get('portalName');
    button.disabled = true;
    button.textContent = '保存中…';
    try {
      await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ registrationMode: selected, portalName: name }) });
      toast('设置已保存');
      renderSettings();
    } catch (err) {
      setError('settings-error', err.message);
      button.disabled = false;
      button.textContent = '保存设置';
    }
  });
}
function openModal({title,subtitle='',body,footer='',wide=false}){closeModal();$('#modal-root').innerHTML=`<div class="modal-backdrop" data-modal-backdrop><section class="modal ${wide?'wide':''}" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header class="modal-head"><div><h2 id="modal-title">${esc(title)}</h2>${subtitle?`<p>${esc(subtitle)}</p>`:''}</div><button class="icon-button" data-action="close-modal" aria-label="关闭">${ICONS.close}</button></header><div class="modal-body">${body}</div>${footer?`<footer class="modal-foot">${footer}</footer>`:''}</section></div>`;document.body.style.overflow='hidden';setTimeout(()=>$('.modal input,.modal button')?.focus(),30)}
function closeModal(){$('#modal-root').innerHTML='';document.body.style.overflow=''}
function showAddDevice() {
  openModal({ title: '添加设备', subtitle: '输入 Windows 客户端显示的 8 位一次性配对码', body: `<form id="claim-form"><div class="form-stack"><label><span>配对码</span><input type="text" name="code" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" placeholder="00000000" autocomplete="one-time-code" style="font-size:24px;letter-spacing:.25em;text-align:center" required></label><p class="field-help">配对码 10 分钟内有效，只能使用一次。不要在聊天或公开页面发送配对码。</p><p id="claim-error" class="form-error" role="alert"></p></div></form>`, footer: `<button type="button" class="button secondary" data-action="close-modal">取消</button><button type="button" class="button primary" id="claim-submit">${ICONS.plus}<span>添加设备</span></button>` });
  $('#claim-submit').addEventListener('click', async () => {
    const code = $('#claim-form [name=code]').value.replace(/\s/g, '');
    if (!/^\d{8}$/.test(code)) return setError('claim-error', '请输入 8 位数字配对码');
    const button = $('#claim-submit');
    button.disabled = true;
    button.innerHTML = '<span class="state-spinner" aria-hidden="true"></span><span>添加中…</span>';
    try {
      await api('/api/pairing/claim', { method: 'POST', body: JSON.stringify({ code }) });
      closeModal();
      toast('设备已添加');
      navigate('devices');
    } catch (err) {
      setError('claim-error', err.message);
      button.disabled = false;
      button.innerHTML = `${ICONS.plus}<span>添加设备</span>`;
    }
  });
}
async function showDevice(id){try{const d=state.devices.find(x=>x.id===id)||(await api('/api/devices')).devices.find(x=>x.id===id);if(!d)throw new Error('设备不存在或已删除');const owner=d.accessRole==='owner'||state.user.role==='admin';openModal({wide:true,title:d.name,subtitle:`${d.hostname||'主机名待上报'} · ${d.os||'系统待上报'}`,body:`<div class="form-grid"><div class="setting-copy"><strong>连接状态</strong><span><span class="status ${attr(d.status)}">${statusLabel(d.status)}</span> · ${relativeTime(d.lastSeen)}</span></div><div class="setting-copy"><strong>连接质量</strong><span>延迟 ${latency(d.latencyMs)} · 上行 ${speed(d.uploadKbps)} · 下行 ${speed(d.downloadKbps)}</span></div><div class="setting-copy full"><strong>可用能力</strong><span>${(d.capabilities||[]).map(c=>`<span class="badge">${esc(capabilityLabel(c))}</span>`).join(' ')||'尚未上报'}</span></div>${owner?`<label class="full"><span>设备名称</span><input id="device-name" value="${attr(d.name)}" maxlength="80"></label><label class="full"><span>设备分组</span><input id="device-group" value="${attr(d.group||'默认分组')}" maxlength="40"></label>`:''}<div class="security-note full">${ICONS.shield}<span>只有设备所有者可以修改或删除此设备。删除后会立即撤销此设备对账号的访问。</span></div></div>`,footer:`${owner?`<button class="button danger small" data-delete-device="${attr(d.id)}">删除设备</button><button class="button secondary" data-pair-device="${attr(d.id)}">生成配对码</button><button class="button primary" data-save-device="${attr(d.id)}">保存修改</button>`:'<button class="button secondary" data-action="close-modal">关闭</button>'}`});}catch(e){toast(e.message,'error')}}
async function showPairing(id) {
  openModal({ title: '设备配对码', subtitle: '正在准备安全配对', body: loadingState('正在生成配对码…'), footer: '<button type="button" class="button secondary" data-action="close-modal">取消</button>' });
  try {
    const data = await api(`/api/devices/${encodeURIComponent(id)}/pairing`, { method: 'POST' });
    openModal({ title: '设备配对码', subtitle: '让手机 App 扫码，或手动输入下面的数字', body: `<div class="pairing-layout"><div class="qr-box">${data.qrSvg}</div><div><p class="pairing-code">${esc(data.code)}</p><p class="pairing-copy">在 ARCH远程 Android App 中选择“添加设备”，扫描二维码或输入配对码。使用后立即失效。</p><div class="pairing-expiry">有效期至 ${formatTime(data.expiresAt)}</div><div class="copy-row"><button type="button" class="button secondary small" data-copy="${attr(data.code)}">${ICONS.copy}<span>复制配对码</span></button></div></div></div>`, footer: '<button type="button" class="button primary" data-action="close-modal">完成</button>' });
  } catch (err) {
    openModal({ title: '无法生成配对码', subtitle: '请稍后重试', body: `<div class="state-panel state-error" role="alert"><div class="empty-icon">${ICONS.warning}</div><h3>暂时无法生成配对码</h3><p>${esc(err.message)}</p><div class="state-actions"><button type="button" class="button secondary" data-action="retry-pairing" data-device="${attr(id)}">重新生成</button></div></div>`, footer: '<button type="button" class="button secondary" data-action="close-modal">关闭</button>' });
  }
}
function showResetPassword(id,username){openModal({title:`重置 ${username} 的密码`,subtitle:'旧密码会立即失效，所有会话退出',body:`<div class="security-note">${ICONS.warning}<span>临时密码只在生成后显示一次。请通过安全渠道交给用户，并要求登录后立即修改。</span></div><p id="reset-error" class="form-error" style="margin-top:14px"></p><div id="reset-result"></div>`,footer:`<button class="button secondary" data-action="close-modal">取消</button><button class="button danger" id="reset-confirm">确认重置</button>`});$('#reset-confirm').addEventListener('click',async()=>{try{const result=await api(`/api/admin/users/${encodeURIComponent(id)}/reset-password`,{method:'POST'});$('#reset-result').innerHTML=`<label style="display:block;margin-top:16px"><span style="display:block;margin-bottom:7px;color:var(--ink-muted);font-size:12px">临时密码</span><div class="copy-row"><input value="${attr(result.temporaryPassword)}" readonly><button class="button secondary small" data-copy="${attr(result.temporaryPassword)}">${ICONS.copy}<span>复制</span></button></div></label>`;$('#reset-confirm').hidden=true;}catch(e){setError('reset-error',e.message)}})}
let dynamicBound=false;
function bindDynamic(){if(dynamicBound)return;dynamicBound=true;
document.addEventListener('click',async e=>{
  const nav=e.target.closest('[data-nav]');if(nav){e.preventDefault();navigate(nav.dataset.nav);return}
  const dev=e.target.closest('[data-device]');if(dev){e.preventDefault();showDevice(dev.dataset.device);return}
  const chat=e.target.closest('[data-chat]');if(chat){e.preventDefault();openWebChat(chat.dataset.chat).catch(err=>toast(err.message,'error'));return}
  const approval=e.target.closest('[data-web-approval]');if(approval){e.preventDefault();decideWebApproval(approval.dataset.webApproval,Number(approval.dataset.chatSeq),approval.dataset.decision==='allow').catch(err=>toast(err.message,'error'));return}
  const action=e.target.closest('[data-action]')?.dataset.action;
  if(action){e.preventDefault();if(action==='close-modal')closeModal();else if(action==='add-device')showAddDevice();else if(action==='refresh-view')navigate(state.view);else if(action==='refresh-devices')loadDeviceResults($('#device-search')?.value.trim()||'');else if(action==='retry-device-results')loadDeviceResults($('#device-search')?.value.trim()||'');else if(action==='retry-user-results')loadUserResults($('#user-search')?.value.trim()||'');else if(action==='retry-chats')renderChats();else if(action==='retry-pairing')showPairing(e.target.closest('[data-action]')?.dataset.device||'');else if(action==='go-devices')navigate('devices');else if(action==='retry-view')navigate(state.view);return}
  const copy=e.target.closest('[data-copy]');if(copy){e.preventDefault();await copyText(copy.dataset.copy);return}
  const revoke=e.target.closest('[data-revoke-session]');if(revoke){e.preventDefault();try{await api(`/api/me/sessions/${encodeURIComponent(revoke.dataset.revokeSession)}`,{method:'DELETE'});toast('会话已退出');refreshCurrent();}catch(err){toast(err.message,'error')}return}
  const pair=e.target.closest('[data-pair-device]');if(pair){e.preventDefault();await showPairing(pair.dataset.pairDevice);return}
  const save=e.target.closest('[data-save-device]');if(save){e.preventDefault();try{await api(`/api/devices/${encodeURIComponent(save.dataset.saveDevice)}`,{method:'PATCH',body:JSON.stringify({name:$('#device-name').value,group:$('#device-group').value})});closeModal();toast('设备信息已保存');refreshCurrent()}catch(err){toast(err.message,'error')}return}
  const del=e.target.closest('[data-delete-device]');if(del){e.preventDefault();confirmDeleteDevice(del.dataset.deleteDevice);return}
  const reset=e.target.closest('[data-reset-user]');if(reset){e.preventDefault();showResetPassword(reset.dataset.resetUser,reset.dataset.username);return}
  const toggle=e.target.closest('[data-toggle-user]');if(toggle){e.preventDefault();try{await api(`/api/admin/users/${encodeURIComponent(toggle.dataset.toggleUser)}`,{method:'PATCH',body:JSON.stringify({status:toggle.dataset.status==='active'?'disabled':'active',role:toggle.dataset.role})});toast('用户状态已更新');loadUserResults($('#user-search')?.value.trim()||'')}catch(err){toast(err.message,'error')}return}
  const role=e.target.closest('[data-toggle-role]');if(role){e.preventDefault();try{await api(`/api/admin/users/${encodeURIComponent(role.dataset.toggleRole)}`,{method:'PATCH',body:JSON.stringify({status:role.dataset.status,role:role.dataset.role==='admin'?'user':'admin'})});toast('用户角色已更新');loadUserResults($('#user-search')?.value.trim()||'')}catch(err){toast(err.message,'error')}return}
  if(e.target.matches('[data-modal-backdrop]'))closeModal();
});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal()});
}
async function copyText(text){try{await navigator.clipboard.writeText(text);toast('已复制')}catch{const ta=document.createElement('textarea');ta.value=text;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();toast('已复制')}}
function refreshCurrent(){navigate(state.view)}
function confirmDeleteDevice(id){openModal({title:'删除设备',subtitle:'此操作会撤销服务器上的设备记录和访问授权',body:`<div class="security-note">${ICONS.warning}<span>设备上的客户端不会自动卸载，但删除后将无法继续访问这个账号。请确认这不是误操作。</span></div>`,footer:`<button class="button secondary" data-action="close-modal">取消</button><button class="button danger" id="delete-confirm">确认删除</button>`});$('#delete-confirm').addEventListener('click',async()=>{try{await api(`/api/devices/${encodeURIComponent(id)}`,{method:'DELETE'});closeModal();toast('设备已删除');refreshCurrent()}catch(err){toast(err.message,'error')}})}
function setupAuth(){
  $('#show-register').addEventListener('click',()=>{$('#login-view').hidden=true;$('#register-view').hidden=false});
  $('#show-login').addEventListener('click',()=>{$('#register-view').hidden=true;$('#login-view').hidden=false});
  $$('.js-toggle-password').forEach(btn=>btn.addEventListener('click',()=>{const input=btn.parentElement.querySelector('input');const show=input.type==='password';input.type=show?'text':'password';btn.textContent=show?'隐藏':'显示';btn.setAttribute('aria-label',show?'隐藏密码':'显示密码')}));
  $('#login-form').addEventListener('submit',async e=>{e.preventDefault();setError('login-error','');const f=new FormData(e.currentTarget);const button=e.currentTarget.querySelector('button[type=submit]');button.disabled=true;try{const body={identity:f.get('identity'),password:f.get('password')};const data=await api('/api/auth/login',{method:'POST',body:JSON.stringify(body)});state.user=data.user;state.csrf=data.csrfToken;showApp();if(data.user.forcePasswordChange){toast('请先修改临时密码','warning');navigate('account')}}catch(err){setError('login-error',err.message)}finally{button.disabled=false}});
  $('#register-form').addEventListener('submit',async e=>{e.preventDefault();setError('register-error','');const f=new FormData(e.currentTarget);const button=e.currentTarget.querySelector('button[type=submit]');button.disabled=true;try{const data=await api('/api/auth/register',{method:'POST',body:JSON.stringify({username:f.get('username'),email:f.get('email'),password:f.get('password')})});state.user=data.user;state.csrf=data.csrfToken;showApp()}catch(err){setError('register-error',err.message)}finally{button.disabled=false}});
}
let sidebarLastFocus = null;
function openSidebar() {
  if (!window.matchMedia('(max-width: 800px)').matches) return;
  const sidebar = $('#sidebar');
  const scrim = $('#sidebar-scrim');
  const menu = $('#mobile-menu');
  if (!sidebar || !scrim || !menu) return;
  sidebarLastFocus = document.activeElement;
  sidebar.classList.add('open');
  scrim.hidden = false;
  requestAnimationFrame(() => scrim.classList.add('open'));
  document.body.classList.add('drawer-open');
  menu.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => $('#sidebar-close')?.focus());
}
function closeSidebar(restoreFocus = true) {
  const sidebar = $('#sidebar');
  const scrim = $('#sidebar-scrim');
  const menu = $('#mobile-menu');
  if (!sidebar || !scrim || !menu) return;
  sidebar.classList.remove('open');
  scrim.classList.remove('open');
  document.body.classList.remove('drawer-open');
  menu.setAttribute('aria-expanded', 'false');
  window.setTimeout(() => { if (!sidebar.classList.contains('open')) scrim.hidden = true; }, 220);
  if (restoreFocus) {
    const target = sidebarLastFocus?.isConnected && sidebarLastFocus !== document.body ? sidebarLastFocus : menu;
    requestAnimationFrame(() => target.focus());
  }
}
function setupApp() {
  bindDynamic();
  $('#logout-button').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    showAuth();
  });
  $('#mobile-menu').addEventListener('click', () => {
    if ($('#sidebar')?.classList.contains('open')) closeSidebar(); else openSidebar();
  });
  $('#sidebar-close')?.addEventListener('click', () => closeSidebar());
  $('#sidebar-scrim')?.addEventListener('click', () => closeSidebar());
  document.addEventListener('keydown', (e) => {
    const sidebar = $('#sidebar');
    if (!sidebar?.classList.contains('open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSidebar();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = $$('#sidebar a[href], #sidebar button:not([disabled])').filter(el => el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  const desktop = window.matchMedia('(min-width: 801px)');
  const closeOnDesktop = (event) => { if (event.matches) closeSidebar(false); };
  if (desktop.addEventListener) desktop.addEventListener('change', closeOnDesktop);
  else window.addEventListener('resize', () => closeOnDesktop(desktop));
  window.addEventListener('hashchange', () => {
    const v = location.hash.replace('#', '') || 'overview';
    if (v !== state.view) navigate(v);
  });
}
async function init(){setupAuth();setupApp();try{const data=await api('/api/bootstrap');state.portalName=data.portalName;state.registrationMode=data.registrationMode;document.title=data.portalName;if(data.authenticated){state.user=data.user;state.csrf=data.csrfToken;showApp()}else showAuth()}catch{showAuth()}}
init();
