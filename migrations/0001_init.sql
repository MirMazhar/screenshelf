-- ScreenShelf D1 schema: users & per-user watchlists

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS movies (
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  imdb_id TEXT,
  title TEXT NOT NULL,
  year INTEGER,
  poster_url TEXT,
  synopsis TEXT NOT NULL DEFAULT '',
  genres_json TEXT NOT NULL,
  moods_json TEXT NOT NULL,
  runtime_minutes INTEGER,
  director TEXT,
  cast_text TEXT,
  source_note TEXT,
  wikipedia_url TEXT,
  watched INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL,
  watched_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_movies_user_added
  ON movies (user_id, added_at DESC);
