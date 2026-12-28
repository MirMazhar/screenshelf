import { buildCanonicalYouTubeUrl, extractYouTubeId } from '../shared/format';
import { CANONICAL_GENRES, deriveMoods, isValidImdbId } from '../shared/genres';
import type { CanonicalGenre, MediaType, MovieRecord } from '../shared/types';
import { isValidWikiId } from './movieProvider';

export const MAX_MERGE_MOVIES = 500;
const MERGE_BATCH_SIZE = 50;
const MAX_ID_LENGTH = 100;
const MAX_TITLE_LENGTH = 200;
const MAX_URL_LENGTH = 2000;
const MAX_DIRECTOR_LENGTH = 120;
const MAX_CAST_LENGTH = 240;
const MAX_SOURCE_NOTE_LENGTH = 160;
const MAX_SYNOPSIS_LENGTH = 1200;
const MAX_GENRES = 4;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,100}$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

const CANONICAL_GENRE_SET = new Set<string>(CANONICAL_GENRES);

interface MovieRow {
  id: string;
  imdb_id: string | null;
  title: string;
  year: number | null;
  poster_url: string | null;
  synopsis: string;
  genres_json: string;
  moods_json: string;
  runtime_minutes: number | null;
  director: string | null;
  cast_text: string | null;
  source_note: string | null;
  wikipedia_url: string | null;
  media_type: string | null;
  trailer_url: string | null;
  season_count: number | null;
  watched: number;
  added_at: string;
  watched_at: string | null;
}

export function isValidMovieId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= MAX_ID_LENGTH && SAFE_ID_PATTERN.test(id);
}

function sanitizeSafeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

function sanitizeImdbOrWikiId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (isValidImdbId(trimmed) || isValidWikiId(trimmed)) {
    return trimmed;
  }
  return undefined;
}

function sanitizeYear(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    return null;
  }
  return raw >= 1880 && raw <= 2100 ? raw : null;
}

function sanitizeRuntime(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    return null;
  }
  return raw >= 1 && raw <= 2000 ? raw : null;
}

function sanitizeMediaType(raw: unknown): MediaType | undefined {
  if (raw === 'movie' || raw === 'series') {
    return raw;
  }
  return undefined;
}

function sanitizeTrailerUrl(raw: unknown): string | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const videoId = extractYouTubeId(trimmed);
  return videoId ? buildCanonicalYouTubeUrl(videoId) : null;
}

function sanitizeSeasonCount(raw: unknown): number | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    return null;
  }
  return raw >= 1 && raw <= 200 ? raw : null;
}

function sanitizeOptionalString(raw: unknown, maxLength: number): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim().slice(0, maxLength);
  return trimmed ? trimmed : undefined;
}

function sanitizeIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 64) {
    return null;
  }
  const trimmed = raw.trim();
  if (!ISO_DATE_PATTERN.test(trimmed)) {
    return null;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) {
    return null;
  }
  return new Date(timestamp).toISOString();
}

function sanitizeGenres(raw: unknown): CanonicalGenre[] {
  if (!Array.isArray(raw)) {
    return ['Other'];
  }
  const result: CanonicalGenre[] = [];
  const seen = new Set<CanonicalGenre>();
  for (const item of raw) {
    if (typeof item !== 'string' || !CANONICAL_GENRE_SET.has(item)) {
      continue;
    }
    const genre = item as CanonicalGenre;
    if (seen.has(genre)) {
      continue;
    }
    seen.add(genre);
    result.push(genre);
    if (result.length >= MAX_GENRES) {
      break;
    }
  }
  if (result.length > 1) {
    const filtered = result.filter((genre) => genre !== 'Other');
    if (filtered.length > 0) {
      return filtered;
    }
  }
  return result.length > 0 ? result : ['Other'];
}

function parseGenresJson(raw: string): CanonicalGenre[] {
  try {
    return sanitizeGenres(JSON.parse(raw) as unknown);
  } catch {
    return ['Other'];
  }
}

