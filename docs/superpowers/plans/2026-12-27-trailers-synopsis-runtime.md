# Trailers, Spoiler-Free Synopsis, Movie/Series & Runtime Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add TMDB-first spoiler-free synopses, automatic official YouTube trailers, explicit Movie/Series labels, formatted runtimes (`1 h 30 m`), and backfill for already-saved titles without any AI usage.

**Architecture:** Keep keyless IMDb suggestion search; enrich metadata through a new `worker/tmdbProvider.ts` (TMDB v3/v4) with existing Wikidata/Wikipedia fallback. Persist `mediaType`, `trailerUrl`, and `seasonCount` across `localStorage`, JSON export/import, and D1 (`migrations/0003_movie_metadata.sql`), and expose `/api/movie/lookup` for manual entries lacking an IMDb ID.

**Tech Stack:** TypeScript, React 19, Hono, Cloudflare Workers + D1, TMDB API (v3/v4), Vitest.

**Spec:** [docs/superpowers/specs/2026-12-27-trailers-synopsis-runtime-design.md](../specs/2026-12-27-trailers-synopsis-runtime-design.md)

## Global Constraints
- **NEVER call or test `/api/import/*`, `reelImporter` AI/Supadata flows, or Workers AI.** Zero AI usage.
- **NEVER print, log, or commit the value of `TMDB_API` / `TMDB_API_KEY`.** Never include the API key in cache keys, URLs returned to clients, or error logs.
- **Visual direction:** Warm Archival Paper (light) & Warm Dark Theater (dark), 1px hairlines, editorial typography, zero neon glows/gradients/glassmorphism.
- **Runtime formatting:** Always display spaces: `1 h 30 m`, `2 h 8 m`, `2 h`, `45 m`. Series display `5 seasons · 47 m/ep` in details and `5 seasons` on compact cards.
- **Backward compatibility:** Existing `localStorage` entries, JSON backups, D1 rows, and existing unit tests must keep passing.
- **Knowledge graph:** Run `graphify update .` after all code edits complete.

## Review Focus
- Legacy records missing `mediaType` causing infinite auto-enrichment loops if TMDB returns no match -> pinned by per-session `autoEnrichAttemptedRef` guard and preserving `mediaType: undefined` on un-enriched legacy rows.
- TMDB title with no trailer returning `null` (not throwing or rendering a broken iframe) -> pinned in `tmdbProvider.test.ts` and quiet YouTube search fallback in `MovieDetailModal`.
- Switching movies while a YouTube trailer iframe is playing -> `playingTrailer` resets to `false` on `movie?.id` change so audio stops immediately.
- TMDB rate-limit or timeout degrading cleanly to Wikidata/Wikipedia without failing the add -> pinned in `movieProvider.test.ts`.
- Manually added titles without `imdbId` backfilling via `GET /api/movie/lookup` and persisting via `PUT /api/watchlist/movies/:id` (not `mergeCloudMoviesApi`) -> pinned in `movieProvider.test.ts` and `App.tsx`.

---

### Task 1: Shared Types & Formatting/YouTube Helpers

**Files:**
- Modify: `shared/types.ts`
- Create: `shared/format.ts`
- Test: `shared/__tests__/format.test.ts`

- [ ] **Step 1:** Export `MediaType = 'movie' | 'series'` and add optional `mediaType`, `trailerUrl`, `seasonCount` to `MovieDetails` and `MovieRecord` in `shared/types.ts`.
- [ ] **Step 2:** Write failing tests in `shared/__tests__/format.test.ts` for `formatRuntime`, `formatSeasonCount`, `formatDurationSummary`, `extractYouTubeId`, `buildCanonicalYouTubeUrl`, `buildYouTubeThumbnailUrl`, `buildYouTubeEmbedUrl`, `buildYouTubeTrailerSearchUrl`, and `mapSearchKindToMediaType`.
- [ ] **Step 3:** Run `npx vitest run shared/__tests__/format.test.ts` (expect fail).
- [ ] **Step 4:** Implement `shared/format.ts`.
- [ ] **Step 5:** Run `npx vitest run shared/__tests__/format.test.ts` (expect pass) and commit.

### Task 2: TMDB Provider, Movie Provider Integration & Worker Routes

**Files:**
- Create: `worker/tmdbProvider.ts`
- Modify: `worker/movieProvider.ts`
- Modify: `worker/index.ts`
- Modify: `worker/reelImporter.ts` (pass `kind: best.kind` only; do not invoke AI)
- Test: `worker/__tests__/tmdbProvider.test.ts`, `worker/__tests__/movieProvider.test.ts`

