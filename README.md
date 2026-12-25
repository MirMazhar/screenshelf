<div align="center">
  <img src="public/favicon.svg" alt="ScreenShelf icon" width="72" height="72" />
  <h1>ScreenShelf</h1>
  <p><strong>A calm, zero-key personal watchlist for movies &amp; series.</strong></p>
  <p>Save recommendations before they vanish in your Instagram saves — automatically enriched with poster, year, genres, runtime, director, and a short synopsis, ready to filter by mood when it's time to watch.</p>

  <p>
    <a href="https://github.com/MirMazhar/screenshelf/actions/workflows/ci.yml"><img src="https://github.com/MirMazhar/screenshelf/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white" alt="React 19" />
    <img src="https://img.shields.io/badge/Cloudflare_Workers-Free_Tier-F38020?logo=cloudflareworkers&logoColor=white" alt="Cloudflare Workers" />
    <img src="https://img.shields.io/badge/PWA-Auto--Updating-C4452B" alt="Installable PWA" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-171614" alt="MIT License" /></a>
  </p>
</div>

---

## Why ScreenShelf?

Good movie and series recommendations pop up everywhere — a reel, a friend's text, a passing conversation — and disappear the moment you actually want something to watch. ScreenShelf stays intentionally small and fast:

- **Zero API keys required** — searches IMDb's public autocomplete CDN and enriches metadata via Wikidata SPARQL + Wikipedia REST.
- **Genre & Mood shelf** — groups your list cleanly **By Genre** (no duplicates) and maps titles to 5 practical moods: `Feel-Good`, `Mind-Bender`, `Edge of Seat`, `Deep & Moving`, and `Late-Night`.
- **Pick for Me** — indecisive? Tap one button to pick a random unwatched title from your active mood or genre filter.
- **Context notes** — jot down *"Where I heard about it"* (e.g., `Instagram reel`, `Ali recommended`) right inside the detail drawer.
- **Smart search hygiene** — `350 ms` debounce, 2-character minimum, `AbortController` race-condition cancellation, and Cloudflare edge caching (`1 h` search / `24 h` details).
- **Installable & auto-updating PWA** — install from Chrome, Edge, or Safari; updates roll out automatically via the service worker (`skipWaiting` + `clientsClaim`). Includes Android **Web Share Target** so sharing text directly from Instagram opens straight into search.
- **Editorial, clutter-free design** — Warm Archival Paper (`#F6F4EF`) and Warm Dark Theater (`#121110`) themes with `Instrument Serif`, `DM Sans`, and `JetBrains Mono`. No gradients, no neon glows, no dashboard noise.
- **Offline & private** — watchlist lives in `localStorage` with one-click JSON export and validated merge import. No accounts, no tracking, no backend database to maintain.

## Architecture

```mermaid
flowchart LR
  User["Browser / Installed PWA"] -->|"350ms debounced search"| Worker["Cloudflare Worker (Hono)"]
  Worker --> Cache["Edge Cache (1h / 24h)"]
  Worker -->|"Search & Posters"| IMDb["IMDb Suggestion CDN"]
  Worker -->|"Genres, Runtime, Director"| Wikidata["Wikidata SPARQL"]
  Worker -->|"Synopsis & Fallback"| Wiki["Wikipedia REST API"]
  User --- Storage["localStorage + JSON Backup"]
```

## Quick Start

Requires Node.js 20+.

```bash
git clone https://github.com/MirMazhar/screenshelf.git
cd screenshelf
npm install
npm run dev
```

Open the local URL printed by Vite (typically `http://localhost:5173`).

## Deploy Free on Cloudflare Workers

Cloudflare Workers Free Tier allows **100,000 requests/day**, which is more than enough for personal use.

```bash
npx wrangler login
npm run deploy
```

Wrangler publishes both the Hono API (`/api/*`) and the static PWA bundle (`dist/client/`) to your `*.workers.dev` URL. To update later, run `npm run deploy` — installed devices pick up the new version automatically.

> **No environment variables or secrets are required.** Do not commit `.dev.vars`, `.env`, or API tokens if you customize the app.

## Security & Privacy

- **Zero secrets in code** — all data sources are public, keyless endpoints.
- **Input validation** — IMDb IDs are strictly validated (`^tt\d{5,10}$`) before SPARQL queries to prevent injection; Wikipedia fallback slugs reject path traversal, control characters, and external hosts.
- **Safe URL handling** — external Wikipedia and poster links allow only `http:` / `https:` URLs, and imported JSON backups are strictly sanitized and size-capped (`5 MB`).
- **Local-first** — your watchlist stays on your device unless you export a backup JSON file.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite + Cloudflare Worker dev server |
| `npm test` | Run Vitest unit tests (`shared/` & `worker/`) |
| `npm run build` | Type-check (`tsc -b`) and build Worker + PWA |
| `npm run deploy` | Build and deploy to Cloudflare Workers |
| `npm run cf-typegen` | Regenerate Wrangler binding types |

## Project Structure

```text
├── public/          # Favicon & generated PWA icons (192, 512, maskable)
├── scripts/         # Zero-dependency PNG icon generator
├── shared/          # Canonical genres, mood mapping, synopsis trimmer & tests
├── src/             # React 19 UI, CSS design tokens, localStorage & PWA hook
├── worker/          # Hono API Worker, IMDb/Wikidata/Wikipedia provider & tests
├── docs/DESIGN.md   # Architecture, palette & edge-case notes
└── wrangler.jsonc   # Cloudflare Workers + Static Assets config
```

## Upstream Notes & Limitations

- IMDb's suggestion endpoint is public and keyless, but unofficial (up to 8 results per query).
- Very new or niche titles may miss director/runtime/synopsis on Wikidata/Wikipedia — use **Add manually** or edit genres directly inside the drawer.
- Watchlist data is device-local right now; use **Backup → Export / Import JSON** to move between devices.

## License

[MIT](LICENSE) © 2026 MirMazhar
