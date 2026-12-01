/**
 * WavePro TV — Free Cloudflare Worker IPTV Relay Proxy
 * Deploy for FREE on https://workers.cloudflare.com (100,000 requests/day free, no credit card required).
 * Allows iPhone Safari / Web PWA (HTTPS) to connect to ANY HTTP/HTTPS IPTV server & port without CORS or Mixed Content blocks.
 */
export default {
  async fetch(request) {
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
    const target = reqUrl.searchParams.get('url');
    if (!target) {
      return new Response('WavePro Cloud Relay Active. Pass ?url=http://...', {
        status: 200,
        headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain' },
      });
    }

    const forwardHeaders = new Headers();
    forwardHeaders.set('User-Agent', 'IPTVSmartersPro/3.0.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)');
    const range = request.headers.get('Range');
    if (range) forwardHeaders.set('Range', range);

    try {
      const upstream = await fetch(target, {
        method: request.method,
        headers: forwardHeaders,
        redirect: 'follow',
      });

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

      // Rewrite relative & absolute segment URLs inside M3U8 playlists so video chunks also pass through relay
      const isM3u8 = contentType.toLowerCase().includes('mpegurl') || target.toLowerCase().split('?')[0].endsWith('.m3u8');
      if (isM3u8) {
        const text = await upstream.text();
        const baseTarget = target.substring(0, target.lastIndexOf('/') + 1);
        const workerOrigin = reqUrl.origin;
        const rewritten = text.split(/\r?\n/).map((line) => {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('#')) {
            try {
              const abs = /^https?:\/\//i.test(trimmed) ? trimmed : new URL(trimmed, baseTarget).toString();
              return `${workerOrigin}/?url=${encodeURIComponent(abs)}`;
            } catch {
              return line;
            }
          }
          if (trimmed.startsWith('#EXT-X-KEY:') && trimmed.includes('URI="')) {
            return trimmed.replace(/URI="([^"]+)"/g, (_, k) => {
              try {
                const abs = /^https?:\/\//i.test(k) ? k : new URL(k, baseTarget).toString();
                return `URI="${workerOrigin}/?url=${encodeURIComponent(abs)}"`;
              } catch {
                return `URI="${k}"`;
              }
            });
          }
          return line;
        }).join('\n');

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
  },
};
