import {
  deriveMoods,
  extractGenresFromText,
  isValidImdbId,
  normalizeGenres,
  resizeImdbPoster,
  trimSynopsis,
} from '../shared/genres';
import type { CanonicalGenre, MediaType, MovieDetails, SearchCandidate } from '../shared/types';
import { fetchTmdbByImdbId, fetchTmdbByTitle } from './tmdbProvider';

export type FetchLike = typeof fetch;

export class ValidationError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class UpstreamError extends Error {
  readonly status = 502;

  constructor(message: string) {
    super(message);
    this.name = 'UpstreamError';
  }
}

export interface MovieDetailsParams {
  imdbId: string;
  title?: string;
  year?: number | null;
  posterUrl?: string | null;
  cast?: string;
  kind?: SearchCandidate['kind'];
  tmdbApiKey?: string;
}

function inferMediaTypeFromText(text: string, kind?: SearchCandidate['kind']): MediaType {
  if (kind === 'series') {
    return 'series';
  }
  if (/\b(?:television|tv|web|anime|limited)\s+(?:mini)?series\b/i.test(text)) {
    return 'series';
  }
  return 'movie';
}

const USER_AGENT = 'ScreenShelf/1.0 (https://github.com/MirMazhar/screenshelf; open-source-watchlist-pwa)';
const REQUEST_TIMEOUT_MS = 8000;
const MAX_SEARCH_RESULTS = 8;
const MAX_WIKI_SLUG_LENGTH = 150;

const EXCLUDED_IMDB_QIDS = new Set([
  'videoGame',
  'podcastSeries',
  'podcastEpisode',
  'musicVideo',
  'video',
]);

interface ImdbSuggestionItem {
  id?: string;
  l?: string;
  y?: number;
  q?: string;
  qid?: string;
  s?: string;
  i?: {
    imageUrl?: string;
  };
}

interface ImdbSuggestionResponse {
  d?: ImdbSuggestionItem[];
}

interface WikiSearchHit {
  title?: string;
  snippet?: string;
}

interface WikiSearchResponse {
  query?: {
    search?: WikiSearchHit[];
  };
}

interface WikidataBindingValue {
  value?: string;
}

interface WikidataBinding {
  filmLabel?: WikidataBindingValue;
  duration?: WikidataBindingValue;
  genres?: WikidataBindingValue;
  directors?: WikidataBindingValue;
  article?: WikidataBindingValue;
}

interface WikidataSparqlResponse {
  results?: {
    bindings?: WikidataBinding[];
  };
}

interface WikiSummaryResponse {
  title?: string;
  extract?: string;
  thumbnail?: {
    source?: string;
  };
  originalimage?: {
    source?: string;
  };
  content_urls?: {
    desktop?: {
      page?: string;
    };
  };
}

async function fetchJson<T>(
  url: string,
  fetchImpl: FetchLike,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new UpstreamError(`Upstream request failed with status ${response.status}`);
    }

    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function safeFirstSearchChar(query: string): string | null {
  const match = query.toLowerCase().match(/[a-z0-9]/);
  return match ? match[0] : null;
}

function parseValidYear(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return null;
  }
  if (value < 1880 || value > 2100) {
    return null;
  }
  return value;
}

function extractYearFromText(text: string): number | null {
  const match = text.match(/\b(19\d{2}|20\d{2}|2100)\b/);
  if (!match) {
    return null;
  }
  return parseValidYear(Number.parseInt(match[1], 10));
}

function cleanWikiDisplayTitle(rawTitle: string): string {
  return rawTitle
    .replace(/\s*\((?:\d{4}\s+)?(?:[A-Za-z-]+\s+)?film\)\s*$/i, '')
    .replace(/_/g, ' ')
    .trim();
}

function mapImdbKind(item: ImdbSuggestionItem): SearchCandidate['kind'] {
  const qid = item.qid ?? '';
  const q = (item.q ?? '').toLowerCase();
  if (qid === 'movie' || q === 'feature') {
    return 'movie';
  }
  if (qid === 'tvMovie') {
    return 'tvMovie';
  }
  if (qid === 'short' || qid === 'tvShort' || q === 'short') {
    return 'short';
  }
  if (qid === 'tvSeries' || qid === 'tvMiniSeries' || q.includes('series')) {
    return 'series';
  }
  return 'other';
}

function kindPriority(kind: SearchCandidate['kind']): number {
  switch (kind) {
    case 'movie':
      return 0;
    case 'tvMovie':
      return 1;
    case 'short':
      return 2;
    case 'series':
      return 3;
    case 'other':
      return 4;
  }
}

