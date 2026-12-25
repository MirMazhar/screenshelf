import { describe, expect, it } from 'vitest';
import {
  CANONICAL_GENRES,
  MOODS,
  deriveMoods,
  extractGenresFromText,
  isValidImdbId,
  normalizeGenres,
  resizeImdbPoster,
  trimSynopsis,
} from '../genres';

describe('shared/genres', () => {
  it('exposes all 19 canonical genres and 5 moods', () => {
    expect(CANONICAL_GENRES).toHaveLength(19);
    expect(MOODS).toHaveLength(5);
    expect(MOODS.map((m) => m.id)).toEqual([
      'feel-good',
      'mind-bender',
      'edge-of-seat',
      'deep-moving',
      'late-night',
    ]);
  });

  it('normalizes compound and free-form genre labels accurately', () => {
    expect(normalizeGenres(['comedy drama'])).toEqual(['Comedy', 'Drama']);
    expect(normalizeGenres(['romantic comedy'])).toEqual(['Romance', 'Comedy']);
    expect(normalizeGenres(['science fiction film'])).toEqual(['Sci-Fi']);
    expect(normalizeGenres(['musical film'])).toEqual(['Musical']);
    expect(normalizeGenres(['coming-of-age film', 'dramedy'])).toEqual(['Drama', 'Comedy']);
    expect(normalizeGenres(['psychological thriller', 'crime thriller'])).toEqual([
      'Thriller',
      'Crime',
    ]);
    expect(normalizeGenres(['animated film', 'biographical film'])).toEqual([
      'Animation',
      'Biography',
    ]);
    expect(normalizeGenres(['heist film', 'neo-noir'])).toEqual(['Crime', 'Thriller', 'Mystery']);
    expect(normalizeGenres(['buddy film', 'superhero film'])).toEqual([
      'Comedy',
      'Action',
      'Adventure',
    ]);
  });

  it('ignores regional noise, deduplicates, caps at 4, and falls back to Other', () => {
    expect(normalizeGenres(['bollywood', 'hindi', 'indian'])).toEqual(['Other']);
    expect(normalizeGenres([])).toEqual(['Other']);
    expect(
      normalizeGenres(['action', 'adventure', 'sci-fi', 'thriller', 'crime', 'drama'])
    ).toEqual(['Action', 'Adventure', 'Sci-Fi', 'Thriller']);
    expect(normalizeGenres(['drama', 'bollywood', 'drama'])).toEqual(['Drama']);
  });

  it('derives moods from intersecting genres', () => {
    expect(deriveMoods(['Comedy', 'Drama'])).toEqual(['feel-good', 'deep-moving']);
    expect(deriveMoods(['Comedy', 'Drama', 'Thriller'])).toEqual([
      'mind-bender',
      'edge-of-seat',
      'deep-moving',
    ]);
    expect(deriveMoods(['Animation', 'Comedy', 'Horror'])).toEqual([
      'feel-good',
      'edge-of-seat',
      'late-night',
    ]);
    expect(deriveMoods(['Sci-Fi', 'Thriller'])).toEqual([
      'mind-bender',
      'edge-of-seat',
      'late-night',
    ]);
    expect(deriveMoods(['Other'])).toEqual([]);
  });

  it('extracts genres from Wikipedia lead sentences without credit noise', () => {
    expect(
      extractGenresFromText(
        '3 Idiots is a 2009 Indian Hindi-language coming-of-age comedy-drama film written, edited and directed by Rajkumar Hirani.'
      )
    ).toEqual(['Drama', 'Comedy']);
    expect(
      extractGenresFromText(
        'Inception is a 2010 science fiction action heist film written and directed by Christopher Nolan.'
      )
    ).toEqual(['Sci-Fi', 'Action', 'Crime', 'Thriller']);
    expect(extractGenresFromText('')).toEqual(['Other']);
  });

  it('resizes Amazon/IMDb poster URLs and leaves non-Amazon URLs untouched', () => {
    const imdbUrl = 'https://m.media-amazon.com/images/M/MV5BMjAxMzY3NjcxNF5BMl5BanBnXkFtZTcwNTI5OTM0Mw@@._V1_.jpg';
    expect(resizeImdbPoster(imdbUrl)).toBe(
      'https://m.media-amazon.com/images/M/MV5BMjAxMzY3NjcxNF5BMl5BanBnXkFtZTcwNTI5OTM0Mw@@._V1_UX500_.jpg'
    );
    expect(
      resizeImdbPoster(
        'https://m.media-amazon.com/images/M/ABC._V1_QL75_UX190_CR0,0,190,281_.jpg',
        400
      )
    ).toBe('https://m.media-amazon.com/images/M/ABC._V1_UX400_.jpg');

    const wikiUrl = 'https://upload.wikimedia.org/wikipedia/en/a/ab/Poster.jpg';
    expect(resizeImdbPoster(wikiUrl, 500)).toBe(wikiUrl);
  });

  it('validates IMDb IDs and rejects injection attempts', () => {
    expect(isValidImdbId('tt1375666')).toBe(true);
    expect(isValidImdbId('tt0111161')).toBe(true);
    expect(isValidImdbId('tt1234567890')).toBe(true);

    expect(isValidImdbId('tt1234')).toBe(false);
    expect(isValidImdbId('nm0000138')).toBe(false);
    expect(isValidImdbId('tt1375666" . } UNION { ?s ?p ?o #')).toBe(false);
    expect(isValidImdbId("tt1375666'")).toBe(false);
    expect(isValidImdbId('wiki:3_Idiots')).toBe(false);
    expect(isValidImdbId('')).toBe(false);
  });

  it('trims synopses cleanly to at most 3 sentences under maxChars', () => {
    const raw =
      '<p>3 Idiots (Hindi: थ्री इडियट्स) is a 2009 film. Two friends search for their lost companion. They recall college memories along the way. This fourth sentence should be dropped.</p>';
    expect(trimSynopsis(raw, 260)).toBe(
      '3 Idiots is a 2009 film. Two friends search for their lost companion. They recall college memories along the way.'
    );

    const veryLong =
      'A remarkably detailed opening sentence that describes a sweeping multi-generational journey across continents, oceans, and decades with memorable characters and soaring stakes.';
    const trimmed = trimSynopsis(veryLong, 90);
    expect(trimmed.length).toBeLessThanOrEqual(90);
    expect(trimmed.endsWith('…')).toBe(true);
  });
});
