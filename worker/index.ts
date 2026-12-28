import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { isValidImdbId } from '../shared/genres';
import type {
  ApiErrorResponse,
  AuthMeResponse,
  AuthSuccessResponse,
  AuthUser,
  MovieDetails,
  MovieRecord,
  ReelImportPending,
  ReelImportResult,
  ReelMovieMatchMeta,
  ReelPlatform,
  SearchApiResponse,
  SearchCandidate,
  WatchlistMergeResponse,
  WatchlistResponse,
} from '../shared/types';
import {
  SESSION_COOKIE_NAME,
  buildClearSessionCookie,
  buildSessionCookie,
  createSessionToken,
  getCookieValue,
  hashPassword,
  normalizeUsername,
  runDummyPasswordCheck,
  validatePassword,
  verifyPassword,
  verifySessionToken,
} from './auth';
import {
  UpstreamError,
  ValidationError,
  fetchMovieDetails,
  isValidWikiId,
  lookupMovieDetailsByTitle,
  searchMovies,
} from './movieProvider';
import {
  MAX_MERGE_MOVIES,
  deleteUserMovie,
  isValidMovieId,
  listUserMovies,
  mergeUserMovies,
  sanitizeIncomingMovie,
  upsertUserMovie,
} from './watchlistRepo';

import {
  DAILY_IMPORT_LIMIT,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_IMPORT,
  MAX_PASTED_TEXT_LENGTH,
  MAX_PENDING_CAPTION_LENGTH,
  MIN_PASTED_TEXT_LENGTH,
  checkAndIncrementDailyQuota,
  decodeAndValidateImageBase64,
  defaultTranscriptProvider,
  extractMoviesFromImages,
  extractMoviesFromText,
  getCachedReel,
  isValidJobId,
  normalizeReelUrl,
  resolveExtractedTitlesWithMeta,
  saveCachedReel,
  signReelJobToken,
  verifyReelJobToken,
} from './reelImporter';
import type { AiRunner, NormalizedReelUrl } from './reelImporter';

export interface Bindings {
  ASSETS?: Fetcher;
  DB?: D1Database;
  AUTH_SECRET?: string;
  AI?: Ai;
  SUPADATA_API_KEY?: string;
  TMDB_API?: string;
  TMDB_API_KEY?: string;
}

const VALID_KINDS = new Set<SearchCandidate['kind']>(['movie', 'tvMovie', 'short', 'series', 'other']);

function getTmdbApiKey(env: Bindings): string | undefined {
  return (env.TMDB_API ?? env.TMDB_API_KEY)?.trim() || undefined;
}

function parseOptionalKind(raw: string | undefined): SearchCandidate['kind'] | undefined {
  if (!raw) {
    return undefined;
  }
  return VALID_KINDS.has(raw as SearchCandidate['kind'])
    ? (raw as SearchCandidate['kind'])
    : undefined;
}

const SEARCH_CACHE_MAX_AGE = 3600;
const MOVIE_CACHE_MAX_AGE = 86400;
const MAX_SEARCH_QUERY_LENGTH = 100;
const MAX_PARAM_TITLE_LENGTH = 200;
const MAX_PARAM_CAST_LENGTH = 500;
const MAX_PARAM_POSTER_LENGTH = 1000;
const MAX_AUTH_BODY_BYTES = 4 * 1024;
const MAX_MOVIE_BODY_BYTES = 64 * 1024;
const MAX_MERGE_BODY_BYTES = 1024 * 1024;
const MAX_IMPORT_TEXT_BODY_BYTES = 64 * 1024;
const MAX_IMPORT_IMAGE_BODY_BYTES = 3_800_000;
const MAX_IMAGE_NOTE_LENGTH = 500;

const textEncoder = new TextEncoder();

interface LogEntry {
  level: 'info' | 'warn' | 'error';
  event: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  message?: string;
}

function logEvent(entry: LogEntry): void {
  const payload = JSON.stringify({
    timestamp: new Date().toISOString(),
    service: 'screenshelf',
    ...entry,
  });
  if (entry.level === 'error') {
    console.error(payload);
  } else {
    console.log(payload);
  }
}

function getDefaultCache(): Cache | null {
  if (typeof caches !== 'undefined' && 'default' in caches && caches.default) {
    return caches.default;
  }
  return null;
}

function putInCache(
  c: Context<{ Bindings: Bindings }>,
  cache: Cache | null,
  cacheKey: Request,
  response: Response
): void {
  if (!cache) {
    return;
  }
  scheduleWaitUntil(
    c,
    cache.put(cacheKey, response.clone()).catch((error: unknown) => {
      logEvent({
        level: 'warn',
        event: 'cache_put_failed',
        path: c.req.path,
        message: error instanceof Error ? error.message : 'Cache write failed',
      });
    })
  );
}

function scheduleWaitUntil(
  c: Context<{ Bindings: Bindings }>,
  promise: Promise<unknown>
): void {
  try {
    c.executionCtx.waitUntil(promise);
  } catch {
    // Non-Workers environments (e.g. Vitest) do not provide ExecutionContext.
  }
}

