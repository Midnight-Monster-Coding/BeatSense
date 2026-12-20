/* ═══════════════════════════════════════════════════════
   BEATSENSE v2.2 — app.js  (bug-fixed + DarkBeats bridge)
   Primary:  ACRCloud (HMAC-SHA1)
   Fallback: Shazam via RapidAPI
   Audio+Art: iTunes Search API
   Deep-link: DarkBeats (same-tab, Shazam→Apple Music style)
   ══════════════════════════════════════════════════════ */

/* API keys live on the Cloudflare Worker (beatsense-proxy), never in this file. */
const API = 'https://beatsense-proxy.scan-qr.workers.dev';

var S = {
  page:           'listen',
  listening:      false,
  processing:     false,
  currentResult:  null,
  previewPlaying: false,
  previewAudio:   null,
  previewDur:     30,
  history:        [],
  settings: {
    darkbeatsUrl:    '',
    listenDuration:  7,
    previewEnabled:  true,
  }
};

var mediaStream    = null;
var mediaRecorder  = null;
var audioChunks    = [];
var listenTimer    = null;
var audioContext   = null;
var _audioUnlocked = false;
var _previewGen    = 0;
var _simInterval   = null;

/* _unlockedAudioEl is intentionally always null.
   Pre-creating an Audio element during the mic gesture causes iOS to
   permanently orphan it in "PlayAndRecord" (earpiece) audio routing.
   A fresh Audio element is always created in startPreview() AFTER the
   microphone is fully closed and iOS has reverted to media (loud speaker)
   mode. See: iOS getUserMedia + <audio> hardware routing bug.           */
var _unlockedAudioEl = null;

function unlockAudio() {
  if (_audioUnlocked) return;
  _audioUnlocked = true;

  /* ── Web Audio API silent 1-sample buffer ─────────────────────────
     Unlocks AudioContext for any Web Audio work later.              */
  try {
    var ctx  = new (window.AudioContext || window.webkitAudioContext)();
    var buf  = ctx.createBuffer(1, 1, 22050);
    var bsrc = ctx.createBufferSource();
    bsrc.buffer = buf;
    bsrc.connect(ctx.destination);
    bsrc.start(0);
    bsrc.onended = function() { try { ctx.close(); } catch(e) {} };
  } catch(e) {}

  /* Method 2 removed: pre-creating the HTML5 Audio element here causes it
     to become permanently muted on iOS (plays silently through the earpiece)
     due to getUserMedia switching the hardware session to "PlayAndRecord".
     We create a fresh element in startPreview() instead, after the mic is
     fully closed and the audio session has reverted to media mode.        */
  _unlockedAudioEl = null;
}

window.addEventListener('DOMContentLoaded', function() {
  loadSettings();
  loadHistory();
  initSeekDrag();
  setTimeout(function() {
    document.getElementById('splash').classList.add('done');
    document.getElementById('app').classList.add('on');
  }, 1600);
});

function navTo(page) {
  if (page !== 'library') stopPreview();
  document.querySelectorAll('.page').forEach(function(p){ p.classList.remove('on'); });
  document.querySelectorAll('.nav-item').forEach(function(n){ n.classList.remove('on'); });
  var pg  = document.getElementById('pg-' + page);
  var nav = document.getElementById('nav-' + page);
  if (pg)  pg.classList.add('on');
  if (nav) nav.classList.add('on');
  document.getElementById('scrollArea').scrollTop = 0;
  S.page = page;
  if (page === 'library') renderLibrary();
}

async function toggleListen() {
  unlockAudio();
  if (S.processing) return;
  if (S.listening)  { stopListening(true); return; }
  try { await startListening(); }
  catch(e) { showToast('Microphone access denied'); }
}

