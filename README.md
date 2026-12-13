# Yomu 読

A fast, native-feeling manga reader for Windows. Yomu browses MangaDex, imports your own CBZ, CBR, ZIP and image folders, and uses AniList for charts, ratings and links to official publishers. It's built with Tauri 2, React and Rust: the installer is 4 MB, and the app starts in about a second.

Yomu only reads from sources with public APIs or files you own. It doesn't get around sign-ins, paywalls or DRM. For licensed series it links to the publisher's official reader.

## Features

**Library**

- Categories, read and unread tracking, and an unread count on every cover.
- New-chapter checks on a schedule, with optional automatic downloads.
- Resume at the exact page. History and an Updates feed keep track of what you've read.
- Switch a series to another source and keep your read chapters (migration).

**Sources**

- Extension manager with install and uninstall, per-source language filters, settings and connection checks.
- MangaDex through its official API, including content ratings, data saver and MangaDex@Home reporting.
- Local library: CBZ, ZIP, CBR, RAR and image folders, with `ComicInfo.xml` and `details.json` metadata. Drag files onto the window to import them.
- AniList trending, popular, top rated and new charts, with "find on your sources" and official reading links.
- Rate limiting and automatic retries for every network request.

**Reader**

- Right-to-left, left-to-right and vertical (webtoon) modes, remembered per series. Long-strip series open in vertical mode on their own.
- One page, two pages or automatic spreads. Wide pages stand alone, and the cover can be shown alone.
- Fit to screen, width or height, or original size. Zoom with Ctrl and the wheel, or + and -. Adjustable brightness and background.
- Navigate with the keyboard, the mouse wheel or by clicking the sides of the screen. Full screen and smooth chapter transitions.
- Pages preload ahead of you, and the next chapter loads before you reach it.

**Offline and storage**

- Download chapters from sources that allow it. Pause, resume and retry downloads. Downloaded chapters open with no connection.
- Disk image cache with a size limit you choose. The least recently viewed images are removed first.

**Design**

- Six themes: Sumi (ink-blue dark), Yoru (OLED black), Washi (paper light), Sakura, Matcha and Aizome. Choose any accent colour.
- Collapsible sidebar, custom title bar, skeleton loading and virtualized lists and grids.

## Install

Download `Yomu_1.0.0_x64-setup.exe` (per-user installer, no admin needed) or `Yomu_1.0.0_x64_en-US.msi` from the build output, then run it. Yomu needs the Microsoft Edge WebView2 runtime, which comes with Windows 10 and 11. The installer fetches it if it's missing.

Your data lives in `%APPDATA%\app.yomu.reader`: the library database, settings, logs and downloads by default. The image cache lives in `%LOCALAPPDATA%\app.yomu.reader`. The local library folder defaults to `Documents\Yomu\Local`.

## Build from source

Requirements:

- Windows 10 or 11
- [Rust](https://rustup.rs) stable with the MSVC toolchain (built and tested with 1.100)
- Visual Studio Build Tools with "Desktop development with C++"
- [Node.js](https://nodejs.org) 20 or newer (built with 26)

```powershell
npm install
npm run tauri dev      # run with hot reload
npm run tauri build    # release build
```

`tauri build` produces:

- `src-tauri\target\release\yomu.exe`, the standalone app
- `src-tauri\target\release\bundle\nsis\Yomu_1.0.0_x64-setup.exe`
- `src-tauri\target\release\bundle\msi\Yomu_1.0.0_x64_en-US.msi`

Tests:

```powershell
npm run typecheck
cd src-tauri
cargo test                 # offline unit tests
cargo test -- --ignored    # live tests against MangaDex and AniList
```

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl K or / | Search all sources |
| Left / Right | Turn pages (follows reading direction) |
| Space / Shift Space | Scroll down or up, then turn the page |
| Home / End | First or last page |
| [ and ] | Previous or next chapter |
| + and -, 0 | Zoom in and out, reset zoom |
| F or F11 | Full screen |
| M or Enter | Show or hide the reader menu |
| Esc | Leave full screen, then the reader |

## Architecture

```
src/                     React + TypeScript UI
  pages/                 Home, Library, Browse, Sources, Downloads, History, Settings, details pages
  reader/                Reader shell, paged view, vertical strip, settings panel
  components/            Design-system primitives, virtual grid, dialogs, layout
  lib/                   Typed API client, image URLs, formatting, themes
  stores/                Zustand stores for settings and UI state
src-tauri/src/           Rust backend
  commands.rs            Tauri commands (the API the UI calls)
  db.rs                  SQLite schema, migrations and queries (WAL, one connection)
  images.rs              yomu:// protocol, disk LRU image cache, thumbnails
  downloads.rs           Download queue worker
  library.rs             Library updates and their scheduler
  net.rs                 HTTP client, token-bucket rate limiter, retries
  state.rs               Shared app state and page-list resolution
  sources/               Source extensions: mangadex, local, anilist, archive helpers
```

**Data flow.** The UI calls typed commands through `invoke`. Server data is cached with TanStack Query, and settings are kept in a small Zustand store that is saved to SQLite. Every command is async: database work runs off the UI thread, and network calls use `reqwest` on Tokio.

**Images.** Images never pass through JavaScript as data. Covers load from `http://yomu.localhost/img?s=<source>&u=<encoded source>&w=<width>`, and reader pages from `/page/<chapterId>/<index>`. The Rust protocol handler serves pages in this order:

1. A downloaded copy, if one exists.
2. The disk cache.
3. The source, through its rate limiter.

Concurrent requests for the same image are merged into one. Page lists are cached with a per-source time-to-live. When a page fails to load (for example, an expired MangaDex@Home URL), the handler fetches a fresh page list and tries once more.

**Performance.** Library and browse grids, and chapter lists, are virtualized. The vertical reader keeps only the pages near the viewport in the DOM. Routes are code-split. The release build uses LTO and stripping.

Measured on the release build: the Rust process uses 12–50 MB, and the page renderer 50–90 MB while browsing and reading. WebView2's shared GPU process adds roughly 200 MB, depending on the graphics driver; that part is the same for any WebView2 app.

**Sources.** Each source implements one Rust trait. The UI is generated from the source's description: languages, settings, filters, capabilities and health. To add one, follow [docs/SOURCE_EXTENSIONS.md](docs/SOURCE_EXTENSIONS.md).

## Credits

- Manga data and chapters from [MangaDex](https://mangadex.org), run by volunteers. Chapters are translated by scanlation groups, so please support them and the official releases.
- Charts and metadata from [AniList](https://anilist.co).
- Inspired by [Mihon](https://mihon.app) and Tachiyomi.
- Typeface: [M PLUS 1](https://fonts.google.com/specimen/M+PLUS+1) (SIL Open Font License). Icons: [Lucide](https://lucide.dev).