function parseOptionalYear(raw: string | undefined): number | null {
  if (!raw) {
    return null;
  }
  if (!/^\d{4}$/.test(raw)) {
    return null;
  }
  const year = Number.parseInt(raw, 10);
  return year >= 1880 && year <= 2100 ? year : null;
}

function parseOptionalPoster(raw: string | undefined): string | null {
  if (!raw || raw.length > MAX_PARAM_POSTER_LENGTH) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

function jsonError(
  c: Context<{ Bindings: Bindings }>,
  status: 400 | 401 | 404 | 409 | 429 | 500 | 502 | 503,
  error: string
): Response {
  const body: ApiErrorResponse = { error };
  return c.json(body, status);
}

function toAiRunner(ai: Ai): AiRunner {
  return {
    run: (model: string, input: Record<string, unknown>) =>
      ai.run(model as Parameters<Ai['run']>[0], input as never),
  };
}

function mergeCaptionAndTranscript(caption: string, transcript: string): string {
  const parts: string[] = [];
  if (caption.trim()) {
    parts.push(`Caption:\n${caption.trim()}`);
  }
  if (transcript.trim()) {
    parts.push(`Transcript:\n${transcript.trim()}`);
  }
  return parts.join('\n\n').slice(0, MAX_PASTED_TEXT_LENGTH);
}

function buildEmptyTranscriptResult(
  platform: ReelPlatform,
  sourceLabel: string,
  sourceUrl?: string
): ReelImportResult {
  const result: ReelImportResult = {
    status: 'completed',
    isMovieRelated: false,
    reason: 'No speech or caption text was found for this link.',
    platform,
    sourceLabel,
    movies: [],
    cached: false,
    warning: 'Try pasting the caption text or uploading a screenshot instead.',
  };
  if (sourceUrl) {
    result.sourceUrl = sourceUrl;
  }
  return result;
}

async function runTextExtractionAndResolve(
  ai: AiRunner,
  text: string,
  meta: {
    platform: ReelPlatform;
    sourceLabel: string;
    sourceUrl?: string;
    warning?: string;
  }
): Promise<ReelImportResult> {
  const extraction = await extractMoviesFromText(ai, text);
  let movies: MovieDetails[] = [];
  let matchMeta: Record<string, ReelMovieMatchMeta> = {};
  if (extraction.isMovieRelated && extraction.titles.length > 0) {
    const resolved = await resolveExtractedTitlesWithMeta(extraction.titles);
    movies = resolved.movies;
    matchMeta = resolved.matchMeta;
  }
  const result: ReelImportResult = {
    status: 'completed',
    isMovieRelated: extraction.isMovieRelated,
    reason: extraction.reason,
    platform: meta.platform,
    sourceLabel: meta.sourceLabel,
    movies,
    cached: false,
    matchMode: extraction.matchMode,
  };
  if (Object.keys(matchMeta).length > 0) {
    result.matchMeta = matchMeta;
  }
  if (meta.sourceUrl) {
    result.sourceUrl = meta.sourceUrl;
  }
  if (meta.warning) {
    result.warning = meta.warning;
  }
  return result;
}

async function saveReelCacheBestEffort(
  c: Context<{ Bindings: Bindings }>,
  db: D1Database,
  urlKey: string,
  result: ReelImportResult
): Promise<void> {
  try {
    await saveCachedReel(db, {
      urlKey,
      platform: result.platform,
      isMovieRelated: result.isMovieRelated,
      reason: result.reason,
      movies: result.movies,
      matchMode: result.matchMode,
      matchMeta: result.matchMeta,
    });
  } catch (error) {
    logEvent({
      level: 'warn',
      event: 'reel_cache_save_failed',
      path: c.req.path,
      message: error instanceof Error ? error.message : 'Reel cache save failed',
    });
  }
}

function isHttpsRequest(c: Context<{ Bindings: Bindings }>): boolean {
  try {
    return new URL(c.req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

async function readBoundedJson(
  c: Context<{ Bindings: Bindings }>,
  maxBytes: number
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const declaredLength = Number.parseInt(c.req.header('content-length') ?? '', 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return { ok: false, error: 'Request body is too large.' };
  }
  let text: string;
  try {
    text = await c.req.text();
  } catch {
    return { ok: false, error: 'Unable to read request body.' };
  }
  if (textEncoder.encode(text).byteLength > maxBytes) {
    return { ok: false, error: 'Request body is too large.' };
  }
  try {
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, error: 'Invalid JSON body.' };
  }
}

interface UserIdRow {
  id: string;
  username: string;
}

interface UserAuthRow extends UserIdRow {
  password_hash: string;
}

async function resolveSessionUser(
  c: Context<{ Bindings: Bindings }>,
  db: D1Database,
  secret: string
): Promise<AuthUser | null> {
  const token = getCookieValue(c.req.header('cookie'), SESSION_COOKIE_NAME);
  if (!token) {
    return null;
  }
  const verified = await verifySessionToken(token, secret);
  if (!verified) {
    return null;
  }
  const row = await db
    .prepare('SELECT id, username FROM users WHERE id = ?')
    .bind(verified.id)
    .first<UserIdRow>();
  if (!row) {
    return null;
  }
  return { id: row.id, username: row.username };
}

async function requireCloudAuth(
  c: Context<{ Bindings: Bindings }>
): Promise<
  { ok: true; db: D1Database; secret: string; user: AuthUser } | { ok: false; response: Response }
> {
  const db = c.env.DB;
  const secret = c.env.AUTH_SECRET;
  if (!db || !secret) {
    return { ok: false, response: jsonError(c, 503, 'Cloud sync is not configured.') };
  }
  const user = await resolveSessionUser(c, db, secret);
  if (!user) {
    return { ok: false, response: jsonError(c, 401, 'Authentication required.') };
  }
  return { ok: true, db, secret, user };
}

function isUniqueConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique constraint/i.test(message);
}

function cloneCachedResponse(cached: Response): Response {
  return new Response(cached.body, {
    status: cached.status,
    statusText: cached.statusText,
    headers: new Headers(cached.headers),
  });
}

function createCorsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

const publicCorsMiddleware: MiddlewareHandler<{ Bindings: Bindings }> = async (c, next) => {
  const corsHeaders = createCorsHeaders();
  if (c.req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  await next();
  for (const [key, value] of Object.entries(corsHeaders)) {
    c.res.headers.set(key, value);
  }
};

const noStoreMiddleware: MiddlewareHandler<{ Bindings: Bindings }> = async (c, next) => {
  await next();
  c.res.headers.set('Cache-Control', 'no-store');
};

export const app = new Hono<{ Bindings: Bindings }>();

app.use('/api/*', async (c, next) => {
  const start = Date.now();
  await next();
  logEvent({
    level: c.res.status >= 500 ? 'error' : c.res.status >= 400 ? 'warn' : 'info',
    event: 'api_request',
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    durationMs: Date.now() - start,
  });
});

app.use('/api/health', publicCorsMiddleware);
app.use('/api/search', publicCorsMiddleware);
app.use('/api/movie/lookup', publicCorsMiddleware);
app.use('/api/movie/:imdbId', publicCorsMiddleware);
app.use('/api/auth/*', noStoreMiddleware);
app.use('/api/watchlist', noStoreMiddleware);
app.use('/api/watchlist/*', noStoreMiddleware);
app.use('/api/import', noStoreMiddleware);
app.use('/api/import/*', noStoreMiddleware);

app.onError((error, c) => {
  logEvent({
    level: 'error',
    event: 'unhandled_error',
    method: c.req.method,
    path: c.req.path,
    message: error instanceof Error ? error.message : 'Unknown error',
  });
  return jsonError(c, 500, 'Internal server error');
});

app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    service: 'screenshelf',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/search', async (c) => {
  const rawQuery = c.req.query('q') ?? '';
  const query = rawQuery.trim();
  if (!query) {
    return jsonError(c, 400, 'Query parameter "q" is required');
  }
  if (query.length > MAX_SEARCH_QUERY_LENGTH) {
    return jsonError(c, 400, `Query parameter "q" must be at most ${MAX_SEARCH_QUERY_LENGTH} characters`);
  }

  const cache = getDefaultCache();
  const cacheKey = new Request(c.req.url, { method: 'GET' });
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cloneCachedResponse(cached);
    }
  }

  try {
    const results = await searchMovies(query);
    const payload: SearchApiResponse = { query, results };
    const response = c.json(payload, 200, {
      'Cache-Control': `public, max-age=${SEARCH_CACHE_MAX_AGE}`,
    });

    putInCache(c, cache, cacheKey, response);
    return response;
  } catch (error) {
    logEvent({
      level: 'error',
      event: 'search_failed',
      path: c.req.path,
      message: error instanceof Error ? error.message : 'Search failed',
    });
    return jsonError(c, 502, 'Unable to reach movie search providers');
  }
});

