# Megarohas Downloader

[Русская версия](README.ru.md)

A video downloader for macOS and Windows built on [yt-dlp](https://github.com/yt-dlp/yt-dlp). YouTube is the primary target; anything yt-dlp supports works. yt-dlp, ffmpeg/ffprobe and Deno are bundled — nothing else to install.

The interface is in English by default; Russian is available (EN/RU in the status bar).

## Features

- **URL → Fetch (or Enter).** Thumbnail, title, channel, duration and the formats actually available for this video. Several URLs can be pasted at once.
- **Formats:**
  - **H.264 / AAC · MP4** — one entry per resolution/frame rate (highest bitrate). Default.
  - **VP9 / AV1 · MKV** — one entry per resolution/frame rate, the smallest stream.
  - **Audio only** — M4A (AAC, no transcode) or MP3 V0 (transcode).
  - Size = video + audio. `≈` means YouTube reported an estimate. Portrait videos show the actual frame size (e.g. `608×1080`).
- **Trim.** `h:mm:ss` from/to, empty end = until the end. For H.264 / AAC · MP4 and M4A the app reads the DASH segment index (`sidx`) and downloads only the bytes of the required segments, then remuxes with `ffmpeg -c copy` — fast even in the middle of a multi-hour stream (1 min of 1080p60 from hour 4 of an 8-hour stream: 12 s). Cuts land on segment boundaries; audio is aligned to the first video frame and trimmed to the video end. Other formats fall back to `yt-dlp --download-sections` (slow on long videos).
- **Queue and playlists.** A playlist or channel URL expands into individual items, each with its own format. The playlist header has **Apply to all** (a rule for items without a manual choice, e.g. `H.264 — ≤1080p`, `Audio — M4A`) and **Download all**. A video URL with `list=` gets an **Add entire playlist** action. The queue persists across launches.
- **Share from Safari (macOS).** Share → **Megarohas Downloader** adds the page to the queue; the app opens in the background without taking focus.
- **Download:** progress, downloaded/total, speed, ETA, phase (`Video 1/2`, `Audio 2/2`, `Merging`). **Cancel** kills the yt-dlp/ffmpeg process tree and removes partial files. **Show in Finder/Explorer** at the end.
- **Errors** are mapped to short messages; raw yt-dlp/ffmpeg output is in **Log**.
- Dark (default) and light themes. Folder, cookie source, language and theme are remembered.

## Install

### macOS

Open `Megarohas Downloader-<version>-arm64.dmg` (Apple Silicon) or `…-x64.dmg` (Intel) and drag the app to Applications.

The app is not signed with an Apple certificate:

- **"cannot be opened":** System Settings → Privacy & Security → **Open Anyway**.
- **"is damaged":**
  ```bash
  xattr -dr com.apple.quarantine "/Applications/Megarohas Downloader.app"
  ```
- **does not start at all:** ad-hoc sign it
  ```bash
  codesign --force --deep -s - "/Applications/Megarohas Downloader.app"
  ```

The first launch takes ~15 s: yt-dlp is copied to the app data folder and macOS scans its files once. After that each call takes a fraction of a second.

**Share menu.** macOS registers the extension on the first launch of the app; the app enables it. If it is missing: Share → Edit Extensions… (or System Settings → General → Login Items & Extensions → Sharing) → enable Megarohas Downloader.

### Windows

- `Megarohas Downloader-Setup-<version>.exe` — installer (install location selectable).
- `Megarohas Downloader-<version>-portable.exe` — no installation.

SmartScreen: **More info** → **Run anyway**.

## Cookies

Required for age-restricted videos and sometimes for YouTube's bot check (common over VPN). Pick the source in the status bar: a browser signed in to YouTube or a `cookies.txt` file. **Cookies are used only when a source is selected.**

- **Firefox** — read directly from the profile. Most reliable, especially on Windows.
- **Chrome (macOS)** — macOS asks for access to "Chrome Safe Storage" in Keychain: Allow.
- **Safari** — requires **Full Disk Access** for the app (System Settings → Privacy & Security → Full Disk Access). The status bar shows whether Safari cookies are accessible. The app is ad-hoc signed, so the permission may have to be granted again after an update.
- **Chrome / Edge / Brave (Windows)** — App-Bound Encryption usually prevents yt-dlp from reading them; use Firefox or `cookies.txt` (e.g. the "Get cookies.txt LOCALLY" extension).
- **cookies.txt** (Netscape format) — the app passes a temporary copy; the file itself is never modified.

## yt-dlp updates

- On first launch yt-dlp is copied to the app data folder (the app bundle / Program Files are not writable).
- Every launch checks for an update in the background; the version is shown in the status bar with an **Update** button.
- **nightly** switches to nightly builds (fixes for YouTube breakage usually land there first); unchecking returns to the latest stable.
- **Windows:** `yt-dlp -U` / `--update-to nightly|stable`.
- **macOS:** the bundled build is the onedir `yt-dlp_macos.zip`. The single-file `yt-dlp_macos` unpacks itself on every run and macOS rescans it each time (14 s per call vs 0.2 s). The onedir build does not support `-U`, so the app updates it itself: latest GitHub release → SHA-256 from `SHA2-256SUMS` → unpack → one warm-up run → switch.

App data (settings, queue, yt-dlp copy):

- macOS: `~/Library/Application Support/Megarohas Downloader/`
- Windows: `%APPDATA%\Megarohas Downloader\`

Deleting the `bin` folder there makes the app restore the bundled yt-dlp on the next launch.

## Implementation notes

- yt-dlp is spawned with an argument array, absolute paths and `--encoding utf-8`; ffmpeg and Deno come from the app bundle (Deno is required by yt-dlp for YouTube JS challenges).
- **Fetch** is a single `yt-dlp -J --flat-playlist`. A response younger than one hour is reused via `--load-info-json`, so the download does not hit YouTube again.
- YouTube requests are serialized with a 2.5 s gap and never retried in a loop. On a bot check the queue pauses until the user resumes.
- Downloads run one at a time.
- Trim range requests go through Electron's `net.fetch` (Chromium network stack, honours the system proxy like yt-dlp does — googlevideo URLs are bound to the client IP).

## Build from source

Node.js 20+; Command Line Tools (`swiftc`) for the Share extension.

```bash
npm install
npm run fetch:bin        # yt-dlp, ffmpeg, ffprobe, Deno for darwin-arm64, darwin-x64, win32-x64 → build/bin/
npm start
npm run dist:mac         # dist/Megarohas Downloader-<version>-arm64.dmg and -x64.dmg
npm run dist:win         # dist/Megarohas Downloader-Setup-<version>.exe and -<version>-portable.exe (no Wine needed)
```

Bump the version before every build: `npm version patch --no-git-tag-version`.

UI tests (hidden window, Playwright): `node test/ui.mjs short|options URL|long URL|playlist URL|share|update|cookiehint`.

## License

MIT. Bundled: yt-dlp (Unlicense), Deno (MIT), ffmpeg (GPL; martin-riedl.de builds for macOS, yt-dlp/FFmpeg-Builds for Windows).
