import { connect } from 'cloudflare:sockets';

const ORIGIN_HOST = '39.96.117.224';
const ORIGIN_PORT = 80;
const ORIGIN_HOST_HEADER = '39.96.117.224';
const PREFIX = '/arch-update/arch-remote/';
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const FORWARD_HEADERS = ['range', 'if-range', 'user-agent'];

function headerEnd(bytes) {
  for (let i = 0; i <= bytes.length - 4; i += 1) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) return i;
  }
  return -1;
}

function concatBytes(left, right) {
  const merged = new Uint8Array(left.length + right.length);
  merged.set(left, 0);
  merged.set(right, left.length);
  return merged;
}

function parseHeaders(bytes, end) {
  const lines = decoder.decode(bytes.slice(0, end)).split('\r\n');
  const match = /^HTTP\/\d\.\d\s+(\d{3})/.exec(lines[0] || '');
  if (!match) throw new Error('Invalid origin response');
  return { status: Number(match[1]), lines };
}

function errorResponse(message, status = 400) {
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

export async function onRequest(context) {
  const { request } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return errorResponse('Method Not Allowed', 405);
  }

  const url = new URL(request.url);
  if (!url.pathname.startsWith(PREFIX) || url.pathname.includes('%')) {
    return errorResponse('Not Found', 404);
  }
  const fileName = url.pathname.slice(PREFIX.length);
  if (!FILE_NAME.test(fileName) || fileName.includes('..')) {
    return errorResponse('Not Found', 404);
  }

  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}${url.pathname}`, { method: 'GET' });
  const cacheable = request.method === 'GET' && !request.headers.has('range') && !fileName.endsWith('.json');
  if (cacheable) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  const lines = [
    `${request.method} ${url.pathname}${url.search} HTTP/1.1`,
    `Host: ${ORIGIN_HOST_HEADER}`,
    'Connection: close',
    'Accept-Encoding: identity',
    'X-Forwarded-Proto: https',
  ];
  for (const name of FORWARD_HEADERS) {
    const value = request.headers.get(name);
    if (value && !/[\r\n]/.test(value)) lines.push(`${name}: ${value}`);
  }

  let socket;
  let reader;
  try {
    socket = connect({ hostname: ORIGIN_HOST, port: ORIGIN_PORT });
    const writer = socket.writable.getWriter();
    await writer.write(encoder.encode(lines.join('\r\n') + '\r\n\r\n'));
    writer.releaseLock();

    reader = socket.readable.getReader();
    let received = new Uint8Array(0);
    let end = -1;
    while (end < 0) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('Origin closed before headers');
      if (chunk.value?.byteLength) received = concatBytes(received, chunk.value);
      end = headerEnd(received);
      if (received.length > 32768) throw new Error('Origin headers too large');
    }

    const parsed = parseHeaders(received, end);
    const headers = new Headers({
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*',
      'accept-ranges': 'bytes',
    });
    for (const line of parsed.lines.slice(1)) {
      const index = line.indexOf(':');
      if (index <= 0) continue;
      const name = line.slice(0, index).trim().toLowerCase();
      const value = line.slice(index + 1).trim();
      if (['connection', 'transfer-encoding', 'server', 'date', 'set-cookie'].includes(name)) continue;
      headers.set(name, value);
    }
    if (parsed.status < 200 || parsed.status >= 300) {
      headers.set('cache-control', 'no-store');
    } else if (fileName.endsWith('.json')) {
      headers.set('cache-control', 'no-store');
    } else {
      headers.set('cache-control', 'public, max-age=31536000, immutable');
      headers.set('content-disposition', `attachment; filename="${fileName}"`);
    }

    if (request.method === 'HEAD') {
      await reader.cancel();
      await socket.close();
      return new Response(null, { status: parsed.status, headers });
    }

    const firstBody = received.slice(end + 4);
    const stream = new ReadableStream({
      start(controller) {
        if (firstBody.byteLength) controller.enqueue(firstBody);
      },
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            controller.close();
            await socket.close();
            return;
          }
          if (chunk.value?.byteLength) controller.enqueue(chunk.value);
        } catch (error) {
          controller.error(error);
          try { await socket.close(); } catch {}
        }
      },
      async cancel(reason) {
        try { await reader.cancel(reason); } catch {}
        try { await socket.close(); } catch {}
      },
    });
    const response = new Response(stream, { status: parsed.status, headers });
    if (cacheable && parsed.status === 200) context.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  } catch (error) {
    try { if (reader) await reader.cancel(); } catch {}
    try { if (socket) await socket.close(); } catch {}
    return errorResponse('升级服务暂时不可用', 502);
  }
}
