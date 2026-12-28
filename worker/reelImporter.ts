import type {
  MatchConfidence,
  MovieDetails,
  ReelImportResult,
  ReelMatchMode,
  ReelMovieMatchMeta,
  ReelPlatform,
  SearchCandidate,
} from '../shared/types';
import {
  UpstreamError,
  ValidationError,
  fetchMovieDetails,
  searchMovies,
} from './movieProvider';
import type { FetchLike } from './movieProvider';

export const TEXT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const VISION_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';
export const MAX_EXTRACTED_TITLES = 10;
export const MAX_SCENE_GUESSES = 5;
export const MAX_IMAGES_PER_IMPORT = 2;
export const MAX_PASTED_TEXT_LENGTH = 8000;
export const MIN_PASTED_TEXT_LENGTH = 10;
export const MAX_IMAGE_BYTES = 1_500_000;
export const REEL_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const DAILY_IMPORT_LIMIT = 20;

export const MAX_CAPTION_LENGTH = 2500;
export const MAX_PENDING_CAPTION_LENGTH = 1500;

const MAX_URL_LENGTH = 2048;
const MAX_REASON_LENGTH = 240;
const MAX_TITLE_LENGTH = 160;
const MAX_CLUE_LENGTH = 160;
const MAX_BASE64_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
const MAX_RAW_BASE64_CHARS = MAX_BASE64_LENGTH + 65_536;
const REEL_JOB_TOKEN_TTL_SECONDS = 15 * 60;
const SUPADATA_BASE_URL = 'https://api.supadata.ai/v1';
const SUPADATA_START_TIMEOUT_MS = 45_000;
const SUPADATA_METADATA_TIMEOUT_MS = 15_000;
const SUPADATA_POLL_TIMEOUT_MS = 20_000;
const JOB_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

const PLATFORM_ALLOWLIST: Record<string, { platform: ReelPlatform; sourceLabel: string }> = {
  'instagram.com': { platform: 'instagram', sourceLabel: 'Instagram reel' },
  'www.instagram.com': { platform: 'instagram', sourceLabel: 'Instagram reel' },
  'm.instagram.com': { platform: 'instagram', sourceLabel: 'Instagram reel' },
  'instagr.am': { platform: 'instagram', sourceLabel: 'Instagram reel' },
  'youtube.com': { platform: 'youtube', sourceLabel: 'YouTube video' },
  'www.youtube.com': { platform: 'youtube', sourceLabel: 'YouTube video' },
  'm.youtube.com': { platform: 'youtube', sourceLabel: 'YouTube video' },
  'youtu.be': { platform: 'youtube', sourceLabel: 'YouTube video' },
  'tiktok.com': { platform: 'tiktok', sourceLabel: 'TikTok video' },
  'www.tiktok.com': { platform: 'tiktok', sourceLabel: 'TikTok video' },
  'vm.tiktok.com': { platform: 'tiktok', sourceLabel: 'TikTok video' },
  'vt.tiktok.com': { platform: 'tiktok', sourceLabel: 'TikTok video' },
  'x.com': { platform: 'x', sourceLabel: 'X post' },
  'www.x.com': { platform: 'x', sourceLabel: 'X post' },
  'twitter.com': { platform: 'x', sourceLabel: 'X post' },
  'www.twitter.com': { platform: 'x', sourceLabel: 'X post' },
  'facebook.com': { platform: 'facebook', sourceLabel: 'Facebook video' },
  'www.facebook.com': { platform: 'facebook', sourceLabel: 'Facebook video' },
  'fb.watch': { platform: 'facebook', sourceLabel: 'Facebook video' },
};

const PLATFORM_SOURCE_LABELS: Record<ReelPlatform, string> = {
  instagram: 'Instagram reel',
  youtube: 'YouTube video',
  tiktok: 'TikTok video',
  x: 'X post',
  facebook: 'Facebook video',
  text: 'Pasted text',
  screenshot: 'Screenshot',
};

const TRACKING_PARAMS = new Set([
  'igsh',
  'igshid',
  'fbclid',
  'si',
  'feature',
  'ref',
  'ref_src',
  's',
  't',
  'share_id',
]);

export interface NormalizedReelUrl {
  normalizedUrl: string;
  platform: ReelPlatform;
  sourceLabel: string;
}

export type StartTranscriptResult =
  | { status: 'completed'; text: string }
  | { status: 'pending'; jobId: string };

