/* Standalone Xtream Codes IPTV client for Samsung Tizen 5.5 (strict ES2017 / Chromium 69).
 * Used automatically when the Windows PC running TV2026 is powered off, or when the user
 * chooses standalone TV mode without a PC.
 * Credentials are stored only in TV localStorage and never printed in UI/error messages.
 */
(function () {
  var LEGACY_DIRECT_KEY = 'tv2026_tizen_direct_v1';
  var DIRECT_ENC_KEY = 'tv2026_tizen_direct_v2';
  var DEVICE_KEY_STORAGE = 'tv2026_tizen_dk_v1';
  var FAVS_KEY = 'tv2026_tizen_local_favs_v1';
  var PROG_KEY = 'tv2026_tizen_local_prog_v1';
  var FAVS_PENDING_KEY = 'tv2026_tizen_favs_pending_v1';
  var SYNC_KEY = 'tv2026_tizen_history_sync_v1';
  var PROGRESS_KEPT = 500;
  var RESUME_SHOWN = 40;
  var memoryConfig = null;
  var clearedConfig = null; // account just erased in the settings: the history kept here is still its own
  var progressList = null; // parsed once: a series page looks up every episode
  var playRefs = {};       // playKey() of what is played -> its progress row on the PC
  var historyRev = 0;      // bumped by every local change, to notice one made during a sync

  // On-TV catalogue copy (IndexedDB): one record per kind, reused across launches.
  var DB_NAME = 'tv2026_tizen_catalog';
  var DB_STORE = 'kinds';
  var CATALOG_FORMAT = 2; // 2: items carry langAudio / subFr / lang
  var CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
  var REFRESH_RETRY_MS = 10 * 60 * 1000;
  var REFRESH_DELAY_MS = 3000;
  var DB_TIMEOUT_MS = 4000;
  // Bumped by clearCache() so a download started for a previous account is discarded.
  var generation = 0;

  var FIELDS = {
    movie: { items: 'movies', cats: 'moviesCats', catAction: 'get_vod_categories', listAction: 'get_vod_streams' },
    series: { items: 'series', cats: 'seriesCats', catAction: 'get_series_categories', listAction: 'get_series' },
    live: { items: 'live', cats: 'liveCats', catAction: 'get_live_categories', listAction: 'get_live_streams' }
  };

  var cache = {
    moviesCats: null,
    movies: null,
    seriesCats: null,
    series: null,
    liveCats: null,
    live: null,
    inFlight: {},
    queue: Promise.resolve(), // catalogue requests run one after the other
    diskRead: {},      // kind -> promise of the one-time IndexedDB read
    fetchedAt: {},     // kind -> when the full list was downloaded
    retryAt: {},       // kind -> no background refresh before this time
    refreshTimer: {},
    partial: {},       // kind -> { cats, lists: { categoryId: items } } until the full list is in
    episodeExtById: {},
    episodeTitleById: {},
    seriesCoverById: {}
  };

  function clearCache() {
    generation++;
    Object.keys(cache.refreshTimer).forEach(function (k) { clearTimeout(cache.refreshTimer[k]); });
    cache.queue = Promise.resolve();
    cache.diskRead = {};
    cache.fetchedAt = {};
    cache.retryAt = {};
    cache.refreshTimer = {};
    cache.partial = {};
    cache.moviesCats = null;
    cache.movies = null;
    cache.seriesCats = null;
    cache.series = null;
    cache.liveCats = null;
    cache.live = null;
    cache.inFlight = {};
    cache.episodeExtById = {};
    cache.episodeTitleById = {};
    cache.seriesCoverById = {};
  }

  function normalizeBaseUrl(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    s = s.replace(/\/player_api\.php.*$/i, '').replace(/\/+$/, '');
    return s;
  }

  function bytesToB64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function encodeUtf8(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var utf8 = unescape(encodeURIComponent(str));
    var out = new Uint8Array(utf8.length);
    for (var i = 0; i < utf8.length; i++) out[i] = utf8.charCodeAt(i);
    return out;
  }

  function decodeUtf8(buf) {
    var bytes = new Uint8Array(buf);
    if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(bin));
  }

  async function getOrCreateAesKey() {
    if (!window.crypto || !window.crypto.subtle) return null;
    var rawB64 = null;
    try { rawB64 = localStorage.getItem(DEVICE_KEY_STORAGE); } catch (_e) {}
    var rawBytes = null;
    if (rawB64) {
      try {
        rawBytes = b64ToBytes(rawB64);
        if (rawBytes.length !== 32) rawBytes = null;
      } catch (_e2) {
        rawBytes = null;
      }
    }
    if (!rawBytes) {
      rawBytes = new Uint8Array(32);
      window.crypto.getRandomValues(rawBytes);
      try { localStorage.setItem(DEVICE_KEY_STORAGE, bytesToB64(rawBytes)); } catch (_e3) {}
    }
    return window.crypto.subtle.importKey('raw', rawBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }

  function isValidConfigObj(parsed) {
    return Boolean(
      parsed &&
      typeof parsed.baseUrl === 'string' &&
      typeof parsed.username === 'string' &&
      typeof parsed.password === 'string' &&
      parsed.baseUrl &&
      parsed.username &&
      parsed.password
    );
  }

  function loadConfig() {
    return memoryConfig;
  }

  async function hydrateConfig() {
    if (memoryConfig) return memoryConfig;
    try {
      var encRaw = localStorage.getItem(DIRECT_ENC_KEY);
      if (encRaw) {
        var box = JSON.parse(encRaw);
        var key = await getOrCreateAesKey();
        if (key && box && box.iv && box.ct) {
          var plainBuf = await window.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: b64ToBytes(box.iv) },
            key,
            b64ToBytes(box.ct)
          );
          var parsed = JSON.parse(decodeUtf8(plainBuf));
          if (isValidConfigObj(parsed)) {
            memoryConfig = parsed;
            return memoryConfig;
          }
        }
      }
      // Migrate any legacy v1 entry into AES-GCM encrypted v2 and wipe v1 immediately
      var legacyRaw = localStorage.getItem(LEGACY_DIRECT_KEY);
      if (legacyRaw) {
        localStorage.removeItem(LEGACY_DIRECT_KEY);
        var leg = JSON.parse(legacyRaw);
        if (isValidConfigObj(leg)) {
          await saveConfig(leg.baseUrl, leg.username, leg.password);
          return memoryConfig;
        }
      }
    } catch (_e) {}
    return null;
  }

  async function saveConfig(baseUrl, username, password) {
    clearCache();
    var clean = {
      baseUrl: normalizeBaseUrl(baseUrl),
      username: String(username || '').trim(),
      password: String(password || '').trim()
    };
    // Another provider altogether: the ids kept here would point at other titles.
    // (A new address or a renewed login keeps the same catalogue.)
    var prev = memoryConfig || clearedConfig;
    if (prev && prev.baseUrl !== clean.baseUrl && prev.username !== clean.username) resetHistory();
    clearedConfig = null;
    memoryConfig = clean;
    try {
      localStorage.removeItem(LEGACY_DIRECT_KEY);
      var key = await getOrCreateAesKey();
      if (key) {
        var iv = new Uint8Array(12);
        window.crypto.getRandomValues(iv);
        var ctBuf = await window.crypto.subtle.encrypt(
          { name: 'AES-GCM', iv: iv },
          key,
          encodeUtf8(JSON.stringify(clean))
        );
        localStorage.setItem(
          DIRECT_ENC_KEY,
          JSON.stringify({ v: 2, iv: bytesToB64(iv), ct: bytesToB64(new Uint8Array(ctBuf)) })
        );
      }
    } catch (_e) {}
    return clean;
  }

  function clearConfig() {
    clearCache();
    void diskClear();
    if (memoryConfig) clearedConfig = { baseUrl: memoryConfig.baseUrl, username: memoryConfig.username };
    memoryConfig = null;
    try {
      localStorage.removeItem(LEGACY_DIRECT_KEY);
      localStorage.removeItem(DIRECT_ENC_KEY);
    } catch (_e) {}
  }

  function loadFavs() {
    try {
      var raw = localStorage.getItem(FAVS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            movie: Array.isArray(parsed.movie) ? parsed.movie : [],
            series: Array.isArray(parsed.series) ? parsed.series : [],
            live: Array.isArray(parsed.live) ? parsed.live : []
          };
        }
      }
    } catch (_e) {}
    return { movie: [], series: [], live: [] };
  }

  function saveFavs(favs) {
    try {
      localStorage.setItem(FAVS_KEY, JSON.stringify(favs));
    } catch (_e) {}
  }

  function isFavorite(kind, id) {
    var list = loadFavs()[kind] || [];
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].id) === Number(id)) return true;
    }
    return false;
  }

  function loadPendingFavs() {
    try {
      var parsed = JSON.parse(localStorage.getItem(FAVS_PENDING_KEY) || '{}');
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (_e) {}
    return {};
  }

  function savePendingFavs(pending) {
    try {
      localStorage.setItem(FAVS_PENDING_KEY, JSON.stringify(pending));
    } catch (_e) {}
  }

  function loadProgressMap() {
    if (progressList) return progressList;
    progressList = [];
    try {
      var arr = JSON.parse(localStorage.getItem(PROG_KEY) || '[]');
      if (Array.isArray(arr)) progressList = arr;
    } catch (_e) {}
    return progressList;
  }

  function saveProgressList(list) {
    progressList = list.slice(0, PROGRESS_KEPT);
    try {
      localStorage.setItem(PROG_KEY, JSON.stringify(progressList));
    } catch (_e) {}
  }

  function findProgress(kind, id) {
    var list = loadProgressMap();
    for (var i = 0; i < list.length; i++) {
      if (list[i].kind === kind && Number(list[i].id) === Number(id)) return list[i];
    }
    return null;
  }

  function computeResumeSecs(entry) {
    if (!entry || entry.watched || !entry.positionSecs || entry.positionSecs < 15) return 0;
    if (entry.durationSecs > 0 && entry.positionSecs / entry.durationSecs >= 0.92) return 0;
    return Math.max(0, Math.floor(entry.positionSecs) - 5);
  }

  function isWatched(entry) {
    if (entry && entry.watched) return true;
    if (!entry || !entry.durationSecs || entry.durationSecs <= 0) return false;
    return entry.positionSecs / entry.durationSecs >= 0.92;
  }

  function sanitizeExt(ext) {
    var clean = String(ext || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    return clean || 'mp4';
  }

  function sanitizeImgUrl(url, cfg) {
    if (!url || typeof url !== 'string') return null;
    var trimmed = url.trim();
    if (!/^https?:\/\//i.test(trimmed)) return null;
    if (/^https?:\/\/[^/]*@/i.test(trimmed)) return null;
    if (cfg && cfg.password && cfg.password.length >= 3) {
      if (trimmed.indexOf(cfg.password) !== -1) return null;
      var encPass = encodeURIComponent(cfg.password);
      if (encPass !== cfg.password && trimmed.indexOf(encPass) !== -1) return null;
    }
    return trimmed;
  }

  function fetchJsonTimeout(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        reject(new Error('Le serveur IPTV ne répond pas (délai dépassé).'));
      }, timeoutMs || 25000);

      fetch(url).then(
        function (res) {
          if (done) return;
          if (!res.ok) {
            done = true;
            clearTimeout(timer);
            reject(new Error('Erreur fournisseur IPTV (HTTP ' + res.status + ').'));
            return;
          }
          res.json().then(
            function (data) {
              if (done) return;
              done = true;
              clearTimeout(timer);
              resolve(data);
            },
            function () {
              if (done) return;
              done = true;
              clearTimeout(timer);
              reject(new Error('Réponse IPTV invalide.'));
            }
          );
        },
        function () {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(new Error('Impossible de joindre le fournisseur IPTV.'));
        }
      );
    });
  }

  function buildPlayerApiUrl(cfg, action, extraParams) {
    var qs = 'username=' + encodeURIComponent(cfg.username) + '&password=' + encodeURIComponent(cfg.password);
    if (action) qs += '&action=' + encodeURIComponent(action);
    if (extraParams) {
      var keys = Object.keys(extraParams);
      for (var i = 0; i < keys.length; i++) {
        qs += '&' + encodeURIComponent(keys[i]) + '=' + encodeURIComponent(String(extraParams[keys[i]]));
      }
    }
    return cfg.baseUrl + '/player_api.php?' + qs;
  }

  async function callXtream(cfg, action, extraParams, timeoutMs) {
    var url = buildPlayerApiUrl(cfg, action, extraParams);
    return fetchJsonTimeout(url, timeoutMs);
  }

  async function testAndSave(baseUrl, username, password) {
    var cleanUrl = normalizeBaseUrl(baseUrl);
    var u = String(username || '').trim();
    var p = String(password || '').trim();
    if (!cleanUrl || !/^https?:\/\/[^/\s]+/i.test(cleanUrl)) {
      throw new Error('URL du serveur Xtream invalide (ex. http://serveur.com:8080).');
    }
    if (!u || !p) {
      throw new Error('Saisissez votre identifiant et votre mot de passe Xtream.');
    }
    var probe = await callXtream({ baseUrl: cleanUrl, username: u, password: p }, '', null, 12000);
    if (!probe || !probe.user_info || Number(probe.user_info.auth) !== 1) {
      throw new Error('Identifiants Xtream refusés par le fournisseur.');
    }
    await saveConfig(cleanUrl, u, p);
    return { baseUrl: cleanUrl, status: probe.user_info.status || 'Active' };
  }

  function toNum(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }

  function extractYear(name, rawYear) {
    if (rawYear) {
      var m = /(\d{4})/.exec(String(rawYear));
      if (m) return m[1];
    }
    var m2 = /\b((?:19|20)\d{2})\b/.exec(String(name || ''));
    return m2 ? m2[1] : null;
  }

  // ---------------------------------------------------------------------------
  // Langue / Sous-titres : portage ES2017 de src/shared/languages.ts (tags
  // fournisseur dans le nom puis la catégorie). Garder les deux en phase.
  // ---------------------------------------------------------------------------
  var LANG_STRONG = {
    VF: ['fr'], VFF: ['fr'], VFQ: ['fr'], VFI: ['fr'], VF2: ['fr'], TRUEFRENCH: ['fr'],
    VO: ['vo'], VOST: ['vo', 'subs'], VOSTFR: ['vo', 'subs'], VOSTFRA: ['vo', 'subs'],
    VOSTF: ['vo', 'subs'], STFR: ['vo', 'subs'], SUBFR: ['vo', 'subs'], SUBFRENCH: ['vo', 'subs'],
    MULTI: ['multi'], MULTIAUDIO: ['multi'], MULTILANG: ['multi'], MULTIVF: ['multi']
  };
  var LANG_WEAK = { FR: 'fr', FRENCH: 'fr', EN: 'vo', ENG: 'vo', ENGLISH: 'vo', US: 'vo', UK: 'vo' };
  var LANG_WEAK_BRACKET_ONLY = { US: true, UK: true };
  var LANG_OPENERS = '[({|/+';
  var LANG_CLOSERS = '])}|/+';
  var LANG_YEAR = /^(19|20)\d{2}$/;
  var LANG_WORD = /[0-9A-Za-z\u00AA\u00B5\u00BA\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u0370-\u03FF\u0400-\u04FF]+/g;

  function langTokenize(str) {
    var out = [];
    var m;
    LANG_WORD.lastIndex = 0;
    while ((m = LANG_WORD.exec(str)) !== null) {
      out.push({ text: m[0], upper: m[0].toUpperCase(), start: m.index, end: m.index + m[0].length });
    }
    return out;
  }

  function langCharBefore(str, i) {
    var j = i - 1;
    while (j >= 0 && str[j] === ' ') j--;
    return j >= 0 ? str[j] : '';
  }

  function langCharAfter(str, i) {
    var j = i;
    while (j < str.length && str[j] === ' ') j++;
    return j < str.length ? str[j] : '';
  }

  function langResolve(sig) {
    var subFr = Boolean(sig.subs);
    if (sig.multi || (sig.fr && sig.vo)) return { audio: 'multi', subFr: subFr };
    if (sig.fr) return { audio: 'fr', subFr: subFr };
    if (sig.vo) return { audio: 'vo', subFr: subFr };
    return { audio: null, subFr: subFr };
  }

  function langParseDetailed(name) {
    var str = name == null ? '' : String(name);
    var tokens = langTokenize(str);
    var strong = {};
    var weak = {};
    var allCaps = str === str.toUpperCase();
    var seenYear = false;
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      var next = tokens[i + 1];
      if (t.upper === 'VERSION' && next) {
        if (/^FRAN[CÇ]AISE$/.test(next.upper)) strong.fr = true;
        else if (next.upper === 'ORIGINALE') strong.vo = true;
      }
      if (t.upper === 'DUAL' && next && next.upper === 'AUDIO') strong.multi = true;
      var st = Object.prototype.hasOwnProperty.call(LANG_STRONG, t.upper) ? LANG_STRONG[t.upper] : null;
      if (st) st.forEach(function (sg) { strong[sg] = true; });
      var wk = Object.prototype.hasOwnProperty.call(LANG_WEAK, t.upper) ? LANG_WEAK[t.upper] : null;
      if (wk) {
        var before = langCharBefore(str, t.start);
        var after = langCharAfter(str, t.end);
        var bracketed = before !== '' && LANG_OPENERS.indexOf(before) >= 0 && after !== '' && LANG_CLOSERS.indexOf(after) >= 0;
        var prefix = i === 0 && after !== '' && '-|:].'.indexOf(after) >= 0;
        var bracketOnly = Boolean(LANG_WEAK_BRACKET_ONLY[t.upper]);
        var afterYear = !bracketOnly && seenYear;
        var lastCaps = !bracketOnly && i === tokens.length - 1 && i > 0 && t.text === t.upper && !allCaps;
        if (bracketed || prefix || afterYear || lastCaps) weak[wk] = true;
      }
      if (LANG_YEAR.test(t.text) && i > 0) seenYear = true;
    }
    var strongTags = langResolve(strong);
    if (strongTags.audio || strongTags.subFr) {
      return { tags: { audio: strongTags.audio || 'vo', subFr: strongTags.subFr }, strength: 2 };
    }
    var weakTags = langResolve(weak);
    if (weakTags.audio) return { tags: weakTags, strength: 1 };
    return { tags: { audio: null, subFr: false }, strength: 0 };
  }

  function languageTagsFor(name, categoryName, categoryParsed) {
    var n = langParseDetailed(name);
    if (n.strength === 2) return n.tags;
    var c = categoryParsed || langParseDetailed(categoryName);
    if (c.strength === 2) return c.tags;
    if (n.strength === 1) return n.tags;
    return c.tags;
  }

  function languageBadgeLabel(tags) {
    if (tags.audio === 'multi') return 'MULTI';
    if (tags.audio === 'fr') return 'VF';
    if (tags.audio === 'vo') return tags.subFr ? 'VOSTFR' : 'VO';
    return tags.subFr ? 'ST FR' : null;
  }

  // catLang: langParseDetailed(categoryName) computed once per category id,
  // so a catalogue of thousands of streams does not re-parse the same
  // category name for every item.
  function withLang(item, catLang) {
    var tags = languageTagsFor(item.title, item.categoryName, catLang && catLang[item.categoryId]);
    item.langAudio = tags.audio;
    item.subFr = tags.subFr;
    item.lang = languageBadgeLabel(tags);
    return item;
  }

  // « VF » et « VO » gardent aussi les MULTI ; « Multi » seulement les MULTI.
  function matchesLang(item, audio, subFr) {
    if (audio) {
      var ok = item.langAudio === audio || (audio !== 'multi' && item.langAudio === 'multi');
      if (!ok) return false;
    }
    if (subFr && !item.subFr) return false;
    return true;
  }

  /* --- Catalogue copy kept on the TV. Every failure falls back to the network. --- */

  // Identifies the account without writing its URL or username to disk.
  function ownerTag(cfg) {
    var str = cfg.baseUrl + '\n' + cfg.username;
    var h1 = 0x811c9dc5, h2 = 5381;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = (Math.imul(h2, 33) + c) >>> 0;
    }
    return h1.toString(16) + '-' + h2.toString(16);
  }

  /** Run one request on the store; resolves null on any error, or after DB_TIMEOUT_MS. */
  function diskRun(mode, makeRequest) {
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { resolve(null); }, DB_TIMEOUT_MS);
      var finish = function (value) { clearTimeout(timer); resolve(value); };
      try {
        if (!window.indexedDB) { finish(null); return; }
        var open = window.indexedDB.open(DB_NAME, 1);
        open.onupgradeneeded = function () { open.result.createObjectStore(DB_STORE); };
        open.onerror = function () { finish(null); };
        open.onsuccess = function () {
          var db = open.result;
          var end = function (value) { db.close(); finish(value); };
          try {
            var tx = db.transaction(DB_STORE, mode);
            var req = makeRequest(tx.objectStore(DB_STORE));
            tx.oncomplete = function () { end(req.result === undefined ? null : req.result); };
            tx.onabort = tx.onerror = function () { end(null); };
          } catch (_e) { end(null); }
        };
      } catch (_e2) { finish(null); }
    });
  }

  function diskClear() {
    return diskRun('readwrite', function (store) { return store.clear(); });
  }

  function isFull(kind) {
    return Boolean(cache[FIELDS[kind].items] && cache[FIELDS[kind].cats]);
  }

  function setFull(kind, cats, items, fetchedAt) {
    var f = FIELDS[kind];
    cache[f.cats] = cats;
    cache[f.items] = items;
    cache.fetchedAt[kind] = fetchedAt;
    delete cache.partial[kind];
    if (kind === 'series') rememberCovers(items);
  }

  function rememberCovers(items) {
    for (var i = 0; i < items.length; i++) {
      if (items[i].image) cache.seriesCoverById[items[i].id] = items[i].image;
    }
  }

  /** Bring the saved catalogue into memory, once per account and kind. */
  function loadFromDisk(cfg, kind) {
    if (isFull(kind)) return Promise.resolve();
    if (!cache.diskRead[kind]) {
      var gen = generation;
      cache.diskRead[kind] = diskRun('readonly', function (store) { return store.get(kind); }).then(function (rec) {
        if (gen !== generation || isFull(kind)) return;
        if (
          rec && rec.format === CATALOG_FORMAT && rec.owner === ownerTag(cfg) &&
          Array.isArray(rec.cats) && Array.isArray(rec.items) && rec.items.length > 0
        ) {
          setFull(kind, rec.cats, rec.items, Number(rec.fetchedAt) || 0);
        }
      });
    }
    return cache.diskRead[kind];
  }

  function mapCategories(raw) {
    return (Array.isArray(raw) ? raw : []).map(function (c) {
      return { id: String(c.category_id || ''), name: String(c.category_name || 'Sans catégorie') };
    });
  }

  function mapItems(cfg, kind, raw, cats) {
    var names = {};
    var catLang = {};
    for (var i = 0; i < cats.length; i++) {
      names[cats[i].id] = cats[i].name;
      if (kind !== 'live') catLang[cats[i].id] = langParseDetailed(cats[i].name);
    }
    return (Array.isArray(raw) ? raw : []).map(function (s) {
      var cid = String(s.category_id || '');
      if (kind === 'live') {
        return {
          id: toNum(s.stream_id),
          title: String(s.name || 'Chaîne'),
          image: sanitizeImgUrl(s.stream_icon, cfg),
          categoryId: cid,
          categoryName: names[cid] || ''
        };
      }
      var rating = toNum(s.rating_5based ? Number(s.rating_5based) * 2 : s.rating);
      if (kind === 'series') {
        return withLang({
          id: toNum(s.series_id),
          title: String(s.name || 'Série'),
          image: sanitizeImgUrl(s.cover, cfg),
          categoryId: cid,
          categoryName: names[cid] || '',
          rating: rating,
          year: extractYear(s.name, s.releaseDate || s.year),
          added: toNum(s.last_modified),
          plot: s.plot || null,
          genre: s.genre || null,
          local: false
        }, catLang);
      }
      return withLang({
        id: toNum(s.stream_id),
        title: String(s.name || 'Film'),
        image: sanitizeImgUrl(s.stream_icon, cfg),
        categoryId: cid,
        categoryName: names[cid] || '',
        rating: rating,
        year: extractYear(s.name, s.year),
        added: toNum(s.added),
        containerExtension: sanitizeExt(s.container_extension),
        local: false
      }, catLang);
    });
  }

  function notifyCatalog(kind) {
    try {
      window.dispatchEvent(new CustomEvent('tv2026:catalog', { detail: { kind: kind } }));
    } catch (_e) {}
  }

  // One catalogue request at a time: low-end TVs (Samsung TU7000) run out of
  // memory or hit HTTP 429 when the big catalogues load in parallel.
  function enqueue(work) {
    var job = cache.queue.then(work);
    cache.queue = job.catch(function () {});
    return job;
  }

  /** Download the complete list of one kind, then save it on the TV. Shared while in flight. */
  function downloadKind(cfg, kind) {
    if (cache.inFlight[kind]) return cache.inFlight[kind];
    var f = FIELDS[kind];
    var gen = generation;
    var job = enqueue(async function () {
      if (gen !== generation) return;
      var known = cache.partial[kind];
      var cats = known ? known.cats : mapCategories(await callXtream(cfg, f.catAction, null, 20000));
      if (gen !== generation) return;
      var items = mapItems(cfg, kind, await callXtream(cfg, f.listAction, null, 45000), cats);
      if (gen !== generation) return;
      // A hiccup answering an empty list must not wipe a good catalogue.
      if (items.length === 0 && isFull(kind) && cache[f.items].length > 0) {
        throw new Error('Le fournisseur IPTV a renvoyé un catalogue vide.');
      }
      var now = Date.now();
      setFull(kind, cats, items, now);
      if (items.length > 0) {
        void diskRun('readwrite', function (store) {
          return store.put(
            { format: CATALOG_FORMAT, owner: ownerTag(cfg), fetchedAt: now, cats: cats, items: items },
            kind
          );
        });
      }
      notifyCatalog(kind);
    });
    cache.inFlight[kind] = job;
    var release = function () {
      if (cache.inFlight[kind] === job) delete cache.inFlight[kind];
    };
    job.then(release, release);
    return job;
  }

  /** Renew an old catalogue behind the screen, never while a video is playing. */
  function refreshIfStale(cfg, kind) {
    var now = Date.now();
    var age = now - (cache.fetchedAt[kind] || 0);
    // A negative age means the TV clock moved back: treat the copy as old.
    if (age >= 0 && age < CATALOG_TTL_MS) return;
    if (cache.refreshTimer[kind] || cache.inFlight[kind] || now < (cache.retryAt[kind] || 0)) return;
    cache.refreshTimer[kind] = setTimeout(function () {
      delete cache.refreshTimer[kind];
      if (window.TV2026Player && window.TV2026Player.isActive()) return;
      downloadKind(cfg, kind).catch(function () {
        cache.retryAt[kind] = Date.now() + REFRESH_RETRY_MS;
      });
    }, REFRESH_DELAY_MS);
  }

  async function ensureKindLoaded(cfg, kind) {
    await loadFromDisk(cfg, kind);
    if (isFull(kind)) refreshIfStale(cfg, kind);
    else await downloadKind(cfg, kind);
  }

  /**
   * First launch: fetch a single category so the screen fills quickly, and leave the
   * complete list downloading behind. Resolves null when only the full list can answer.
   */
  function loadPartial(cfg, kind, wantedCat) {
    var f = FIELDS[kind];
    var gen = generation;
    return enqueue(async function () {
      // The complete list may have arrived while this waited its turn.
      if (gen !== generation || isFull(kind)) return null;
      var part = cache.partial[kind];
      if (!part) {
        var cats = mapCategories(await callXtream(cfg, f.catAction, null, 20000));
        if (gen !== generation || isFull(kind)) return null;
        part = cache.partial[kind] || (cache.partial[kind] = { cats: cats, lists: {} });
      }
      var tries = wantedCat ? [wantedCat] : part.cats.slice(0, 3).map(function (c) { return c.id; });
      for (var i = 0; i < tries.length; i++) {
        var catId = tries[i];
        if (!catId) continue;
        if (!part.lists[catId]) {
          var raw;
          try {
            raw = await callXtream(cfg, f.listAction, { category_id: catId }, 15000);
          } catch (_e) {
            return null;
          }
          if (gen !== generation || isFull(kind)) return null;
          // Some providers ignore category_id and answer with everything: keep only our category.
          part.lists[catId] = mapItems(cfg, kind, raw, part.cats).filter(function (it) {
            return it.categoryId === catId;
          });
          if (kind === 'series') rememberCovers(part.lists[catId]);
        }
        if (part.lists[catId].length > 0) {
          return { categoryId: catId, cats: part.cats, items: part.lists[catId] };
        }
      }
      return null;
    });
  }

  function safeDecode(str) {
    try { return decodeURIComponent(str); } catch (_e) { return str; }
  }

  function parseQuery(path) {
    var out = {};
    var qIdx = path.indexOf('?');
    if (qIdx === -1) return out;
    var parts = path.slice(qIdx + 1).split('&');
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split('=');
      if (kv[0]) out[safeDecode(kv[0])] = safeDecode(kv[1] || '');
    }
    return out;
  }

  function findInList(list, id) {
    if (!Array.isArray(list)) return null;
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].id) === Number(id)) return list[i];
    }
    return null;
  }

  /** Look an item up in the full list, or in the categories loaded so far. */
  function findItem(kind, id) {
    var part = cache.partial[kind];
    var found = findInList(cache[FIELDS[kind].items], id);
    if (found || !part) return found;
    var keys = Object.keys(part.lists);
    for (var i = 0; i < keys.length && !found; i++) found = findInList(part.lists[keys[i]], id);
    return found;
  }

  async function handleBrowse(cfg, qs) {
    var kind = qs.kind === 'series' ? 'series' : qs.kind === 'live' ? 'live' : 'movie';
    var page = Math.max(1, Number(qs.page) || 1);
    var pageSize = Math.max(1, Math.min(100, Number(qs.pageSize) || 36));
    var catId = qs.categoryId || '';
    var sortBy = qs.sortBy || '';
    var sortDir = qs.sortDir === 'asc' ? 1 : -1;

    var audio = qs.audio === 'fr' || qs.audio === 'vo' || qs.audio === 'multi' ? qs.audio : '';
    var subFr = qs.subFr === '1';
    // One category cannot answer a ranking or a language filter over the whole catalogue.
    var needsAll = qs.full === '1' || (!catId && Boolean(audio || subFr));
    var f = FIELDS[kind];
    var part = null;
    await loadFromDisk(cfg, kind);
    if (!isFull(kind) && !needsAll) {
      part = await loadPartial(cfg, kind, catId);
      // The complete list follows behind; if it fails, the next browse tries again.
      if (part) downloadKind(cfg, kind).catch(function () {});
    }
    if (!part) await ensureKindLoaded(cfg, kind);
    var cats = part ? part.cats : cache[f.cats];
    var filtered = part
      ? part.items.slice()
      : catId
        ? cache[f.items].filter(function (it) { return it.categoryId === catId; })
        : cache[f.items].slice();
    if (kind !== 'live' && (audio || subFr)) {
      filtered = filtered.filter(function (it) { return matchesLang(it, audio, subFr); });
    }

    if (sortBy === 'name') {
      filtered.sort(function (a, b) {
        return String(a.title || '').localeCompare(String(b.title || '')) * sortDir;
      });
    } else if (sortBy === 'rating') {
      filtered.sort(function (a, b) {
        return ((Number(a.rating) || 0) - (Number(b.rating) || 0)) * sortDir;
      });
    } else if (sortBy === 'year') {
      filtered.sort(function (a, b) {
        return ((Number(a.year) || 0) - (Number(b.year) || 0)) * sortDir;
      });
    } else if (sortBy === 'addedAt' || sortBy === 'lastModified') {
      filtered.sort(function (a, b) {
        return ((Number(a.added) || 0) - (Number(b.added) || 0)) * sortDir;
      });
    }

    var start = (page - 1) * pageSize;
    return {
      categories: cats,
      // Set when "Toutes" was asked but only this category is available so far.
      partialCategoryId: part && !catId ? part.categoryId : null,
      total: filtered.length,
      page: page,
      pageSize: pageSize,
      items: filtered.slice(start, start + pageSize)
    };
  }

  async function handleMovieDetail(cfg, id) {
    var item = findItem('movie', id);
    var info = {};
    var movieData = {};
    try {
      var raw = await callXtream(cfg, 'get_vod_info', { vod_id: id }, 15000);
      if (raw && raw.info && typeof raw.info === 'object') info = raw.info;
      if (raw && raw.movie_data && typeof raw.movie_data === 'object') movieData = raw.movie_data;
    } catch (_e) {}

    var prog = findProgress('movie', id);
    var title = movieData.name || info.name || (item ? item.title : ('Film #' + id));
    var ext = sanitizeExt(movieData.container_extension || (item ? item.containerExtension : 'mp4'));
    if (item && ext) item.containerExtension = ext;

    return {
      id: id,
      title: title,
      image: sanitizeImgUrl(info.movie_image || info.cover_big, cfg) || (item ? item.image : null),
      year: extractYear(title, info.releasedate || info.year || (item ? item.year : null)),
      genre: info.genre || null,
      rating: toNum(info.rating || (item ? item.rating : 0)),
      tmdbRating: null,
      plot: info.plot || info.description || null,
      director: info.director || null,
      cast: info.cast || info.actors || null,
      containerExtension: ext,
      local: false,
      favorite: isFavorite('movie', id),
      resumeSecs: computeResumeSecs(prog)
    };
  }

  async function handleSeriesDetail(cfg, id) {
    var item = findItem('series', id);
    var raw = await callXtream(cfg, 'get_series_info', { series_id: id }, 20000);
    var info = (raw && raw.info && typeof raw.info === 'object') ? raw.info : {};
    var rawEps = (raw && raw.episodes && typeof raw.episodes === 'object') ? raw.episodes : {};
    var cover = sanitizeImgUrl(info.cover, cfg) || (item ? item.image : null);
    if (cover) cache.seriesCoverById[id] = cover;

    var seasonKeys = Object.keys(rawEps).sort(function (a, b) { return Number(a) - Number(b); });
    var seasons = [];
    for (var i = 0; i < seasonKeys.length; i++) {
      var rawSn = Number(seasonKeys[i]);
      var sn = isFinite(rawSn) ? rawSn : (i + 1);
      var arr = Array.isArray(rawEps[seasonKeys[i]]) ? rawEps[seasonKeys[i]] : [];
      var eps = [];
      for (var j = 0; j < arr.length; j++) {
        var e = arr[j];
        var epId = toNum(e.id);
        var ext = sanitizeExt(e.container_extension);
        var epTitle = String(e.title || ('Épisode ' + (e.episode_num || (j + 1))));
        cache.episodeExtById[epId] = ext;
        cache.episodeTitleById[epId] = epTitle;
        var prog = findProgress('series', epId);
        eps.push({
          id: epId,
          season: sn,
          episodeNum: toNum(e.episode_num) || (j + 1),
          title: epTitle,
          containerExtension: ext,
          local: false,
          resumeSecs: computeResumeSecs(prog),
          watched: isWatched(prog)
        });
      }
      seasons.push({ seasonNumber: sn, episodes: eps });
    }

    return {
      id: id,
      title: info.name || (item ? item.title : ('Série #' + id)),
      image: cover,
      year: extractYear(info.name || (item ? item.title : ''), info.releaseDate || (item ? item.year : null)),
      genre: info.genre || (item ? item.genre : null),
      rating: toNum(info.rating || (item ? item.rating : 0)),
      plot: info.plot || (item ? item.plot : null),
      favorite: isFavorite('series', id),
      seasons: seasons
    };
  }

  async function handleSearch(cfg, q, audio, subFr) {
    var needle = String(q || '').trim().toLowerCase();
    var langOn = Boolean(audio || subFr);
    if (!needle) return { movies: [], series: [], live: [] };
    // Load sequentially to avoid spiking RAM / hitting provider rate limits on TU7000 TVs
    try { await ensureKindLoaded(cfg, 'movie'); } catch (_e1) {}
    try { await ensureKindLoaded(cfg, 'series'); } catch (_e2) {}
    try { await ensureKindLoaded(cfg, 'live'); } catch (_e3) {}
    var match = function (list, withLang) {
      if (!Array.isArray(list)) return [];
      var out = [];
      for (var i = 0; i < list.length && out.length < 30; i++) {
        if (String(list[i].title || '').toLowerCase().indexOf(needle) === -1) continue;
        if (withLang && langOn && !matchesLang(list[i], audio, subFr)) continue;
        out.push(list[i]);
      }
      return out;
    };
    return {
      movies: match(cache.movies, true),
      series: match(cache.series, true),
      live: match(cache.live, false)
    };
  }

  function handleFavoriteToggle(cfg, body) {
    var kind = body.kind === 'series' ? 'series' : body.kind === 'live' ? 'live' : 'movie';
    var id = Number(body.id);
    var want = Boolean(body.favorite);
    var item = setLocalFavorite(cfg, kind, id, want, body);
    var pending = loadPendingFavs();
    pending[kind + ':' + id] = {
      kind: kind, id: id, favorite: want, at: Date.now(),
      title: item ? item.title : '', image: item ? item.image : null
    };
    savePendingFavs(pending);
    return { ok: true, favorite: want };
  }

  function setLocalFavorite(cfg, kind, id, want, body) {
    var favs = loadFavs();
    var item = null;
    favs[kind] = favs[kind].filter(function (x) { return Number(x.id) !== id; });
    if (want) {
      var src = findItem(kind, id);
      item = {
        id: id,
        title: (src && src.title) || body.title || ('#' + id),
        image: (src && src.image) || sanitizeImgUrl(body.image, cfg) || null,
        categoryName: (src && src.categoryName) || '',
        rating: (src && src.rating) || 0,
        year: (src && src.year) || null
      };
      favs[kind].unshift(item);
    }
    saveFavs(favs);
    historyRev++;
    return item;
  }

  function putProgress(entry) {
    var list = loadProgressMap().filter(function (x) {
      return !(x.kind === entry.kind && Number(x.id) === entry.id);
    });
    list.unshift(entry);
    saveProgressList(list);
    historyRev++;
  }

  // Another provider of the PC may use the same number for another title.
  function playKey(body) { return body.type + ':' + (body.sourceId || '') + ':' + body.id; }

  function handleSaveProgress(body) {
    // A file of the PC's library: its own id means nothing here, only the title it was matched to.
    var ref = playRefs[playKey(body)] || null;
    // The same for a title of the PC never said to be one of this TV's provider.
    if ((body.type === 'library' || body.sourceId) && !ref) return { ok: true };
    var kind = ref ? ref.kind : body.type === 'episode' ? 'series' : body.type === 'live' ? 'live' : 'movie';
    var id = ref ? ref.id : Number(body.id);
    var seriesId = (ref && ref.seriesId) || (body.seriesId ? Number(body.seriesId) : null);
    var pos = Math.max(0, Math.floor(Number(body.positionSecs) || 0));
    var dur = Number(body.durationSecs) > 0 ? Math.floor(Number(body.durationSecs)) : null;
    if (!id || (kind !== 'live' && pos < 5)) return { ok: true };

    var prev = findProgress(kind, id) || ref;
    var image = null;
    if (kind === 'movie') {
      var m = findItem('movie', id);
      if (m) image = m.image;
    } else if (kind === 'series' && seriesId) {
      image = cache.seriesCoverById[seriesId] || null;
      if (!image) {
        var s = findItem('series', seriesId);
        if (s) image = s.image;
      }
    } else if (kind === 'live') {
      var ch = findItem('live', id);
      if (ch) image = ch.image;
    }
    if (!image && prev && prev.image) image = prev.image;

    putProgress({
      kind: kind,
      id: id,
      seriesId: seriesId || (prev ? prev.seriesId : null),
      title: String(body.title || (prev && prev.title) || ('#' + id)),
      image: image,
      containerExtension: (kind === 'series' ? cache.episodeExtById[id] : null) || (prev && prev.containerExtension) || null,
      positionSecs: pos,
      durationSecs: dur,
      updatedAt: Date.now(),
      dirty: kind !== 'live'
    });
    return { ok: true };
  }

  /* --- History and favorites shared with the PC ---
   * In PC mode every change is also written here, so the copy is ready the moment
   * the PC goes off. Changes the PC has not seen (`dirty` progress, pending
   * favorites) are sent at the next sync, whose answer then replaces the copy. */

  /** The PC stored a playback position: `entry` is its row, under the provider's id. */
  function mirrorProgress(body, entry) {
    if (!entry || !Number(entry.id) || !entry.kind) return;
    var row = Object.assign({}, entry, { id: Number(entry.id), updatedAt: Date.now() });
    playRefs[playKey(body)] = row;
    putProgress(row);
  }

  /** The PC did not answer: keep the position here, if we know which title it is. */
  function keepProgress(body) {
    if (body && playRefs[playKey(body)]) handleSaveProgress(body);
  }

  /** `res.shared` false: a title of another provider of the PC, whose number means nothing here. */
  function mirrorFavorite(body, res) {
    if (res && res.shared === false) return;
    var kind = body.kind === 'series' ? 'series' : body.kind === 'live' ? 'live' : 'movie';
    var id = Number(body.id);
    setLocalFavorite(loadConfig(), kind, id, Boolean(body.favorite), body);
    var pending = loadPendingFavs();
    delete pending[kind + ':' + id];
    savePendingFavs(pending);
  }

  // Entries saved by a version without sync: the PC has never seen them.
  function adoptLegacyHistory() {
    try {
      if (localStorage.getItem(SYNC_KEY)) return;
    } catch (_e) { return; }
    var list = loadProgressMap();
    list.forEach(function (x) { if (x.kind !== 'live') x.dirty = true; });
    saveProgressList(list);
    var favs = loadFavs();
    var pending = loadPendingFavs();
    Object.keys(favs).forEach(function (kind) {
      favs[kind].forEach(function (f, i) {
        var key = kind + ':' + f.id;
        if (!pending[key]) {
          pending[key] = { kind: kind, id: Number(f.id), favorite: true, at: Date.now() - i, title: f.title, image: f.image };
        }
      });
    });
    savePendingFavs(pending);
    try { localStorage.setItem(SYNC_KEY, '1'); } catch (_e2) {}
  }

  // The PC refuses bodies over 32 KB.
  function forWire(entry) {
    return Object.assign({}, entry, {
      title: String(entry.title || '').slice(0, 180),
      image: entry.image && entry.image.length <= 300 ? entry.image : null
    });
  }

  function applySnapshot(res) {
    // The PC keeps no recent channels: those of the TV stay, at their place by date.
    var live = loadProgressMap().filter(function (x) { return x.kind === 'live'; });
    var merged = [];
    res.progress.forEach(function (p) {
      while (live.length && live[0].updatedAt > p.updatedAt) merged.push(live.shift());
      merged.push(p);
    });
    saveProgressList(merged.concat(live));
    var before = loadFavs();
    var next = {};
    ['movie', 'series', 'live'].forEach(function (kind) {
      var known = {};
      before[kind].forEach(function (f) { known[f.id] = f; });
      next[kind] = ((res.favorites && res.favorites[kind]) || []).map(function (f) {
        return Object.assign({ categoryName: '', rating: 0, year: null }, known[f.id], f);
      });
    });
    saveFavs(next);
  }

  var syncing = null;
  /** `post(path, body)` talks to the PC. Resolves how many changes the PC took from this TV. */
  function syncHistory(post) {
    if (!syncing) {
      var done = function () { syncing = null; };
      syncing = runSync(post);
      syncing.then(done, done);
    }
    return syncing;
  }

  async function runSync(post) {
    adoptLegacyHistory();
    var applied = 0;
    for (var round = 0; round < 60; round++) {
      var rev = historyRev;
      var dirty = loadProgressMap().filter(function (x) { return x.dirty; });
      var pending = loadPendingFavs();
      var favKeys = Object.keys(pending);
      var sent = dirty.slice(0, 15);
      var sentFavs = favKeys.slice(0, 15).map(function (k) { return pending[k]; });
      var res = await post('/api/tizen/sync', {
        now: Date.now(),
        progress: sent.map(forWire),
        favorites: sentFavs.map(forWire)
      });
      if (!res || !Array.isArray(res.progress)) break;
      applied += Number(res.applied) || 0;

      // Anything changed here meanwhile stays to be sent.
      sent.forEach(function (x) { x.dirty = false; });
      saveProgressList(loadProgressMap());
      var left = loadPendingFavs();
      sentFavs.forEach(function (f) {
        var k = f.kind + ':' + f.id;
        if (left[k] && left[k].at === f.at && left[k].favorite === f.favorite) delete left[k];
      });
      savePendingFavs(left);

      if (rev === historyRev && dirty.length <= sent.length && favKeys.length <= sentFavs.length) {
        applySnapshot(res);
        break;
      }
    }
    return { applied: applied };
  }

  function resetHistory() {
    saveProgressList([]);
    saveFavs({ movie: [], series: [], live: [] });
    savePendingFavs({});
    playRefs = {};
    historyRev++;
  }

  async function handleMediaLink(cfg, body) {
    var type = body.type;
    var id = Number(body.id);
    var u = encodeURIComponent(cfg.username);
    var p = encodeURIComponent(cfg.password);

    if (type === 'library') {
      throw new Error('Les fichiers de la Bibliothèque locale nécessitent le PC allumé.');
    }
    if (type === 'live') {
      var ch = findItem('live', id);
      return {
        title: (ch && ch.title) || ('Chaîne #' + id),
        local: false,
        directXtream: true,
        streamUrl: cfg.baseUrl + '/live/' + u + '/' + p + '/' + id + '.ts',
        fallbackStreamUrl: cfg.baseUrl + '/live/' + u + '/' + p + '/' + id + '.m3u8',
        resumeSecs: 0,
        needsAudioTranscode: false
      };
    }
    if (type === 'episode') {
      var epProg = findProgress('series', id);
      if (!cache.episodeExtById[id] && body.seriesId) {
        try {
          await handleSeriesDetail(cfg, Number(body.seriesId));
        } catch (_e) {}
      }
      var epExt = cache.episodeExtById[id] || (epProg && epProg.containerExtension) || 'mp4';
      return {
        title: cache.episodeTitleById[id] || (epProg && epProg.title) || ('Épisode #' + id),
        local: false,
        directXtream: true,
        streamUrl: cfg.baseUrl + '/series/' + u + '/' + p + '/' + id + '.' + sanitizeExt(epExt),
        resumeSecs: computeResumeSecs(epProg),
        needsAudioTranscode: false
      };
    }
    // movie
    var mv = findItem('movie', id);
    var ext = mv && mv.containerExtension ? mv.containerExtension : null;
    var title = mv ? mv.title : ('Film #' + id);
    if (!ext) {
      try {
        var det = await handleMovieDetail(cfg, id);
        ext = det.containerExtension;
        title = det.title;
      } catch (_e) {
        ext = 'mp4';
      }
    }
    var mProg = findProgress('movie', id);
    return {
      title: title,
      local: false,
      directXtream: true,
      streamUrl: cfg.baseUrl + '/movie/' + u + '/' + p + '/' + id + '.' + sanitizeExt(ext),
      resumeSecs: computeResumeSecs(mProg),
      needsAudioTranscode: false
    };
  }

  async function handleApi(method, path, body) {
    var cfg = loadConfig();
    if (!cfg) {
      var err = new Error('Connexion TV non configurée.');
      err.code = 401;
      throw err;
    }
    var basePath = path.split('?')[0];
    var qs = parseQuery(path);

    if (method === 'GET' && basePath === '/api/library') {
      return { movies: [], series: [], others: [], standaloneOffline: true };
    }
    if (method === 'GET' && basePath === '/api/resume') {
      var items = loadProgressMap().filter(function (x) {
        return x.kind === 'live' || (x.positionSecs > 0 && !isWatched(x));
      }).slice(0, RESUME_SHOWN);
      return { items: items };
    }
    if (method === 'GET' && basePath === '/api/favorites') {
      var f = loadFavs();
      return { movies: f.movie, series: f.series, live: f.live };
    }
    if (method === 'GET' && basePath === '/api/browse') {
      return handleBrowse(cfg, qs);
    }
    if (method === 'GET' && basePath === '/api/movie') {
      return handleMovieDetail(cfg, Number(qs.id));
    }
    if (method === 'GET' && basePath === '/api/series') {
      return handleSeriesDetail(cfg, Number(qs.id));
    }
    if (method === 'GET' && basePath === '/api/search') {
      var sAudio = qs.audio === 'fr' || qs.audio === 'vo' || qs.audio === 'multi' ? qs.audio : '';
      return handleSearch(cfg, qs.q || '', sAudio, qs.subFr === '1');
    }
    if (method === 'POST' && basePath === '/api/refresh') {
      var target = body && FIELDS[body.target] ? body.target : 'movie';
      await downloadKind(cfg, target);
      return { ok: true };
    }
    if (method === 'POST' && basePath === '/api/favorite') {
      return handleFavoriteToggle(cfg, body || {});
    }
    if (method === 'POST' && basePath === '/api/progress') {
      return handleSaveProgress(body || {});
    }
    if (method === 'POST' && basePath === '/api/media-link') {
      return handleMediaLink(cfg, body || {});
    }
    if (method === 'POST' && basePath === '/api/download') {
      throw new Error('Le téléchargement nécessite le PC allumé.');
    }
    if (method === 'POST' && (basePath === '/api/hls/start' || basePath === '/api/hls/stop')) {
      throw new Error('Conversion audio/vidéo indisponible quand le PC est éteint.');
    }
    throw new Error('Action non disponible en mode TV.');
  }

  async function importEncryptedFromPc(box, otaKey) {
    if (
      !box ||
      typeof box.iv !== 'string' ||
      typeof box.ct !== 'string' ||
      typeof otaKey !== 'string' ||
      otaKey.length < 32 ||
      !window.crypto ||
      !window.crypto.subtle
    ) {
      return { ok: false, changed: false, hadBefore: false };
    }
    try {
      var hmacKey = await window.crypto.subtle.importKey(
        'raw',
        encodeUtf8(otaKey),
        { name: 'HMAC', hash: { name: 'SHA-256' } },
        false,
        ['sign']
      );
      var keyBytes = await window.crypto.subtle.sign(
        'HMAC',
        hmacKey,
        encodeUtf8('tv2026-tizen-direct-config-v1')
      );
      var key = await window.crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
      var plainBuf = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: b64ToBytes(box.iv) },
        key,
        b64ToBytes(box.ct)
      );
      var parsed = JSON.parse(decodeUtf8(plainBuf));
      if (!isValidConfigObj(parsed)) return { ok: false, changed: false, hadBefore: false };
      var normUrl = normalizeBaseUrl(parsed.baseUrl);
      var normUser = String(parsed.username).trim();
      var normPass = String(parsed.password || '').trim();
      var prev = loadConfig();
      var hadBefore = Boolean(prev);
      var changed = !prev || prev.baseUrl !== normUrl || prev.username !== normUser || prev.password !== normPass;
      if (changed) await saveConfig(normUrl, normUser, normPass);
      return { ok: true, changed: changed, hadBefore: hadBefore };
    } catch (_e) {
      return { ok: false, changed: false, hadBefore: false };
    }
  }

  window.TV2026Xtream = {
    normalizeBaseUrl: normalizeBaseUrl,
    hydrateConfig: hydrateConfig,
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    importEncryptedFromPc: importEncryptedFromPc,
    clearConfig: clearConfig,
    clearCache: clearCache,
    testAndSave: testAndSave,
    handleApi: handleApi,
    mirrorProgress: mirrorProgress,
    keepProgress: keepProgress,
    mirrorFavorite: mirrorFavorite,
    syncHistory: syncHistory,
    languageTagsFor: languageTagsFor
  };
})();
