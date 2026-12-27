# Trailers, Spoiler-Free Synopsis, Movie/Series & Runtime — Design Spec

**Date:** 2026-12-27  
**Status:** Approved (Option 1)

## Intent & Why
ScreenShelf helps a user capture movie and series recommendations before they disappear. Right now, deciding *whether* to watch a saved title requires leaving the app: synopses come from Wikipedia's credit-heavy lead sentence, trailers are missing, Movie vs. Series is dropped on save, and runtime is hidden on shelf cards and frequently missing.

This change brings everything needed for a quick watch decision directly onto the shelf card and inside the details drawer — **zero AI usage**, no reel extraction calls.

## Goals, Non-Goals & Anti-Goals
**Goals**
- Show a clean, spoiler-free 2–3 line plot premise (`overview`) separate from Cast and Director/Creator.
- Automatically attach the best official YouTube trailer (click-to-play `youtube-nocookie.com` embed + "Open on YouTube" link, or a quiet YouTube search fallback when none exists).
- Clearly label every title as **Movie** or **Series** in search results, shelf cards, details drawer, and manual add.
- Format runtime consistently with spaces everywhere (`1 h 30 m`, `2 h 8 m`, `2 h`, `45 m`). Show series season count and episode runtime (`5 seasons · 47 m/ep` in details; `5 seasons` on compact cards).
- Backfill **already-saved** movies and series automatically when opened, plus a one-click header menu action ("Update movie details") and per-movie Refresh button in the details drawer.

**Non-Goals**
- Replacing IMDb suggestion search (keeps keyless search speed and resilience).
- Fetching full episode lists, user reviews, or watch-provider availability.
- Modifying or invoking the reel extraction / Workers AI pipeline.

**Anti-Goals**
- Never leak `TMDB_API` / `TMDB_API_KEY` into client code, logs, error messages, or cache keys.
- Never auto-play trailer audio/video when opening the details drawer.
- Never overwrite a user's `watched` state, `watchedAt`, `addedAt`, `sourceNote`, or custom genres during backfill.

## Constraints
- **Zero AI usage:** Do not call or test `/api/import/*`, `reelImporter` AI/Supadata flows, or Workers AI.
- **Visual direction:** Match [docs/DESIGN.md](../../DESIGN.md) (Warm Archival Paper light / Warm Dark Theater dark, 1px hairlines, crisp editorial typography, no neon glows/gradients/glassmorphism).
- **Backward compatibility:** Existing `localStorage` records, JSON backups, and D1 rows (where `media_type`, `trailer_url`, `season_count` are absent/`NULL`) must load cleanly and be detected as eligible for backfill.
- **Strict URL validation:** Only canonical `https://www.youtube.com/watch?v=<11-char-id>` URLs are accepted and persisted for `trailerUrl`.

## Approaches Considered

| Approach | Summary | Tradeoff | Decision |
| --- | --- | --- | --- |
| **1. TMDB-First Enrichment + Stored Metadata + Backfill** | Keep fast IMDb search; enrich via TMDB first (overview, YouTube trailer, Movie/Series, seasons, runtime) with Wikidata/Wikipedia fallback. Persist new fields in localStorage & D1. Auto-fill on open + bulk refresh. | Requires one small D1 migration (`0003_movie_metadata.sql`). Fast cards, works offline, covers legacy items. | **Chosen** |
| 2. Live-Fetch Only | Fetch TMDB details only when opening the details drawer; no DB/storage changes. | Zero migration, but shelf cards cannot display Movie/Series or runtime until opened, and offline loses new fields. | Rejected |
| 3. Replace Search with TMDB Too | Swap IMDb search for TMDB multi-search everywhere. | Larger rewrite; loses keyless search resilience if TMDB is rate-limited or unconfigured. | Rejected |

## Architecture & Data Model

### Shared Types (`shared/types.ts`)
- `MediaType = 'movie' | 'series'`
- Optional fields added to `MovieDetails` and `MovieRecord`:
  - `mediaType?: MediaType` (`undefined` signals legacy pre-update record needing backfill)
  - `trailerUrl?: string | null` (canonical YouTube watch URL or `null` when confirmed absent)
  - `seasonCount?: number | null` (positive integer for series, `null` otherwise)