export interface PollTranscriptResult {
  status: 'pending' | 'completed' | 'failed';
  text?: string;
  error?: string;
}

export interface TranscriptProvider {
  startTranscript(url: string, apiKey: string, fetchImpl?: FetchLike): Promise<StartTranscriptResult>;
  fetchMetadataCaption(url: string, apiKey: string, fetchImpl?: FetchLike): Promise<string>;
  pollTranscript(jobId: string, apiKey: string, fetchImpl?: FetchLike): Promise<PollTranscriptResult>;
}

export interface AiRunner {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface ExtractedTitle {
  title: string;
  year: number | null;
  confidence?: MatchConfidence;
  clue?: string;
}

export interface AiExtractionResult {
  isMovieRelated: boolean;
  matchMode: ReelMatchMode;
  reason: string;
  titles: ExtractedTitle[];
}

const VALID_CONFIDENCES = new Set<MatchConfidence>(['high', 'likely', 'possible']);

export interface ReelCacheRow {
  url_key: string;
  platform: string;
  is_movie_related: number;
  reason: string;
  movies_json: string;
  created_at: string;
}

const VALID_PLATFORMS = new Set<ReelPlatform>([
  'instagram',
  'youtube',
  'tiktok',
  'x',
  'facebook',
  'text',
  'screenshot',
]);

const tokenTextEncoder = new TextEncoder();

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecodeBytes(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const mod = padded.length % 4;
  if (mod === 1) {
    return null;
  }
  const withPadding = mod === 0 ? padded : padded + '='.repeat(4 - mod);
  let binary: string;
  try {
    binary = atob(withPadding);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importJobTokenKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    tokenTextEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

function buildReelJobSigningPayload(params: {
  userId: string;
  jobId: string;
  normalizedUrl: string;
  caption: string;
  expSec: number;
}): Uint8Array {
  const canonical = [
    'reel-job-v1',
    params.userId,
    params.jobId,
    params.normalizedUrl,
    params.caption,
    String(params.expSec),
  ].join('\n');
  return tokenTextEncoder.encode(canonical);
}

export async function signReelJobToken(
  params: {
    userId: string;
    jobId: string;
    normalizedUrl: string;
    caption: string;
  },
  secret: string,
  nowMs = Date.now()
): Promise<string> {
  const expSec = Math.floor(nowMs / 1000) + REEL_JOB_TOKEN_TTL_SECONDS;
  const key = await importJobTokenKey(secret);
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    buildReelJobSigningPayload({ ...params, expSec })
  );
  return `${expSec}.${base64UrlEncodeBytes(new Uint8Array(sig))}`;
}

export async function verifyReelJobToken(
  token: string,
  params: {
    userId: string;
    jobId: string;
    normalizedUrl: string;
    caption: string;
  },
  secret: string,
  nowMs = Date.now()
): Promise<boolean> {
  if (typeof token !== 'string') {
    return false;
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !/^\d{1,12}$/.test(parts[0])) {
    return false;
  }
  const expSec = Number.parseInt(parts[0], 10);
  const nowSec = Math.floor(nowMs / 1000);
  if (!Number.isSafeInteger(expSec) || expSec < nowSec || expSec > nowSec + REEL_JOB_TOKEN_TTL_SECONDS + 60) {
    return false;
  }
  const sigBytes = base64UrlDecodeBytes(parts[1]);
  if (!sigBytes || sigBytes.byteLength !== 32) {
    return false;
  }
  const key = await importJobTokenKey(secret);
  return crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    buildReelJobSigningPayload({ ...params, expSec })
  );
}

export function getPlatformSourceLabel(platform: ReelPlatform): string {
  return PLATFORM_SOURCE_LABELS[platform] ?? 'Social link';
}

export function normalizeReelUrl(raw: string): NormalizedReelUrl | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  const matched = PLATFORM_ALLOWLIST[hostname];
  if (!matched) {
    return null;
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/';
  if (normalizedPath.length < 2) {
    return null;
  }

  const isYoutubeWatch =
    matched.platform === 'youtube' &&
    hostname !== 'youtu.be' &&
    normalizedPath.toLowerCase() === '/watch';
  const isFacebookWatch =
    matched.platform === 'facebook' &&
    hostname !== 'fb.watch' &&
    normalizedPath.toLowerCase() === '/watch';
  const stripAllQueryParams =
    matched.platform === 'instagram' ||
    matched.platform === 'tiktok' ||
    matched.platform === 'x';

  const cleanParams = new URLSearchParams();
  if (isYoutubeWatch || isFacebookWatch) {
    const videoId = parsed.searchParams.get('v')?.trim();
    if (videoId) {
      cleanParams.set('v', videoId);
    }
  } else if (!stripAllQueryParams) {
    for (const [key, value] of parsed.searchParams.entries()) {
      const lowerKey = key.toLowerCase();
      if (TRACKING_PARAMS.has(lowerKey) || lowerKey.startsWith('utm_')) {
        continue;
      }
      cleanParams.append(key, value);
    }
    cleanParams.sort();
  }

  const queryString = cleanParams.toString();
  const normalizedUrl = `https://${hostname}${normalizedPath}${queryString ? `?${queryString}` : ''}`;

  return {
    normalizedUrl,
    platform: matched.platform,
    sourceLabel: matched.sourceLabel,
  };
}

export function isValidJobId(id: string): boolean {
  return typeof id === 'string' && JOB_ID_PATTERN.test(id);
}

function isJpegBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isWebpBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

export function decodeAndValidateImageBase64(input: string): Uint8Array | null {
  if (typeof input !== 'string') {
    return null;
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  let declaredMime: 'jpeg' | 'png' | 'webp' | null = null;
  let base64Body = trimmed;

  if (trimmed.toLowerCase().startsWith('data:')) {
    const match = trimmed.match(/^data:image\/(jpeg|jpg|png|webp);base64,([\s\S]+)$/i);
    if (!match) {
      return null;
    }
    const rawMime = match[1].toLowerCase();
    declaredMime = rawMime === 'jpg' ? 'jpeg' : (rawMime as 'jpeg' | 'png' | 'webp');
    base64Body = match[2];
  }

  if (base64Body.length > MAX_RAW_BASE64_CHARS) {
    return null;
  }

  const cleaned = base64Body.replace(/\s+/g, '');
  if (
    !cleaned ||
    cleaned.length > MAX_BASE64_LENGTH ||
    cleaned.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)
  ) {
    return null;
  }

  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const estimatedBytes = (cleaned.length / 4) * 3 - padding;
  if (estimatedBytes <= 0 || estimatedBytes > MAX_IMAGE_BYTES) {
    return null;
  }

  let binary: string;
  try {
    binary = atob(cleaned);
  } catch {
    return null;
  }

  if (binary.length === 0 || binary.length > MAX_IMAGE_BYTES) {
    return null;
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  if (declaredMime === 'jpeg') {
    return isJpegBytes(bytes) ? bytes : null;
  }
  if (declaredMime === 'png') {
    return isPngBytes(bytes) ? bytes : null;
  }
  if (declaredMime === 'webp') {
    return isWebpBytes(bytes) ? bytes : null;
  }

  return isJpegBytes(bytes) || isPngBytes(bytes) || isWebpBytes(bytes) ? bytes : null;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: FetchLike
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function mapSupadataStatusError(status: number, action: string): UpstreamError {
  if (status === 401 || status === 403) {
    return new UpstreamError('Transcript service authentication failed.');
  }
  if (status === 404) {
    return new UpstreamError('This post or video could not be found.');
  }
  if (status === 429) {
    return new UpstreamError('Transcript service rate limit reached. Please try again shortly.');
  }
  if (status >= 500) {
    return new UpstreamError('Transcript service is temporarily unavailable.');
  }
  return new UpstreamError(`Unable to ${action} (status ${status}).`);
}

function extractSupadataContent(content: unknown): string {
  if (typeof content === 'string') {
    return content.trim();
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const chunk of content) {
      if (chunk && typeof chunk === 'object' && typeof (chunk as { text?: unknown }).text === 'string') {
        const text = (chunk as { text: string }).text.trim();
        if (text) {
          parts.push(text);
        }
      }
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }
  return '';
}

export class SupadataTranscriptProvider implements TranscriptProvider {
  async startTranscript(
    url: string,
    apiKey: string,
    fetchImpl: FetchLike = fetch
  ): Promise<StartTranscriptResult> {
    const endpoint = `${SUPADATA_BASE_URL}/transcript?url=${encodeURIComponent(url)}&text=true&mode=auto`;
    let response: Response;
    try {
      response = await fetchWithTimeout(
        endpoint,
        {
          method: 'GET',
          headers: {
            'x-api-key': apiKey,
            Accept: 'application/json',
          },
        },
        SUPADATA_START_TIMEOUT_MS,
        fetchImpl
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new UpstreamError('Transcript service timed out after 45s. Try again or paste the caption.');
      }
      throw new UpstreamError('Unable to reach transcript service.');
    }

    if (response.status === 200) {
      let data: Record<string, unknown>;
      try {
        data = (await response.json()) as Record<string, unknown>;
      } catch {
        throw new UpstreamError('Transcript service returned an invalid response.');
      }
      return { status: 'completed', text: extractSupadataContent(data?.content) };
    }

    if (response.status === 202) {
      let data: Record<string, unknown>;
      try {
        data = (await response.json()) as Record<string, unknown>;
      } catch {
        throw new UpstreamError('Transcript service returned an invalid job response.');
      }
      const jobId = typeof data?.jobId === 'string' ? data.jobId.trim() : '';
      if (!isValidJobId(jobId)) {
        throw new UpstreamError('Transcript service returned an invalid job identifier.');
      }
      return { status: 'pending', jobId };
    }

    throw mapSupadataStatusError(response.status, 'fetch transcript');
  }

  async fetchMetadataCaption(
    url: string,
    apiKey: string,
    fetchImpl: FetchLike = fetch
  ): Promise<string> {
    const endpoint = `${SUPADATA_BASE_URL}/metadata?url=${encodeURIComponent(url)}`;
    try {
      const response = await fetchWithTimeout(
        endpoint,
        {
          method: 'GET',
          headers: {
            'x-api-key': apiKey,
            Accept: 'application/json',
          },
        },
        SUPADATA_METADATA_TIMEOUT_MS,
        fetchImpl
      );
      if (!response.ok) {
        return '';
      }
      const data = (await response.json()) as Record<string, unknown>;
      const title = typeof data?.title === 'string' ? data.title.trim() : '';
      const description = typeof data?.description === 'string' ? data.description.trim() : '';
      const combined = [title, description].filter(Boolean).join('\n').trim();
      return combined.slice(0, MAX_CAPTION_LENGTH);
    } catch {
      return '';
    }
  }

  async pollTranscript(
    jobId: string,
    apiKey: string,
    fetchImpl: FetchLike = fetch
  ): Promise<PollTranscriptResult> {
    if (!isValidJobId(jobId)) {
      throw new ValidationError('Invalid job identifier.');
    }

    const endpoint = `${SUPADATA_BASE_URL}/transcript/${encodeURIComponent(jobId)}`;
    let response: Response;
    try {
      response = await fetchWithTimeout(
        endpoint,
        {
          method: 'GET',
          headers: {
            'x-api-key': apiKey,
            Accept: 'application/json',
          },
        },
        SUPADATA_POLL_TIMEOUT_MS,
        fetchImpl
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new UpstreamError('Transcript polling timed out after 20s. Please retry.');
      }
      throw new UpstreamError('Unable to reach transcript polling service.');
    }

    if (response.status === 202) {
      return { status: 'pending' };
    }

    if (!response.ok) {
      throw mapSupadataStatusError(response.status, 'check transcript status');
    }

    let data: Record<string, unknown>;
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new UpstreamError('Transcript service returned an invalid job status.');
    }

    const status = typeof data?.status === 'string' ? data.status.trim().toLowerCase() : '';
    if (status === 'queued' || status === 'active' || status === 'pending' || status === 'processing') {
      return { status: 'pending' };
    }
    if (status === 'failed' || status === 'error') {
      const errorMsg = typeof data?.error === 'string' ? data.error.trim().slice(0, 200) : undefined;
      return { status: 'failed', error: errorMsg || 'Transcription failed.' };
    }
    if (status === 'completed' || status === 'done' || data?.content !== undefined) {
      return { status: 'completed', text: extractSupadataContent(data?.content) };
    }
    return { status: 'pending' };
  }
}

export const defaultTranscriptProvider = new SupadataTranscriptProvider();

function normalizeTitleKey(title: string): string {
  const alnum = title.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (alnum) {
    return alnum;
  }
  return title.toLowerCase().trim();
}

function sanitizeYear(raw: unknown): number | null {
  let num: number;
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    num = raw;
  } else if (typeof raw === 'string' && /^\d{4}$/.test(raw.trim())) {
    num = Number.parseInt(raw.trim(), 10);
  } else {
    return null;
  }
  return num >= 1880 && num <= 2100 ? num : null;
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }

