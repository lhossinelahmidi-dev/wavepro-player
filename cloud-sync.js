/**
 * WavePro TV — Cloud Device & Playlist Sync (Supabase REST)
 * Connects the Player App (TV / Android / Windows / Web) with the Portal Website (Manage Playlists & Activate).
 * Set SUPABASE_URL and SUPABASE_ANON_KEY after creating a free project at https://supabase.com
 */
(function (global) {
    const WAVEPRO_CLOUD_CONFIG = {
        SUPABASE_URL: '',
        SUPABASE_ANON_KEY: ''
    };

    function isConfigured() {
        return Boolean(WAVEPRO_CLOUD_CONFIG.SUPABASE_URL && WAVEPRO_CLOUD_CONFIG.SUPABASE_ANON_KEY);
    }

    function headers(extra) {
        return Object.assign({
            'apikey': WAVEPRO_CLOUD_CONFIG.SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + WAVEPRO_CLOUD_CONFIG.SUPABASE_ANON_KEY,
            'Content-Type': 'application/json'
        }, extra || {});
    }

    function endpoint(path) {
        return WAVEPRO_CLOUD_CONFIG.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/' + path;
    }

    async function fetchDevice(mac, deviceKey) {
        if (!isConfigured()) return null;
        const normMac = String(mac || '').trim().toUpperCase();
        let q = `wavepro_devices?mac=eq.${encodeURIComponent(normMac)}`;
        if (deviceKey !== undefined && deviceKey !== null && String(deviceKey).trim() !== '') {
            q += `&device_key=eq.${encodeURIComponent(String(deviceKey).trim())}`;
        }
        q += '&select=*';
        const res = await fetch(endpoint(q), { headers: headers() });
        if (!res.ok) return null;
        const rows = await res.json();
        return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    }

    async function registerOrSyncDevice(devicePayload) {
        if (!isConfigured()) return null;
        const normMac = String(devicePayload.mac || '').trim().toUpperCase();
        if (!normMac) return null;

        const existing = await fetchDevice(normMac);
        if (existing) {
            return existing;
        }

        const row = {
            mac: normMac,
            device_key: String(devicePayload.key || ''),
            status: devicePayload.status || 'trial',
            plan: devicePayload.plan || 'trial_7d',
            expire_date: devicePayload.expireDate,
            playlists: Array.isArray(devicePayload.playlists) ? devicePayload.playlists : [],
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        const res = await fetch(endpoint('wavepro_devices'), {
            method: 'POST',
            headers: headers({ 'Prefer': 'return=representation' }),
            body: JSON.stringify(row)
        });
        if (!res.ok) return null;
        const created = await res.json();
        return Array.isArray(created) && created.length > 0 ? created[0] : row;
    }

    async function updateDevicePlaylists(mac, deviceKey, playlists) {
        if (!isConfigured()) return { ok: false, reason: 'cloud_not_configured' };
        const normMac = String(mac || '').trim().toUpperCase();
        const existing = await fetchDevice(normMac, deviceKey);
        if (!existing) return { ok: false, reason: 'device_not_found' };

        const res = await fetch(
            endpoint(`wavepro_devices?mac=eq.${encodeURIComponent(normMac)}&device_key=eq.${encodeURIComponent(String(deviceKey).trim())}`),
            {
                method: 'PATCH',
                headers: headers({ 'Prefer': 'return=representation' }),
                body: JSON.stringify({ playlists: playlists, updated_at: new Date().toISOString() })
            }
        );
        if (!res.ok) return { ok: false, reason: 'http_' + res.status };
        const rows = await res.json();
        return { ok: true, device: rows[0] || existing };
    }

    async function activateDeviceInCloud(mac, deviceKey, planDays, planCode, activationCode) {
        if (!isConfigured()) return { ok: false, reason: 'cloud_not_configured' };
        const normMac = String(mac || '').trim().toUpperCase();
        const existing = await fetchDevice(normMac, deviceKey);
        if (!existing) return { ok: false, reason: 'device_not_found' };

        const exp = new Date(Date.now() + planDays * 24 * 3600 * 1000).toISOString();
        const res = await fetch(
            endpoint(`wavepro_devices?mac=eq.${encodeURIComponent(normMac)}&device_key=eq.${encodeURIComponent(String(deviceKey).trim())}`),
            {
                method: 'PATCH',
                headers: headers({ 'Prefer': 'return=representation' }),
                body: JSON.stringify({
                    status: 'active',
                    plan: planCode || '12m',
                    expire_date: exp,
                    activation_code: activationCode || '',
                    updated_at: new Date().toISOString()
                })
            }
        );
        if (!res.ok) return { ok: false, reason: 'http_' + res.status };
        const rows = await res.json();
        return { ok: true, device: rows[0] || existing };
    }

    global.WaveProCloud = {
        config: WAVEPRO_CLOUD_CONFIG,
        isConfigured,
        fetchDevice,
        registerOrSyncDevice,
        updateDevicePlaylists,
        activateDeviceInCloud
    };
})(window);