app.get('/api/movie/lookup', async (c) => {
  const rawTitle = c.req.query('title') ?? '';
  const title = rawTitle.trim().slice(0, MAX_PARAM_TITLE_LENGTH);
  if (!title) {
    return jsonError(c, 400, 'Query parameter "title" is required');
  }

  const year = parseOptionalYear(c.req.query('year'));
  const kind = parseOptionalKind(c.req.query('kind'));
  const bypassCache = c.req.query('refresh') === '1';

  const cache = getDefaultCache();
  const cacheKey = new Request(c.req.url, { method: 'GET' });
  if (cache && !bypassCache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cloneCachedResponse(cached);
    }
  }

  try {
    const details = await lookupMovieDetailsByTitle({
      title,
      year,
      kind,
      tmdbApiKey: getTmdbApiKey(c.env),
    });
    if (!details) {
      return jsonError(c, 404, 'Movie details could not be found');
    }
    const response = c.json(details, 200, {
      'Cache-Control': bypassCache ? 'no-store' : `public, max-age=${MOVIE_CACHE_MAX_AGE}`,
    });
    if (!bypassCache) {
      putInCache(c, cache, cacheKey, response);
    }
    return response;
  } catch (error) {
    logEvent({
      level: 'error',
      event: 'movie_lookup_by_title_failed',
      path: c.req.path,
      message: error instanceof Error ? error.message : 'Title lookup failed',
    });
    return jsonError(c, 502, 'Unable to load movie details');
  }
});

