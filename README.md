# BeatSense — What's that song?

### 🔗 Live app: **[https://beatsense-by-iab.web.app/](https://beatsense-by-iab.web.app/)**

> Open the link above on your phone or computer, tap the mic, and BeatSense tells you what's playing. No login, no install.

**BeatSense** is a Shazam-style song identifier that runs in your browser. Tap the button, let it listen for a few seconds, and get the title, artist, album art and a 30-second preview. Then jump straight into the full song on [DarkBeats](https://darkbeatsbyiab.web.app/).

---

## ✨ Features

- **One-tap recognition.** Listens for about 7 seconds through your microphone and identifies the song.
- **Two recognition engines.** ACRCloud is tried first, with Shazam (via RapidAPI) as an automatic fallback.
- **Cover art and previews.** Artwork and a 30-second preview come from the iTunes Search API, with a seekable progress bar.
- **Now Playing card.** Blurred album-art backdrop, song details, match score, play/pause, share, and "identify again".
- **Library.** Your last 50 identified songs, saved in your browser with relative timestamps. Tap any song to bring it back.
- **DarkBeats hand-off.** "Play Full Song on DarkBeats" opens DarkBeats with the song and artist already filled in so it starts playing.
- **Share.** Share the result with the native share sheet, or copy it to the clipboard.
- **Settings.** Toggle preview autoplay, set a custom DarkBeats URL, and choose whether DarkBeats opens in the same tab.
- **Mobile-first UI.** Dark neumorphic design, splash screen, animated mic rings and sound wave, and a bottom navigation bar.
- **iOS-friendly audio.** Echo cancellation and noise suppression are turned off for cleaner music capture, and preview audio is set up to play through the loudspeaker after the mic closes.

## 🧠 How it works

```
Mic → MediaRecorder (≈7 s) → Cloudflare Worker proxy
                                  ├─ ACRCloud  (primary)
                                  └─ Shazam     (fallback)
Result → iTunes Search (artwork + 30 s preview) → Now Playing + Library
```

The API keys for ACRCloud and RapidAPI are **not in this repo or in the browser code**. They are stored as secrets on a small Cloudflare Worker, which signs the requests and forwards them. The Worker only accepts requests from the BeatSense site.

## 🔒 Privacy

- Audio is recorded only while you've tapped the mic, for a few seconds, and is sent only for recognition.
- Your history and settings are stored in your own browser (`localStorage`). There is no account.
- Firebase Analytics logs anonymous events such as a song being identified.

## 🛠️ Tech stack

| Part | Tech |
| --- | --- |
| Frontend | Vanilla HTML, CSS and JavaScript (no framework) |
| Recognition | ACRCloud (primary), Shazam via RapidAPI (fallback) |
| Artwork and previews | iTunes Search API |
| Audio capture | `MediaRecorder` and Web Audio API |
| API proxy | Cloudflare Workers (holds the secret keys) |
| Hosting | Firebase Hosting |
| Analytics | Firebase Analytics |
| Fonts and icons | Poppins, Material Icons Round |

## 📁 Project structure

```
Beatsense/
├── index.html          # App shell: splash, Listen, Library and Settings pages
├── style.css           # Dark neumorphic theme
├── app.js              # Recording, recognition, player, history, DarkBeats link
├── firebase-init.js    # Firebase and Analytics setup
├── firebase.json       # Hosting config
├── .firebaserc         # Firebase project link
├── favicon.ico
└── favicon.png
```

## 🚀 Run and deploy your own

1. **Clone the repo**
   ```bash
   git clone https://github.com/Midnight-Monster-Coding/BeatSense.git
   cd BeatSense
   ```
2. **Create your own proxy Worker** on Cloudflare with two routes, `/identify` (ACRCloud) and `/shazam` (RapidAPI), and add your keys as secrets:
   ```bash
   npx wrangler secret put ACR_ACCESS_KEY
   npx wrangler secret put ACR_SECRET_KEY
   npx wrangler secret put RAPID_API_KEY
   ```
3. **Point the app at your Worker.** In `app.js`, set `API` to your Worker URL, and add your site's address to the Worker's allowed origins.
4. **Use your own Firebase project.** Replace the config in `firebase-init.js` and the project ID in `.firebaserc`, then deploy:
   ```bash
   firebase deploy --only hosting
   ```

> You need your own ACRCloud project and RapidAPI (Shazam) key. Nothing in this repo will work for recognition without them.

## 🎧 Works with DarkBeats

BeatSense opens DarkBeats with a link like `?from=beatsense&song=<title>&artist=<artist>`, so the song can start playing as soon as DarkBeats loads.

## 🤝 Contributing

Issues and pull requests are welcome. If a song isn't recognized or the preview doesn't play on your device, open an issue with your browser and device.

## 👤 Credits

Built by **IAB**. Part of the DarkBeats ecosystem.