async function startListening() {
  /* iOS FIX #1 — echoCancellation/noiseSuppression/autoGainControl default to
     true on iOS. These are voice-call DSP filters that actively suppress
     sustained tones (i.e. music). Setting them false gives ACRCloud/Shazam
     a clean signal and dramatically improves recognition accuracy.           */
  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation:  false,
      noiseSuppression:  false,
      autoGainControl:   false
    },
    video: false
  });

  /* iOS FIX #2 — Do NOT create an AudioContext here.
     The analyser below was dead code (its data was never read; the soundwave
     animation is pure CSS). But more critically, creating an AudioContext
     alongside getUserMedia double-locks iOS into AVAudioSession PlayAndRecord
     mode. Even after audioContext.close() + track.stop(), iOS does not always
     revert to Ambient/SoloAmbient in time. The subsequent Audio() element
     for preview then routes silently through the earpiece instead of speaker.
     Solution: remove the AudioContext entirely from the recording path.      */

  /* iOS FIX #3 — Explicitly select the right MIME type.
     On iOS Safari, MediaRecorder without a mimeType can misbehave on some
     iOS 14-15 builds (ondataavailable fires only once, or blob is malformed).
     Probing with isTypeSupported() and passing it explicitly is more reliable. */
  var recMimeType = '';
  if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported) {
    if      (MediaRecorder.isTypeSupported('audio/mp4'))             recMimeType = 'audio/mp4';
    else if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) recMimeType = 'audio/webm;codecs=opus';
    else if (MediaRecorder.isTypeSupported('audio/webm'))             recMimeType = 'audio/webm';
    else if (MediaRecorder.isTypeSupported('audio/ogg;codecs=opus'))  recMimeType = 'audio/ogg;codecs=opus';
  }
  mediaRecorder = recMimeType
    ? new MediaRecorder(mediaStream, { mimeType: recMimeType })
    : new MediaRecorder(mediaStream);

  audioChunks   = [];
  mediaRecorder.ondataavailable = function(e){ if (e.data.size > 0) audioChunks.push(e.data); };
  mediaRecorder.start(100);
  S.listening = true;
  setListeningUI(true);
  listenTimer = setTimeout(function(){ stopListening(false); }, (S.settings.listenDuration || 7) * 1000);
}

function stopListening(manual) {
  clearTimeout(listenTimer);
  S.listening = false;
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.onstop = function(){ if (!manual) processAudio(); else setIdleUI(); };
    mediaRecorder.stop();
  }
  if (mediaStream)  { mediaStream.getTracks().forEach(function(t){ t.stop(); }); mediaStream = null; }
  /* audioContext is no longer created during recording (iOS AVAudioSession fix) */
}

function setListeningUI(on) {
  var c = document.getElementById('micContainer');
  var s = document.getElementById('listenStatus');
  var w = document.getElementById('soundwave');
  var i = document.getElementById('micIcon');
  if (on) {
    c.classList.add('listening'); w.classList.add('on');
    s.textContent = 'Listening\u2026'; s.className = 'listen-status active'; i.textContent = 'stop';
  } else {
    c.classList.remove('listening'); w.classList.remove('on');
  }
}
function setProcessingUI() {
  S.processing = true;
  document.getElementById('micContainer').classList.remove('listening');
  document.getElementById('micContainer').classList.add('processing');
  document.getElementById('soundwave').classList.remove('on');
  document.getElementById('listenStatus').textContent = 'Identifying\u2026';
  document.getElementById('listenStatus').className   = 'listen-status searching';
  document.getElementById('micIcon').textContent      = 'search';
}
function setIdleUI() {
  S.processing = false;
  document.getElementById('micContainer').classList.remove('listening','processing');
  document.getElementById('soundwave').classList.remove('on');
  document.getElementById('listenStatus').textContent = 'Tap the button to identify music';
  document.getElementById('listenStatus').className   = 'listen-status';
  document.getElementById('micIcon').textContent      = 'mic';
}

async function fetchItunesData(title, artist) {
  try {
    var q   = encodeURIComponent(title + ' ' + artist);
    var res = await fetch('https://itunes.apple.com/search?term=' + q + '&media=music&entity=song&limit=5');
    var d   = await res.json();
    if (!d.results || !d.results.length) return {};
    var tl    = title.toLowerCase();
    var exact = d.results.find(function(r){ return r.trackName && r.trackName.toLowerCase().includes(tl) && r.previewUrl; });
    var best  = exact || d.results[0];
    var art   = best.artworkUrl100 ? best.artworkUrl100.replace('100x100bb', '600x600bb') : null;
    return { previewUrl: best.previewUrl || null, artworkUrl: art };
  } catch(e) { return {}; }
}

