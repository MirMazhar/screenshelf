import type { AuthUser } from '../shared/types';

export const SESSION_COOKIE_NAME = 'screenshelf_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
export const PBKDF2_ITERATIONS = 100_000;

const PBKDF2_ALGO_TAG = 'pbkdf2_sha256';
const PBKDF2_KEY_BYTES = 32;
const PASSWORD_SALT_BYTES = 16;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const MAX_SESSION_TOKEN_LENGTH = 2048;
const USERNAME_PATTERN = /^[a-z0-9_.-]{3,30}$/;
const USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const HEX_PATTERN = /^[0-9a-f]+$/i;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const DUMMY_SALT_HEX = '73637265656e7368656c665f64756d6d';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

interface SessionPayload {
  sub?: unknown;
  u?: unknown;
  iat?: unknown;
  exp?: unknown;
}

interface MaybeTimingSafeSubtle {
  timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean;
}

export function normalizeUsername(raw: string): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  return USERNAME_PATTERN.test(normalized) ? normalized : null;
}

export function validatePassword(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return 'Password must be a string.';
  }
  if (raw.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (raw.length > MAX_PASSWORD_LENGTH) {
    return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  const subtle = crypto.subtle as MaybeTimingSafeSubtle;
  if (a.byteLength === b.byteLength && typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(a, b);
  }
  const maxLength = Math.max(a.byteLength, b.byteLength);
  let diff = a.byteLength ^ b.byteLength;
  for (let i = 0; i < maxLength; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !HEX_PATTERN.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.byteLength; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array | null {
  if (!input || !BASE64URL_PATTERN.test(input)) {
    return null;
  }
  const padLength = (4 - (input.length % 4)) % 4;
  if (padLength === 3) {
    return null;
  }
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLength);
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number,
  keyBytes: number
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    keyBytes * 8
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(PASSWORD_SALT_BYTES);
  crypto.getRandomValues(salt);
  const derived = await derivePbkdf2Bits(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEY_BYTES);
  return `${PBKDF2_ALGO_TAG}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (typeof password !== 'string' || typeof stored !== 'string') {
    return false;
  }
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== PBKDF2_ALGO_TAG) {
    return false;
  }
  if (!/^\d+$/.test(parts[1])) {
    return false;
  }
  const iterations = Number.parseInt(parts[1], 10);
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > PBKDF2_ITERATIONS) {
    return false;
  }
  const salt = hexToBytes(parts[2]);
  const expectedHash = hexToBytes(parts[3]);
  if (!salt || !expectedHash || salt.byteLength < 8 || salt.byteLength > 64) {
    return false;
  }
  if (expectedHash.byteLength !== PBKDF2_KEY_BYTES) {
    return false;
  }

  const derived = await derivePbkdf2Bits(password, salt, iterations, expectedHash.byteLength);
  return constantTimeEqual(derived, expectedHash);
}

export async function runDummyPasswordCheck(password: string): Promise<void> {
  const dummySalt = hexToBytes(DUMMY_SALT_HEX);
  if (!dummySalt) {
    return;
  }
  const candidate = typeof password === 'string' ? password.slice(0, MAX_PASSWORD_LENGTH) : '';
  await derivePbkdf2Bits(candidate, dummySalt, PBKDF2_ITERATIONS, PBKDF2_KEY_BYTES);
}

async function computeHmacSha256(message: string, secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(message));
  return new Uint8Array(sig);
}

export async function createSessionToken(
  user: AuthUser,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<string> {
  const iat = Math.floor(nowSec);
  const exp = iat + SESSION_TTL_SECONDS;
  const payload = JSON.stringify({
    sub: user.id,
    u: user.username,
    iat,
    exp,
  });
  const payloadB64 = bytesToBase64Url(textEncoder.encode(payload));
  const signature = await computeHmacSha256(payloadB64, secret);
  return `${payloadB64}.${bytesToBase64Url(signature)}`;
}

export async function verifySessionToken(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<AuthUser | null> {
  if (!token || !secret || token.length > MAX_SESSION_TOKEN_LENGTH) {
    return null;
  }
  const dotIndex = token.indexOf('.');
  if (dotIndex <= 0 || dotIndex === token.length - 1 || token.indexOf('.', dotIndex + 1) !== -1) {
    return null;
  }
  const payloadB64 = token.slice(0, dotIndex);
  const sigB64 = token.slice(dotIndex + 1);
  if (!BASE64URL_PATTERN.test(payloadB64)) {
    return null;
  }

  const providedSig = base64UrlToBytes(sigB64);
  if (!providedSig || providedSig.byteLength !== 32) {
    return null;
  }

  const expectedSig = await computeHmacSha256(payloadB64, secret);
  if (!constantTimeEqual(providedSig, expectedSig)) {
    return null;
  }

  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!payloadBytes) {
    return null;
  }

  let parsed: SessionPayload;
  try {
    parsed = JSON.parse(textDecoder.decode(payloadBytes)) as SessionPayload;
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  if (typeof parsed.sub !== 'string' || !USER_ID_PATTERN.test(parsed.sub)) {
    return null;
  }
  if (typeof parsed.u !== 'string') {
    return null;
  }
  const normalizedUsername = normalizeUsername(parsed.u);
  if (!normalizedUsername || normalizedUsername !== parsed.u) {
    return null;
  }
  if (
    typeof parsed.iat !== 'number' ||
    typeof parsed.exp !== 'number' ||
    !Number.isSafeInteger(parsed.iat) ||
    !Number.isSafeInteger(parsed.exp)
  ) {
    return null;
  }
  if (parsed.exp <= parsed.iat || parsed.exp <= Math.floor(nowSec)) {
    return null;
  }

  return {
    id: parsed.sub,
    username: normalizedUsername,
  };
}

export function getCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader || !name) {
    return null;
  }
  const segments = cookieHeader.split(';');
  for (const segment of segments) {
    const trimmed = segment.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const cookieName = trimmed.slice(0, eqIndex).trim();
    if (cookieName !== name) {
      continue;
    }
    const rawValue = trimmed.slice(eqIndex + 1).trim();
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return null;
    }
  }
  return null;
}

export function buildSessionCookie(token: string, isSecure: boolean): string {
  const base = `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SECONDS}`;
  return isSecure ? `${base}; Secure` : base;
}

export function buildClearSessionCookie(isSecure: boolean): string {
  const base = `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
  return isSecure ? `${base}; Secure` : base;
}