  const candidates: string[] = [trimmed];

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    candidates.unshift(fenceMatch[1].trim());
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export function parseAiExtractionJson(raw: unknown): AiExtractionResult {
  let obj: Record<string, unknown> | null = null;

  if (typeof raw === 'string') {
    obj = tryParseJsonObject(raw);
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if ('response' in record) {
      const inner = record.response;
      if (typeof inner === 'string') {
        obj = tryParseJsonObject(inner);
      } else if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
        obj = inner as Record<string, unknown>;
      }
    } else {
      obj = record;
    }
  }

  if (!obj) {
    throw new Error('Unable to parse AI extraction response as JSON.');
  }

  const isMovieRelated = obj.isMovieRelated === true;
  const matchMode: ReelMatchMode = obj.matchMode === 'scene-guess' ? 'scene-guess' : 'explicit';
  const maxTitles = matchMode === 'scene-guess' ? MAX_SCENE_GUESSES : MAX_EXTRACTED_TITLES;
  const rawReason = typeof obj.reason === 'string' ? obj.reason.replace(/\s+/g, ' ').trim() : '';
  const reason = (
    rawReason ||
    (isMovieRelated
      ? matchMode === 'scene-guess'
        ? 'Likely movie or series matches identified from the scene or dialogue.'
        : 'Movie or series recommendations detected.'
      : 'This content does not appear to recommend movies or series.')
  ).slice(0, MAX_REASON_LENGTH);