function isSafeWikiSlug(decoded: string): boolean {
  const trimmed = decoded.trim();
  if (!trimmed || trimmed.length > MAX_WIKI_SLUG_LENGTH) {
    return false;
  }
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return false;
  }
  if (/[\\?#]/.test(trimmed) || trimmed.includes('://') || trimmed.startsWith('/')) {
    return false;
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return false;
  }
  return true;
}

export function isValidWikiId(imdbId: string): boolean {
  if (!imdbId.startsWith('wiki:')) {
    return false;
  }
  const encoded = imdbId.slice(5);
  if (!encoded) {
    return false;
  }
  try {
    const decoded = decodeURIComponent(encoded);
    return isSafeWikiSlug(decoded);
  } catch {
    return false;
  }
}

function decodeWikiSlug(imdbId: string): string {
  if (!isValidWikiId(imdbId)) {
    throw new ValidationError('Invalid Wikipedia movie identifier');
  }
  return decodeURIComponent(imdbId.slice(5)).trim().replace(/\s+/g, '_');
}

function extractWikiSlugFromUrl(articleUrl: string): string | null {
  try {
    const parsed = new URL(articleUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'en.wikipedia.org') {
      return null;
    }
    const prefix = '/wiki/';
    if (!parsed.pathname.startsWith(prefix)) {
      return null;
    }
    const rawSlug = parsed.pathname.slice(prefix.length);
    if (!rawSlug) {
      return null;
    }
    const decoded = decodeURIComponent(rawSlug);
    if (!isSafeWikiSlug(decoded)) {
      return null;
    }
    return encodeURIComponent(decoded);
  } catch {
    return null;
  }
}

function sanitizeHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function sanitizePosterUrl(rawUrl: string | null | undefined): string | null {
  const safeUrl = sanitizeHttpUrl(rawUrl);
  if (!safeUrl) {
    return null;
  }
  return resizeImdbPoster(rawUrl!, 500);
}

function splitPipeList(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const seen = new Set<string>();
  const items: string[] = [];
  for (const part of raw.split('|')) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    items.push(trimmed);
  }
  return items;
}

async function searchWikipedia(query: string, fetchImpl: FetchLike): Promise<SearchCandidate[]> {
  const url =
    'https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=' +
    encodeURIComponent(`${query} film`) +
    '&format=json&srlimit=6&origin=*';

  const data = await fetchJson<WikiSearchResponse>(url, fetchImpl);
  const hits = data.query?.search ?? [];

  const results: SearchCandidate[] = [];
  for (const hit of hits) {
    const rawTitle = hit.title?.trim();
    if (!rawTitle) {
      continue;
    }
    const slug = rawTitle.replace(/\s+/g, '_');
    const year = extractYearFromText(rawTitle) ?? extractYearFromText(hit.snippet ?? '');
    results.push({
      imdbId: `wiki:${encodeURIComponent(slug)}`,
      title: cleanWikiDisplayTitle(rawTitle),
      year,
      posterUrl: null,
      cast: '',
      kind: 'movie',
      source: 'wikipedia',
    });
  }
  return results;
}

export async function searchMovies(
  rawQuery: string,
  fetchImpl: FetchLike = fetch
): Promise<SearchCandidate[]> {
  const query = rawQuery.trim();
  if (!query) {
    return [];
  }

  const normalizedQuery = query.toLowerCase();
  const firstChar = safeFirstSearchChar(normalizedQuery);
  let imdbFailed = false;

  if (firstChar) {
    const imdbUrl = `https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(normalizedQuery)}.json`;
    try {
      const data = await fetchJson<ImdbSuggestionResponse>(imdbUrl, fetchImpl);
      const items = data.d ?? [];

      const ranked: Array<{ candidate: SearchCandidate; index: number }> = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const id = item.id?.trim() ?? '';
        const title = item.l?.trim() ?? '';
        if (!title || !isValidImdbId(id)) {
          continue;
        }
        if (item.qid && EXCLUDED_IMDB_QIDS.has(item.qid)) {
          continue;
        }
        const kind = mapImdbKind(item);
        const posterUrl = item.i?.imageUrl ? sanitizePosterUrl(item.i.imageUrl) : null;
        ranked.push({
          index: i,
          candidate: {
            imdbId: id,
            title,
            year: parseValidYear(item.y),
            posterUrl,
            cast: item.s?.trim() ?? '',
            kind,
            source: 'imdb',
          },
        });
      }

      ranked.sort((a, b) => {
        const diff = kindPriority(a.candidate.kind) - kindPriority(b.candidate.kind);
        return diff !== 0 ? diff : a.index - b.index;
      });

      const candidates = ranked.slice(0, MAX_SEARCH_RESULTS).map((entry) => entry.candidate);
      if (candidates.length > 0) {
        return candidates;
      }
    } catch {
      imdbFailed = true;
    }
  }

  try {
    return await searchWikipedia(query, fetchImpl);
  } catch (error) {
    if (error instanceof UpstreamError || imdbFailed) {
      throw new UpstreamError('Movie search providers are unavailable');
    }
    throw new UpstreamError('Movie search failed');
  }
}

