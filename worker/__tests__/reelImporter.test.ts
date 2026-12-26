import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MovieDetails, ReelImportPending, ReelImportResult } from '../../shared/types';
import { SESSION_COOKIE_NAME } from '../auth';
import { app } from '../index';
import type { Bindings } from '../index';
import {
  DAILY_IMPORT_LIMIT,
  MAX_IMAGE_BYTES,
  MAX_SCENE_GUESSES,
  REEL_CACHE_TTL_MS,
  SupadataTranscriptProvider,
  TEXT_MODEL,
  VISION_MODEL,
  decodeAndValidateImageBase64,
  extractMoviesFromImage,
  extractMoviesFromImages,
  getCachedReel,
  isValidJobId,
  normalizeReelUrl,
  parseAiExtractionJson,
  resolveExtractedTitles,
  saveCachedReel,
  signReelJobToken,
  verifyReelJobToken,
} from '../reelImporter';
import type { AiRunner } from '../reelImporter';

interface StoredUser {
  id: string;
  username: string;
  password_hash: string;
  created_at: string;
}

interface StoredReelCache {
  url_key: string;
  platform: string;
  is_movie_related: number;
  reason: string;
  movies_json: string;
  created_at: string;
}

interface MockD1Bundle {
  db: D1Database;
  reelCache: Map<string, StoredReelCache>;
  usage: Map<string, number>;
}

