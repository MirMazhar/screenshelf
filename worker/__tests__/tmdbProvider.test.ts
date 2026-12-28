import { describe, expect, it, vi } from 'vitest';
import {
  fetchTmdbByImdbId,
  fetchTmdbByTitle,
  pickBestYouTubeTrailer,
} from '../tmdbProvider';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('worker/tmdbProvider', () => {
  it('ranks official YouTube Trailer > Trailer > official Teaser > Teaser and rejects invalid keys', () => {
    expect(
      pickBestYouTubeTrailer([
        { site: 'Vimeo', key: 'YoHD9XEInc0', type: 'Trailer', official: true, iso_639_1: 'en' },
        { site: 'YouTube', key: 'bad', type: 'Trailer', official: true, iso_639_1: 'en' },
        { site: 'YouTube', key: 'CLIP1234567', type: 'Clip', official: true, iso_639_1: 'en' },
        { site: 'YouTube', key: 'TEASER12345', type: 'Teaser', official: true, iso_639_1: 'en' },
        { site: 'YouTube', key: 'TRAIL_FR_12', type: 'Trailer', official: false, iso_639_1: 'fr' },
        { site: 'YouTube', key: 'YoHD9XEInc0', type: 'Trailer', official: true, iso_639_1: 'en' },
      ])
    ).toBe('https://www.youtube.com/watch?v=YoHD9XEInc0');

    expect(
      pickBestYouTubeTrailer([
        { site: 'YouTube', key: 'TEASER_EN11', type: 'Teaser', official: true, iso_639_1: 'en' },
        { site: 'YouTube', key: 'TEASER_FR11', type: 'Teaser', official: false, iso_639_1: 'fr' },
      ])
    ).toBe('https://www.youtube.com/watch?v=TEASER_EN11');

    expect(
      pickBestYouTubeTrailer([
        { site: 'YouTube', key: 'CLIP1234567', type: 'Featurette', official: true },
      ])
    ).toBeNull();
    expect(pickBestYouTubeTrailer(undefined)).toBeNull();
  });

  it('uses api_key query param for v3 keys and Bearer header for v4 JWT tokens', async () => {
    const v3Fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ movie_results: [{ id: 27205 }], tv_results: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 27205,
          title: 'Inception',
          release_date: '2010-07-15',
          overview: 'Cobb, a skilled thief who commits corporate espionage by infiltrating the subconscious of his targets, is offered a chance to regain his old life.',
          poster_path: '/9gk7adHYeDvHkCSEqAvQNLV5Uge.jpg',
          runtime: 148,
          genres: [{ name: 'Action' }, { name: 'Science Fiction' }],
          videos: {
            results: [
              { site: 'YouTube', key: 'YoHD9XEInc0', type: 'Trailer', official: true, iso_639_1: 'en' },
            ],
          },
          credits: {
            crew: [{ job: 'Director', name: 'Christopher Nolan' }],
            cast: [
              { name: 'Leonardo DiCaprio' },
              { name: 'Joseph Gordon-Levitt' },
              { name: 'Elliot Page' },
              { name: 'Tom Hardy' },
              { name: 'Ken Watanabe' },
            ],
          },
        })
      );

    const v3Key = 'a'.repeat(32);
    const result = await fetchTmdbByImdbId('tt1375666', v3Key, 'movie', v3Fetch);
    expect(String(v3Fetch.mock.calls[0]?.[0])).toContain(`api_key=${v3Key}`);
    expect(result).toEqual({
      title: 'Inception',
      year: 2010,
      posterUrl: 'https://image.tmdb.org/t/p/w500/9gk7adHYeDvHkCSEqAvQNLV5Uge.jpg',
      synopsis:
        'Cobb, a skilled thief who commits corporate espionage by infiltrating the subconscious of his targets, is offered a chance to regain his old life.',
      genres: ['Action', 'Sci-Fi'],
      runtimeMinutes: 148,
      director: 'Christopher Nolan',
      cast: 'Leonardo DiCaprio, Joseph Gordon-Levitt, Elliot Page, Tom Hardy',
      mediaType: 'movie',
      trailerUrl: 'https://www.youtube.com/watch?v=YoHD9XEInc0',
      seasonCount: null,
    });

    const v4Fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ movie_results: [], tv_results: [] }));
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.payload.sig';
    const empty = await fetchTmdbByImdbId('tt9999999', jwt, undefined, v4Fetch);
    expect(empty).toBeNull();
    const calledUrl = String(v4Fetch.mock.calls[0]?.[0]);
    const calledInit = v4Fetch.mock.calls[0]?.[1];
    expect(calledUrl).not.toContain('api_key=');
    expect((calledInit?.headers as Record<string, string>)?.Authorization).toBe(`Bearer ${jwt}`);
  });

  it('fetches TV series metadata with season count, episode runtime, creators, and null trailer when missing', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          movie_results: [],
          tv_results: [{ id: 1396 }],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 1396,
          name: 'Breaking Bad',
          first_air_date: '2008-01-20',
          overview: 'A chemistry teacher diagnosed with inoperable lung cancer turns to manufacturing and selling methamphetamine.',
          poster_path: '/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
          number_of_seasons: 5,
          episode_run_time: [47],
          genres: [{ name: 'Drama' }, { name: 'Crime' }],
          created_by: [{ name: 'Vince Gilligan' }],
          videos: { results: [] },
          credits: {
            cast: [{ name: 'Bryan Cranston' }, { name: 'Aaron Paul' }],
          },
        })
      );

    const result = await fetchTmdbByImdbId('tt0903747', 'b'.repeat(32), 'series', fetchMock);
    expect(result).toEqual({
      title: 'Breaking Bad',
      year: 2008,
      posterUrl: 'https://image.tmdb.org/t/p/w500/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
      synopsis:
        'A chemistry teacher diagnosed with inoperable lung cancer turns to manufacturing and selling methamphetamine.',
      genres: ['Drama', 'Crime'],
      runtimeMinutes: 47,
      director: 'Vince Gilligan',
      cast: 'Bryan Cranston, Aaron Paul',
      mediaType: 'series',
      trailerUrl: null,
      seasonCount: 5,
    });
  });

  it('uses /search/multi ranking to look up titles without an IMDb ID and ignores bad poster paths', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          results: [
            { id: 999, media_type: 'person', name: 'Past Lives Person' },
            {
              id: 100,
              media_type: 'movie',
              title: 'Past Lives Remake',
              release_date: '2015-01-01',
              popularity: 90,
            },
            {
              id: 666277,
              media_type: 'movie',
              title: 'Past Lives',
              release_date: '2023-06-02',
              popularity: 40,
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 666277,
          title: 'Past Lives',
          release_date: '2023-06-02',
          overview: 'Nora and Hae Sung, two deeply connected childhood friends, are wrested apart after her family emigrates from South Korea.',
          poster_path: '/../../evil.jpg',
          runtime: 106,
          genres: [{ name: 'Drama' }, { name: 'Romance' }],
          videos: {
            results: [
              { site: 'YouTube', key: 'kA244xewjcI', type: 'Trailer', official: true, iso_639_1: 'en' },
            ],
          },
          credits: {
            crew: [{ job: 'Director', name: 'Celine Song' }],
            cast: [{ name: 'Greta Lee' }, { name: 'Teo Yoo' }],
          },
        })
      );

    const result = await fetchTmdbByTitle('Past Lives', 2023, 'c'.repeat(32), 'movie', fetchMock);
    expect(result?.title).toBe('Past Lives');
    expect(result?.posterUrl).toBeNull();
    expect(result?.runtimeMinutes).toBe(106);
    expect(result?.trailerUrl).toBe('https://www.youtube.com/watch?v=kA244xewjcI');
  });
});