interface WikidataMetadata {
  title: string | null;
  genres: string[];
  director: string | null;
  runtimeMinutes: number | null;
  wikiSlug: string | null;
}

async function fetchWikidataMetadata(
  imdbId: string,
  fetchImpl: FetchLike
): Promise<WikidataMetadata | null> {
  const sparql = [
    'SELECT ?filmLabel ?duration',
    '  (GROUP_CONCAT(DISTINCT ?genreLabel; separator="|") AS ?genres)',
    '  (GROUP_CONCAT(DISTINCT ?directorLabel; separator="|") AS ?directors)',
    '  ?article',
    'WHERE {',
    `  ?film wdt:P345 "${imdbId}".`,
    '  OPTIONAL { ?film wdt:P2047 ?duration. }',
    '  OPTIONAL { ?film wdt:P136 ?genre. ?genre rdfs:label ?genreLabel. FILTER(LANG(?genreLabel) = "en") }',
    '  OPTIONAL { ?film wdt:P57 ?director. ?director rdfs:label ?directorLabel. FILTER(LANG(?directorLabel) = "en") }',
    '  OPTIONAL { ?article schema:about ?film ; schema:isPartOf <https://en.wikipedia.org/> . }',
    '  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }',
    '}',
    'GROUP BY ?filmLabel ?duration ?article',
    'LIMIT 1',
  ].join('\n');

  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`;
  const data = await fetchJson<WikidataSparqlResponse>(url, fetchImpl);
  const binding = data.results?.bindings?.[0];
  if (!binding) {
    return null;
  }

  const rawLabel = binding.filmLabel?.value?.trim() ?? '';
  const title = rawLabel && !/^Q\d+$/.test(rawLabel) ? rawLabel : null;
  const genres = splitPipeList(binding.genres?.value);
  const directors = splitPipeList(binding.directors?.value);
  const rawDuration = binding.duration?.value ? Number.parseFloat(binding.duration.value) : Number.NaN;
  const runtimeMinutes =
    Number.isFinite(rawDuration) && rawDuration >= 1 && rawDuration <= 1500
      ? Math.round(rawDuration)
      : null;
  const wikiSlug = binding.article?.value ? extractWikiSlugFromUrl(binding.article.value) : null;

  return {
    title,
    genres,
    director: directors.length > 0 ? directors.join(', ') : null,
    runtimeMinutes,
    wikiSlug,
  };
}

async function fetchWikipediaSummaryBySlug(
  encodedSlug: string,
  fetchImpl: FetchLike
): Promise<WikiSummaryResponse> {
  const url = new URL(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodedSlug}`);
  if (
    url.origin !== 'https://en.wikipedia.org' ||
    !url.pathname.startsWith('/api/rest_v1/page/summary/')
  ) {
    throw new ValidationError('Invalid Wikipedia summary path');
  }
  return fetchJson<WikiSummaryResponse>(url.toString(), fetchImpl);
}

async function findFallbackWikiSummary(
  title: string,
  year: number | null,
  fetchImpl: FetchLike
): Promise<{ summary: WikiSummaryResponse; slug: string } | null> {
  const searchQuery = [title, year !== null ? String(year) : ''].filter(Boolean).join(' ').trim();
  if (!searchQuery) {
    return null;
  }
  const hits = await searchWikipedia(searchQuery, fetchImpl);
  const first = hits[0];
  if (!first) {
    return null;
  }
  const encodedSlug = first.imdbId.slice(5);
  const summary = await fetchWikipediaSummaryBySlug(encodedSlug, fetchImpl);
  return { summary, slug: encodedSlug };
}

function chooseGenres(wikidataGenres: readonly string[], extractText: string): CanonicalGenre[] {
  if (wikidataGenres.length > 0) {
    const normalized = normalizeGenres(wikidataGenres);
    if (!(normalized.length === 1 && normalized[0] === 'Other')) {
      return normalized;
    }
  }
  return extractGenresFromText(extractText);
}

