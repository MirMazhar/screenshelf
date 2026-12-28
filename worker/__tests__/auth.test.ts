import { describe, expect, it } from 'vitest';
import type { MovieRecord } from '../../shared/types';
import {
  SESSION_COOKIE_NAME,
  buildClearSessionCookie,
  buildSessionCookie,
  createSessionToken,
  getCookieValue,
  hashPassword,
  normalizeUsername,
  validatePassword,
  verifyPassword,
  verifySessionToken,
} from '../auth';
import { app } from '../index';
import type { Bindings } from '../index';

interface StoredUser {
  id: string;
  username: string;
  password_hash: string;
  created_at: string;
}

interface StoredMovie {
  id: string;
  user_id: string;
  imdb_id: string | null;
  title: string;
  year: number | null;
  poster_url: string | null;
  synopsis: string;
  genres_json: string;
  moods_json: string;
  runtime_minutes: number | null;
  director: string | null;
  cast_text: string | null;
  source_note: string | null;
  wikipedia_url: string | null;
  media_type: string | null;
  trailer_url: string | null;
  season_count: number | null;
  watched: number;
  added_at: string;
  watched_at: string | null;
  updated_at: string;
}

function createMockD1(): D1Database {
  const users = new Map<string, StoredUser>();
  const movies = new Map<string, StoredMovie>();

  const makeStatement = (sql: string, bound: unknown[] = []): D1PreparedStatement => {
    const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();

    const statement = {
      bind: (...values: unknown[]) => makeStatement(sql, values),
      first: async <T = Record<string, unknown>>() => {
        if (normalized.startsWith('select id, username from users where id = ?')) {
          const user = users.get(String(bound[0]));
          if (!user) {
            return null;
          }
          return { id: user.id, username: user.username } as T;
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
        throw new Error(`Unsupported mock D1 first() query: ${sql}`);
      },
      all: async <T = Record<string, unknown>>() => {
        if (normalized.includes('from movies where user_id = ?')) {
          const userId = String(bound[0]);
          const rows = Array.from(movies.values())
            .filter((row) => row.user_id === userId)
            .sort((a, b) => b.added_at.localeCompare(a.added_at));
          return { results: rows as T[], success: true, meta: {} } as D1Result<T>;
        }
        throw new Error(`Unsupported mock D1 all() query: ${sql}`);
      },
      run: async () => {
        if (normalized.startsWith('insert into users')) {
          const [id, username, passwordHash, createdAt] = bound as [string, string, string, string];
          const lower = username.toLowerCase();
          for (const existing of users.values()) {
            if (existing.username.toLowerCase() === lower) {
              throw new Error('UNIQUE constraint failed: users.username');
            }
          }
          users.set(id, { id, username, password_hash: passwordHash, created_at: createdAt });
          return { success: true, meta: { changes: 1 } } as D1Result;
        }
        if (normalized.startsWith('insert into movies')) {
          const [
            id,
            userId,
            imdbId,
            title,
            year,
            posterUrl,
            synopsis,
            genresJson,
            moodsJson,
            runtimeMinutes,
            director,
            castText,
            sourceNote,
            wikipediaUrl,
            mediaType,
            trailerUrl,
            seasonCount,
            watched,
            addedAt,
            watchedAt,
            updatedAt,
          ] = bound as [
            string,
            string,
            string | null,
            string,
            number | null,
            string | null,
            string,
            string,
            string,
            number | null,
            string | null,
            string | null,
            string | null,
            string | null,
            string | null,
            string | null,
            number | null,
            number,
            string,
            string | null,
            string,
          ];
          const key = `${userId}::${id}`;
          movies.set(key, {
            id,
            user_id: userId,
            imdb_id: imdbId,
            title,
            year,
            poster_url: posterUrl,
            synopsis,
            genres_json: genresJson,
            moods_json: moodsJson,
            runtime_minutes: runtimeMinutes,
            director,
            cast_text: castText,
            source_note: sourceNote,
            wikipedia_url: wikipediaUrl,
            media_type: mediaType,
            trailer_url: trailerUrl,
            season_count: seasonCount,
            watched,
            added_at: addedAt,
            watched_at: watchedAt,
            updated_at: updatedAt,
          });
          return { success: true, meta: { changes: 1 } } as D1Result;
        }
        if (normalized.startsWith('delete from movies where user_id = ? and id = ?')) {
          const [userId, movieId] = bound as [string, string];
          const deleted = movies.delete(`${userId}::${movieId}`);
          return { success: true, meta: { changes: deleted ? 1 : 0 } } as D1Result;
        }
        throw new Error(`Unsupported mock D1 run() query: ${sql}`);
      },
      raw: async () => [],
    };

    return statement as unknown as D1PreparedStatement;
  };

  const db = {
    prepare: (sql: string) => makeStatement(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      const results: D1Result[] = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      return results;
    },
  };

  return db as unknown as D1Database;
}

function extractSessionCookiePair(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) {
    throw new Error('Expected Set-Cookie header');
  }
  const pair = setCookie.split(';')[0];
  if (!pair.startsWith(`${SESSION_COOKIE_NAME}=`)) {
    throw new Error(`Unexpected cookie header: ${setCookie}`);
  }
  return pair;
}