export function sanitizeIncomingMovie(raw: unknown): MovieRecord | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const input = raw as Record<string, unknown>;

  if (typeof input.title !== 'string') {
    return null;
  }
  const title = input.title.trim().slice(0, MAX_TITLE_LENGTH);
  if (!title) {
    return null;
  }

  const rawId = typeof input.id === 'string' ? input.id.trim() : '';
  const id = isValidMovieId(rawId) ? rawId : crypto.randomUUID();
  const imdbId = sanitizeImdbOrWikiId(input.imdbId);
  const year = sanitizeYear(input.year);
  const posterUrl = sanitizeSafeUrl(input.posterUrl);
  const synopsis = typeof input.synopsis === 'string' ? input.synopsis.trim().slice(0, MAX_SYNOPSIS_LENGTH) : '';
  const genres = sanitizeGenres(input.genres);
  const moods = deriveMoods(genres);
  const runtimeMinutes = sanitizeRuntime(input.runtimeMinutes);
  const director = sanitizeOptionalString(input.director, MAX_DIRECTOR_LENGTH) ?? null;
  const cast = sanitizeOptionalString(input.cast, MAX_CAST_LENGTH);
  const sourceNote = sanitizeOptionalString(input.sourceNote, MAX_SOURCE_NOTE_LENGTH);
  const wikipediaUrl = sanitizeSafeUrl(input.wikipediaUrl);
  const mediaType = sanitizeMediaType(input.mediaType);
  const trailerUrl = sanitizeTrailerUrl(input.trailerUrl);
  const seasonCount = sanitizeSeasonCount(input.seasonCount);
  const watched = input.watched === true;
  const addedAt = sanitizeIsoDate(input.addedAt) ?? new Date().toISOString();
  const watchedAt = watched ? sanitizeIsoDate(input.watchedAt) ?? undefined : undefined;

  const record: MovieRecord = {
    id,
    title,
    year,
    posterUrl,
    synopsis,
    genres,
    moods,
    runtimeMinutes,
    director,
    wikipediaUrl,
    watched,
    addedAt,
  };

  if (imdbId !== undefined) {
    record.imdbId = imdbId;
  }
  if (cast !== undefined) {
    record.cast = cast;
  }
  if (sourceNote !== undefined) {
    record.sourceNote = sourceNote;
  }
  if (mediaType !== undefined) {
    record.mediaType = mediaType;
  }
  if (trailerUrl !== undefined) {
    record.trailerUrl = trailerUrl;
  }
  if (seasonCount !== undefined) {
    record.seasonCount = seasonCount;
  }
  if (watchedAt !== undefined) {
    record.watchedAt = watchedAt;
  }

  return record;
}

function mapRowToMovie(row: MovieRow): MovieRecord {
  const genres = parseGenresJson(row.genres_json);
  const moods = deriveMoods(genres);
  const record: MovieRecord = {
    id: row.id,
    title: row.title,
    year: row.year ?? null,
    posterUrl: row.poster_url ?? null,
    synopsis: row.synopsis ?? '',
    genres,
    moods,
    runtimeMinutes: row.runtime_minutes ?? null,
    director: row.director ?? null,
    wikipediaUrl: row.wikipedia_url ?? null,
    watched: row.watched === 1,
    addedAt: row.added_at,
  };

  if (row.imdb_id) {
    record.imdbId = row.imdb_id;
  }
  if (row.cast_text) {
    record.cast = row.cast_text;
  }
  if (row.source_note) {
    record.sourceNote = row.source_note;
  }
  const mediaType = sanitizeMediaType(row.media_type);
  if (mediaType !== undefined) {
    record.mediaType = mediaType;
  }
  if (row.trailer_url !== null && row.trailer_url !== undefined) {
    const safeTrailer = sanitizeTrailerUrl(row.trailer_url);
    record.trailerUrl = safeTrailer ?? null;
  }
  if (row.season_count !== null && row.season_count !== undefined) {
    record.seasonCount = sanitizeSeasonCount(row.season_count) ?? null;
  }
  if (row.watched_at) {
    record.watchedAt = row.watched_at;
  }

  return record;
}

const UPSERT_MOVIE_SQL = `
  INSERT INTO movies (
    id, user_id, imdb_id, title, year, poster_url, synopsis,
    genres_json, moods_json, runtime_minutes, director, cast_text,
    source_note, wikipedia_url, media_type, trailer_url, season_count,
    watched, added_at, watched_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (user_id, id) DO UPDATE SET
    imdb_id = excluded.imdb_id,
    title = excluded.title,
    year = excluded.year,
    poster_url = excluded.poster_url,
    synopsis = excluded.synopsis,
    genres_json = excluded.genres_json,
    moods_json = excluded.moods_json,
    runtime_minutes = excluded.runtime_minutes,
    director = excluded.director,
    cast_text = excluded.cast_text,
    source_note = excluded.source_note,
    wikipedia_url = excluded.wikipedia_url,
    media_type = excluded.media_type,
    trailer_url = excluded.trailer_url,
    season_count = excluded.season_count,
    watched = excluded.watched,
    added_at = excluded.added_at,
    watched_at = excluded.watched_at,
    updated_at = excluded.updated_at
`;