export async function fetchMovieDetails(
  params: MovieDetailsParams,
  fetchImpl: FetchLike = fetch
): Promise<MovieDetails> {
  const imdbId = params.imdbId.trim();
  const providedTitle = params.title?.trim() ?? '';
  const providedYear = parseValidYear(params.year ?? null);
  const providedPoster = sanitizePosterUrl(params.posterUrl);
  const providedCast = params.cast?.trim() ?? '';
  const tmdbApiKey = params.tmdbApiKey?.trim() || '';

  if (imdbId.startsWith('wiki:')) {
    const slug = decodeWikiSlug(imdbId);
    const encodedSlug = encodeURIComponent(slug);
    let summary: WikiSummaryResponse;
    try {
      summary = await fetchWikipediaSummaryBySlug(encodedSlug, fetchImpl);
    } catch {
      throw new UpstreamError('Failed to fetch movie details from Wikipedia');
    }

    const extract = summary.extract ?? '';
    let genres = extractGenresFromText(extract);
    let posterUrl =
      providedPoster ??
      sanitizePosterUrl(summary.originalimage?.source) ??
      sanitizePosterUrl(summary.thumbnail?.source);
    const title = providedTitle || (summary.title ? cleanWikiDisplayTitle(summary.title) : slug.replace(/_/g, ' '));
    const year = providedYear ?? extractYearFromText(extract) ?? extractYearFromText(summary.title ?? '');
    const wikipediaUrl =
      sanitizeHttpUrl(summary.content_urls?.desktop?.page) ??
      `https://en.wikipedia.org/wiki/${encodedSlug}`;

    let synopsis = trimSynopsis(extract);
    let runtimeMinutes: number | null = null;
    let director: string | null = null;
    let cast = providedCast;
    let mediaType: MediaType = inferMediaTypeFromText(extract, params.kind);
    let trailerUrl: string | null = null;
    let seasonCount: number | null = null;

    if (tmdbApiKey && title) {
      try {
        const tmdb = await fetchTmdbByTitle(title, year, tmdbApiKey, params.kind, fetchImpl);
        if (tmdb) {
          if (tmdb.synopsis) {
            synopsis = tmdb.synopsis;
          }
          if (genres.length === 1 && genres[0] === 'Other' && tmdb.genres.length > 0) {
            genres = tmdb.genres;
          }
          posterUrl = providedPoster ?? tmdb.posterUrl ?? posterUrl;
          runtimeMinutes = tmdb.runtimeMinutes;
          director = tmdb.director;
          cast = providedCast || tmdb.cast;
          mediaType = tmdb.mediaType;
          trailerUrl = tmdb.trailerUrl;
          seasonCount = tmdb.seasonCount;
        }
      } catch {
        // Keep Wikipedia details if TMDB lookup fails.
      }
    }

    const moods = deriveMoods(genres);

    return {
      imdbId,
      title,
      year,
      posterUrl,
      synopsis,
      genres,
      moods,
      runtimeMinutes,
      director,
      cast,
      wikipediaUrl,
      mediaType,
      trailerUrl,
      seasonCount,
    };
  }

  if (!isValidImdbId(imdbId)) {
    throw new ValidationError('Invalid IMDb ID format');
  }

  if (tmdbApiKey) {
    try {
      const tmdb = await fetchTmdbByImdbId(imdbId, tmdbApiKey, params.kind, fetchImpl);
      if (tmdb) {
        const genres = tmdb.genres.length > 0 ? tmdb.genres : (['Other'] as CanonicalGenre[]);
        return {
          imdbId,
          title: providedTitle || tmdb.title || imdbId,
          year: providedYear ?? tmdb.year,
          posterUrl: providedPoster ?? tmdb.posterUrl,
          synopsis: tmdb.synopsis,
          genres,
          moods: deriveMoods(genres),
          runtimeMinutes: tmdb.runtimeMinutes,
          director: tmdb.director,
          cast: providedCast || tmdb.cast,
          wikipediaUrl: null,
          mediaType: tmdb.mediaType,
          trailerUrl: tmdb.trailerUrl,
          seasonCount: tmdb.seasonCount,
        };
      }
    } catch {
      // Fall through cleanly to Wikidata + Wikipedia pipeline.
    }
  }

  let wikidata: WikidataMetadata | null = null;
  let wikidataFailed = false;
  try {
    wikidata = await fetchWikidataMetadata(imdbId, fetchImpl);
  } catch {
    wikidataFailed = true;
  }

  let summary: WikiSummaryResponse | null = null;
  let resolvedSlug: string | null = wikidata?.wikiSlug ?? null;

  if (resolvedSlug) {
    try {
      summary = await fetchWikipediaSummaryBySlug(resolvedSlug, fetchImpl);
    } catch {
      summary = null;
    }
  }

  if (!summary) {
    const fallbackTitle = providedTitle || wikidata?.title || '';
    if (fallbackTitle) {
      try {
        const fallback = await findFallbackWikiSummary(fallbackTitle, providedYear, fetchImpl);
        if (fallback) {
          summary = fallback.summary;
          resolvedSlug = fallback.slug;
        }
      } catch {
        summary = null;
      }
    }
  }

  if (!wikidata && !summary && !providedTitle) {
    throw new UpstreamError(
      wikidataFailed
        ? 'Movie metadata providers are unavailable'
        : 'Movie details could not be found'
    );
  }

  const extract = summary?.extract ?? '';
  const genres = chooseGenres(wikidata?.genres ?? [], extract);
  const moods = deriveMoods(genres);
  const posterUrl =
    providedPoster ??
    sanitizePosterUrl(summary?.originalimage?.source) ??
    sanitizePosterUrl(summary?.thumbnail?.source);
  const title =
    providedTitle ||
    wikidata?.title ||
    (summary?.title ? cleanWikiDisplayTitle(summary.title) : imdbId);
  const year =
    providedYear ?? extractYearFromText(extract) ?? extractYearFromText(summary?.title ?? '');
  const wikipediaUrl =
    sanitizeHttpUrl(summary?.content_urls?.desktop?.page) ??
    (resolvedSlug ? `https://en.wikipedia.org/wiki/${resolvedSlug}` : null);

  return {
    imdbId,
    title,
    year,
    posterUrl,
    synopsis: trimSynopsis(extract),
    genres,
    moods,
    runtimeMinutes: wikidata?.runtimeMinutes ?? null,
    director: wikidata?.director ?? null,
    cast: providedCast,
    wikipediaUrl,
    mediaType: inferMediaTypeFromText(extract, params.kind),
    trailerUrl: null,
    seasonCount: null,
  };
}

