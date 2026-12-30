/* TV2026 — LG webOS player adapter (HTML5 <video>), drop-in replacement for tizen-app/js/avplay.js.
 * Exposes the exact same window.TV2026Player interface used by app.js.
 * Mirrors avplay.js logic: Direct Play first, automatic PC HLS audio/video conversion
 * (/api/hls/start) when the PC probe flags DTS/TrueHD (needsAudioTranscode), on playback error,
 * or when the TV decodes video but no audio (LG models without DTS decoder often stay silent).
 * Strict ES2017 (no ?. / ??) so the same rules as the Tizen build apply.
 */
(function () {
  var LIVE_HLS_SYNC_KEY = 'tv2026_tizen_live_hls_sync_v1';

  var state = {
    active: false,
    playSeq: 0,
    usingHls: false,
    preferVideoCopy: false,
    hlsSessionId: null,
    hlsStartSecs: 0,
    payload: null,
    title: '',
    live: false,
    local: false,
    directXtream: false,
    fallbackStreamUrl: null,
    lastPlayUrl: null,
    hasPlayed: false,
    paused: false,
    needsReconnectOnResume: false,
    directRetryCount: 0,
    retryTimer: null,
    smoothSince: 0,
    positionSecs: 0,
    durationSecs: 0,
    audioTracks: [],
    selectedAudioIdx: 0,
    subtitleTracks: [],
    selectedSubIdx: -1,
    nextEp: null,
    triedHlsFallback: false,
    osdTimer: null,
    silentAudioTimer: null,
    lastProgressSentAt: 0,
    onClose: null,
    onToast: null,
    onStateChange: null
  };

  function notifyStateChange() {
    if (state.onStateChange) {
      try { state.onStateChange(); } catch (_e) {}
    }
  }

  function el(id) { return document.getElementById(id); }
  function video() { return el('fallbackVideo'); }
  function toast(msg) { if (state.onToast) state.onToast(msg); }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    var mm = (m < 10 ? '0' : '') + m;
    var ss = (s < 10 ? '0' : '') + s;
    return h > 0 ? ((h < 10 ? '0' : '') + h + ':' + mm + ':' + ss) : (mm + ':' + ss);
  }

  function stripMarkup(input) {
    var src = String(input || '');
    var out = '';
    var inTag = false;
    for (var i = 0; i < src.length; i++) {
      var ch = src.charAt(i);
      if (ch === '<') { inTag = true; continue; }
      if (ch === '>') { inTag = false; continue; }
      if (!inTag) out += ch;
    }
    return out.trim();
  }

  function showSpinner(text) {
    el('playerSpinnerTxt').textContent = text || 'Chargement…';
    el('playerSpinner').classList.remove('hidden');
  }
  function hideSpinner() {
    el('playerSpinner').classList.add('hidden');
  }

  function showOsd() {
    el('playerOsd').classList.remove('osd-hidden');
    clearTimeout(state.osdTimer);
    if (!state.paused) {
      state.osdTimer = setTimeout(function () {
        if (state.active && !state.paused) {
          el('playerOsd').classList.add('osd-hidden');
        }
      }, 4500);
    }
  }

  function updateProgressUi() {
    var row = el('osdProgressRow');
    if (state.live || !state.durationSecs || state.durationSecs <= 0) {
      row.classList.add('hidden');
      return;
    }
    row.classList.remove('hidden');
    el('osdPos').textContent = fmtTime(state.positionSecs);
    el('osdDur').textContent = fmtTime(state.durationSecs);
    var pct = Math.max(0, Math.min(100, (state.positionSecs / state.durationSecs) * 100));
    el('osdBarFill').style.width = pct.toFixed(1) + '%';
  }

  function syncProgress(force) {
    if (!state.active || !state.hasPlayed || state.live || !state.payload || state.payload.type === 'live') return;
    var now = Date.now();
    if (!force && now - state.lastProgressSentAt < 15000) return;
    if (state.positionSecs < 5) return;
    state.lastProgressSentAt = now;
    window.TV2026Api.post('/api/progress', {
      type: state.payload.type,
      id: state.payload.id,
      seriesId: state.payload.seriesId,
      sourceId: state.payload.sourceId,
      title: state.title,
      positionSecs: Math.floor(state.positionSecs),
      durationSecs: state.durationSecs > 0 ? Math.floor(state.durationSecs) : null
    }, 6000).catch(function () {});
  }

  function clearSubtitleBox() {
    el('subBox').textContent = '';
    el('subBox').classList.add('hidden');
  }

  function detachVideoHandlers(v) {
    v.onloadedmetadata = null;
    v.ontimeupdate = null;
    v.onended = null;
    v.onerror = null;
    v.onwaiting = null;
    v.onplaying = null;
    v.oncanplay = null;
    if (v.textTracks) {
      for (var i = 0; i < v.textTracks.length; i++) {
        v.textTracks[i].oncuechange = null;
        try { v.textTracks[i].mode = 'disabled'; } catch (_e) {}
      }
    }
  }

  function stopHardwareEngines() {
    clearTimeout(state.osdTimer);
    clearTimeout(state.silentAudioTimer);
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
    clearSubtitleBox();
    var avObj = el('av-player');
    if (avObj) avObj.classList.add('hidden');
    var v = video();
    if (v) {
      detachVideoHandlers(v);
      try { v.pause(); } catch (_e2) {}
      v.removeAttribute('src');
      try { v.load(); } catch (_e3) {}
      v.classList.add('hidden');
    }
  }

  function stopRemoteHlsSession() {
    var sid = state.hlsSessionId;
    state.hlsSessionId = null;
    if (sid) {
      window.TV2026Api.post('/api/hls/stop', { sessionId: sid }, 5000).catch(function () {});
    }
  }

  function isFrenchLang(lang) {
    var l = String(lang || '').toLowerCase();
    return l === 'fre' || l === 'fra' || l === 'fr' || l.indexOf('fr-') === 0 || l.indexOf('french') !== -1 || l.indexOf('français') !== -1;
  }

  /* Container tracks exposed by the webOS media pipeline (Direct Play only). */
  function refreshVideoTracks() {
    state.audioTracks = [];
    state.subtitleTracks = [];
    state.selectedAudioIdx = 0;
    state.selectedSubIdx = -1;
    var v = video();
    try {
      var at = v.audioTracks;
      if (at && at.length) {
        for (var i = 0; i < at.length; i++) {
          state.audioTracks.push({
            index: i,
            lang: at[i].language || at[i].label || ('Piste ' + (i + 1))
          });
          if (at[i].enabled) state.selectedAudioIdx = i;
        }
      }
    } catch (_e) {}
    try {
      var tt = v.textTracks;
      if (tt && tt.length) {
        for (var j = 0; j < tt.length; j++) {
          if (tt[j].kind !== 'subtitles' && tt[j].kind !== 'captions') continue;
          try { tt[j].mode = 'disabled'; } catch (_e2) {}
          state.subtitleTracks.push({
            index: j,
            lang: tt[j].language || tt[j].label || ('ST ' + (state.subtitleTracks.length + 1))
          });
        }
      }
    } catch (_e3) {}
  }

  function selectAudioTrack(trackIdx) {
    var at = video().audioTracks;
    if (!at || !at.length) return false;
    try {
      for (var i = 0; i < at.length; i++) at[i].enabled = (i === trackIdx);
      return true;
    } catch (_e) {
      return false;
    }
  }

  function selectPreferredFrenchAudio() {
    if (state.usingHls || state.audioTracks.length <= 1) return;
    for (var j = 0; j < state.audioTracks.length; j++) {
      if (isFrenchLang(state.audioTracks[j].lang)) {
        state.selectedAudioIdx = j;
        selectAudioTrack(state.audioTracks[j].index);
        break;
      }
    }
  }

  function applySubtitleSelection() {
    var v = video();
    var tt = v.textTracks;
    clearSubtitleBox();
    if (!tt) return;
    var wanted = state.selectedSubIdx >= 0 ? state.subtitleTracks[state.selectedSubIdx] : null;
    for (var i = 0; i < tt.length; i++) {
      var track = tt[i];
      track.oncuechange = null;
      if (wanted && wanted.index === i) {
        // 'hidden' = cues fire but the TV does not draw them: we render them in #subBox with the app style
        try { track.mode = 'hidden'; } catch (_e) {}
        track.oncuechange = onCueChange;
      } else {
        try { track.mode = 'disabled'; } catch (_e2) {}
      }
    }
  }

  function onCueChange() {
    if (!state.active) return;
    var box = el('subBox');
    var cues = this.activeCues;
    var parts = [];
    if (cues) {
      for (var i = 0; i < cues.length; i++) {
        var txt = stripMarkup(cues[i].text || '');
        if (txt) parts.push(txt);
      }
    }
    if (parts.length && state.selectedSubIdx >= 0) {
      box.textContent = parts.join('\n');
      box.classList.remove('hidden');
    } else {
      clearSubtitleBox();
    }
  }

  function parseSafeMediaUrl(url) {
    if (typeof url !== 'string') return null;
    try {
      var u = new URL(url.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return u.href;
    } catch (_e) {
      return null;
    }
  }

  function currentAudioOrder() {
    var tr = state.audioTracks[state.selectedAudioIdx];
    return tr ? tr.index : undefined;
  }

  /* Same decision tree as avplay.js onerror / prepareAsync failure.
   * codecErr: the TV cannot decode the stream (MediaError 3/4, NotSupportedError),
   * as opposed to a network drop. */
  function handlePlaybackFailure(seq, detail, codecErr) {
    if (!state.active || seq !== state.playSeq) return;

    // Connection dropped while the user had PAUSED: never restart playback on its
    // own in an empty living room. Park and reconnect when the user presses Resume.
    if (state.paused && !codecErr) {
      stopHardwareEngines();
      hideSpinner();
      state.needsReconnectOnResume = true;
      showOsd();
      notifyStateChange();
      return;
    }

    // Codec/format unsupported: jump straight to PC HLS without wasting Direct Play retries.
    if (codecErr && !state.directXtream && !state.usingHls && !state.triedHlsFallback) {
      state.triedHlsFallback = true;
      toast('Bascule automatique en conversion audio/vidéo PC…');
      void startHlsPlayback(state.positionSecs || 0, currentAudioOrder());
      return;
    }

    // Network/CDN hiccup after the video already played: the TV proved it decodes
    // this stream, so retry Direct Play with backoff instead of transcoding on the PC.
    if (!state.usingHls && state.hasPlayed && !codecErr) {
      if (state.directRetryCount < 5) {
        retryDirectPlayback(seq, false);
        return;
      }
      hideSpinner();
      toast('Connexion IPTV interrompue' + (detail ? ' (' + detail + ')' : '') + ' — réessayez la lecture.');
      stop();
      return;
    }

    if (state.directXtream) {
      if (state.fallbackStreamUrl) {
        var fb = state.fallbackStreamUrl;
        state.fallbackStreamUrl = null;
        stopHardwareEngines();
        openInVideo(fb, 0, seq);
        return;
      }
      hideSpinner();
      toast('Flux ou codec non supporté en mode TV (ex. DTS). Allumez le PC pour la conversion auto.');
      stop();
      return;
    }
    if (!state.usingHls && !state.triedHlsFallback) {
      state.triedHlsFallback = true;
      toast('Bascule automatique en conversion audio/vidéo PC…');
      void startHlsPlayback(state.positionSecs || 0, currentAudioOrder());
      return;
    }
    hideSpinner();
    toast('Erreur lecteur TV' + (detail ? ' (' + detail + ')' : ''));
    stop();
  }

  /* Port of avplay.js retryDirectPlayback: reopen the Direct Play URL at the last
   * position, 5 attempts with progressive backoff. */
  function retryDirectPlayback(seq, immediate) {
    state.directRetryCount++;
    state.smoothSince = 0;
    var resumeSecs = state.live ? 0 : Math.max(0, Math.floor(state.positionSecs || 0));
    var delays = [1500, 2500, 4000, 6000, 8000];
    var delayMs = immediate ? 50 : delays[Math.min(state.directRetryCount - 1, delays.length - 1)];
    stopHardwareEngines();
    showSpinner(immediate ? 'Reprise de la lecture…' : ('Micro-coupure réseau — reprise (' + state.directRetryCount + '/5)…'));
    if (!immediate && state.directRetryCount === 1) {
      toast('Micro-coupure du flux IPTV — reprise automatique…');
    }
    state.retryTimer = setTimeout(function () {
      state.retryTimer = null;
      if (!state.active || seq !== state.playSeq) return;
      if (state.directXtream && state.lastPlayUrl) {
        openInVideo(state.lastPlayUrl, resumeSecs, seq);
        return;
      }
      window.TV2026Api.post('/api/media-link', Object.assign({}, state.payload, { client: 'webos' }))
        .then(function (link) {
          if (!state.active || seq !== state.playSeq) return;
          state.lastPlayUrl = link.streamUrl;
          openInVideo(link.streamUrl, resumeSecs, seq);
        })
        .catch(function () {
          if (!state.active || seq !== state.playSeq) return;
          if (state.directRetryCount < 5) {
            retryDirectPlayback(seq, false);
          } else {
            hideSpinner();
            toast('Connexion perdue avec le serveur.');
            stop();
          }
        });
    }, delayMs);
  }

  /* LG TVs without a DTS/TrueHD decoder usually play the picture silently instead of raising an error.
   * After a few seconds of playback, if video bytes are decoded but zero audio bytes, switch to PC HLS. */
  function armSilentAudioWatchdog(seq) {
    clearTimeout(state.silentAudioTimer);
    if (state.directXtream || state.usingHls || state.triedHlsFallback) return;
    state.silentAudioTimer = setTimeout(function () {
      if (!state.active || seq !== state.playSeq || state.paused || state.usingHls) return;
      var v = video();
      var aBytes = v.webkitAudioDecodedByteCount;
      var vBytes = v.webkitVideoDecodedByteCount;
      if (typeof aBytes === 'number' && typeof vBytes === 'number' && vBytes > 0 && aBytes === 0) {
        state.triedHlsFallback = true;
        toast('Audio non décodé par la TV → conversion audio sur le PC…');
        void startHlsPlayback(state.positionSecs || 0);
      }
    }, 7000);
  }

  function openInVideo(url, resumeSecs, seq) {
    var safeUrl = parseSafeMediaUrl(url);
    if (!safeUrl) {
      hideSpinner();
      toast('URL média invalide.');
      stop();
      return;
    }
    var v = video();
    var avObj = el('av-player');
    if (avObj) avObj.classList.add('hidden');
    v.classList.remove('hidden');
    detachVideoHandlers(v);
    var resumeApplied = false;
    var watchdogArmed = false;

    v.onloadedmetadata = function () {
      if (!state.active || seq !== state.playSeq) return;
      if (!state.usingHls) {
        if (v.duration && isFinite(v.duration)) state.durationSecs = Math.floor(v.duration);
        // Only probe container tracks in Direct Play; HLS keeps the full ffprobe track list from the PC
        refreshVideoTracks();
        selectPreferredFrenchAudio();
      }
      if (!state.usingHls && !resumeApplied && resumeSecs > 10) {
        resumeApplied = true;
        try { v.currentTime = resumeSecs; } catch (_e) {}
      }
      updateProgressUi();
      notifyStateChange();
    };
    v.onwaiting = function () {
      if (state.active && seq === state.playSeq) showSpinner('Mise en mémoire tampon…');
    };
    v.onplaying = function () {
      if (!state.active || seq !== state.playSeq) return;
      hideSpinner();
      state.hasPlayed = true;
      if (!watchdogArmed) {
        watchdogArmed = true;
        armSilentAudioWatchdog(seq);
      }
    };
    v.oncanplay = function () {
      if (state.active && seq === state.playSeq) hideSpinner();
    };
    v.ontimeupdate = function () {
      if (!state.active || seq !== state.playSeq) return;
      var rel = Math.floor(v.currentTime || 0);
      if (rel > 0) state.hasPlayed = true;
      // 30 s of smooth playback after a reconnect: the next hiccup gets 5 fresh retries.
      if (!state.smoothSince) state.smoothSince = Date.now();
      else if (state.directRetryCount > 0 && Date.now() - state.smoothSince > 30000) {
        state.directRetryCount = 0;
      }
      state.positionSecs = state.usingHls ? (state.hlsStartSecs + rel) : rel;
      updateProgressUi();
      syncProgress(false);
    };
    v.onended = function () {
      if (!state.active || seq !== state.playSeq) return;
      syncProgress(true);
      if (state.nextEp) playNextEpisode();
      else stop();
    };
    v.onerror = function () {
      var errCode = v.error && v.error.code ? v.error.code : 0;
      // MEDIA_ERR_DECODE (3) / MEDIA_ERR_SRC_NOT_SUPPORTED (4) = codec or format,
      // MEDIA_ERR_NETWORK (2) and the rest = transport.
      handlePlaybackFailure(seq, errCode ? ('code ' + errCode) : '', errCode === 3 || errCode === 4);
    };

    v.src = safeUrl;
    try { v.load(); } catch (_eLoad) {}
    state.paused = false;
    setToggleIcon(false);
    var p = v.play();
    if (p && typeof p.catch === 'function') {
      p.catch(function (err) {
        // AbortError happens when src changes (seek in HLS, fallback): not a real failure
        if (err && err.name === 'AbortError') return;
        if (err && err.name === 'NotSupportedError') handlePlaybackFailure(seq, 'format', true);
      });
    }
    showOsd();
    notifyStateChange();
  }

  async function startHlsPlayback(startSecs, audioOrder, preferVideoCopy) {
    var seq = ++state.playSeq;
    stopHardwareEngines();
    stopRemoteHlsSession();
    state.usingHls = true;
    state.preferVideoCopy = Boolean(preferVideoCopy);
    state.hlsStartSecs = Math.max(0, Math.floor(startSecs || 0));
    showSpinner(state.live ? 'Resynchronisation du Direct sur le PC…' : 'Préparation audio/vidéo sur le PC…');
    el('osdMode').textContent = state.live
      ? (state.preferVideoCopy ? 'Direct resynchronisé via PC (0 décalage)' : 'Direct via PC (HLS)')
      : (state.local ? '4K Direct + Audio PC (AC3/AAC)' : 'Streaming via le PC');
    updateLiveSyncBtn();

    try {
      var reqBody = Object.assign({}, state.payload, {
        client: 'webos',
        startSecs: state.hlsStartSecs
      });
      if (state.preferVideoCopy) reqBody.preferVideoCopy = true;
      if (typeof audioOrder === 'number' && audioOrder >= 0) reqBody.audioOrder = audioOrder;
      var r = await window.TV2026Api.post('/api/hls/start', reqBody, 25000);
      if (!state.active || seq !== state.playSeq) {
        if (r.sessionId) window.TV2026Api.post('/api/hls/stop', { sessionId: r.sessionId }).catch(function () {});
        return;
      }
      state.hlsSessionId = r.sessionId;
      if (r.durationSecs > 0) state.durationSecs = r.durationSecs;
      if (Array.isArray(r.audioTracks) && r.audioTracks.length > 0) {
        state.audioTracks = r.audioTracks.map(function (t) {
          return { index: t.audioOrder, lang: (t.language || t.title || ('Piste ' + (t.audioOrder + 1))) };
        });
        state.selectedAudioIdx = 0;
        for (var k = 0; k < state.audioTracks.length; k++) {
          if (state.audioTracks[k].index === r.selectedAudio) {
            state.selectedAudioIdx = k;
            break;
          }
        }
      }
      openInVideo(r.playlistUrl, 0, seq);
    } catch (e) {
      if (seq !== state.playSeq) return;
      hideSpinner();
      toast(e.message || 'Erreur lecture HLS.');
      stop();
    }
  }

  async function play(payload, opts) {
    var options = opts || {};
    var seq = ++state.playSeq;
    stopHardwareEngines();
    stopRemoteHlsSession();

    state.active = true;
    state.usingHls = false;
    state.preferVideoCopy = false;
    state.triedHlsFallback = false;
    state.payload = payload;
    state.title = options.title || 'Lecture';
    state.live = payload.type === 'live';
    state.local = false;
    state.directXtream = false;
    state.fallbackStreamUrl = null;
    state.lastPlayUrl = null;
    state.hasPlayed = false;
    state.paused = false;
    state.needsReconnectOnResume = false;
    state.directRetryCount = 0;
    state.smoothSince = 0;
    state.positionSecs = 0;
    state.durationSecs = 0;
    state.audioTracks = [];
    state.subtitleTracks = [];
    state.selectedAudioIdx = 0;
    state.selectedSubIdx = -1;
    state.nextEp = options.nextEp || null;
    state.lastProgressSentAt = 0;

    document.body.classList.add('player-active');
    el('playerOverlay').classList.remove('hidden');
    el('osdTitle').textContent = state.title;
    el('osdMode').textContent = 'Lecture directe';
    el('osdNextEp').classList.toggle('hidden', !state.nextEp);
    showSpinner('Ouverture de la vidéo…');
    showOsd();
    el('osdToggle').focus();
    notifyStateChange();

    try {
      // client 'webos': the PC applies the same TV codec profile as Samsung (no DTS/TrueHD passthrough)
      var link = await window.TV2026Api.post('/api/media-link', Object.assign({}, payload, { client: 'webos' }));
      if (!state.active || seq !== state.playSeq) return;
      state.title = link.title || state.title;
      state.local = Boolean(link.local);
      state.directXtream = Boolean(link.directXtream);
      state.fallbackStreamUrl = link.fallbackStreamUrl || null;
      state.lastPlayUrl = link.streamUrl || null;
      if (link.durationSecs > 0) state.durationSecs = link.durationSecs;
      var resumeSecs = options.fromStart ? 0 : (link.resumeSecs || options.startSecs || 0);
      state.positionSecs = resumeSecs;
      el('osdTitle').textContent = state.title;

      if (!state.directXtream && link.needsAudioTranscode) {
        toast('Piste DTS détectée → conversion audio AC3/AAC sur le PC');
        await startHlsPlayback(resumeSecs, undefined, false);
        return;
      }

      if (!state.directXtream && state.live && isLiveHlsSyncEnabled()) {
        await startHlsPlayback(0, undefined, true);
        return;
      }

      el('osdMode').textContent = state.directXtream
        ? 'Mode TV (connexion directe · PC éteint)'
        : state.local
          ? 'Lecture directe (PC local · 0 % CPU)'
          : 'Streaming Direct via le PC';
      updateLiveSyncBtn();
      openInVideo(link.streamUrl, resumeSecs, seq);
    } catch (e) {
      if (seq !== state.playSeq) return;
      hideSpinner();
      toast(e.message || 'Impossible de lancer la vidéo.');
      stop();
    }
  }

  function pause() {
    if (!state.active || state.paused) return;
    togglePause();
  }

  function resume() {
    if (!state.active || !state.paused) return;
    togglePause();
  }

  // Resume after a drop that happened while paused: reopen the stream at the last position.
  function reconnectFromPause() {
    state.needsReconnectOnResume = false;
    state.paused = false;
    state.directRetryCount = 0;
    setToggleIcon(false);
    showOsd();
    notifyStateChange();
    if (state.usingHls) {
      void startHlsPlayback(state.positionSecs || 0, currentAudioOrder());
    } else {
      retryDirectPlayback(state.playSeq, true);
    }
  }

  function togglePause() {
    if (!state.active || state.retryTimer) return;
    if (state.paused && state.needsReconnectOnResume) {
      reconnectFromPause();
      return;
    }
    showOsd();
    var v = video();
    if (v.paused) {
      var p = v.play();
      if (p && typeof p.catch === 'function') p.catch(function () {});
      state.paused = false;
    } else {
      v.pause();
      state.paused = true;
      syncProgress(true);
    }
    setToggleIcon(state.paused);
    if (!state.paused) showOsd();
    notifyStateChange();
  }

  function seekTo(targetSecs) {
    if (!state.active || state.live) return;
    showOsd();
    var target = Math.max(0, Math.floor(targetSecs || 0));
    if (state.durationSecs > 2) target = Math.min(state.durationSecs - 2, target);

    if (state.usingHls) {
      var curTrack = state.audioTracks[state.selectedAudioIdx];
      void startHlsPlayback(target, curTrack ? curTrack.index : undefined);
      return;
    }
    try { video().currentTime = target; } catch (_e) {}
    state.positionSecs = target;
    updateProgressUi();
    notifyStateChange();
  }

  function seekDelta(deltaSecs) {
    if (!state.active || state.live) return;
    seekTo(state.positionSecs + deltaSecs);
  }

  function cycleAudio() {
    if (!state.active || state.audioTracks.length <= 1) {
      toast('Une seule piste audio disponible');
      return;
    }
    state.selectedAudioIdx = (state.selectedAudioIdx + 1) % state.audioTracks.length;
    var track = state.audioTracks[state.selectedAudioIdx];
    if (state.usingHls) {
      toast('Audio : ' + track.lang);
      void startHlsPlayback(state.positionSecs, track.index);
      return;
    }
    if (selectAudioTrack(track.index)) {
      toast('Audio : ' + track.lang);
      notifyStateChange();
    } else {
      toast('Changement de piste audio non pris en charge par cette TV');
    }
  }

  function cycleSubtitle() {
    if (!state.active || state.subtitleTracks.length === 0) {
      toast('Aucun sous-titre interne disponible');
      return;
    }
    state.selectedSubIdx++;
    if (state.selectedSubIdx >= state.subtitleTracks.length) {
      state.selectedSubIdx = -1;
      applySubtitleSelection();
      toast('Sous-titres : désactivés');
      notifyStateChange();
      return;
    }
    applySubtitleSelection();
    toast('Sous-titres : ' + state.subtitleTracks[state.selectedSubIdx].lang);
    notifyStateChange();
  }

  function isLiveHlsSyncEnabled() {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(LIVE_HLS_SYNC_KEY) === '1';
    } catch (_e) {
      return false;
    }
  }

  function setLiveHlsSyncEnabled(enabled) {
    try {
      if (typeof localStorage === 'undefined') return;
      if (enabled) localStorage.setItem(LIVE_HLS_SYNC_KEY, '1');
      else localStorage.removeItem(LIVE_HLS_SYNC_KEY);
    } catch (_e) {}
  }

  function updateLiveSyncBtn() {
    var btn = el('osdLiveSyncMode');
    if (!btn) return;
    if (!state.active || !state.live || state.directXtream) {
      btn.classList.add('hidden');
      btn.classList.remove('is-on');
      return;
    }
    btn.classList.remove('hidden');
    btn.classList.toggle('is-on', Boolean(state.usingHls));
    btn.textContent = state.usingHls ? 'Anti-décalage PC : ON' : 'Anti-décalage PC : OFF';
  }

  function resync() {
    if (!state.active) return;
    showOsd();
    toast('Resynchronisation son / image…');
    if (state.live) {
      if (state.usingHls) {
        state.directRetryCount = 0;
        void startHlsPlayback(0, currentAudioOrder(), state.preferVideoCopy);
        return;
      }
      state.directRetryCount = 0;
      retryDirectPlayback(state.playSeq, true);
      return;
    }
    if (state.usingHls) {
      void startHlsPlayback(state.positionSecs || 0, currentAudioOrder(), state.preferVideoCopy);
      return;
    }
    try {
      video().currentTime = Math.max(0, state.positionSecs || 0);
    } catch (_e) {
      state.directRetryCount = 0;
      retryDirectPlayback(state.playSeq, true);
    }
  }

  function toggleLiveSyncMode() {
    if (!state.active || !state.live || state.directXtream) return;
    var nextEnable = !state.usingHls;
    setLiveHlsSyncEnabled(nextEnable);
    if (nextEnable) {
      toast('Anti-décalage PC activé pour le Direct (synchro audio verrouillée)');
      void startHlsPlayback(0, currentAudioOrder(), true);
    } else {
      toast('Direct Play rapide réactivé');
      state.usingHls = false;
      state.preferVideoCopy = false;
      stopRemoteHlsSession();
      el('osdMode').textContent = 'Streaming Direct via le PC';
      updateLiveSyncBtn();
      state.directRetryCount = 0;
      retryDirectPlayback(state.playSeq, true);
    }
  }

  function playNextEpisode() {
    if (!state.nextEp) return;
    var nxt = state.nextEp;
    void play(nxt.payload, { title: nxt.title, startSecs: nxt.startSecs || 0, nextEp: nxt.nextEp || null });
  }

  function stop() {
    if (!state.active) return;
    state.playSeq++;
    syncProgress(true);
    state.active = false;
    stopHardwareEngines();
    stopRemoteHlsSession();
    hideSpinner();
    document.body.classList.remove('player-active');
    el('playerOverlay').classList.add('hidden');
    notifyStateChange();
    if (state.onClose) state.onClose();
  }

  // Release the TV decoder and the PC HLS/provider lock when the app goes to background (Home / input switch)
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && state.active) {
      stop();
    }
  });

  // Bouton central : icône pause pendant la lecture, lecture quand c'est en pause.
  function setToggleIcon(paused) {
    var b = el('osdToggle');
    b.classList.toggle('is-paused', Boolean(paused));
    b.setAttribute('aria-label', paused ? 'Reprendre' : 'Pause');
  }

  el('osdToggle').onclick = togglePause;
  el('osdBack10').onclick = function () { seekDelta(-10); };
  el('osdFwd30').onclick = function () { seekDelta(30); };
  el('osdBack60').onclick = function () { seekDelta(-60); };
  el('osdFwd60').onclick = function () { seekDelta(60); };
  el('osdAudio').onclick = cycleAudio;
  el('osdSub').onclick = cycleSubtitle;
  if (el('osdResync')) el('osdResync').onclick = resync;
  if (el('osdLiveSyncMode')) el('osdLiveSyncMode').onclick = toggleLiveSyncMode;
  el('osdNextEp').onclick = playNextEpisode;
  el('osdStop').onclick = stop;

  function getState() {
    var audio = state.audioTracks[state.selectedAudioIdx];
    var sub = state.selectedSubIdx >= 0 ? state.subtitleTracks[state.selectedSubIdx] : null;
    return {
      active: Boolean(state.active),
      state: !state.active ? 'idle' : (state.paused ? 'paused' : 'playing'),
      title: state.title || '',
      live: Boolean(state.live),
      local: Boolean(state.local),
      positionSecs: Math.max(0, Math.floor(state.positionSecs || 0)),
      durationSecs: Math.max(0, Math.floor(state.durationSecs || 0)),
      audioTrack: (audio && audio.lang) ? String(audio.lang) : null,
      subtitleTrack: (sub && sub.lang) ? String(sub.lang) : null
    };
  }

  window.TV2026Player = {
    isActive: function () { return state.active; },
    isOsdVisible: function () { return !el('playerOsd').classList.contains('osd-hidden'); },
    getState: getState,
    play: play,
    stop: stop,
    pause: pause,
    resume: resume,
    togglePause: togglePause,
    seekTo: seekTo,
    seekDelta: seekDelta,
    playNextEpisode: playNextEpisode,
    showOsd: showOsd,
    cycleAudio: cycleAudio,
    cycleSubtitle: cycleSubtitle,
    resync: resync,
    toggleLiveSyncMode: toggleLiveSyncMode,
    configure: function (cb) {
      state.onClose = cb.onClose || null;
      state.onToast = cb.onToast || null;
      state.onStateChange = cb.onStateChange || null;
    }
  };
})();