  const titles: ExtractedTitle[] = [];
  if (isMovieRelated && Array.isArray(obj.titles)) {
    const seen = new Set<string>();
    for (const entry of obj.titles) {
      let rawTitle = '';
      let rawYear: unknown = null;
      let rawConfidence: unknown = undefined;
      let rawClue: unknown = undefined;
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const item = entry as Record<string, unknown>;
        rawTitle = typeof item.title === 'string' ? item.title : '';
        rawYear = item.year;
        rawConfidence = item.confidence;
        rawClue = item.clue;
      } else if (typeof entry === 'string') {
        rawTitle = entry;
      }

      const title = rawTitle.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH);
      if (!title) {
        continue;
      }
      const key = normalizeTitleKey(title);
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);

      const extracted: ExtractedTitle = { title, year: sanitizeYear(rawYear) };
      if (typeof rawConfidence === 'string') {
        const normalizedConfidence = rawConfidence.trim().toLowerCase() as MatchConfidence;
        if (VALID_CONFIDENCES.has(normalizedConfidence)) {
          extracted.confidence = normalizedConfidence;
        }
      }
      if (typeof rawClue === 'string') {
        const cleanedClue = rawClue.replace(/\s+/g, ' ').trim().slice(0, MAX_CLUE_LENGTH);
        if (cleanedClue) {
          extracted.clue = cleanedClue;
        }
      }

      titles.push(extracted);
      if (titles.length >= maxTitles) {
        break;
      }
    }
  }

  return {
    isMovieRelated,
    matchMode,
    reason,
    titles,
  };
}

