import type { CanonicalGenre, MoodDefinition, MoodId } from './types';

export const CANONICAL_GENRES: readonly CanonicalGenre[] = [
  'Action',
  'Adventure',
  'Animation',
  'Biography',
  'Comedy',
  'Crime',
  'Documentary',
  'Drama',
  'Family',
  'Fantasy',
  'History',
  'Horror',
  'Musical',
  'Mystery',
  'Romance',
  'Sci-Fi',
  'Thriller',
  'War',
  'Other',
];

export const MOODS: readonly MoodDefinition[] = [
  {
    id: 'feel-good',
    label: 'Feel-Good',
    cue: 'Light, warm & fun',
    genres: ['Comedy', 'Family', 'Romance', 'Musical', 'Animation'],
  },
  {
    id: 'mind-bender',
    label: 'Mind-Bender',
    cue: 'Clever & twisted',
    genres: ['Sci-Fi', 'Mystery', 'Thriller'],
  },
  {
    id: 'edge-of-seat',
    label: 'Edge of Seat',
    cue: 'Fast & tense',
    genres: ['Action', 'Crime', 'Thriller', 'Horror', 'War'],
  },
  {
    id: 'deep-moving',
    label: 'Deep & Moving',
    cue: 'Story & heart',
    genres: ['Drama', 'Biography', 'History', 'Documentary'],
  },
  {
    id: 'late-night',
    label: 'Late-Night',
    cue: 'Easy escape',
    genres: ['Fantasy', 'Adventure', 'Animation', 'Sci-Fi', 'Romance'],
  },
];

interface GenreRule {
  pattern: RegExp;
  genres: readonly CanonicalGenre[];
}

