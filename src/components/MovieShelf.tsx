import { useMemo } from 'react';
import { CANONICAL_GENRES } from '../../shared/genres.ts';
import type { CanonicalGenre, MovieRecord } from '../../shared/types.ts';
import type { SortMode } from './MoodFilterBar.tsx';
import { MovieCard } from './MovieCard.tsx';

interface MovieShelfProps {
  movies: MovieRecord[];
  sortMode: SortMode;
  selectedGenre: CanonicalGenre | null;
  onOpenMovie: (movieId: string) => void;
  onToggleWatched: (movieId: string) => void;
}

interface GenreSection {
  genre: CanonicalGenre;
  items: MovieRecord[];
}

export function MovieShelf({
  movies,
  sortMode,
  selectedGenre,
  onOpenMovie,
  onToggleWatched,
}: MovieShelfProps) {
  const genreSections = useMemo<GenreSection[]>(() => {
    if (sortMode !== 'genre') return [];

    if (selectedGenre) {
      return movies.length > 0 ? [{ genre: selectedGenre, items: movies }] : [];
    }

    const grouped = new Map<CanonicalGenre, MovieRecord[]>();
    for (const movie of movies) {
      const primary = movie.genres[0] ?? 'Other';
      const existing = grouped.get(primary);
      if (existing) {
        existing.push(movie);
      } else {
        grouped.set(primary, [movie]);
      }
    }

    const sections: GenreSection[] = [];
    for (const genre of CANONICAL_GENRES) {
      const items = grouped.get(genre);
      if (items && items.length > 0) {
        sections.push({ genre, items });
      }
    }
    return sections;
  }, [movies, selectedGenre, sortMode]);

  if (sortMode === 'genre') {
    return (
      <div className="shelf-groups">
        {genreSections.map(({ genre, items }) => {
          const headingId = `genre-heading-${genre.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
          return (
            <section key={genre} aria-labelledby={headingId}>
              <div className="genre-group-header">
                <h2 id={headingId} className="genre-group-title">
                  {genre}
                </h2>
                <span className="genre-group-count">
                  {items.length} {items.length === 1 ? 'film' : 'films'}
                </span>
              </div>

              <div className="movie-grid">
                {items.map((movie) => (
                  <MovieCard
                    key={movie.id}
                    movie={movie}
                    onOpen={onOpenMovie}
                    onToggleWatched={onToggleWatched}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <div className="movie-grid">
      {movies.map((movie) => (
        <MovieCard
          key={movie.id}
          movie={movie}
          onOpen={onOpenMovie}
          onToggleWatched={onToggleWatched}
        />
      ))}
    </div>
  );
}
