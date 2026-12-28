<div align="center">
  <img src="public/favicon.svg" alt="ScreenShelf icon" width="72" height="72" />
  <h1>ScreenShelf</h1>
  <p><strong>A calm, zero-key personal watchlist for movies &amp; series.</strong></p>
  <p>Save recommendations before they vanish in your Instagram saves — automatically enriched with poster, Movie/Series badge, formatted runtime (<code>1 h 30 m</code>), director, a 2–3 line spoiler-free plot, and an official YouTube trailer, ready to filter by mood when it's time to watch.</p>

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

- **Zero API keys required (optional TMDB boost)** — searches IMDb's public autocomplete CDN and enriches metadata via Wikidata SPARQL + Wikipedia REST out of the box. Add a free `TMDB_API` key for official YouTube trailers, curated 2–3 line spoiler-free plots, exact runtimes, and series season counts (with automatic keyless fallback).
- **Trailers, Spoiler-Free Plots & Time Commitment** — read a concise 2–3 line spoiler-free plot and play official YouTube trailers inline (`youtube-nocookie.com` click-to-play, zero autoplay noise) right inside the details drawer. Every title clearly shows **Movie** vs. **Series** and human-readable runtime (`1 h 30 m` or `5 seasons · 47 m/ep`). Already-saved titles backfill automatically on open or in one tap via **Update movie details**.
- **Genre & Mood shelf** — groups your list cleanly **By Genre** (no duplicates) and maps titles to 5 practical moods: `Feel-Good`, `Mind-Bender`, `Edge of Seat`, `Deep & Moving`, and `Late-Night`.
- **Import from Instagram Reels, Shorts & TikTok** — paste a social video link (or share directly from Instagram on Android) to fetch the transcript via **Supadata**, check if it's movie/series-related with **Cloudflare Workers AI** (`Llama 3.3 70B`), extract up to 10 titles, enrich them automatically, and add them with one tap (or **Auto-add**). Includes **Paste Text** fallback and a 30-day D1 cache so popular reels cost zero repeat credits.
- **Scene Detective** — uploader didn't name the movie? Upload **1–2 screenshots** of the scene (`Llama 3.2 11B Vision`) or paste spoken dialogue/clues — ScreenShelf fuses visual context, dialogue, and your optional hint into **top 3–5 ranked guesses** with confidence badges (`High match`, `Likely`, `Possible`), cast, 1-line reasoning, and a Google Lens fallback. Scene guesses are **never auto-added** so your shelf stays clean.
- **Pick for Me** — indecisive? Tap one button to pick a random unwatched title from your active mood or genre filter.
- **Context notes** — jot down *"Where I heard about it"* (e.g., `Instagram reel`, `Ali recommended`) right inside the detail drawer.
- **Smart search hygiene** — `350 ms` debounce, 2-character minimum, `AbortController` race-condition cancellation, and Cloudflare edge caching (`1 h` search / `24 h` details).
- **Installable & auto-updating PWA** — install from Chrome, Edge, or Safari; updates roll out automatically via the service worker (`skipWaiting` + `clientsClaim`). Includes Android **Web Share Target** so sharing text directly from Instagram opens straight into search.
- **Editorial, clutter-free design** — Warm Archival Paper (`#F6F4EF`) and Warm Dark Theater (`#121110`) themes with `Instrument Serif`, `DM Sans`, and `JetBrains Mono`. No gradients, no neon glows, no dashboard noise.
- **Optional accounts & cross-device sync** — sign in with a simple username & password (stored securely in free **Cloudflare D1** with PBKDF2-SHA256 + signed `HttpOnly` cookie sessions) to keep your phone and laptop automatically in sync. Local guest titles merge in automatically when you sign in.
- **Offline & private** — works out of the box in `localStorage` with one-click JSON export and validated merge import. No emails, no OAuth setup, no tracking.

## Architecture

