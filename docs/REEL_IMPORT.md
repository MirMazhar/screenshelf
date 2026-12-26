# Reel & Social Link Movie Importer — Architecture & Spec

## Overview
A 3-layer waterfall that turns Instagram Reels, YouTube Shorts, TikToks, pasted captions, or screenshots into verified **ScreenShelf** watchlist entries with minimal API cost and high reliability.

```text
Layer 0: D1 Reel Cache (url_key, 30-day TTL)          → 0 credits, instant
Layer 1: Supadata API (transcript + metadata caption) → 200 sync OR 202 async jobId polling
Layer 2: Cloudflare Workers AI (env.AI)               → Movie-context gate + title extractor
         ├─ Text:   @cf/meta/llama-3.3-70b-instruct-fp8-fast
         └─ Vision: @cf/meta/llama-3.2-11b-vision-instruct (screenshot fallback)
Resolve: Existing IMDb + Wikidata + Wikipedia pipeline (max 10 titles/import)
```

## API Endpoints (All Auth-Protected, `Cache-Control: no-store`, No Wildcard CORS)

| Method & Path | Input | Response |
| --- | --- | --- |
| `POST /api/import/reel` | `{ url: string }` | `200 ReelImportResult` (cache hit or sync transcript) or `202 ReelImportPending` (`{ status: 'pending', jobId, normalizedUrl, platform, caption? }`) |
| `GET /api/import/reel/jobs/:jobId?url=...&caption=...` | Query params | `202 ReelImportPending` while queued/active, `200 ReelImportResult` when done, `502 { error }` if failed |
| `POST /api/import/text` | `{ text: string, sourceUrl?: string }` | `200 ReelImportResult` |
| `POST /api/import/image` | `{ imagesBase64: string[], note?: string }` (1–2 shots) or `{ imageBase64: string, note?: string }` | `200 ReelImportResult` (`explicit` list or `scene-guess` matches) |

## D1 Tables (`migrations/0002_reel_import.sql`)
- `reel_cache`: caches normalized URL → movie extraction outcome (`is_movie_related`, `reason`, `movies_json`, `created_at`) for 30 days.
- `reel_import_usage`: tracks per-user daily non-cached import count (`LIMIT = 20 / day UTC`, returning `429` when exceeded).

## Security & Limits
- Strict `https:` hostname allowlist (Instagram, YouTube, TikTok, X/Twitter, Facebook); strips tracking params (`igsh`, `utm_*`, `fbclid`, `si`).
- Strict `jobId` format (`^[A-Za-z0-9_-]{8,128}$`).
- Text capped at `8,000` characters; up to `2` screenshots resized client-side (≤ 1280px for 1 shot, ≤ 1024px for 2 shots JPEG) and capped at `1.5 MB` decoded each server-side.
- Max `10` extracted titles resolved for `explicit` lists; max `5` ranked candidates for `scene-guess` (never auto-added client-side).
- Meta Llama 3.2 Vision one-time license agreement (`{ prompt: "agree" }`) handled automatically on first use.
