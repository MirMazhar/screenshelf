# ScreenShelf — Design & Architecture Doc

## Name & Concept
**ScreenShelf** — a calm, personal pocket shelf for capturing movie and series recommendations before they disappear in Instagram saves, enriched automatically from free APIs and browsable by genre or mood.

## Visual Direction (Anti-AI-Slop)
- **Palette — Warm Archival Paper (Default Light)**
  - Canvas: `#F6F4EF`
  - Surface / Card: `#FFFFFF`
  - Elevated / Hover: `#EFECE5`
  - Ink Primary: `#171614`
  - Ink Secondary: `#6E6A61`
  - Hairline Border: `#E3DFD7`
  - Accent (Cinema Ticket Vermilion): `#C4452B`
- **Palette — Warm Dark Theater (Toggle)**
  - Canvas: `#121110`
  - Surface / Card: `#1B1917`
  - Elevated / Hover: `#25221F`
  - Ink Primary: `#F2EFE9`
  - Ink Secondary: `#A39D91`
  - Hairline Border: `#2E2A26`
  - Accent: `#E06A4E`
- **Rules**: No decorative gradients, no neon glows, no glassmorphism blur cards, no dashboard stat bloat. Crisp 1px hairlines, 2:3 poster grid, generous whitespace, editorial typography (`Instrument Serif`, `DM Sans`, `JetBrains Mono` / `tabular-nums`).

## Free Keyless Data Pipeline (Cloudflare Worker `/api/*`)
1. **Search (`/api/search?q=...`)**
   - IMDb public suggestion endpoint (`v3.sg.media-imdb.com/suggestion/{first}/{q}.json`), prioritizing feature films (`movie`, `tvMovie`, `feature`).
   - Wikipedia `action=query&list=search` fallback if IMDb returns 0 hits.
2. **Enrichment (`/api/movie/:imdbId`)**
   - Wikidata SPARQL by `wdt:P345 "<imdbId>"` (strictly validated `^tt\d{5,10}$`) for genres (`P136`), runtime (`P2047`), director (`P57`), and English Wikipedia sitelink.
   - Wikipedia REST API summary for clean synopsis (2–3 sentences, max ~320 chars) and fallback poster.
   - Keyword scan fallback on Wikipedia lead sentence if Wikidata lacks genres.
   - Edge caching via `caches.default` with `ctx.waitUntil(...)`.

## Mood-to-Genre Map
| Mood | Cue | Mapped Genres |
| --- | --- | --- |
| `feel-good` | Light, warm & fun | Comedy, Family, Romance, Musical, Animation |
| `mind-bender` | Clever & twisted | Sci-Fi, Mystery, Thriller |
| `edge-of-seat` | Fast & tense | Action, Crime, Thriller, Horror, War |
| `deep-moving` | Story & heart | Drama, Biography, History, Documentary |
| `late-night` | Easy escape | Fantasy, Adventure, Animation, Sci-Fi, Romance |

## Data Model & Local Storage
- Stored locally under `screenshelf:v1:movies` (instant load, works offline, zero account friction) + `screenshelf:v1:theme`.
- Duplicate guard checks `imdbId` or normalized `title + year`.
- JSON export & validated merge import for backup/device transfer.
- Optional 1-line `sourceNote` (e.g., "Instagram reel", "Ali recommended").

## Installable & Auto-Updating PWA
- Hosted on Cloudflare Workers + Workers Static Assets (free tier).
- `vite-plugin-pwa` with `registerType: 'autoUpdate'`, `skipWaiting: true`, `clientsClaim: true`, plus `registration.update()` on `visibilitychange` and window focus.
- Android `share_target` maps shared text/title/URL directly into the search bar.
- Real PNG icons (`192`, `512`, `maskable-512`) and `favicon.svg`.

## Key Edge Cases
- Empty/whitespace queries, non-ASCII titles, and rapid typing race conditions (`AbortController`).
- Invalid IMDb IDs rejected before SPARQL interpolation.
- Broken/missing poster URLs fall back gracefully to typographic poster cards.
- Wikidata/Wikipedia timeouts fall back cleanly with partial data rather than failing the add.
- Malformed JSON imports rejected with clear inline message.
- Multiple genres per movie: displayed once under primary genre in `By Genre` view, matched by any genre when filtering.
- Duplicate saves prevented cleanly with inline indicator.
