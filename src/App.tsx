import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CANONICAL_GENRES, deriveMoods } from '../shared/genres.ts';
import type { CanonicalGenre, MoodId, MovieDetails, MovieRecord, SearchCandidate } from '../shared/types.ts';
import { EmptyState } from './components/EmptyState.tsx';
import { Header } from './components/Header.tsx';
import { ManualAddModal, type ManualMovieInput } from './components/ManualAddModal.tsx';
import { MoodFilterBar, type SortMode, type WatchFilter } from './components/MoodFilterBar.tsx';
import { MovieDetailModal } from './components/MovieDetailModal.tsx';
import { MovieShelf } from './components/MovieShelf.tsx';
import { QuickAddBar } from './components/QuickAddBar.tsx';
import { readSharedQueryFromUrl, usePwa } from './hooks/usePwa.ts';
import {
  createMovieId,
  exportMoviesJson,
  findDuplicate,
  loadMovies,
  loadTheme,
  mergeMovies,
  parseImportedMovies,
  saveMovies,
  saveTheme,
  type ThemeMode,
} from './lib/storage.ts';

interface ToastState {
  id: number;
  message: string;
  isError?: boolean;
}

const TOAST_DURATION_MS = 3200;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export function App() {
  const [movies, setMovies] = useState<MovieRecord[]>(() => loadMovies());
  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme());
  const [watchFilter, setWatchFilter] = useState<WatchFilter>('to-watch');
  const [selectedMood, setSelectedMood] = useState<MoodId | null>(null);
  const [selectedGenre, setSelectedGenre] = useState<CanonicalGenre | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>('genre');
  const [activeMovieId, setActiveMovieId] = useState<string | null>(null);
  const [manualAddOpen, setManualAddOpen] = useState(false);
  const [manualSeedTitle, setManualSeedTitle] = useState('');
  const [externalSearchQuery, setExternalSearchQuery] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);

  const showToast = useCallback((message: string, isError = false) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, message, isError });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, TOAST_DURATION_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const { canInstall, promptInstall } = usePwa(
    useCallback((message: string) => showToast(message), [showToast])
  );

  // Persist movies to localStorage
  useEffect(() => {
    saveMovies(movies);
  }, [movies]);

  // Apply and persist theme
  useEffect(() => {
    saveTheme(theme);
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#121110' : '#F6F4EF');
    }
  }, [theme]);

  // Consume Web Share Target query params once on mount
  useEffect(() => {
    const shared = readSharedQueryFromUrl();
    if (shared) {
      setExternalSearchQuery(shared);
    }
  }, []);

  const toWatchCount = useMemo(() => movies.filter((m) => !m.watched).length, [movies]);
  const watchedCount = movies.length - toWatchCount;

  const tabMovies = useMemo(
    () => movies.filter((m) => (watchFilter === 'watched' ? m.watched : !m.watched)),
    [movies, watchFilter]
  );

  const availableGenres = useMemo<CanonicalGenre[]>(() => {
    const present = new Set<CanonicalGenre>();
    for (const movie of tabMovies) {
      for (const genre of movie.genres) {
        present.add(genre);
      }
    }
    return CANONICAL_GENRES.filter((genre) => present.has(genre));
  }, [tabMovies]);

  // Clear stale genre filter if that genre is no longer present in the current tab
  useEffect(() => {
    if (selectedGenre && !availableGenres.includes(selectedGenre)) {
      setSelectedGenre(null);
    }
  }, [availableGenres, selectedGenre]);

  const filteredMovies = useMemo(() => {
    const matching = tabMovies.filter((movie) => {
      if (selectedMood && !movie.moods.includes(selectedMood)) return false;
      if (selectedGenre && !movie.genres.includes(selectedGenre)) return false;
      return true;
    });

    return [...matching].sort((a, b) => {
      if (sortMode === 'title') {
        return a.title.localeCompare(b.title);
      }
      if (sortMode === 'year') {
        if (a.year == null && b.year == null) return a.title.localeCompare(b.title);
        if (a.year == null) return 1;
        if (b.year == null) return -1;
        if (b.year !== a.year) return b.year - a.year;
        return a.title.localeCompare(b.title);
      }
      return Date.parse(b.addedAt) - Date.parse(a.addedAt);
    });
  }, [selectedGenre, selectedMood, sortMode, tabMovies]);

  const activeMovie = useMemo(
    () => (activeMovieId ? movies.find((m) => m.id === activeMovieId) ?? null : null),
    [activeMovieId, movies]
  );

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const handleInstall = useCallback(async () => {
    const outcome = await promptInstall();
    if (outcome === 'ios-hint') {
      showToast('Tap Share, then “Add to Home Screen” to install ScreenShelf.');
    } else if (outcome === 'accepted') {
      showToast('ScreenShelf installed.');
    }
  }, [promptInstall, showToast]);

  const handleResetView = useCallback(() => {
    setWatchFilter('to-watch');
    setSelectedMood(null);
    setSelectedGenre(null);
    setActiveMovieId(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleAddFromSearch = useCallback(
    (details: MovieDetails, candidate: SearchCandidate) => {
      const duplicate = findDuplicate(movies, {
        imdbId: details.imdbId || candidate.imdbId,
        title: details.title,
        year: details.year,
      });

      if (duplicate) {
        setActiveMovieId(duplicate.id);
        showToast(`“${duplicate.title}” is already saved.`);
        return;
      }

      const genres: CanonicalGenre[] = details.genres.length > 0 ? details.genres : ['Other'];
      const record: MovieRecord = {
        id: createMovieId(),
        imdbId: details.imdbId || candidate.imdbId,
        title: details.title,
        year: details.year,
        posterUrl: details.posterUrl ?? candidate.posterUrl ?? null,
        synopsis: details.synopsis,
        genres,
        moods: details.moods.length > 0 ? details.moods : deriveMoods(genres),
        runtimeMinutes: details.runtimeMinutes,
        director: details.director,
        cast: details.cast || candidate.cast || undefined,
        wikipediaUrl: details.wikipediaUrl,
        watched: false,
        addedAt: new Date().toISOString(),
      };

      setMovies((prev) => [record, ...prev]);
      setWatchFilter('to-watch');
      showToast(`Saved “${record.title}”.`);
    },
    [movies, showToast]
  );

  const handleOpenManualAdd = useCallback((seedTitle = '') => {
    setManualSeedTitle(seedTitle);
    setManualAddOpen(true);
  }, []);

  const handleAddManualMovie = useCallback(
    (input: ManualMovieInput) => {
      const duplicate = findDuplicate(movies, {
        title: input.title,
        year: input.year,
      });

      if (duplicate) {
        setManualAddOpen(false);
        setActiveMovieId(duplicate.id);
        showToast(`“${duplicate.title}” is already saved.`);
        return;
      }

      const genres: CanonicalGenre[] = [input.genre];
      const record: MovieRecord = {
        id: createMovieId(),
        title: input.title,
        year: input.year,
        posterUrl: null,
        synopsis: input.synopsis,
        genres,
        moods: deriveMoods(genres),
        sourceNote: input.sourceNote || undefined,
        watched: false,
        addedAt: new Date().toISOString(),
      };

      setMovies((prev) => [record, ...prev]);
      setManualAddOpen(false);
      setWatchFilter('to-watch');
      showToast(`Saved “${record.title}”.`);
    },
    [movies, showToast]
  );

  const handleToggleWatched = useCallback(
    (movieId: string) => {
      const target = movies.find((m) => m.id === movieId);
      if (!target) return;

      const nextWatched = !target.watched;
      setMovies((prev) =>
        prev.map((m) =>
          m.id === movieId
            ? {
                ...m,
                watched: nextWatched,
                watchedAt: nextWatched ? new Date().toISOString() : undefined,
              }
            : m
        )
      );
      showToast(nextWatched ? `Marked “${target.title}” as watched.` : `Moved “${target.title}” to To Watch.`);
    },
    [movies, showToast]
  );

  const handleUpdateGenres = useCallback((movieId: string, genres: CanonicalGenre[]) => {
    const clean: CanonicalGenre[] = genres.length > 0 ? genres : ['Other'];
    const moods = deriveMoods(clean);
    setMovies((prev) => prev.map((m) => (m.id === movieId ? { ...m, genres: clean, moods } : m)));
  }, []);

  const handleUpdateSourceNote = useCallback(
    (movieId: string, note: string) => {
      setMovies((prev) =>
        prev.map((m) => (m.id === movieId ? { ...m, sourceNote: note || undefined } : m))
      );
      showToast('Note saved.');
    },
    [showToast]
  );

  const handleRemoveMovie = useCallback(
    (movieId: string) => {
      const target = movies.find((m) => m.id === movieId);
      setMovies((prev) => prev.filter((m) => m.id !== movieId));
      setActiveMovieId(null);
      if (target) {
        showToast(`Removed “${target.title}”.`);
      }
    },
    [movies, showToast]
  );

  const handlePickForMe = useCallback(() => {
    const unwatchedPool = movies.filter((m) => !m.watched);
    const pool =
      watchFilter === 'to-watch' && filteredMovies.length > 0
        ? filteredMovies
        : unwatchedPool.length > 0
          ? unwatchedPool
          : filteredMovies;

    if (pool.length === 0) return;

    const candidates = pool.length > 1 && activeMovieId ? pool.filter((m) => m.id !== activeMovieId) : pool;
    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    setActiveMovieId(picked.id);
    showToast(`Picked “${picked.title}”.`);
  }, [activeMovieId, filteredMovies, movies, showToast, watchFilter]);

  const handleExport = useCallback(() => {
    if (movies.length === 0) {
      showToast('Nothing to export yet.');
      return;
    }
    exportMoviesJson(movies);
    showToast(`Exported ${movies.length} ${movies.length === 1 ? 'movie' : 'movies'}.`);
  }, [movies, showToast]);

  const handleCloseDetailModal = useCallback(() => {
    setActiveMovieId(null);
  }, []);

  const handleCloseManualModal = useCallback(() => {
    setManualAddOpen(false);
  }, []);

  const handleExternalQueryConsumed = useCallback(() => {
    setExternalSearchQuery(null);
  }, []);

  const handleImportFile = useCallback(
    async (file: File) => {
      try {
        if (file.size > MAX_IMPORT_BYTES) {
          throw new Error('This backup file is too large (max 5 MB).');
        }
        const text = await file.text();
        const { valid, skipped } = parseImportedMovies(text);
        const { merged, addedCount } = mergeMovies(movies, valid);
        setMovies(merged);

        const parts = [
          addedCount === 0
            ? 'All movies from this backup are already saved.'
            : `Imported ${addedCount} new ${addedCount === 1 ? 'movie' : 'movies'}.`,
        ];
        if (skipped > 0) {
          parts.push(`Skipped ${skipped} invalid ${skipped === 1 ? 'entry' : 'entries'}.`);
        }
        showToast(parts.join(' '));
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Could not import this backup file.',
          true
        );
      }
    },
    [movies, showToast]
  );

  const handleClearFilters = useCallback(() => {
    setSelectedMood(null);
    setSelectedGenre(null);
  }, []);

  const hasFilters = selectedMood !== null || selectedGenre !== null;
  const canPick = toWatchCount > 0 || filteredMovies.length > 0;

  return (
    <div id="top" className="app-shell">
      <Header
        theme={theme}
        onToggleTheme={handleToggleTheme}
        canInstall={canInstall}
        onInstall={() => void handleInstall()}
        onExport={handleExport}
        onImportFile={(file) => void handleImportFile(file)}
        onResetView={handleResetView}
      />

      <main className="app-main">
        <div className="container">
          <QuickAddBar
            movies={movies}
            onAddMovie={handleAddFromSearch}
            onOpenExisting={setActiveMovieId}
            onOpenManualAdd={handleOpenManualAdd}
            externalQuery={externalSearchQuery}
            onExternalQueryConsumed={handleExternalQueryConsumed}
          />

          {movies.length === 0 ? (
            <EmptyState
              variant="empty-library"
              onQuickSearch={setExternalSearchQuery}
              onOpenManualAdd={() => handleOpenManualAdd('')}
            />
          ) : (
            <>
              <MoodFilterBar
                watchFilter={watchFilter}
                onWatchFilterChange={(next) => {
                  setWatchFilter(next);
                  setSelectedGenre(null);
                }}
                toWatchCount={toWatchCount}
                watchedCount={watchedCount}
                sortMode={sortMode}
                onSortModeChange={setSortMode}
                selectedMood={selectedMood}
                onSelectMood={setSelectedMood}
                availableGenres={availableGenres}
                selectedGenre={selectedGenre}
                onSelectGenre={setSelectedGenre}
                onPickForMe={handlePickForMe}
                canPick={canPick}
              />

              {filteredMovies.length > 0 ? (
                <MovieShelf
                  movies={filteredMovies}
                  sortMode={sortMode}
                  selectedGenre={selectedGenre}
                  onOpenMovie={setActiveMovieId}
                  onToggleWatched={handleToggleWatched}
                />
              ) : watchFilter === 'watched' && watchedCount === 0 && !hasFilters ? (
                <EmptyState
                  variant="empty-watched"
                  onSwitchToWatchlist={() => setWatchFilter('to-watch')}
                />
              ) : (
                <EmptyState variant="no-matches" onClearFilters={handleClearFilters} />
              )}
            </>
          )}
        </div>
      </main>

      <MovieDetailModal
        movie={activeMovie}
        onClose={handleCloseDetailModal}
        onUpdateGenres={handleUpdateGenres}
        onUpdateSourceNote={handleUpdateSourceNote}
        onToggleWatched={handleToggleWatched}
        onRemove={handleRemoveMovie}
      />

      <ManualAddModal
        isOpen={manualAddOpen}
        initialTitle={manualSeedTitle}
        onClose={handleCloseManualModal}
        onAdd={handleAddManualMovie}
      />

      <div className="toast-region" aria-live="polite" aria-atomic="true">
        {toast && (
          <div
            key={toast.id}
            role={toast.isError ? 'alert' : 'status'}
            className={toast.isError ? 'toast-pill toast-pill--error' : 'toast-pill'}
          >
            {toast.message}
          </div>
        )}
      </div>
    </div>
  );
}
