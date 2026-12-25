import type {
  AuthMeResponse,
  AuthSuccessResponse,
  AuthUser,
  MovieDetails,
  MovieRecord,
  SearchApiResponse,
  SearchCandidate,
  WatchlistMergeResponse,
  WatchlistResponse,
} from '../../shared/types.ts';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function getFriendlyNetworkError(err: unknown, fallback: string): string {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 'You appear to be offline. Try again once connected or add manually.';
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

async function readJsonSafe(res: Response): Promise<unknown> {
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return null;
  }
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function extractErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const value = (data as { error?: unknown }).error;
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return fallback;
}

async function requestJson<T>(
  url: string,
  init: RequestInit = {},
  fallbackError = 'Request failed. Please try again.'
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (init.body != null && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const res = await fetch(url, {
      ...init,
      credentials: 'same-origin',
      headers,
    });

    const data = await readJsonSafe(res);

    if (!res.ok) {
      throw new ApiError(res.status, extractErrorMessage(data, fallbackError));
    }

    return data as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof ApiError) {
      throw err;
    }
    throw new Error(getFriendlyNetworkError(err, fallbackError));
  }
}

export async function searchMoviesApi(
  query: string,
  signal?: AbortSignal
): Promise<SearchCandidate[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
      signal,
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });

    if (!res.ok) {
      throw new Error('Movie lookup is temporarily unavailable. You can add manually.');
    }

    const data = (await res.json()) as SearchApiResponse;
    return Array.isArray(data.results) ? data.results : [];
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new Error(getFriendlyNetworkError(err, 'Could not search right now. Try adding manually.'));
  }
}

export async function fetchMovieDetailsApi(
  candidate: SearchCandidate,
  signal?: AbortSignal
): Promise<MovieDetails> {
  const params = new URLSearchParams();
  params.set('title', candidate.title);
  if (candidate.year != null) params.set('year', String(candidate.year));
  if (candidate.posterUrl) params.set('poster', candidate.posterUrl);
  if (candidate.cast) params.set('cast', candidate.cast);

  const targetId = encodeURIComponent(candidate.imdbId);

  try {
    const res = await fetch(`/api/movie/${targetId}?${params.toString()}`, {
      signal,
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });

    if (!res.ok) {
      throw new Error('Could not load full movie details.');
    }

    return (await res.json()) as MovieDetails;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new Error(getFriendlyNetworkError(err, 'Could not load movie details right now.'));
  }
}

export async function getCurrentUserApi(): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>(
    '/api/auth/me',
    { method: 'GET' },
    'Could not check account status.'
  );
}

export async function registerApi(username: string, password: string): Promise<AuthUser> {
  const data = await requestJson<AuthSuccessResponse>(
    '/api/auth/register',
    {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    },
    'Could not create account. Please try again.'
  );
  return data.user;
}

export async function loginApi(username: string, password: string): Promise<AuthUser> {
  const data = await requestJson<AuthSuccessResponse>(
    '/api/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    },
    'Could not sign in. Check your username and password.'
  );
  return data.user;
}

export async function logoutApi(): Promise<void> {
  await requestJson<{ ok: true }>(
    '/api/auth/logout',
    { method: 'POST' },
    'Could not sign out right now.'
  );
}

export async function fetchWatchlistApi(): Promise<MovieRecord[]> {
  const data = await requestJson<WatchlistResponse>(
    '/api/watchlist',
    { method: 'GET' },
    'Could not load your cloud watchlist.'
  );
  return Array.isArray(data?.movies) ? data.movies : [];
}

export async function upsertCloudMovieApi(movie: MovieRecord): Promise<MovieRecord> {
  const data = await requestJson<{ movie: MovieRecord }>(
    `/api/watchlist/movies/${encodeURIComponent(movie.id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(movie),
    },
    'Could not save changes to the cloud.'
  );
  return data.movie;
}

export async function deleteCloudMovieApi(movieId: string): Promise<void> {
  await requestJson<{ ok: true }>(
    `/api/watchlist/movies/${encodeURIComponent(movieId)}`,
    { method: 'DELETE' },
    'Could not remove movie from the cloud.'
  );
}

export async function mergeCloudMoviesApi(movies: MovieRecord[]): Promise<WatchlistMergeResponse> {
  return requestJson<WatchlistMergeResponse>(
    '/api/watchlist/merge',
    {
      method: 'POST',
      body: JSON.stringify({ movies }),
    },
    'Could not sync your local watchlist with the cloud.'
  );
}
