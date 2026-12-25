-- ScreenShelf D1 migration: shared reel extraction cache & per-user daily import quota

CREATE TABLE IF NOT EXISTS reel_cache (
  url_key TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  is_movie_related INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  movies_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reel_import_usage (
  user_id TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day_utc),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
