import { YOUTUBE_ID_PATTERN, buildCanonicalYouTubeUrl } from '../shared/format';
import { normalizeGenres, trimSynopsis } from '../shared/genres';
import type { CanonicalGenre, MediaType, SearchCandidate } from '../shared/types';
import type { FetchLike } from './movieProvider';

export interface TmdbEnrichmentResult {
  title: string | null;
  year: number | null;
  posterUrl: string | null;
  synopsis: string;
  genres: CanonicalGenre[];
  runtimeMinutes: number | null;
  director: string | null;
  cast: string;
  mediaType: MediaType;
  trailerUrl: string | null;
  seasonCount: number | null;
}

export interface TmdbVideoItem {
  site?: string;
  key?: string;
  type?: string;
  official?: boolean;
  iso_639_1?: string;
}

interface TmdbGenreItem {
  name?: string;
}

interface TmdbCrewItem {
  job?: string;
  name?: string;
}

interface TmdbCastItem {
  name?: string;
}

interface TmdbCreatorItem {
  name?: string;
}

interface TmdbDetailsResponse {
  id?: number;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string;
  poster_path?: string | null;
  runtime?: number | null;
  episode_run_time?: number[];
  last_episode_to_air?: {
    runtime?: number | null;
  } | null;
  number_of_seasons?: number | null;
  genres?: TmdbGenreItem[];
  created_by?: TmdbCreatorItem[];
  videos?: {
    results?: TmdbVideoItem[];
  };
  credits?: {
    crew?: TmdbCrewItem[];
    cast?: TmdbCastItem[];
  };
}

interface TmdbFindResponse {
  movie_results?: Array<{ id?: number }>;
  tv_results?: Array<{ id?: number }>;
}

interface TmdbMultiResultItem {
  id?: number;
  media_type?: string;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  popularity?: number;
}

interface TmdbMultiSearchResponse {
  results?: TmdbMultiResultItem[];
}

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const TMDB_POSTER_BASE = 'https://image.tmdb.org/t/p/w500';
const TMDB_POSTER_PATH_PATTERN = /^\/[A-Za-z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/i;
const TMDB_REQUEST_TIMEOUT_MS = 8000;
const USER_AGENT = 'ScreenShelf/1.0 (https://github.com/MirMazhar/screenshelf; open-source-watchlist-pwa)';

function sanitizeYearFromDate(rawDate: string | undefined): number | null {
  if (!rawDate) {
    return null;
  }
  const match = rawDate.match(/^(\d{4})/);
  if (!match) {
    return null;
  }
  const year = Number.parseInt(match[1], 10);
  if (!Number.isInteger(year) || year < 1880 || year > 2100) {
    return null;
  }
  return year;
}

function sanitizePosterPath(posterPath: string | null | undefined): string | null {
  if (!posterPath || !TMDB_POSTER_PATH_PATTERN.test(posterPath)) {
    return null;
  }
  return `${TMDB_POSTER_BASE}${posterPath}`;
}

function normalizeTitleKey(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function sanitizePositiveInt(raw: unknown, max: number): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return null;
  }
  const rounded = Math.round(raw);
  if (rounded < 1 || rounded > max) {
    return null;
  }
  return rounded;
}

export function pickBestYouTubeTrailer(
  videos: readonly TmdbVideoItem[] | undefined
): string | null {
  if (!videos || videos.length === 0) {
    return null;
  }

  let bestScore = -1;
  let bestKey: string | null = null;

  for (const video of videos) {
    if (video.site !== 'YouTube') {
      continue;
    }
    const key = video.key?.trim() ?? '';
    if (!YOUTUBE_ID_PATTERN.test(key)) {
      continue;
    }
    if (video.type !== 'Trailer' && video.type !== 'Teaser') {
      continue;
    }

    let score = 0;
    if (video.type === 'Trailer') {
      score = video.official === true ? 100 : 70;
    } else {
      score = video.official === true ? 40 : 20;
    }
    if (!video.iso_639_1 || video.iso_639_1.toLowerCase() === 'en') {
      score += 10;
    }

    if (score > bestScore) {
      bestScore = score;
      bestKey = key;
    }
  }

  return bestKey ? buildCanonicalYouTubeUrl(bestKey) : null;
}