### Shared Formatting & YouTube Helpers (`shared/format.ts`)
- `formatRuntime(minutes)`: `90` -> `1 h 30 m`, `128` -> `2 h 8 m`, `120` -> `2 h`, `45` -> `45 m`, invalid/non-positive -> `null`.
- `formatSeasonCount(count)`: `1 season` / `5 seasons`.
- `formatDurationSummary(input, 'card' | 'detail')`: series returns `5 seasons` (`card`) or `5 seasons · 47 m/ep` (`detail`); movies return formatted runtime.
- Strict YouTube ID extraction (`^[A-Za-z0-9_-]{11}$`) and URL builders for canonical watch URL, `hqdefault.jpg` thumbnail, `youtube-nocookie.com/embed/...` player, and trailer search fallback.

### Worker TMDB Pipeline (`worker/tmdbProvider.ts`, `worker/movieProvider.ts`, `worker/index.ts`)
- Secret binding: `TMDB_API` (with `TMDB_API_KEY` alias). Supports both TMDB v3 32-char API key (`?api_key=...`) and TMDB v4 JWT Bearer token (`Authorization: Bearer ...`).
- `GET /api/movie/:imdbId`:
  - For `tt*` IDs with `TMDB_API` configured: calls `/3/find/{imdbId}?external_source=imdb_id`, then `/3/{movie|tv}/{id}?append_to_response=videos,credits`. Uses `overview` trimmed to 2–3 sentences (~280 chars), ranks YouTube trailers (`Official Trailer > Trailer > Teaser`, preferring English), extracts genres, runtime/episode runtime, season count, director/creators, top 4 cast, and `w500` poster. Falls back to existing Wikidata + Wikipedia path on error or miss.
  - For `wiki:` IDs: keeps Wikipedia summary fetch and best-effort upgrades from TMDB `/3/search/multi`.
  - Supports `?kind=...` and `?refresh=1` (bypasses edge cache).
- `GET /api/movie/lookup`:
  - Title + optional year/kind lookup for manually added movies lacking an `imdbId`. Uses TMDB `/3/search/multi`, falling back to `searchMovies` + `fetchMovieDetails`.

### Persistence (`migrations/0003_movie_metadata.sql`, `worker/watchlistRepo.ts`, `src/lib/storage.ts`)
- Adds nullable columns `media_type TEXT`, `trailer_url TEXT`, `season_count INTEGER` to `movies`.
- Both server repo and client storage sanitize `mediaType`, canonical YouTube `trailerUrl`, and integer `seasonCount` (1–200), preserving `undefined` for legacy rows so backfill triggers correctly.

## UI Layout
- **Search dropdown:** Crisp `Movie` / `Series` pill beside year and cast.
- **Shelf card:** Top-left `Movie` / `Series` poster badge; subtle bottom-left play icon when a trailer is attached; metadata line shows `2010 · 2 h 28 m · Sci-Fi` (or `2008 · 5 seasons · Crime`).
- **Details drawer:** Header title adapts (`Movie details` / `Series details`) with a Refresh button next to Close. Hero shows `[Movie]`/`[Series] · year · formatted duration` and `Directed by` / `Created by`. Below hero: spoiler-free **Synopsis** (2–3 lines) and **Trailer** (16:9 click-to-play thumbnail + "Open on YouTube" link, or "Search trailer on YouTube" fallback).
- **Manual add modal:** Type selector (`Movie` | `Series`) and optional runtime (`Runtime (min)` / `Episode (min)`).
- **Header menu:** "Update movie details (N)" when legacy items exist, otherwise "Refresh all details".

## Backfill Strategy for Already-Saved Titles
1. **Auto-fill on open:** Opening any item with `mediaType === undefined` triggers one quiet enrichment request (guarded by a per-session attempted `Set` to prevent loops on unmatched titles).
2. **Bulk update:** Header menu runs enrichment with concurrency 3 across legacy items (or all items on explicit refresh).
3. **Cloud persistence:** Always uses `upsertCloudMovieApi` (PUT), never `mergeCloudMoviesApi` (which skips existing duplicates by design).

## Deployment Notes (Manual Post-Implementation)
- Local dev mirrors `TMDB_API` from `.env` into gitignored `.dev.vars` and applies `npx wrangler d1 migrations apply screenshelf-db --local`.
- Production deploy requires running once:
  1. `npx wrangler d1 migrations apply screenshelf-db --remote`
  2. `npx wrangler secret put TMDB_API`