async function processAudio() {
  setProcessingUI();
  var chunks   = audioChunks.slice();
  var mimeType = (mediaRecorder && mediaRecorder.mimeType) || 'audio/webm';
  try {
    var ext  = mimeType.includes('mp4') ? 'mp4' : 'webm';
    var blob = new Blob(chunks, {type: mimeType});
    var form = new FormData();
    form.append('sample', blob, 'rec.' + ext);
    var res  = await fetch(API + '/identify', {method:'POST', body:form});
    var data = await res.json();
    if (data.status && data.status.code === 0 && data.metadata && data.metadata.music && data.metadata.music.length) {
      var r       = data.metadata.music[0];
      var spotify = r.external_metadata && r.external_metadata.spotify && r.external_metadata.spotify.track;
      var title   = r.title;
      var artist  = r.artists ? r.artists.map(function(a){ return a.name; }).join(', ') : 'Unknown';
      var spArt     = (spotify && spotify.album && spotify.album.images && spotify.album.images[0]) ? spotify.album.images[0].url : null;
      var spPreview = (spotify && spotify.preview_url) ? spotify.preview_url : null;
      var itunesData = await fetchItunesData(title, artist);
      handleResult({
        title, artist,
        album:      r.album ? r.album.name : '',
        year:       r.release_date ? r.release_date.slice(0,4) : '',
        artwork:    itunesData.artworkUrl  || spArt    || null,
        previewUrl: itunesData.previewUrl  || spPreview || null,
        score:      r.score || 100,
        genre:      r.genres ? r.genres.map(function(g){ return g.name; }).join(', ') : ''
      });
    } else {
      await processAudioFallback(new Blob(chunks, {type:mimeType}));
    }
  } catch(err) {
    await processAudioFallback(new Blob(chunks, {type:mimeType}));
  }
}

async function processAudioFallback(blob) {
  try {
    var ctx    = new (window.AudioContext || window.webkitAudioContext)({sampleRate:44100});
    var arrBuf = await blob.arrayBuffer();
    var audBuf = await ctx.decodeAudioData(arrBuf);
    ctx.close();
    var dur   = Math.min(audBuf.duration, 5.0);
    var count = Math.floor(dur * 44100);
    var ch    = audBuf.getChannelData(0);
    var int16 = new Int16Array(count);
    for (var i = 0; i < count; i++) int16[i] = Math.max(-1, Math.min(1, ch[i])) * 32767;
    var u8  = new Uint8Array(int16.buffer);
    var bin = '';
    for (var j = 0; j < u8.length; j += 8192) bin += String.fromCharCode.apply(null, u8.subarray(j, j+8192));
    var res  = await fetch(API + '/shazam', {
      method:'POST',
      headers:{'content-type':'text/plain'},
      body: btoa(bin)
    });
    var data = await res.json();
    if (data.track) {
      var t      = data.track;
      var meta   = (t.sections && t.sections.find(function(s){ return s.type==='SONG'; })) ? t.sections.find(function(s){ return s.type==='SONG'; }).metadata || [] : [];
      var album  = (meta.find(function(m){ return m.title==='Album'; })    || {}).text || '';
      var year   = (meta.find(function(m){ return m.title==='Released'; }) || {}).text || '';
      var itunesData = await fetchItunesData(t.title, t.subtitle);
      handleResult({
        title: t.title, artist: t.subtitle, album, year,
        artwork:    itunesData.artworkUrl || (t.images && (t.images.coverarthq || t.images.coverart)) || null,
        previewUrl: itunesData.previewUrl || null,
        score: 95,
        genre: (t.genres && t.genres.primary) || ''
      });
    } else {
      setIdleUI();
      showToast('Song not recognized \u2014 try again');
    }
  } catch(err) {
    setIdleUI();
    showToast('Recognition failed \u2014 check connection');
  }
}

function handleResult(result) {
  S.currentResult = result;
  S.processing    = false;
  setIdleUI();
  addToHistory(result);
  document.querySelectorAll('.page').forEach(function(p){ p.classList.remove('on'); });
  document.querySelectorAll('.nav-item').forEach(function(n){ n.classList.remove('on'); });
  document.getElementById('pg-library').classList.add('on');
  document.getElementById('nav-library').classList.add('on');
  document.getElementById('scrollArea').scrollTop = 0;
  S.page = 'library';
  renderLibrary();
  setTimeout(function() { startPreview(result, true); }, 150);
}