app.get('/api/movie/:imdbId', async (c) => {
  const imdbId = c.req.param('imdbId').trim();
  if (!isValidImdbId(imdbId) && !isValidWikiId(imdbId)) {
    return jsonError(c, 400, 'Invalid movie identifier');
  }

  const title = c.req.query('title')?.trim().slice(0, MAX_PARAM_TITLE_LENGTH) || undefined;
  const year = parseOptionalYear(c.req.query('year'));
  const posterUrl = parseOptionalPoster(c.req.query('poster'));
  const cast = c.req.query('cast')?.trim().slice(0, MAX_PARAM_CAST_LENGTH) || undefined;
  const kind = parseOptionalKind(c.req.query('kind'));
  const bypassCache = c.req.query('refresh') === '1';

  const cache = getDefaultCache();
  const cacheKey = new Request(c.req.url, { method: 'GET' });
  if (cache && !bypassCache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cloneCachedResponse(cached);
    }
  }

  try {
    const details = await fetchMovieDetails({
      imdbId,
      title,
      year,
      posterUrl,
      cast,
      kind,
      tmdbApiKey: getTmdbApiKey(c.env),
    });
    const response = c.json(details, 200, {
      'Cache-Control': bypassCache ? 'no-store' : `public, max-age=${MOVIE_CACHE_MAX_AGE}`,
    });

    if (!bypassCache) {
      putInCache(c, cache, cacheKey, response);
    }
    return response;
  } catch (error) {
    if (error instanceof ValidationError) {
      return jsonError(c, 400, error.message);
    }
    if (error instanceof UpstreamError) {
      logEvent({
        level: 'error',
        event: 'movie_lookup_upstream_failed',
        path: c.req.path,
        message: error.message,
      });
      return jsonError(c, 502, error.message);
    }
    logEvent({
      level: 'error',
      event: 'movie_lookup_failed',
      path: c.req.path,
      message: error instanceof Error ? error.message : 'Movie lookup failed',
    });
    return jsonError(c, 502, 'Unable to load movie details');
  }
});

app.get('/api/auth/me', async (c) => {
  const db = c.env.DB;
  const secret = c.env.AUTH_SECRET;
  if (!db || !secret) {
    const body: AuthMeResponse = { user: null, cloudEnabled: false };
    return c.json(body, 200);
  }

  const user = await resolveSessionUser(c, db, secret);
  const body: AuthMeResponse = { user, cloudEnabled: true };
  return c.json(body, 200);
});

app.post('/api/auth/register', async (c) => {
  const db = c.env.DB;
  const secret = c.env.AUTH_SECRET;
  if (!db || !secret) {
    return jsonError(c, 503, 'Cloud sync is not configured.');
  }

  const parsed = await readBoundedJson(c, MAX_AUTH_BODY_BYTES);
  if (!parsed.ok) {
    return jsonError(c, 400, parsed.error);
  }
  if (typeof parsed.data !== 'object' || parsed.data === null) {
    return jsonError(c, 400, 'Invalid registration payload.');
  }

  const payload = parsed.data as Record<string, unknown>;
  const username = typeof payload.username === 'string' ? normalizeUsername(payload.username) : null;
  if (!username) {
    return jsonError(c, 400, 'Username must be 3-30 characters (letters, numbers, _, ., -).');
  }

  const passwordError = validatePassword(payload.password);
  if (passwordError) {
    return jsonError(c, 400, passwordError);
  }
  const password = payload.password as string;

  const passwordHash = await hashPassword(password);
  const user: AuthUser = {
    id: crypto.randomUUID(),
    username,
  };
  const createdAt = new Date().toISOString();

  try {
    await db
      .prepare('INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)')
      .bind(user.id, user.username, passwordHash, createdAt)
      .run();
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return jsonError(c, 409, 'Username is already taken.');
    }
    throw error;
  }

  const token = await createSessionToken(user, secret);
  c.header('Set-Cookie', buildSessionCookie(token, isHttpsRequest(c)));
  const body: AuthSuccessResponse = { user };
  return c.json(body, 201);
});