async function fetchTmdbJson<T>(
  path: string,
  queryParams: Record<string, string>,
  apiKey: string,
  fetchImpl: FetchLike
): Promise<T | null> {
  const key = apiKey.trim();
  if (!key) {
    return null;
  }

  const isBearer = key.startsWith('eyJ');
  const url = new URL(`${TMDB_BASE_URL}${path}`);
  for (const [param, value] of Object.entries(queryParams)) {
    url.searchParams.set(param, value);
  }
  if (!isBearer) {
    url.searchParams.set('api_key', key);
  }

  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
  };
  if (isBearer) {
    headers.Authorization = `Bearer ${key}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, TMDB_REQUEST_TIMEOUT_MS);

  try {
    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function parseTmdbDetails(
  details: TmdbDetailsResponse,
  isTv: boolean
): TmdbEnrichmentResult {
  const rawTitle = (isTv ? details.name : details.title)?.trim() ?? '';
  const rawDate = isTv ? details.first_air_date : details.release_date;
  const genreNames = (details.genres ?? [])
    .map((g) => g.name?.trim() ?? '')
    .filter(Boolean);
  const genres = normalizeGenres(genreNames);

  let runtimeMinutes: number | null = null;
  let seasonCount: number | null = null;
  let director: string | null = null;

  if (isTv) {
    const epTimes = details.episode_run_time ?? [];
    for (const candidate of epTimes) {
      const valid = sanitizePositiveInt(candidate, 600);
      if (valid !== null) {
        runtimeMinutes = valid;
        break;
      }
    }
    if (runtimeMinutes === null) {
      runtimeMinutes = sanitizePositiveInt(details.last_episode_to_air?.runtime, 600);
    }
    seasonCount = sanitizePositiveInt(details.number_of_seasons, 200);
    const creators = (details.created_by ?? [])
      .map((c) => c.name?.trim() ?? '')
      .filter(Boolean)
      .slice(0, 2);
    director = creators.length > 0 ? creators.join(', ') : null;
  } else {
    runtimeMinutes = sanitizePositiveInt(details.runtime, 1500);
    const directors = (details.credits?.crew ?? [])
      .filter((member) => member.job === 'Director')
      .map((member) => member.name?.trim() ?? '')
      .filter(Boolean)
      .slice(0, 2);
    director = directors.length > 0 ? directors.join(', ') : null;
  }

  const castList = (details.credits?.cast ?? [])
    .map((member) => member.name?.trim() ?? '')
    .filter(Boolean)
    .slice(0, 4);

  return {
    title: rawTitle || null,
    year: sanitizeYearFromDate(rawDate),
    posterUrl: sanitizePosterPath(details.poster_path),
    synopsis: trimSynopsis(details.overview ?? '', 280),
    genres,
    runtimeMinutes,
    director,
    cast: castList.join(', '),
    mediaType: isTv ? 'series' : 'movie',
    trailerUrl: pickBestYouTubeTrailer(details.videos?.results),
    seasonCount,
  };
}

async function fetchTmdbFullDetails(
  tmdbId: number,
  isTv: boolean,
  apiKey: string,
  fetchImpl: FetchLike
): Promise<TmdbEnrichmentResult | null> {
  const details = await fetchTmdbJson<TmdbDetailsResponse>(
    `/${isTv ? 'tv' : 'movie'}/${tmdbId}`,
    { append_to_response: 'videos,credits' },
    apiKey,
    fetchImpl
  );
  if (!details) {
    return null;
  }
  return parseTmdbDetails(details, isTv);
}

export async function fetchTmdbByImdbId(
  imdbId: string,
  apiKey: string,
  preferredKind?: SearchCandidate['kind'],
  fetchImpl: FetchLike = fetch
): Promise<TmdbEnrichmentResult | null> {
  const found = await fetchTmdbJson<TmdbFindResponse>(
    `/find/${encodeURIComponent(imdbId)}`,
    { external_source: 'imdb_id' },
    apiKey,
    fetchImpl
  );
  if (!found) {
    return null;
  }

  const movieId = found.movie_results?.[0]?.id;
  const tvId = found.tv_results?.[0]?.id;

  let targetId: number | undefined;
  let isTv = false;

  if (preferredKind === 'series') {
    if (typeof tvId === 'number' && Number.isInteger(tvId)) {
      targetId = tvId;
      isTv = true;
    } else if (typeof movieId === 'number' && Number.isInteger(movieId)) {
      targetId = movieId;
      isTv = false;
    }
  } else if (typeof movieId === 'number' && Number.isInteger(movieId)) {
    targetId = movieId;
    isTv = false;
  } else if (typeof tvId === 'number' && Number.isInteger(tvId)) {
    targetId = tvId;
    isTv = true;
  }

  if (targetId === undefined) {
    return null;
  }

  return fetchTmdbFullDetails(targetId, isTv, apiKey, fetchImpl);
}

export async function fetchTmdbByTitle(
  title: string,
  year: number | null,
  apiKey: string,
  preferredKind?: SearchCandidate['kind'],
  fetchImpl: FetchLike = fetch
): Promise<TmdbEnrichmentResult | null> {
  const cleanTitle = title.trim();
  if (!cleanTitle) {
    return null;
  }

  const data = await fetchTmdbJson<TmdbMultiSearchResponse>(
    '/search/multi',
    { query: cleanTitle, include_adult: 'false' },
    apiKey,
    fetchImpl
  );
  const candidates = (data?.results ?? []).filter(
    (item): item is TmdbMultiResultItem & { id: number; media_type: 'movie' | 'tv' } =>
      typeof item.id === 'number' &&
      Number.isInteger(item.id) &&
      (item.media_type === 'movie' || item.media_type === 'tv')
  );
  if (candidates.length === 0) {
    return null;
  }

  const targetKey = normalizeTitleKey(cleanTitle);
  let best = candidates[0];
  let bestScore = -1;

  for (const item of candidates) {
    const isTv = item.media_type === 'tv';
    const itemTitle = (isTv ? item.name : item.title) ?? '';
    const itemKey = normalizeTitleKey(itemTitle);
    const itemYear = sanitizeYearFromDate(isTv ? item.first_air_date : item.release_date);

    let score = 0;
    if (targetKey && itemKey === targetKey) {
      score += 50;
    } else if (targetKey && itemKey && (itemKey.includes(targetKey) || targetKey.includes(itemKey))) {
      score += 15;
    }

    if (year !== null && itemYear !== null) {
      const diff = Math.abs(year - itemYear);
      if (diff === 0) {
        score += 30;
      } else if (diff === 1) {
        score += 15;
      }
    }

    if (preferredKind === 'series' && isTv) {
      score += 10;
    } else if (preferredKind && preferredKind !== 'series' && !isTv) {
      score += 10;
    }

    const popularity = typeof item.popularity === 'number' && Number.isFinite(item.popularity)
      ? Math.min(item.popularity, 999) / 1000
      : 0;
    score += popularity;

    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return fetchTmdbFullDetails(best.id, best.media_type === 'tv', apiKey, fetchImpl);
}