const TEXT_EXTRACTION_SYSTEM_PROMPT = [
  'You are a movie and TV series identifier and recommendation gatekeeper.',
  'Given text (a video transcript, social media caption, spoken dialogue, scene description, or Vision analysis of screenshots), classify it into one of three cases and return ONLY valid JSON matching this exact schema (no markdown, no commentary):',
  '{"isMovieRelated": boolean, "matchMode": "explicit" | "scene-guess", "reason": string, "titles": [{"title": string, "year": number | null, "confidence": "high" | "likely" | "possible", "clue": string}]}',
  'Case 1 (explicit): The text explicitly lists, reviews, or recommends movie/TV titles.',
  '- Set isMovieRelated: true, matchMode: "explicit", and return up to 10 distinct titles in the order mentioned.',
  '- Set confidence to "high" and clue to a brief note or "".',
  '- ALWAYS include the exact release year (integer 1880-2100) when unambiguously known for classic/famous films (e.g., Se7en -> 1995, Oldboy -> 2003, Fight Club -> 1999, Inception -> 2010, 3 Idiots -> 2009).',
  'Case 2 (scene-guess): The text contains NO explicit movie title, OR is a spoken dialogue/quote/character exchange/scene description from a movie or TV series (including clues like "actor looks like...", "Korean thriller elevator scene", or "TEXT_LIST:" / "MOVIE_SCENE:" output from Vision).',
  '- Set isMovieRelated: true, matchMode: "scene-guess", and return the top 3-5 most likely movie/TV matches ordered best-first.',
  '- Include the release year (integer 1880-2100) when known, confidence ("high", "likely", or "possible"), and a crisp 1-line clue explaining why it matches (e.g., "Famous courtroom quote by Col. Jessup").',
  'Case 3 (not movie): Non-movie content (cooking recipe, tech tutorial, fitness, travel vlog, finance, sports, general life advice, unrelated chat).',
  '- Set isMovieRelated: false, matchMode: "explicit", titles: [].',
  'General rules:',
  '- Ignore hashtags, social handles, creator names, and channel names unless they are literally part of a movie or series title.',
  '- Keep reason concise (one short sentence, under 200 characters).',
].join('\n');

