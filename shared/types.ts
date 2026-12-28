export type CanonicalGenre =
  | 'Action'
  | 'Adventure'
  | 'Animation'
  | 'Biography'
  | 'Comedy'
  | 'Crime'
  | 'Documentary'
  | 'Drama'
  | 'Family'
  | 'Fantasy'
  | 'History'
  | 'Horror'
  | 'Musical'
  | 'Mystery'
  | 'Romance'
  | 'Sci-Fi'
  | 'Thriller'
  | 'War'
  | 'Other';

export type MoodId =
  | 'feel-good'
  | 'mind-bender'
  | 'edge-of-seat'
  | 'deep-moving'
  | 'late-night';

export interface MoodDefinition {
  id: MoodId;
  label: string;
  cue: string;
  genres: CanonicalGenre[];
}

export type MediaType = 'movie' | 'series';

export interface SearchCandidate {
  imdbId: string; // e.g. "tt1375666" or "wiki:Some_Title" for Wikipedia fallback hits
  title: string;
  year: number | null;
  posterUrl: string | null;
  cast: string;
  kind: 'movie' | 'tvMovie' | 'short' | 'series' | 'other';
  source: 'imdb' | 'wikipedia';
}

export interface MovieDetails {
  imdbId: string;
  title: string;
  year: number | null;
  posterUrl: string | null;
  synopsis: string;
  genres: CanonicalGenre[];
  moods: MoodId[];
  runtimeMinutes: number | null;
  director: string | null;
  cast: string;
  wikipediaUrl: string | null;
  mediaType?: MediaType;
  trailerUrl?: string | null;
  seasonCount?: number | null;
}

export interface MovieRecord {
  id: string;
  imdbId?: string;
  title: string;
  year: number | null;
  posterUrl: string | null;
  synopsis: string;
  genres: CanonicalGenre[];
  moods: MoodId[];
  runtimeMinutes?: number | null;
  director?: string | null;
  cast?: string;
  sourceNote?: string;
  wikipediaUrl?: string | null;
  mediaType?: MediaType;
  trailerUrl?: string | null;
  seasonCount?: number | null;
  watched: boolean;
  addedAt: string;
  watchedAt?: string;
}

export interface SearchApiResponse {
  query: string;
  results: SearchCandidate[];
}

export interface ApiErrorResponse {
  error: string;
}

export interface AuthUser {
  id: string;
  username: string;
}

export interface AuthMeResponse {
  user: AuthUser | null;
  cloudEnabled: boolean;
}

export interface AuthSuccessResponse {
  user: AuthUser;
}

export interface WatchlistResponse {
  movies: MovieRecord[];
}

export interface WatchlistMergeResponse {
  movies: MovieRecord[];
  addedCount: number;
}

export type ReelPlatform =
  | 'instagram'
  | 'youtube'
  | 'tiktok'
  | 'x'
  | 'facebook'
  | 'text'
  | 'screenshot';

export type ReelMatchMode = 'explicit' | 'scene-guess';
export type MatchConfidence = 'high' | 'likely' | 'possible';

export interface ReelMovieMatchMeta {
  confidence: MatchConfidence;
  clue: string;
}

export interface ReelImportResult {
  status: 'completed';
  isMovieRelated: boolean;
  reason: string;
  platform: ReelPlatform;
  sourceUrl?: string;
  sourceLabel: string;
  movies: MovieDetails[];
  cached: boolean;
  warning?: string;
  matchMode?: ReelMatchMode;
  matchMeta?: Record<string, ReelMovieMatchMeta>;
}

export interface ReelImportPending {
  status: 'pending';
  jobId: string;
  jobToken: string;
  normalizedUrl: string;
  platform: ReelPlatform;
  caption?: string;
}

export type ReelImportResponse = ReelImportResult | ReelImportPending;