app.post('/api/auth/login', async (c) => {
  const db = c.env.DB;
  const secret = c.env.AUTH_SECRET;
  if (!db || !secret) {
    return jsonError(c, 503, 'Cloud sync is not configured.');
  }

  const parsed = await readBoundedJson(c, MAX_AUTH_BODY_BYTES);
  if (!parsed.ok) {
    return jsonError(c, 400, parsed.error);
  }
  if (typeof parsed.data !== 'object' || parsed.data === null) {
    return jsonError(c, 400, 'Invalid login payload.');
  }

  const payload = parsed.data as Record<string, unknown>;
  const rawUsername = typeof payload.username === 'string' ? payload.username.trim() : '';
  const rawPassword = typeof payload.password === 'string' ? payload.password : '';
  if (!rawUsername || !rawPassword) {
    return jsonError(c, 400, 'Username and password are required.');
  }

  const username = normalizeUsername(rawUsername);
  if (!username || rawPassword.length > 128) {
    await runDummyPasswordCheck(rawPassword);
    return jsonError(c, 401, 'Invalid username or password.');
  }

  const row = await db
    .prepare('SELECT id, username, password_hash FROM users WHERE username = ?')
    .bind(username)
    .first<UserAuthRow>();

  if (!row) {
    await runDummyPasswordCheck(rawPassword);
    return jsonError(c, 401, 'Invalid username or password.');
  }

  const valid = await verifyPassword(rawPassword, row.password_hash);
  if (!valid) {
    return jsonError(c, 401, 'Invalid username or password.');
  }

  const user: AuthUser = { id: row.id, username: row.username };
  const token = await createSessionToken(user, secret);
  c.header('Set-Cookie', buildSessionCookie(token, isHttpsRequest(c)));
  const body: AuthSuccessResponse = { user };
  return c.json(body, 200);
});

app.post('/api/auth/logout', (c) => {
  c.header('Set-Cookie', buildClearSessionCookie(isHttpsRequest(c)));
  return c.json({ ok: true }, 200);
});

app.get('/api/watchlist', async (c) => {
  const auth = await requireCloudAuth(c);
  if (!auth.ok) {
    return auth.response;
  }

  const movies = await listUserMovies(auth.db, auth.user.id);
  const body: WatchlistResponse = { movies };
  return c.json(body, 200);
});

app.put('/api/watchlist/movies/:id', async (c) => {
  const auth = await requireCloudAuth(c);
  if (!auth.ok) {
    return auth.response;
  }

  const movieId = c.req.param('id').trim();
  if (!isValidMovieId(movieId)) {
    return jsonError(c, 400, 'Invalid movie id.');
  }

  const parsed = await readBoundedJson(c, MAX_MOVIE_BODY_BYTES);
  if (!parsed.ok) {
    return jsonError(c, 400, parsed.error);
  }

  const sanitized = sanitizeIncomingMovie(parsed.data);
  if (!sanitized) {
    return jsonError(c, 400, 'Invalid movie payload.');
  }
  sanitized.id = movieId;

  const movie = await upsertUserMovie(auth.db, auth.user.id, sanitized);
  return c.json({ movie }, 200);
});

app.delete('/api/watchlist/movies/:id', async (c) => {
  const auth = await requireCloudAuth(c);
  if (!auth.ok) {
    return auth.response;
  }

  const movieId = c.req.param('id').trim();
  if (!isValidMovieId(movieId)) {
    return jsonError(c, 400, 'Invalid movie id.');
  }

  await deleteUserMovie(auth.db, auth.user.id, movieId);
  return c.json({ ok: true }, 200);
});

app.post('/api/watchlist/merge', async (c) => {
  const auth = await requireCloudAuth(c);
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await readBoundedJson(c, MAX_MERGE_BODY_BYTES);
  if (!parsed.ok) {
    return jsonError(c, 400, parsed.error);
  }
  if (typeof parsed.data !== 'object' || parsed.data === null) {
    return jsonError(c, 400, 'Invalid merge payload.');
  }

  const rawMovies = (parsed.data as Record<string, unknown>).movies;
  if (!Array.isArray(rawMovies)) {
    return jsonError(c, 400, '"movies" must be an array.');
  }

  const sanitizedMovies: MovieRecord[] = [];
  for (const item of rawMovies) {
    if (sanitizedMovies.length >= MAX_MERGE_MOVIES) {
      break;
    }
    const sanitized = sanitizeIncomingMovie(item);
    if (sanitized) {
      sanitizedMovies.push(sanitized);
    }
  }

  const result = await mergeUserMovies(auth.db, auth.user.id, sanitizedMovies);
  const body: WatchlistMergeResponse = result;
  return c.json(body, 200);
});

