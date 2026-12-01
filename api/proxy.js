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

  const forwardHeaders = new Headers();
  forwardHeaders.set(
    'User-Agent',
    'IPTVSmartersPro/3.0.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)'
  );
  forwardHeaders.set('Accept', '*/*');
  const range = request.headers.get('Range');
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

    // Rewrite relative & absolute URLs inside M3U8 playlists so video chunks also route through /api/proxy
    const isM3u8 =
      contentType.toLowerCase().includes('mpegurl') ||
      target.toLowerCase().split('?')[0].endsWith('.m3u8');

    if (isM3u8) {
      const text = await upstream.text();
      const baseTarget = target.substring(0, target.lastIndexOf('/') + 1);
      const rewritten = text
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('#')) {
            try {
              const abs = /^https?:\/\//i.test(trimmed)
                ? trimmed
                : new URL(trimmed, baseTarget).toString();
              return `/api/proxy?url=${encodeURIComponent(abs)}`;
            } catch {
              return line;
            }
          }
          if (trimmed.startsWith('#EXT-X-KEY:') && trimmed.includes('URI="')) {
            return trimmed.replace(/URI="([^"]+)"/g, (_, k) => {
              try {
                const abs = /^https?:\/\//i.test(k) ? k : new URL(k, baseTarget).toString();
                return `URI="/api/proxy?url=${encodeURIComponent(abs)}"`;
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