function renderLibrary() {
  var hasHistory = S.history.length > 0;
  var hasCurrent = !!S.currentResult;
  document.getElementById('libEmpty').style.display       = hasHistory ? 'none' : 'flex';
  document.getElementById('nowPlayingWrap').style.display  = hasCurrent ? 'block' : 'none';
  document.getElementById('libRecentWrap').style.display   = hasHistory ? 'block' : 'none';
  if (hasCurrent) populateNowPlaying(S.currentResult);
  if (hasHistory) renderHistoryList();
}

function populateNowPlaying(r) {
  document.getElementById('npTitle').textContent  = r.title  || 'Unknown';
  document.getElementById('npArtist').textContent = r.artist || 'Unknown';
  var metaParts = [];
  if (r.album) metaParts.push(r.album);
  if (r.year)  metaParts.push(r.year);
  document.getElementById('npMeta').textContent = metaParts.join(' \u00b7 ');
  var scoreEl = document.getElementById('npScore');
  if (r.score) { document.getElementById('npScoreText').textContent = r.score + '% match'; scoreEl.style.display = 'inline-flex'; }
  else scoreEl.style.display = 'none';
  var img  = document.getElementById('npArtImg');
  var ph   = document.getElementById('npArtPh');
  var blur = document.getElementById('npArtBlur');

  /* ── Reset state ──────────────────────────────────────────────────
     IMPORTANT: Do NOT set img.src = '' before the new URL.
     On iOS Safari, blanking src puts the element into an error/aborted
     state; the subsequent real src assignment then fails to fire onload,
     leaving the image permanently at opacity:0 (.art-loaded never added).
     Instead: clear the handlers, remove the visible class, then set the
     new src directly.  For cached images, check img.complete immediately
     after setting src because onload may not fire for cache hits.       */
  img.onload  = null;
  img.onerror = null;
  img.classList.remove('art-loaded');

  if (r.artwork) {
    var artUrl = r.artwork;

    /* Set blur background first so something appears immediately */
    blur.style.backgroundImage = 'url("' + artUrl.replace(/"/g, '%22') + '")';
    blur.classList.remove('no-art');

    /* Set src — do NOT call img.src = '' first (iOS aborted-state bug).
       We cleared handlers and removed .art-loaded above, that's enough.   */
    img.onerror = function() {
      img.classList.remove('art-loaded');
      blur.style.backgroundImage = '';
      blur.classList.add('no-art');
    };
    img.src = artUrl;

    /* ── iOS-safe decode approach ─────────────────────────────────────
       img.decode() (iOS 11.1+) is far more reliable than onload for
       cross-origin art: it resolves even on cache hits and doesn't
       depend on the browser firing the load event at all.
       Fall back to the classic onload + .complete check for older UA.  */
    if (typeof img.decode === 'function') {
      img.decode().then(function() {
        img.classList.add('art-loaded');
      }).catch(function() {
        /* decode() rejected (network error or bad image) — onerror handles UI */
      });
    } else {
      img.onload = function() {
        img.classList.add('art-loaded');
      };
      /* Synchronous cache hit on non-decode browsers */
      if (img.complete && img.naturalWidth > 0) {
        img.classList.add('art-loaded');
      }
    }
  } else {
    /* No artwork — MUST use removeAttribute, not img.src = ''.
       Setting src to an empty string on iOS Safari puts the element into
       a permanent "aborted" state; any subsequent real src assignment
       silently fails to fire onload / decode, so art stays at opacity:0. */
    img.removeAttribute('src');
    blur.style.backgroundImage = '';
    blur.classList.add('no-art');
  }
}

function renderHistoryList() {
  var list = document.getElementById('historyList');
  list.innerHTML = '';
  S.history.forEach(function(item) {
    var el        = document.createElement('div');
    var isCurrent = S.currentResult && S.currentResult.id === item.id;
    el.className  = 'history-item' + (isCurrent ? ' playing' : '');
    el.innerHTML  =
      '<div class="history-thumb">' +
        (item.artwork
          ? '<img src="' + esc(item.artwork) + '" alt="" onerror="this.style.display=\'none\';this.nextSibling.style.display=\'flex\'">' +
            '<span class="mi" style="display:none">music_note</span>'
          : '<span class="mi">music_note</span>') +
      '</div>' +
      '<div class="history-info">' +
        '<div class="history-title">'  + esc(item.title)  + '</div>' +
        '<div class="history-artist">' + esc(item.artist) + '</div>' +
        '<div class="history-time">'   + relTime(item.time) + '</div>' +
      '</div>' +
      '<div class="history-right">' +
        (isCurrent ? '<div class="eq-mini"><span></span><span></span><span></span></div>' : '<span class="mi">chevron_right</span>') +
      '</div>';
    el.addEventListener('click', function() {
      S.currentResult = item;
      populateNowPlaying(item);
      document.getElementById('scrollArea').scrollTop = 0;
      startPreview(item, true);
      document.querySelectorAll('.history-item').forEach(function(e){ e.classList.remove('playing'); });
      el.classList.add('playing');
      el.querySelector('.history-right').innerHTML = '<div class="eq-mini"><span></span><span></span><span></span></div>';
    });
    list.appendChild(el);
  });
}