- [ ] **Step 1:** Write failing tests in `worker/__tests__/tmdbProvider.test.ts` covering v3/v4 auth, movie `/find` + trailer ranking, TV `/find` + seasons/episode runtime/creators, missing trailer returning `null`, `/search/multi` lookup, and invalid YouTube key rejection.
- [ ] **Step 2:** Implement `worker/tmdbProvider.ts` with `pickBestYouTubeTrailer`, `fetchTmdbByImdbId`, and `fetchTmdbByTitle`.
- [ ] **Step 3:** Update `worker/movieProvider.ts` (TMDB-first for `tt*`, best-effort TMDB upgrade for `wiki:`, fallback to Wikidata/Wikipedia with `inferMediaTypeFromText`, plus `lookupMovieDetailsByTitle`) and `worker/index.ts` (`TMDB_API`/`TMDB_API_KEY` bindings, `GET /api/movie/lookup`, `?kind`/`?refresh=1`). Pass `kind: best.kind` in `worker/reelImporter.ts`.
- [ ] **Step 4:** Update `worker/__tests__/movieProvider.test.ts` with new fields + TMDB-first, fallback, and `/api/movie/lookup` tests.
- [ ] **Step 5:** Run `npx vitest run worker/__tests__/tmdbProvider.test.ts worker/__tests__/movieProvider.test.ts` (expect pass) and commit.

### Task 3: D1 Migration, Watchlist Repo & Local Storage Persistence

**Files:**
- Create: `migrations/0003_movie_metadata.sql`
- Modify: `worker/watchlistRepo.ts`
- Modify: `src/lib/storage.ts`
- Test: `worker/__tests__/auth.test.ts`, `src/lib/__tests__/storage.test.ts`

- [ ] **Step 1:** Create `migrations/0003_movie_metadata.sql` and apply locally with `npx wrangler d1 migrations apply screenshelf-db --local`.
- [ ] **Step 2:** Update `worker/watchlistRepo.ts` to sanitize and persist `media_type`, `trailer_url`, `season_count` (preserving `undefined` for legacy `NULL` `media_type`).
- [ ] **Step 3:** Update `worker/__tests__/auth.test.ts` mock D1 + round-trip & malicious URL rejection test.
- [ ] **Step 4:** Update `src/lib/storage.ts` (`sanitizeMovieItem` + `mergeEnrichedMovie`) and write `src/lib/__tests__/storage.test.ts`.
- [ ] **Step 5:** Run `npx vitest run` (expect all pass) and commit.

### Task 4: Client API Helper & UI Components + Styles

**Files:**
- Modify: `src/lib/api.ts`
- Modify: `src/components/MovieCard.tsx`
- Modify: `src/components/QuickAddBar.tsx`
- Modify: `src/components/MovieDetailModal.tsx`
- Modify: `src/components/ManualAddModal.tsx`
- Modify: `src/components/Header.tsx`
- Modify: `src/App.tsx`
- Modify: `src/styles/app.css`

- [ ] **Step 1:** Update `fetchMovieDetailsApi` (`kind`, `v=2`) and add `enrichSavedMovieApi` in `src/lib/api.ts`.
- [ ] **Step 2:** Update `MovieCard.tsx`, `QuickAddBar.tsx`, `MovieDetailModal.tsx` (inline click-to-play trailer, refresh button, spoiler-free synopsis, Movie/Series pill, formatted runtime), `ManualAddModal.tsx` (Type + Runtime inputs), `Header.tsx` (bulk Update/Refresh menu item), `App.tsx` (auto-enrich on open, concurrency-3 bulk backfill via `upsertCloudMovieApi`), and `src/styles/app.css`.
- [ ] **Step 3:** Run `npm test && npm run build` (expect pass) and commit.

### Task 5: Live API Verification, Code Review & Graphify Refresh

- [ ] **Step 1:** Verify live local Worker responses (NO `/api/import/*`, NO AI calls) for Inception (`tt1375666`), Breaking Bad (`tt0903747`), and manual lookup (`Past Lives`, 2023). Stop dev server afterwards.
- [ ] **Step 2:** Review diff for secret leaks, YouTube URL validation, mid-flight race conditions, and CSS theme contrast. Fix any findings and re-run `npm test && npm run build`.
- [ ] **Step 3:** Run `graphify update .`.
