/**
 * WavePro TV — Cloud Device & Playlist Sync (Cloudflare Worker + KV Backend)
 * Connects the Player App (TV / Android / Windows / Web) with Portal & Admin Console.
 */
(function (global) {
    const WAVEPRO_CLOUD_CONFIG = {
        WORKER_URL: 'https://soft-morning-ae09.waveproapp.workers.dev'
    };

    function isConfigured() {
        return Boolean(WAVEPRO_CLOUD_CONFIG.WORKER_URL);
    }

    function apiUrl(path) {
        return WAVEPRO_CLOUD_CONFIG.WORKER_URL.replace(/\/+$/, '') + path;
    }

    async function fetchDevice(mac, deviceKey) {
        if (!isConfigured()) return null;
        try {
            const res = await fetch(apiUrl('/api/device/lookup'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mac, key: deviceKey })
            });
            if (!res.ok) return null;
            const data = await res.json();
            return data && data.ok ? data.device : null;
        } catch (e) {
            return null;
        }
    }

    async function registerOrSyncDevice(devicePayload) {
        if (!isConfigured()) return null;
        try {
            const res = await fetch(apiUrl('/api/device/sync'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    mac: devicePayload.mac,
                    key: devicePayload.key,
                    playlists: Array.isArray(devicePayload.playlists) ? devicePayload.playlists : []
                })
            });
            if (!res.ok) return null;
            const data = await res.json();
            return data && data.ok ? data.device : null;
        } catch (e) {
            return null;
        }
    }

    async function updateDevicePlaylists(mac, deviceKey, playlists) {
        if (!isConfigured()) return { ok: false, reason: 'cloud_not_configured' };
        try {
            const res = await fetch(apiUrl('/api/device/playlists'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mac, key: deviceKey, playlists })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) {
                return { ok: false, reason: data.error || ('http_' + res.status) };
            }
            return { ok: true, device: data.device };
        } catch (e) {
            return { ok: false, reason: e.message || 'network_error' };
        }
    }

    async function adminPushDevice(adminKey, payload) {
        if (!isConfigured()) return { ok: false, reason: 'cloud_not_configured' };
        try {
            const res = await fetch(apiUrl('/api/admin/push'), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-admin-key': adminKey || ''
                },
                body: JSON.stringify(payload)
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) {
                return { ok: false, reason: data.error || ('http_' + res.status) };
            }
            return { ok: true, device: data.device };
        } catch (e) {
            return { ok: false, reason: e.message || 'network_error' };
        }
    }

    async function adminListDevices(adminKey) {
        if (!isConfigured()) return { ok: false, reason: 'cloud_not_configured' };
        try {
            const res = await fetch(apiUrl('/api/admin/devices'), {
                method: 'GET',
                headers: { 'x-admin-key': adminKey || '' }
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) {
                return { ok: false, reason: data.error || ('http_' + res.status) };
            }
            return { ok: true, devices: data.devices || [] };
        } catch (e) {
            return { ok: false, reason: e.message || 'network_error' };
        }
    }

    // Backwards-compatible helper used by admin.html
    async function activateDeviceInCloud(mac, deviceKey, planDays, planCode, activationCode, adminKey) {
        return adminPushDevice(adminKey || localStorage.getItem('wavepro_admin_key_v1') || '', {
            mac,
            key: deviceKey,
            planDays,
            planCode,
            activationCode
        });
    }

    global.WaveProCloud = {
        config: WAVEPRO_CLOUD_CONFIG,
        isConfigured,
        fetchDevice,
        registerOrSyncDevice,
        updateDevicePlaylists,
        adminPushDevice,
        adminListDevices,
        activateDeviceInCloud
    };
})(window);
