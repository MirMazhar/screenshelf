import { describe, expect, it } from 'vitest';
import {
  YOUTUBE_ID_PATTERN,
  buildCanonicalYouTubeUrl,
  buildYouTubeEmbedUrl,
  buildYouTubeThumbnailUrl,
  buildYouTubeTrailerSearchUrl,
  extractYouTubeId,
  formatDurationSummary,
  formatRuntime,
  formatSeasonCount,
  mapSearchKindToMediaType,
} from '../format';

describe('shared/format', () => {
  it('formats runtimes with spaced hours and minutes', () => {
    expect(formatRuntime(90)).toBe('1 h 30 m');
    expect(formatRuntime(128)).toBe('2 h 8 m');
    expect(formatRuntime(120)).toBe('2 h');
    expect(formatRuntime(45)).toBe('45 m');
    expect(formatRuntime(59.6)).toBe('1 h');
    expect(formatRuntime(0)).toBeNull();
    expect(formatRuntime(-15)).toBeNull();
    expect(formatRuntime(Number.NaN)).toBeNull();
    expect(formatRuntime(Number.POSITIVE_INFINITY)).toBeNull();
    expect(formatRuntime(null)).toBeNull();
    expect(formatRuntime(undefined)).toBeNull();
  });

  it('formats season counts with singular/plural labels', () => {
    expect(formatSeasonCount(1)).toBe('1 season');
    expect(formatSeasonCount(5)).toBe('5 seasons');
    expect(formatSeasonCount(0)).toBeNull();
    expect(formatSeasonCount(-2)).toBeNull();
    expect(formatSeasonCount(Number.NaN)).toBeNull();
    expect(formatSeasonCount(null)).toBeNull();
  });

  it('formats duration summaries for movies and series (detail and card variants)', () => {
    expect(
      formatDurationSummary({ mediaType: 'movie', runtimeMinutes: 148, seasonCount: null }, 'detail')
    ).toBe('2 h 28 m');
    expect(
      formatDurationSummary({ mediaType: 'movie', runtimeMinutes: 90 }, 'card')
    ).toBe('1 h 30 m');
    expect(
      formatDurationSummary({ runtimeMinutes: 128 }, 'card')
    ).toBe('2 h 8 m');
    expect(
      formatDurationSummary({ mediaType: 'series', seasonCount: 5, runtimeMinutes: 47 }, 'detail')
    ).toBe('5 seasons · 47 m/ep');
    expect(
      formatDurationSummary({ mediaType: 'series', seasonCount: 5, runtimeMinutes: 47 }, 'card')
    ).toBe('5 seasons');
    expect(
      formatDurationSummary({ mediaType: 'series', seasonCount: null, runtimeMinutes: 45 }, 'card')
    ).toBe('45 m/ep');
    expect(
      formatDurationSummary({ mediaType: 'series', seasonCount: 1, runtimeMinutes: null }, 'detail')
    ).toBe('1 season');
    expect(
      formatDurationSummary({ mediaType: 'series', seasonCount: null, runtimeMinutes: null }, 'detail')
    ).toBeNull();
  });

  it('extracts valid 11-char YouTube IDs and rejects untrusted/malformed URLs', () => {
    expect(YOUTUBE_ID_PATTERN.test('YoHD9XEInc0')).toBe(true);
    expect(extractYouTubeId('https://www.youtube.com/watch?v=YoHD9XEInc0')).toBe('YoHD9XEInc0');
    expect(extractYouTubeId('https://youtube.com/watch?t=10&v=YoHD9XEInc0')).toBe('YoHD9XEInc0');
    expect(extractYouTubeId('https://m.youtube.com/watch?v=YoHD9XEInc0')).toBe('YoHD9XEInc0');
    expect(extractYouTubeId('https://youtu.be/YoHD9XEInc0?si=abc')).toBe('YoHD9XEInc0');
    expect(extractYouTubeId('https://www.youtube-nocookie.com/embed/YoHD9XEInc0?autoplay=1')).toBe('YoHD9XEInc0');
    expect(extractYouTubeId('https://www.youtube.com/shorts/YoHD9XEInc0')).toBe('YoHD9XEInc0');

    expect(extractYouTubeId('javascript:alert(1)')).toBeNull();
    expect(extractYouTubeId('https://evil.example/watch?v=YoHD9XEInc0')).toBeNull();
    expect(extractYouTubeId('https://youtube.com.evil.example/watch?v=YoHD9XEInc0')).toBeNull();
    expect(extractYouTubeId('https://www.youtube.com/watch?v=short')).toBeNull();
    expect(extractYouTubeId('https://www.youtube.com/watch?v=too_long_id_123')).toBeNull();
    expect(extractYouTubeId('https://www.youtube.com/results?search_query=test')).toBeNull();
    expect(extractYouTubeId(null)).toBeNull();
    expect(extractYouTubeId('')).toBeNull();
  });

  it('builds canonical YouTube URLs, thumbnails, embeds, and search fallback URLs', () => {
    expect(buildCanonicalYouTubeUrl('YoHD9XEInc0')).toBe('https://www.youtube.com/watch?v=YoHD9XEInc0');
    expect(buildCanonicalYouTubeUrl('invalid')).toBeNull();
    expect(buildYouTubeThumbnailUrl('YoHD9XEInc0')).toBe('https://i.ytimg.com/vi/YoHD9XEInc0/hqdefault.jpg');
    expect(buildYouTubeEmbedUrl('YoHD9XEInc0')).toBe(
      'https://www.youtube-nocookie.com/embed/YoHD9XEInc0?autoplay=1&rel=0'
    );
    expect(buildYouTubeTrailerSearchUrl('Past Lives', 2023)).toBe(
      'https://www.youtube.com/results?search_query=Past%20Lives%202023%20official%20trailer'
    );
    expect(buildYouTubeTrailerSearchUrl('Dune')).toBe(
      'https://www.youtube.com/results?search_query=Dune%20official%20trailer'
    );
  });

  it('maps search candidate kinds to movie or series', () => {
    expect(mapSearchKindToMediaType('series')).toBe('series');
    expect(mapSearchKindToMediaType('movie')).toBe('movie');
    expect(mapSearchKindToMediaType('tvMovie')).toBe('movie');
    expect(mapSearchKindToMediaType('short')).toBe('movie');
    expect(mapSearchKindToMediaType('other')).toBe('movie');
  });
});