```mermaid
flowchart LR
  User["Browser / Installed PWA"] -->|"350ms debounced search"| Worker["Cloudflare Worker (Hono)"]
  Worker --> Cache["Edge Cache (1h / 24h)"]
  Worker -->|"Auth, Sync & Reel Cache"| D1["Cloudflare D1 (SQLite)"]
  Worker -->|"Reel Transcript (200/202)"| Supadata["Supadata API"]
  Worker -->|"Movie Gate, Scene Detective & Vision"| AI["Workers AI (Llama 3.3 / 3.2)"]
  Worker -->|"Search & Posters"| IMDb["IMDb Suggestion CDN"]
  Worker -->|"Trailers, Plot, Runtime & Series"| TMDB["TMDB API (Optional)"]
  Worker -->|"Genres, Runtime, Director (Fallback)"| Wikidata["Wikidata SPARQL"]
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

Cloudflare Workers Free Tier allows **100,000 requests/day**, D1 Free Tier allows **5M reads/day & 100k writes/day**, and Workers AI Free Tier includes **10,000 Neurons/day** (hard-capped at \$0 on Workers Free).

```bash
npx wrangler login
npx wrangler d1 create screenshelf-db        # copy the database_id into wrangler.jsonc
npx wrangler d1 migrations apply screenshelf-db --remote
npx wrangler secret put AUTH_SECRET          # random 32+ byte secret for cookie signing
npx wrangler secret put TMDB_API             # optional: free TMDB key for trailers, spoiler-free plots & runtimes
npx wrangler secret put SUPADATA_API_KEY     # optional: free key from supadata.ai for Reel URL import
npm run deploy
```

Wrangler publishes both the Hono API (`/api/*`) and the static PWA bundle (`dist/client/`) to your `*.workers.dev` URL. To update later, run `npm run deploy` — installed devices pick up the new version automatically.

> **Keep secrets out of Git.** For local dev, put `AUTH_SECRET=<random-hex>` and optionally `TMDB_API=<your-tmdb-key>` in `.dev.vars` (gitignored). Without `DB` and `AUTH_SECRET`, the app still works seamlessly in local-only guest mode; without `TMDB_API`, enrichment falls back cleanly to keyless Wikidata + Wikipedia.

## Security & Privacy

- **Zero required API keys in code** — keyless fallbacks work out of the box, and optional secrets (`TMDB_API`, `AUTH_SECRET`, `SUPADATA_API_KEY`) stay strictly server-side in Worker bindings (never exposed to the browser, logs, or cache keys).
- **Hardened auth** — passwords hashed with Web Crypto PBKDF2-SHA256 (`100,000` iterations + random 16-byte salt), constant-time verification, dummy hash check on unknown usernames, HMAC-SHA256 signed `HttpOnly` / `SameSite=Lax` / `Secure` cookies, and `Cache-Control: no-store` on all auth & watchlist routes.
- **Input & SQL safety** — D1 queries use strict parameterized `.bind(...)` statements; IMDb IDs are validated (`^tt\d{5,10}$`) before SPARQL queries; Reel URLs are restricted to an exact `https:` social-platform allowlist; async reel poll jobs use HMAC-signed tokens to prevent cache poisoning; daily import quota (`20/day/user`) protects your free AI/Supadata limits.
- **Safe URL & embed handling** — external Wikipedia and poster links allow only `http:` / `https:` URLs, trailers enforce strict 11-character YouTube video ID validation (`youtube-nocookie.com` embeds), and imported JSON backups are strictly sanitized and size-capped (`5 MB`).

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite + Cloudflare Worker dev server |
| `npm test` | Run Vitest unit tests (`shared/`, `src/` & `worker/`) |
| `npm run build` | Type-check (`tsc -b`) and build Worker + PWA |
| `npm run deploy` | Build and deploy to Cloudflare Workers |
| `npm run cf-typegen` | Regenerate Wrangler binding types |

## Project Structure

```text
├── migrations/      # Cloudflare D1 SQL migrations (auth, reel cache, metadata)
├── public/          # Favicon & generated PWA icons (192, 512, maskable)
├── scripts/         # Zero-dependency PNG icon generator
├── shared/          # Canonical genres, mood mapping, runtime/YouTube formatters & tests
├── src/             # React 19 UI, CSS design tokens, localStorage & PWA hook
├── worker/          # Hono API Worker, TMDB/IMDb/Wikidata/Wikipedia providers & tests
├── docs/DESIGN.md   # Architecture, palette & edge-case notes
└── wrangler.jsonc   # Cloudflare Workers + Static Assets config
```

## Upstream Notes & Limitations

- IMDb's suggestion endpoint is public and keyless, but unofficial (up to 8 results per query).
- Very new or niche titles may miss director/runtime/synopsis on Wikidata/Wikipedia — use **Add manually** or edit genres directly inside the drawer.
- **Scene Detective limits** — LLM scene matching works best for popular films/shows with recognizable actors, costumes, subtitles, or spoken dialogue; obscure music-only clips fall back cleanly to Google Lens.
- **Android vs iOS Share Sheet** — Android Chrome/Edge registers ScreenShelf in the native Share Sheet after installing; iPhone users can add a 1-step Apple Shortcut opening `/?shared_url=[Shortcut Input]`.
- Watchlist data syncs automatically across devices once signed in; signed-out guests stay device-local with **Backup → Export / Import JSON**.

## License

[MIT](LICENSE) © 2026 MirMazhar
