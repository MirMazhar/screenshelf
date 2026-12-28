import { buildCanonicalYouTubeUrl, extractYouTubeId } from '../../shared/format.ts';
import { CANONICAL_GENRES, deriveMoods } from '../../shared/genres.ts';
import type { CanonicalGenre, MediaType, MovieDetails, MovieRecord } from '../../shared/types.ts';

export const MOVIES_STORAGE_KEY = 'screenshelf:v1:movies';
export const THEME_STORAGE_KEY = 'screenshelf:v1:theme';
const LEGACY_MOVIES_STORAGE_KEY = 'reelnote:v1:movies';
const LEGACY_THEME_STORAGE_KEY = 'reelnote:v1:theme';

export type ThemeMode = 'light' | 'dark';

const CANONICAL_GENRE_SET = new Set<string>(CANONICAL_GENRES);

export function createMovieId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

export function findDuplicate(
  movies: MovieRecord[],
  candidate: { imdbId?: string; title: string; year?: number | null }
): MovieRecord | undefined {
  const imdb = candidate.imdbId?.trim();
  if (imdb) {
    const byImdb = movies.find((m) => m.imdbId && m.imdbId === imdb);
    if (byImdb) return byImdb;
  }

  const normTitle = normalizeTitle(candidate.title);
  if (!normTitle) return undefined;

  return movies.find((m) => {
    if (normalizeTitle(m.title) !== normTitle) return false;
    if (candidate.year != null && m.year != null) {
      return m.year === candidate.year;
    }
    return candidate.year == null && m.year == null;
  });
}

export function loadMovies(): MovieRecord[] {
  try {
    const raw = localStorage.getItem(MOVIES_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return sanitizeMovieList(parsed).valid;
    }
    const legacy = localStorage.getItem(LEGACY_MOVIES_STORAGE_KEY);
    if (!legacy) return [];
    const parsedLegacy: unknown = JSON.parse(legacy);
    if (!Array.isArray(parsedLegacy)) return [];
    const migrated = sanitizeMovieList(parsedLegacy).valid;
    if (migrated.length > 0) {
      localStorage.setItem(MOVIES_STORAGE_KEY, JSON.stringify(migrated));
    }
    return migrated;
  } catch {
    return [];
  }
}

export function saveMovies(movies: MovieRecord[]): void {
  try {
    localStorage.setItem(MOVIES_STORAGE_KEY, JSON.stringify(movies));
  } catch {
    // Ignore storage quota errors cleanly here; caller can surface notice if needed.
  }
}

export function loadTheme(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
    const legacy = localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
    if (legacy === 'dark' || legacy === 'light') {
      localStorage.setItem(THEME_STORAGE_KEY, legacy);
      return legacy;
    }
    return 'light';
  } catch {
    return 'light';
  }
}

export function saveTheme(theme: ThemeMode): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore
  }
}

function sanitizeGenres(value: unknown): CanonicalGenre[] {
  if (!Array.isArray(value)) return ['Other'];
  const cleaned: CanonicalGenre[] = [];
  for (const item of value) {
    if (typeof item === 'string' && CANONICAL_GENRE_SET.has(item)) {
      const genre = item as CanonicalGenre;
      if (!cleaned.includes(genre)) cleaned.push(genre);
    }
  }
  return cleaned.length > 0 ? cleaned : ['Other'];
}

function sanitizeString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function sanitizeYear(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1888 && value <= 2100) {
    return value;
  }
  if (typeof value === 'string' && /^\d{4}$/.test(value.trim())) {
    const num = Number(value.trim());
    if (num >= 1888 && num <= 2100) return num;
  }
  return null;
}

function sanitizeRuntime(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 2000) {
    return Math.round(value);
  }
  return undefined;
}

const MAX_URL_LENGTH = 2000;

function sanitizeSafeUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return url.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizeIsoDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 64) return undefined;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return undefined;
  return new Date(parsed).toISOString();
}

