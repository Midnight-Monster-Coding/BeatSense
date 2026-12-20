// ═══════════════════════════════════════════════════
//  BeatSense — Firebase Initialisation
//  Uses the modular CDN SDK (no build step required).
//  Loaded via <script type="module"> in index.html.
// ═══════════════════════════════════════════════════

import { initializeApp }  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAnalytics, logEvent, isSupported }
                          from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-analytics.js';

// ── Config ──────────────────────────────────────────
const firebaseConfig = {
  apiKey:            'AIzaSyBUwRfW0Y_MrrC7yXjWFNbLWlc9GkBveI0',
  authDomain:        'beatsense-by-iab.firebaseapp.com',
  projectId:         'beatsense-by-iab',
  storageBucket:     'beatsense-by-iab.firebasestorage.app',
  messagingSenderId: '1067211419430',
  appId:             '1:1067211419430:web:87ec09ae880482d2415be7',
  measurementId:     'G-LBPPWT3P3E',
};

// ── Initialize ───────────────────────────────────────
const firebaseApp = initializeApp(firebaseConfig);

// Analytics only runs in supported environments
//  (blocked in some browsers / during localhost dev).
isSupported().then((supported) => {
  if (!supported) return;

  const analytics = getAnalytics(firebaseApp);

  // ── Custom events ─────────────────────────────────
  // Expose a tiny helper so app.js can fire events without
  // importing Firebase itself (avoids adding module boilerplate
  // to the existing plain-JS file).
  window.fbLog = (eventName, params = {}) => {
    try { logEvent(analytics, eventName, params); } catch (_) {}
  };

  // ── Auto-track song identifications ───────────────
  // Listen for the custom event that app.js dispatches
  // when a song is successfully identified.
  window.addEventListener('beatsense:identified', (e) => {
    const { title, artist, score } = e.detail || {};
    window.fbLog('song_identified', { title, artist, score });
  });

  // ── Auto-track DarkBeats deep-links ───────────────
  window.addEventListener('beatsense:openDarkBeats', (e) => {
    const { title, artist } = e.detail || {};
    window.fbLog('open_darkbeats', { title, artist });
  });

}).catch(() => { /* analytics not available — silently skip */ });

// Make the app instance available globally if other scripts need it.
window.firebaseApp = firebaseApp;
