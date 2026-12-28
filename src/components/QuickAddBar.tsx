import { Check, Link2, Loader2, Plus, Search, X } from 'lucide-react';
import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { mapSearchKindToMediaType } from '../../shared/format.ts';
import type { MovieDetails, MovieRecord, SearchCandidate } from '../../shared/types.ts';
import { extractSocialVideoUrl } from '../hooks/usePwa.ts';
import { fetchMovieDetailsApi, searchMoviesApi } from '../lib/api.ts';
import { findDuplicate } from '../lib/storage.ts';
import { PosterImage } from './PosterImage.tsx';

interface QuickAddBarProps {
  movies: MovieRecord[];
  onAddMovie: (details: MovieDetails, candidate: SearchCandidate) => void;
  onOpenExisting: (movieId: string) => void;
  onOpenManualAdd: (seedTitle: string) => void;
  onOpenReelImport?: (seedUrl?: string) => void;
  externalQuery?: string | null;
  onExternalQueryConsumed?: () => void;
}

const DEBOUNCE_MS = 350;
const MIN_QUERY_LENGTH = 2;

export function QuickAddBar({
  movies,
  onAddMovie,
  onOpenExisting,
  onOpenManualAdd,
  onOpenReelImport,
  externalQuery,
  onExternalQueryConsumed,
}: QuickAddBarProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchCandidate[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [addingId, setAddingId] = useState<string | null>(null);

  const containerRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const detailsAbortRef = useRef<AbortController | null>(null);
  const skipDebounceForQueryRef = useRef<string | null>(null);

  const runSearch = useCallback(async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    searchAbortRef.current?.abort();

    if (trimmed.length < MIN_QUERY_LENGTH) {
      setResults([]);
      setIsLoading(false);
      setHasSearched(false);
      setError(null);
      setActiveIndex(-1);
      return;
    }

    const controller = new AbortController();
    searchAbortRef.current = controller;

    setIsLoading(true);
    setError(null);
    setIsOpen(true);

    try {
      const hits = await searchMoviesApi(trimmed, controller.signal);
      if (controller.signal.aborted) return;
      setResults(hits);
      setHasSearched(true);
      setActiveIndex(hits.length > 0 ? 0 : -1);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (controller.signal.aborted) return;
      setResults([]);
      setHasSearched(true);
      setActiveIndex(-1);
      setError(err instanceof Error ? err.message : 'Could not search right now. Try adding manually.');
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, []);

  // Debounced search on user typing
  useEffect(() => {
    const trimmed = query.trim();
    if (skipDebounceForQueryRef.current !== null && skipDebounceForQueryRef.current === trimmed) {
      skipDebounceForQueryRef.current = null;
      return;
    }
    skipDebounceForQueryRef.current = null;

    if (trimmed.length < MIN_QUERY_LENGTH) {
      searchAbortRef.current?.abort();
      setResults([]);
      setIsLoading(false);
      setHasSearched(false);
      setError(null);
      setActiveIndex(-1);
      return;
    }

    const timer = window.setTimeout(() => {
      void runSearch(trimmed);
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [query, runSearch]);

  // Trigger immediate search when Web Share Target or EmptyState chip provides a query
  useEffect(() => {
    if (!externalQuery) return;
    const trimmed = externalQuery.trim();
    if (!trimmed) return;

    skipDebounceForQueryRef.current = trimmed;
    setQuery(trimmed);
    setIsOpen(true);
    inputRef.current?.focus();
    void runSearch(trimmed);
    onExternalQueryConsumed?.();
  }, [externalQuery, onExternalQueryConsumed, runSearch]);

  // Abort pending requests on unmount
  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      detailsAbortRef.current?.abort();
    };
  }, []);

  // Global `/` shortcut to focus search
  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
      if (query.trim()) {
        setIsOpen(true);
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [query]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [isOpen]);

  const handleSelectCandidate = useCallback(
    async (candidate: SearchCandidate) => {
      const existing = findDuplicate(movies, {
        imdbId: candidate.imdbId,
        title: candidate.title,
        year: candidate.year,
      });

      if (existing) {
        setIsOpen(false);
        setQuery('');
        setResults([]);
        setHasSearched(false);
        onOpenExisting(existing.id);
        return;
      }

      detailsAbortRef.current?.abort();
      const controller = new AbortController();
      detailsAbortRef.current = controller;

      setAddingId(candidate.imdbId);
      setError(null);

      try {
        const details = await fetchMovieDetailsApi(candidate, controller.signal);
        if (controller.signal.aborted) return;
        onAddMovie(details, candidate);
        setQuery('');
        setResults([]);
        setHasSearched(false);
        setActiveIndex(-1);
        setIsOpen(false);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Could not load movie details right now.');
      } finally {
        if (!controller.signal.aborted) {
          setAddingId(null);
        }
      }
    },
    [movies, onAddMovie, onOpenExisting]
  );

  const interceptReelUrl = useCallback(
    (rawText: string): boolean => {
      if (!onOpenReelImport) return false;
      const detected = extractSocialVideoUrl(rawText);
      if (!detected) return false;

      searchAbortRef.current?.abort();
      detailsAbortRef.current?.abort();
      skipDebounceForQueryRef.current = null;
      setQuery('');
      setResults([]);
      setHasSearched(false);
      setError(null);
      setActiveIndex(-1);
      setAddingId(null);
      setIsOpen(false);
      onOpenReelImport(detected);
      return true;
    },
    [onOpenReelImport]
  );

  const handleClear = () => {
    searchAbortRef.current?.abort();
    detailsAbortRef.current?.abort();
    skipDebounceForQueryRef.current = null;
    setQuery('');
    setResults([]);
    setHasSearched(false);
    setError(null);
    setActiveIndex(-1);
    setAddingId(null);
    setIsOpen(false);
    inputRef.current?.focus();
  };

  const handleManualAdd = () => {
    const seed = query.trim();
    setIsOpen(false);
    onOpenManualAdd(seed);
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      if (isOpen) {
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      if (results.length === 0) return;
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(0);
        return;
      }
      setActiveIndex((prev) => (prev + 1) % results.length);
      return;
    }

    if (event.key === 'ArrowUp') {
      if (results.length === 0) return;
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(results.length - 1);
        return;
      }
      setActiveIndex((prev) => (prev <= 0 ? results.length - 1 : prev - 1));
      return;
    }

    if (event.key === 'Enter') {
      if (isOpen && activeIndex >= 0 && activeIndex < results.length && !addingId) {
        event.preventDefault();
        void handleSelectCandidate(results[activeIndex]);
      }
    }
  };

  const trimmedQuery = query.trim();
  const showDropdown = isOpen && trimmedQuery.length > 0;
  const activeOptionId =
    showDropdown && activeIndex >= 0 && activeIndex < results.length
      ? `quick-add-opt-${activeIndex}`
      : undefined;

  return (
    <section className="search-section" ref={containerRef} aria-label="Add a movie">
      <div className="search-box">
        {isLoading ? (
          <Loader2 size={18} className="search-icon spin" aria-hidden="true" />
        ) : (
          <Search size={18} className="search-icon" aria-hidden="true" />
        )}

        <input
          ref={inputRef}
          type="search"
          className="search-input"
          value={query}
          onChange={(event) => {
            const nextValue = event.target.value;
            if (interceptReelUrl(nextValue)) {
              return;
            }
            setQuery(nextValue);
            if (nextValue.trim()) {
              setIsOpen(true);
            } else {
              setIsOpen(false);
            }
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData('text');
            if (interceptReelUrl(pasted)) {
              event.preventDefault();
            }
          }}
          onFocus={() => {
            if (trimmedQuery && (results.length > 0 || error || hasSearched)) {
              setIsOpen(true);
            }
          }}
          onKeyDown={handleInputKeyDown}
          placeholder="Search a movie or series to save…"
          aria-label="Search for a movie or series to add to your watchlist"
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls={showDropdown && results.length > 0 ? 'quick-add-listbox' : undefined}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
        />

        {query ? (
          <button
            type="button"
            className="search-clear"
            onClick={handleClear}
            aria-label="Clear search"
          >
            <X size={16} aria-hidden="true" />
          </button>
        ) : (
          <kbd className="search-kbd" aria-hidden="true">
            /
          </kbd>
        )}

        {onOpenReelImport && (
          <button
            type="button"
            className="search-reel-btn"
            onClick={() => onOpenReelImport()}
            title="Import from Instagram / Reel link"
            aria-label="Import from reel link"
          >
            <Link2 size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      {showDropdown && (
        <div className="search-dropdown">
          {error && (
            <div className="search-message search-message--error" role="alert">
              {error}
            </div>
          )}

          {trimmedQuery.length < MIN_QUERY_LENGTH && !error && (
            <div className="search-message" role="status">
              Type at least {MIN_QUERY_LENGTH} characters to search.
            </div>
          )}

          {isLoading && results.length === 0 && !error && (
            <div className="search-message" role="status">
              Searching for “{trimmedQuery}”…
            </div>
          )}

          {!isLoading && hasSearched && results.length === 0 && !error && (
            <div className="search-message" role="status">
              No matches found for “{trimmedQuery}”.
            </div>
          )}

          {results.length > 0 && (
            <ul
              id="quick-add-listbox"
              className="search-results-list"
              role="listbox"
              aria-label="Movie search results"
            >
              {results.map((candidate, index) => {
                const duplicate = findDuplicate(movies, {
                  imdbId: candidate.imdbId,
                  title: candidate.title,
                  year: candidate.year,
                });
                const isAdding = addingId === candidate.imdbId;
                const isActive = index === activeIndex;

                return (
                  <li key={candidate.imdbId} role="option" id={`quick-add-opt-${index}`} aria-selected={isActive}>
                    <button
                      type="button"
                      className="search-result-btn"
                      data-active={isActive ? 'true' : 'false'}
                      disabled={addingId !== null}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => void handleSelectCandidate(candidate)}
                    >
                      <div className="search-result-poster">
                        <PosterImage
                          posterUrl={candidate.posterUrl}
                          title={candidate.title}
                          year={candidate.year}
                          compact
                        />
                      </div>

                      <div className="search-result-meta">
                        <div className="search-result-title">{candidate.title}</div>
                        <div className="search-result-sub">
                          <span
                            className={
                              mapSearchKindToMediaType(candidate.kind) === 'series'
                                ? 'search-result-kind search-result-kind--series'
                                : 'search-result-kind'
                            }
                          >
                            {mapSearchKindToMediaType(candidate.kind) === 'series' ? 'Series' : 'Movie'}
                          </span>
                          {candidate.year != null && (
                            <span className="search-result-year">{candidate.year}</span>
                          )}
                          {candidate.year != null && candidate.cast && (
                            <span className="meta-dot" aria-hidden="true">
                              ·
                            </span>
                          )}
                          {candidate.cast && (
                            <span className="search-result-cast">{candidate.cast}</span>
                          )}
                        </div>
                      </div>

                      {isAdding ? (
                        <span className="search-result-status">
                          <Loader2 size={14} className="spin" aria-hidden="true" />
                          <span>Adding</span>
                        </span>
                      ) : duplicate ? (
                        <span className="search-result-status search-result-status--saved">
                          <Check size={14} aria-hidden="true" />
                          <span>Already saved</span>
                        </span>
                      ) : (
                        <span className="search-result-status">
                          <Plus size={14} aria-hidden="true" />
                          <span>Add</span>
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="search-dropdown-footer">
            <span className="search-hint-text">
              {isLoading && results.length > 0 ? 'Updating results…' : "Can't find it?"}
            </span>
            <button type="button" className="text-action-btn" onClick={handleManualAdd}>
              <Plus size={14} aria-hidden="true" />
              <span>Add manually</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