function isSafeImportedWikiId(imdbRaw: string): boolean {
  if (!/^wiki:[A-Za-z0-9_%().'-]{1,180}$/.test(imdbRaw)) return false;
  try {
    const decoded = decodeURIComponent(imdbRaw.slice(5));
    if (!decoded.trim() || decoded.includes('..') || /[\\?#]/.test(decoded)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function sanitizeMediaType(value: unknown): MediaType | undefined {
  if (value === 'movie' || value === 'series') {
    return value;
  }
  return undefined;
}

function sanitizeTrailerUrl(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const videoId = extractYouTubeId(trimmed);
  return videoId ? buildCanonicalYouTubeUrl(videoId) : null;
}

function sanitizeSeasonCount(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 200) {
    return value;
  }
  return undefined;
}

function sanitizeMovieItem(raw: unknown): MovieRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const title = sanitizeString(obj.title, 200);
  if (!title) return null;

  const genres = sanitizeGenres(obj.genres);
  const moods = deriveMoods(genres);

  const imdbRaw = sanitizeString(obj.imdbId, 190);
  const imdbId =
    imdbRaw && (/^tt\d{5,10}$/.test(imdbRaw) || isSafeImportedWikiId(imdbRaw))
      ? imdbRaw
      : undefined;

  const cast = sanitizeString(obj.cast, 240);

  const addedAt = sanitizeIsoDate(obj.addedAt) ?? new Date().toISOString();

  const watched = Boolean(obj.watched);
  const watchedAt = watched ? (sanitizeIsoDate(obj.watchedAt) ?? new Date().toISOString()) : undefined;

  const record: MovieRecord = {
    id: sanitizeString(obj.id, 100) ?? createMovieId(),
    imdbId,
    title,
    year: sanitizeYear(obj.year),
    posterUrl: sanitizeSafeUrl(obj.posterUrl),
    synopsis: sanitizeString(obj.synopsis, 1200) ?? '',
    genres,
    moods,
    runtimeMinutes: sanitizeRuntime(obj.runtimeMinutes),
    director: sanitizeString(obj.director, 120),
    cast,
    sourceNote: sanitizeString(obj.sourceNote, 160),
    wikipediaUrl: sanitizeSafeUrl(obj.wikipediaUrl) ?? undefined,
    watched,
    addedAt,
    watchedAt,
  };

  const mediaType = sanitizeMediaType(obj.mediaType);
  if (mediaType !== undefined) {
    record.mediaType = mediaType;
  }
  const trailerUrl = sanitizeTrailerUrl(obj.trailerUrl);
  if (trailerUrl !== undefined) {
    record.trailerUrl = trailerUrl;
  }
  const seasonCount = sanitizeSeasonCount(obj.seasonCount);
  if (seasonCount !== undefined) {
    record.seasonCount = seasonCount;
  }

  return record;
}

export function mergeEnrichedMovie(existing: MovieRecord, details: MovieDetails): MovieRecord {
  const hasCustomGenres =
    existing.genres.length > 0 && !(existing.genres.length === 1 && existing.genres[0] === 'Other');
  const genres: CanonicalGenre[] = hasCustomGenres
    ? existing.genres
    : details.genres.length > 0
      ? details.genres
      : ['Other'];
  const moods = deriveMoods(genres);

  const incomingTrailer =
    details.trailerUrl !== undefined ? sanitizeTrailerUrl(details.trailerUrl) : undefined;
  const incomingSeasonCount = sanitizeSeasonCount(details.seasonCount);

  return {
    ...existing,
    imdbId: existing.imdbId || (details.imdbId ? details.imdbId : undefined),
    posterUrl: existing.posterUrl ?? details.posterUrl ?? null,
    synopsis: details.synopsis || existing.synopsis,
    genres,
    moods,
    runtimeMinutes: details.runtimeMinutes ?? existing.runtimeMinutes ?? null,
    director: details.director ?? existing.director ?? null,
    cast: existing.cast || details.cast || undefined,
    wikipediaUrl: existing.wikipediaUrl ?? details.wikipediaUrl ?? null,
    mediaType: details.mediaType ?? existing.mediaType ?? 'movie',
    trailerUrl: incomingTrailer ?? existing.trailerUrl ?? null,
    seasonCount: incomingSeasonCount ?? existing.seasonCount ?? null,
  };
}

function sanitizeMovieList(items: unknown[]): { valid: MovieRecord[]; skipped: number } {
  const valid: MovieRecord[] = [];
  let skipped = 0;

  for (const item of items) {
    const clean = sanitizeMovieItem(item);
    if (clean) {
      valid.push(clean);
    } else {
      skipped += 1;
    }
  }

  return { valid, skipped };
}

export function exportMoviesJson(movies: MovieRecord[]): void {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const payload = JSON.stringify(
    {
      app: 'ScreenShelf',
      version: 1,
      exportedAt: new Date().toISOString(),
      movies,
    },
    null,
    2
  );

  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `screenshelf-watchlist-${dateStamp}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function parseImportedMovies(jsonText: string): { valid: MovieRecord[]; skipped: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('This file is not valid JSON. Choose a ScreenShelf backup file.');
  }

  let list: unknown[];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const maybeMovies = (parsed as Record<string, unknown>).movies;
    if (Array.isArray(maybeMovies)) {
      list = maybeMovies;
    } else {
      throw new Error('Could not find a watchlist array in this backup file.');
    }
  } else {
    throw new Error('Could not find a watchlist array in this backup file.');
  }

  const { valid, skipped } = sanitizeMovieList(list);
  if (valid.length === 0) {
    throw new Error('No valid movies were found in this backup file.');
  }

  return { valid, skipped };
}

export function mergeMovies(
  existing: MovieRecord[],
  incoming: MovieRecord[]
): { merged: MovieRecord[]; addedCount: number } {
  const merged = [...existing];
  const seenIds = new Set(existing.map((m) => m.id));
  let addedCount = 0;

  for (const movie of incoming) {
    if (!findDuplicate(merged, movie)) {
      const safeId = seenIds.has(movie.id) ? createMovieId() : movie.id;
      seenIds.add(safeId);
      merged.push(safeId === movie.id ? movie : { ...movie, id: safeId });
      addedCount += 1;
    }
  }

  return { merged, addedCount };
}
