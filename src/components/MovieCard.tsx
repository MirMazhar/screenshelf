import { Check } from 'lucide-react';
import type { MovieRecord } from '../../shared/types.ts';
import { PosterImage } from './PosterImage.tsx';

interface MovieCardProps {
  movie: MovieRecord;
  onOpen: (movieId: string) => void;
  onToggleWatched: (movieId: string) => void;
}

export function MovieCard({ movie, onOpen, onToggleWatched }: MovieCardProps) {
  const primaryGenre = movie.genres[0] ?? 'Other';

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
          {movie.year != null && (
            <>
              <span className="movie-card-year">{movie.year}</span>
              <span className="meta-dot" aria-hidden="true">
                ·
              </span>
            </>
          )}
          <span>{primaryGenre}</span>
        </div>
      </div>
    </article>
  );
}
