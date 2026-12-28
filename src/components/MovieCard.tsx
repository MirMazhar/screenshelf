import { Check, Play } from 'lucide-react';
import { extractYouTubeId, formatDurationSummary } from '../../shared/format.ts';
import type { MovieRecord } from '../../shared/types.ts';
import { PosterImage } from './PosterImage.tsx';

interface MovieCardProps {
  movie: MovieRecord;
  onOpen: (movieId: string) => void;
  onToggleWatched: (movieId: string) => void;
}

export function MovieCard({ movie, onOpen, onToggleWatched }: MovieCardProps) {
  const primaryGenre = movie.genres[0] ?? 'Other';
  const durationLabel = formatDurationSummary(movie, 'card');
  const hasTrailer = extractYouTubeId(movie.trailerUrl) !== null;
  const metaParts: Array<{ key: string; text: string; mono?: boolean }> = [];
  if (movie.year != null) {
    metaParts.push({ key: 'year', text: String(movie.year), mono: true });
  }
  if (durationLabel) {
    metaParts.push({ key: 'duration', text: durationLabel, mono: true });
  }
  metaParts.push({ key: 'genre', text: primaryGenre });

  return (
    <article className="movie-card">
      <div className="movie-card-poster-wrap">
        <button
          type="button"
          className="movie-card-open-btn"
          onClick={() => onOpen(movie.id)}
          aria-label={`Open details for ${movie.title}`}
        >
          <PosterImage posterUrl={movie.posterUrl} title={movie.title} year={movie.year} />
        </button>

        {movie.mediaType && (
          <span
            className={
              movie.mediaType === 'series'
                ? 'movie-card-type-badge movie-card-type-badge--series'
                : 'movie-card-type-badge'
            }
          >
            {movie.mediaType === 'series' ? 'Series' : 'Movie'}
          </span>
        )}

        {hasTrailer && (
          <span className="movie-card-trailer-dot" title="Trailer attached" aria-hidden="true">
            <Play size={10} fill="currentColor" strokeWidth={2} />
          </span>
        )}

        <button
          type="button"
          className="card-quick-check"
          data-watched={movie.watched ? 'true' : 'false'}
          onClick={() => onToggleWatched(movie.id)}
          aria-label={
            movie.watched ? `Move ${movie.title} back to watchlist` : `Mark ${movie.title} as watched`
          }
          title={movie.watched ? 'Move to watchlist' : 'Mark as watched'}
        >
          <Check size={15} strokeWidth={2.4} aria-hidden="true" />
        </button>
      </div>

      <div className="movie-card-body">
        <button type="button" className="movie-card-title-btn" onClick={() => onOpen(movie.id)}>
          {movie.title}
        </button>

        <div className="movie-card-meta">
          {metaParts.map((part, idx) => (
            <span key={part.key} className="movie-card-meta-item">
              {idx > 0 && (
                <span className="meta-dot" aria-hidden="true">
                  ·
                </span>
              )}
              <span className={part.mono ? 'movie-card-year' : undefined}>{part.text}</span>
            </span>
          ))}
        </div>
      </div>
    </article>
  );
}