export async function lookupMovieDetailsByTitle(
  params: {
    title: string;
    year?: number | null;
    kind?: SearchCandidate['kind'];
    tmdbApiKey?: string;
  },
  fetchImpl: FetchLike = fetch
): Promise<MovieDetails | null> {
  const title = params.title.trim();
  if (!title) {
    return null;
  }
  const year = parseValidYear(params.year ?? null);
  const tmdbApiKey = params.tmdbApiKey?.trim() || '';
  let tmdbFailed = false;

  if (tmdbApiKey) {
    try {
      const tmdb = await fetchTmdbByTitle(title, year, tmdbApiKey, params.kind, fetchImpl);
      if (tmdb) {
        const genres = tmdb.genres.length > 0 ? tmdb.genres : (['Other'] as CanonicalGenre[]);
        return {
          imdbId: '',
          title: tmdb.title || title,
          year: tmdb.year ?? year,
          posterUrl: tmdb.posterUrl,
          synopsis: tmdb.synopsis,
          genres,
          moods: deriveMoods(genres),
          runtimeMinutes: tmdb.runtimeMinutes,
          director: tmdb.director,
          cast: tmdb.cast,
          wikipediaUrl: null,
          mediaType: tmdb.mediaType,
          trailerUrl: tmdb.trailerUrl,
          seasonCount: tmdb.seasonCount,
        };
      }
    } catch {
      tmdbFailed = true;
    }
  }

  let candidates: SearchCandidate[];
  try {
    candidates = await searchMovies(title, fetchImpl);
  } catch {
    return null;
  }
  if (candidates.length === 0) {
    return null;
  }

  const normalizedTarget = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  let best = candidates[0];
  let bestScore = -1;
  for (const candidate of candidates) {
    const candidateNorm = candidate.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    let score = 0;
    if (normalizedTarget && candidateNorm === normalizedTarget) {
      score += 50;
    }
    if (year !== null && candidate.year !== null) {
      if (candidate.year === year) {
        score += 30;
      } else if (Math.abs(candidate.year - year) === 1) {
        score += 15;
      }
    }
    if (params.kind && candidate.kind === params.kind) {
      score += 10;
    }
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return fetchMovieDetails(
    {
      imdbId: best.imdbId,
      title: best.title,
      year: best.year,
      posterUrl: best.posterUrl,
      cast: best.cast,
      kind: params.kind ?? best.kind,
      tmdbApiKey: tmdbFailed ? undefined : params.tmdbApiKey,
    },
    fetchImpl
  );
}