export async function extractMoviesFromText(
  ai: AiRunner,
  text: string
): Promise<AiExtractionResult> {
  const truncated = text.trim().slice(0, MAX_PASTED_TEXT_LENGTH);
  if (!truncated) {
    return {
      isMovieRelated: false,
      matchMode: 'explicit',
      reason: 'No text was available to analyze.',
      titles: [],
    };
  }

  const raw = await ai.run(TEXT_MODEL, {
    messages: [
      { role: 'system', content: TEXT_EXTRACTION_SYSTEM_PROMPT },
      { role: 'user', content: truncated },
    ],
    temperature: 0.1,
    max_tokens: 800,
  });
  return parseAiExtractionJson(raw);
}

const VISION_ANALYZE_PROMPT = [
  'Examine this screenshot carefully and classify it as ONE of the following three formats:',
  '1. TEXT_LIST: followed by each visible movie or TV series title (and release year if shown), one per line. Ignore app UI buttons, timestamps, usernames, hashtags, likes, and unrelated commentary.',
  '2. MOVIE_SCENE: describing any recognizable actors/characters, visible subtitles/captions/dialogue, setting/costume/lighting/era, on-screen text, and up to 5 likely movie/TV series guesses with release years and a brief reason for each.',
  '3. NOT_MOVIE if it is clearly unrelated (food/recipe, settings screen, blank image, non-movie meme). Respond with exactly: NOT_MOVIE',
].join('\n');

function isMetaLicenseError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b5016\b|agree|license/i.test(message);
}

function extractVisionText(raw: unknown): string {
  if (typeof raw === 'string') {
    return raw.trim();
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (typeof record.response === 'string') {
      return record.response.trim();
    }
    if (typeof record.description === 'string') {
      return record.description.trim();
    }
  }
  return '';
}

export async function extractMoviesFromImages(
  ai: AiRunner,
  images: Uint8Array[],
  hintText?: string
): Promise<AiExtractionResult> {
  const cappedImages = images.slice(0, MAX_IMAGES_PER_IMPORT);
  if (cappedImages.length === 0) {
    return {
      isMovieRelated: false,
      matchMode: 'explicit',
      reason: 'No screenshots provided.',
      titles: [],
    };
  }

  const frameDescriptions: string[] = [];
  for (let i = 0; i < cappedImages.length; i += 1) {
    const input = {
      prompt: VISION_ANALYZE_PROMPT,
      image: Array.from(cappedImages[i]),
      max_tokens: 700,
      temperature: 0.1,
    };

    let visionRaw: unknown;
    try {
      visionRaw = await ai.run(VISION_MODEL, input);
    } catch (error) {
      if (i !== 0 || !isMetaLicenseError(error)) {
        throw error;
      }
      await ai.run(VISION_MODEL, { prompt: 'agree' });
      visionRaw = await ai.run(VISION_MODEL, input);
    }

    const transcribed = extractVisionText(visionRaw);
    if (!transcribed || /^(?:NOT_MOVIE|NO_MOVIE_TITLES)\.?$/i.test(transcribed)) {
      continue;
    }
    frameDescriptions.push(
      cappedImages.length > 1 ? `Screenshot ${i + 1}:\n${transcribed}` : transcribed
    );
  }

  const cleanedHint = hintText?.trim().slice(0, 500) ?? '';
  const parts: string[] = [...frameDescriptions];
  if (cleanedHint) {
    parts.push(`User clue: ${cleanedHint}`);
  }
  const combined = parts.join('\n\n').trim();
  if (!combined) {
    return {
      isMovieRelated: false,
      matchMode: 'explicit',
      reason: 'No movie list or recognizable scene was found in the screenshot(s).',
      titles: [],
    };
  }

  return extractMoviesFromText(ai, combined);
}

export async function extractMoviesFromImage(
  ai: AiRunner,
  imageBytes: Uint8Array,
  hintText?: string
): Promise<AiExtractionResult> {
  return extractMoviesFromImages(ai, [imageBytes], hintText);
}

