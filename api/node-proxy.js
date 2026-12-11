const http = require('http');
const https = require('https');
const { URL } = require('url');

function isPublicSafeUrl(parsed) {
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') ||
    h === '0.0.0.0' || h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd') ||
    /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  ) {
    return false;
  }
  return true;
}

function fetchWithRedirects(targetUrl, userAgent, rangeHeader, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (e) {
      return reject(new Error('Invalid target URL'));
    }
    if (!isPublicSafeUrl(parsed)) {
      return reject(new Error('Forbidden private or non-HTTP target'));
    }

    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;

    const options = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'GET',
      timeout: 22000,
      rejectUnauthorized: false,
      headers: {
        'User-Agent': userAgent,
        'Accept': '*/*',
        'Accept-Encoding': 'identity',
        'Connection': 'close',
      },
    };
    const isPlaylistOrApi = /\.(m3u8?|php)($|\?)/i.test(targetUrl);
    if (rangeHeader && !isPlaylistOrApi) {
      options.headers['Range'] = rangeHeader;
    }

    const req = lib.request(options, (upstreamRes) => {
      const code = upstreamRes.statusCode || 200;
      if ([301, 302, 303, 307, 308].includes(code) && upstreamRes.headers.location && redirectsLeft > 0) {
        upstreamRes.resume();
        let nextUrl;
        try {
          nextUrl = new URL(upstreamRes.headers.location, targetUrl).toString();
        } catch (e) {
          return reject(new Error('Bad redirect URL'));
        }
        return resolve(fetchWithRedirects(nextUrl, userAgent, rangeHeader, redirectsLeft - 1));
      }
      resolve({ res: upstreamRes, finalUrl: targetUrl });
    });

    req.on('timeout', () => {
      req.destroy(new Error('Upstream timeout (22s)'));
    });
    req.on('error', (err) => {
      reject(err);
    });
    req.end();
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  const hostHeader = req.headers.host || 'wavepro-player.vercel.app';
  const protoHeader = (req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const originBase = `${protoHeader}://${hostHeader}`;
  const reqUrl = new URL(req.url, originBase);

  if (reqUrl.searchParams.get('ping') === '1') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: true, engine: 'wavepro-vercel-node' }));
  }

  const rawTarget = reqUrl.searchParams.get('url');
  if (!rawTarget) {
    res.statusCode = 200;
    return res.end('WavePro Node Proxy Ready');
  }

  const target = rawTarget
    .replace(/^(http:\/\/[^\/:]+):80(\/|$)/i, '$1$2')
    .replace(/^(https:\/\/[^\/:]+):443(\/|$)/i, '$1$2');

  const userAgents = [
    'IBOPlayer/3.4 (Linux; Android 11)',
    'IPTVSmartersPro/3.0.0 (Windows NT 10.0; Win64; x64)',
    'VLC/3.0.20 LibVLC/3.0.20',
  ];

  let upstreamRes = null;
  let finalUrl = target;
  let lastErr = null;
  const rangeHeader = req.headers['range'] || req.headers['Range'] || '';

  for (const ua of userAgents) {
    try {
      const out = await fetchWithRedirects(target, ua, rangeHeader, 5);
      const candidate = out.res;
      const status = candidate.statusCode || 200;
      if (status < 400 || (status >= 400 && status !== 403 && status !== 502 && status !== 503)) {
        upstreamRes = candidate;
        finalUrl = out.finalUrl || target;
        break;
      }
      lastErr = new Error(`Upstream HTTP ${status}`);
      candidate.resume();
    } catch (e) {
      lastErr = e;
    }
  }

  if (!upstreamRes) {
    res.statusCode = 502;
    res.setHeader('Content-Type', 'text/plain');
    return res.end(`Node proxy upstream error: ${lastErr ? lastErr.message : 'Unknown error'}`);
  }

  const status = upstreamRes.statusCode || 200;
  const contentType = upstreamRes.headers['content-type'] || 'application/octet-stream';
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  if (upstreamRes.headers['accept-ranges']) res.setHeader('Accept-Ranges', upstreamRes.headers['accept-ranges']);
  if (upstreamRes.headers['content-range']) res.setHeader('Content-Range', upstreamRes.headers['content-range']);

  const isM3u8 =
    contentType.toLowerCase().includes('mpegurl') ||
    finalUrl.toLowerCase().split('?')[0].endsWith('.m3u8') ||
    target.toLowerCase().split('?')[0].endsWith('.m3u8');

  if (isM3u8) {
    const chunks = [];
    upstreamRes.on('data', (c) => chunks.push(c));
    upstreamRes.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const baseTarget = finalUrl.substring(0, finalUrl.lastIndexOf('/') + 1);
      const proxyBase = `${originBase}/api/node-proxy?url=`;
      const rewritten = text
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('#')) {
            try {
              const abs = /^https?:\/\//i.test(trimmed) ? trimmed : new URL(trimmed, baseTarget).toString();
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
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end(rewritten);
    });
    upstreamRes.on('error', (err) => {
      if (!res.headersSent) res.statusCode = 502;
      res.end(`Stream read error: ${err.message}`);
    });
    return;
  }

  upstreamRes.pipe(res);
};
