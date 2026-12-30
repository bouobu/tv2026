/* TV2026 Samsung Tizen hybrid API client (strict ES2017 for Tizen 5.5 / Chromium 69).
 * Supports:
 *   - 'pc' mode: full features via Windows/Linux TV2026 RemoteServer (Library, DTS->AC3, Sync)
 *   - 'direct' mode: standalone Xtream Codes fallback when the PC is powered off
 *
 * NOTE: Never pass `keepalive: true` on CORS preflighted `fetch()` requests:
 * Chromium 69 (Samsung Tizen 5.5) rejects them unconditionally (crbug 835821).
 */
(function () {
  var STORAGE_KEY = 'tv2026_tizen_conn_v1';
  var runtimeMode = 'pc';

  function loadConfig() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.serverUrl === 'string' && typeof parsed.sessionToken === 'string') {
        return parsed;
      }
    } catch (_e) {}
    return null;
  }

  function saveConfig(serverUrl, sessionToken, otaKey) {
    var cleanUrl = String(serverUrl || '').replace(/\/+$/, '');
    var record = {
      serverUrl: cleanUrl,
      sessionToken: sessionToken
    };
    if (typeof otaKey === 'string' && otaKey.length >= 32) {
      record.otaKey = otaKey;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
    } catch (_e) {}
  }

  function clearConfig() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (_e) {}
  }

  function buildServerUrl(host, port) {
    var h = String(host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (!/^[a-zA-Z0-9.-]+$/.test(h) || h.indexOf('..') !== -1) {
      throw new Error('Adresse IP ou nom d’hôte invalide (ex. 192.168.1.50).');
    }
    var pNum = Number(String(port || '8765').trim());
    if (!isFinite(pNum) || Math.floor(pNum) !== pNum || pNum < 1 || pNum > 65535) {
      throw new Error('Port réseau invalide (1 à 65535).');
    }
    return 'http://' + h + ':' + String(pNum);
  }

  function fetchWithTimeout(url, opts, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        var err = new Error('Délai dépassé — vérifiez que le PC est allumé et que Zapp y est ouvert.');
        err.networkError = true;
        reject(err);
      }, timeoutMs || 12000);

      fetch(url, opts).then(
        function (res) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(res);
        },
        function () {
          if (done) return;
          done = true;
          clearTimeout(timer);
          var err = new Error('PC injoignable — vérifiez l’adresse IP et que Zapp est lancé sur le PC.');
          err.networkError = true;
          reject(err);
        }
      );
    });
  }

  async function pairWithPin(host, port, pin) {
    var serverUrl = buildServerUrl(host, port);
    var res = await fetchWithTimeout(
      serverUrl + '/pair-pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: String(pin || '').trim(), bearer: true })
      },
      10000
    );
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok || !data.sessionToken) {
      throw new Error(data.error || ('Erreur HTTP ' + res.status));
    }
    saveConfig(serverUrl, data.sessionToken, data.otaKey);
    runtimeMode = 'pc';
    return { serverUrl: serverUrl, sessionToken: data.sessionToken, otaKey: data.otaKey || null };
  }

  async function pingPc(timeoutMs) {
    var cfg = loadConfig();
    if (!cfg) return { ok: false, reason: 'none' };
    try {
      var res = await fetchWithTimeout(
        cfg.serverUrl + '/api/state',
        { method: 'GET', headers: { Authorization: 'Bearer ' + cfg.sessionToken } },
        timeoutMs || 2800
      );
      if (res.status === 401) return { ok: false, reason: '401' };
      if (!res.ok) return { ok: false, reason: 'http' };
      return { ok: true };
    } catch (_e) {
      return { ok: false, reason: 'offline' };
    }
  }

  function hasDirectConfig() {
    return Boolean(window.TV2026Xtream && window.TV2026Xtream.loadConfig());
  }

  async function detectBestMode() {
    if (window.TV2026Xtream && window.TV2026Xtream.hydrateConfig) {
      await window.TV2026Xtream.hydrateConfig();
    }
    var hasPc = Boolean(loadConfig());
    var hasDirect = hasDirectConfig();

    if (hasPc) {
      var ping = window.__TV2026_PC_OFFLINE__ ? { ok: false, reason: 'offline' } : await pingPc(2800);
      window.__TV2026_PC_OFFLINE__ = false;
      if (ping.ok) {
        runtimeMode = 'pc';
        return { mode: 'pc' };
      }
      if (ping.reason === '401') {
        if (hasDirect) {
          runtimeMode = 'direct';
          return { mode: 'direct', fallbackFromPc: true, pcAuthExpired: true };
        }
        return { mode: 'pair', reason: 'Session expirée — saisissez le nouveau code PIN affiché dans Zapp, sur le PC.' };
      }
      if (hasDirect) {
        runtimeMode = 'direct';
        return { mode: 'direct', fallbackFromPc: true };
      }
      runtimeMode = 'pc';
      return { mode: 'pc', pcOffline: true };
    }

    if (hasDirect) {
      runtimeMode = 'direct';
      return { mode: 'direct' };
    }
    return { mode: 'pair', reason: '' };
  }

  async function requestPc(path, opts) {
    var cfg = loadConfig();
    if (!cfg) {
      var unauthErr = new Error('Appairage requis.');
      unauthErr.code = 401;
      throw unauthErr;
    }
    var options = opts || {};
    var headers = Object.assign(
      { Authorization: 'Bearer ' + cfg.sessionToken },
      options.headers || {}
    );
    var fetchOpts = {
      method: options.method || 'GET',
      headers: headers
    };
    if (options.body !== undefined) {
      fetchOpts.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }
    var res = await fetchWithTimeout(cfg.serverUrl + path, fetchOpts, options.timeoutMs || 12000);
    if (res.status === 401) {
      var err401 = new Error('Session expirée — saisissez le nouveau code PIN affiché dans Zapp, sur le PC.');
      err401.code = 401;
      throw err401;
    }
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var httpErr = new Error(data.error || ('Erreur HTTP ' + res.status));
      httpErr.code = res.status;
      throw httpErr;
    }
    return data;
  }

  async function request(path, opts) {
    var options = opts || {};
    var method = options.method || 'GET';
    if (runtimeMode === 'direct') {
      return window.TV2026Xtream.handleApi(method, path, options.body);
    }
    var data;
    try {
      data = await requestPc(path, options);
    } catch (err) {
      // PC switched off during a playback: the TV goes on and keeps the position.
      if (method === 'POST' && path === '/api/progress' && err && err.networkError && window.TV2026Xtream) {
        window.TV2026Xtream.keepProgress(options.body);
      }
      throw err;
    }
    if (method === 'POST' && window.TV2026Xtream) {
      if (path === '/api/progress') window.TV2026Xtream.mirrorProgress(options.body, data.entry);
      if (path === '/api/favorite') window.TV2026Xtream.mirrorFavorite(options.body);
    }
    return data;
  }

  /** Same history and favorites on the PC and on the TV. Resolves { applied }. */
  function syncHistory() {
    return window.TV2026Xtream.syncHistory(function (path, body) {
      return requestPc(path, { method: 'POST', body: body });
    });
  }

  window.TV2026Api = {
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    clearConfig: clearConfig,
    buildServerUrl: buildServerUrl,
    pairWithPin: pairWithPin,
    pingPc: pingPc,
    hasDirectConfig: hasDirectConfig,
    detectBestMode: detectBestMode,
    syncHistory: syncHistory,
    getMode: function () { return runtimeMode; },
    isDirectMode: function () { return runtimeMode === 'direct'; },
    setMode: function (m) { runtimeMode = (m === 'direct') ? 'direct' : 'pc'; },
    get: function (path, timeoutMs) { return request(path, { timeoutMs: timeoutMs }); },
    post: function (path, body, timeoutMs) {
      return request(path, { method: 'POST', body: body, timeoutMs: timeoutMs });
    }
  };
})();