/* ── Preview Player ───────────────────────────────── */
function startPreview(result, autoplay) {
  var gen = ++_previewGen;
  stopPreview(); resetBar(); setBadge(false);

  if (!S.settings.previewEnabled) return;

  if (!result.previewUrl) {
    if (autoplay) setTimeout(function() { if (gen === _previewGen && !S.previewPlaying) playSimulated(); }, 300);
    return;
  }

  /* iOS FIX #4 — Do NOT set audio.src = ''.
     Identical to the img.src = '' bug documented in populateNowPlaying():
     blanking src on an Audio element puts it into a permanent error/aborted
     state on iOS WebKit. The corrupted media layer state can then bleed into
     the *next* Audio() element, causing silent playback or broken routing.
     Use removeAttribute + load() to properly reset the element instead.     */
  if (S.previewAudio) {
    S.previewAudio.pause();
    S.previewAudio.removeAttribute('src');
    S.previewAudio.load();
    S.previewAudio = null;
  }

  /* Always create a fresh Audio element AFTER the microphone is closed.
     Reusing an element created during the gesture (old Method 2) traps
     audio in iOS "PlayAndRecord" mode → sound routes to the tiny earpiece.
     By the time startPreview() runs the mic session is fully torn down and
     iOS has reverted to "media" (loud speaker) mode, so a new Audio() here
     respects that routing correctly.                                       */
  var audio = new Audio();

  audio.volume  = 1.0;
  audio.preload = 'auto';
  audio.setAttribute('playsinline', '');
  audio.setAttribute('webkit-playsinline', '');
  S.previewAudio = audio;

  audio.addEventListener('timeupdate', function() {
    if (audio !== S.previewAudio || gen !== _previewGen || !S.previewPlaying) return;
    var dur     = Math.min(audio.duration > 0 ? audio.duration : 30, 30);
    var elapsed = Math.min(audio.currentTime, dur);
    updateBar(elapsed, dur);
    if (audio.currentTime >= dur) stopPreview();
  });

  audio.addEventListener('ended', function() {
    if (audio !== S.previewAudio || gen !== _previewGen) return;
    stopPreview();
  });

  audio.addEventListener('error', function(e) {
    if (audio !== S.previewAudio || gen !== _previewGen) return;
    showToast('Preview unavailable');
    setBadge(false); S.previewPlaying = false;
    var icon = document.getElementById('npPlayIcon');
    if (icon) icon.textContent = 'play_arrow';
  });

  audio.src = result.previewUrl;

  if (autoplay) {
    /* Do NOT wait for 'canplay'. iOS Safari ignores preload="auto" to save
       data, meaning 'canplay' will never fire and the app will hang forever.
       Call _doPlay() immediately after a short yield. If iOS blocks autoplay,
       _doPlay()'s .catch() will gracefully show "Tap ▶ to play preview".   */
    setTimeout(function() {
      if (audio !== S.previewAudio || gen !== _previewGen) return;
      if (!S.previewPlaying) _doPlay();
    }, 80);
  }
}

function _doPlay() {
  if (!S.previewAudio) return;
  S.previewPlaying = true;
  var icon = document.getElementById('npPlayIcon');
  if (icon) icon.textContent = 'pause';
  setBadge(true);
  var p = S.previewAudio.play();
  if (p && p.catch) p.catch(function(err) {
    S.previewPlaying = false;
    var icon2 = document.getElementById('npPlayIcon');
    if (icon2) icon2.textContent = 'play_arrow';
    setBadge(false);
    showToast(err.name === 'NotAllowedError' ? 'Tap \u25B6 to play preview' : 'Preview unavailable');
  });
}

