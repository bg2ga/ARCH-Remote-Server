(function () {
    'use strict';

    var params;
    try { params = new URLSearchParams(window.location.search); } catch (e) { return; }
    var mode = params.get('arch_remote');
    if (mode !== '1' && mode !== '2') return;

    var handshakeKey = 'archRemoteHandshake';
    var handshake = '';
    try {
        handshake = window.sessionStorage.getItem(handshakeKey) || '';
        window.sessionStorage.removeItem(handshakeKey);
    } catch (e) { return; }
    if (!handshake) return;

    document.documentElement.classList.add('arch-remote-mode');

    var attempts = 0;
    var connectAttempts = 0;
    var lastState = -2;
    var overlay = null;
    var terminalError = false;
    var zoomInitialized = false;
    var viewportFitMode = 'cover';
    var monitorSizeCache = {};
    var monitorFitToken = 0;

    function q(id) { return document.getElementById(id); }
    function setOverlay(title, detail, error) {
        if (!overlay || !document.body.contains(overlay)) {
            overlay = document.createElement('div');
            overlay.id = 'arch-remote-status';
            document.body.appendChild(overlay);
        }
        overlay.className = error ? 'arch-error' : '';
        overlay.innerHTML = '<div class="arch-spinner"></div><div class="arch-title"></div><div class="arch-detail"></div>';
        overlay.querySelector('.arch-title').textContent = title || '';
        overlay.querySelector('.arch-detail').textContent = detail || '';
    }
    function hideOverlay() {
        if (overlay) overlay.style.display = 'none';
    }
    function fail(message) {
        terminalError = true;
        setOverlay('远程桌面连接失败', message || '请返回后重试，或检查电脑是否在线。', true);
    }
    function translateToolbar() {
        var map = {
            'Send': '发送快捷键',
            'Clipboard': '剪贴板',
            'Type': '输入文字',
            'Input': '鼠标键盘',
            'Tools': '任务管理',
            'More': '更多',
            'Refresh': '刷新',
            'Disconnect': '断开',
            'Disconnect and Lock': '断开并锁定',
            'Settings': '画质设置',
            'Actions': '电源操作',
            'AutoConnect': '自动连接',
            'Connect': '连接',
            'RDP Connect': '桌面连接',
            'HW Connect': '硬件连接'
        };
        var nodes = document.querySelectorAll('#deskarea4 input, #deskarea4 button, #deskarea4 label, #deskarea4 a');
        for (var i = 0; i < nodes.length; i++) {
            var node = nodes[i];
            var current = node.tagName === 'INPUT' ? node.value : node.textContent;
            var translated = map[String(current || '').trim()];
            if (translated) {
                if (node.tagName === 'INPUT') node.value = translated; else node.textContent = translated;
            }
        }
    }
    function tickFiles() {
        if (!document.body) return;
        if (!overlay) setOverlay('正在连接文件通道', '正在建立安全文件连接，请稍候…', false);
        if (typeof currentNode !== 'undefined' && currentNode && typeof connectFiles === 'function') {
            if (typeof files === 'undefined' || files === null) {
                connectFiles(null, 1);
            } else if (Number(files.State) === 3) {
                hideOverlay();
            } else {
                setOverlay('正在连接文件通道', '正在建立安全文件连接，请稍候…', false);
            }
        }
        if (attempts > 240 && mode === '2') fail('文件通道未能建立，请返回桌面后重试。');
    }
    function tick() {
        attempts += 1;
        if (mode === '2') { tickFiles(); return; }
        if (!document.body) return;
        if (!overlay) setOverlay('正在连接桌面', '正在建立安全直连，请稍候…', false);

        if (typeof currentNode !== 'undefined' && currentNode &&
            typeof connectDesktop === 'function' && typeof xxcurrentView !== 'undefined') {
            if (xxcurrentView !== 11) {
                if (typeof go === 'function') go(11);
                return;
            }
            if (typeof desktop === 'undefined' || desktop === null) {
                if (connectAttempts < 3 && !terminalError) {
                    connectAttempts += 1;
                    setOverlay('正在连接桌面', '正在建立安全直连，请稍候…', false);
                    connectDesktop(null, 1);
                }
            } else {
                var state = Number(desktop.State);
                if (state === 3) {
                    hideOverlay();
                    if (!zoomInitialized && typeof _mobileSetZoom === 'function') {
                        zoomInitialized = true;
                        window.setTimeout(function () {
                            if (typeof _mobileSetZoom === 'function') _mobileSetZoom('native');
                            window.setTimeout(autoDesktopZoom, 120);
                            window.setTimeout(function () { if (viewportFitMode === 'cover') coverDesktopZoom(); }, 450);
                            window.setTimeout(function () { if (viewportFitMode === 'cover') coverDesktopZoom(); }, 1000);
                        }, 180);
                    }
                } else if (state === lastState && state === 0 && connectAttempts < 3 && attempts > 20) {
                    connectAttempts += 1;
                    connectDesktop(null, 1);
                } else {
                    setOverlay(state === 1 || state === 2 ? '正在连接桌面' : '正在准备远程会话',
                        state === 1 || state === 2 ? '正在建立安全直连，请稍候…' : '正在等待电脑响应…', false);
                }
                lastState = state;
            }
        }
        if (attempts > 300 && (!overlay || overlay.style.display !== 'none')) {
            fail('电脑未在预期时间内响应。请确认电脑在线且远程组件正常运行。');
        }
    }

    var timer = window.setInterval(tick, 250);
    window.setTimeout(function () { window.clearInterval(timer); }, 100000);

    function switchPage(viewMode, remoteMode) {
        try {
            window.sessionStorage.setItem(handshakeKey, 'surface-switch');
            var destination = new URL(window.location.href);
            var gotoNode = destination.searchParams.get('gotonode');
            if (!destination.searchParams.get('node') && gotoNode) {
                destination.searchParams.set('node', gotoNode);
                destination.searchParams.delete('gotonode');
            }
            destination.searchParams.set('viewmode', String(viewMode));
            destination.searchParams.set('arch_remote', String(remoteMode));
            destination.searchParams.set('hide', '31');
            destination.searchParams.set('sitestyle', '3');
            destination.searchParams.set('mobile', '0');
            window.location.href = destination.toString();
        } catch (e) { }
    }
    function desktopModule() {
        try { return (typeof desktop !== 'undefined' && desktop) ? desktop.m : null; } catch (e) { return null; }
    }

    function viewportMetrics() {
        var sc = q('deskarea3x');
        if (!sc) return { width: 1, height: 1 };
        // Use the real layout viewport of the WebView. visualViewport.height
        // can exclude transparent system-bar areas and was leaving a large
        // black strip below the remote desktop.
        var rect = sc.getBoundingClientRect();
        var width = Math.max(1, Math.floor(rect.width || sc.clientWidth || window.innerWidth || 1));
        var height = Math.max(1, Math.floor(rect.height || sc.clientHeight || window.innerHeight || 1));
        return { width: width, height: height };
    }

    function zoomMetrics() {
        var dm = desktopModule();
        var baseW = (dm && Number(dm.ScreenWidth)) || 640;
        var baseH = (dm && Number(dm.ScreenHeight)) || 480;
        var rootStyle = getComputedStyle(document.documentElement);
        var currentW = parseFloat(rootStyle.getPropertyValue('--native-desk-w')) || baseW;
        var currentH = parseFloat(rootStyle.getPropertyValue('--native-desk-h')) || baseH;
        return { baseW: baseW, baseH: baseH, currentW: currentW, currentH: currentH };
    }

    function applyZoomWidth(nextW, focusX, focusY, anchorX, anchorY) {
        var dm = desktopModule();
        if (!dm) return;
        var metrics = zoomMetrics();
        var viewport = viewportMetrics();
        var fitScale = Math.min(viewport.width / metrics.baseW, viewport.height / metrics.baseH);
        var coverScale = Math.max(viewport.width / metrics.baseW, viewport.height / metrics.baseH);
        var minScale = viewportFitMode === 'cover' ? coverScale : fitScale;
        var minW = Math.max(1, Math.round(metrics.baseW * minScale));
        var maxW = Math.max(minW, Math.round(metrics.baseW * 4));
        nextW = Math.max(minW, Math.min(maxW, Math.round(nextW)));
        var nextH = Math.round(nextW * metrics.baseH / metrics.baseW);
        var sc = q('deskarea3x');
        var parent = q('DeskParent');
        var contentX = typeof focusX === "number" ? Math.max(0, Math.min(1, focusX)) : 0.5;
        var contentY = typeof focusY === "number" ? Math.max(0, Math.min(1, focusY)) : 0.5;
        var screenX = typeof anchorX === "number" ? anchorX : viewport.width / 2;
        var screenY = typeof anchorY === "number" ? anchorY : viewport.height / 2;
        document.documentElement.style.setProperty('--native-desk-w', nextW + 'px');
        document.documentElement.style.setProperty('--native-desk-h', nextH + 'px');
        if (parent) {
            parent.style.marginLeft = nextW < viewport.width ? Math.max(0, (viewport.width - nextW) / 2) + 'px' : '0px';
            parent.style.marginTop = nextH < viewport.height ? Math.max(0, (viewport.height - nextH) / 2) + 'px' : '0px';
        }
        if (sc) {
            requestAnimationFrame(function () {
                sc.scrollLeft = Math.max(0, contentX * nextW - screenX);
                sc.scrollTop = Math.max(0, contentY * nextH - screenY);
            });
        }
    }

    var pinchState = null;
    function touchDistance(touches) {
        var dx = touches[0].clientX - touches[1].clientX;
        var dy = touches[0].clientY - touches[1].clientY;
        return Math.max(1, Math.sqrt(dx * dx + dy * dy));
    }
    function startPinch(event) {
        if (!event.touches || event.touches.length < 2) return false;
        var sc = q('deskarea3x');
        if (!sc) return false;
        var metrics = zoomMetrics();
        var rect = sc.getBoundingClientRect();
        var midX = (event.touches[0].clientX + event.touches[1].clientX) / 2;
        var midY = (event.touches[0].clientY + event.touches[1].clientY) / 2;
        pinchState = {
            distance: touchDistance(event.touches),
            width: metrics.currentW,
            height: metrics.currentH,
            centerX: metrics.currentW > 0 ? Math.max(0, Math.min(1, (sc.scrollLeft + midX - rect.left) / metrics.currentW)) : 0.5,
            centerY: metrics.currentH > 0 ? Math.max(0, Math.min(1, (sc.scrollTop + midY - rect.top) / metrics.currentH)) : 0.5
        };
        viewportFitMode = 'manual';
        return true;
    }
    function handlePinchStart(event) {
        if (!startPinch(event)) return;
        event.preventDefault();
        event.stopPropagation();
    }
    function handlePinchMove(event) {
        if (!pinchState || !event.touches || event.touches.length < 2) return;
        event.preventDefault();
        event.stopPropagation();
        var rect = q('deskarea3x').getBoundingClientRect();
        var midX = (event.touches[0].clientX + event.touches[1].clientX) / 2;
        var midY = (event.touches[0].clientY + event.touches[1].clientY) / 2;
        var factor = touchDistance(event.touches) / pinchState.distance;
        applyZoomWidth(
            pinchState.width * factor,
            pinchState.centerX,
            pinchState.centerY,
            Math.max(0, Math.min(rect.width, midX - rect.left)),
            Math.max(0, Math.min(rect.height, midY - rect.top))
        );
    }
    function handlePinchEnd(event) {
        if (!event.touches || event.touches.length < 2) pinchState = null;
    }
    document.addEventListener('touchstart', handlePinchStart, { passive: false, capture: true });
    document.addEventListener('touchmove', handlePinchMove, { passive: false, capture: true });
    document.addEventListener('touchend', handlePinchEnd, { passive: false, capture: true });
    document.addEventListener('touchcancel', handlePinchEnd, { passive: false, capture: true });
    window.archRemotePinchZoom = true;

    function fitDesktopZoom() {
        var dm = desktopModule();
        var sc = q('deskarea3x');
        if (!dm || !sc) return;
        var viewport = viewportMetrics();
        var baseW = Number(dm.ScreenWidth) || 640;
        var baseH = Number(dm.ScreenHeight) || 480;
        viewportFitMode = 'fit';
        var scale = Math.min(viewport.width / baseW, viewport.height / baseH);
        scale = Math.max(0.05, Math.min(4, scale));
        applyZoomWidth(baseW * scale);
    }

    function coverDesktopZoom() {
        var dm = desktopModule();
        var sc = q('deskarea3x');
        if (!dm || !sc) return;
        var viewport = viewportMetrics();
        var baseW = Number(dm.ScreenWidth) || 640;
        var baseH = Number(dm.ScreenHeight) || 480;
        viewportFitMode = 'cover';
        var scale = Math.max(viewport.width / baseW, viewport.height / baseH);
        scale = Math.max(0.05, Math.min(4, scale));
        applyZoomWidth(baseW * scale);
    }

    function autoDesktopZoom() {
        var viewport = viewportMetrics();
        if (viewport.height <= 1) return;
        // Always fill the app viewport; “适应” is an explicit manual choice.
        coverDesktopZoom();
    }

    var viewportResizeTimer = 0;
    function scheduleViewportResize() {
        window.clearTimeout(viewportResizeTimer);
        viewportResizeTimer = window.setTimeout(function () {
            if (viewportFitMode === 'fit') fitDesktopZoom();
            else if (viewportFitMode === 'manual') {
                var metrics = zoomMetrics();
                applyZoomWidth(metrics.currentW);
            }
            else if (viewportFitMode === 'cover') coverDesktopZoom();
        }, 80);
    }
    try {
        if (typeof ResizeObserver === 'function') {
            var viewportObserver = new ResizeObserver(scheduleViewportResize);
            var observed = q('deskarea3x');
            if (observed) viewportObserver.observe(observed);
        }
    } catch (e) { }
    window.addEventListener('resize', scheduleViewportResize, { passive: true });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', scheduleViewportResize, { passive: true });

    function ensureNativeZoom() {
        try { if (typeof _mobileSetZoom === 'function' && _mobileZoomMode !== 'native') _mobileSetZoom('native'); } catch (e) { }
    }

    window.archRemoteStatus = function () {
        var state = -1;
        try {
            if (mode === '2' && typeof files !== 'undefined' && files) state = Number(files.State);
            else if (typeof desktop !== 'undefined' && desktop) state = Number(desktop.State);
        } catch (e) { }
        return { state: state, view: typeof xxcurrentView === 'undefined' ? -1 : Number(xxcurrentView), error: terminalError, mode: mode };
    };
    window.archRemoteKeyboard = function () {
        try { if (typeof toggleMobileKeyboard === 'function') toggleMobileKeyboard(); } catch (e) { }
    };
    window.archRemoteClipboard = function () {
        try { if (typeof showDeskClip === 'function') showDeskClip(); } catch (e) { }
    };
    window.archRemoteFiles = function () {
        if (mode === '2') return;
        switchPage(13, 2);
    };
    window.archRemoteDesktop = function () {
        if (mode === '2') {
            switchPage(11, 1);
            return;
        }
        try {
            if (typeof go === 'function') go(11);
            window.setTimeout(function () {
                try {
                    if (typeof desktop === 'undefined' || desktop === null) connectDesktop(null, 1);
                } catch (e) { }
            }, 250);
        } catch (e) { }
    };
    window.archRemoteSettings = function () {
        try { if (typeof showDesktopSettings === 'function') showDesktopSettings(); } catch (e) { }
    };
    var remoteTypeQueue = [];
    var remoteTypeTimer = 0;
    function pumpRemoteTypeQueue() {
        if (remoteTypeTimer || !remoteTypeQueue.length || !desktop || !desktop.m || typeof desktop.m.sendkey !== 'function') return;
        remoteTypeTimer = window.setInterval(function () {
            if (!remoteTypeQueue.length || !desktop || !desktop.m || typeof desktop.m.sendkey !== 'function') {
                window.clearInterval(remoteTypeTimer);
                remoteTypeTimer = 0;
                return;
            }
            var code = remoteTypeQueue.shift();
            window.archRemoteLastKey = code;
            desktop.m.sendkey(code, 1);
            desktop.m.sendkey(code, 0);
        }, 10);
    }
    window.archRemoteSendText = function (text) {
        try {
            var value = String(text || '');
            if (!value) return false;
            window.archRemoteLastKey = value;
            if (desktop && desktop.m && typeof desktop.m.SendStringUnicode === 'function') {
                desktop.m.SendStringUnicode(value);
                return true;
            }
            if (desktop && desktop.m && typeof desktop.m.sendkey === 'function') {
                for (var i = 0; i < value.length; i++) {
                    desktop.m.sendkey(value.charCodeAt(i), 1);
                    desktop.m.sendkey(value.charCodeAt(i), 0);
                }
                return true;
            }
            if (typeof showDeskTypeEx === 'function') {
                var input = q('d2typeText');
                if (input) input.value = value;
                showDeskTypeEx();
                return true;
            }
            return false;
        } catch (e) { return false; }
    };
    window.archRemoteKey = function (code) {
        try {
            if (!desktop || !desktop.m) return false;
            var key = Number(code);
            window.archRemoteLastKey = key;
            if (typeof desktop.m.SendKeyMsgKC === 'function') {
                desktop.m.SendKeyMsgKC(1, key, false);
                desktop.m.SendKeyMsgKC(2, key, false);
                return true;
            }
            if (typeof desktop.m.sendkey === 'function') {
                desktop.m.sendkey(key, 1);
                desktop.m.sendkey(key, 0);
                return true;
            }
            return false;
        } catch (e) { return false; }
    };
    window.archRemoteCtrlAltDel = function () {
        try {
            if (typeof sendCAD === 'function') sendCAD();
            else if (desktop && desktop.m && desktop.m.sendcad) desktop.m.sendcad();
        } catch (e) { }
    };
    window.archRemoteShortcut = function (code) {
        try {
            var select = q('deskkeys');
            if (select && typeof deskSendKeys === 'function') {
                select.value = String(Number(code));
                deskSendKeys();
            }
        } catch (e) { }
    };
    window.archRemoteEscape = function () {
        try { if (typeof sendDeskEsc === 'function') sendDeskEsc(); } catch (e) { }
    };
    function currentViewportFocus() {
        var sc = q('deskarea3x');
        var desk = q('Desk');
        var metrics = zoomMetrics();
        var viewport = viewportMetrics();
        var scRect = sc ? sc.getBoundingClientRect() : null;
        var deskRect = desk ? desk.getBoundingClientRect() : null;
        var focusX = 0.5;
        var focusY = 0.5;
        if (scRect && deskRect && deskRect.width > 0 && deskRect.height > 0) {
            var screenCenterX = scRect.left + scRect.width / 2;
            var screenCenterY = scRect.top + scRect.height / 2;
            focusX = (screenCenterX - deskRect.left) / deskRect.width;
            focusY = (screenCenterY - deskRect.top) / deskRect.height;
        } else if (sc && metrics.currentW > 0 && metrics.currentH > 0) {
            focusX = (sc.scrollLeft + viewport.width / 2) / metrics.currentW;
            focusY = (sc.scrollTop + viewport.height / 2) / metrics.currentH;
        }
        return {
            x: Math.max(0, Math.min(1, focusX)),
            y: Math.max(0, Math.min(1, focusY)),
            screenX: viewport.width / 2,
            screenY: viewport.height / 2
        };
    }
    window.archRemoteZoomIn = function () {
        ensureNativeZoom();
        viewportFitMode = "manual";
        var metrics = zoomMetrics();
        var focus = currentViewportFocus();
        applyZoomWidth(metrics.currentW * 1.25, focus.x, focus.y, focus.screenX, focus.screenY);
    };
    window.archRemoteZoomOut = function () {
        ensureNativeZoom();
        var metrics = zoomMetrics();
        var viewport = viewportMetrics();
        var fitW = metrics.baseW * Math.min(viewport.width / metrics.baseW, viewport.height / metrics.baseH);
        if (viewportFitMode === 'cover' || metrics.currentW <= fitW * 1.02) {
            fitDesktopZoom();
            return;
        }
        viewportFitMode = 'manual';
        var focus = currentViewportFocus();
        applyZoomWidth(metrics.currentW / 1.25, focus.x, focus.y, focus.screenX, focus.screenY);
    };
    window.archRemoteZoomFit = function () {
        ensureNativeZoom();
        window.setTimeout(fitDesktopZoom, 30);
    };
    window.archRemoteZoomCover = function () {
        ensureNativeZoom();
        window.setTimeout(coverDesktopZoom, 30);
    };
    window.archRemoteViewportChanged = function (mode) {
        ensureNativeZoom();
        var requestedMode = String(mode || 'cover');
        viewportFitMode = requestedMode === 'fit' ? 'fit' : (requestedMode === 'manual' ? 'manual' : 'cover');
        function applyViewportMode() {
            if (viewportFitMode === 'fit') fitDesktopZoom();
            else if (viewportFitMode === 'manual') {
                var metrics = zoomMetrics();
                applyZoomWidth(metrics.currentW);
            } else coverDesktopZoom();
        }
        window.setTimeout(applyViewportMode, 60);
        window.setTimeout(applyViewportMode, 350);
    };
    window.archRemoteLayoutInfo = function () {
        var viewport = viewportMetrics();
        var dm = desktopModule();
        var sc = q('deskarea3x');
        var parent = q('DeskParent');
        var desk = q('Desk');
        var parentRect = parent ? parent.getBoundingClientRect() : null;
        var deskRect = desk ? desk.getBoundingClientRect() : null;
        return {
            viewportWidth: viewport.width,
            viewportHeight: viewport.height,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            screenWidth: dm && Number(dm.ScreenWidth) || 0,
            screenHeight: dm && Number(dm.ScreenHeight) || 0,
            scrollWidth: sc && sc.scrollWidth || 0,
            scrollHeight: sc && sc.scrollHeight || 0,
            parentWidth: parentRect && Math.round(parentRect.width) || 0,
            parentHeight: parentRect && Math.round(parentRect.height) || 0,
            deskWidth: deskRect && Math.round(deskRect.width) || 0,
            deskHeight: deskRect && Math.round(deskRect.height) || 0,
            cssWidth: getComputedStyle(document.documentElement).getPropertyValue('--native-desk-w'),
            cssHeight: getComputedStyle(document.documentElement).getPropertyValue('--native-desk-h'),
            nativeClass: document.body.classList.contains('native-zoom'),
            viewportMode: viewportFitMode
        };
    };
    window.archRemoteRefresh = function () {
        try { if (typeof deskRefreshFunction === 'function') deskRefreshFunction(); } catch (e) { }
    };
    window.archRemoteToggleInput = function () {
        try { var check = q('DeskControl'); if (check) check.click(); } catch (e) { }
    };
    window.archRemoteTools = function () {
        try {
            document.documentElement.classList.toggle('arch-tools-open');
            if (typeof toggleDeskTools === 'function') toggleDeskTools();
        } catch (e) { }
    };
    function monitorEntries() {
        var dm = desktopModule();
        var source = null;
        try { source = dm && dm.displays; } catch (e) { }
        if (!source) {
            try { source = (typeof _deskLastDisplays !== 'undefined') ? _deskLastDisplays : null; } catch (e) { source = null; }
        }
        var entries = [];
        if (source && typeof source === 'object') {
            Object.keys(source).forEach(function (key) {
                var id = Number(key);
                if (!isFinite(id)) return;
                var name = String(source[key] || '');
                entries.push({ id: id, name: name });
            });
        }
        if (!entries.length && dm && isFinite(Number(dm.selectedDisplay))) {
            entries.push({ id: Number(dm.selectedDisplay), name: '显示器' });
        }
        entries.sort(function (a, b) {
            if (a.id === 65535) return 1;
            if (b.id === 65535) return -1;
            return a.id - b.id;
        });
        return entries;
    }

    window.archRemoteMonitorInfo = function () {
        try {
            var dm = desktopModule();
            var selectedId = dm && isFinite(Number(dm.selectedDisplay)) ? Number(dm.selectedDisplay) : -1;
            var width = dm && Number(dm.ScreenWidth) || 0;
            var height = dm && Number(dm.ScreenHeight) || 0;
            if (selectedId >= 0 && width > 0 && height > 0) {
                monitorSizeCache[selectedId] = { width: width, height: height };
            }
            var entries = monitorEntries().map(function (entry, ordinal) {
                var cached = monitorSizeCache[entry.id] || null;
                if (entry.id === selectedId && width > 0 && height > 0) cached = { width: width, height: height };
                var orientation = '待连接后识别';
                if (cached) orientation = cached.height > cached.width ? '竖屏' : (cached.height < cached.width ? '横屏' : '方形');
                var label = entry.id === 65535 ? '全部显示器（拼接）' : ('显示器 ' + (ordinal + 1));
                if (cached) label += ' · ' + cached.width + '×' + cached.height + ' ' + orientation;
                else label += ' · 选择后自动识别比例';
                if (entry.id === selectedId) label += ' · 当前';
                return { id: entry.id, label: label, width: cached ? cached.width : 0, height: cached ? cached.height : 0, orientation: orientation, selected: entry.id === selectedId };
            });
            return { displays: entries, selectedId: selectedId, width: width, height: height };
        } catch (e) {
            return { displays: [], selectedId: -1, width: 0, height: 0 };
        }
    };

    window.archRemoteMonitorCount = function () {
        try { return monitorEntries().length; } catch (e) { return 0; }
    };

    window.archRemoteMonitorSelect = function (id) {
        try {
            var target = Number(id);
            if (!isFinite(target) || typeof deskSetDisplay !== 'function') return false;
            monitorFitToken += 1;
            var token = monitorFitToken;
            viewportFitMode = 'fit';
            deskSetDisplay(target);
            function applySelectedDisplayFit(attempt) {
                if (token !== monitorFitToken) return;
                window.setTimeout(function () {
                    try {
                        var dm = desktopModule();
                        var selectedId = dm && isFinite(Number(dm.selectedDisplay)) ? Number(dm.selectedDisplay) : target;
                        var width = dm && Number(dm.ScreenWidth) || 0;
                        var height = dm && Number(dm.ScreenHeight) || 0;
                        if ((selectedId === target || target === 65535) && width > 0 && height > 0) {
                            monitorSizeCache[target] = { width: width, height: height };
                            fitDesktopZoom();
                        }
                        if (attempt < 24) applySelectedDisplayFit(attempt + 1);
                    } catch (e) { }
                }, attempt === 0 ? 80 : 160);
            }
            applySelectedDisplayFit(0);
            return true;
        } catch (e) { return false; }
    };
    window.archRemoteDisconnect = function () {
        try { if (typeof connectDesktop === 'function') connectDesktop(null, 0); } catch (e) { }
    };
})();