function pickBestCandidate(
  candidates: SearchCandidate[],
  targetTitle: string,
  targetYear: number | null
): SearchCandidate | null {
  if (candidates.length === 0) {
    return null;
  }

  const targetKey = normalizeTitleKey(targetTitle);
  let best = candidates[0];
  let bestScore = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    let score = -i * 0.5;

    if (candidate.posterUrl) {
      score += 1.5;
    }
    if (candidate.cast && candidate.cast.trim().length > 0) {
      score += 1.0;
    }

    const candidateKey = normalizeTitleKey(candidate.title);
    if (candidateKey === targetKey) {
      score += 10;
    } else if (candidateKey.includes(targetKey) || targetKey.includes(candidateKey)) {
      score += 4;
    }

    if (targetYear !== null && candidate.year !== null) {
      const yearDiff = Math.abs(candidate.year - targetYear);
      if (yearDiff === 0) {
        score += 12;
      } else if (yearDiff === 1) {
        score += 5;
      } else {
        score -= 4;
      }
    }

    if (candidate.kind === 'movie' || candidate.kind === 'tvMovie') {
      score += 3;
    } else if (candidate.kind === 'series') {
      score += 2.5;
    } else if (candidate.kind === 'short') {
      score += 0.5;
    }

    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}

export async function resolveExtractedTitlesWithMeta(
  titles: ExtractedTitle[],
  fetchImpl: FetchLike = fetch
): Promise<{ movies: MovieDetails[]; matchMeta: Record<string, ReelMovieMatchMeta> }> {
  const capped = titles.slice(0, MAX_EXTRACTED_TITLES);
  if (capped.length === 0) {
    return { movies: [], matchMeta: {} };
  }

  const settled = await Promise.allSettled(
    capped.map(async (item): Promise<{ movie: MovieDetails; item: ExtractedTitle } | null> => {
      const candidates = await searchMovies(item.title, fetchImpl);
      const best = pickBestCandidate(candidates, item.title, item.year);
      if (!best) {
        return null;
      }
      const movie = await fetchMovieDetails(
        {
          imdbId: best.imdbId,
          title: best.title,
          year: best.year,
          posterUrl: best.posterUrl,
          cast: best.cast,
          kind: best.kind,
        },
        fetchImpl
      );
      return { movie, item };
    })
  );

  const movies: MovieDetails[] = [];
  const matchMeta: Record<string, ReelMovieMatchMeta> = {};
  const seenImdbIds = new Set<string>();
  const seenTitleKeys = new Set<string>();

  for (const outcome of settled) {
    if (outcome.status !== 'fulfilled' || !outcome.value) {
      continue;
    }
    const { movie, item } = outcome.value;
    const imdbKey = movie.imdbId.toLowerCase();
    const titleKey = normalizeTitleKey(movie.title);
    if (seenImdbIds.has(imdbKey) || (titleKey && seenTitleKeys.has(titleKey))) {
      continue;
    }
    seenImdbIds.add(imdbKey);
    if (titleKey) {
      seenTitleKeys.add(titleKey);
    }
    movies.push(movie);
    if (item.confidence || item.clue) {
      matchMeta[movie.imdbId] = {
        confidence: item.confidence ?? 'likely',
        clue: item.clue ?? '',
      };
    }
    if (movies.length >= MAX_EXTRACTED_TITLES) {
      break;
    }
  }

  return { movies, matchMeta };
}

export async function resolveExtractedTitles(
  titles: ExtractedTitle[],
  fetchImpl: FetchLike = fetch
): Promise<MovieDetails[]> {
  const { movies } = await resolveExtractedTitlesWithMeta(titles, fetchImpl);
  return movies;
}

function sanitizeMatchMeta(raw: unknown): Record<string, ReelMovieMatchMeta> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, ReelMovieMatchMeta> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const entry = value as Record<string, unknown>;
    const rawConfidence =
      typeof entry.confidence === 'string' ? entry.confidence.trim().toLowerCase() : '';
    const confidence: MatchConfidence = VALID_CONFIDENCES.has(rawConfidence as MatchConfidence)
      ? (rawConfidence as MatchConfidence)
      : 'likely';
    const clue =
      typeof entry.clue === 'string' ? entry.clue.replace(/\s+/g, ' ').trim().slice(0, MAX_CLUE_LENGTH) : '';
    result[key] = { confidence, clue };
  }
  return result;
}