function togglePreview() {
  if (S.previewPlaying) stopPreview();
  else if (S.previewAudio) _doPlay();
  else if (S.currentResult) startPreview(S.currentResult, true);
}

function stopPreview() {
  S.previewPlaying = false;
  var icon = document.getElementById('npPlayIcon');
  if (icon) icon.textContent = 'play_arrow';
  if (S.previewAudio) S.previewAudio.pause();
  if (_simInterval) { clearInterval(_simInterval); _simInterval = null; }
  setBadge(false);
}

function playSimulated() {
  S.previewPlaying = true;
  var icon = document.getElementById('npPlayIcon');
  if (icon) icon.textContent = 'pause';
  setBadge(true);
  var elapsed = 0;
  _simInterval = setInterval(function() {
    if (!S.previewPlaying) { clearInterval(_simInterval); _simInterval = null; return; }
    elapsed = Math.min(elapsed + 0.5, 30);
    updateBar(elapsed, 30);
    if (elapsed >= 30) { stopPreview(); clearInterval(_simInterval); _simInterval = null; resetBar(); }
  }, 500);
}

function updateBar(elapsed, total) {
  var pct = total > 0 ? Math.min(elapsed / total * 100, 100) : 0;
  document.getElementById('npBarFill').style.width  = pct + '%';
  document.getElementById('npBarThumb').style.left  = pct + '%';
  document.getElementById('npCurrent').textContent  = fmtT(elapsed);
  document.getElementById('npTotal').textContent    = fmtT(total);
}
function resetBar() { updateBar(0, 30); }
function setBadge(playing) {
  var badge = document.getElementById('npBadge');
  if (!badge) return;
  if (playing) badge.classList.remove('paused');
  else         badge.classList.add('paused');
}

function getSeekPct(e) {
  var bar     = document.getElementById('npBarBg');
  var rect    = bar.getBoundingClientRect();
  var clientX = (e.touches && e.touches.length)              ? e.touches[0].clientX
              : (e.changedTouches && e.changedTouches.length) ? e.changedTouches[0].clientX
              : e.clientX;
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}
function applySeek(pct) {
  var elapsed = pct * S.previewDur;
  updateBar(elapsed, S.previewDur);
  if (S.previewAudio && S.previewAudio.duration > 0) {
    try { S.previewAudio.currentTime = pct * Math.min(S.previewAudio.duration, S.previewDur); } catch(er) {}
  }
}
function initSeekDrag() {
  var bar = document.getElementById('npBarBg'), dragging = false;
  function onMove(e) {
    if (!dragging) return; e.preventDefault();
    document.getElementById('npBarFill').style.transition  = 'none';
    document.getElementById('npBarThumb').style.transition = 'none';
    applySeek(getSeekPct(e));
  }
  function onUp(e) {
    if (!dragging) return; dragging = false;
    applySeek(getSeekPct(e));
    document.getElementById('npBarFill').style.transition  = '';
    document.getElementById('npBarThumb').style.transition = '';
  }
  bar.addEventListener('mousedown',   function(e){ dragging = true; applySeek(getSeekPct(e)); });
  bar.addEventListener('touchstart',  function(e){ dragging = true; applySeek(getSeekPct(e)); }, { passive: false });
  window.addEventListener('mousemove',   onMove);
  window.addEventListener('touchmove',   onMove, { passive: false });
  window.addEventListener('mouseup',     onUp);
  window.addEventListener('touchend',    onUp);
  window.addEventListener('touchcancel', onUp);
}
function fmtT(s) { var m = Math.floor(s/60), sec = Math.floor(s%60); return m + ':' + (sec<10?'0':'') + sec; }

