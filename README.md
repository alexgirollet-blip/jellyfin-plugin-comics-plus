# Comics Plus for Jellyfin

A better comic reader and in-Jellyfin comic requests, for Jellyfin 12.2+.

- **Reader:** two-page spreads (wide pages and the cover stay on their own), right-to-left manga mode, single page or continuous scroll, fit modes, zoom, full screen, night mode (dim and warm), keyboard, swipe and tap zones.
- **Saved page:** your position follows you between devices and is kept per user. Finished issues are marked as played in Jellyfin.
- **Library:** continue reading, new issues, series pages, bookmarks and reading stats (pages, time, finished issues, streak).
- **Discover:** a tab of series with new or upcoming issues from ComicVine, with a publisher filter (Marvel first) and one-click requests. Needs a ComicVine API key in the settings.
- **Search by creator:** type a writer or artist (a typo is fine, "Jonathon Hickman" finds Jonathan Hickman) to list the series they worked on, in Discover, Find and request, and Jellyfin's search page. Needs the ComicVine API key.
- **Discover lists:** Popular picks, Popular by year, and Reading orders (hand-picked, with a Request all button). New releases and Coming soon use live ComicVine data.
- **Watch mode:** the play button in the reader (or W) plays the comic like a movie. The camera glides panel by panel, you can change speed any time, and nothing needs pressing.
- **Motion comics:** a tab listing your Jellyfin library named Motion Comics (any library with that name). Titles and episodes open in Jellyfin's normal video player.
- **Smarter search and collections:** exact titles come first, foreign-language editions and unrelated matches sink or drop out, and a Collected editions section lists trade volumes, compendiums and omnibuses (from ComicVine) that you can request in one go.
- **Open in Komga:** if you enter a Komga address, comic libraries in Jellyfin get an "Open in Komga" button.
- **Find and request:** search ComicVine from inside Jellyfin and request a series. It is added to [Mylar3](https://github.com/mylar3/mylar3) automatically (no approval step) and the app shows download progress. A per-user daily limit protects the server. Matching comics also appear as a "Comics you can request" row on Jellyfin's own search page (needs File Transformation; can be turned off in the plugin settings).
- **TV remote:** works with a D-pad. Left and right turn pages, OK is next, Up shows controls, Down opens settings, Back closes.
- **Formats:** CBZ, CBR, CB7 and CBT.
- Works alongside [Jellyfin Enhanced](https://github.com/n00bcodr/Jellyfin-Enhanced) (it has a shortcut in the app) and [Komga](https://komga.org) (optional link).

## Install

1. In Jellyfin: **Dashboard, Plugins, Repositories, +** and add

   ```
   https://raw.githubusercontent.com/alexgirollet-blip/jellyfin-plugin-comics-plus/main/manifest.json
   ```

2. **Catalog**, find **Comics Plus**, install it, then restart Jellyfin.
3. **Dashboard, Plugins, Comics Plus**: enter your Mylar3 address and API key (only needed for requests).

Optional plugins that make it nicer: **Plugin Pages** (adds a "Comics" entry to the sidebar) and **File Transformation** (adds a "Read with Comics Plus" button on comic pages and sends Play to the new reader). Without them, open the app at `/ComicsPlus/app`.

## Safety

Comics Plus never writes another plugin's settings and never edits Jellyfin's files. The only change to the web client is one script tag, added through File Transformation by a callback that returns the page unchanged if anything looks wrong, with a self-test before it registers. An earlier plugin of mine blanked the home screen; this one is built so it cannot.

**Kill switch:** create an empty file named `DISABLE` in the plugin's data folder (`/config/data/data/comicsplus/` inside the linuxserver container) and restart Jellyfin. Nothing is injected, the sidebar entry is removed and the client script does nothing.

Plugin data (reading progress, bookmarks, requests) lives in `<data>/comicsplus`, outside the plugin folder, so updates and reinstalls keep it.

## Build

```
dotnet build -c Release
dotnet test -c Release
```

Releases are built by GitHub Actions when a tag like `v0.1.0.0` is pushed, which also updates `manifest.json`.