function bindUpsertStatement(
  db: D1Database,
  userId: string,
  movie: MovieRecord,
  updatedAt: string
): D1PreparedStatement {
  return db
    .prepare(UPSERT_MOVIE_SQL)
    .bind(
      movie.id,
      userId,
      movie.imdbId ?? null,
      movie.title,
      movie.year ?? null,
      movie.posterUrl ?? null,
      movie.synopsis,
      JSON.stringify(movie.genres),
      JSON.stringify(movie.moods),
      movie.runtimeMinutes ?? null,
      movie.director ?? null,
      movie.cast ?? null,
      movie.sourceNote ?? null,
      movie.wikipediaUrl ?? null,
      movie.mediaType ?? null,
      movie.trailerUrl ?? null,
      movie.seasonCount ?? null,
      movie.watched ? 1 : 0,
      movie.addedAt,
      movie.watchedAt ?? null,
      updatedAt
    );
}

function buildTitleYearKey(title: string, year: number | null): string | null {
  const normalizedTitle = title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (!normalizedTitle) {
    return null;
  }
  return `${normalizedTitle}|${year ?? ''}`;
}

export async function listUserMovies(db: D1Database, userId: string): Promise<MovieRecord[]> {
  const result = await db
    .prepare(
      `SELECT
        id, imdb_id, title, year, poster_url, synopsis,
        genres_json, moods_json, runtime_minutes, director, cast_text,
        source_note, wikipedia_url, media_type, trailer_url, season_count,
        watched, added_at, watched_at
      FROM movies
      WHERE user_id = ?
      ORDER BY added_at DESC`
    )
    .bind(userId)
    .all<MovieRow>();

  return (result.results ?? []).map(mapRowToMovie);
}

export async function upsertUserMovie(
  db: D1Database,
  userId: string,
  movie: MovieRecord
): Promise<MovieRecord> {
  const updatedAt = new Date().toISOString();
  await bindUpsertStatement(db, userId, movie, updatedAt).run();
  return movie;
}

export async function deleteUserMovie(
  db: D1Database,
  userId: string,
  movieId: string
): Promise<void> {
  await db
    .prepare('DELETE FROM movies WHERE user_id = ? AND id = ?')
    .bind(userId, movieId)
    .run();
}

export async function mergeUserMovies(
  db: D1Database,
  userId: string,
  incoming: MovieRecord[]
): Promise<{ movies: MovieRecord[]; addedCount: number }> {
  const capped = incoming.slice(0, MAX_MERGE_MOVIES);
  const existing = await listUserMovies(db, userId);

  const existingIds = new Set<string>();
  const existingImdbIds = new Set<string>();
  const existingTitleKeys = new Set<string>();

  for (const movie of existing) {
    existingIds.add(movie.id);
    if (movie.imdbId) {
      existingImdbIds.add(movie.imdbId.toLowerCase());
    }
    const titleKey = buildTitleYearKey(movie.title, movie.year);
    if (titleKey) {
      existingTitleKeys.add(titleKey);
    }
  }

  const toInsert: MovieRecord[] = [];
  for (const candidate of capped) {
    const imdbKey = candidate.imdbId?.toLowerCase();
    if (imdbKey && existingImdbIds.has(imdbKey)) {
      continue;
    }
    const titleKey = buildTitleYearKey(candidate.title, candidate.year);
    if (titleKey && existingTitleKeys.has(titleKey)) {
      continue;
    }

    let uniqueId = candidate.id;
    while (existingIds.has(uniqueId)) {
      uniqueId = crypto.randomUUID();
    }

    const record: MovieRecord = uniqueId === candidate.id ? candidate : { ...candidate, id: uniqueId };
    existingIds.add(record.id);
    if (imdbKey) {
      existingImdbIds.add(imdbKey);
    }
    if (titleKey) {
      existingTitleKeys.add(titleKey);
    }
    toInsert.push(record);
  }

  if (toInsert.length > 0) {
    const updatedAt = new Date().toISOString();
    for (let i = 0; i < toInsert.length; i += MERGE_BATCH_SIZE) {
      const chunk = toInsert.slice(i, i + MERGE_BATCH_SIZE);
      const statements = chunk.map((movie) => bindUpsertStatement(db, userId, movie, updatedAt));
      await db.batch(statements);
    }
  }

  const movies = await listUserMovies(db, userId);
  return {
    movies,
    addedCount: toInsert.length,
  };
}
