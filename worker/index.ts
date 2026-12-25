import { Hono } from 'hono';
import type { Context } from 'hono';
import { isValidImdbId } from '../shared/genres';
import type { ApiErrorResponse, SearchApiResponse } from '../shared/types';
import {
  UpstreamError,
  ValidationError,
  fetchMovieDetails,
  isValidWikiId,
  searchMovies,
} from './movieProvider';

export interface Bindings {
  ASSETS?: Fetcher;
}

const SEARCH_CACHE_MAX_AGE = 3600;
const MOVIE_CACHE_MAX_AGE = 86400;
const MAX_SEARCH_QUERY_LENGTH = 100;
const MAX_PARAM_TITLE_LENGTH = 200;
const MAX_PARAM_CAST_LENGTH = 500;
const MAX_PARAM_POSTER_LENGTH = 1000;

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
  status: 400 | 404 | 500 | 502,
  error: string
): Response {
  const body: ApiErrorResponse = { error };
  return c.json(body, status);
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

export const app = new Hono<{ Bindings: Bindings }>();

app.use('/api/*', async (c, next) => {
  const start = Date.now();
  const corsHeaders = createCorsHeaders();

  if (c.req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  await next();

  for (const [key, value] of Object.entries(corsHeaders)) {
    c.res.headers.set(key, value);
  }

  logEvent({
    level: c.res.status >= 500 ? 'error' : c.res.status >= 400 ? 'warn' : 'info',
    event: 'api_request',
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    durationMs: Date.now() - start,
  });
});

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