const GENRE_RULES: readonly GenreRule[] = [
  { pattern: /\b(?:dramedy|comedy drama|tragicomedy)\b/gi, genres: ['Comedy', 'Drama'] },
  { pattern: /\b(?:rom com|romcom|romantic comedy)\b/gi, genres: ['Romance', 'Comedy'] },
  { pattern: /\bdocudrama\b/gi, genres: ['Documentary', 'Drama'] },
  { pattern: /\b(?:neo noir|film noir|noir)\b/gi, genres: ['Crime', 'Mystery'] },
  { pattern: /\bheist\b/gi, genres: ['Crime', 'Thriller'] },
  { pattern: /\bsuperhero\b/gi, genres: ['Action', 'Adventure'] },
  { pattern: /\b(?:science fiction|sci fi|cyberpunk|space opera|dystopian)\b/gi, genres: ['Sci-Fi'] },
  { pattern: /\b(?:animated|animation|anime|stop motion|computer animated)\b/gi, genres: ['Animation'] },
  { pattern: /\b(?:biographical|biography|biopic|docubiopic)\b/gi, genres: ['Biography'] },
  { pattern: /\bdocumentar(?:y|ies)\b/gi, genres: ['Documentary'] },
  { pattern: /\bcoming of age\b/gi, genres: ['Drama'] },
  { pattern: /\b(?:buddy film|buddy comedy|slapstick|satire|satirical|parody|comed(?:y|ic))\b/gi, genres: ['Comedy'] },
  { pattern: /\b(?:romance|romantic|love story)\b/gi, genres: ['Romance'] },
  { pattern: /\bmusical\b/gi, genres: ['Musical'] },
  { pattern: /\b(?:crime|gangster|mafia|mob|police procedural|detective fiction)\b/gi, genres: ['Crime'] },
  { pattern: /\b(?:thriller|suspense)\b/gi, genres: ['Thriller'] },
  { pattern: /\b(?:mystery|whodunit|whodunnit|detective)\b/gi, genres: ['Mystery'] },
  { pattern: /\b(?:horror|slasher|zombie|supernatural horror|vampire|ghost story)\b/gi, genres: ['Horror'] },
  { pattern: /\b(?:war|anti war|military drama)\b/gi, genres: ['War'] },
  { pattern: /\b(?:historical|history|period drama|period piece)\b/gi, genres: ['History'] },
  { pattern: /\b(?:fantasy|fairy tale|dark fantasy|epic fantasy)\b/gi, genres: ['Fantasy'] },
  { pattern: /\b(?:family|children(?:'s)?|kids)\b/gi, genres: ['Family'] },
  { pattern: /\b(?:adventure|survival)\b/gi, genres: ['Adventure'] },
  { pattern: /\b(?:action|martial arts|wuxia|spy|espionage)\b/gi, genres: ['Action'] },
  { pattern: /\b(?:drama|dramatic|melodrama|psychological drama|sports drama|tragedy)\b/gi, genres: ['Drama'] },
];

const MAX_GENRES = 4;
const IMDB_ID_PATTERN = /^tt\d{5,10}$/;
const IMDB_POSTER_HOST_PATTERN = /^(?:m\.media-amazon\.com|ia\.media-imdb\.com|images-na\.ssl-images-amazon\.com)$/i;
const IMDB_POSTER_SIZE_PATTERN = /\._V1_[^/?#]*\.(jpe?g|png|webp)(?=$|[?#])/i;

interface MatchedGenre {
  genre: CanonicalGenre;
  index: number;
}

function normalizeLabelText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeGenres(rawList: readonly string[]): CanonicalGenre[] {
  const result: CanonicalGenre[] = [];
  const seen = new Set<CanonicalGenre>();

  for (const raw of rawList) {
    if (typeof raw !== 'string') {
      continue;
    }
    const normalized = normalizeLabelText(raw);
    if (!normalized) {
      continue;
    }

    const matches: MatchedGenre[] = [];
    for (const rule of GENRE_RULES) {
      rule.pattern.lastIndex = 0;
      let match: RegExpExecArray | null = rule.pattern.exec(normalized);
      while (match !== null) {
        const baseIndex = match.index;
        rule.genres.forEach((genre, offset) => {
          matches.push({ genre, index: baseIndex + offset * 0.01 });
        });
        match = rule.pattern.exec(normalized);
      }
    }

    matches.sort((a, b) => a.index - b.index);
    for (const entry of matches) {
      if (entry.genre === 'Other' || seen.has(entry.genre)) {
        continue;
      }
      seen.add(entry.genre);
      result.push(entry.genre);
      if (result.length >= MAX_GENRES) {
        return result;
      }
    }
  }

  return result.length > 0 ? result : ['Other'];
}

export function deriveMoods(genres: readonly CanonicalGenre[]): MoodId[] {
  if (genres.length === 0) {
    return [];
  }
  const genreSet = new Set<CanonicalGenre>(genres);
  const isDarkTone =
    (genreSet.has('Thriller') || genreSet.has('Horror')) &&
    !genreSet.has('Family') &&
    !genreSet.has('Animation');
  const moods: MoodId[] = [];
  for (const mood of MOODS) {
    if (mood.id === 'feel-good' && isDarkTone) {
      continue;
    }
    if (mood.genres.some((genre) => genreSet.has(genre))) {
      moods.push(mood.id);
    }
  }
  return moods;
}

function extractFirstSentence(text: string): string {
  const clean = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return '';
  }
  const match = clean.match(/^(.+?[.!?])(?:\s|$)/);
  return match ? match[1] : clean;
}

export function extractGenresFromText(text: string): CanonicalGenre[] {
  const firstSentence = extractFirstSentence(text);
  if (!firstSentence) {
    return ['Other'];
  }

  // Prefer the lead definition clause before production credits to avoid false hits.
  const leadSplit = firstSentence.split(
    /\b(?:directed|written|produced|starring|distributed|based|co-written|co-directed|that follows|which follows|about)\b/i
  );
  const leadClause = leadSplit[0]?.trim() ?? '';
  if (leadClause) {
    const fromClause = normalizeGenres([leadClause]);
    if (!(fromClause.length === 1 && fromClause[0] === 'Other')) {
      return fromClause;
    }
  }

  return normalizeGenres([firstSentence]);
}

export function resizeImdbPoster(url: string, width = 500): string {
  if (!url) {
    return url;
  }
  const safeWidth = Number.isFinite(width) && width > 0 ? Math.round(width) : 500;
  try {
    const parsed = new URL(url);
    if (!IMDB_POSTER_HOST_PATTERN.test(parsed.hostname)) {
      return url;
    }
    const rewritten = url.replace(IMDB_POSTER_SIZE_PATTERN, `._V1_UX${safeWidth}_.$1`);
    return rewritten;
  } catch {
    return url;
  }
}

export function isValidImdbId(id: string): boolean {
  return IMDB_ID_PATTERN.test(id);
}

const ABBREVIATIONS = new Set([
  'mr.',
  'mrs.',
  'ms.',
  'dr.',
  'st.',
  'jr.',
  'sr.',
  'prof.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'u.s.',
  'u.k.',
]);

function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') {
      continue;
    }
    const next = text[i + 1];
    if (next !== undefined && next !== ' ') {
      continue;
    }

    const slice = text.slice(start, i + 1).trim();
    const lastToken = slice.split(/\s+/).pop()?.toLowerCase() ?? '';
    const isInitial = /^[a-z]\.$/.test(lastToken);
    if (ch === '.' && (ABBREVIATIONS.has(lastToken) || isInitial)) {
      continue;
    }

    if (slice) {
      sentences.push(slice);
    }
    start = i + 1;
  }

  const remainder = text.slice(start).trim();
  if (remainder) {
    sentences.push(remainder);
  }
  return sentences;
}