app.post('/api/import/reel', async (c) => {
  const auth = await requireCloudAuth(c);
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await readBoundedJson(c, MAX_AUTH_BODY_BYTES);
  if (!parsed.ok) {
    return jsonError(c, 400, parsed.error);
  }
  if (typeof parsed.data !== 'object' || parsed.data === null) {
    return jsonError(c, 400, 'Invalid import payload.');
  }

  const rawUrl = (parsed.data as Record<string, unknown>).url;
  const normalized = typeof rawUrl === 'string' ? normalizeReelUrl(rawUrl) : null;
  if (!normalized) {
    return jsonError(
      c,
      400,
      'Please enter a valid HTTPS link from Instagram, YouTube, TikTok, X, or Facebook.'
    );
  }

  const cached = await getCachedReel(auth.db, normalized.normalizedUrl);
  if (cached) {
    return c.json(cached, 200);
  }

  const supadataApiKey = c.env.SUPADATA_API_KEY?.trim();
  const ai = c.env.AI;
  if (!supadataApiKey || !ai) {
    return jsonError(c, 503, 'Reel import is not configured.');
  }

  const quota = await checkAndIncrementDailyQuota(auth.db, auth.user.id, DAILY_IMPORT_LIMIT);
  if (!quota.allowed) {
    return jsonError(
      c,
      429,
      `Daily import limit reached (${DAILY_IMPORT_LIMIT} imports per day). Try again tomorrow.`
    );
  }

  let transcriptResult;
  try {
    transcriptResult = await defaultTranscriptProvider.startTranscript(
      normalized.normalizedUrl,
      supadataApiKey
    );
  } catch (err) {
    // Only call Supadata metadata as a fallback when transcript fails (saves credits & avoids concurrency limits).
    const caption = await defaultTranscriptProvider.fetchMetadataCaption(
      normalized.normalizedUrl,
      supadataApiKey
    );
    const aiRunner = toAiRunner(ai);
    if (caption.trim().length >= MIN_PASTED_TEXT_LENGTH) {
      try {
        const result = await runTextExtractionAndResolve(aiRunner, caption, {
          platform: normalized.platform,
          sourceLabel: normalized.sourceLabel,
          sourceUrl: normalized.normalizedUrl,
          warning: 'Transcript was unavailable; analyzed the post caption instead.',
        });
        await saveReelCacheBestEffort(c, auth.db, normalized.normalizedUrl, result);
        return c.json(result, 200);
      } catch (aiError) {
        logEvent({
          level: 'error',
          event: 'reel_import_caption_ai_failed',
          path: c.req.path,
          message: aiError instanceof Error ? aiError.message : 'AI extraction failed',
        });
        return jsonError(c, 502, 'Could not analyze this reel. Try pasting the caption or uploading a screenshot.');
      }
    }
    const safeMessage =
      err instanceof UpstreamError
        ? err.message
        : 'Could not transcribe this reel. Try pasting the caption or uploading a screenshot.';
    logEvent({
      level: 'error',
      event: 'reel_import_transcript_failed',
      path: c.req.path,
      message: safeMessage,
    });
    return jsonError(c, 502, safeMessage);
  }

  const aiRunner = toAiRunner(ai);
  if (transcriptResult.status === 'pending') {
    const jobToken = await signReelJobToken(
      {
        userId: auth.user.id,
        jobId: transcriptResult.jobId,
        normalizedUrl: normalized.normalizedUrl,
        caption: '',
      },
      auth.secret
    );
    const pending: ReelImportPending = {
      status: 'pending',
      jobId: transcriptResult.jobId,
      jobToken,
      normalizedUrl: normalized.normalizedUrl,
      platform: normalized.platform,
    };
    return c.json(pending, 202);
  }

  let combinedText = mergeCaptionAndTranscript('', transcriptResult.text);
  if (combinedText.length < MIN_PASTED_TEXT_LENGTH) {
    // Silent/music-only reel: try metadata caption once before giving up.
    const caption = await defaultTranscriptProvider.fetchMetadataCaption(
      normalized.normalizedUrl,
      supadataApiKey
    );
    combinedText = mergeCaptionAndTranscript(caption, transcriptResult.text);
  }
  if (combinedText.length < MIN_PASTED_TEXT_LENGTH) {
    return c.json(
      buildEmptyTranscriptResult(
        normalized.platform,
        normalized.sourceLabel,
        normalized.normalizedUrl
      ),
      200
    );
  }

  try {
    const result = await runTextExtractionAndResolve(aiRunner, combinedText, {
      platform: normalized.platform,
      sourceLabel: normalized.sourceLabel,
      sourceUrl: normalized.normalizedUrl,
    });
    await saveReelCacheBestEffort(c, auth.db, normalized.normalizedUrl, result);
    return c.json(result, 200);
  } catch (error) {
    logEvent({
      level: 'error',
      event: 'reel_import_ai_failed',
      path: c.req.path,
      message: error instanceof Error ? error.message : 'AI extraction failed',
    });
    return jsonError(c, 502, 'Could not analyze this reel. Try pasting the caption or uploading a screenshot.');
  }
});

