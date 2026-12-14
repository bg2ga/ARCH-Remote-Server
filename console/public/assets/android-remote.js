(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const sessionId = params.get('session') || '';
  const ticket = new URLSearchParams(location.hash.slice(1)).get('ticket') || '';
  const video = $('video');
  const stage = $('stage');
  const empty = $('empty');
  const status = $('status');
  let room = null;
  let connected = false;
  let pointer = null;
  let sendSeq = 1;
  let lastTapAt = 0;
  let stopping = false;
  let reconnectAttempts = 0;
  let reconnectTimer = 0;
  let liveUrl = '';
  let liveToken = '';
  let tokenExpiresAt = 0;

  function setStatus(text, isError = false) {
    status.textContent = text;
    status.classList.toggle('error', isError);
  }
  function showError(title, copy) {
    $('spinner').style.display = 'none';
    $('empty-title').textContent = title;
    $('empty-title').classList.add('error-text');
    $('empty-copy').textContent = copy;
    empty.style.display = 'grid';
  }
  function hideEmpty() { empty.style.display = 'none'; }
  async function post(path, body) {
    const response = await fetch(path, {
      method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(body || {})
    });
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok || !data.ok) {
      const message = data?.error?.message || '连接已失效，请重新发起协助';
      throw new Error(message);
    }
    return data;
  }
  async function send(type, extra = {}, reliable = true) {
    if (!room || !connected) return;
    const payload = { type, seq: sendSeq++, sessionId, ...extra };
    await room.localParticipant.publishData(
      new TextEncoder().encode(JSON.stringify(payload)),
      { reliable, topic: 'arch.control' }
    );
  }
  function contentRect() {
    const rect = stage.getBoundingClientRect();
    const vw = video.videoWidth || 1;
    const vh = video.videoHeight || 1;
    const scale = Math.min(rect.width / vw, rect.height / vh);
    const width = vw * scale;
    const height = vh * scale;
    return { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height };
  }
  function point(event) {
    const rect = contentRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)))
    };
  }
  video.addEventListener('pointerdown', async (event) => {
    if (!connected || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    video.setPointerCapture(event.pointerId);
    const p = point(event);
    pointer = { id: event.pointerId, startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, path: [{ ...p, t: 0 }], startedAt: performance.now() };
    await send('pointer', { action: 'down', pointerId: event.pointerId, x: p.x, y: p.y });
  }, { passive: false });
  video.addEventListener('pointermove', async (event) => {
    if (!pointer || pointer.id !== event.pointerId) return;
    event.preventDefault();
    const p = point(event);
    const elapsed = Math.round(performance.now() - pointer.startedAt);
    if (pointer.path.length < 120 && (Math.abs(p.x - pointer.lastX) > 0.002 || Math.abs(p.y - pointer.lastY) > 0.002)) {
      pointer.path.push({ ...p, t: elapsed });
    }
    pointer.lastX = p.x; pointer.lastY = p.y;
    await send('pointer', { action: 'move', pointerId: event.pointerId, x: p.x, y: p.y }, false);
  }, { passive: false });
  async function finishPointer(event, cancelled = false) {
    if (!pointer || pointer.id !== event.pointerId) return;
    event.preventDefault();
    const p = point(event);
    const elapsed = Math.max(0, Math.round(performance.now() - pointer.startedAt));
    const path = pointer.path.concat([{ ...p, t: elapsed }]);
    const moved = Math.hypot(p.x - pointer.startX, p.y - pointer.startY) > 0.018;
    await send('pointer', { action: cancelled ? 'cancel' : 'up', pointerId: event.pointerId, x: p.x, y: p.y, path, duration: elapsed, moved });
    if (!cancelled && !moved) {
      const now = Date.now();
      if (now - lastTapAt < 320) await send('gesture', { action: 'doubleTap', x: p.x, y: p.y });
      lastTapAt = now;
    }
    pointer = null;
  }
  video.addEventListener('pointerup', (event) => finishPointer(event), { passive: false });
  video.addEventListener('pointercancel', (event) => finishPointer(event, true), { passive: false });

  document.querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', async () => {
    const action = button.dataset.action;
    if (action === 'keyboard') { $('text-dialog').classList.add('open'); $('text-input').focus(); return; }
    if (action === 'stop') { await stopSession(); return; }
    if (action === 'fit') { video.style.objectFit = video.style.objectFit === 'cover' ? 'contain' : 'cover'; return; }
    if (action === 'rotate') { await send('command', { action: 'rotate' }); return; }
    await send('command', { action });
  }));
  $('text-cancel').addEventListener('click', () => $('text-dialog').classList.remove('open'));
  $('text-send').addEventListener('click', async () => {
    const text = $('text-input').value;
    if (!text) return;
    await send('text', { text });
    $('text-input').value = '';
    $('text-dialog').classList.remove('open');
  });
  $('fullscreen').addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch {}
  });
  $('close').addEventListener('click', stopSession);

  async function stopSession() {
    stopping = true;
    clearTimeout(reconnectTimer);
    try { await send('command', { action: 'stop' }); } catch {}
    try {
      if (sessionId && ticket) await post(`/api/android-remote/${encodeURIComponent(sessionId)}/viewer-close`, { ticket });
    } catch {}
    try { await room?.disconnect(); } catch {}
    document.body.innerHTML = '<main style="min-height:100vh;display:grid;place-items:center;background:#071018;color:#e7f7f4;font:600 18px system-ui,sans-serif">手机协助已安全结束，可以关闭此页面。</main>';
  }

  async function refreshViewerToken() {
    const refreshed = await post(`/api/android-remote/${encodeURIComponent(sessionId)}/viewer-refresh`, { ticket });
    liveUrl = refreshed.url || liveUrl;
    liveToken = refreshed.token || liveToken;
    tokenExpiresAt = Date.parse(refreshed.tokenExpiresAt || '') || (Date.now() + 12 * 60 * 1000);
    return refreshed;
  }

  function scheduleTokenRefresh() {
    clearTimeout(reconnectTimer);
    if (stopping) return;
    const delay = Math.max(30_000, tokenExpiresAt - Date.now() - 90_000);
    reconnectTimer = window.setTimeout(async () => {
      reconnectTimer = 0;
      if (stopping || !connected) return;
      try { await refreshViewerToken(); scheduleTokenRefresh(); }
      catch { scheduleReconnect(false); }
    }, delay);
  }

  async function scheduleReconnect(immediate) {
    if (stopping || reconnectTimer) return;
    if (reconnectAttempts >= 8) {
      showError('无法恢复协助', '网络连接持续中断，请检查网络后重新发起手机协助。');
      setStatus('连接中断', true);
      return;
    }
    const attempt = reconnectAttempts++;
    const delay = immediate ? 300 : Math.min(12_000, 1200 * Math.pow(1.7, attempt));
    setStatus(attempt === 0 ? '连接中断，正在自动恢复…' : '正在重新连接…', true);
    reconnectTimer = window.setTimeout(async () => {
      reconnectTimer = 0;
      if (stopping) return;
      try {
        await refreshViewerToken();
        await room.connect(liveUrl, liveToken);
        connected = true;
        reconnectAttempts = 0;
        hideEmpty();
        setStatus('已恢复安全连接');
        scheduleTokenRefresh();
      } catch (error) {
        connected = false;
        scheduleReconnect(false);
      }
    }, delay);
  }

  async function connect() {
    if (!sessionId || ticket.length < 40) { showError('协助链接无效', '请返回设备页面重新发起手机协助。'); return; }
    try {
      setStatus('正在验证');
      const session = await post(`/api/android-remote/${encodeURIComponent(sessionId)}/viewer-token`, { ticket });
      $('device-name').textContent = '手机远程协助';
      liveUrl = session.url || '';
      liveToken = session.token || '';
      tokenExpiresAt = Date.parse(session.tokenExpiresAt || '') || (Date.now() + 12 * 60 * 1000);
      const { Room, RoomEvent, Track } = window.LivekitClient;
      room = new Room({ adaptiveStream: true, dynacast: true });
      room.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Video) { track.attach(video); hideEmpty(); }
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach(video));
      room.on(RoomEvent.Reconnecting, () => setStatus('网络波动，正在保持连接…'));
      room.on(RoomEvent.Reconnected, () => { connected = true; reconnectAttempts = 0; setStatus('已恢复安全连接'); });
      room.on(RoomEvent.Disconnected, () => {
        connected = false;
        if (stopping) return;
        scheduleReconnect(false);
      });
      room.on(RoomEvent.ConnectionQualityChanged, (quality) => {
        const labels = { excellent: '连接优秀', good: '连接良好', poor: '网络较弱', lost: '网络较弱' };
        setStatus(labels[String(quality).toLowerCase()] || '已连接', false);
      });
      setStatus('正在建立画面');
      await room.connect(liveUrl, liveToken);
      connected = true;
      reconnectAttempts = 0;
      setStatus('已安全连接');
      scheduleTokenRefresh();
      if (room.remoteParticipants.size) hideEmpty();
    } catch (error) {
      showError('无法连接手机', error?.message || '请检查网络后重新发起协助。');
      setStatus('连接失败', true);
    }
  }

  window.archRemoteStatus = () => ({ state: connected ? 3 : (room ? 1 : 0), quality: status.textContent, viewers: connected ? 1 : 0 });
  if ('wakeLock' in navigator) navigator.wakeLock?.request('screen').catch(() => {});
  connect();
})();
