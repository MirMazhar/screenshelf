import { describe, expect, it } from 'vitest';
import type { MovieDetails, MovieRecord } from '../../../shared/types.ts';
import { mergeEnrichedMovie, parseImportedMovies } from '../storage.ts';

describe('src/lib/storage metadata persistence & merge', () => {
  it('loads legacy records without mediaType so they remain eligible for backfill', () => {
    const json = JSON.stringify([
      {
        id: 'legacy-1',
        imdbId: 'tt1375666',
        title: 'Inception',
        year: 2010,
        posterUrl: null,
        synopsis: 'Old wiki text.',
        genres: ['Sci-Fi'],
        moods: ['mind-bender'],
        watched: false,
        addedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const { valid, skipped } = parseImportedMovies(json);
    expect(skipped).toBe(0);
    expect(valid).toHaveLength(1);
    expect(valid[0].mediaType).toBeUndefined();
    expect(valid[0].trailerUrl).toBeUndefined();
    expect(valid[0].seasonCount).toBeUndefined();
  });

  it('round-trips mediaType, canonical YouTube trailerUrl, and seasonCount, rejecting untrusted URLs', () => {
    const json = JSON.stringify([
      {
        id: 'series-1',
        imdbId: 'tt0903747',
        title: 'Breaking Bad',
        year: 2008,
        posterUrl: null,
        synopsis: 'A chemistry teacher turns to making meth.',
        genres: ['Drama', 'Crime'],
        mediaType: 'series',
        trailerUrl: 'https://youtu.be/HhesaQXLuRY?si=123',
        seasonCount: 5,
        watched: true,
        addedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'bad-trailer-1',
        title: 'Evil Film',
        year: 2020,
        genres: ['Other'],
        mediaType: 'movie',
        trailerUrl: 'javascript:alert(1)',
        seasonCount: 999,
        watched: false,
        addedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'bad-host-1',
        title: 'Bad Host Film',
        year: 2021,
        genres: ['Drama'],
        mediaType: 'invalid-type',
        trailerUrl: 'https://evil.example/watch?v=HhesaQXLuRY',
        watched: false,
        addedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const { valid } = parseImportedMovies(json);
    expect(valid[0].mediaType).toBe('series');
    expect(valid[0].trailerUrl).toBe('https://www.youtube.com/watch?v=HhesaQXLuRY');
    expect(valid[0].seasonCount).toBe(5);

    expect(valid[1].mediaType).toBe('movie');
    expect(valid[1].trailerUrl).toBeNull();
    expect(valid[1].seasonCount).toBeUndefined();

    expect(valid[2].mediaType).toBeUndefined();
    expect(valid[2].trailerUrl).toBeNull();
  });

  it('mergeEnrichedMovie fills new metadata while preserving watched status, notes, and custom genres', () => {
    const existing: MovieRecord = {
      id: 'm1',
      imdbId: 'tt1375666',
      title: 'Inception',
      year: 2010,
      posterUrl: null,
      synopsis: 'Old credit-heavy wiki sentence.',
      genres: ['Thriller'],
      moods: ['mind-bender', 'edge-of-seat'],
      sourceNote: 'Friend Ali recommended',
      watched: true,
      addedAt: '2026-01-01T00:00:00.000Z',
      watchedAt: '2026-02-01T00:00:00.000Z',
    };

    const details: MovieDetails = {
      imdbId: 'tt1375666',
      title: 'Inception',
      year: 2010,
      posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
      synopsis: 'A thief steals secrets through dream-sharing technology.',
      genres: ['Sci-Fi', 'Action'],
      moods: ['mind-bender', 'edge-of-seat', 'late-night'],
      runtimeMinutes: 148,
      director: 'Christopher Nolan',
      cast: 'Leonardo DiCaprio',
      wikipediaUrl: null,
      mediaType: 'movie',
      trailerUrl: 'https://www.youtube.com/watch?v=YoHD9XEInc0',
      seasonCount: null,
    };

    const merged = mergeEnrichedMovie(existing, details);
    expect(merged.id).toBe('m1');
    expect(merged.watched).toBe(true);
    expect(merged.watchedAt).toBe('2026-02-01T00:00:00.000Z');
    expect(merged.sourceNote).toBe('Friend Ali recommended');
    expect(merged.genres).toEqual(['Thriller']);
    expect(merged.synopsis).toBe('A thief steals secrets through dream-sharing technology.');
    expect(merged.posterUrl).toBe('https://image.tmdb.org/t/p/w500/poster.jpg');
    expect(merged.runtimeMinutes).toBe(148);
    expect(merged.mediaType).toBe('movie');
    expect(merged.trailerUrl).toBe('https://www.youtube.com/watch?v=YoHD9XEInc0');
    expect(merged.director).toBe('Christopher Nolan');
  });

  it('mergeEnrichedMovie upgrades Other genres and attaches imdbId for manual entries', () => {
    const existing: MovieRecord = {
      id: 'manual-1',
      title: 'Past Lives',
      year: 2023,
      posterUrl: null,
      synopsis: '',
      genres: ['Other'],
      moods: [],
      watched: false,
      addedAt: '2026-01-01T00:00:00.000Z',
    };

    const details: MovieDetails = {
      imdbId: 'tt13238346',
      title: 'Past Lives',
      year: 2023,
      posterUrl: 'https://image.tmdb.org/t/p/w500/pastlives.jpg',
      synopsis: 'Two childhood friends reconnect in New York decades later.',
      genres: ['Drama', 'Romance'],
      moods: ['feel-good', 'deep-moving', 'late-night'],
      runtimeMinutes: 106,
      director: 'Celine Song',
      cast: 'Greta Lee, Teo Yoo',
      wikipediaUrl: null,
      mediaType: 'movie',
      trailerUrl: 'https://www.youtube.com/watch?v=kA244xewjcI',
      seasonCount: null,
    };

    const merged = mergeEnrichedMovie(existing, details);
    expect(merged.imdbId).toBe('tt13238346');
    expect(merged.genres).toEqual(['Drama', 'Romance']);
    expect(merged.moods).toEqual(['feel-good', 'deep-moving', 'late-night']);
    expect(merged.runtimeMinutes).toBe(106);
  });

  it('mergeEnrichedMovie preserves existing trailerUrl and seasonCount when fallback returns null', () => {
    const existing: MovieRecord = {
      id: 'series-keep',
      imdbId: 'tt0903747',
      title: 'Breaking Bad',
      year: 2008,
      posterUrl: null,
      synopsis: 'A chemistry teacher turns to manufacturing.',
      genres: ['Drama', 'Crime'],
      moods: ['edge-of-seat', 'deep-moving'],
      runtimeMinutes: 56,
      mediaType: 'series',
      trailerUrl: 'https://www.youtube.com/watch?v=VFkjBy2b50Q',
      seasonCount: 5,
      watched: false,
      addedAt: '2026-01-01T00:00:00.000Z',
    };

    const fallbackDetails: MovieDetails = {
      imdbId: 'tt0903747',
      title: 'Breaking Bad',
      year: 2008,
      posterUrl: null,
      synopsis: '',
      genres: ['Drama'],
      moods: ['deep-moving'],
      runtimeMinutes: null,
      director: null,
      cast: '',
      wikipediaUrl: 'https://en.wikipedia.org/wiki/Breaking_Bad',
      mediaType: 'series',
      trailerUrl: null,
      seasonCount: null,
    };

    const merged = mergeEnrichedMovie(existing, fallbackDetails);
    expect(merged.trailerUrl).toBe('https://www.youtube.com/watch?v=VFkjBy2b50Q');
    expect(merged.seasonCount).toBe(5);
    expect(merged.runtimeMinutes).toBe(56);
    expect(merged.synopsis).toBe('A chemistry teacher turns to manufacturing.');
    expect(merged.wikipediaUrl).toBe('https://en.wikipedia.org/wiki/Breaking_Bad');
  });
});