app.get('/api/import/reel/jobs/:jobId', async (c) => {
  const auth = await requireCloudAuth(c);
  if (!auth.ok) {
    return auth.response;
  }

  const jobId = c.req.param('jobId').trim();
  if (!isValidJobId(jobId)) {
    return jsonError(c, 400, 'Invalid job identifier.');
  }

  const rawUrl = c.req.query('url')?.trim() ?? '';
  const normalized: NormalizedReelUrl | null = rawUrl ? normalizeReelUrl(rawUrl) : null;
  if (!normalized) {
    return jsonError(c, 400, 'Invalid source URL.');
  }

  const rawCaption = c.req.query('caption') ?? '';
  const caption = rawCaption.trim().slice(0, MAX_PENDING_CAPTION_LENGTH);
  const jobToken = c.req.query('token')?.trim() ?? '';

  const tokenValid = await verifyReelJobToken(
    jobToken,
    {
      userId: auth.user.id,
      jobId,
      normalizedUrl: normalized.normalizedUrl,
      caption,
    },
    auth.secret
  );
  if (!tokenValid) {
    return jsonError(c, 400, 'Invalid or expired import job token.');
  }

  const cached = await getCachedReel(auth.db, normalized.normalizedUrl);
  if (cached) {
    return c.json(cached, 200);
  }

  const supadataApiKey = c.env.SUPADATA_API_KEY?.trim();
  const ai = c.env.AI;
  if (!supadataApiKey || !ai) {
    return jsonError(c, 503, 'Reel import is not configured.');
  }

  let pollResult;
  try {
    pollResult = await defaultTranscriptProvider.pollTranscript(jobId, supadataApiKey);
  } catch (error) {
    if (error instanceof ValidationError) {
      return jsonError(c, 400, error.message);
    }
    const safeMessage =
      error instanceof UpstreamError ? error.message : 'Unable to check transcription status.';
    logEvent({
      level: 'error',
      event: 'reel_import_poll_failed',
      path: c.req.path,
      message: safeMessage,
    });
    return jsonError(c, 502, safeMessage);
  }

  const platform: ReelPlatform = normalized.platform;
  const sourceLabel = normalized.sourceLabel;

  if (pollResult.status === 'pending') {
    const pending: ReelImportPending = {
      status: 'pending',
      jobId,
      jobToken,
      normalizedUrl: normalized.normalizedUrl,
      platform,
    };
    if (caption) {
      pending.caption = caption;
    }
    return c.json(pending, 202);
  }

  if (pollResult.status === 'failed') {
    return jsonError(
      c,
      502,
      'Could not transcribe this reel. Try pasting the caption or uploading a screenshot.'
    );
  }

  let combinedText = mergeCaptionAndTranscript(caption, pollResult.text ?? '');
  if (combinedText.length < MIN_PASTED_TEXT_LENGTH && !caption) {
    // Silent/music-only reel: fall back to metadata caption once.
    const fallbackCaption = await defaultTranscriptProvider.fetchMetadataCaption(
      normalized.normalizedUrl,
      supadataApiKey
    );
    combinedText = mergeCaptionAndTranscript(fallbackCaption, pollResult.text ?? '');
  }
  if (combinedText.length < MIN_PASTED_TEXT_LENGTH) {
    return c.json(
      buildEmptyTranscriptResult(platform, sourceLabel, normalized.normalizedUrl),
      200
    );
  }

  try {
    const result = await runTextExtractionAndResolve(toAiRunner(ai), combinedText, {
      platform,
      sourceLabel,
      sourceUrl: normalized.normalizedUrl,
    });
    await saveReelCacheBestEffort(c, auth.db, normalized.normalizedUrl, result);
    return c.json(result, 200);
  } catch (error) {
    logEvent({
      level: 'error',
      event: 'reel_import_job_ai_failed',
      path: c.req.path,
      message: error instanceof Error ? error.message : 'AI extraction failed',
    });
    return jsonError(c, 502, 'Could not analyze this reel. Try pasting the caption or uploading a screenshot.');
  }
});

app.post('/api/import/text', async (c) => {
  const auth = await requireCloudAuth(c);
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await readBoundedJson(c, MAX_IMPORT_TEXT_BODY_BYTES);
  if (!parsed.ok) {
    return jsonError(c, 400, parsed.error);
  }
  if (typeof parsed.data !== 'object' || parsed.data === null) {
    return jsonError(c, 400, 'Invalid import text payload.');
  }

  const payload = parsed.data as Record<string, unknown>;
  const rawText = typeof payload.text === 'string' ? payload.text.trim() : '';
  if (rawText.length < MIN_PASTED_TEXT_LENGTH) {
    return jsonError(
      c,
      400,
      `Please paste at least ${MIN_PASTED_TEXT_LENGTH} characters of text.`
    );
  }
  if (rawText.length > MAX_PASTED_TEXT_LENGTH) {
    return jsonError(
      c,
      400,
      `Pasted text must be at most ${MAX_PASTED_TEXT_LENGTH} characters.`
    );
  }

  const rawSourceUrl = typeof payload.sourceUrl === 'string' ? payload.sourceUrl.trim() : '';
  const normalizedSource = rawSourceUrl ? normalizeReelUrl(rawSourceUrl) : null;

  const ai = c.env.AI;
  if (!ai) {
    return jsonError(c, 503, 'Text import is not configured.');
  }

  const quota = await checkAndIncrementDailyQuota(auth.db, auth.user.id, DAILY_IMPORT_LIMIT);
  if (!quota.allowed) {
    return jsonError(
      c,
      429,
      `Daily import limit reached (${DAILY_IMPORT_LIMIT} imports per day). Try again tomorrow.`
    );
  }

  try {
    const result = await runTextExtractionAndResolve(toAiRunner(ai), rawText, {
      platform: normalizedSource?.platform ?? 'text',
      sourceLabel: normalizedSource?.sourceLabel ?? 'Pasted text',
      sourceUrl: normalizedSource?.normalizedUrl,
    });
    return c.json(result, 200);
  } catch (error) {
    logEvent({
      level: 'error',
      event: 'text_import_ai_failed',
      path: c.req.path,
      message: error instanceof Error ? error.message : 'AI extraction failed',
    });
    return jsonError(c, 502, 'Could not analyze the pasted text. Please try again.');
  }
});