function createMockD1(): MockD1Bundle {
  const users = new Map<string, StoredUser>();
  const reelCache = new Map<string, StoredReelCache>();
  const usage = new Map<string, number>();

  const makeStatement = (sql: string, bound: unknown[] = []): D1PreparedStatement => {
    const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();

    const statement = {
      bind: (...values: unknown[]) => makeStatement(sql, values),
      first: async <T = Record<string, unknown>>() => {
        if (normalized.startsWith('select id, username from users where id = ?')) {
          const user = users.get(String(bound[0]));
          return user ? ({ id: user.id, username: user.username } as T) : null;
        }
        if (normalized.startsWith('select id, username, password_hash from users where username = ?')) {
          const target = String(bound[0]).toLowerCase();
          for (const user of users.values()) {
            if (user.username.toLowerCase() === target) {
              return { ...user } as T;
            }
          }
          return null;
        }
        if (normalized.includes('from reel_cache where url_key = ?')) {
          const row = reelCache.get(String(bound[0]));
          return row ? ({ ...row } as T) : null;
        }
        if (normalized.startsWith('insert into reel_import_usage')) {
          const [userId, dayUtc, limit] = bound as [string, string, number];
          const key = `${userId}::${dayUtc}`;
          const current = usage.get(key) ?? 0;
          if (current >= limit) {
            return null;
          }
          const next = current + 1;
          usage.set(key, next);
          return { request_count: next } as T;
        }
        if (normalized.startsWith('select request_count from reel_import_usage')) {
          const [userId, dayUtc] = bound as [string, string];
          const key = `${userId}::${dayUtc}`;
          if (!usage.has(key)) {
            return null;
          }
          return { request_count: usage.get(key) } as T;
        }
        throw new Error(`Unsupported mock D1 first() query: ${sql}`);
      },
      all: async () => {
        throw new Error(`Unsupported mock D1 all() query: ${sql}`);
      },
      run: async () => {
        if (normalized.startsWith('insert into users')) {
          const [id, username, passwordHash, createdAt] = bound as [string, string, string, string];
          users.set(id, { id, username, password_hash: passwordHash, created_at: createdAt });
          return { success: true, meta: { changes: 1 } } as D1Result;
        }
        if (normalized.startsWith('insert into reel_cache')) {
          const [urlKey, platform, isMovieRelated, reason, moviesJson, createdAt] = bound as [
            string,
            string,
            number,
            string,
            string,
            string,
          ];
          reelCache.set(urlKey, {
            url_key: urlKey,
            platform,
            is_movie_related: isMovieRelated,
            reason,
            movies_json: moviesJson,
            created_at: createdAt,
          });
          return { success: true, meta: { changes: 1 } } as D1Result;
        }
        throw new Error(`Unsupported mock D1 run() query: ${sql}`);
      },
      raw: async () => [],
    };

    return statement as unknown as D1PreparedStatement;
  };

  return {
    db: {
      prepare: (sql: string) => makeStatement(sql),
      batch: async (stmts: D1PreparedStatement[]) => Promise.all(stmts.map((s) => s.run())),
    } as unknown as D1Database,
    reelCache,
    usage,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

function makeEnrichmentFetch(
  overrides?: (url: string, init?: RequestInit) => Response | Promise<Response> | null
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (overrides) {
      const handled = await overrides(url, init);
      if (handled) {
        return handled;
      }
    }

    if (url.includes('v3.sg.media-imdb.com/suggestion/')) {
      if (url.includes('inception')) {
        return new Response(
          JSON.stringify({
            d: [
              {
                id: 'tt1375666',
                l: 'Inception',
                y: 2010,
                q: 'feature',
                qid: 'movie',
                s: 'Leonardo DiCaprio, Joseph Gordon-Levitt',
                i: { imageUrl: 'https://m.media-amazon.com/images/M/INC._V1_.jpg' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('interstellar')) {
        return new Response(
          JSON.stringify({
            d: [
              {
                id: 'tt0816692',
                l: 'Interstellar',
                y: 2014,
                q: 'feature',
                qid: 'movie',
                s: 'Matthew McConaughey, Anne Hathaway',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ d: [] }), { status: 200 });
    }

    if (url.includes('query.wikidata.org/sparql')) {
      const isInception = url.includes('tt1375666');
      return new Response(
        JSON.stringify({
          results: {
            bindings: [
              {
                filmLabel: { value: isInception ? 'Inception' : 'Interstellar' },
                duration: { value: isInception ? '148' : '169' },
                genres: { value: 'Science fiction|Thriller' },
                directors: { value: 'Christopher Nolan' },
                article: {
                  value: isInception
                    ? 'https://en.wikipedia.org/wiki/Inception'
                    : 'https://en.wikipedia.org/wiki/Interstellar_(film)',
                },
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('en.wikipedia.org/api/rest_v1/page/summary/')) {
      const isInception = url.includes('Inception');
      return new Response(
        JSON.stringify({
          title: isInception ? 'Inception' : 'Interstellar (film)',
          extract: isInception
            ? 'A thief enters dreams to plant an idea in a corporate executive.'
            : 'A team of explorers travel through a wormhole in space.',
          content_urls: {
            desktop: {
              page: isInception
                ? 'https://en.wikipedia.org/wiki/Inception'
                : 'https://en.wikipedia.org/wiki/Interstellar_(film)',
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: 'unexpected url' }), { status: 404 });
  }) as typeof fetch;
}

async function registerAndGetCookie(
  env: Bindings,
  username = 'importer_user'
): Promise<{ cookie: string; userId: string }> {
  const res = await app.request(
    'https://screenshelf.example/api/auth/register',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'strong-password-123' }),
    },
    env
  );
  if (res.status !== 201) {
    throw new Error(`Expected 201 from register, got ${res.status}`);
  }
  const setCookie = res.headers.get('set-cookie') ?? '';
  const pair = setCookie.split(';')[0];
  if (!pair.startsWith(`${SESSION_COOKIE_NAME}=`)) {
    throw new Error(`Missing session cookie in ${setCookie}`);
  }
  const body = (await res.json()) as { user: { id: string; username: string } };
  return { cookie: pair, userId: body.user.id };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('normalizeReelUrl', () => {
  it('accepts allowlisted platforms and strips tracking params and fragments', () => {
    expect(
      normalizeReelUrl(
        'https://www.instagram.com/reel/DhVn_ZeSiGC/?utm_source=ig_web_button_share_sheet&cnvx=MzRlODBiNWFlZA=='
      )
    ).toEqual({
      normalizedUrl: 'https://www.instagram.com/reel/DhVn_ZeSiGC',
      platform: 'instagram',
      sourceLabel: 'Instagram reel',
    });

    expect(
      normalizeReelUrl(
        'https://www.instagram.com/reel/ABC123/?igsh=xyz&utm_source=ig_web_copy_link#top'
      )
    ).toEqual({
      normalizedUrl: 'https://www.instagram.com/reel/ABC123',
      platform: 'instagram',
      sourceLabel: 'Instagram reel',
    });

    expect(
      normalizeReelUrl(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc&feature=share&utm_medium=social&t=12'
      )
    ).toEqual({
      normalizedUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      platform: 'youtube',
      sourceLabel: 'YouTube video',
    });

    expect(normalizeReelUrl('https://youtu.be/dQw4w9WgXcQ?si=12345')).toEqual({
      normalizedUrl: 'https://youtu.be/dQw4w9WgXcQ',
      platform: 'youtube',
      sourceLabel: 'YouTube video',
    });

    expect(normalizeReelUrl('https://vm.tiktok.com/ZMj12345/?fbclid=abc&ref=1')).toEqual({
      normalizedUrl: 'https://vm.tiktok.com/ZMj12345',
      platform: 'tiktok',
      sourceLabel: 'TikTok video',
    });

    expect(normalizeReelUrl('https://x.com/user/status/123456?s=20&t=abc')).toEqual({
      normalizedUrl: 'https://x.com/user/status/123456',
      platform: 'x',
      sourceLabel: 'X post',
    });

    expect(normalizeReelUrl('https://fb.watch/abc123/?fbclid=foo&share_id=bar')).toEqual({
      normalizedUrl: 'https://fb.watch/abc123',
      platform: 'facebook',
      sourceLabel: 'Facebook video',
    });
  });

  it('rejects non-HTTPS, SSRF targets, credentials, lookalike domains, and root paths', () => {
    const badUrls = [
      'http://www.instagram.com/reel/ABC123',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://localhost/reel/ABC123',
      'https://127.0.0.1/reel/ABC123',
      'https://169.254.169.254/latest/meta-data',
      'https://evil.com/reel/ABC123',
      'https://instagram.com.evil.com/reel/ABC123',
      'https://user:pass@www.instagram.com/reel/ABC123',
      'https://www.instagram.com:8443/reel/ABC123',
      'https://www.instagram.com/',
      'https://www.instagram.com',
      'not a url',
    ];
    for (const url of badUrls) {
      expect(normalizeReelUrl(url)).toBeNull();
    }
  });
});

describe('isValidJobId', () => {
  it('validates allowed format and rejects traversal/malformed IDs', () => {
    expect(isValidJobId('job_1234-ABCD')).toBe(true);
    expect(isValidJobId('a'.repeat(128))).toBe(true);
    expect(isValidJobId('short')).toBe(false);
    expect(isValidJobId('a'.repeat(129))).toBe(false);
    expect(isValidJobId('../secret-job')).toBe(false);
    expect(isValidJobId('job/with/slash')).toBe(false);
    expect(isValidJobId('job?foo=bar')).toBe(false);
  });
});

describe('decodeAndValidateImageBase64', () => {
  it('accepts valid JPEG, PNG, and WebP data URLs and raw base64', () => {
    expect(
      decodeAndValidateImageBase64(`data:image/jpeg;base64,${bytesToBase64(VALID_JPEG)}`)
    ).toEqual(VALID_JPEG);
    expect(
      decodeAndValidateImageBase64(`data:image/png;base64,${bytesToBase64(VALID_PNG)}`)
    ).toEqual(VALID_PNG);
    expect(
      decodeAndValidateImageBase64(`data:image/webp;base64,${bytesToBase64(VALID_WEBP)}`)
    ).toEqual(VALID_WEBP);
    expect(decodeAndValidateImageBase64(bytesToBase64(VALID_PNG))).toEqual(VALID_PNG);
  });

  it('rejects invalid MIME, mismatched magic bytes, malformed base64, and oversized payloads', () => {
    const svg = bytesToBase64(new TextEncoder().encode('<svg></svg>'));
    expect(decodeAndValidateImageBase64(`data:image/svg+xml;base64,${svg}`)).toBeNull();
    expect(decodeAndValidateImageBase64(`data:text/plain;base64,${svg}`)).toBeNull();
    // Wrong magic bytes for declared MIME
    expect(
      decodeAndValidateImageBase64(`data:image/png;base64,${bytesToBase64(VALID_JPEG)}`)
    ).toBeNull();
    // Not valid image bytes
    expect(decodeAndValidateImageBase64(btoa('hello world'))).toBeNull();
    // Malformed base64
    expect(decodeAndValidateImageBase64('not!valid@base64')).toBeNull();
    expect(decodeAndValidateImageBase64('')).toBeNull();
    // Oversized (> 1.5 MB decoded)
    const oversized = new Uint8Array(MAX_IMAGE_BYTES + 16);
    oversized.set(VALID_JPEG);
    expect(
      decodeAndValidateImageBase64(`data:image/jpeg;base64,${bytesToBase64(oversized)}`)
    ).toBeNull();
  });
});

describe('parseAiExtractionJson', () => {
  it('parses clean JSON, fenced markdown JSON, and noisy wrapper text', () => {
    expect(
      parseAiExtractionJson(
        JSON.stringify({
          isMovieRelated: true,
          reason: 'Lists sci-fi movies.',
          titles: [{ title: 'Inception', year: 2010 }],
        })
      )
    ).toEqual({
      isMovieRelated: true,
      matchMode: 'explicit',
      reason: 'Lists sci-fi movies.',
      titles: [{ title: 'Inception', year: 2010 }],
    });

    const fenced =
      'Sure, here is the JSON:\n```json\n{"isMovieRelated":true,"reason":"Great list","titles":[{"title":"Dune","year":2021}]}\n```\nHope that helps!';
    expect(parseAiExtractionJson({ response: fenced })).toEqual({
      isMovieRelated: true,
      matchMode: 'explicit',
      reason: 'Great list',
      titles: [{ title: 'Dune', year: 2021 }],
    });

    const noisy = 'Result: {"isMovieRelated":false,"reason":"Cooking recipe","titles":[{"title":"Pasta"}]} done.';
    expect(parseAiExtractionJson(noisy)).toEqual({
      isMovieRelated: false,
      matchMode: 'explicit',
      reason: 'Cooking recipe',
      titles: [],
    });
  });

  it('parses scene-guess mode with confidence, clue, and 5-item cap', () => {
    const longClue = `Famous courtroom quote ${'x'.repeat(200)}`;
    const parsed = parseAiExtractionJson({
      isMovieRelated: true,
      matchMode: 'scene-guess',
      reason: 'Matches classic courtroom dialogue.',
      titles: [
        { title: 'A Few Good Men', year: 1992, confidence: 'high', clue: longClue },
        { title: '12 Angry Men', year: 1957, confidence: 'likely', clue: 'Jury room argument\nwith tension' },
        { title: 'My Cousin Vinny', year: 1992, confidence: 'possible', clue: 'Courtroom cross-examination' },
        { title: 'The Verdict', year: 1982, confidence: 'invalid' as string, clue: 'Boston trial drama' },
        { title: 'Primal Fear', year: 1996, confidence: 'possible', clue: 'Twist courtroom thriller' },
        { title: 'Michael Clayton', year: 2007, confidence: 'possible', clue: 'Should be capped out' },
      ],
    });

    expect(parsed.matchMode).toBe('scene-guess');
    expect(parsed.titles).toHaveLength(MAX_SCENE_GUESSES);
    expect(parsed.titles[0]).toEqual({
      title: 'A Few Good Men',
      year: 1992,
      confidence: 'high',
      clue: longClue.slice(0, 160),
    });
    expect(parsed.titles[1]).toEqual({
      title: '12 Angry Men',
      year: 1957,
      confidence: 'likely',
      clue: 'Jury room argument with tension',
    });
    expect(parsed.titles[3]).toEqual({
      title: 'The Verdict',
      year: 1982,
      clue: 'Boston trial drama',
    });
  });

  it('deduplicates titles, validates years, and caps at 10 titles', () => {
    const rawTitles = Array.from({ length: 14 }, (_, i) => ({
      title: `Movie ${i + 1}`,
      year: i === 0 ? 1700 : 2000 + i,
    }));
    rawTitles.unshift({ title: 'movie 1!', year: 2010 });

    const parsed = parseAiExtractionJson({
      isMovieRelated: true,
      reason: 'Top picks',
      titles: rawTitles,
    });
    expect(parsed.titles).toHaveLength(10);
    expect(parsed.titles[0]).toEqual({ title: 'movie 1!', year: 2010 });
    expect(parsed.titles[1]).toEqual({ title: 'Movie 2', year: 2001 });
  });

  it('throws on unparseable output', () => {
    expect(() => parseAiExtractionJson('no json here at all')).toThrow();
  });
});

describe('extractMoviesFromImage', () => {
  it('auto-accepts Meta license once on error 5016 and retries', async () => {
    const calls: Array<{ model: string; input: Record<string, unknown> }> = [];
    let visionCalls = 0;

    const ai: AiRunner = {
      run: async (model, input) => {
        calls.push({ model, input });
        if (model === VISION_MODEL) {
          if (input.prompt === 'agree') {
            return { response: 'License accepted.' };
          }
          visionCalls += 1;
          if (visionCalls === 1) {
            throw new Error('5016: Please agree to the Meta Llama 3.2 Vision license first.');
          }
          return { response: 'Inception (2010)\nInterstellar (2014)' };
        }
        if (model === TEXT_MODEL) {
          return {
            response: JSON.stringify({
              isMovieRelated: true,
              reason: 'Found two movies from the screenshot.',
              titles: [
                { title: 'Inception', year: 2010 },
                { title: 'Interstellar', year: 2014 },
              ],
            }),
          };
        }
        throw new Error(`Unexpected model: ${model}`);
      },
    };

    const result = await extractMoviesFromImage(ai, VALID_JPEG);
    expect(result.isMovieRelated).toBe(true);
    expect(result.titles).toHaveLength(2);
    expect(calls.map((c) => [c.model, c.input.prompt])).toEqual([
      [VISION_MODEL, expect.any(String)],
      [VISION_MODEL, 'agree'],
      [VISION_MODEL, expect.any(String)],
      [TEXT_MODEL, undefined],
    ]);
  });

  it('returns non-movie result when vision finds NO_MOVIE_TITLES', async () => {
    const ai: AiRunner = {
      run: async () => ({ response: 'NO_MOVIE_TITLES' }),
    };
    const result = await extractMoviesFromImage(ai, VALID_PNG);
    expect(result.isMovieRelated).toBe(false);
    expect(result.titles).toEqual([]);
  });

  it('extractMoviesFromImages combines 2 screenshots and hintText for scene-guess matches', async () => {
    let visionIndex = 0;
    let capturedTextPrompt = '';
    const ai: AiRunner = {
      run: async (model, input) => {
        if (model === VISION_MODEL) {
          visionIndex += 1;
          return {
            response:
              visionIndex === 1
                ? 'MOVIE_SCENE: Two detectives standing in a rain-soaked alley with flashlights.'
                : 'MOVIE_SCENE: Yellow cardboard box in an open desert field at sunset.',
          };
        }
        const messages = input.messages as Array<{ role: string; content: string }>;
        capturedTextPrompt = messages[1]?.content ?? '';
        return {
          response: JSON.stringify({
            isMovieRelated: true,
            matchMode: 'scene-guess',
            reason: 'Iconic desert box climax and rainy detective imagery.',
            titles: [
              {
                title: 'Se7en',
                year: 1995,
                confidence: 'high',
                clue: 'Rainy noir detectives and desert box finale',
              },
            ],
          }),
        };
      },
    };

    const result = await extractMoviesFromImages(ai, [VALID_JPEG, VALID_PNG], 'Brad Pitt movie');
    expect(visionIndex).toBe(2);
    expect(capturedTextPrompt).toContain('Screenshot 1:');
    expect(capturedTextPrompt).toContain('Screenshot 2:');
    expect(capturedTextPrompt).toContain('User clue: Brad Pitt movie');
    expect(result.isMovieRelated).toBe(true);
    expect(result.matchMode).toBe('scene-guess');
    expect(result.titles).toEqual([
      {
        title: 'Se7en',
        year: 1995,
        confidence: 'high',
        clue: 'Rainy noir detectives and desert box finale',
      },
    ]);
  });

  it('extractMoviesFromImages returns non-movie when all frames return NOT_MOVIE and no hint', async () => {
    const ai: AiRunner = {
      run: async () => ({ response: 'NOT_MOVIE' }),
    };
    const result = await extractMoviesFromImages(ai, [VALID_JPEG, VALID_PNG]);
    expect(result.isMovieRelated).toBe(false);
    expect(result.matchMode).toBe('explicit');
    expect(result.titles).toEqual([]);
  });
});

describe('classic title ranking', () => {
  it('picks popular 1995 Se7en with poster/cast over obscure 2016 entry when year is omitted', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('v3.sg.media-imdb.com/suggestion/')) {
        return new Response(
          JSON.stringify({
            d: [
              {
                id: 'tt0114369',
                l: 'Se7en',
                y: 1995,
                q: 'feature',
                qid: 'movie',
                s: 'Morgan Freeman, Brad Pitt',
                i: { imageUrl: 'https://m.media-amazon.com/images/M/SEVEN._V1_.jpg' },
              },
              {
                id: 'tt5999999',
                l: 'Se7en',
                y: 2016,
                q: 'feature',
                qid: 'movie',
                s: '',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('query.wikidata.org/sparql')) {
        return new Response(
          JSON.stringify({
            results: {
              bindings: [
                {
                  filmLabel: { value: 'Seven' },
                  duration: { value: '127' },
                  genres: { value: 'Thriller|Crime' },
                  directors: { value: 'David Fincher' },
                  article: { value: 'https://en.wikipedia.org/wiki/Seven_(1995_film)' },
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('en.wikipedia.org/api/rest_v1/page/summary/')) {
        return new Response(
          JSON.stringify({
            title: 'Seven (1995 film)',
            extract: 'Two detectives hunt a serial killer who uses the seven deadly sins.',
            content_urls: {
              desktop: { page: 'https://en.wikipedia.org/wiki/Seven_(1995_film)' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const movies = await resolveExtractedTitles([{ title: 'Se7en', year: null }], fetchMock);
    expect(movies).toHaveLength(1);
    expect(movies[0].imdbId).toBe('tt0114369');
    expect(movies[0].year).toBe(1995);
  });
});

describe('getCachedReel backwards compatibility', () => {
  it('reads both legacy JSON array rows and new envelope rows with matchMode and matchMeta', async () => {
    const mockDb = createMockD1();
    const movie: MovieDetails = {
      imdbId: 'tt1375666',
      title: 'Inception',
      year: 2010,
      posterUrl: null,
      synopsis: 'Dreams within dreams.',
      genres: ['Sci-Fi'],
      moods: ['mind-bender'],
      runtimeMinutes: 148,
      director: 'Christopher Nolan',
      cast: 'Leonardo DiCaprio',
      wikipediaUrl: null,
    };

    mockDb.reelCache.set('https://www.instagram.com/reel/LEGACY', {
      url_key: 'https://www.instagram.com/reel/LEGACY',
      platform: 'instagram',
      is_movie_related: 1,
      reason: 'Legacy row',
      movies_json: JSON.stringify([movie]),
      created_at: new Date().toISOString(),
    });

    const legacy = await getCachedReel(mockDb.db, 'https://www.instagram.com/reel/LEGACY');
    expect(legacy).not.toBeNull();
    expect(legacy?.movies).toHaveLength(1);
    expect(legacy?.matchMode).toBe('explicit');
    expect(legacy?.matchMeta).toBeUndefined();

    await saveCachedReel(mockDb.db, {
      urlKey: 'https://www.instagram.com/reel/SCENE',
      platform: 'instagram',
      isMovieRelated: true,
      reason: 'Scene guess row',
      movies: [movie],
      matchMode: 'scene-guess',
      matchMeta: {
        tt1375666: { confidence: 'likely', clue: 'Spinning top dream clue' },
      },
    });

    const modern = await getCachedReel(mockDb.db, 'https://www.instagram.com/reel/SCENE');
    expect(modern).not.toBeNull();
    expect(modern?.matchMode).toBe('scene-guess');
    expect(modern?.matchMeta).toEqual({
      tt1375666: { confidence: 'likely', clue: 'Spinning top dream clue' },
    });
  });
});

describe('SupadataTranscriptProvider', () => {
  const provider = new SupadataTranscriptProvider();

  it('handles sync 200 string and array chunks and async 202 jobId', async () => {
    const fetchStr = vi.fn(
      async () => new Response(JSON.stringify({ content: 'Watch Inception tonight!' }), { status: 200 })
    ) as typeof fetch;
    expect(
      await provider.startTranscript('https://www.instagram.com/reel/ABC', 'secret-key-xyz', fetchStr)
    ).toEqual({ status: 'completed', text: 'Watch Inception tonight!' });

    const fetchArr = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ content: [{ text: 'First line.' }, { text: 'Second line.' }] }),
          { status: 200 }
        )
    ) as typeof fetch;
    expect(
      await provider.startTranscript('https://www.instagram.com/reel/ABC', 'secret-key-xyz', fetchArr)
    ).toEqual({ status: 'completed', text: 'First line. Second line.' });

    const fetch202 = vi.fn(
      async () => new Response(JSON.stringify({ jobId: 'job_abc123456' }), { status: 202 })
    ) as typeof fetch;
    expect(
      await provider.startTranscript('https://www.instagram.com/reel/ABC', 'secret-key-xyz', fetch202)
    ).toEqual({ status: 'pending', jobId: 'job_abc123456' });
  });

  it('polls pending, completed, and failed jobs and never leaks API key on errors', async () => {
    const fetchPending = vi.fn(
      async () => new Response(JSON.stringify({ status: 'queued' }), { status: 200 })
    ) as typeof fetch;
    expect(await provider.pollTranscript('job_abc123456', 'secret-key-xyz', fetchPending)).toEqual({
      status: 'pending',
    });

    const fetchDone = vi.fn(
      async () =>
        new Response(JSON.stringify({ status: 'completed', content: 'Watch Interstellar.' }), {
          status: 200,
        })
    ) as typeof fetch;
    expect(await provider.pollTranscript('job_abc123456', 'secret-key-xyz', fetchDone)).toEqual({
      status: 'completed',
      text: 'Watch Interstellar.',
    });

    const fetchFail = vi.fn(
      async () =>
        new Response(JSON.stringify({ status: 'failed', error: 'No audio track' }), { status: 200 })
    ) as typeof fetch;
    expect(await provider.pollTranscript('job_abc123456', 'secret-key-xyz', fetchFail)).toEqual({
      status: 'failed',
      error: 'No audio track',
    });

    const fetch401 = vi.fn(
      async () => new Response('invalid key secret-key-xyz', { status: 401 })
    ) as typeof fetch;
    await expect(
      provider.startTranscript('https://www.instagram.com/reel/ABC', 'secret-key-xyz', fetch401)
    ).rejects.toThrow(/authentication failed/i);
    await expect(
      provider.startTranscript('https://www.instagram.com/reel/ABC', 'secret-key-xyz', fetch401)
    ).rejects.not.toThrow(/secret-key-xyz/);
  });

  it('fetches metadata captions best-effort and swallows errors', async () => {
    const fetchOk = vi.fn(
      async () =>
        new Response(JSON.stringify({ title: 'Best Sci-Fi', description: 'Watch Inception' }), {
          status: 200,
        })
    ) as typeof fetch;
    expect(
      await provider.fetchMetadataCaption('https://www.instagram.com/reel/ABC', 'key', fetchOk)
    ).toBe('Best Sci-Fi\nWatch Inception');

    const fetchFail = vi.fn(async () => new Response('error', { status: 500 })) as typeof fetch;
    expect(
      await provider.fetchMetadataCaption('https://www.instagram.com/reel/ABC', 'key', fetchFail)
    ).toBe('');
  });
});

describe('worker/index /api/import/* routes', () => {
  const secret = 'test-auth-secret-32-chars-minimum!';

  it('rejects unauthenticated requests with 401, no-store, and no wildcard CORS', async () => {
    const mockDb = createMockD1();
    const ai = { run: vi.fn() } as unknown as Ai;
    const env: Bindings = {
      DB: mockDb.db,
      AUTH_SECRET: secret,
      AI: ai,
      SUPADATA_API_KEY: 'supa-test-key',
    };

    const requests: Array<[string, RequestInit]> = [
      ['/api/import/reel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://www.instagram.com/reel/ABC123' }) }],
      ['/api/import/reel/jobs/job_12345678', { method: 'GET' }],
      ['/api/import/text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'You must watch Inception tonight!' }) }],
      ['/api/import/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ imageBase64: `data:image/jpeg;base64,${bytesToBase64(VALID_JPEG)}` }) }],
    ];

    for (const [path, init] of requests) {
      const res = await app.request(`https://screenshelf.example${path}`, init, env);
      expect(res.status).toBe(401);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }

    const optRes = await app.request('https://screenshelf.example/api/import/reel', { method: 'OPTIONS' }, env);
    expect(optRes.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(optRes.headers.get('Cache-Control')).toBe('no-store');
  });

  it('returns cached reel result without consuming quota or calling Supadata/AI', async () => {
    const mockDb = createMockD1();
    const cachedMovie: MovieDetails = {
      imdbId: 'tt1375666',
      title: 'Inception',
      year: 2010,
      posterUrl: null,
      synopsis: 'A thief enters dreams.',
      genres: ['Sci-Fi', 'Thriller'],
      moods: ['mind-bender', 'edge-of-seat', 'late-night'],
      runtimeMinutes: 148,
      director: 'Christopher Nolan',
      cast: 'Leonardo DiCaprio',
      wikipediaUrl: 'https://en.wikipedia.org/wiki/Inception',
    };

    mockDb.reelCache.set('https://www.instagram.com/reel/CACHED123', {
      url_key: 'https://www.instagram.com/reel/CACHED123',
      platform: 'instagram',
      is_movie_related: 1,
      reason: 'Cached sci-fi pick.',
      movies_json: JSON.stringify([cachedMovie]),
      created_at: new Date(Date.now() - REEL_CACHE_TTL_MS / 2).toISOString(),
    });

    const aiRun = vi.fn();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const env: Bindings = {
      DB: mockDb.db,
      AUTH_SECRET: secret,
      AI: { run: aiRun } as unknown as Ai,
      SUPADATA_API_KEY: 'supa-test-key',
    };
    const { cookie } = await registerAndGetCookie(env);

    const res = await app.request(
      'https://screenshelf.example/api/import/reel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          url: 'https://www.instagram.com/reel/CACHED123/?igsh=stripme&utm_source=ig',
        }),
      },
      env
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as ReelImportResult;
    expect(body.cached).toBe(true);
    expect(body.isMovieRelated).toBe(true);
    expect(body.movies).toHaveLength(1);
    expect(body.movies[0].imdbId).toBe('tt1375666');
    expect(mockDb.usage.size).toBe(0);
    expect(aiRun).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('handles sync 200 reel import, skips metadata call, and caches result in D1', async () => {
    const mockDb = createMockD1();
    let metadataCalls = 0;
    const fetchMock = makeEnrichmentFetch((url) => {
      if (url.startsWith('https://api.supadata.ai/v1/transcript?')) {
        return new Response(
          JSON.stringify({ content: 'Watch Inception if you love mind-bending sci-fi.' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('https://api.supadata.ai/v1/metadata?')) {
        metadataCalls += 1;
        return new Response(
          JSON.stringify({ title: 'Mind-bending films', description: 'Also check Interstellar' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return null;
    });
    vi.stubGlobal('fetch', fetchMock);

    const aiRun = vi.fn(async () => ({
      response: JSON.stringify({
        isMovieRelated: true,
        reason: 'Recommends sci-fi films.',
        titles: [
          { title: 'Inception', year: 2010 },
          { title: 'Interstellar', year: 2014 },
          { title: 'Inception', year: 2010 },
        ],
      }),
    }));

    const env: Bindings = {
      DB: mockDb.db,
      AUTH_SECRET: secret,
      AI: { run: aiRun } as unknown as Ai,
      SUPADATA_API_KEY: 'supa-test-key',
    };
    const { cookie } = await registerAndGetCookie(env);

    const res = await app.request(
      'https://screenshelf.example/api/import/reel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ url: 'https://www.instagram.com/reel/SYNC123/' }),
      },
      env
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as ReelImportResult;
    expect(body.status).toBe('completed');
    expect(body.cached).toBe(false);
    expect(body.isMovieRelated).toBe(true);
    expect(body.movies.map((m) => m.imdbId)).toEqual(['tt1375666', 'tt0816692']);
    expect(metadataCalls).toBe(0);
    expect(mockDb.reelCache.has('https://www.instagram.com/reel/SYNC123')).toBe(true);
  });

  it('falls back to metadata caption when transcript fails or is empty', async () => {
    const mockDb = createMockD1();
    let metadataCalls = 0;
    const fetchMock = makeEnrichmentFetch((url) => {
      if (url.startsWith('https://api.supadata.ai/v1/transcript?')) {
        return new Response(JSON.stringify({ content: '' }), { status: 200 });
      }
      if (url.startsWith('https://api.supadata.ai/v1/metadata?')) {
        metadataCalls += 1;
        return new Response(
          JSON.stringify({ title: 'Top pick', description: 'You must watch Inception tonight.' }),
          { status: 200 }
        );
      }
      return null;
    });
    vi.stubGlobal('fetch', fetchMock);

    const aiRun = vi.fn(async () => ({
      response: JSON.stringify({
        isMovieRelated: true,
        reason: 'Recommends Inception.',
        titles: [{ title: 'Inception', year: 2010 }],
      }),
    }));

    const env: Bindings = {
      DB: mockDb.db,
      AUTH_SECRET: secret,
      AI: { run: aiRun } as unknown as Ai,
      SUPADATA_API_KEY: 'supa-test-key',
    };
    const { cookie } = await registerAndGetCookie(env);

    const res = await app.request(
      'https://screenshelf.example/api/import/reel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ url: 'https://www.instagram.com/reel/SILENT123/' }),
      },
      env
    );

    expect(res.status).toBe(200);
    expect(metadataCalls).toBe(1);
    const body = (await res.json()) as ReelImportResult;
    expect(body.movies.map((m) => m.imdbId)).toEqual(['tt1375666']);
  });

  it('handles async 202 reel job start and GET polling lifecycle', async () => {
    const mockDb = createMockD1();
    let pollStep = 0;

    const fetchMock = makeEnrichmentFetch((url) => {
      if (url.startsWith('https://api.supadata.ai/v1/transcript?')) {
        return new Response(JSON.stringify({ jobId: 'job_async_9999' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('https://api.supadata.ai/v1/metadata?')) {
        return new Response(JSON.stringify({ title: 'Must watch', description: 'Top sci-fi pick' }), {
          status: 200,
        });
      }
      if (url === 'https://api.supadata.ai/v1/transcript/job_async_9999') {
        pollStep += 1;
        if (pollStep === 1) {
          return new Response(JSON.stringify({ status: 'active' }), { status: 200 });
        }
        return new Response(
          JSON.stringify({ status: 'completed', content: 'Definitely watch Inception tonight.' }),
          { status: 200 }
        );
      }
      if (url === 'https://api.supadata.ai/v1/transcript/job_failed_9999') {
        return new Response(JSON.stringify({ status: 'failed', error: 'broken' }), { status: 200 });
      }
      return null;
    });
    vi.stubGlobal('fetch', fetchMock);

    const aiRun = vi.fn(async () => ({
      response: JSON.stringify({
        isMovieRelated: true,
        reason: 'Recommends Inception.',
        titles: [{ title: 'Inception', year: 2010 }],
      }),
    }));

    const env: Bindings = {
      DB: mockDb.db,
      AUTH_SECRET: secret,
      AI: { run: aiRun } as unknown as Ai,
      SUPADATA_API_KEY: 'supa-test-key',
    };
    const { cookie } = await registerAndGetCookie(env);

    const startRes = await app.request(
      'https://screenshelf.example/api/import/reel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ url: 'https://www.tiktok.com/@creator/video/123456' }),
      },
      env
    );
    expect(startRes.status).toBe(202);
    const pendingBody = (await startRes.json()) as ReelImportPending;
    expect(pendingBody).toEqual({
      status: 'pending',
      jobId: 'job_async_9999',
      jobToken: expect.any(String),
      normalizedUrl: 'https://www.tiktok.com/@creator/video/123456',
      platform: 'tiktok',
    });

    const baseQuery = `token=${encodeURIComponent(pendingBody.jobToken)}&url=${encodeURIComponent(pendingBody.normalizedUrl)}&caption=${encodeURIComponent(pendingBody.caption ?? '')}`;

    // Rejects missing token, spoofed URL, spoofed caption, and cross-user reuse
    const missingToken = await app.request(
      `https://screenshelf.example/api/import/reel/jobs/job_async_9999?url=${encodeURIComponent(pendingBody.normalizedUrl)}`,
      { headers: { Cookie: cookie } },
      env
    );
    expect(missingToken.status).toBe(400);

    const spoofedUrl = await app.request(
      `https://screenshelf.example/api/import/reel/jobs/job_async_9999?token=${encodeURIComponent(pendingBody.jobToken)}&url=${encodeURIComponent('https://www.instagram.com/reel/SPOOFED123')}&caption=${encodeURIComponent(pendingBody.caption ?? '')}`,
      { headers: { Cookie: cookie } },
      env
    );
    expect(spoofedUrl.status).toBe(400);

    const spoofedCaption = await app.request(
      `https://screenshelf.example/api/import/reel/jobs/job_async_9999?token=${encodeURIComponent(pendingBody.jobToken)}&url=${encodeURIComponent(pendingBody.normalizedUrl)}&caption=Tampered`,
      { headers: { Cookie: cookie } },
      env
    );
    expect(spoofedCaption.status).toBe(400);

    const otherUser = await registerAndGetCookie(env, 'other_importer');
    const crossUserPoll = await app.request(
      `https://screenshelf.example/api/import/reel/jobs/job_async_9999?${baseQuery}`,
      { headers: { Cookie: otherUser.cookie } },
      env
    );
    expect(crossUserPoll.status).toBe(400);
    expect(mockDb.reelCache.size).toBe(0);

    const poll1 = await app.request(
      `https://screenshelf.example/api/import/reel/jobs/job_async_9999?${baseQuery}`,
      { headers: { Cookie: cookie } },
      env
    );
    expect(poll1.status).toBe(202);

    const poll2 = await app.request(
      `https://screenshelf.example/api/import/reel/jobs/job_async_9999?${baseQuery}`,
      { headers: { Cookie: cookie } },
      env
    );
    expect(poll2.status).toBe(200);
    const doneBody = (await poll2.json()) as ReelImportResult;
    expect(doneBody.isMovieRelated).toBe(true);
    expect(doneBody.movies[0].title).toBe('Inception');
    expect(mockDb.reelCache.has(pendingBody.normalizedUrl)).toBe(true);

    // Replaying completed job serves from cache without calling Supadata or AI again
    aiRun.mockClear();
    vi.mocked(fetchMock).mockClear();
    const replay = await app.request(
      `https://screenshelf.example/api/import/reel/jobs/job_async_9999?${baseQuery}`,
      { headers: { Cookie: cookie } },
      env
    );
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as ReelImportResult;
    expect(replayBody.cached).toBe(true);
    expect(aiRun).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    const failedUrl = 'https://www.tiktok.com/@creator/video/999999';
    const { userId: failedUserId } = otherUser;
    const failedToken = await signReelJobToken(
      { userId: failedUserId, jobId: 'job_failed_9999', normalizedUrl: failedUrl, caption: '' },
      secret
    );
    const pollFail = await app.request(
      `https://screenshelf.example/api/import/reel/jobs/job_failed_9999?token=${encodeURIComponent(failedToken)}&url=${encodeURIComponent(failedUrl)}`,
      { headers: { Cookie: otherUser.cookie } },
      env
    );
    expect(pollFail.status).toBe(502);
    expect(await pollFail.json()).toEqual({
      error: 'Could not transcribe this reel. Try pasting the caption or uploading a screenshot.',
    });

    // Expired token is rejected
    const expiredToken = await signReelJobToken(
      { userId: failedUserId, jobId: 'job_failed_9999', normalizedUrl: failedUrl, caption: '' },
      secret,
      Date.now() - 20 * 60 * 1000
    );
    expect(
      await verifyReelJobToken(
        expiredToken,
        { userId: failedUserId, jobId: 'job_failed_9999', normalizedUrl: failedUrl, caption: '' },
        secret
      )
    ).toBe(false);
  });

  it('returns non-movie verdict for non-movie text and enriched movies for movie text', async () => {
    const mockDb = createMockD1();
    vi.stubGlobal('fetch', makeEnrichmentFetch());

    const aiRun = vi.fn(async (_model: string, input: Record<string, unknown>) => {
      const messages = input.messages as Array<{ role: string; content: string }>;
      const userText = messages[1]?.content ?? '';
      if (userText.includes('pancakes')) {
        return {
          response: JSON.stringify({
            isMovieRelated: false,
            reason: 'This is a cooking recipe.',
            titles: [],
          }),
        };
      }
      return {
        response: JSON.stringify({
          isMovieRelated: true,
          reason: 'Recommends Inception.',
          titles: [{ title: 'Inception', year: 2010 }],
        }),
      };
    });

    const env: Bindings = {
      DB: mockDb.db,
      AUTH_SECRET: secret,
      AI: { run: aiRun } as unknown as Ai,
    };
    const { cookie } = await registerAndGetCookie(env);

    const nonMovieRes = await app.request(
      'https://screenshelf.example/api/import/text',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ text: 'How to make fluffy buttermilk pancakes in 10 minutes.' }),
      },
      env
    );
    expect(nonMovieRes.status).toBe(200);
    const nonMovieBody = (await nonMovieRes.json()) as ReelImportResult;
    expect(nonMovieBody.isMovieRelated).toBe(false);
    expect(nonMovieBody.movies).toEqual([]);

    const movieRes = await app.request(
      'https://screenshelf.example/api/import/text',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ text: '3 movies that blew my mind: Inception is number one.' }),
      },
      env
    );
    expect(movieRes.status).toBe(200);
    const movieBody = (await movieRes.json()) as ReelImportResult;
    expect(movieBody.isMovieRelated).toBe(true);
    expect(movieBody.movies).toHaveLength(1);
    expect(movieBody.movies[0].imdbId).toBe('tt1375666');
    expect(movieBody.movies[0].director).toBe('Christopher Nolan');
  });

  it('imports movies from screenshot via /api/import/image', async () => {
    const mockDb = createMockD1();
    vi.stubGlobal('fetch', makeEnrichmentFetch());

    const aiRun = vi.fn(async (model: string) => {
      if (model === VISION_MODEL) {
        return { response: 'TEXT_LIST: Interstellar (2014)' };
      }
      return {
        response: JSON.stringify({
          isMovieRelated: true,
          matchMode: 'explicit',
          reason: 'Detected Interstellar in screenshot.',
          titles: [{ title: 'Interstellar', year: 2014, confidence: 'high', clue: '' }],
        }),
      };
    });

    const env: Bindings = {
      DB: mockDb.db,
      AUTH_SECRET: secret,
      AI: { run: aiRun } as unknown as Ai,
    };
    const { cookie } = await registerAndGetCookie(env);

    const res = await app.request(
      'https://screenshelf.example/api/import/image',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          imageBase64: `data:image/webp;base64,${bytesToBase64(VALID_WEBP)}`,
          note: 'from my friends story',
        }),
      },
      env
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReelImportResult;
    expect(body.platform).toBe('screenshot');
    expect(body.isMovieRelated).toBe(true);
    expect(body.matchMode).toBe('explicit');
    expect(body.movies[0].title).toBe('Interstellar');

    // Accept 2 images via imagesBase64
    const twoRes = await app.request(
      'https://screenshelf.example/api/import/image',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          imagesBase64: [
            `data:image/webp;base64,${bytesToBase64(VALID_WEBP)}`,
            `data:image/png;base64,${bytesToBase64(VALID_PNG)}`,
          ],
          note: 'two frames from a reel',
        }),
      },
      env
    );
    expect(twoRes.status).toBe(200);
    const twoBody = (await twoRes.json()) as ReelImportResult;
    expect(twoBody.isMovieRelated).toBe(true);
    expect(twoBody.movies[0].title).toBe('Interstellar');

    // Reject 3 images with 400
    const threeRes = await app.request(
      'https://screenshelf.example/api/import/image',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          imagesBase64: [
            `data:image/webp;base64,${bytesToBase64(VALID_WEBP)}`,
            `data:image/png;base64,${bytesToBase64(VALID_PNG)}`,
            `data:image/jpeg;base64,${bytesToBase64(VALID_JPEG)}`,
          ],
        }),
      },
      env
    );
    expect(threeRes.status).toBe(400);
  });

  it('returns matchMode scene-guess and matchMeta for dialogue text via /api/import/text', async () => {
    const mockDb = createMockD1();
    vi.stubGlobal('fetch', makeEnrichmentFetch());

    const aiRun = vi.fn(async () => ({
      response: JSON.stringify({
        isMovieRelated: true,
        matchMode: 'scene-guess',
        reason: 'Matches dream-heist dialogue.',
        titles: [
          {
            title: 'Inception',
            year: 2010,
            confidence: 'high',
            clue: 'Dream extraction quote',
          },
        ],
      }),
    }));

    const env: Bindings = {
      DB: mockDb.db,
      AUTH_SECRET: secret,
      AI: { run: aiRun } as unknown as Ai,
    };
    const { cookie } = await registerAndGetCookie(env);

    const res = await app.request(
      'https://screenshelf.example/api/import/text',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          text: 'You must not be afraid to dream a little bigger, darling.',
        }),
      },
      env
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReelImportResult;
    expect(body.isMovieRelated).toBe(true);
    expect(body.matchMode).toBe('scene-guess');
    expect(body.matchMeta).toEqual({
      tt1375666: {
        confidence: 'high',
        clue: 'Dream extraction quote',
      },
    });
  });

  it('returns 429 when daily import quota is exceeded', async () => {
    const mockDb = createMockD1();
    const aiRun = vi.fn(async () => ({
      response: JSON.stringify({ isMovieRelated: false, reason: 'Nope', titles: [] }),
    }));
    const env: Bindings = {
      DB: mockDb.db,
      AUTH_SECRET: secret,
      AI: { run: aiRun } as unknown as Ai,
    };
    const { cookie, userId } = await registerAndGetCookie(env);
    const todayUtc = new Date().toISOString().slice(0, 10);
    mockDb.usage.set(`${userId}::${todayUtc}`, DAILY_IMPORT_LIMIT);

    const res = await app.request(
      'https://screenshelf.example/api/import/text',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ text: 'Check out this great movie recommendation list.' }),
      },
      env
    );
    expect(res.status).toBe(429);
    expect(aiRun).not.toHaveBeenCalled();
  });
});
