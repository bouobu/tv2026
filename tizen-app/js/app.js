/* TV2026 Samsung Tizen 5.5 TV App (strict ES2017 for Chromium 69). */
(function () {
  var S = {
    section: 'home',
    selectedCat: '',
    partialCat: '',
    selectedCats: { movies: '', series: '', live: '' },
    sort: { movies: 'addedAt:desc', series: 'lastModified:desc', live: 'number:asc' },
    lang: { movies: '', series: '' },
    subFr: { movies: false, series: false },
    categories: [],
    items: [],
    total: 0,
    page: 1,
    library: null,
    resume: null,
    favorites: null,
    searchQuery: '',
    guideQuery: '',
    searchMode: 'all',
    searchLang: '',
    searchSubFr: false,
    detailOpen: false,
    catOpen: false,
    manualDirect: false,
    loadSeq: 0,
    detailSeq: 0,
    searchSeq: 0,
    lastGridFocus: null,
    lastPageFocus: null
  };

  // Langue filter (same values as the PC: « VF » and « VO » also keep MULTI).
  var LANG_OPTIONS = [['', 'Toutes'], ['fr', 'VF'], ['vo', 'VO'], ['multi', 'Multi']];

  var SORT_OPTIONS = {
    movies: [
      ['addedAt:desc', 'Récents'],
      ['rating:desc', 'Mieux notés'],
      ['year:desc', 'Par année'],
      ['name:asc', 'Titre A→Z']
    ],
    series: [
      ['lastModified:desc', 'Récents'],
      ['rating:desc', 'Mieux notées'],
      ['year:desc', 'Par année'],
      ['name:asc', 'Titre A→Z']
    ],
    live: [
      ['number:asc', 'Ordre'],
      ['name:asc', 'Nom A→Z']
    ]
  };

  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function safeImgUrl(u) {
    if (!u || typeof u !== 'string') return '';
    var trimmed = u.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.charAt(0) === '/') {
      var cfg = window.TV2026Api.loadConfig();
      return cfg ? (cfg.serverUrl + trimmed) : '';
    }
    return '';
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h > 0 ? (h < 10 ? '0' : '') + h + ':' : '') + (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function fmtSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1).replace('.', ',') + ' Go';
    return Math.round(bytes / 1048576) + ' Mo';
  }

  var toastTimer = null;
  function toast(msg) {
    var box = el('toast');
    box.textContent = msg;
    box.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.classList.add('hidden'); }, 3200);
  }

  function registerSamsungKeys() {
    try {
      if (typeof window.tizen !== 'undefined' && window.tizen.tvinputdevice) {
        var keys = [
          'MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop',
          'MediaRewind', 'MediaFastForward',
          'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue'
        ];
        for (var i = 0; i < keys.length; i++) {
          try { window.tizen.tvinputdevice.registerKey(keys[i]); } catch (_e) {}
        }
      }
    } catch (_e2) {}
  }

  /* --- Platform helpers (Samsung Tizen / LG webOS / desktop preview) --- */
  function isBackKey(k) {
    return k === 10009 || k === 461 || k === 27;
  }

  function exitApp() {
    try {
      if (typeof window.tizen !== 'undefined' && window.tizen && window.tizen.application) {
        window.tizen.application.getCurrentApplication().exit();
        return;
      }
    } catch (_e) {}
    try {
      if (typeof window.webOS !== 'undefined' && window.webOS && typeof window.webOS.platformBack === 'function') {
        window.webOS.platformBack();
        return;
      }
    } catch (_e2) {}
    try { window.close(); } catch (_e3) {}
  }

  /* --- Spatial D-Pad navigation --- */
  function getActiveScope() {
    if (window.TV2026Player.isActive()) return el('playerOsd');
    if (S.catOpen) return el('catOverlay');
    if (S.detailOpen) return el('detailOverlay');
    if (!el('pairScreen').classList.contains('hidden')) return el('pairScreen');
    return el('appShell');
  }

  function getFocusableIn(scope) {
    var nodes = scope.querySelectorAll('.focusable');
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.disabled) continue;
      var r = n.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push(n);
    }
    return out;
  }

  // Parts of a screen the D-pad goes through one at a time. A scrolled list also has rows
  // hidden under the header: without this, they would compete with the header buttons.
  function navZone(n) {
    return n.closest('.header-filters, .content-scroll, .cat-scroll, .season-col, .ep-col');
  }

  function isColumn(zone) {
    return Boolean(zone) && (zone.classList.contains('season-col') || zone.classList.contains('ep-col'));
  }

  function sameRow(a, b) {
    var overlap = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
    return overlap > Math.min(a.height, b.height) * 0.25;
  }

  // Space between two spans, 0 when they overlap; the distance of the centres breaks ties.
  function spanDistance(aStart, aSize, bStart, bSize) {
    var gap = Math.max(0, bStart - (aStart + aSize), aStart - (bStart + bSize));
    return gap * 10000 + Math.abs(aStart + aSize / 2 - bStart - bSize / 2);
  }

  function closestOf(list, distance) {
    var best = null;
    var bestDist = Infinity;
    for (var i = 0; i < list.length; i++) {
      var d = distance(list[i].r);
      if (d < bestDist) { bestDist = d; best = list[i]; }
    }
    return best;
  }

  // Where the D-pad enters the page: the element it was left from, else the first one
  // (not a text field: focusing it opens the on-screen keyboard).
  function pageEntry(all) {
    var rail = el('sidebar');
    var page = all.filter(function (n) { return !rail.contains(n); });
    if (page.indexOf(S.lastPageFocus) !== -1) return S.lastPageFocus;
    var box = el('contentScroll');
    return page.find(function (n) { return box.contains(n) && n.tagName !== 'INPUT'; }) || page[0] || null;
  }

  function railEntry(all) {
    var rail = el('sidebar');
    var items = all.filter(function (n) { return rail.contains(n); });
    return items.length ? rail.querySelector('.nav-btn.active') || items[0] : null;
  }

  // Up/down: the next row, then the closest element in it.
  function findVertical(items, cur, dir) {
    var down = dir === 'down';
    var next = items.filter(function (it) {
      var dy = it.r.top + it.r.height / 2 - cur.r.top - cur.r.height / 2;
      return (down ? dy > 0 : dy < 0) && !sameRow(cur.r, it.r);
    });
    var inZone = next.filter(function (it) { return it.zone === cur.zone; });
    // Past the last season, down must not land on an episode beside it.
    var pool = inZone.length ? inZone : next.filter(function (it) { return !(isColumn(cur.zone) && isColumn(it.zone)); });
    var first = closestOf(pool, function (r) { return spanDistance(cur.r.top, cur.r.height, r.top, r.height); });
    if (!first) return null;
    var row = pool.filter(function (it) { return it.zone === first.zone && sameRow(first.r, it.r); });
    return closestOf(row, function (r) { return spanDistance(cur.r.left, cur.r.width, r.left, r.width); });
  }

  // Left/right: stay on the row; seasons and episodes are two columns side by side.
  function findHorizontal(items, cur, dir) {
    var next = items.filter(function (it) {
      var dx = it.r.left + it.r.width / 2 - cur.r.left - cur.r.width / 2;
      return dir === 'right' ? dx > 10 : dx < -10;
    });
    var row = next.filter(function (it) { return it.zone === cur.zone && sameRow(cur.r, it.r); });
    if (row.length) {
      return closestOf(row, function (r) { return spanDistance(cur.r.left, cur.r.width, r.left, r.width); });
    }
    if (!isColumn(cur.zone)) return null;
    var beside = next.filter(function (it) { return it.zone !== cur.zone && isColumn(it.zone); });
    var line = closestOf(beside, function (r) { return spanDistance(cur.r.top, cur.r.height, r.top, r.height); });
    if (!line) return null;
    // An episode and its download button share a line: enter by the nearer one.
    return closestOf(beside.filter(function (it) { return sameRow(line.r, it.r); }), function (r) {
      return spanDistance(cur.r.left, cur.r.width, r.left, r.width);
    });
  }

  function moveFocus(dir) {
    var scope = getActiveScope();
    var all = getFocusableIn(scope);
    if (all.length === 0) return;
    var cur = document.activeElement;
    var inShell = scope === el('appShell');
    var best = null;
    if (!cur || all.indexOf(cur) === -1) {
      // The selected element is gone (list redrawn): back into the page, not to the menu.
      best = (inShell && (pageEntry(all) || railEntry(all))) || all[0];
    } else {
      var rail = el('sidebar');
      var fromRail = rail.contains(cur);
      // Only left/right cross between the side menu and the page.
      if (fromRail && dir === 'right') {
        best = pageEntry(all);
      } else if (!fromRail || dir !== 'left') {
        var items = all.filter(function (n) {
          return n !== cur && rail.contains(n) === fromRail;
        }).map(function (n) {
          return { n: n, r: n.getBoundingClientRect(), zone: navZone(n) };
        });
        var from = { r: cur.getBoundingClientRect(), zone: navZone(cur) };
        var hit = dir === 'up' || dir === 'down' ? findVertical(items, from, dir) : findHorizontal(items, from, dir);
        best = hit && hit.n;
        if (!best && inShell && dir === 'left') {
          best = railEntry(all);
          if (best) S.lastPageFocus = cur;
        }
      }
    }
    if (best) {
      best.focus();
      try { best.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (_e) {}
    }
  }

  /* --- Pairing & Standalone Xtream screen --- */
  function selectPairTab(tab) {
    var isDirect = tab === 'direct';
    el('tabPc').classList.toggle('active', !isDirect);
    el('tabDirect').classList.toggle('active', isDirect);
    el('pairPcPane').classList.toggle('hidden', isDirect);
    el('pairDirectPane').classList.toggle('hidden', !isDirect);
    if (isDirect) el('directUrl').focus();
    else el('pairPin').focus();
  }

  function showPairScreen(errMsg, initialTab) {
    S.catOpen = false;
    S.detailOpen = false;
    S.detailSeq++;
    S.loadSeq++;
    el('catOverlay').classList.add('hidden');
    el('detailOverlay').classList.add('hidden');
    el('appShell').classList.add('hidden');
    el('pairScreen').classList.remove('hidden');
    el('pairErr').textContent = errMsg || '';
    el('directErr').textContent = '';

    var cfg = window.TV2026Api.loadConfig();
    if (cfg && cfg.serverUrl) {
      var m = /^https?:\/\/([^:/]+)(?::(\d+))?/i.exec(cfg.serverUrl);
      if (m) {
        el('pairHost').value = m[1];
        if (m[2]) el('pairPort').value = m[2];
      }
    }

    var dCfg = window.TV2026Xtream ? window.TV2026Xtream.loadConfig() : null;
    if (dCfg) {
      el('directUrl').value = dCfg.baseUrl;
      el('directUser').value = dCfg.username;
      el('directPass').value = '';
      el('directPass').placeholder = 'Mot de passe enregistré (laisser vide pour conserver)';
      el('directClear').classList.remove('hidden');
    } else {
      el('directPass').value = '';
      el('directPass').placeholder = 'votre_mot_de_passe';
      el('directClear').classList.add('hidden');
    }

    selectPairTab(initialTab || (window.TV2026Api.isDirectMode() && !cfg ? 'direct' : 'pc'));
  }

  function refreshModeUi() {
    var isDirect = window.TV2026Api.isDirectMode();
    var hasPc = Boolean(window.TV2026Api.loadConfig());
    var hasDirect = window.TV2026Api.hasDirectConfig();
    var badge = el('serverBadge');
    if (isDirect) {
      badge.textContent = 'TV';
      badge.classList.add('direct');
      el('serverHost').textContent = 'Connexion directe';
    } else {
      var cfg = window.TV2026Api.loadConfig();
      badge.textContent = 'Remote';
      el('serverHost').textContent = cfg ? cfg.serverUrl.replace(/^https?:\/\//i, '') : '';
      badge.classList.remove('direct');
    }
    if (badge.parentNode && badge.parentNode.classList) badge.parentNode.classList.toggle('direct', isDirect);
    var sw = el('modeSwitchBtn');
    if (isDirect && hasPc) {
      sw.textContent = 'Passer sur Remote';
      sw.classList.remove('hidden');
    } else if (!isDirect && hasDirect) {
      sw.textContent = 'Passer sur TV';
      sw.classList.remove('hidden');
    } else {
      sw.classList.add('hidden');
    }
  }

  var DIRECT_OPTOUT_KEY = 'tv2026_tizen_direct_optout_v1';

  async function syncDirectConfigFromPc() {
    if (window.TV2026Api.isDirectMode() || !window.TV2026Xtream || !window.TV2026Xtream.importEncryptedFromPc) {
      return false;
    }
    var cfg = window.TV2026Api.loadConfig();
    if (!cfg || !cfg.otaKey) return false;
    try {
      if (localStorage.getItem(DIRECT_OPTOUT_KEY) === '1') return false;
    } catch (_e) {}
    try {
      var res = await window.TV2026Api.post('/api/tizen/direct-config', {}, 5000);
      if (!res || !res.available || !res.encrypted) return false;
      var outcome = await window.TV2026Xtream.importEncryptedFromPc(res.encrypted, cfg.otaKey);
      if (outcome && outcome.ok) {
        refreshModeUi();
        if (outcome.changed) {
          toast(outcome.hadBefore
            ? 'Connexion TV mise à jour depuis le PC.'
            : 'Connexion TV configurée automatiquement depuis le PC !');
        }
        return true;
      }
    } catch (_e3) {
      // Best-effort: older PC servers or M3U-only setups simply skip standalone sync
    }
    return false;
  }

  // Once the TV holds the PC's provider account, both share history and favorites.
  async function syncWithPc() {
    if (!(await syncDirectConfigFromPc())) return;
    var res;
    try {
      res = await window.TV2026Api.syncHistory();
    } catch (_e) {
      return; // older PC, or switched off meanwhile: next time
    }
    // The page may have been drawn before the PC received what was watched without it.
    if (
      res.applied > 0 && !document.hidden && !S.detailOpen && !window.TV2026Player.isActive() &&
      (S.section === 'home' || S.section === 'resume' || S.section === 'favorites')
    ) {
      void loadSection(S.section, true, S.section === 'home' ? 'hero' : undefined);
    }
  }

  // Follows what is watched or starred on the PC while the TV stays on. Not during a
  // playback: decrypting and rewriting the whole list could make a 4K film stutter.
  setInterval(function () {
    if (
      !document.hidden && !window.TV2026Player.isActive() &&
      !window.TV2026Api.isDirectMode() && window.TV2026Api.loadConfig()
    ) void syncWithPc();
  }, 5 * 60 * 1000);

  function showAppShell(initialSection) {
    refreshModeUi();
    el('pairScreen').classList.add('hidden');
    el('appShell').classList.remove('hidden');
    var startSec = initialSection || 'home';
    var startFocus = startSec === 'home' ? 'hero' : (startSec === 'settings' ? 'mode' : undefined);
    void loadSection(startSec, true, startFocus);
    if (!startFocus) {
      var activeNav = el('sideNav').querySelector('[data-sec="' + startSec + '"]') || el('sideNav').querySelector('.nav-btn');
      if (activeNav) activeNav.focus();
    }
    startRemotePollLoop();
    if (!window.TV2026Api.isDirectMode()) {
      stopPcAutoReconnectLoop();
      void syncWithPc();
    } else {
      startPcAutoReconnectLoop(false);
    }
  }

  el('tabPc').onclick = function () { selectPairTab('pc'); };
  el('tabDirect').onclick = function () { selectPairTab('direct'); };

  // focusContent: the switch was asked from the Réglages page (not the rail), so
  // the re-rendered page takes the focus back.
  async function switchMode(focusContent) {
    var sw = el('modeSwitchBtn');
    var focusAfter = focusContent ? 'mode' : undefined;
    if (window.TV2026Api.isDirectMode()) {
      sw.disabled = true;
      sw.textContent = 'Recherche du PC…';
      var ping = await window.TV2026Api.pingPc(2500);
      sw.disabled = false;
      if (ping.ok) {
        S.manualDirect = false;
        stopPcAutoReconnectLoop();
        window.TV2026Api.setMode('pc');
        refreshModeUi();
        toast('Reconnecté au serveur TV2026 sur le PC !');
        void loadSection(S.section, true, focusAfter);
        startRemotePollLoop();
        void syncWithPc();
      } else if (ping.reason === '401') {
        showPairScreen('Session PC expirée — saisissez le nouveau code PIN.', 'pc');
      } else {
        refreshModeUi();
        toast('Le PC est toujours éteint ou TV2026 n’est pas lancé.');
      }
      return;
    }
    if (window.TV2026Api.hasDirectConfig()) {
      S.manualDirect = true;
      stopPcAutoReconnectLoop();
      notifyRemoteOffline();
      window.TV2026Api.setMode('direct');
      refreshModeUi();
      toast('Mode TV activé : connexion directe au fournisseur.');
      void loadSection(S.section === 'library' ? 'movies' : S.section, true, focusAfter);
    }
  }

  el('modeSwitchBtn').onclick = function () { void switchMode(false); };

  el('pairSubmit').onclick = async function () {
    var host = el('pairHost').value.trim();
    var port = el('pairPort').value.trim() || '8765';
    var pin = el('pairPin').value.trim();
    if (!host) { el('pairErr').textContent = 'Saisissez l’adresse IP du PC (ex. 192.168.1.50).'; return; }
    if (!/^\d{6}$/.test(pin)) { el('pairErr').textContent = 'Saisissez le code PIN à 6 chiffres affiché dans TV2026.'; return; }
    el('pairSubmit').disabled = true;
    el('pairErr').textContent = 'Connexion au PC…';
    try {
      await window.TV2026Api.pairWithPin(host, port, pin);
      el('pairPin').value = '';
      toast('TV connectée au PC !');
      try { localStorage.removeItem(DIRECT_OPTOUT_KEY); } catch (_e) {}
      showAppShell('home');
    } catch (err) {
      el('pairErr').textContent = err.message || 'Échec de connexion.';
    } finally {
      el('pairSubmit').disabled = false;
    }
  };

  el('directSubmit').onclick = async function () {
    var url = el('directUrl').value.trim();
    var user = el('directUser').value.trim();
    var pass = el('directPass').value.trim();
    var existing = window.TV2026Xtream.loadConfig();
    if (
      !pass &&
      existing &&
      window.TV2026Xtream.normalizeBaseUrl(url) === existing.baseUrl &&
      user === existing.username
    ) {
      pass = existing.password;
    }
    el('directSubmit').disabled = true;
    el('directErr').textContent = 'Vérification des accès Xtream…';
    try {
      await window.TV2026Xtream.testAndSave(url, user, pass);
      try { localStorage.removeItem(DIRECT_OPTOUT_KEY); } catch (_e) {}
      el('directPass').value = '';
      window.TV2026Api.setMode('direct');
      toast('Mode TV activé : la TV fonctionne même PC éteint.');
      showAppShell(S.section === 'settings' ? 'settings' : 'home');
    } catch (err) {
      el('directErr').textContent = err.message || 'Identifiants Xtream invalides.';
    } finally {
      el('directSubmit').disabled = false;
    }
  };

  el('directClear').onclick = function () {
    window.TV2026Xtream.clearConfig();
    try { localStorage.setItem(DIRECT_OPTOUT_KEY, '1'); } catch (_e) {}
    el('directUrl').value = '';
    el('directUser').value = '';
    el('directPass').value = '';
    el('directPass').placeholder = 'votre_mot_de_passe';
    el('directClear').classList.add('hidden');
    el('directErr').textContent = 'Connexion TV effacée.';
    if (window.TV2026Api.loadConfig()) {
      window.TV2026Api.setMode('pc');
    }
    refreshModeUi();
    el('directUrl').focus();
  };

  /* --- Main catalogue sections --- */
  // Two providers may give the same number to two titles: in PC mode every title goes with
  // its source. In TV mode there is one provider, and no source.
  function withSource(body, sourceId) {
    if (sourceId) body.sourceId = sourceId;
    return body;
  }
  function sourceAttr(item) {
    return item.sourceId ? ' data-source="' + esc(item.sourceId) + '"' : '';
  }
  /** `latest`: the copy of the title watched last (a card), not this one (a favorite, something to resume). */
  function titlePath(kind, id, sourceId, latest) {
    return '/api/' + kind + '?id=' + id +
      (sourceId ? '&sourceId=' + encodeURIComponent(sourceId) + (latest ? '&latest=1' : '') : '');
  }

  function cardHtml(kind, item, opts) {
    var o = opts || {};
    var badge = o.badge || (item.local ? 'Local' : item.versionCount > 1 ? item.versionCount + ' versions' : '');
    var pct = Math.max(0, Math.min(100, Number(o.progressPct) || 0));
    var imgSrc = safeImgUrl(item.image);
    return '<button type="button" class="poster-card focusable" data-kind="' + esc(kind) + '" data-id="' + esc(item.id) + '"' + sourceAttr(item) + (o.exact ? ' data-exact="1"' : '') + '>' +
      '<div class="poster-img-wrap">' +
        (imgSrc ? '<img src="' + esc(imgSrc) + '" alt="" data-hide-err="1" />' : '<div class="poster-fb"><span class="poster-fb-title">' + esc(item.title) + '</span></div>') +
        (badge ? '<span class="tag-tl">' + esc(badge) + '</span>' : '') +
        (item.rating > 0 ? '<span class="tag-tr">★ ' + Number(item.rating).toFixed(1) + '</span>' : '') +
        (pct > 0 ? '<div class="prog-track"><div class="prog-fill" style="width:' + pct + '%"></div></div>' : '') +
      '</div>' +
      '<div class="poster-meta">' +
        '<div class="poster-title">' + esc(item.title) + '</div>' +
        '<div class="poster-sub">' + (item.lang ? '<span class="lang-chip">' + esc(item.lang) + '</span>' : '') + esc(o.sub || item.categoryName || (item.year ? String(item.year) : '')) + '</div>' +
      '</div></button>';
  }

  function liveCardHtml(ch) {
    var mono = String(ch.title || 'TV').replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'TV';
    var imgSrc = safeImgUrl(ch.image);
    return '<button type="button" class="live-card focusable" data-live-id="' + esc(ch.id) + '"' + sourceAttr(ch) + ' data-title="' + esc(ch.title) + '">' +
      '<div class="live-logo">' + (imgSrc ? '<img src="' + esc(imgSrc) + '" alt="" data-hide-err="1" />' : esc(mono)) + '</div>' +
      '<div style="min-width:0;flex:1">' +
        '<div class="live-name">' + esc(ch.title) + '</div>' +
        (ch.categoryName ? '<div class="live-cat">' + esc(ch.categoryName) + '</div>' : '') +
      '</div></button>';
  }

  function bindContentHandlers() {
    var root = el('contentScroll');
    var cards = root.querySelectorAll('.poster-card, .wide-card');
    for (var i = 0; i < cards.length; i++) {
      cards[i].onclick = function () {
        S.lastGridFocus = this;
        var kind = this.getAttribute('data-kind');
        var id = Number(this.getAttribute('data-id'));
        var sourceId = this.getAttribute('data-source') || undefined;
        var latest = !this.getAttribute('data-exact');
        if (kind === 'library-movie') openLibraryMovie(id);
        else if (kind === 'library-series') openLibrarySeries(id);
        else if (kind === 'movie') void openMovieDetail(id, sourceId, latest);
        else if (kind === 'series') void openSeriesDetail(id, sourceId, latest);
        else if (kind === 'resume-ep') {
          var hit = (S.resume && S.resume.items || []).find(function (x) { return x.kind === 'series' && x.id === id && (x.sourceId || undefined) === sourceId; });
          if (hit && hit.seriesId) {
            void window.TV2026Player.play(withSource({ type: 'episode', id: hit.id, seriesId: hit.seriesId }, sourceId), { title: hit.title, startSecs: hit.positionSecs || 0 });
          }
        }
      };
    }
    var lives = root.querySelectorAll('[data-live-id]');
    for (var j = 0; j < lives.length; j++) {
      lives[j].onclick = function () {
        S.lastGridFocus = this;
        void window.TV2026Player.play(
          withSource({ type: 'live', id: Number(this.getAttribute('data-live-id')) }, this.getAttribute('data-source')),
          { title: this.getAttribute('data-title') || 'Direct' }
        );
      };
    }
    var libs = root.querySelectorAll('[data-lib-other]');
    for (var k = 0; k < libs.length; k++) {
      libs[k].onclick = function () {
        S.lastGridFocus = this;
        void window.TV2026Player.play(
          { type: 'library', id: Number(this.getAttribute('data-lib-other')) },
          { title: this.getAttribute('data-title') || 'Fichier' }
        );
      };
    }
  }

  function fmtGuideSlot(startSecs, endSecs) {
    var start = new Date(startSecs * 1000);
    var end = new Date(endSecs * 1000);
    var now = new Date();
    var sameDay = function (a, b) {
      return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    };
    var tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    var pad2 = function (n) { return (n < 10 ? '0' : '') + n; };
    var hhmm = function (d) { return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
    var day = '';
    if (sameDay(start, now)) day = 'Aujourd’hui';
    else if (sameDay(start, tomorrow)) day = 'Demain';
    else day = pad2(start.getDate()) + '/' + pad2(start.getMonth() + 1);
    return day + ' ' + hhmm(start) + ' – ' + hhmm(end);
  }

  function guideHitCardHtml(hit) {
    var nowSecs = Math.floor(Date.now() / 1000);
    var pct = hit.onAir && hit.endSecs > hit.startSecs
      ? Math.max(2, Math.min(100, Math.round(((nowSecs - hit.startSecs) / (hit.endSecs - hit.startSecs)) * 100)))
      : 0;
    var chHtml = (hit.channels || []).map(function (ch) {
      var imgUrl = safeImgUrl(ch.image);
      return '<button type="button" class="guide-ch-btn focusable" data-live-id="' + esc(ch.id) + '"' + sourceAttr(ch) + ' data-title="' + esc(ch.title) + '">' +
        (imgUrl ? '<img src="' + esc(imgUrl) + '" data-hide-err="1" alt="" />' : '') +
        '<span>' + esc(ch.title) + '</span></button>';
    }).join('');
    return '<div class="guide-card">' +
      '<div class="guide-card-head">' +
        '<div>' + (hit.onAir ? '<span class="guide-live-pill">EN DIRECT</span>' : '') +
        '<span class="guide-time">' + esc(fmtGuideSlot(hit.startSecs, hit.endSecs)) + '</span></div>' +
      '</div>' +
      '<div class="guide-title">' + esc(hit.title) + '</div>' +
      (hit.description ? '<div class="guide-desc">' + esc(hit.description) + '</div>' : '') +
      (hit.onAir ? '<div class="guide-prog"><div class="guide-prog-fill" style="width:' + pct + '%"></div></div>' : '') +
      '<div class="guide-ch-list">' + chHtml + '</div>' +
    '</div>';
  }

  function closeCategoryPicker(restoreFocus) {
    S.catOpen = false;
    el('catOverlay').classList.add('hidden');
    if (restoreFocus && el('catPickerBtn')) {
      el('catPickerBtn').focus();
    }
  }

  function openCategoryPicker() {
    if (S.categories.length === 0) {
      toast('Aucune catégorie disponible');
      return;
    }
    S.catOpen = true;
    var secNames = { movies: 'Films', series: 'Séries', live: 'Direct' };
    var secLabel = secNames[S.section] || '';
    var panel = el('catPanel');
    panel.innerHTML =
      '<div class="cat-head">' +
        '<h3>Catégories — ' + esc(secLabel) + ' (' + S.categories.length + ')</h3>' +
        '<button type="button" class="filter-btn focusable" id="catCloseBtn">Fermer</button>' +
      '</div>' +
      '<div class="cat-filter-row">' +
        '<input id="catFilterInp" class="tv-input focusable" type="text" placeholder="Filtrer une catégorie (ex. FR, 4K, Action, Sport…)" />' +
        '<button type="button" class="filter-btn focusable" id="catFilterClear">Effacer</button>' +
      '</div>' +
      '<div class="cat-scroll" id="catScroll"><div class="cat-grid" id="catGrid"></div></div>';

    var renderTiles = function (filterTxt) {
      var q = String(filterTxt || '').trim().toLowerCase();
      var tiles = '';
      if (!q) {
        tiles += '<button type="button" class="cat-tile focusable' + (!S.selectedCat ? ' active' : '') + '" data-cat-pick="">' +
          '<span class="cat-tile-name">Toutes les catégories</span>' +
          '<span class="cat-tile-count">Tout</span></button>';
      }
      var shown = 0;
      for (var i = 0; i < S.categories.length; i++) {
        var cat = S.categories[i];
        if (q && String(cat.name || '').toLowerCase().indexOf(q) === -1) continue;
        shown++;
        var isAct = S.selectedCat === cat.id;
        tiles += '<button type="button" class="cat-tile focusable' + (isAct ? ' active' : '') + '" data-cat-pick="' + esc(cat.id) + '">' +
          '<span class="cat-tile-name">' + esc(cat.name) + '</span>' +
          (cat.count != null ? '<span class="cat-tile-count">' + esc(cat.count) + '</span>' : '') +
        '</button>';
      }
      if (q && shown === 0) {
        el('catGrid').innerHTML = '<div class="empty-msg" style="grid-column:1/-1;padding:60px 20px">Aucune catégorie contenant « ' + esc(filterTxt) + ' ».</div>';
        return;
      }
      el('catGrid').innerHTML = tiles;
      var btns = el('catGrid').querySelectorAll('[data-cat-pick]');
      for (var b = 0; b < btns.length; b++) {
        btns[b].onclick = function () {
          var picked = this.getAttribute('data-cat-pick') || '';
          S.selectedCat = picked;
          S.selectedCats[S.section] = picked;
          closeCategoryPicker(false);
          void loadSection(S.section, true, 'firstCard');
        };
      }
    };

    renderTiles('');
    el('catOverlay').classList.remove('hidden');
    el('catCloseBtn').onclick = function () { closeCategoryPicker(true); };
    el('catFilterInp').oninput = function () { renderTiles(this.value); };
    el('catFilterClear').onclick = function () {
      el('catFilterInp').value = '';
      renderTiles('');
      var firstTile = el('catGrid').querySelector('.cat-tile');
      if (firstTile) firstTile.focus();
    };
    var activeTile = el('catGrid').querySelector('.cat-tile.active') || el('catGrid').querySelector('.cat-tile');
    if (activeTile) {
      activeTile.focus();
      try { activeTile.scrollIntoView({ block: 'center' }); } catch (_e) {}
    }
  }

  function renderHeaderFilters() {
    var f = el('headerFilters');
    if (S.section !== 'movies' && S.section !== 'series' && S.section !== 'live') {
      f.innerHTML = '';
      return;
    }
    var viewCat = S.selectedCat || S.partialCat;
    var curName = 'Toutes (' + S.total + ')';
    var catFound = false;
    for (var i = 0; i < S.categories.length; i++) {
      if (S.categories[i].id === viewCat) {
        curName = S.categories[i].name + ' (' + S.total + ')';
        catFound = true;
        break;
      }
    }
    if (S.selectedCat && !catFound) {
      S.selectedCat = '';
      S.selectedCats[S.section] = '';
    }
    var sortOpts = SORT_OPTIONS[S.section] || [];
    var curSort = S.sort[S.section] || (sortOpts[0] ? sortOpts[0][0] : '');
    var sortLbl = sortOpts[0] ? sortOpts[0][1] : '';
    for (var s = 0; s < sortOpts.length; s++) {
      if (sortOpts[s][0] === curSort) { sortLbl = sortOpts[s][1]; break; }
    }

    var h = '<button type="button" class="filter-btn focusable' + (S.selectedCat ? ' active' : '') + '" id="catPickerBtn">' + esc(curName) + ' ▾</button>';
    if (viewCat) {
      h += '<button type="button" class="filter-btn clear-btn focusable" id="catClearBtn">Toutes</button>';
    }
    var langOn = S.section === 'movies' || S.section === 'series';
    if (langOn) {
      var curLang = S.lang[S.section] || '';
      var langLbl = 'Toutes';
      for (var li = 0; li < LANG_OPTIONS.length; li++) {
        if (LANG_OPTIONS[li][0] === curLang) { langLbl = LANG_OPTIONS[li][1]; break; }
      }
      h += '<button type="button" class="filter-btn focusable' + (curLang ? ' active' : '') + '" id="langCycleBtn">Langue : ' + esc(langLbl) + '</button>';
      h += '<button type="button" class="filter-btn focusable' + (S.subFr[S.section] ? ' active' : '') + '" id="subFrBtn">Sous-titres FR</button>';
    }
    if (sortOpts.length > 1) {
      h += '<button type="button" class="filter-btn focusable" id="sortCycleBtn">Tri : ' + esc(sortLbl) + '</button>';
    }
    if (window.TV2026Api.isDirectMode()) {
      h += '<button type="button" class="filter-btn focusable" id="catalogRefreshBtn">↻ Actualiser</button>';
    }
    f.innerHTML = h;

    if (el('langCycleBtn')) {
      el('langCycleBtn').onclick = function () {
        var idx = 0;
        for (var k = 0; k < LANG_OPTIONS.length; k++) {
          if (LANG_OPTIONS[k][0] === (S.lang[S.section] || '')) { idx = k; break; }
        }
        var next = LANG_OPTIONS[(idx + 1) % LANG_OPTIONS.length];
        S.lang[S.section] = next[0];
        toast('Langue : ' + next[1]);
        void loadSection(S.section, true, 'langBtn');
      };
      el('subFrBtn').onclick = function () {
        S.subFr[S.section] = !S.subFr[S.section];
        toast(S.subFr[S.section] ? 'Sous-titres FR uniquement' : 'Sous-titres : tous');
        void loadSection(S.section, true, 'subFrBtn');
      };
    }

    if (el('catalogRefreshBtn')) el('catalogRefreshBtn').onclick = refreshDirectCatalog;
    el('catPickerBtn').onclick = openCategoryPicker;
    if (el('catClearBtn')) {
      el('catClearBtn').onclick = function () {
        S.selectedCat = '';
        S.selectedCats[S.section] = '';
        void loadSection(S.section, true, 'catPicker');
      };
    }
    if (el('sortCycleBtn')) {
      el('sortCycleBtn').onclick = function () {
        var idx = 0;
        for (var k = 0; k < sortOpts.length; k++) {
          if (sortOpts[k][0] === curSort) { idx = k; break; }
        }
        var next = sortOpts[(idx + 1) % sortOpts.length];
        S.sort[S.section] = next[0];
        toast('Tri : ' + next[1]);
        void loadSection(S.section, true, 'sortBtn');
      };
    }
  }

  function kindOf(sec) {
    return sec === 'movies' ? 'movie' : sec === 'series' ? 'series' : sec === 'live' ? 'live' : '';
  }

  // Standalone mode keeps the catalogue on the TV: this button downloads it again now.
  async function refreshDirectCatalog() {
    var sec = S.section;
    var btn = el('catalogRefreshBtn');
    btn.disabled = true;
    btn.textContent = '↻ Actualisation…';
    el('catPickerBtn').focus();
    try {
      await window.TV2026Api.post('/api/refresh', { target: kindOf(sec) });
      toast('Catalogue à jour.');
      // Redraw only if the user stayed on the header; otherwise the next visit shows it.
      if (S.section === sec && !S.detailOpen && !S.catOpen && el('headerFilters').contains(document.activeElement)) {
        await loadSection(sec, true, 'catPicker');
      }
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '↻ Actualiser';
    }
  }

  // The complete catalogue finished downloading behind the screen. Redraw only while the
  // user is still on the side menu, so nothing moves under a card they are looking at.
  window.addEventListener('tv2026:catalog', function (e) {
    if (!window.TV2026Api.isDirectMode() || kindOf(S.section) !== e.detail.kind) return;
    // Nothing drawn yet: the load in progress will already get the complete catalogue.
    if (!S.items.length) return;
    if (S.detailOpen || S.catOpen || window.TV2026Player.isActive()) return;
    if (!el('pairScreen').classList.contains('hidden')) return;
    var cur = document.activeElement;
    if (S.page === 1 && (!cur || cur === document.body || el('sideNav').contains(cur))) {
      void loadSection(S.section, true);
    } else if (S.partialCat) {
      toast('Catalogue complet chargé : choisissez « Toutes » pour tout voir.');
    }
  });

  async function loadSection(sec, resetPage, focusTarget) {
    var seq = ++S.loadSeq;
    S.section = sec;
    var prevItemCount = resetPage ? 0 : S.items.length;
    if (resetPage) { S.page = 1; S.items = []; S.partialCat = ''; }
    var navBtns = el('sideNav').querySelectorAll('.nav-btn');
    for (var i = 0; i < navBtns.length; i++) {
      navBtns[i].classList.toggle('active', navBtns[i].getAttribute('data-sec') === sec);
    }

    var isHome = sec === 'home';
    el('appShell').classList.toggle('is-home', isHome);
    if (!isHome) el('shellBackdrop').classList.add('hidden');

    var titles = {
      home: 'Accueil',
      library: 'Bibliothèque',
      resume: 'Reprendre',
      movies: 'Films',
      series: 'Séries',
      live: 'Direct',
      guide: 'Guide TV',
      favorites: 'Ma liste',
      search: 'Recherche',
      settings: 'Réglages'
    };
    el('sectionTitle').textContent = titles[sec] || sec;
    el('headerFilters').innerHTML = '';

    if (sec === 'settings') {
      renderSettingsView(focusTarget);
      return;
    }
    if (sec === 'guide') {
      renderGuideView();
      return;
    }
    if (sec === 'search') {
      renderSearchView();
      return;
    }

    var box = el('contentScroll');
    if (resetPage) box.innerHTML = '<div class="empty-msg">Chargement…</div>';

    try {
      if (sec === 'home') {
        await renderHome(seq, focusTarget);
        return;
      }
      if (sec === 'library') {
        var libRes = await window.TV2026Api.get('/api/library');
        if (seq !== S.loadSeq) return;
        S.library = libRes;
        var lib = S.library;
        if (lib.standaloneOffline) {
          var hasPcCfg = Boolean(window.TV2026Api.loadConfig());
          box.innerHTML = '<div class="empty-msg">' +
            'La <strong>Bibliothèque locale</strong> (films téléchargés) se trouve sur votre PC.<br/>' +
            'En mode TV, parcourez vos <strong>Films</strong>, <strong>Séries</strong> et <strong>Chaînes en direct</strong> ci-contre.' +
            '<div class="empty-actions">' +
              (hasPcCfg ? '<button type="button" class="tv-btn primary focusable" id="libRetryPc">Reconnecter au PC</button>' : '') +
              '<button type="button" class="tv-btn focusable" id="libGoMovies">Ouvrir les Films</button>' +
            '</div></div>';
          if (el('libRetryPc')) el('libRetryPc').onclick = function () { el('modeSwitchBtn').click(); };
          if (el('libGoMovies')) el('libGoMovies').onclick = function () { void loadSection('movies', true); };
          return;
        }
        if (!lib.movies.length && !lib.series.length && !lib.others.length) {
          box.innerHTML = '<div class="empty-msg">Aucun film ou série téléchargé dans votre Bibliothèque.<br/>Parcourez Films ou Séries dans le menu de gauche.</div>';
          return;
        }
        var html = '<div class="poster-grid">' +
          lib.movies.map(function (m) {
            return cardHtml('library-movie', { id: m.libraryId, title: m.title, image: m.image }, {
              badge: fmtSize(m.sizeBytes) || 'Local',
              progressPct: m.progressPct,
              sub: m.resumeSecs ? ('À ' + fmtTime(m.resumeSecs)) : 'Hors-ligne'
            });
          }).join('') +
          lib.series.map(function (s, idx) {
            return cardHtml('library-series', { id: idx, title: s.title, image: s.image }, {
              badge: s.episodes.length + ' ép.',
              sub: fmtSize(s.totalSizeBytes)
            });
          }).join('') +
          '</div>';
        if (lib.others.length) {
          html += '<div class="section-sub">Enregistrements & autres fichiers</div><div class="live-grid">' +
            lib.others.map(function (o) {
              return '<button type="button" class="live-card focusable" data-lib-other="' + esc(o.libraryId) + '" data-title="' + esc(o.title) + '">' +
                '<div class="live-logo">REC</div><div style="min-width:0;flex:1"><div class="live-name">' + esc(o.title) + '</div><div class="live-cat">' + esc(fmtSize(o.sizeBytes)) + '</div></div></button>';
            }).join('') + '</div>';
        }
        box.innerHTML = html;
        bindContentHandlers();
        return;
      }

      if (sec === 'resume') {
        var resData = await window.TV2026Api.get('/api/resume');
        if (seq !== S.loadSeq) return;
        S.resume = resData;
        if (!S.resume.items.length) {
          box.innerHTML = '<div class="empty-msg">Aucune lecture à reprendre.</div>';
          return;
        }
        var vod = S.resume.items.filter(function (x) { return x.kind !== 'live'; });
        var live = S.resume.items.filter(function (x) { return x.kind === 'live'; });
        var rHtml = '';
        if (vod.length) {
          rHtml += '<div class="poster-grid">' + vod.map(function (it) {
            return cardHtml(it.kind === 'series' ? 'resume-ep' : 'movie', it, {
              exact: true,
              progressPct: it.durationSecs > 0 ? Math.round((it.positionSecs / it.durationSecs) * 100) : 0,
              sub: 'À ' + fmtTime(it.positionSecs)
            });
          }).join('') + '</div>';
        }
        if (live.length) {
          rHtml += '<div class="section-sub">Chaînes récentes</div><div class="live-grid">' + live.map(liveCardHtml).join('') + '</div>';
        }
        box.innerHTML = rHtml;
        bindContentHandlers();
        return;
      }

      if (sec === 'favorites') {
        var favData = await window.TV2026Api.get('/api/favorites');
        if (seq !== S.loadSeq) return;
        S.favorites = favData;
        var fav = S.favorites;
        if (!fav.movies.length && !fav.series.length && !fav.live.length) {
          box.innerHTML = '<div class="empty-msg">Aucun favori enregistré.</div>';
          return;
        }
        var fHtml = '';
        if (fav.movies.length || fav.series.length) {
          fHtml += '<div class="poster-grid">' +
            fav.movies.map(function (m) { return cardHtml('movie', m, { exact: true }); }).join('') +
            fav.series.map(function (s) { return cardHtml('series', s, { exact: true }); }).join('') +
            '</div>';
        }
        if (fav.live.length) {
          fHtml += '<div class="section-sub">Chaînes favorites</div><div class="live-grid">' + fav.live.map(liveCardHtml).join('') + '</div>';
        }
        box.innerHTML = fHtml;
        bindContentHandlers();
        return;
      }

      var kind = kindOf(sec);
      S.selectedCat = S.selectedCats[sec] || '';
      var qs = 'kind=' + kind + '&page=' + S.page + '&pageSize=36';
      var askCat = S.selectedCat || S.partialCat;
      if (askCat) qs += '&categoryId=' + encodeURIComponent(askCat);
      var sortParts = String(S.sort[sec] || '').split(':');
      if (sortParts[0]) qs += '&sortBy=' + encodeURIComponent(sortParts[0]);
      if (sortParts[1]) qs += '&sortDir=' + encodeURIComponent(sortParts[1]);
      if (S.lang[sec]) qs += '&audio=' + encodeURIComponent(S.lang[sec]);
      if (S.subFr[sec]) qs += '&subFr=1';
      var data = await window.TV2026Api.get('/api/browse?' + qs);
      if (seq !== S.loadSeq) return;
      S.categories = data.categories || [];
      if (data.partialCategoryId) S.partialCat = data.partialCategoryId;
      S.total = data.total || 0;
      S.items = resetPage ? data.items : S.items.concat(data.items);
      renderHeaderFilters();

      if (!S.items.length) {
        box.innerHTML = '<div class="empty-msg">Aucun contenu trouvé.</div>';
        if (focusTarget === 'catPicker' && el('catPickerBtn')) el('catPickerBtn').focus();
        else if (focusTarget === 'sortBtn' && el('sortCycleBtn')) el('sortCycleBtn').focus();
        else if (focusTarget === 'langBtn' && el('langCycleBtn')) el('langCycleBtn').focus();
        else if (focusTarget === 'subFrBtn' && el('subFrBtn')) el('subFrBtn').focus();
        else if (focusTarget === 'firstCard' && el('catPickerBtn')) el('catPickerBtn').focus();
        return;
      }
      var bHtml = sec === 'live'
        ? '<div class="live-grid">' + S.items.map(liveCardHtml).join('') + '</div>'
        : '<div class="poster-grid">' + S.items.map(function (it) { return cardHtml(kind, it); }).join('') + '</div>';
      if (S.items.length < S.total) {
        bHtml += '<button type="button" class="load-more-btn focusable" id="tvLoadMore">Afficher plus (' + S.items.length + ' / ' + S.total + ')</button>';
      }
      box.innerHTML = bHtml;
      bindContentHandlers();
      if (el('tvLoadMore')) {
        el('tvLoadMore').onclick = function () { S.page++; void loadSection(sec, false, 'loadMore'); };
      }
      if (focusTarget === 'sortBtn' && el('sortCycleBtn')) {
        el('sortCycleBtn').focus();
      } else if (focusTarget === 'langBtn' && el('langCycleBtn')) {
        el('langCycleBtn').focus();
      } else if (focusTarget === 'subFrBtn' && el('subFrBtn')) {
        el('subFrBtn').focus();
      } else if (focusTarget === 'catPicker' && el('catPickerBtn')) {
        el('catPickerBtn').focus();
      } else if (focusTarget === 'firstCard') {
        var firstCard = box.querySelector('.focusable');
        if (firstCard) firstCard.focus();
      } else if (focusTarget === 'loadMore') {
        var cards = box.querySelectorAll('.poster-card, .live-card');
        var nextCard = cards[prevItemCount] || cards[cards.length - 1];
        if (nextCard) {
          nextCard.focus();
          try { nextCard.scrollIntoView({ block: 'nearest' }); } catch (_e) {}
        }
      }
    } catch (err) {
      if (seq !== S.loadSeq) return;
      if (err && err.code === 401) {
        showPairScreen(err.message, 'pc');
        return;
      }
      var canFallback = !window.TV2026Api.isDirectMode() && err && err.networkError;
      if (canFallback && window.TV2026Api.hasDirectConfig()) {
        window.TV2026Api.setMode('direct');
        // Its title is named by the PC's source, which this mode does not know.
        if (S.detailOpen) closeDetail();
        refreshModeUi();
        toast('PC injoignable — bascule automatique en mode TV.');
        void loadSection(sec === 'library' ? 'movies' : sec, true, focusTarget === 'hero' ? 'hero' : undefined);
        return;
      }
      var errHtml = '<div class="empty-msg">' + esc(err.message || 'Erreur réseau.');
      if (canFallback) {
        errHtml += '<div class="empty-actions">' +
          '<button type="button" class="tv-btn primary focusable" id="errRetry">Réessayer le PC</button>' +
          '<button type="button" class="tv-btn focusable" id="errSetupDirect">Configurer la connexion TV</button>' +
          '</div>';
      }
      errHtml += '</div>';
      box.innerHTML = errHtml;
      if (el('errRetry')) el('errRetry').onclick = function () { void loadSection(sec, true, focusTarget === 'hero' ? 'hero' : undefined); };
      if (el('errSetupDirect')) el('errSetupDirect').onclick = function () { showPairScreen('', 'direct'); };
      if (focusTarget === 'hero') {
        var errFocus = box.querySelector('.focusable') || el('sideNav').querySelector('.nav-btn.active');
        if (errFocus) errFocus.focus();
      }
    }
  }

  // focusTarget 'mode': after a mode switch the clicked button is gone with the
  // old page, so put the D-pad focus on the card of the mode now in use.
  function renderSettingsView(focusTarget) {
    var box = el('contentScroll');
    var isDirect = window.TV2026Api.isDirectMode();
    var cfg = window.TV2026Api.loadConfig();
    var dCfg = window.TV2026Xtream ? window.TV2026Xtream.loadConfig() : null;
    var pcHost = cfg && cfg.serverUrl ? cfg.serverUrl.replace(/^https?:\/\//i, '') : '';
    var tvHost = dCfg && dCfg.baseUrl ? dCfg.baseUrl.replace(/^https?:\/\//i, '') : '';

    function card(kind, title, desc, status, active, buttons) {
      return '<section class="settings-card' + (active ? ' active' : '') + '">' +
        '<div class="settings-head">' +
          '<h2 class="settings-title">' + title + '</h2>' +
          (active ? '<span class="chip ok">Actif</span>' : '') +
        '</div>' +
        '<p class="settings-desc">' + desc + '</p>' +
        '<div class="settings-status">' + esc(status) + '</div>' +
        '<div class="settings-actions">' + buttons + '</div>' +
      '</section>';
    }

    var remoteBtns =
      '<button type="button" class="tv-btn' + (pcHost ? '' : ' primary') + ' focusable" id="setRemote">' +
        (pcHost ? 'Rappairer le PC' : 'Configurer le Remote') + '</button>' +
      (isDirect && pcHost ? '<button type="button" class="tv-btn primary focusable" id="useRemote">Utiliser le Remote</button>' : '');
    var tvBtns =
      '<button type="button" class="tv-btn' + (tvHost ? '' : ' primary') + ' focusable" id="setTv">' +
        (tvHost ? 'Changer la connexion TV' : 'Configurer la connexion TV') + '</button>' +
      (!isDirect && tvHost ? '<button type="button" class="tv-btn primary focusable" id="useTv">Utiliser la TV</button>' : '');

    // Samsung player only: the LG player (same UI) has no automatic resync.
    var player = window.TV2026Player;
    var resyncOn = Boolean(player.setAutoResync) && player.isAutoResyncEnabled();
    var resyncCard = player.setAutoResync
      ? card('resync', 'Resynchronisation auto',
        'Si le son décroche ou si l’image se fige pendant un film ou une série, la lecture se recale toute seule.',
        resyncOn ? 'Activée' : 'Désactivée — le bouton Sync son reste disponible', resyncOn,
        '<button type="button" class="tv-btn focusable" id="setResync">' + (resyncOn ? 'Désactiver' : 'Activer') + '</button>')
      : '';

    box.innerHTML = '<div class="settings-grid">' +
      card('remote', 'Remote',
        'La TV passe par TV2026 sur ton PC : bibliothèque, téléchargements, son DTS et télécommande sur téléphone.',
        pcHost ? 'PC relié : ' + pcHost : 'Aucun PC relié', !isDirect && Boolean(pcHost), remoteBtns) +
      card('tv', 'TV',
        'La TV se connecte directement à ton fournisseur IPTV : Films, Séries et Direct, même PC éteint.',
        tvHost ? 'Serveur : ' + tvHost : 'Aucune connexion TV', isDirect, tvBtns) +
      resyncCard +
    '</div>';

    el('setRemote').onclick = function () { showPairScreen('', 'pc'); };
    el('setTv').onclick = function () { showPairScreen('', 'direct'); };
    if (el('useRemote')) el('useRemote').onclick = function () { void switchMode(true); };
    if (el('useTv')) el('useTv').onclick = function () { void switchMode(true); };
    if (el('setResync')) el('setResync').onclick = function () {
      player.setAutoResync(!resyncOn);
      renderSettingsView('resync');
    };
    if (focusTarget === 'resync') el('setResync').focus();
    if (focusTarget === 'mode') el(isDirect ? 'setTv' : 'setRemote').focus();
  }

  function renderGuideView() {
    var box = el('contentScroll');
    if (window.TV2026Api.isDirectMode()) {
      box.innerHTML = '<div class="empty-msg">La recherche dans le <strong>Guide TV</strong> nécessite le PC TV2026 allumé.<br/>Allumez votre PC puis choisissez <strong>Passer sur Remote</strong> dans le menu à gauche.</div>';
      return;
    }
    el('headerFilters').innerHTML = '<button type="button" class="filter-btn focusable" id="guideRefreshBtn">Actualiser le guide</button>';
    el('guideRefreshBtn').onclick = async function () {
      this.disabled = true;
      toast('Mise à jour du guide TV sur le PC…');
      try {
        await window.TV2026Api.post('/api/refresh', { target: 'guide' }, 15000);
        toast('Mise à jour du guide lancée !');
      } catch (e) { toast(e.message); }
      this.disabled = false;
    };

    box.innerHTML = '<div class="search-bar-row">' +
      '<input id="tvGuideInp" class="tv-input focusable" type="text" value="' + esc(S.guideQuery) + '" placeholder="Rechercher un match, film, émission dans le Guide TV…" />' +
      '<button type="button" id="tvGuideGo" class="tv-btn primary focusable" style="margin-top:0">Rechercher</button>' +
      '</div><div id="tvGuideOut"></div>';

    var renderEmptyGuide = function () {
      var out = el('tvGuideOut');
      if (!out) return;
      var chips = ['Football', 'Champions League', 'Journal', 'Film', 'Rugby', 'Tennis'];
      out.innerHTML = '<div class="empty-msg" style="padding:40px 20px">' +
        'Tapez un mot-clé ci-dessus ou choisissez une recherche rapide :' +
        '<div class="guide-chips">' +
          chips.map(function (c) {
            return '<button type="button" class="guide-chip focusable" data-gchip="' + esc(c) + '">' + esc(c) + '</button>';
          }).join('') +
        '</div></div>';
      var btns = out.querySelectorAll('[data-gchip]');
      for (var i = 0; i < btns.length; i++) {
        btns[i].onclick = function () {
          var q = this.getAttribute('data-gchip') || '';
          el('tvGuideInp').value = q;
          S.guideQuery = q;
          void runGuide();
        };
      }
    };

    var runGuide = async function () {
      var inp = el('tvGuideInp');
      if (!inp) return;
      var q = inp.value.trim();
      S.guideQuery = q;
      if (q.length < 2) {
        renderEmptyGuide();
        return;
      }
      var seq = ++S.searchSeq;
      var out = el('tvGuideOut');
      // The quick-search button just pressed is about to go: keep the D-pad on the page.
      if (out && out.contains(document.activeElement)) el('tvGuideGo').focus();
      if (out) out.innerHTML = '<div class="empty-msg">Recherche dans le Guide TV…<br/><span style="font-size:20px">(quelques secondes si le guide se met à jour sur le PC)</span></div>';
      try {
        var r = await window.TV2026Api.get('/api/guide/search?q=' + encodeURIComponent(q), 65000);
        if (seq !== S.searchSeq || S.section !== 'guide' || !el('tvGuideOut')) return;
        if (!r.hits || !r.hits.length) {
          el('tvGuideOut').innerHTML = '<div class="empty-msg">Aucun programme trouvé pour « ' + esc(q) + ' ».' +
            (r.guideProgrammes > 0 ? '<br/><span style="font-size:20px">' + esc(r.guideProgrammes) + ' programmes dans le guide</span>' : '') + '</div>';
          return;
        }
        var h = '<div class="section-sub">' + r.hits.length + (r.truncated ? '+' : '') + ' programme(s) trouvé(s)</div>' +
          '<div class="guide-grid">' + r.hits.map(guideHitCardHtml).join('') + '</div>';
        el('tvGuideOut').innerHTML = h;
        bindContentHandlers();
      } catch (err) {
        if (seq !== S.searchSeq || S.section !== 'guide' || !el('tvGuideOut')) return;
        if (err && err.code === 401) {
          showPairScreen(err.message, 'pc');
          return;
        }
        el('tvGuideOut').innerHTML = '<div class="empty-msg">' + esc(err.message) + '</div>';
      }
    };

    el('tvGuideGo').onclick = function () { void runGuide(); };
    el('tvGuideInp').onkeydown = function (e) { if (e.keyCode === 13) void runGuide(); };
    if (S.guideQuery && S.guideQuery.length >= 2) {
      void runGuide();
    } else {
      renderEmptyGuide();
      var firstChip = el('tvGuideOut').querySelector('.guide-chip');
      if (firstChip) firstChip.focus();
      else el('tvGuideInp').focus();
    }
  }

  function renderSearchView(focusModeBtn) {
    var box = el('contentScroll');
    var isDirect = window.TV2026Api.isDirectMode();
    if (isDirect && S.searchMode === 'guide') S.searchMode = 'catalog';

    box.innerHTML = '<div class="search-bar-row">' +
      '<input id="tvSearchInp" class="tv-input focusable" type="text" value="' + esc(S.searchQuery) + '" placeholder="Rechercher dans le Guide TV, films, séries ou chaînes…" />' +
      '<button type="button" id="tvSearchGo" class="tv-btn primary focusable" style="margin-top:0">Rechercher</button>' +
      '</div>' +
      '<div class="search-mode-bar" id="searchModeBar">' +
        (isDirect ? '' :
          '<button type="button" class="filter-btn focusable' + (S.searchMode === 'all' ? ' active' : '') + '" data-smode="all">Tout</button>' +
          '<button type="button" class="filter-btn focusable' + (S.searchMode === 'guide' ? ' active' : '') + '" data-smode="guide">Guide TV</button>' +
          '<button type="button" class="filter-btn focusable' + (S.searchMode === 'catalog' ? ' active' : '') + '" data-smode="catalog">Films, séries et chaînes</button>') +
        // Langue / Sous-titres FR ne filtrent pas le Guide TV : absents de cet onglet.
        (S.searchMode === 'guide' ? '' :
          (isDirect ? '' : '<span class="search-bar-sep" aria-hidden="true"></span>') +
          '<button type="button" class="filter-btn focusable" id="searchLangBtn"></button>' +
          '<button type="button" class="filter-btn focusable" id="searchSubFrBtn">Sous-titres FR</button>') +
      '</div>' +
      '<div id="tvGuideSearchOut"></div><div id="tvSearchOut"></div>';

    var run = async function () {
      var inp = el('tvSearchInp');
      if (!inp) return;
      var q = inp.value.trim();
      S.searchQuery = q;
      if (!q) return;
      var seq = ++S.searchSeq;
      var gOut = el('tvGuideSearchOut');
      var cOut = el('tvSearchOut');
      var wantGuide = !isDirect && (S.searchMode === 'all' || S.searchMode === 'guide') && q.length >= 2;
      var wantCatalog = S.searchMode === 'all' || S.searchMode === 'catalog';

      if (S.searchMode === 'guide' && q.length < 2) {
        if (gOut) gOut.innerHTML = '<div class="empty-msg">Saisissez au moins 2 caractères pour rechercher dans le Guide TV.</div>';
        if (cOut) cOut.innerHTML = '';
        return;
      }

      if (gOut) gOut.innerHTML = wantGuide ? '<div class="section-sub">Guide TV — recherche en cours…</div>' : '';
      if (cOut) cOut.innerHTML = wantCatalog ? '<div class="empty-msg">Recherche…</div>' : '';

      if (wantGuide) {
        window.TV2026Api.get('/api/guide/search?q=' + encodeURIComponent(q), 65000).then(
          function (gr) {
            if (seq !== S.searchSeq || S.section !== 'search' || !el('tvGuideSearchOut')) return;
            if (gr.hits && gr.hits.length) {
              el('tvGuideSearchOut').innerHTML =
                '<div class="section-sub">Guide TV (' + gr.hits.length + (gr.truncated ? '+' : '') + ')</div>' +
                '<div class="guide-grid">' + gr.hits.slice(0, 12).map(guideHitCardHtml).join('') + '</div>';
              bindContentHandlers();
            } else if (S.searchMode === 'guide') {
              el('tvGuideSearchOut').innerHTML = '<div class="empty-msg">Aucun programme dans le Guide TV pour « ' + esc(q) + ' ».</div>';
            } else {
              el('tvGuideSearchOut').innerHTML = '';
            }
          },
          function (gErr) {
            if (seq !== S.searchSeq || S.section !== 'search' || !el('tvGuideSearchOut')) return;
            if (gErr && gErr.code === 401) {
              showPairScreen(gErr.message, 'pc');
              return;
            }
            el('tvGuideSearchOut').innerHTML = S.searchMode === 'guide'
              ? '<div class="empty-msg">' + esc(gErr.message) + '</div>'
              : '';
          }
        );
      }

      if (wantCatalog) {
        try {
          var sqs = 'q=' + encodeURIComponent(q);
          if (S.searchLang) sqs += '&audio=' + encodeURIComponent(S.searchLang);
          if (S.searchSubFr) sqs += '&subFr=1';
          var r = await window.TV2026Api.get('/api/search?' + sqs);
          if (seq !== S.searchSeq || S.section !== 'search' || !el('tvSearchOut')) return;
          var h = '';
          if (!r.movies.length && !r.series.length && !r.live.length) {
            h = '<div class="empty-msg">Aucun film, série ou chaîne pour « ' + esc(q) + ' ».</div>';
          }
          if (r.live.length) h += '<div class="section-sub">Chaînes</div><div class="live-grid">' + r.live.map(liveCardHtml).join('') + '</div>';
          if (r.movies.length) h += '<div class="section-sub">Films</div><div class="poster-grid">' + r.movies.map(function (m) { return cardHtml('movie', m); }).join('') + '</div>';
          if (r.series.length) h += '<div class="section-sub">Séries</div><div class="poster-grid">' + r.series.map(function (s) { return cardHtml('series', s); }).join('') + '</div>';
          el('tvSearchOut').innerHTML = h;
          bindContentHandlers();
        } catch (err) {
          if (seq !== S.searchSeq || S.section !== 'search' || !el('tvSearchOut')) return;
          if (err && err.code === 401) {
            showPairScreen(err.message, 'pc');
            return;
          }
          el('tvSearchOut').innerHTML = '<div class="empty-msg">' + esc(err.message) + '</div>';
        }
      }
    };

    var modeBtns = box.querySelectorAll('[data-smode]');
    for (var m = 0; m < modeBtns.length; m++) {
      modeBtns[m].onclick = function () {
        var nextMode = this.getAttribute('data-smode') || 'all';
        if (nextMode === S.searchMode) return;
        S.searchMode = nextMode;
        renderSearchView(nextMode);
      };
    }
    // Langue / Sous-titres FR : s'appliquent aux films et séries trouvés (pas aux chaînes ni au Guide TV).
    var refreshLangBtns = function () {
      if (!el('searchLangBtn')) return;
      var lbl = 'Toutes';
      for (var li = 0; li < LANG_OPTIONS.length; li++) {
        if (LANG_OPTIONS[li][0] === S.searchLang) { lbl = LANG_OPTIONS[li][1]; break; }
      }
      el('searchLangBtn').textContent = 'Langue : ' + lbl;
      el('searchLangBtn').classList.toggle('active', Boolean(S.searchLang));
      el('searchSubFrBtn').classList.toggle('active', S.searchSubFr);
    };
    refreshLangBtns();
    if (el('searchLangBtn')) el('searchLangBtn').onclick = function () {
      var idx = 0;
      for (var k = 0; k < LANG_OPTIONS.length; k++) {
        if (LANG_OPTIONS[k][0] === S.searchLang) { idx = k; break; }
      }
      S.searchLang = LANG_OPTIONS[(idx + 1) % LANG_OPTIONS.length][0];
      refreshLangBtns();
      void run();
    };
    if (el('searchSubFrBtn')) el('searchSubFrBtn').onclick = function () {
      S.searchSubFr = !S.searchSubFr;
      refreshLangBtns();
      void run();
    };

    el('tvSearchGo').onclick = function () { void run(); };
    el('tvSearchInp').onkeydown = function (e) { if (e.keyCode === 13) void run(); };
    if (focusModeBtn) {
      var targetBtn = box.querySelector('[data-smode="' + focusModeBtn + '"]');
      if (targetBtn) targetBtn.focus();
    } else {
      el('tvSearchInp').focus();
    }
    if (S.searchQuery) void run();
  }

  /* --- Accueil --- */
  var PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>';

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtDuration(secs) {
    var mins = Math.round((Number(secs) || 0) / 60);
    if (mins <= 0) return '';
    if (mins < 60) return mins + ' min';
    return Math.floor(mins / 60) + ' h ' + pad2(mins % 60);
  }

  function fmtRemaining(pos, dur) {
    var left = Math.round(((Number(dur) || 0) - (Number(pos) || 0)) / 60);
    if (!dur || left <= 0) return 'Reprise à ' + fmtTime(pos);
    if (left >= 60) return 'Il reste ' + Math.floor(left / 60) + ' h ' + pad2(left % 60);
    return 'Il reste ' + left + ' min';
  }

  function fmtScore(r) {
    var n = Number(r);
    return n > 0 ? '★ ' + n.toFixed(1).replace('.', ',') : '';
  }

  function cssUrl(u) {
    return 'url("' + String(u).replace(/["\\\r\n]/g, function (c) { return encodeURIComponent(c); }) + '")';
  }

  function setBackdrop(id, rawImage) {
    var art = el(id);
    if (!art) return '';
    var url = safeImgUrl(rawImage || '');
    art.style.backgroundImage = url ? cssUrl(url) : 'none';
    return url;
  }

  function wideCardHtml(it) {
    var imgSrc = safeImgUrl(it.image);
    var pct = it.durationSecs > 0 ? Math.max(2, Math.min(100, Math.round((it.positionSecs / it.durationSecs) * 100))) : 0;
    var kind = it.kind === 'series' ? 'resume-ep' : 'movie';
    return '<button type="button" class="wide-card focusable" data-kind="' + kind + '" data-id="' + esc(it.id) + '"' + sourceAttr(it) + ' data-exact="1">' +
      '<div class="wide-img">' +
        (imgSrc ? '<img src="' + esc(imgSrc) + '" alt="" data-hide-err="1" />' : '') +
        (it.local ? '<span class="chip ok">Téléchargé</span>' : '') +
        '<div class="wide-bar"><div style="width:' + pct + '%"></div></div>' +
      '</div>' +
      '<div class="wide-title">' + esc(it.title) + '</div>' +
      '<div class="wide-sub">' + esc(fmtRemaining(it.positionSecs, it.durationSecs)) + '</div>' +
    '</button>';
  }

  function rowHtml(title, inner) {
    return '<section class="row"><h2 class="row-title">' + esc(title) + '</h2><div class="row-track">' + inner + '</div></section>';
  }

  async function renderHome(seq, focusTarget) {
    var box = el('contentScroll');
    // Rows load one after the other: in TV mode each one may pull a whole
    // Xtream catalogue, and parallel loads exhaust memory or trigger HTTP 429
    // on low-end TVs. A failed row is remembered so the page can offer
    // « Réessayer » instead of silently showing less.
    var browseError = null;
    var softGet = function (path) {
      return window.TV2026Api.get(path).catch(function (err) {
        if (err && err.code === 401) throw err;
        if (!browseError) browseError = err || new Error('Erreur réseau.');
        return null;
      });
    };
    var results = [await window.TV2026Api.get('/api/resume')];
    // full=1: these rows rank the whole catalogue, a single category would mislead.
    var homeRows = [
      '/api/browse?kind=movie&page=1&pageSize=20&full=1&sortBy=addedAt&sortDir=desc',
      '/api/browse?kind=movie&page=1&pageSize=20&full=1&sortBy=rating&sortDir=desc',
      '/api/browse?kind=series&page=1&pageSize=20&full=1&sortBy=lastModified&sortDir=desc'
    ];
    for (var hr = 0; hr < homeRows.length; hr++) {
      if (seq !== S.loadSeq) return;
      results.push(await softGet(homeRows[hr]));
    }
    if (seq !== S.loadSeq) return;
    S.resume = results[0] || { items: [] };
    var all = S.resume.items || [];
    var vod = all.filter(function (x) { return x.kind !== 'live'; });
    var live = all.filter(function (x) { return x.kind === 'live'; });
    var recent = (results[1] && results[1].items) || [];
    var rated = (results[2] && results[2].items) || [];
    var series = (results[3] && results[3].items) || [];

    var hero = null;
    if (vod.length) {
      var r = vod[0];
      hero = {
        kind: r.kind === 'series' ? 'episode' : 'movie',
        id: r.id,
        sourceId: r.sourceId,
        seriesId: r.seriesId,
        title: r.title,
        image: r.image,
        local: r.local,
        eyebrow: 'Reprendre la lecture',
        remaining: fmtRemaining(r.positionSecs, r.durationSecs),
        startSecs: r.positionSecs || 0,
        pct: r.durationSecs > 0 ? Math.max(2, Math.min(100, Math.round((r.positionSecs / r.durationSecs) * 100))) : 0
      };
    } else if (rated.length || recent.length) {
      var m = rated[0] || recent[0];
      hero = {
        kind: 'movie',
        id: m.id,
        sourceId: m.sourceId,
        title: m.title,
        image: m.image,
        year: m.year,
        rating: m.rating,
        local: m.local,
        eyebrow: rated.length ? 'Parmi les mieux notés' : 'Ajouté récemment',
        startSecs: 0,
        pct: 0
      };
    }

    var h = '';
    if (hero) {
      var heroImg = safeImgUrl(hero.image);
      var meta = [];
      if (hero.year) meta.push('<span>' + esc(hero.year) + '</span>');
      if (hero.rating > 0) meta.push('<span class="score">' + esc(fmtScore(hero.rating)) + '</span>');
      if (hero.remaining) meta.push('<span>' + esc(hero.remaining) + '</span>');
      if (hero.local) meta.push('<span class="chip ok">Téléchargé sur le PC</span>');
      h += '<section class="home-hero">' +
        (heroImg ? '<img class="hero-poster" src="' + esc(heroImg) + '" alt="" data-hide-err="1" />' : '') +
        '<div class="hero-eyebrow">' + esc(hero.eyebrow) + '</div>' +
        '<h1 class="hero-title">' + esc(hero.title) + '</h1>' +
        (meta.length ? '<div class="hero-meta">' + meta.join('') + '</div>' : '') +
        (hero.pct ? '<div class="hero-progress"><div style="width:' + hero.pct + '%"></div></div>' : '') +
        '<p class="hero-plot hidden" id="heroPlot"></p>' +
        '<div class="hero-actions">' +
          '<button type="button" id="heroPlay" class="tv-btn primary focusable">' + PLAY_ICON + (hero.startSecs ? 'Reprendre' : 'Lecture') + '</button>' +
          '<button type="button" id="heroInfo" class="tv-btn focusable">Plus d’infos</button>' +
        '</div>' +
      '</section>';
      el('shellBackdrop').classList.toggle('hidden', !setBackdrop('shellBackdropArt', hero.image));
    } else {
      el('shellBackdrop').classList.add('hidden');
    }

    var rows = '';
    if (vod.length) rows += rowHtml('Reprendre', vod.map(wideCardHtml).join(''));
    if (live.length) rows += rowHtml('Chaînes récentes', live.map(liveCardHtml).join(''));
    if (recent.length) rows += rowHtml('Ajoutés récemment', recent.map(function (x) { return cardHtml('movie', x); }).join(''));
    if (rated.length) rows += rowHtml('Les mieux notés', rated.map(function (x) { return cardHtml('movie', x); }).join(''));
    if (series.length) rows += rowHtml('Séries', series.map(function (x) { return cardHtml('series', x); }).join(''));

    var retryHtml = '';
    if (browseError) {
      retryHtml = '<div class="empty-msg">Une partie du catalogue n’a pas pu être chargée.<br/>' + esc(browseError.message || 'Erreur réseau.') +
        '<div class="empty-actions"><button type="button" class="tv-btn primary focusable" id="homeRetry">Réessayer</button></div>' +
        '</div>';
    }

    if (!h && !rows && !retryHtml) {
      box.innerHTML = '<div class="empty-msg">Rien à afficher pour l’instant.<br/>Parcours les Films, les Séries ou le Direct depuis le menu.</div>';
      // Nothing focusable in the page: hand the D-pad to the rail instead of leaving it nowhere.
      if (focusTarget === 'hero') {
        var navActive = el('sideNav').querySelector('.nav-btn.active');
        if (navActive) navActive.focus();
      }
      return;
    }
    box.innerHTML = h + '<div class="home-rows">' + rows + '</div>' + retryHtml;
    box.scrollTop = 0;
    bindContentHandlers();
    if (el('homeRetry')) {
      el('homeRetry').onclick = function () { void loadSection('home', true, 'hero'); };
    }

    if (hero) {
      el('heroPlay').onclick = function () {
        S.lastGridFocus = this;
        if (hero.kind === 'episode') {
          void window.TV2026Player.play(withSource({ type: 'episode', id: hero.id, seriesId: hero.seriesId }, hero.sourceId), { title: hero.title, startSecs: hero.startSecs });
        } else {
          void window.TV2026Player.play(withSource({ type: 'movie', id: hero.id }, hero.sourceId), { title: hero.title, startSecs: hero.startSecs });
        }
      };
      el('heroInfo').onclick = function () {
        S.lastGridFocus = this;
        if (hero.kind === 'episode') {
          if (hero.seriesId) void openSeriesDetail(hero.seriesId, hero.sourceId);
        } else {
          void openMovieDetail(hero.id, hero.sourceId, !hero.startSecs);
        }
      };
      if (hero.kind === 'movie') {
        window.TV2026Api.get(titlePath('movie', hero.id, hero.sourceId)).then(function (info) {
          var plotEl = el('heroPlot');
          if (seq !== S.loadSeq || !plotEl || !info || !info.plot) return;
          plotEl.textContent = info.plot;
          plotEl.classList.remove('hidden');
        }, function () {});
      }
    }
    if (focusTarget === 'hero') {
      var firstFocus = el('heroPlay') || box.querySelector('.focusable');
      if (firstFocus) firstFocus.focus();
    }
  }

  /* --- Fiches film et série --- */
  function favLabel(on) { return on ? '✓ Dans ma liste' : '+ Ma liste'; }

  function detailCrumb(path) {
    return '<div class="detail-crumb"><button type="button" id="dBack" class="chip detail-back focusable">Retour</button><span>' + esc(path) + '</span></div>';
  }

  function factsHtml(rows) {
    var shown = rows.filter(function (r) { return r[1]; });
    if (!shown.length) return '';
    return '<dl class="detail-facts">' + shown.map(function (r) {
      return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
    }).join('') + '</dl>';
  }

  function openDetail(html, image, focusSel) {
    S.detailOpen = true;
    el('detailPanel').innerHTML = html;
    setBackdrop('detailBackdropArt', image);
    el('detailOverlay').classList.remove('hidden');
    el('detailPanel').scrollTop = 0;
    var panel = el('detailPanel');
    var first = (focusSel && panel.querySelector(focusSel)) || panel.querySelector('.tv-btn.primary') || panel.querySelector('.focusable');
    if (first) first.focus();
  }

  function closeDetail() {
    S.detailOpen = false;
    S.detailSeq++;
    el('detailOverlay').classList.add('hidden');
    if (S.lastGridFocus && document.body.contains(S.lastGridFocus)) S.lastGridFocus.focus();
  }

  /** The copies of the title, when it has several: « Version  FR · 4K  VOSTFR · HD ». */
  function versionsHtml(versions) {
    if (!versions || versions.length < 2) return '';
    return '<div class="detail-versions" role="group" aria-label="Version"><span>Version</span>' +
      versions.map(function (v, i) {
        return '<button type="button" class="ver-btn focusable' + (v.current ? ' active' : '') + '" data-ver="' + i + '" aria-pressed="' + Boolean(v.current) + '">' + esc(v.label) + '</button>';
      }).join('') + '</div>';
  }

  /** Another copy opens in place of this one, the focus staying on the picker. */
  function bindVersions(versions, open) {
    var btns = el('detailPanel').querySelectorAll('[data-ver]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].onclick = function () {
        var at = Number(this.getAttribute('data-ver'));
        if (!versions[at].current) void open(versions[at].id, versions[at].sourceId, false, '[data-ver="' + at + '"]');
      };
    }
  }

  function epRowHtml(attr, idx, num, title, durationSecs, resumeSecs, watched, local, queuedNow) {
    var state = '';
    var cls = '';
    if (resumeSecs && !watched) { state = 'En cours · reprise à ' + fmtTime(resumeSecs); cls = 'progress'; }
    else if (watched) { state = 'Vu'; cls = 'ok'; }
    if (local) { state = state ? state + ' · Téléchargé' : 'Téléchargé sur le PC'; if (!cls) cls = 'ok'; }
    else if (queuedNow) { state = (state ? state + ' · ' : '') + 'En file sur le PC'; }
    var line = [fmtDuration(durationSecs), state].filter(Boolean).join(' · ');
    var pct = resumeSecs && durationSecs && !watched ? Math.max(2, Math.min(100, Math.round((resumeSecs / durationSecs) * 100))) : 0;
    return '<button type="button" class="ep-row focusable" ' + attr + '="' + idx + '">' +
      '<span class="ep-num">' + esc(num) + '</span>' +
      '<span class="ep-body">' +
        '<span class="ep-title">' + esc(title) + '</span>' +
        (line ? '<span class="ep-state ' + cls + '">' + esc(line) + '</span>' : '') +
        (pct ? '<span class="ep-bar"><span style="width:' + pct + '%"></span></span>' : '') +
      '</span>' +
    '</button>';
  }

  function openLibraryMovie(libId) {
    var m = (S.library && S.library.movies || []).find(function (x) { return x.libraryId === libId; });
    if (!m) return;
    var imgSrc = safeImgUrl(m.image);
    var size = fmtSize(m.sizeBytes);
    var h = detailCrumb('Bibliothèque') +
      (imgSrc ? '<img class="detail-poster-float" src="' + esc(imgSrc) + '" alt="" data-hide-err="1" />' : '') +
      '<div class="detail-main">' +
        '<h1 class="detail-title">' + esc(m.title) + '</h1>' +
        '<div class="detail-meta"><span class="chip ok">Sur le PC</span>' + (size ? '<span>' + esc(size) + '</span>' : '') + '</div>' +
        '<div class="detail-actions">' +
          '<button type="button" id="dPlay" class="tv-btn primary focusable">' + PLAY_ICON + (m.resumeSecs ? ('Reprendre · ' + fmtTime(m.resumeSecs)) : 'Lecture') + '</button>' +
          (m.resumeSecs ? '<button type="button" id="dStart" class="tv-btn focusable">Depuis le début</button>' : '') +
        '</div>' +
        (m.progressPct > 0 ? '<div class="detail-progress"><div style="width:' + Math.min(100, Number(m.progressPct)) + '%"></div></div>' : '') +
      '</div>';
    openDetail(h, m.image);
    el('dPlay').onclick = function () { void window.TV2026Player.play({ type: 'library', id: libId }, { title: m.title, startSecs: m.resumeSecs || 0 }); };
    if (el('dStart')) el('dStart').onclick = function () { void window.TV2026Player.play({ type: 'library', id: libId }, { title: m.title, fromStart: true }); };
    el('dBack').onclick = closeDetail;
  }

  function openLibrarySeries(idx) {
    var s = S.library && S.library.series ? S.library.series[idx] : null;
    if (!s) return;
    var buildNext = function (i) {
      var nxt = s.episodes[i + 1];
      if (!nxt) return null;
      return { payload: { type: 'library', id: nxt.libraryId }, title: nxt.title, startSecs: nxt.resumeSecs || 0, nextEp: buildNext(i + 1) };
    };
    var focusIdx = 0;
    for (var f = 0; f < s.episodes.length; f++) {
      if (!s.episodes[f].watched) { focusIdx = f; break; }
    }
    var h = detailCrumb('Bibliothèque') +
      '<div class="detail-main">' +
        '<h1 class="detail-title">' + esc(s.title) + '</h1>' +
        '<div class="detail-meta"><span class="chip ok">Sur le PC</span><span>' + s.episodes.length + ' épisode(s)</span><span>' + esc(fmtSize(s.totalSizeBytes)) + '</span></div>' +
      '</div>' +
      '<div class="ep-col ep-col-solo">' +
        s.episodes.map(function (ep, i) {
          return '<div class="ep-row-wrap">' + epRowHtml('data-lib-ep', i, i + 1, ep.title, 0, ep.resumeSecs, ep.watched, false, false) + '</div>';
        }).join('') +
      '</div>';
    openDetail(h, s.image, '[data-lib-ep="' + focusIdx + '"]');
    el('dBack').onclick = closeDetail;
    var btns = el('detailPanel').querySelectorAll('[data-lib-ep]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].onclick = function () {
        var ei = Number(this.getAttribute('data-lib-ep'));
        var ep = s.episodes[ei];
        void window.TV2026Player.play({ type: 'library', id: ep.libraryId }, { title: ep.title, startSecs: ep.resumeSecs || 0, nextEp: buildNext(ei) });
      };
    }
  }

  async function openMovieDetail(id, sourceId, latest, focusSel) {
    var seq = ++S.detailSeq;
    openDetail('<div class="empty-msg">Chargement de la fiche…</div>');
    try {
      var m = await window.TV2026Api.get(titlePath('movie', id, sourceId, latest));
      if (seq !== S.detailSeq || !S.detailOpen) return;
      // The copy shown may be another than the card's.
      if (sourceId && m.sourceId) { id = m.id; sourceId = m.sourceId; }
      var score = m.tmdbRating ? (fmtScore(m.tmdbRating) + ' TMDB') : fmtScore(m.rating);
      var imgSrc = safeImgUrl(m.image);
      var meta = [];
      if (m.year) meta.push('<span>' + esc(m.year) + '</span>');
      if (m.genre) meta.push('<span>' + esc(m.genre) + '</span>');
      if (m.durationSecs) meta.push('<span>' + esc(fmtDuration(m.durationSecs)) + '</span>');
      if (score) meta.push('<span class="score">' + esc(score) + '</span>');
      meta.push(m.local ? '<span class="chip ok">Téléchargé sur le PC</span>' : '<span class="chip">Catalogue IPTV</span>');
      var pct = m.resumeSecs && m.durationSecs ? Math.max(2, Math.min(100, Math.round((m.resumeSecs / m.durationSecs) * 100))) : 0;
      var h = detailCrumb('Films' + (m.genre ? ' › ' + m.genre : '')) +
        (imgSrc ? '<img class="detail-poster-float" src="' + esc(imgSrc) + '" alt="" data-hide-err="1" />' : '') +
        '<div class="detail-main">' +
          '<h1 class="detail-title">' + esc(m.title) + '</h1>' +
          '<div class="detail-meta">' + meta.join('') + '</div>' +
          (m.plot ? '<p class="detail-plot">' + esc(m.plot) + '</p>' : '') +
          '<div class="detail-actions">' +
            '<button type="button" id="dPlay" class="tv-btn primary focusable">' + PLAY_ICON + (m.resumeSecs ? ('Reprendre · ' + fmtTime(m.resumeSecs)) : 'Lecture') + '</button>' +
            (m.resumeSecs ? '<button type="button" id="dStart" class="tv-btn focusable">Depuis le début</button>' : '') +
            '<button type="button" id="dFav" class="tv-btn focusable' + (m.favorite ? ' is-on' : '') + '">' + favLabel(m.favorite) + '</button>' +
            (m.local || window.TV2026Api.isDirectMode() ? '' : '<button type="button" id="dDl" class="tv-btn focusable">Télécharger sur le PC</button>') +
          '</div>' +
          versionsHtml(m.versions) +
          (pct ? '<div class="detail-progress"><div style="width:' + pct + '%"></div></div>' : '') +
          factsHtml([['Réalisation', m.director], ['Avec', m.cast]]) +
        '</div>';
      openDetail(h, m.image, focusSel);
      bindVersions(m.versions, openMovieDetail);
      el('dPlay').onclick = function () { void window.TV2026Player.play(withSource({ type: 'movie', id: id }, sourceId), { title: m.title, startSecs: m.resumeSecs || 0 }); };
      if (el('dStart')) el('dStart').onclick = function () { void window.TV2026Player.play(withSource({ type: 'movie', id: id }, sourceId), { title: m.title, fromStart: true }); };
      el('dFav').onclick = async function () {
        try {
          var r = await window.TV2026Api.post('/api/favorite', withSource({ kind: 'movie', id: id, favorite: !m.favorite, title: m.title, image: m.image }, sourceId));
          m.favorite = r.favorite;
          el('dFav').textContent = favLabel(m.favorite);
          el('dFav').classList.toggle('is-on', Boolean(m.favorite));
          toast(m.favorite ? 'Ajouté à ta liste' : 'Retiré de ta liste');
        } catch (e) { toast(e.message); }
      };
      if (el('dDl')) {
        el('dDl').onclick = async function () {
          el('dDl').disabled = true;
          try {
            await window.TV2026Api.post('/api/download', withSource({ kind: 'movie', id: id }, sourceId));
            el('dDl').textContent = '✓ En file sur le PC';
            toast('Téléchargement ajouté sur le PC');
          } catch (e) { toast(e.message); el('dDl').disabled = false; }
        };
      }
      el('dBack').onclick = closeDetail;
    } catch (e) {
      if (seq !== S.detailSeq || !S.detailOpen) return;
      openDetail('<div class="empty-msg">' + esc(e.message) + '</div>');
    }
  }

  async function openSeriesDetail(id, sourceId, latest, focusSel) {
    var seq = ++S.detailSeq;
    openDetail('<div class="empty-msg">Chargement des saisons…</div>');
    try {
      var s = await window.TV2026Api.get(titlePath('series', id, sourceId, latest));
      if (seq !== S.detailSeq || !S.detailOpen) return;
      if (sourceId && s.sourceId) { id = s.id; sourceId = s.sourceId; }
      var pickSeason = function () {
        for (var a = 0; a < s.seasons.length; a++) {
          var eps = s.seasons[a].episodes;
          for (var b = 0; b < eps.length; b++) {
            if (eps[b].resumeSecs && !eps[b].watched) return s.seasons[a].seasonNumber;
          }
        }
        return s.seasons.length ? s.seasons[0].seasonNumber : 1;
      };
      var selSeason = pickSeason();
      var queued = {};
      var draw = function (focusSel) {
        var season = s.seasons.find(function (x) { return x.seasonNumber === selSeason; }) || s.seasons[0];
        var buildNext = function (i) {
          if (!season || !season.episodes[i + 1]) return null;
          var n = season.episodes[i + 1];
          return {
            payload: withSource({ type: 'episode', id: n.id, seriesId: id }, sourceId),
            title: s.title + ' S' + pad2(n.season) + 'E' + pad2(n.episodeNum),
            startSecs: n.resumeSecs || 0,
            nextEp: buildNext(i + 1)
          };
        };
        var meta = [];
        if (s.year) meta.push('<span>' + esc(s.year) + '</span>');
        if (s.genre) meta.push('<span>' + esc(s.genre) + '</span>');
        meta.push('<span>' + s.seasons.length + ' saison' + (s.seasons.length > 1 ? 's' : '') + '</span>');
        if (s.rating) meta.push('<span class="score">' + esc(fmtScore(s.rating)) + '</span>');

        var tabs = s.seasons.map(function (sn) {
          var seen = sn.episodes.filter(function (ep) { return ep.watched; }).length;
          var note = seen && seen === sn.episodes.length ? 'Vue' : (seen ? seen + ' / ' + sn.episodes.length : sn.episodes.length + ' ép.');
          return '<button type="button" class="season-tab focusable' + (sn.seasonNumber === selSeason ? ' active' : '') + '" data-sn="' + sn.seasonNumber + '">' +
            '<span>Saison ' + sn.seasonNumber + '</span><span class="season-note">' + esc(note) + '</span></button>';
        }).join('');

        var epHtml = '';
        var focusIdx = 0;
        if (season) {
          var localCount = season.episodes.filter(function (ep) { return ep.local; }).length;
          var foundFocus = false;
          epHtml = '<div class="ep-col-head"><h2>Saison ' + season.seasonNumber + '</h2><span>' +
            season.episodes.length + ' épisode' + (season.episodes.length > 1 ? 's' : '') +
            (localCount ? ' · ' + localCount + ' téléchargé' + (localCount > 1 ? 's' : '') : '') + '</span></div>' +
            season.episodes.map(function (ep, i) {
              if (!foundFocus && !ep.watched) { focusIdx = i; foundFocus = true; }
              var isDone = ep.local || Boolean(queued[ep.id]);
              return '<div class="ep-row-wrap">' +
                epRowHtml('data-ep-idx', i, ep.episodeNum, ep.title, ep.durationSecs, ep.resumeSecs, ep.watched, ep.local, queued[ep.id]) +
                (window.TV2026Api.isDirectMode() ? '' : ('<button type="button" class="ep-dl-btn focusable' + (isDone ? ' done' : '') + '" data-ep-dl="' + esc(ep.id) + '"' + (isDone ? ' disabled' : '') + '>' + (ep.local ? '✓ Sur le PC' : queued[ep.id] ? '✓ En file' : 'Télécharger') + '</button>')) +
              '</div>';
            }).join('');
        }

        var h = detailCrumb('Séries') +
          '<div class="detail-main">' +
            '<h1 class="detail-title">' + esc(s.title) + '</h1>' +
            '<div class="detail-meta">' + meta.join('') + '</div>' +
            (s.plot ? '<p class="detail-plot detail-plot-short">' + esc(s.plot) + '</p>' : '') +
            '<div class="detail-actions">' +
              '<button type="button" id="sFav" class="tv-btn focusable' + (s.favorite ? ' is-on' : '') + '">' + favLabel(s.favorite) + '</button>' +
              (season && !window.TV2026Api.isDirectMode() ? '<button type="button" id="sDlSeason" class="tv-btn focusable"><span class="key-dot key-yellow" aria-hidden="true"></span>Télécharger la saison ' + season.seasonNumber + '</button>' : '') +
            '</div>' +
            versionsHtml(s.versions) +
          '</div>' +
          '<div class="series-layout">' +
            '<div class="season-col">' + tabs + '</div>' +
            '<div class="ep-col">' + epHtml + '</div>' +
          '</div>';
        openDetail(h, s.image, focusSel || ('[data-ep-idx="' + focusIdx + '"]'));
        el('dBack').onclick = closeDetail;
        bindVersions(s.versions, openSeriesDetail);
        el('sFav').onclick = async function () {
          try {
            var r = await window.TV2026Api.post('/api/favorite', withSource({ kind: 'series', id: id, favorite: !s.favorite, title: s.title, image: s.image }, sourceId));
            s.favorite = r.favorite;
            el('sFav').textContent = favLabel(s.favorite);
            el('sFav').classList.toggle('is-on', Boolean(s.favorite));
            toast(s.favorite ? 'Ajoutée à ta liste' : 'Retirée de ta liste');
          } catch (e) { toast(e.message); }
        };
        if (el('sDlSeason') && season) {
          el('sDlSeason').onclick = async function () {
            el('sDlSeason').disabled = true;
            try {
              var r = await window.TV2026Api.post('/api/download', withSource({ kind: 'season', seriesId: id, seasonNumber: season.seasonNumber }, sourceId));
              season.episodes.forEach(function (ep) { if (!ep.local) queued[ep.id] = true; });
              toast(r.added > 0 ? (r.added + ' épisode(s) en file sur le PC') : 'Déjà téléchargé');
              draw('#sFav');
            } catch (e) { toast(e.message); el('sDlSeason').disabled = false; }
          };
        }
        var spBtns = el('detailPanel').querySelectorAll('[data-sn]');
        for (var a = 0; a < spBtns.length; a++) {
          spBtns[a].onclick = function () {
            selSeason = Number(this.getAttribute('data-sn'));
            draw('[data-sn="' + selSeason + '"]');
          };
        }
        if (season) {
          var epBtns = el('detailPanel').querySelectorAll('[data-ep-idx]');
          for (var b = 0; b < epBtns.length; b++) {
            epBtns[b].onclick = function () {
              var ei = Number(this.getAttribute('data-ep-idx'));
              var ep = season.episodes[ei];
              var epTitle = s.title + ' S' + pad2(ep.season) + 'E' + pad2(ep.episodeNum);
              void window.TV2026Player.play(withSource({ type: 'episode', id: ep.id, seriesId: id }, sourceId), { title: epTitle, startSecs: ep.resumeSecs || 0, nextEp: buildNext(ei) });
            };
          }
          var dlBtns = el('detailPanel').querySelectorAll('[data-ep-dl]');
          for (var c = 0; c < dlBtns.length; c++) {
            dlBtns[c].onclick = async function () {
              var epId = Number(this.getAttribute('data-ep-dl'));
              this.disabled = true;
              try {
                await window.TV2026Api.post('/api/download', withSource({ kind: 'series', id: epId, seriesId: id }, sourceId));
                queued[epId] = true;
                this.classList.add('done');
                this.textContent = '✓ En file';
                toast('Épisode ajouté sur le PC');
              } catch (e) { toast(e.message); this.disabled = false; }
            };
          }
        }
      };
      draw(focusSel);
    } catch (e) {
      if (seq !== S.detailSeq || !S.detailOpen) return;
      openDetail('<div class="empty-msg">' + esc(e.message) + '</div>');
    }
  }

  /* --- Samsung TV remote keyboard events --- */
  var navButtons = el('sideNav').querySelectorAll('.nav-btn');
  for (var n = 0; n < navButtons.length; n++) {
    navButtons[n].onclick = function () {
      var targetSec = this.getAttribute('data-sec');
      S.selectedCat = S.selectedCats[targetSec] || '';
      void loadSection(targetSec, true);
    };
  }

  // LG Magic Remote / mouse pointer: hovering a focusable element moves the D-pad focus to it
  document.addEventListener('mouseover', function (e) {
    var t = e.target;
    while (t && t !== document && !(t.classList && t.classList.contains('focusable'))) t = t.parentNode;
    if (!t || t === document || t === document.activeElement || t.disabled) return;
    var scope = getActiveScope();
    if (!scope || !scope.contains(t)) return;
    if (window.TV2026Player.isActive()) window.TV2026Player.showOsd();
    try { t.focus(); } catch (_e) {}
  });

  // Left/Right inside a text field: let the native caret move while it can,
  // then leave the field so side-by-side inputs (host/port, user/password)
  // stay reachable with the remote. password/number fields may throw on
  // selectionStart or return null: navigate in that case.
  function inputKeepsCaret(node, dir) {
    if (!node || node.tagName !== 'INPUT') return false;
    var start = null;
    var end = null;
    try {
      start = node.selectionStart;
      end = node.selectionEnd;
    } catch (_e) {
      return false;
    }
    if (typeof start !== 'number' || typeof end !== 'number') return false;
    var len = node.value ? node.value.length : 0;
    if (dir === 'left') return start > 0;
    return end < len;
  }

  document.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    var activeTag = document.activeElement ? document.activeElement.tagName : '';

    if (window.TV2026Player.isActive()) {
      var osdWasVisible = window.TV2026Player.isOsdVisible();
      if (isBackKey(k) || k === 413) { // Return (Samsung 10009 / LG 461) / Escape / MediaStop
        e.preventDefault();
        window.TV2026Player.stop();
        return;
      }
      if (k === 415) { // MediaPlay
        e.preventDefault();
        window.TV2026Player.resume();
        return;
      }
      if (k === 19) { // MediaPause
        e.preventDefault();
        window.TV2026Player.pause();
        return;
      }
      if (k === 10252) { // MediaPlayPause
        e.preventDefault();
        window.TV2026Player.togglePause();
        return;
      }
      if (k === 412) { e.preventDefault(); window.TV2026Player.seekDelta(-30); return; } // Rewind
      if (k === 417) { e.preventDefault(); window.TV2026Player.seekDelta(30); return; } // FastForward
      if (k === 403) { e.preventDefault(); window.TV2026Player.showOsd(); window.TV2026Player.cycleAudio(); return; } // Red
      if (k === 404) { e.preventDefault(); window.TV2026Player.showOsd(); window.TV2026Player.cycleSubtitle(); return; } // Green
      if (k === 405) { e.preventDefault(); window.TV2026Player.showOsd(); if (window.TV2026Player.resync) window.TV2026Player.resync(); return; } // Yellow
      // When OSD was hidden, OK toggles pause (never accidentally clicks Stop!) and arrows reveal OSD + refocus Play/Pause
      if (!osdWasVisible && (k === 13 || k === 37 || k === 38 || k === 39 || k === 40)) {
        e.preventDefault();
        if (k === 13) {
          window.TV2026Player.togglePause();
        } else {
          window.TV2026Player.showOsd();
          if (el('osdToggle')) el('osdToggle').focus();
        }
        return;
      }
      if (k === 13 || k === 37 || k === 38 || k === 39 || k === 40) {
        window.TV2026Player.showOsd();
      }
    }

    // Back / Return key (Samsung 10009, LG webOS 461, Escape in desktop preview)
    if (isBackKey(k)) {
      e.preventDefault();
      if (S.catOpen) { closeCategoryPicker(true); return; }
      if (S.detailOpen) { closeDetail(); return; }
      if (!el('pairScreen').classList.contains('hidden') && (window.TV2026Api.loadConfig() || window.TV2026Api.hasDirectConfig())) {
        showAppShell(S.section);
        return;
      }
      try {
        stopPcAutoReconnectLoop();
        notifyRemoteOffline();
      } catch (_e) {}
      setTimeout(exitApp, 120);
      return;
    }

    // Yellow key on a series sheet: download the selected season on the PC
    if (k === 405 && S.detailOpen && el('sDlSeason') && !el('sDlSeason').disabled) {
      e.preventDefault();
      el('sDlSeason').click();
      return;
    }

    // D-pad arrows (allow native cursor movement inside focused text inputs only for left/right)
    if (k === 37) { if (!inputKeepsCaret(document.activeElement, 'left')) { e.preventDefault(); moveFocus('left'); } return; }
    if (k === 39) { if (!inputKeepsCaret(document.activeElement, 'right')) { e.preventDefault(); moveFocus('right'); } return; }
    if (k === 38) { e.preventDefault(); moveFocus('up'); return; }
    if (k === 40) { e.preventDefault(); moveFocus('down'); return; }
    if (k === 13 && activeTag !== 'INPUT' && document.activeElement && document.activeElement.click) {
      e.preventDefault();
      document.activeElement.click();
    }
  });

  /* --- Phone remote control bridge (instant long-poll in PC mode) --- */
  var remotePollGen = 0;
  var remotePushTimer = null;

  function canPollPc() {
    return !document.hidden && !window.TV2026Api.isDirectMode() && Boolean(window.TV2026Api.loadConfig());
  }

  function handleRemoteCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return;
    if (cmd.type === 'play' && cmd.payload) {
      if (S.catOpen) closeCategoryPicker(false);
      if (S.detailOpen) closeDetail();
      if (!el('pairScreen').classList.contains('hidden')) {
        el('pairScreen').classList.add('hidden');
        el('appShell').classList.remove('hidden');
      }
      toast('Lancé depuis le téléphone');
      void window.TV2026Player.play(cmd.payload, {
        title: cmd.title || 'Lecture',
        fromStart: Boolean(cmd.fromStart),
        nextEp: cmd.nextEp || null
      });
      return;
    }
    if (cmd.type === 'player') {
      var act = cmd.action;
      if (act === 'toggle') window.TV2026Player.togglePause();
      else if (act === 'pause') window.TV2026Player.pause();
      else if (act === 'resume') window.TV2026Player.resume();
      else if (act === 'stop') window.TV2026Player.stop();
      else if (act === 'seek') window.TV2026Player.seekTo(Number(cmd.value || 0));
      else if (act === 'seekDelta') window.TV2026Player.seekDelta(Number(cmd.value || 0));
      else if (act === 'cycleAudio') window.TV2026Player.cycleAudio();
      else if (act === 'cycleSubtitle') window.TV2026Player.cycleSubtitle();
      else if (act === 'resync' && window.TV2026Player.resync) window.TV2026Player.resync();
      else if (act === 'toggleLiveSync' && window.TV2026Player.toggleLiveSyncMode) window.TV2026Player.toggleLiveSyncMode();
      else if (act === 'next') window.TV2026Player.playNextEpisode();
      return;
    }
    if (cmd.type === 'nav') {
      var nav = cmd.action;
      if (window.TV2026Player.isActive()) {
        window.TV2026Player.showOsd();
        if (nav === 'back' || nav === 'home') window.TV2026Player.stop();
        else if (nav === 'ok') window.TV2026Player.togglePause();
        else if (nav === 'left') window.TV2026Player.seekDelta(-10);
        else if (nav === 'right') window.TV2026Player.seekDelta(30);
        else if (nav === 'up') window.TV2026Player.cycleAudio();
        else if (nav === 'down') window.TV2026Player.cycleSubtitle();
        return;
      }
      if (nav === 'up' || nav === 'down' || nav === 'left' || nav === 'right') {
        moveFocus(nav);
      } else if (nav === 'ok') {
        if (document.activeElement && document.activeElement.click) document.activeElement.click();
      } else if (nav === 'back') {
        if (S.catOpen) closeCategoryPicker(true);
        else if (S.detailOpen) closeDetail();
      } else if (nav === 'home') {
        if (S.catOpen) closeCategoryPicker(false);
        if (S.detailOpen) closeDetail();
        void loadSection('home', true);
      }
      return;
    }
    if (cmd.type === 'search' && typeof cmd.query === 'string' && cmd.query.trim()) {
      if (window.TV2026Player.isActive()) window.TV2026Player.stop();
      if (S.catOpen) closeCategoryPicker(false);
      if (S.detailOpen) closeDetail();
      S.searchQuery = cmd.query.trim();
      void loadSection('search', true);
      toast('Recherche : ' + S.searchQuery);
    }
  }

  function pushRemoteStateNow() {
    if (!canPollPc()) return;
    if (remotePushTimer) return;
    remotePushTimer = setTimeout(function () {
      remotePushTimer = null;
      if (!canPollPc()) return;
      window.TV2026Api.post('/api/tizen/poll', {
        player: window.TV2026Player.getState(),
        telemetryOnly: true,
        waitMs: 0
      }, 4000).catch(function () {});
    }, 150);
  }

  function notifyRemoteOffline() {
    remotePollGen++;
    clearTimeout(remotePushTimer);
    remotePushTimer = null;
    if (!window.TV2026Api.isDirectMode() && window.TV2026Api.loadConfig()) {
      window.TV2026Api.post('/api/tizen/poll', { offline: true, waitMs: 0 }, 2500).catch(function () {});
    }
  }

  function startRemotePollLoop() {
    if (!canPollPc()) return;
    var gen = ++remotePollGen;
    (async function loop() {
      while (gen === remotePollGen && canPollPc()) {
        try {
          var waitMs = window.TV2026Player.isActive() ? 2000 : 10000;
          var res = await window.TV2026Api.post('/api/tizen/poll', {
            player: window.TV2026Player.getState(),
            waitMs: waitMs
          }, 18000);
          if (gen !== remotePollGen) break;
          if (res && Array.isArray(res.commands)) {
            for (var i = 0; i < res.commands.length; i++) {
              handleRemoteCommand(res.commands[i]);
            }
          }
        } catch (err) {
          if (gen !== remotePollGen) break;
          if (err && err.code === 401) break;
          await new Promise(function (resolve) { setTimeout(resolve, 4000); });
        }
      }
    })();
  }

  var pcReconnectTimer = null;

  function stopPcAutoReconnectLoop() {
    clearTimeout(pcReconnectTimer);
    pcReconnectTimer = null;
  }

  function startPcAutoReconnectLoop(immediate) {
    stopPcAutoReconnectLoop();
    if (
      document.hidden ||
      S.manualDirect ||
      !window.TV2026Api.isDirectMode() ||
      !window.TV2026Api.loadConfig()
    ) {
      return;
    }
    var check = async function () {
      pcReconnectTimer = null;
      if (
        document.hidden ||
        S.manualDirect ||
        !window.TV2026Api.isDirectMode() ||
        !window.TV2026Api.loadConfig()
      ) {
        return;
      }
      if (!window.TV2026Player.isActive()) {
        var ping = await window.TV2026Api.pingPc(2000);
        if (
          !document.hidden &&
          !S.manualDirect &&
          window.TV2026Api.isDirectMode() &&
          !window.TV2026Player.isActive()
        ) {
          if (ping.ok) {
            window.TV2026Api.setMode('pc');
            refreshModeUi();
            startRemotePollLoop();
            void syncWithPc();
            toast('PC TV2026 détecté — connecté au PC');
            if (S.section === 'library' || S.section === 'guide') {
              void loadSection(S.section, true);
            }
            return;
          }
          if (ping.reason === '401') return;
        }
      }
      pcReconnectTimer = setTimeout(check, 15000);
    };
    pcReconnectTimer = setTimeout(check, immediate ? 400 : 15000);
  }

  function resumeRemoteLinks() {
    if (document.hidden) return;
    if (canPollPc()) {
      startRemotePollLoop();
    } else if (window.TV2026Api.isDirectMode() && window.TV2026Api.loadConfig() && !S.manualDirect) {
      startPcAutoReconnectLoop(true);
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      stopPcAutoReconnectLoop();
      notifyRemoteOffline();
    } else {
      resumeRemoteLinks();
    }
  });
  window.addEventListener('pagehide', function () {
    stopPcAutoReconnectLoop();
    notifyRemoteOffline();
  });
  window.addEventListener('pageshow', resumeRemoteLinks);

  window.TV2026Player.configure({
    onToast: toast,
    onStateChange: pushRemoteStateNow,
    onClose: function () {
      if (S.detailOpen) {
        var first = el('detailPanel').querySelector('.tv-btn.primary') || el('detailPanel').querySelector('.focusable');
        if (first) first.focus();
      } else if (S.lastGridFocus && document.body.contains(S.lastGridFocus)) {
        S.lastGridFocus.focus();
      }
      if (window.TV2026Api.isDirectMode() && window.TV2026Api.loadConfig() && !S.manualDirect) {
        startPcAutoReconnectLoop(true);
      }
    }
  });

  // Delegated broken-image hiding (avoids inline onerror handlers)
  document.addEventListener('error', function (e) {
    var tgt = e.target;
    if (tgt && tgt.tagName === 'IMG' && tgt.getAttribute('data-hide-err') === '1') {
      tgt.style.display = 'none';
    }
  }, true);

  if (window.TV2026Xtream && window.TV2026Api && window.TV2026Player) {
    window.__TV2026_APP_BOOTED__ = true;
    try {
      localStorage.removeItem('tv2026_tizen_ota_booting');
      if (window.__TV2026_OTA_HASH__) localStorage.removeItem('tv2026_tizen_ota_failed_v1');
    } catch (_e) {}
  }

  registerSamsungKeys();
  (async function boot() {
    var best = await window.TV2026Api.detectBestMode();
    if (best.mode === 'pair') {
      showPairScreen(best.reason || '', 'pc');
      return;
    }
    if (best.mode === 'direct') {
      showAppShell('home');
      if (best.fallbackFromPc) {
        toast(best.pcAuthExpired
          ? 'Session PC expirée — mode TV activé.'
          : 'PC éteint — bascule automatique en mode TV.');
      }
      return;
    }
    showAppShell('home');
    if (window.__TV2026_OTA_UPDATED__) {
      toast('Interface TV mise à jour automatiquement depuis le PC !');
    }
  })();
})();
