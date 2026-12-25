import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { isValidImdbId } from '../shared/genres';
import type {
  ApiErrorResponse,
  AuthMeResponse,
  AuthSuccessResponse,
  AuthUser,
  MovieRecord,
  SearchApiResponse,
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

export interface Bindings {
  ASSETS?: Fetcher;
  DB?: D1Database;
  AUTH_SECRET?: string;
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
  status: 400 | 401 | 404 | 409 | 500 | 502 | 503,
  error: string
): Response {
  const body: ApiErrorResponse = { error };
  return c.json(body, status);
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
): Promise<{ ok: true; db: D1Database; user: AuthUser } | { ok: false; response: Response }> {
  const db = c.env.DB;
  const secret = c.env.AUTH_SECRET;
  if (!db || !secret) {
    return { ok: false, response: jsonError(c, 503, 'Cloud sync is not configured.') };
  }
  const user = await resolveSessionUser(c, db, secret);
  if (!user) {
    return { ok: false, response: jsonError(c, 401, 'Authentication required.') };
  }
  return { ok: true, db, user };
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
app.use('/api/movie/:imdbId', publicCorsMiddleware);
app.use('/api/auth/*', noStoreMiddleware);
app.use('/api/watchlist', noStoreMiddleware);
app.use('/api/watchlist/*', noStoreMiddleware);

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

app.get('/api/movie/:imdbId', async (c) => {
  const imdbId = c.req.param('imdbId').trim();
  if (!isValidImdbId(imdbId) && !isValidWikiId(imdbId)) {
    return jsonError(c, 400, 'Invalid movie identifier');
  }

  const title = c.req.query('title')?.trim().slice(0, MAX_PARAM_TITLE_LENGTH) || undefined;
  const year = parseOptionalYear(c.req.query('year'));
  const posterUrl = parseOptionalPoster(c.req.query('poster'));
  const cast = c.req.query('cast')?.trim().slice(0, MAX_PARAM_CAST_LENGTH) || undefined;

  const cache = getDefaultCache();
  const cacheKey = new Request(c.req.url, { method: 'GET' });
  if (cache) {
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
    });
    const response = c.json(details, 200, {
      'Cache-Control': `public, max-age=${MOVIE_CACHE_MAX_AGE}`,
    });

    putInCache(c, cache, cacheKey, response);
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