/* ══════════════════════════════════════════════════════
   DARKBEATS INTEGRATION
   ─────────────────────────────────────────────────────
   • Opens DarkBeats in a NEW tab by default so BeatSense
     stays open in the background.
   • ?from=beatsense tells DarkBeats this is a deep-link
     so beatsense-bridge.js auto-plays the song.
   • "Open in same tab" toggle in Settings overrides this.
══════════════════════════════════════════════════════ */
function openInDarkBeats() {
  var r = S.currentResult;
  if (!r) return;

  stopPreview(); // don't leave preview audio playing

  var base = (S.settings.darkbeatsUrl || 'https://darkbeatsbyiab.web.app/').replace(/\/+$/, '');
  var params = new URLSearchParams({
    from:   'beatsense',
    song:   r.title  || '',
    artist: r.artist || '',
  });
  var url = base + '/?' + params.toString();

  showToast('Opening DarkBeats\u2026');

  // Short delay so the toast is visible before navigation.
  setTimeout(function() {
    var sameTab = document.getElementById('sameTabToggle');
    if (sameTab && sameTab.checked) {
      // Same-tab mode (user opted in via Settings toggle)
      window.location.href = url;
    } else {
      // Default: new tab — BeatSense stays open alongside DarkBeats
      var newWin = window.open(url, '_blank');
      // Fallback for browsers that block window.open (strict pop-up blockers)
      if (!newWin || newWin.closed || typeof newWin.closed === 'undefined') {
        window.location.href = url;
      }
    }
  }, 350);
}

async function shareResult() {
  var r = S.currentResult; if (!r) return;
  var text = '\uD83C\uDFB5 ' + r.title + ' by ' + r.artist + ' \u2014 identified with BeatSense';
  if (navigator.share) { try { await navigator.share({title:'BeatSense', text}); } catch(e) {} }
  else { await navigator.clipboard.writeText(text); showToast('Copied to clipboard!'); }
}
function identifyAgain() { navTo('listen'); setTimeout(toggleListen, 300); }

function addToHistory(result) {
  result.id   = result.id   || Date.now();
  result.time = result.time || new Date().toISOString();
  S.history = S.history.filter(function(h){ return !(h.title===result.title && h.artist===result.artist); });
  S.history.unshift(result);
  if (S.history.length > 50) S.history.pop();
  saveHistory();
}
function clearHistory() {
  if (!confirm('Clear all history?')) return;
  S.history = []; S.currentResult = null; saveHistory();
  stopPreview(); resetBar(); renderLibrary();
  showToast('History cleared');
}
function relTime(iso) {
  var diff = Date.now() - new Date(iso).getTime();
  var m = Math.floor(diff / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return m + 'm ago';
  var h = Math.floor(m/60);
  if (h < 24) return h + 'h ago';
  return Math.floor(h/24) + 'd ago';
}

function loadSettings() {
  try { Object.assign(S.settings, JSON.parse(localStorage.getItem('bs_settings') || '{}')); } catch(e) {}
  document.getElementById('previewToggle').checked = S.settings.previewEnabled !== false;
  document.getElementById('sameTabToggle').checked = !!S.settings.sameTab;
  updateDarkbeatsLabel();
}
function persistSettings() {
  S.settings.previewEnabled = document.getElementById('previewToggle').checked;
  S.settings.sameTab        = document.getElementById('sameTabToggle').checked;
  localStorage.setItem('bs_settings', JSON.stringify(S.settings));
}
function editDarkbeatsUrl() {
  document.getElementById('darkbeatsUrlInput').value = S.settings.darkbeatsUrl || '';
  document.getElementById('urlModal').classList.add('on');
}
function saveDarkbeatsUrl() {
  S.settings.darkbeatsUrl = document.getElementById('darkbeatsUrlInput').value.trim();
  persistSettings(); updateDarkbeatsLabel(); closeModal('urlModal'); showToast('Saved \u2713');
}
function updateDarkbeatsLabel() {
  document.getElementById('darkbeatsUrlLabel').textContent = S.settings.darkbeatsUrl || 'darkbeats.app (default)';
}

function saveHistory() { try { localStorage.setItem('bs_history', JSON.stringify(S.history)); } catch(e) {} }
function loadHistory() {
  try { S.history = JSON.parse(localStorage.getItem('bs_history') || '[]'); } catch(e) {}
  if (S.history.length) S.currentResult = S.history[0];
}

function closeModal(id) { document.getElementById(id).classList.remove('on'); }
document.addEventListener('click', function(e){ if (e.target.classList.contains('modal-bg')) e.target.classList.remove('on'); });

var _toastTimer;
function showToast(msg) {
  var el = document.getElementById('toast');
  el.textContent = msg; el.classList.add('on');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(function(){ el.classList.remove('on'); }, 2400);
}

function esc(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
document.addEventListener('keydown', function(e){
  if (e.key==='Escape') document.querySelectorAll('.modal-bg.on').forEach(function(m){ m.classList.remove('on'); });
});