app.post('/api/import/image', async (c) => {
  const auth = await requireCloudAuth(c);
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await readBoundedJson(c, MAX_IMPORT_IMAGE_BODY_BYTES);
  if (!parsed.ok) {
    return jsonError(c, 400, parsed.error);
  }
  if (typeof parsed.data !== 'object' || parsed.data === null) {
    return jsonError(c, 400, 'Invalid screenshot import payload.');
  }

  const payload = parsed.data as Record<string, unknown>;
  const imageBytesList: Uint8Array[] = [];

  if ('imagesBase64' in payload && payload.imagesBase64 !== undefined) {
    if (!Array.isArray(payload.imagesBase64) || payload.imagesBase64.length === 0) {
      return jsonError(
        c,
        400,
        `Please upload 1 to ${MAX_IMAGES_PER_IMPORT} valid JPEG, PNG, or WebP screenshots.`
      );
    }
    if (payload.imagesBase64.length > MAX_IMAGES_PER_IMPORT) {
      return jsonError(
        c,
        400,
        `You can upload at most ${MAX_IMAGES_PER_IMPORT} screenshots per import.`
      );
    }
    for (const entry of payload.imagesBase64) {
      const decoded = typeof entry === 'string' ? decodeAndValidateImageBase64(entry) : null;
      if (!decoded) {
        return jsonError(
          c,
          400,
          `Please upload valid JPEG, PNG, or WebP screenshots (max ${(MAX_IMAGE_BYTES / 1_000_000).toFixed(1)} MB each).`
        );
      }
      imageBytesList.push(decoded);
    }
  } else {
    const rawImage = typeof payload.imageBase64 === 'string' ? payload.imageBase64 : '';
    const imageBytes = decodeAndValidateImageBase64(rawImage);
    if (!imageBytes) {
      return jsonError(
        c,
        400,
        `Please upload a valid JPEG, PNG, or WebP screenshot (max ${(MAX_IMAGE_BYTES / 1_000_000).toFixed(1)} MB).`
      );
    }
    imageBytesList.push(imageBytes);
  }

  const note =
    typeof payload.note === 'string'
      ? payload.note.trim().slice(0, MAX_IMAGE_NOTE_LENGTH) || undefined
      : undefined;

  const ai = c.env.AI;
  if (!ai) {
    return jsonError(c, 503, 'Screenshot import is not configured.');
  }

  const quota = await checkAndIncrementDailyQuota(auth.db, auth.user.id, DAILY_IMPORT_LIMIT);
  if (!quota.allowed) {
    return jsonError(
      c,
      429,
      `Daily import limit reached (${DAILY_IMPORT_LIMIT} imports per day). Try again tomorrow.`
    );
  }

  try {
    const extraction = await extractMoviesFromImages(toAiRunner(ai), imageBytesList, note);
    let movies: MovieDetails[] = [];
    let matchMeta: Record<string, ReelMovieMatchMeta> = {};
    if (extraction.isMovieRelated && extraction.titles.length > 0) {
      const resolved = await resolveExtractedTitlesWithMeta(extraction.titles);
      movies = resolved.movies;
      matchMeta = resolved.matchMeta;
    }
    const result: ReelImportResult = {
      status: 'completed',
      isMovieRelated: extraction.isMovieRelated,
      reason: extraction.reason,
      platform: 'screenshot',
      sourceLabel: 'Screenshot',
      movies,
      cached: false,
      matchMode: extraction.matchMode,
    };
    if (Object.keys(matchMeta).length > 0) {
      result.matchMeta = matchMeta;
    }
    return c.json(result, 200);
  } catch (error) {
    logEvent({
      level: 'error',
      event: 'image_import_ai_failed',
      path: c.req.path,
      message: error instanceof Error ? error.message : 'Vision extraction failed',
    });
    return jsonError(c, 502, 'Could not analyze the screenshot. Please try again.');
  }
});

app.notFound(async (c) => {
  if (c.req.path.startsWith('/api/')) {
    return jsonError(c, 404, 'Not found');
  }
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text('Not found', 404);
});

export default app;
