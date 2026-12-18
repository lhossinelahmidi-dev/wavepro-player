/**
 * WavePro TV — Cloudflare Worker IPTV Relay Proxy + Secure KV Device/Playlist Backend
 * Bindings required in Cloudflare Worker Settings:
 *   1. KV Namespace Binding: Variable name = WAVEPRO_KV
 *   2. Secret / Environment Variable: Name = ADMIN_KEY (your private admin password for admin.html)
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Max-Age': '86400',
};

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

function isSafePublicUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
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
  } catch {
    return false;
  }
}

function isWaveProMac(mac) {
  return /^44:7D:E0:[0-9A-F]{2}:[0-9A-F]{2}:[0-9A-F]{2}$/.test(String(mac || '').trim().toUpperCase());
}

async function isKeyLocked(kv, mac) {
  const raw = await kv.get('fail:' + mac);
  return raw && parseInt(raw, 10) >= 5;
}

async function recordKeyFailure(kv, mac) {
  const raw = await kv.get('fail:' + mac);
  const count = (raw ? parseInt(raw, 10) : 0) + 1;
  await kv.put('fail:' + mac, String(count), { expirationTtl: 900 });
}

async function clearKeyFailures(kv, mac) {
  await kv.delete('fail:' + mac);
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const reqUrl = new URL(request.url);
    const path = reqUrl.pathname.replace(/\/+$/, '') || '/';

    // =========================================================
    // 1. CLOUD DEVICE & PLAYLIST API (Cloudflare KV)
    // =========================================================
    if (path.startsWith('/api/')) {
      if (!env || !env.WAVEPRO_KV) {
        return jsonResponse({ ok: false, error: 'KV_NOT_BOUND', message: 'Bind KV namespace as WAVEPRO_KV in Cloudflare Worker Settings.' }, 503);
      }

      // A. Register or Sync Device from Player App (TV / Android / Windows / Web)
      if (path === '/api/device/sync' && request.method === 'POST') {
        const body = await readJsonBody(request);
        if (!body || !body.mac || !body.key) {
          return jsonResponse({ ok: false, error: 'Missing mac or key' }, 400);
        }
        const mac = String(body.mac).trim().toUpperCase();
        const key = String(body.key).trim();
        if (!isWaveProMac(mac) || !/^\d{6}$/.test(key)) {
          return jsonResponse({ ok: false, error: 'Invalid WavePro MAC or Device Key' }, 403);
        }
        const kvKey = 'dev:' + mac;

        const existingRaw = await env.WAVEPRO_KV.get(kvKey);
        if (existingRaw) {
          if (await isKeyLocked(env.WAVEPRO_KV, mac)) {
            return jsonResponse({ ok: false, error: 'Too many invalid key attempts. Try again in 15 minutes.' }, 429);
          }
          const existing = JSON.parse(existingRaw);
          if (String(existing.device_key) !== key) {
            await recordKeyFailure(env.WAVEPRO_KV, mac);
            return jsonResponse({ ok: false, error: 'Device key mismatch' }, 403);
          }
          await clearKeyFailures(env.WAVEPRO_KV, mac);
          // Check server-side 7-day trial expiration
          if (existing.expire_date && new Date(existing.expire_date).getTime() <= Date.now() && existing.status === 'trial') {
            existing.status = 'expired';
            await env.WAVEPRO_KV.put(kvKey, JSON.stringify(existing));
          }
          return jsonResponse({ ok: true, device: existing });
        }

        // Check if this IP already registered a device before: restore its exact old MAC & status (even after reinstall/7d expiry)
        const clientIp = (request.headers.get('cf-connecting-ip') || '').trim();
        if (clientIp) {
          const ipDevKey = 'ip_device:' + clientIp;
          const ipDevRaw = await env.WAVEPRO_KV.get(ipDevKey);
          if (ipDevRaw) {
            try {
              const ipRec = JSON.parse(ipDevRaw);
              if (ipRec && ipRec.mac) {
                const oldRaw = await env.WAVEPRO_KV.get('dev:' + ipRec.mac);
                if (oldRaw) {
                  const oldDev = JSON.parse(oldRaw);
                  if (oldDev.expire_date && new Date(oldDev.expire_date).getTime() <= Date.now() && oldDev.status === 'trial') {
                    oldDev.status = 'expired';
                    await env.WAVEPRO_KV.put('dev:' + ipRec.mac, JSON.stringify(oldDev));
                  }
                  return jsonResponse({ ok: true, restored: true, device: oldDev });
                }
              }
            } catch {}
          }
        }

        // First-time registration: 7-day free trial
        const now = Date.now();
        const newDev = {
          mac,
          device_key: key,
          status: 'trial',
          plan: 'trial_7d',
          expire_date: new Date(now + 7 * 24 * 3600 * 1000).toISOString(),
          playlists: Array.isArray(body.playlists) ? body.playlists : [],
          created_at: new Date(now).toISOString(),
          updated_at: new Date(now).toISOString(),
        };
        await env.WAVEPRO_KV.put(kvKey, JSON.stringify(newDev));
        if (clientIp) {
          await env.WAVEPRO_KV.put('ip_device:' + clientIp, JSON.stringify({ mac }));
        }
        return jsonResponse({ ok: true, device: newDev });
      }

      // B. Portal Lookup (Manage Playlists & Activate pages — requires matching MAC + Key)
      if (path === '/api/device/lookup' && request.method === 'POST') {
        const body = await readJsonBody(request);
        if (!body || !body.mac || !body.key) {
          return jsonResponse({ ok: false, error: 'Missing mac or key' }, 400);
        }
        const mac = String(body.mac).trim().toUpperCase();
        const key = String(body.key).trim();
        if (await isKeyLocked(env.WAVEPRO_KV, mac)) {
          return jsonResponse({ ok: false, error: 'Too many invalid key attempts. Try again in 15 minutes.' }, 429);
        }
        const raw = await env.WAVEPRO_KV.get('dev:' + mac);
        if (!raw) return jsonResponse({ ok: false, error: 'device_not_found' }, 404);
        const dev = JSON.parse(raw);
        if (String(dev.device_key) !== key) {
          await recordKeyFailure(env.WAVEPRO_KV, mac);
          return jsonResponse({ ok: false, error: 'device_not_found' }, 403);
        }
        await clearKeyFailures(env.WAVEPRO_KV, mac);
        return jsonResponse({ ok: true, device: dev });
      }

      // C. Update Playlists (from manage-playlists.html — requires matching MAC + Key)
      if (path === '/api/device/playlists' && request.method === 'POST') {
        const body = await readJsonBody(request);
        if (!body || !body.mac || !body.key || !Array.isArray(body.playlists)) {
          return jsonResponse({ ok: false, error: 'Invalid payload' }, 400);
        }
        const mac = String(body.mac).trim().toUpperCase();
        const key = String(body.key).trim();
        if (!isWaveProMac(mac) || !/^\d{6}$/.test(key)) {
          return jsonResponse({ ok: false, error: 'Invalid WavePro MAC or Device Key' }, 403);
        }
        const kvKey = 'dev:' + mac;
        if (await isKeyLocked(env.WAVEPRO_KV, mac)) {
          return jsonResponse({ ok: false, error: 'Too many invalid key attempts. Try again in 15 minutes.' }, 429);
        }
        const raw = await env.WAVEPRO_KV.get(kvKey);
        if (!raw) return jsonResponse({ ok: false, error: 'device_not_found' }, 404);
        const dev = JSON.parse(raw);
        if (String(dev.device_key) !== key) {
          await recordKeyFailure(env.WAVEPRO_KV, mac);
          return jsonResponse({ ok: false, error: 'Invalid device key' }, 403);
        }
        await clearKeyFailures(env.WAVEPRO_KV, mac);
        dev.playlists = body.playlists;
        dev.updated_at = new Date().toISOString();
        await env.WAVEPRO_KV.put(kvKey, JSON.stringify(dev));
        return jsonResponse({ ok: true, device: dev });
      }

      // D. Admin Protected Endpoints (requires x-admin-key == env.ADMIN_KEY)
      if (path.startsWith('/api/admin/')) {
        const configuredAdminKey = env.ADMIN_KEY || '';
        const providedKey = request.headers.get('x-admin-key') || '';
        if (!configuredAdminKey || providedKey !== configuredAdminKey) {
          return jsonResponse({ ok: false, error: 'Unauthorized: invalid or unconfigured ADMIN_KEY' }, 401);
        }

        // List all registered devices
        if (path === '/api/admin/devices' && request.method === 'GET') {
          const listRes = await env.WAVEPRO_KV.list({ prefix: 'dev:', limit: 200 });
          const devices = [];
          for (const item of listRes.keys) {
            const raw = await env.WAVEPRO_KV.get(item.name);
            if (raw) {
              try { devices.push(JSON.parse(raw)); } catch {}
            }
          }
          return jsonResponse({ ok: true, devices });
        }

        // Push playlist &/or activate/suspend any client MAC + Key
        if (path === '/api/admin/push' && request.method === 'POST') {
          const body = await readJsonBody(request);
          if (!body || !body.mac || !body.key) {
            return jsonResponse({ ok: false, error: 'Missing mac or key' }, 400);
          }
          const mac = String(body.mac).trim().toUpperCase();
          const key = String(body.key).trim();
          if (!isWaveProMac(mac) || !/^\d{6}$/.test(key)) {
            return jsonResponse({ ok: false, error: 'Not a valid WavePro MAC (44:7D:E0:XX:XX:XX) or 6-digit Key' }, 403);
          }
          const kvKey = 'dev:' + mac;
          const now = Date.now();

          const existingRaw = await env.WAVEPRO_KV.get(kvKey);
          let dev;
          if (existingRaw) {
            dev = JSON.parse(existingRaw);
            if (String(dev.device_key) !== key) {
              return jsonResponse({ ok: false, error: 'Device Key does not match this WavePro MAC' }, 403);
            }
          } else {
            dev = {
              mac,
              device_key: key,
              status: 'active',
              plan: body.planCode || '12m',
              expire_date: new Date(now + 365 * 24 * 3600 * 1000).toISOString(),
              playlists: [],
              created_at: new Date(now).toISOString(),
              updated_at: new Date(now).toISOString(),
            };
          }

          if (body.name) dev.subscriber_name = String(body.name);
          if (Array.isArray(body.playlists)) {
            dev.playlists = body.playlists;
          }
          if (body.status) {
            dev.status = String(body.status);
          }
          if (typeof body.planDays === 'number' && body.planDays > 0) {
            dev.status = 'active';
            dev.plan = body.planCode || '12m';
            dev.expire_date = new Date(now + body.planDays * 24 * 3600 * 1000).toISOString();
          }
          if (body.activationCode) {
            dev.activation_code = String(body.activationCode);
          }
          dev.updated_at = new Date(now).toISOString();
          await env.WAVEPRO_KV.put(kvKey, JSON.stringify(dev));
          return jsonResponse({ ok: true, device: dev });
        }
      }

      return jsonResponse({ ok: false, error: 'Unknown API endpoint' }, 404);
    }

    // =========================================================
    // 2. IPTV STREAM & API RELAY PROXY (?url=...)
    // =========================================================
    const target = reqUrl.searchParams.get('url');
    if (!target) {
      return new Response('WavePro Cloud Relay & KV Backend Active. Pass ?url=http://...', {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain' },
      });
    }

    if (!isSafePublicUrl(target)) {
      return new Response('Forbidden private or invalid URL', { status: 403, headers: CORS_HEADERS });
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

      const isM3u8 = contentType.toLowerCase().includes('mpegurl') || target.toLowerCase().split('?')[0].endsWith('.m3u8');
      if (isM3u8) {
        const text = await upstream.text();
        const finalTarget = upstream.url || target;
        const baseTarget = finalTarget.substring(0, finalTarget.lastIndexOf('/') + 1);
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
        headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain' },
      });
    }
  },
};