function makeMovie(overrides: Partial<MovieRecord> = {}): MovieRecord {
  return {
    id: 'movie-1',
    imdbId: 'tt1375666',
    title: 'Inception',
    year: 2010,
    posterUrl: 'https://m.media-amazon.com/images/M/INC._V1_UX500_.jpg',
    synopsis: 'A thief enters dreams to plant an idea.',
    genres: ['Sci-Fi', 'Thriller'],
    moods: ['mind-bender', 'edge-of-seat', 'late-night'],
    runtimeMinutes: 148,
    director: 'Christopher Nolan',
    cast: 'Leonardo DiCaprio',
    wikipediaUrl: 'https://en.wikipedia.org/wiki/Inception',
    watched: false,
    addedAt: '2026-01-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('worker/auth helpers', () => {
  it('normalizes valid usernames and rejects invalid ones', () => {
    expect(normalizeUsername('  Alice_01.Test-x  ')).toBe('alice_01.test-x');
    expect(normalizeUsername('ab')).toBeNull();
    expect(normalizeUsername('a'.repeat(31))).toBeNull();
    expect(normalizeUsername('bad name')).toBeNull();
    expect(normalizeUsername('user@domain.com')).toBeNull();
  });

  it('validates password length and type', () => {
    expect(validatePassword('goodpass123')).toBeNull();
    expect(validatePassword('short')).toMatch(/at least 8/i);
    expect(validatePassword('a'.repeat(129))).toMatch(/at most 128/i);
    expect(validatePassword(12345678)).toMatch(/string/i);
  });

  it('hashes and verifies passwords with PBKDF2-SHA256', async () => {
    const hash = await hashPassword('CorrectHorseBatteryStaple!');
    expect(hash.startsWith('pbkdf2_sha256$100000$')).toBe(true);
    expect(await verifyPassword('CorrectHorseBatteryStaple!', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword!', hash)).toBe(false);
    expect(await verifyPassword('CorrectHorseBatteryStaple!', 'invalid-hash')).toBe(false);
    expect(await verifyPassword('CorrectHorseBatteryStaple!', 'pbkdf2_sha256$999999$0011223344556677$' + 'aa'.repeat(32))).toBe(false);
    expect(await verifyPassword('CorrectHorseBatteryStaple!', 'pbkdf2_sha256$0$0011223344556677$' + 'aa'.repeat(32))).toBe(false);
  });

  it('creates and verifies signed session tokens and rejects tampering/expiration', async () => {
    const secret = 'super-secret-test-key';
    const user = { id: 'user-123', username: 'alice' };
    const now = 1_700_000_000;
    const token = await createSessionToken(user, secret, now);

    expect(await verifySessionToken(token, secret, now + 60)).toEqual(user);
    expect(await verifySessionToken(token, 'wrong-secret', now + 60)).toBeNull();
    expect(await verifySessionToken(token, secret, now + 60 * 60 * 24 * 31)).toBeNull();

    const [payloadB64, sigB64] = token.split('.');
    const tamperedPayload = btoa(JSON.stringify({ sub: 'admin', u: 'admin', iat: now, exp: now + 9999 }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(await verifySessionToken(`${tamperedPayload}.${sigB64}`, secret, now + 60)).toBeNull();

    const badSig = sigB64.slice(0, -1) + (sigB64.endsWith('A') ? 'B' : 'A');
    expect(await verifySessionToken(`${payloadB64}.${badSig}`, secret, now + 60)).toBeNull();
  });

  it('builds and parses cookies with expected security flags', () => {
    const secureCookie = buildSessionCookie('abc.def', true);
    expect(secureCookie).toContain(`${SESSION_COOKIE_NAME}=abc.def`);
    expect(secureCookie).toContain('HttpOnly');
    expect(secureCookie).toContain('SameSite=Lax');
    expect(secureCookie).toContain('Path=/');
    expect(secureCookie).toContain('Max-Age=2592000');
    expect(secureCookie).toContain('Secure');

    const localCookie = buildSessionCookie('abc.def', false);
    expect(localCookie).not.toContain('; Secure');

    const cleared = buildClearSessionCookie(true);
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).toContain('Secure');

    expect(getCookieValue(`foo=bar; ${SESSION_COOKIE_NAME}=abc.def; baz=1`, SESSION_COOKIE_NAME)).toBe('abc.def');
    expect(getCookieValue('foo=bar', SESSION_COOKIE_NAME)).toBeNull();
  });
});

describe('worker/index auth and watchlist routes', () => {
  const secret = 'test-auth-secret-32-chars-minimum!';

  it('reports cloudEnabled: false when DB or AUTH_SECRET is missing', async () => {
    const res = await app.request('/api/auth/me', {}, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: null, cloudEnabled: false });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const watchlistRes = await app.request('/api/watchlist', {}, {});
    expect(watchlistRes.status).toBe(503);
  });

  it('supports register, duplicate rejection, login, logout, and enforces no-store & no wildcard CORS', async () => {
    const env: Bindings = { DB: createMockD1(), AUTH_SECRET: secret };

    const regRes = await app.request(
      'https://screenshelf.example/api/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: '  Alice_01 ', password: 'strong-password-1' }),
      },
      env
    );
    expect(regRes.status).toBe(201);
    expect(regRes.headers.get('Cache-Control')).toBe('no-store');
    expect(regRes.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const regCookie = regRes.headers.get('set-cookie') ?? '';
    expect(regCookie).toContain('HttpOnly');
    expect(regCookie).toContain('SameSite=Lax');
    expect(regCookie).toContain('Secure');
    const regBody = (await regRes.json()) as { user: { id: string; username: string } };
    expect(regBody.user.username).toBe('alice_01');

    const dupRes = await app.request(
      'https://screenshelf.example/api/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'ALICE_01', password: 'another-password-2' }),
      },
      env
    );
    expect(dupRes.status).toBe(409);

    const wrongLogin = await app.request(
      'https://screenshelf.example/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice_01', password: 'wrong-password' }),
      },
      env
    );
    expect(wrongLogin.status).toBe(401);

    const unknownLogin = await app.request(
      'https://screenshelf.example/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'nobody_here', password: 'wrong-password' }),
      },
      env
    );
    expect(unknownLogin.status).toBe(401);

    const loginRes = await app.request(
      'https://screenshelf.example/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Alice_01', password: 'strong-password-1' }),
      },
      env
    );
    expect(loginRes.status).toBe(200);
    const cookiePair = extractSessionCookiePair(loginRes);

    const meRes = await app.request(
      'https://screenshelf.example/api/auth/me',
      { headers: { Cookie: cookiePair } },
      env
    );
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toEqual({ user: regBody.user, cloudEnabled: true });

    const logoutRes = await app.request(
      'https://screenshelf.example/api/auth/logout',
      { method: 'POST', headers: { Cookie: cookiePair } },
      env
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('rejects unauthenticated watchlist requests and isolates data across users', async () => {
    const env: Bindings = { DB: createMockD1(), AUTH_SECRET: secret };

    const unauthRes = await app.request('https://screenshelf.example/api/watchlist', {}, env);
    expect(unauthRes.status).toBe(401);

    const userARes = await app.request(
      'https://screenshelf.example/api/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'user_a', password: 'password-alpha' }),
      },
      env
    );
    const cookieA = extractSessionCookiePair(userARes);

    const userBRes = await app.request(
      'https://screenshelf.example/api/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'user_b', password: 'password-bravo' }),
      },
      env
    );
    const cookieB = extractSessionCookiePair(userBRes);

    const putA = await app.request(
      'https://screenshelf.example/api/watchlist/movies/shared-id',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify(makeMovie({ id: 'ignored-body-id', posterUrl: 'javascript:alert(1)' })),
      },
      env
    );
    expect(putA.status).toBe(200);
    const putABody = (await putA.json()) as { movie: MovieRecord };
    expect(putABody.movie.id).toBe('shared-id');
    expect(putABody.movie.posterUrl).toBeNull();

    const listBEmpty = await app.request(
      'https://screenshelf.example/api/watchlist',
      { headers: { Cookie: cookieB } },
      env
    );
    expect(listBEmpty.status).toBe(200);
    expect(await listBEmpty.json()).toEqual({ movies: [] });

    // User B deleting User A's movie ID must not affect User A.
    const deleteByB = await app.request(
      'https://screenshelf.example/api/watchlist/movies/shared-id',
      { method: 'DELETE', headers: { Cookie: cookieB } },
      env
    );
    expect(deleteByB.status).toBe(200);

    const listAAfterBDelete = await app.request(
      'https://screenshelf.example/api/watchlist',
      { headers: { Cookie: cookieA } },
      env
    );
    const listABody = (await listAAfterBDelete.json()) as { movies: MovieRecord[] };
    expect(listABody.movies).toHaveLength(1);
    expect(listABody.movies[0]?.title).toBe('Inception');

    // Merge dedupes by imdbId and normalized title+year, and resolves ID collisions.
    const mergeA = await app.request(
      'https://screenshelf.example/api/watchlist/merge',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({
          movies: [
            makeMovie({ id: 'dup-imdb', imdbId: 'tt1375666', title: 'Inception' }),
            makeMovie({ id: 'dup-title', imdbId: undefined, title: 'Inception!', year: 2010 }),
            makeMovie({
              id: 'shared-id',
              imdbId: 'tt0816692',
              title: 'Interstellar',
              year: 2014,
              addedAt: '2026-01-02T12:00:00.000Z',
            }),
          ],
        }),
      },
      env
    );
    expect(mergeA.status).toBe(200);
    const mergeBody = (await mergeA.json()) as { movies: MovieRecord[]; addedCount: number };
    expect(mergeBody.addedCount).toBe(1);
    expect(mergeBody.movies).toHaveLength(2);
    expect(mergeBody.movies[0]?.title).toBe('Interstellar');
    expect(mergeBody.movies[0]?.id).not.toBe('shared-id');

    const deleteA = await app.request(
      'https://screenshelf.example/api/watchlist/movies/shared-id',
      { method: 'DELETE', headers: { Cookie: cookieA } },
      env
    );
    expect(deleteA.status).toBe(200);

    const listAFinal = await app.request(
      'https://screenshelf.example/api/watchlist',
      { headers: { Cookie: cookieA } },
      env
    );
    const listAFinalBody = (await listAFinal.json()) as { movies: MovieRecord[] };
    expect(listAFinalBody.movies).toHaveLength(1);
    expect(listAFinalBody.movies[0]?.title).toBe('Interstellar');
  });

  it('persists mediaType, sanitized YouTube trailerUrl, and seasonCount, rejecting non-YouTube URLs', async () => {
    const db = createMockD1();
    const env: Bindings = { DB: db, AUTH_SECRET: secret };

    const reg = await app.request(
      'https://screenshelf.example/api/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'metauser', password: 'strong-password-1' }),
      },
      env
    );
    const cookie = reg.headers.get('Set-Cookie')?.split(';')[0] ?? '';

    const putSeries = await app.request(
      'https://screenshelf.example/api/watchlist/movies/bb-1',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(
          makeMovie({
            id: 'bb-1',
            imdbId: 'tt0903747',
            title: 'Breaking Bad',
            year: 2008,
            mediaType: 'series',
            trailerUrl: 'https://youtu.be/HhesaQXLuRY',
            seasonCount: 5,
            runtimeMinutes: 47,
          })
        ),
      },
      env
    );
    expect(putSeries.status).toBe(200);

    const putEvil = await app.request(
      'https://screenshelf.example/api/watchlist/movies/evil-1',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(
          makeMovie({
            id: 'evil-1',
            title: 'Untrusted Trailer',
            trailerUrl: 'https://evil.example/watch?v=HhesaQXLuRY',
            mediaType: 'movie',
          })
        ),
      },
      env
    );
    expect(putEvil.status).toBe(200);

    const listRes = await app.request(
      'https://screenshelf.example/api/watchlist',
      { headers: { Cookie: cookie } },
      env
    );
    expect(listRes.status).toBe(200);
    const body = (await listRes.json()) as { movies: MovieRecord[] };
    const bb = body.movies.find((m) => m.id === 'bb-1');
    const evil = body.movies.find((m) => m.id === 'evil-1');
    expect(bb?.mediaType).toBe('series');
    expect(bb?.trailerUrl).toBe('https://www.youtube.com/watch?v=HhesaQXLuRY');
    expect(bb?.seasonCount).toBe(5);
    expect(bb?.runtimeMinutes).toBe(47);
    expect(evil?.mediaType).toBe('movie');
    expect(evil?.trailerUrl ?? null).toBeNull();
  });

  it('keeps OPTIONS preflight and wildcard CORS on public routes only', async () => {
    const publicRes = await app.request('/api/search', { method: 'OPTIONS' });
    expect(publicRes.status).toBe(204);
    expect(publicRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const healthRes = await app.request('/api/health');
    expect(healthRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const authOptions = await app.request('/api/auth/login', { method: 'OPTIONS' });
    expect(authOptions.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});
