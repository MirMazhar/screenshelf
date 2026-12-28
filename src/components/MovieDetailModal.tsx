import { Check, ExternalLink, Play, RefreshCw, RotateCcw, Trash2, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  buildCanonicalYouTubeUrl,
  buildYouTubeEmbedUrl,
  buildYouTubeThumbnailUrl,
  buildYouTubeTrailerSearchUrl,
  extractYouTubeId,
  formatDurationSummary,
} from '../../shared/format.ts';
import { CANONICAL_GENRES, deriveMoods, MOODS } from '../../shared/genres.ts';
import type { CanonicalGenre, MovieRecord } from '../../shared/types.ts';
import { PosterImage } from './PosterImage.tsx';

interface MovieDetailModalProps {
  movie: MovieRecord | null;
  isEnriching?: boolean;
  onRefreshDetails?: (movieId: string) => void;
  onClose: () => void;
  onUpdateGenres: (movieId: string, genres: CanonicalGenre[]) => void;
  onUpdateSourceNote: (movieId: string, note: string) => void;
  onToggleWatched: (movieId: string) => void;
  onRemove: (movieId: string) => void;
}

function getSafeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function MovieDetailModal({
  movie,
  isEnriching = false,
  onRefreshDetails,
  onClose,
  onUpdateGenres,
  onUpdateSourceNote,
  onToggleWatched,
  onRemove,
}: MovieDetailModalProps) {
  const [noteDraft, setNoteDraft] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [playingTrailerMovieId, setPlayingTrailerMovieId] = useState<string | null>(null);

  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const isOpen = movie !== null;

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    setNoteDraft(movie?.sourceNote ?? '');
    setConfirmRemove(false);
  }, [movie?.id, movie?.sourceNote]);

  useEffect(() => {
    setPlayingTrailerMovieId(null);
  }, [movie?.id]);

  useEffect(() => {
    if (!isOpen) return;

    lastFocusedRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 10);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', handleKeyDown);
      lastFocusedRef.current?.focus();
    };
  }, [isOpen]);

  if (!movie) return null;

  const isSeries = movie.mediaType === 'series';
  const durationLabel = formatDurationSummary(movie, 'detail');
  const trailerVideoId = extractYouTubeId(movie.trailerUrl);
  const safeTrailerWatchUrl = trailerVideoId ? buildCanonicalYouTubeUrl(trailerVideoId) : null;
  const isPlayingTrailer = playingTrailerMovieId === movie.id && trailerVideoId !== null;
  const trailerSearchUrl = buildYouTubeTrailerSearchUrl(movie.title, movie.year);
  const safeWikiUrl = getSafeExternalUrl(movie.wikipediaUrl);
  const derivedMoodIds = deriveMoods(movie.genres);
  const derivedMoodLabels = MOODS.filter((m) => derivedMoodIds.includes(m.id));
  const noteDirty = noteDraft.trim() !== (movie.sourceNote ?? '').trim();

  const handleToggleGenre = (genre: CanonicalGenre) => {
    const hasGenre = movie.genres.includes(genre);
    let next: CanonicalGenre[];

    if (hasGenre) {
      next = movie.genres.filter((g) => g !== genre);
      if (next.length === 0) {
        next = ['Other'];
      }
    } else if (genre === 'Other') {
      next = ['Other'];
    } else {
      const withoutOther = movie.genres.filter((g) => g !== 'Other');
      next = [...withoutOther, genre];
    }

    onUpdateGenres(movie.id, next);
  };

  const commitNote = () => {
    const trimmed = noteDraft.trim().slice(0, 160);
    if (trimmed !== (movie.sourceNote ?? '').trim()) {
      onUpdateSourceNote(movie.id, trimmed);
    }
  };

  const handleNoteSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    commitNote();
  };

  const handleConfirmRemove = () => {
    onRemove(movie.id);
    setConfirmRemove(false);
  };

  return (
    <div
      className="modal-backdrop modal-backdrop--drawer"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="movie-detail-title"
      >
        <div className="panel-header">
          <h2 className="panel-title">{isSeries ? 'Series details' : 'Movie details'}</h2>
          <div className="panel-header-actions">
            {onRefreshDetails && (
              <button
                type="button"
                className="icon-btn icon-btn--square"
                onClick={() => onRefreshDetails(movie.id)}
                disabled={isEnriching}
                aria-label="Refresh details from TMDB"
                title="Refresh details"
              >
                <RefreshCw size={16} className={isEnriching ? 'spin' : undefined} aria-hidden="true" />
              </button>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              className="icon-btn icon-btn--square"
              onClick={onClose}
              aria-label="Close movie details"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="panel-body">
          <div className="detail-hero">
            <div className="detail-poster">
              <PosterImage posterUrl={movie.posterUrl} title={movie.title} year={movie.year} />
            </div>

            <div className="detail-heading">
              <h3 id="movie-detail-title" className="detail-title">
                {movie.title}
              </h3>

              {(movie.mediaType || movie.year != null || durationLabel) && (
                <div className="detail-facts">
                  {movie.mediaType && (
                    <span
                      className={
                        isSeries
                          ? 'detail-type-badge detail-type-badge--series'
                          : 'detail-type-badge'
                      }
                    >
                      {isSeries ? 'Series' : 'Movie'}
                    </span>
                  )}
                  {movie.year != null && <span className="detail-fact-mono">{movie.year}</span>}
                  {movie.year != null && durationLabel && (
                    <span className="meta-dot" aria-hidden="true">
                      ·
                    </span>
                  )}
                  {durationLabel && <span className="detail-fact-mono">{durationLabel}</span>}
                </div>
              )}

              {movie.director && (
                <p className="detail-director">
                  {isSeries ? 'Created by ' : 'Directed by '}
                  <strong>{movie.director}</strong>
                </p>
              )}
            </div>
          </div>

          <div>
            <div className="detail-section-header">
              <span className="detail-section-label">Synopsis</span>
              {isEnriching && <span className="detail-enrich-status">Updating details…</span>}
            </div>
            {movie.synopsis ? (
              <p className="detail-synopsis">{movie.synopsis}</p>
            ) : (
              <p className="detail-synopsis-empty">
                {isEnriching ? 'Fetching a spoiler-free plot…' : 'No synopsis available yet.'}
              </p>
            )}
            {safeWikiUrl && (
              <a
                href={safeWikiUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="detail-wiki-link"
              >
                <span>Read on Wikipedia</span>
                <ExternalLink size={14} aria-hidden="true" />
              </a>
            )}
          </div>

          <div>
            <span className="detail-section-label">Trailer</span>
            {trailerVideoId ? (
              <>
                <div className="trailer-box">
                  {isPlayingTrailer ? (
                    <iframe
                      key={`${movie.id}:${trailerVideoId}`}
                      className="trailer-iframe"
                      src={buildYouTubeEmbedUrl(trailerVideoId)}
                      title={`${movie.title} trailer`}
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  ) : (
                    <button
                      type="button"
                      className="trailer-poster-btn"
                      onClick={() => setPlayingTrailerMovieId(movie.id)}
                      aria-label={`Play ${movie.title} trailer`}
                    >
                      <img
                        src={buildYouTubeThumbnailUrl(trailerVideoId)}
                        alt={`${movie.title} trailer thumbnail`}
                        loading="lazy"
                        className="trailer-thumb-img"
                      />
                      <span className="trailer-play-pill">
                        <Play size={14} fill="currentColor" aria-hidden="true" />
                        <span>Play trailer</span>
                      </span>
                    </button>
                  )}
                </div>
                {safeTrailerWatchUrl && (
                  <a
                    href={safeTrailerWatchUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="detail-wiki-link"
                  >
                    <span>Open on YouTube</span>
                    <ExternalLink size={14} aria-hidden="true" />
                  </a>
                )}
              </>
            ) : (
              <a
                href={trailerSearchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="detail-wiki-link detail-wiki-link--flush"
              >
                <Play size={13} aria-hidden="true" />
                <span>Search trailer on YouTube</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            )}
          </div>

          {movie.cast && (
            <div>
              <span className="detail-section-label">Cast</span>
              <p className="detail-cast">{movie.cast}</p>
            </div>
          )}

          <div>
            <span className="detail-section-label" id="detail-genres-label">
              Genres
            </span>
            <div className="chip-grid" role="group" aria-labelledby="detail-genres-label">
              {CANONICAL_GENRES.map((genre) => {
                const active = movie.genres.includes(genre);
                return (
                  <button
                    key={genre}
                    type="button"
                    className="chip-toggle"
                    aria-pressed={active}
                    onClick={() => handleToggleGenre(genre)}
                  >
                    {genre}
                  </button>
                );
              })}
            </div>
          </div>

          {derivedMoodLabels.length > 0 && (
            <div>
              <span className="detail-section-label">Moods</span>
              <div className="chip-grid">
                {derivedMoodLabels.map((mood) => (
                  <span key={mood.id} className="mood-tag" title={mood.cue}>
                    {mood.label}
                  </span>
                ))}
              </div>
            </div>
          )}

          <form className="field" onSubmit={handleNoteSubmit}>
            <label htmlFor="detail-source-note" className="detail-section-label">
              Where I heard about it
            </label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                id="detail-source-note"
                type="text"
                className="input"
                maxLength={160}
                value={noteDraft}
                onChange={(event) => setNoteDraft(event.target.value)}
                onBlur={commitNote}
                placeholder="e.g. Friend recommendation, Instagram reel"
              />
              {noteDirty && (
                <button type="submit" className="btn btn--secondary">
                  Save
                </button>
              )}
            </div>
          </form>
        </div>

        <div className="panel-footer">
          {confirmRemove ? (
            <div className="confirm-group">
              <button
                type="button"
                className="btn btn--danger-solid"
                onClick={handleConfirmRemove}
              >
                <Trash2 size={15} aria-hidden="true" />
                <span>Confirm remove</span>
              </button>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => setConfirmRemove(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn--danger-ghost"
              onClick={() => setConfirmRemove(true)}
            >
              <Trash2 size={15} aria-hidden="true" />
              <span>Remove</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn--primary"
            onClick={() => onToggleWatched(movie.id)}
          >
            {movie.watched ? (
              <>
                <RotateCcw size={15} aria-hidden="true" />
                <span>Move to Watchlist</span>
              </>
            ) : (
              <>
                <Check size={15} aria-hidden="true" />
                <span>Mark as Watched</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
