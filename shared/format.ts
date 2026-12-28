import type { MediaType, SearchCandidate } from './types';

export const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
]);

export function formatRuntime(minutes: number | null | undefined): string | null {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) {
    return null;
  }
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours === 0) {
    return `${mins} m`;
  }
  if (mins === 0) {
    return `${hours} h`;
  }
  return `${hours} h ${mins} m`;
}

export function formatSeasonCount(seasonCount: number | null | undefined): string | null {
  if (seasonCount == null || !Number.isFinite(seasonCount) || seasonCount < 1) {
    return null;
  }
  const count = Math.round(seasonCount);
  return `${count} ${count === 1 ? 'season' : 'seasons'}`;
}

export function formatDurationSummary(
  input: {
    mediaType?: MediaType;
    runtimeMinutes?: number | null;
    seasonCount?: number | null;
  },
  variant: 'detail' | 'card' = 'detail'
): string | null {
  if (input.mediaType === 'series') {
    const seasons = formatSeasonCount(input.seasonCount);
    const epRuntime = formatRuntime(input.runtimeMinutes);
    const epLabel = epRuntime ? `${epRuntime}/ep` : null;
    if (variant === 'card') {
      return seasons ?? epLabel;
    }
    const parts = [seasons, epLabel].filter((part): part is string => Boolean(part));
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  return formatRuntime(input.runtimeMinutes);
}

export function extractYouTubeId(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  let candidate: string | null = null;
  if (host === 'youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0] ?? null;
    candidate = seg;
  } else if (parsed.pathname === '/watch') {
    candidate = parsed.searchParams.get('v');
  } else {
    const match = parsed.pathname.match(/^\/(?:embed|shorts)\/([^/?#]+)/);
    candidate = match ? match[1] : null;
  }

  if (!candidate || !YOUTUBE_ID_PATTERN.test(candidate)) {
    return null;
  }
  return candidate;
}

export function buildCanonicalYouTubeUrl(videoId: string): string | null {
  const trimmed = videoId.trim();
  if (!YOUTUBE_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return `https://www.youtube.com/watch?v=${trimmed}`;
}

export function buildYouTubeThumbnailUrl(videoId: string): string {
  const trimmed = videoId.trim();
  if (!YOUTUBE_ID_PATTERN.test(trimmed)) {
    throw new Error('Invalid YouTube video ID');
  }
  return `https://i.ytimg.com/vi/${trimmed}/hqdefault.jpg`;
}

export function buildYouTubeEmbedUrl(videoId: string): string {
  const trimmed = videoId.trim();
  if (!YOUTUBE_ID_PATTERN.test(trimmed)) {
    throw new Error('Invalid YouTube video ID');
  }
  return `https://www.youtube-nocookie.com/embed/${trimmed}?autoplay=1&rel=0`;
}

export function buildYouTubeTrailerSearchUrl(title: string, year?: number | null): string {
  const query = [title.trim(), year != null ? String(year) : '', 'official trailer']
    .filter(Boolean)
    .join(' ');
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
}

export function mapSearchKindToMediaType(kind: SearchCandidate['kind']): MediaType {
  return kind === 'series' ? 'series' : 'movie';
}