function stripNoisyPronunciationParens(text: string): string {
  // Remove leading phonetic, transliteration, or non-Latin parentheticals right after the title.
  const lead = text.slice(0, 140).replace(/\s*\(([^)]{1,100})\)/g, (full, inner: string) => {
    const isNoisy =
      /\b(?:ipa|pronounced|transl\.?|lit\.?|hindi|tamil|telugu|malayalam|kannada|bengali|japanese|korean|french|spanish|german|mandarin|cantonese|russian|arabic)\s*[:;]?/i.test(
        inner
      ) ||
      /[/ˈˌːəɪʊɔɑʃʒθðŋ]/.test(inner) ||
      /[\u0900-\u0DFF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\u0400-\u04FF\u0600-\u06FF\u0370-\u03FF]/.test(
        inner
      );
    return isNoisy ? '' : full;
  });
  return lead + text.slice(140);
}

export function trimSynopsis(text: string, maxChars = 320): string {
  if (!text) {
    return '';
  }
  const safeMax = Number.isFinite(maxChars) && maxChars > 10 ? Math.floor(maxChars) : 320;
  const withoutTags = text.replace(/<[^>]*>/g, ' ');
  const withoutParens = stripNoisyPronunciationParens(withoutTags);
  const cleaned = withoutParens
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();

  if (!cleaned) {
    return '';
  }

  const sentences = splitSentences(cleaned);
  if (sentences.length === 0) {
    return '';
  }

  const first = sentences[0];
  if (first.length > safeMax) {
    const budget = safeMax - 1;
    const sliced = first.slice(0, budget);
    const lastSpace = sliced.lastIndexOf(' ');
    const trimmed = (lastSpace > budget * 0.4 ? sliced.slice(0, lastSpace) : sliced).replace(
      /[,;:\-\s]+$/,
      ''
    );
    return `${trimmed}…`;
  }

  let output = first;
  const maxSentences = Math.min(3, sentences.length);
  for (let i = 1; i < maxSentences; i += 1) {
    const candidate = `${output} ${sentences[i]}`;
    if (candidate.length > safeMax) {
      break;
    }
    output = candidate;
  }

  return output;
}
