import type { MovieDetails, SearchApiResponse, SearchCandidate } from '../../shared/types.ts';

function getFriendlyNetworkError(err: unknown, fallback: string): string {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 'You appear to be offline. Try again once connected or add manually.';
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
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
