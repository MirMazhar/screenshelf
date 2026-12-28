import { describe, expect, it, vi } from 'vitest';
import { app } from '../index';
import { ValidationError, fetchMovieDetails, isValidWikiId, searchMovies } from '../movieProvider';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('worker/movieProvider', () => {
  it('parses IMDb suggestions, excludes games/non-tt IDs, sorts movies first, and resizes posters', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        d: [
          {
            id: 'nm0000138',
            l: 'Leonardo DiCaprio',
            q: 'actor',
          },
          {
            id: 'tt1111111',
            l: 'Inception Game',
            y: 2011,
            qid: 'videoGame',
            q: 'video game',
          },
          {
            id: 'tt2222222',
            l: 'Inception Series',
            y: 2020,
            qid: 'tvSeries',
            q: 'TV series',
            s: 'Actor A',
          },
          {
            id: 'tt1375666',
            l: 'Inception',
            y: 2010,
            qid: 'movie',
            q: 'feature',
            s: 'Leonardo DiCaprio, Joseph Gordon-Levitt',
            i: {
              imageUrl: 'https://m.media-amazon.com/images/M/TEST._V1_.jpg',
            },
          },
          {
            id: 'tt3333333',
            l: 'Inception Short',
            y: 2010,
            qid: 'short',
            q: 'short',
          },
        ],
      })
    );

    const results = await searchMovies('inception', fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.imdbId)).toEqual(['tt1375666', 'tt3333333', 'tt2222222']);
    expect(results[0]).toEqual({
      imdbId: 'tt1375666',
      title: 'Inception',
      year: 2010,
      posterUrl: 'https://m.media-amazon.com/images/M/TEST._V1_UX500_.jpg',
      cast: 'Leonardo DiCaprio, Joseph Gordon-Levitt',
      kind: 'movie',
      source: 'imdb',
    });
  });

  it('falls back to Wikipedia search when IMDb returns zero hits', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ d: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          query: {
            search: [
              { title: 'Drishyam (2013 film)', snippet: 'A 2013 Indian Malayalam thriller film.' },
              { title: 'Drishyam 2', snippet: 'A 2021 sequel.' },
            ],
          },
        })
      );

    const results = await searchMovies('drishyam', fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(results[0]).toEqual({
      imdbId: 'wiki:Drishyam_(2013_film)',
      title: 'Drishyam',
      year: 2013,
      posterUrl: null,
      cast: '',
      kind: 'movie',
      source: 'wikipedia',
    });
  });

  it('skips IMDb and searches Wikipedia directly for non-ASCII queries', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        query: {
          search: [{ title: 'Spirited Away', snippet: 'A 2001 Japanese animated film.' }],
        },
      })
    );

    const results = await searchMovies('千と千尋の神隠し', fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('en.wikipedia.org/w/api.php');
    expect(results[0]?.source).toBe('wikipedia');
  });

  it('rejects malformed IMDb IDs to prevent SPARQL injection', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    await expect(
      fetchMovieDetails({ imdbId: 'tt1375666" } UNION { ?x ?y ?z #' }, fetchMock)
    ).rejects.toBeInstanceOf(ValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enriches movie details with Wikidata SPARQL and Wikipedia REST summary', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          results: {
            bindings: [
              {
                filmLabel: { value: 'Inception' },
                duration: { value: '148' },
                genres: { value: 'science fiction film|heist film|action film' },
                directors: { value: 'Christopher Nolan' },
                article: { value: 'https://en.wikipedia.org/wiki/Inception' },
              },
            ],
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          title: 'Inception',
          extract:
            'Inception is a 2010 science fiction action film. A thief steals corporate secrets through dream-sharing technology. He is tasked with planting an idea in a CEO mind.',
          thumbnail: { source: 'https://upload.wikimedia.org/thumb.jpg' },
          content_urls: {
            desktop: { page: 'https://en.wikipedia.org/wiki/Inception' },
          },
        })
      );

    const details = await fetchMovieDetails(
      {
        imdbId: 'tt1375666',
        title: 'Inception',
        year: 2010,
        posterUrl: 'https://m.media-amazon.com/images/M/INC._V1_.jpg',
        cast: 'Leonardo DiCaprio',
      },
      fetchMock
    );

    expect(details).toEqual({
      imdbId: 'tt1375666',
      title: 'Inception',
      year: 2010,
      posterUrl: 'https://m.media-amazon.com/images/M/INC._V1_UX500_.jpg',
      synopsis:
        'Inception is a 2010 science fiction action film. A thief steals corporate secrets through dream-sharing technology. He is tasked with planting an idea in a CEO mind.',
      genres: ['Sci-Fi', 'Crime', 'Thriller', 'Action'],
      moods: ['mind-bender', 'edge-of-seat', 'late-night'],
      runtimeMinutes: 148,
      director: 'Christopher Nolan',
      cast: 'Leonardo DiCaprio',
      wikipediaUrl: 'https://en.wikipedia.org/wiki/Inception',
      mediaType: 'movie',
      trailerUrl: null,
      seasonCount: null,
    });
  });

  it('uses TMDB first when tmdbApiKey is provided and skips slow Wikidata SPARQL', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ movie_results: [{ id: 27205 }], tv_results: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 27205,
          title: 'Inception',
          release_date: '2010-07-15',
          overview: 'A thief who steals corporate secrets through dream-sharing technology is given the inverse task of planting an idea.',
          poster_path: '/9gk7adHYeDvHkCSEqAvQNLV5Uge.jpg',
          runtime: 148,
          genres: [{ name: 'Science Fiction' }, { name: 'Action' }],
          videos: {
            results: [
              { site: 'YouTube', key: 'YoHD9XEInc0', type: 'Trailer', official: true, iso_639_1: 'en' },
            ],
          },
          credits: {
            crew: [{ job: 'Director', name: 'Christopher Nolan' }],
            cast: [{ name: 'Leonardo DiCaprio' }],
          },
        })
      );

    const details = await fetchMovieDetails(
      { imdbId: 'tt1375666', tmdbApiKey: 'a'.repeat(32), kind: 'movie' },
      fetchMock
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('api.themoviedb.org/3/find/tt1375666');
    expect(details.mediaType).toBe('movie');
    expect(details.trailerUrl).toBe('https://www.youtube.com/watch?v=YoHD9XEInc0');
    expect(details.runtimeMinutes).toBe(148);
    expect(details.seasonCount).toBeNull();
  });

  it('falls back to Wikidata/Wikipedia when TMDB request fails', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('TMDB timeout'))
      .mockResolvedValueOnce(
        jsonResponse({
          results: {
            bindings: [
              {
                filmLabel: { value: 'Inception' },
                duration: { value: '148' },
                genres: { value: 'science fiction film' },
                directors: { value: 'Christopher Nolan' },
                article: { value: 'https://en.wikipedia.org/wiki/Inception' },
              },
            ],
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          title: 'Inception',
          extract: 'Inception is a 2010 science fiction film.',
          content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Inception' } },
        })
      );

    const details = await fetchMovieDetails(
      { imdbId: 'tt1375666', tmdbApiKey: 'a'.repeat(32) },
      fetchMock
    );

    expect(details.title).toBe('Inception');
    expect(details.runtimeMinutes).toBe(148);
    expect(details.mediaType).toBe('movie');
    expect(details.trailerUrl).toBeNull();
  });

  it('degrades gracefully to Wikipedia search fallback when Wikidata fails', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('SPARQL timeout'))
      .mockResolvedValueOnce(
        jsonResponse({
          query: {
            search: [{ title: '3 Idiots', snippet: '2009 Indian Hindi comedy-drama film.' }],
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          title: '3 Idiots',
          extract:
            '3 Idiots is a 2009 Indian Hindi-language coming-of-age comedy-drama film directed by Rajkumar Hirani. Two friends go looking for a long lost companion.',
          originalimage: { source: 'https://upload.wikimedia.org/3idiots.jpg' },
          content_urls: {
            desktop: { page: 'https://en.wikipedia.org/wiki/3_Idiots' },
          },
        })
      );

    const details = await fetchMovieDetails(
      { imdbId: 'tt1187043', title: '3 Idiots', year: 2009 },
      fetchMock
    );

    expect(details.title).toBe('3 Idiots');
    expect(details.genres).toEqual(['Drama', 'Comedy']);
    expect(details.moods).toEqual(['feel-good', 'deep-moving']);
    expect(details.runtimeMinutes).toBeNull();
    expect(details.director).toBeNull();
    expect(details.posterUrl).toBe('https://upload.wikimedia.org/3idiots.jpg');
  });

  it('supports direct wiki: movie detail lookups without calling Wikidata', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        title: 'Drishyam (2013 film)',
        extract: 'Drishyam is a 2013 Indian Malayalam-language crime thriller film directed by Jeethu Joseph.',
        thumbnail: { source: 'https://upload.wikimedia.org/drishyam.jpg' },
        content_urls: {
          desktop: { page: 'https://en.wikipedia.org/wiki/Drishyam_(2013_film)' },
        },
      })
    );

    const details = await fetchMovieDetails({ imdbId: 'wiki:Drishyam_(2013_film)' }, fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/rest_v1/page/summary/');
    expect(details.title).toBe('Drishyam');
    expect(details.year).toBe(2013);
    expect(details.genres).toEqual(['Crime', 'Thriller']);
    expect(details.moods).toEqual(['mind-bender', 'edge-of-seat']);
  });

  it('rejects traversal, arbitrary URL, and empty wiki: identifiers', async () => {
    const badIds = [
      'wiki:..%2F..%2Fw%2Fapi.php',
      'wiki:../../secret',
      'wiki:..',
      'wiki:.',
      'wiki:/etc/passwd',
      'wiki:foo%5Cbar',
      'wiki:foo%3Fx%3D1',
      'wiki:foo%23frag',
      'wiki:https%3A%2F%2Fevil.example%2Fx',
      'wiki:%20%20',
      'wiki:',
    ];
    for (const id of badIds) {
      expect(isValidWikiId(id), `expected ${id} to be rejected`).toBe(false);
    }

    const fetchMock = vi.fn<typeof fetch>();
    await expect(
      fetchMovieDetails({ imdbId: 'wiki:..%2F..%2Fw%2Fapi.php' }, fetchMock)
    ).rejects.toBeInstanceOf(ValidationError);
    expect(fetchMock).not.toHaveBeenCalled();

    // Legitimate title with parentheses or slash still passes
    expect(isValidWikiId('wiki:Drishyam_(2013_film)')).toBe(true);
    expect(isValidWikiId('wiki:Face%2FOff')).toBe(true);
  });

  it('ignores spoofed Wikipedia article hostnames from Wikidata and sanitizes javascript: URLs', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          results: {
            bindings: [
              {
                filmLabel: { value: 'Test Film' },
                genres: { value: 'drama' },
                article: { value: 'https://evilen.wikipedia.org/wiki/Evil' },
              },
            ],
          },
        })
      )
      .mockResolvedValueOnce(jsonResponse({ query: { search: [] } }));

    const details = await fetchMovieDetails({ imdbId: 'tt1234567' }, fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('en.wikipedia.org/w/api.php');
    expect(String(fetchMock.mock.calls[1]?.[0])).not.toContain('evilen.wikipedia.org');
    expect(details.wikipediaUrl).toBeNull();

    const wikiFetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        title: 'Test Film',
        extract: 'Test Film is a 2020 drama film.',
        content_urls: {
          desktop: { page: 'javascript:alert(1)' },
        },
      })
    );
    const wikiDetails = await fetchMovieDetails({ imdbId: 'wiki:Test_Film' }, wikiFetchMock);
    expect(wikiDetails.wikipediaUrl).toBe('https://en.wikipedia.org/wiki/Test_Film');
  });
});

describe('worker/index Hono routes', () => {
  it('returns ok payload for GET /api/health', async () => {
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string; timestamp: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe('screenshelf');
    expect(typeof body.timestamp).toBe('string');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('returns 400 for invalid IMDb ID on GET /api/movie/:imdbId', async () => {
    const res = await app.request('/api/movie/not-an-imdb-id');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Invalid movie identifier');
  });

  it('returns 400 for empty or oversized search query', async () => {
    const emptyRes = await app.request('/api/search?q=');
    expect(emptyRes.status).toBe(400);

    const longRes = await app.request(`/api/search?q=${'a'.repeat(101)}`);
    expect(longRes.status).toBe(400);
  });

  it('returns JSON 404 for unknown /api/* paths', async () => {
    const res = await app.request('/api/does-not-exist');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Not found');
  });

  it('handles OPTIONS preflight on /api/*', async () => {
    const res = await app.request('/api/search', { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS');
  });

  it('returns 400 when GET /api/movie/lookup is missing title', async () => {
    const res = await app.request('/api/movie/lookup');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Query parameter "title" is required');
  });
});
