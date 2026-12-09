<div align="center">

<img src="docs/icon.png" width="104" alt="Megarohas Downloader icon">

# Megarohas Downloader

**A fast, no-nonsense desktop app for [yt-dlp](https://github.com/yt-dlp/yt-dlp) on macOS and Windows.**<br>
Every format in one table · whole playlists in a queue · minute-long clips from hours-long streams · Share from Safari.

[![Download](https://img.shields.io/github/v/release/megarohas/megarohas_downloader?label=Download&color=e23b2e&style=for-the-badge)](https://github.com/megarohas/megarohas_downloader/releases/latest)
&nbsp;
[![macOS 13+](https://img.shields.io/badge/macOS-13%2B-111111?style=for-the-badge&logo=apple&logoColor=white)](#macos)
&nbsp;
[![Windows 10/11](https://img.shields.io/badge/Windows-10%20%2F%2011-111111?style=for-the-badge&logo=windows&logoColor=white)](#windows)
&nbsp;
[![License: MIT](https://img.shields.io/badge/license-MIT-333333?style=for-the-badge)](LICENSE)

**English** · [Русский](README.ru.md)

[Download](#download) · [Features](#features) · [Install](#install) · [Cookies](#cookies) · [FAQ](#faq) · [How it works](#how-it-works)

<img src="docs/banner.png" width="880" alt="Megarohas Downloader: format table with H.264, AV1, VP9 and audio-only options">

</div>

---

## Why

yt-dlp downloads from almost anywhere, but picking the right format from `-F` output, merging streams and cutting a clip out of a five-hour stream is tedious in a terminal. **Megarohas Downloader** puts yt-dlp behind a fast, dense interface built for people who know what they want:

- paste a link — get **every available format in one table** with exact sizes (video + audio);
- choose **H.264 / AAC in MP4** (plays everywhere), **VP9 / AV1 in MKV** (smaller) or **audio only**;
- queue single videos, **whole playlists and channels**, each item with its own format;
- **clip a minute out of an 8-hour stream in seconds** — only the needed bytes are downloaded, no re-encoding.

yt-dlp, ffmpeg and Deno are bundled. Nothing to install, no Python, no Homebrew.

## Download

| Platform | File |
|---|---|
| **macOS** · Apple Silicon | `Megarohas Downloader-<version>-arm64.dmg` |
| **macOS** · Intel | `Megarohas Downloader-<version>-x64.dmg` |
| **Windows** · installer | `Megarohas Downloader-Setup-<version>.exe` |
| **Windows** · portable | `Megarohas Downloader-<version>-portable.exe` |

👉 **[Latest release](https://github.com/megarohas/megarohas_downloader/releases/latest)** — SHA-256 checksums are in the release notes.

## Screenshots

| | |
|:---:|:---:|
| <img src="docs/screenshots/overview.png" alt="Queue with a playlist, a download in progress and finished items"> | <img src="docs/screenshots/formats.png" alt="Format table: H.264/AAC MP4, AV1/VP9 MKV, audio only, with exact sizes"> |
| **Queue** — singles and playlists, progress inline | **Formats** — resolution, FPS, codec, container, exact size |
| <img src="docs/screenshots/trim.png" alt="Trimming a clip from the middle of a long video"> | <img src="docs/screenshots/light.png" alt="Light theme with a per-item format choice inside a playlist"> |
| **Trim** — 1:30 from minute 41, only those bytes | **Light theme** — per-item choice inside a playlist |

## Features

- 🎞️ **Every format, one table.** Resolution, frame rate, codec, container and the exact size of video + audio. `≈` marks estimates. Portrait videos show the real frame size (`608×1080`).
- 📺 **H.264 / AAC · MP4 by default** — plays on TVs, TV boxes, Plex and old devices. **VP9 / AV1 · MKV** when you want smaller files, up to 4K60. **Audio only** as M4A (no transcode) or MP3 V0.
- 📚 **Queue and playlists.** Paste several links at once; playlists and channels expand into items, each with its own format. **Apply to all** rules (`H.264 — ≤1080p`, `Audio — M4A`, …) and **Download all**. The queue survives restarts.
- ✂️ **Fast trim.** Reads the DASH segment index and fetches only the segments you need, then remuxes with `ffmpeg -c copy`. One minute of 1080p60 from hour four of an eight-hour stream: **12 seconds**. Audio is aligned to the first video frame — no A/V drift in players that ignore MP4 edit lists.
- 🧭 **Share from Safari** (macOS). Share → Megarohas Downloader adds the page to the queue in the background, so you can keep browsing and collect videos.
- 📈 **Honest progress.** Combined video + audio progress, speed, ETA and phase (`Video 1/2`, `Audio 2/2`, `Merging`). **Cancel** kills the whole yt-dlp/ffmpeg process tree and removes partial files.
- 🍪 **Cookies when you need them** — Firefox, Chrome, Edge, Safari, Brave or `cookies.txt`, only when you select a source.
- 🔄 **yt-dlp stays fresh.** Checks for updates on every launch; one checkbox switches to nightly builds when YouTube breaks something.
- 🛡️ **Polite to YouTube.** One request per video, a pause between requests, no retry loops; a bot check pauses the queue instead of hammering.
- 🌐 English and Russian interface · dark and light themes · raw yt-dlp/ffmpeg log one click away.

## Install

### macOS

1. Download the `.dmg` for your Mac from the [latest release](https://github.com/megarohas/megarohas_downloader/releases/latest) and drag the app to **Applications**.
2. The app is not notarized by Apple. On the first launch:
   - **"cannot be opened"** → System Settings → Privacy & Security → **Open Anyway**;
   - **"is damaged"** →
     ```bash
     xattr -dr com.apple.quarantine "/Applications/Megarohas Downloader.app"
     ```
3. The first launch takes ~15 s: yt-dlp is copied to the app's data folder and macOS scans it once. After that every call takes a fraction of a second.

**Share menu.** The extension is registered on the first launch and enabled by the app. If it's not in Safari's Share menu: Share → **Edit Extensions…** → enable Megarohas Downloader.

### Windows

- **Installer** — `Megarohas Downloader-Setup-<version>.exe` (install location selectable).
- **Portable** — `Megarohas Downloader-<version>-portable.exe`, no installation.

SmartScreen will warn about an unsigned app: **More info → Run anyway**.

## Cookies

Needed for age-restricted videos and when YouTube asks to confirm you're not a bot (common over VPNs and datacenter IPs). Select the source in the status bar.

| Source | Notes |
|---|---|
| **Firefox** | Read straight from the profile. Most reliable, especially on Windows. |
| **Chrome** (macOS) | macOS asks for access to "Chrome Safe Storage" in Keychain — allow it. |
| **Safari** | Needs **Full Disk Access** for the app (Privacy & Security → Full Disk Access). The status bar shows whether Safari cookies are readable. Re-grant after an update if needed — the app is ad-hoc signed. |
| **Chrome / Edge / Brave** (Windows) | App-Bound Encryption usually blocks yt-dlp. Use Firefox or `cookies.txt` (e.g. *Get cookies.txt LOCALLY*). |
| **cookies.txt** | Netscape format. The app passes a temporary copy; your file is never modified. |

## FAQ

<details>
<summary><b>YouTube says "Sign in to confirm you're not a bot"</b></summary>

YouTube rate-limits by IP, and VPN / datacenter IPs hit it fast. Select a cookie source (a browser where you're signed in to YouTube) or wait a few minutes and press **Resume** — the queue pauses automatically instead of sending more requests.
</details>

<details>
<summary><b>Does trimming re-encode the video?</b></summary>

No. The clip is cut on DASH segment boundaries (a few extra seconds at the edges) and remuxed with stream copy, so quality is untouched. Fast trimming works for H.264 / AAC · MP4 and M4A; other formats fall back to `yt-dlp --download-sections`, which is slow on long videos.
</details>

<details>
<summary><b>Why is H.264 the default and not AV1?</b></summary>

H.264 + AAC in MP4 plays everywhere: smart TVs, TV boxes, Plex, phones, old laptops. AV1/VP9 are smaller but often fail on TV hardware. Change the default in the toolbar or per playlist.
</details>

<details>
<summary><b>How do I update yt-dlp?</b></summary>

It updates itself on launch; the version and an **Update** button are in the status bar. On Windows this is `yt-dlp -U`. On macOS the app ships the onedir build (the single-file build unpacks itself on every run and macOS rescans it — 14 s per call vs 0.2 s), so the app downloads the release, verifies SHA-256 and swaps it in.
</details>

<details>
<summary><b>Where are my settings and the yt-dlp copy?</b></summary>

macOS: `~/Library/Application Support/Megarohas Downloader/` · Windows: `%APPDATA%\Megarohas Downloader\`. Deleting the `bin` folder there restores the bundled yt-dlp on the next launch.
</details>

<details>
<summary><b>Is it safe?</b></summary>

The code is open. Bundled binaries come from the official yt-dlp, Deno and FFmpeg build releases and are verified by SHA-256 in [`scripts/fetch-binaries.mjs`](scripts/fetch-binaries.mjs). The app sends nothing anywhere except requests to the sites you download from and to GitHub for yt-dlp updates.
</details>

## How it works

- Electron app; yt-dlp is spawned with an argument array, absolute paths and `--encoding utf-8`. ffmpeg/ffprobe and Deno (for YouTube's JS challenges) come from the app bundle.
- **Fetch** is a single `yt-dlp -J --flat-playlist`. A response younger than an hour is reused with `--load-info-json`, so downloading doesn't hit YouTube a second time.
- Format list: DASH streams with exact `filesize`, the original audio track (not auto-dubs), SDR only; HLS fallback for live streams; generic fallback for non-YouTube sites.
- Trim: `sidx` parsing → parallel range requests over Electron's network stack (honours the system proxy, like yt-dlp — googlevideo URLs are IP-bound) → `ffmpeg -c copy` → audio aligned to the first video frame.
- Share extension: a tiny Swift `.appex` that hands the URL to the app via `megadl://add?url=…` without activating it.

## Build from source

Node.js 20+; Xcode Command Line Tools (`swiftc`) for the Share extension.

```bash
npm install
npm run fetch:bin    # yt-dlp, ffmpeg, ffprobe, Deno → build/bin/<platform>-<arch>/
npm start
npm run dist:mac     # DMG for arm64 and x64
npm run dist:win     # NSIS installer + portable exe (no Wine needed)
```

UI tests drive the real interface in a hidden window: `node test/ui.mjs short|options URL|long URL|playlist URL|share|update`. README images: `node scripts/screenshots.mjs`.

## License

[MIT](LICENSE). Bundled: yt-dlp (Unlicense), Deno (MIT), FFmpeg (GPL).

Not affiliated with YouTube or the yt-dlp project. Download only what you have the right to download.
