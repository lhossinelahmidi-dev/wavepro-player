export const config = {
  runtime: 'edge',
};

export default async function handler(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  const reqUrl = new URL(request.url);
  if (reqUrl.searchParams.get('ping') === '1') {
    return new Response(JSON.stringify({ ok: true, engine: 'wavepro-vercel-edge' }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
    });
  }

  const rawTarget = reqUrl.searchParams.get('url');
  if (!rawTarget) {
    return new Response('WavePro Proxy Ready', {
      status: 200,
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain' },
    });
  }

  // Clean redundant :80 on http:// or :443 on https:// so strict panels/CDNs accept Host header cleanly
  const target = rawTarget
    .replace(/^(http:\/\/[^\/:]+):80(\/|$)/i, '$1$2')
    .replace(/^(https:\/\/[^\/:]+):443(\/|$)/i, '$1$2');

  // SSRF protection: only allow public http/https URLs (block localhost, LAN, cloud metadata)
  try {
    const parsedTarget = new URL(target);
    if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
      return new Response('Forbidden protocol', { status: 403 });
    }
    const h = parsedTarget.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') ||
      h === '0.0.0.0' || h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd') ||
      /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    ) {
      return new Response('Forbidden private target', { status: 403 });
    }
  } catch (e) {
    return new Response('Invalid target URL', { status: 400 });
  }

  const forwardHeaders = new Headers();
  forwardHeaders.set(
    'User-Agent',
    'IBOPlayer/3.4 (Linux; Android 11)'
  );
  forwardHeaders.set('Accept', '*/*');
  const isPlaylistOrApi = /\.(m3u8?|php)($|\?)/i.test(target);
  const range = !isPlaylistOrApi ? request.headers.get('Range') : null;
  if (range) forwardHeaders.set('Range', range);

  try {
    let upstream;
    try {
      upstream = await fetch(target, {
        method: request.method,
        headers: forwardHeaders,
        redirect: 'follow',
      });
    } catch (firstErr) {
      // Quick retry once on transient upstream connection glitch
      upstream = await fetch(target, {
        method: request.method,
        headers: forwardHeaders,
        redirect: 'follow',
      });
    }

    const contentType = upstream.headers.get('Content-Type') || 'application/octet-stream';
    const respHeaders = new Headers();
    respHeaders.set('Content-Type', contentType);
    respHeaders.set('Access-Control-Allow-Origin', '*');
    respHeaders.set('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
    respHeaders.set('Access-Control-Allow-Headers', '*');
    respHeaders.set('Cache-Control', 'no-store');
    const acceptRanges = upstream.headers.get('Accept-Ranges');
    const contentRange = upstream.headers.get('Content-Range');
    if (acceptRanges) respHeaders.set('Accept-Ranges', acceptRanges);
    if (contentRange) respHeaders.set('Content-Range', contentRange);

    // Rewrite relative & absolute URLs inside M3U8 playlists against finalUrl (post-redirect!)
    const finalUrl = upstream.url || target;
    const isM3u8 =
      contentType.toLowerCase().includes('mpegurl') ||
      finalUrl.toLowerCase().split('?')[0].endsWith('.m3u8') ||
      target.toLowerCase().split('?')[0].endsWith('.m3u8');

    if (isM3u8) {
      const text = await upstream.text();
      const baseTarget = finalUrl.substring(0, finalUrl.lastIndexOf('/') + 1);
      const proxyBase = `${reqUrl.origin}/api/proxy?url=`;
      const rewritten = text
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('#')) {
            try {
              const abs = /^https?:\/\//i.test(trimmed)
                ? trimmed
                : new URL(trimmed, baseTarget).toString();
              return `${proxyBase}${encodeURIComponent(abs)}`;
            } catch {
              return line;
            }
          }
          if (trimmed.startsWith('#EXT-X-KEY:') && trimmed.includes('URI="')) {
            return trimmed.replace(/URI="([^"]+)"/g, (_, k) => {
              try {
                const abs = /^https?:\/\//i.test(k) ? k : new URL(k, baseTarget).toString();
                return `URI="${proxyBase}${encodeURIComponent(abs)}"`;
              } catch {
                return `URI="${k}"`;
              }
            });
          }
          return line;
        })
        .join('\n');

      respHeaders.set('Content-Type', 'application/vnd.apple.mpegurl');
      return new Response(rewritten, { status: upstream.status, headers: respHeaders });
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: respHeaders,
    });
  } catch (err) {
    return new Response(`Proxy upstream error: ${err.message}`, {
      status: 502,
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain' },
    });
  }
}