export async function getCachedReel(
  db: D1Database,
  urlKey: string
): Promise<ReelImportResult | null> {
  const row = await db
    .prepare(
      'SELECT url_key, platform, is_movie_related, reason, movies_json, created_at FROM reel_cache WHERE url_key = ?'
    )
    .bind(urlKey)
    .first<ReelCacheRow>();

  if (!row) {
    return null;
  }

  const createdMs = Date.parse(row.created_at);
  if (!Number.isFinite(createdMs) || Date.now() - createdMs > REEL_CACHE_TTL_MS) {
    return null;
  }

  let movies: MovieDetails[] = [];
  let matchMode: ReelMatchMode = 'explicit';
  let matchMeta: Record<string, ReelMovieMatchMeta> = {};
  try {
    const parsed = JSON.parse(row.movies_json) as unknown;
    if (Array.isArray(parsed)) {
      movies = parsed as MovieDetails[];
      matchMode = 'explicit';
    } else if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as Record<string, unknown>).movies)
    ) {
      const envelope = parsed as Record<string, unknown>;
      movies = envelope.movies as MovieDetails[];
      matchMode = envelope.matchMode === 'scene-guess' ? 'scene-guess' : 'explicit';
      matchMeta = sanitizeMatchMeta(envelope.matchMeta);
    } else {
      return null;
    }
  } catch {
    return null;
  }

  const platform: ReelPlatform = VALID_PLATFORMS.has(row.platform as ReelPlatform)
    ? (row.platform as ReelPlatform)
    : 'text';

  const result: ReelImportResult = {
    status: 'completed',
    isMovieRelated: row.is_movie_related === 1,
    reason: row.reason ?? '',
    platform,
    sourceUrl: row.url_key,
    sourceLabel: getPlatformSourceLabel(platform),
    movies,
    cached: true,
    matchMode,
  };
  if (Object.keys(matchMeta).length > 0) {
    result.matchMeta = matchMeta;
  }
  return result;
}

export async function saveCachedReel(
  db: D1Database,
  entry: {
    urlKey: string;
    platform: ReelPlatform;
    isMovieRelated: boolean;
    reason: string;
    movies: MovieDetails[];
    matchMode?: ReelMatchMode;
    matchMeta?: Record<string, ReelMovieMatchMeta>;
  }
): Promise<void> {
  const createdAt = new Date().toISOString();
  const payload = JSON.stringify({
    movies: entry.movies,
    matchMode: entry.matchMode ?? 'explicit',
    matchMeta: entry.matchMeta ?? {},
  });
  await db
    .prepare(
      `INSERT INTO reel_cache (url_key, platform, is_movie_related, reason, movies_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(url_key) DO UPDATE SET
         platform = excluded.platform,
         is_movie_related = excluded.is_movie_related,
         reason = excluded.reason,
         movies_json = excluded.movies_json,
         created_at = excluded.created_at`
    )
    .bind(
      entry.urlKey,
      entry.platform,
      entry.isMovieRelated ? 1 : 0,
      entry.reason.slice(0, MAX_REASON_LENGTH),
      payload,
      createdAt
    )
    .run();
}

export async function checkAndIncrementDailyQuota(
  db: D1Database,
  userId: string,
  limit = DAILY_IMPORT_LIMIT
): Promise<{ allowed: boolean; count: number }> {
  const dayUtc = new Date().toISOString().slice(0, 10);
  if (limit <= 0) {
    const existing = await db
      .prepare('SELECT request_count FROM reel_import_usage WHERE user_id = ? AND day_utc = ?')
      .bind(userId, dayUtc)
      .first<{ request_count: number }>();
    return { allowed: false, count: existing?.request_count ?? 0 };
  }

  const row = await db
    .prepare(
      `INSERT INTO reel_import_usage (user_id, day_utc, request_count)
       VALUES (?, ?, 1)
       ON CONFLICT(user_id, day_utc) DO UPDATE SET
         request_count = request_count + 1
       WHERE request_count < ?
       RETURNING request_count`
    )
    .bind(userId, dayUtc, limit)
    .first<{ request_count: number }>();

  if (row && typeof row.request_count === 'number') {
    return { allowed: true, count: row.request_count };
  }

  const current = await db
    .prepare('SELECT request_count FROM reel_import_usage WHERE user_id = ? AND day_utc = ?')
    .bind(userId, dayUtc)
    .first<{ request_count: number }>();

  return { allowed: false, count: current?.request_count ?? limit };
}
