<div align="center">

# 🎵 Orpheus

**A rehearsal room that fits in your pocket.**

Backing tracks, practice, chords and the whole show, on a singer’s phone.

[**Open the app →**](https://orpheus-live.pages.dev)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![Cloudflare Pages](https://img.shields.io/badge/Cloudflare_Pages-F38020?logo=cloudflare&logoColor=white)
![Offline ready](https://img.shields.io/badge/offline-ready-d6ff5f)

</div>

---

## ✨ What’s impressive

### 🧠 AI that runs on the phone
The audio processing happens in the browser, with no AI server behind it.

- **Vocal separation** with Meta’s HTDemucs model, downloaded once and kept on the phone
- **Beat and bar detection** with Beat This!, so the chord sheet can follow the music
- **Chord listening** with the BTC model, which hears each song at three pitches and averages the answers

### 🎤 Practice that listens back
Learn to start each song on the right note, then sing it through and see your pitch against the song’s. Any octave counts.

### 🎸 Guitar mode
A chord sheet for the whole set, with finger diagrams, capo settings and a line that moves with the music.

### 🎚️ Built for the show
- Performance mode plays the set in order on one calm screen
- Linked songs play as one medley
- Trim where a song starts and stops without touching the recording

### 📴 Bad venue Wi-Fi? Fine.
Save the set once and it keeps working offline.

## 🗺️ Pages

| Path | What it’s for |
| --- | --- |
| `/` | The set |
| `/song/<id>` | One song and its lyrics |
| `/practice` | Practice |
| `/pitch` | Live note reader |
| `/chords` | Chord sheets |
| `/perform` | Performance mode |
| `/add` | Add a song from your phone, from a file or a YouTube link |
| `/admin` | Manage the set (password required) |

## 🛠️ Development

```sh
npm install
npm run dev     # front end and local YouTube helper (needs yt-dlp and ffmpeg)
npm run ytdlp   # standalone yt-dlp helper for Pages deployment
npm test
npm run build
```

Hosted on Cloudflare Pages with Pages Functions and Workers KV. See [SETUP.md](SETUP.md) for deployment, YouTube helper setup, and running the API locally.
