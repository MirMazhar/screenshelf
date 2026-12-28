import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mapSearchKindToMediaType } from '../shared/format.ts';
import { CANONICAL_GENRES, deriveMoods } from '../shared/genres.ts';
import type {
  AuthUser,
  CanonicalGenre,
  MoodId,
  MovieDetails,
  MovieRecord,
  SearchCandidate,
} from '../shared/types.ts';
import { AuthModal } from './components/AuthModal.tsx';
import { EmptyState } from './components/EmptyState.tsx';
import { Header } from './components/Header.tsx';
import { ManualAddModal, type ManualMovieInput } from './components/ManualAddModal.tsx';
import { MoodFilterBar, type SortMode, type WatchFilter } from './components/MoodFilterBar.tsx';
import { MovieDetailModal } from './components/MovieDetailModal.tsx';
import { MovieShelf } from './components/MovieShelf.tsx';
import { QuickAddBar } from './components/QuickAddBar.tsx';
import { ReelImportModal } from './components/ReelImportModal.tsx';
import { readSharedPayloadFromUrl, usePwa } from './hooks/usePwa.ts';
import {
  ApiError,
  deleteCloudMovieApi,
  enrichSavedMovieApi,
  fetchWatchlistApi,
  getCurrentUserApi,
  logoutApi,
  mergeCloudMoviesApi,
  upsertCloudMovieApi,
} from './lib/api.ts';
import {
  createMovieId,
  exportMoviesJson,
  findDuplicate,
  loadMovies,
  loadTheme,
  mergeEnrichedMovie,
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
const SYNC_THROTTLE_MS = 30_000;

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
  const [user, setUser] = useState<AuthUser | null>(null);
  const [cloudEnabled, setCloudEnabled] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [reelImportOpen, setReelImportOpen] = useState(false);
  const [reelSeedUrl, setReelSeedUrl] = useState('');
  const [pendingReelAfterAuth, setPendingReelAfterAuth] = useState<{ seedUrl: string } | null>(null);
  const [enrichingIds, setEnrichingIds] = useState<Set<string>>(() => new Set());
  const [enrichingAll, setEnrichingAll] = useState(false);

  const toastTimerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);
  const moviesRef = useRef(movies);
  const userRef = useRef(user);
  const cloudEnabledRef = useRef(cloudEnabled);
  const pendingReelAfterAuthRef = useRef(pendingReelAfterAuth);
  const lastSyncAtRef = useRef(0);
  const syncInFlightRef = useRef(false);
  const autoEnrichAttemptedRef = useRef<Set<string>>(new Set());
  const enrichingAllRef = useRef(false);

  useEffect(() => {
    moviesRef.current = movies;
  }, [movies]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    cloudEnabledRef.current = cloudEnabled;
  }, [cloudEnabled]);

  useEffect(() => {
    pendingReelAfterAuthRef.current = pendingReelAfterAuth;
  }, [pendingReelAfterAuth]);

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
    const shared = readSharedPayloadFromUrl();
    if (!shared) return;
    if (shared.kind === 'reel-url') {
      if (cloudEnabledRef.current && !userRef.current) {
        setPendingReelAfterAuth({ seedUrl: shared.url });
        showToast('Sign in to import movies from reels.');
        setAuthOpen(true);
      } else {
        setReelSeedUrl(shared.url);
        setReelImportOpen(true);
      }
      return;
    }
    setExternalSearchQuery(shared.query);
  }, [showToast]);

  const handleCloudError = useCallback(
    (err: unknown, fallbackMessage?: string) => {
      if (err instanceof ApiError && err.status === 401) {
        if (userRef.current) {
          userRef.current = null;
          setUser(null);
          showToast('Session expired. Please sign in again.', true);
        }
        return true;
      }
      if (fallbackMessage) {
        showToast(fallbackMessage, true);
      }
      return false;
    },
    [showToast]
  );

  const pullCloudWatchlist = useCallback(
    async (options: { showSuccessToast?: boolean; showErrors?: boolean } = {}) => {
      if (!userRef.current || syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      setSyncing(true);
      try {
        const cloudMovies = await fetchWatchlistApi();
        if (!userRef.current) return;
        setMovies(cloudMovies);
        saveMovies(cloudMovies);
        lastSyncAtRef.current = Date.now();
        if (options.showSuccessToast) {
          showToast('Synced with cloud.');
        }
      } catch (err) {
        handleCloudError(
          err,
          options.showErrors
            ? err instanceof Error
              ? err.message
              : 'Could not sync with cloud right now.'
            : undefined
        );
      } finally {
        syncInFlightRef.current = false;
        setSyncing(false);
      }
    },
    [handleCloudError, showToast]
  );

  const syncUpsertMovie = useCallback(
    (record: MovieRecord) => {
      if (!userRef.current) return;
      void upsertCloudMovieApi(record).catch((err) => {
        handleCloudError(err, 'Saved locally, but cloud sync failed.');
      });
    },
    [handleCloudError]
  );

  const syncDeleteMovie = useCallback(
    (movieId: string) => {
      if (!userRef.current) return;
      void deleteCloudMovieApi(movieId).catch((err) => {
        handleCloudError(err, 'Removed locally, but cloud sync failed.');
      });
    },
    [handleCloudError]
  );

  // Hydrate auth session and cloud watchlist on mount
  useEffect(() => {
    let cancelled = false;

    const bootstrapAuth = async () => {
      try {
        const res = await getCurrentUserApi();
        if (cancelled) return;
        setCloudEnabled(Boolean(res.cloudEnabled));

        if (res.user) {
          userRef.current = res.user;
          setUser(res.user);
          syncInFlightRef.current = true;
          setSyncing(true);
          try {
            const cloudMovies = await fetchWatchlistApi();
            if (cancelled || !userRef.current) return;
            setMovies(cloudMovies);
            saveMovies(cloudMovies);
            lastSyncAtRef.current = Date.now();
          } catch (err) {
            if (!cancelled) {
              handleCloudError(err);
            }
          } finally {
            syncInFlightRef.current = false;
            if (!cancelled) {
              setSyncing(false);
            }
          }
        }
      } catch {
        // Offline or auth unavailable: stay in local guest mode silently.
      }
    };

    void bootstrapAuth();
    return () => {
      cancelled = true;
    };
  }, [handleCloudError]);

  // Background cloud sync on window focus / tab visibility change (throttled to 30s)
  useEffect(() => {
    if (!user) return;

    const maybeSync = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastSyncAtRef.current < SYNC_THROTTLE_MS) return;
      void pullCloudWatchlist();
    };

    window.addEventListener('focus', maybeSync);
    document.addEventListener('visibilitychange', maybeSync);
    return () => {
      window.removeEventListener('focus', maybeSync);
      document.removeEventListener('visibilitychange', maybeSync);
    };
  }, [pullCloudWatchlist, user]);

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

  const pendingEnrichCount = useMemo(
    () => movies.filter((m) => m.mediaType === undefined).length,
    [movies]
  );

  const enrichSingleMovie = useCallback(
    async (
      movieId: string,
      options: { refresh?: boolean; silent?: boolean } = {}
    ): Promise<boolean> => {
      const target = moviesRef.current.find((m) => m.id === movieId);
      if (!target) return false;

      setEnrichingIds((prev) => {
        const next = new Set(prev);
        next.add(movieId);
        return next;
      });

      try {
        const details = await enrichSavedMovieApi(target, { refresh: options.refresh });
        if (!details) {
          if (!options.silent) {
            showToast(`No updated details found for “${target.title}”.`, true);
          }
          return false;
        }

        let updated: MovieRecord | null = null;
        setMovies((prev) => {
          const next = prev.map((m) => {
            if (m.id !== movieId) return m;
            updated = mergeEnrichedMovie(m, details);
            return updated;
          });
          moviesRef.current = next;
          return next;
        });
        if (!updated) return false;
        const saved: MovieRecord = updated;
        syncUpsertMovie(saved);
        if (options.refresh && !options.silent) {
          showToast(`Updated details for “${saved.title}”.`);
        }
        return true;
      } catch (err) {
        if (!options.silent) {
          showToast(
            err instanceof Error ? err.message : 'Could not update details right now.',
            true
          );
        }
        return false;
      } finally {
        setEnrichingIds((prev) => {
          const next = new Set(prev);
          next.delete(movieId);
          return next;
        });
      }
    },
    [showToast, syncUpsertMovie]
  );

  // Auto-fill missing trailer, synopsis, mediaType, and runtime when opening a legacy saved item
  useEffect(() => {
    if (!activeMovie || activeMovie.mediaType !== undefined) return;
    if (autoEnrichAttemptedRef.current.has(activeMovie.id)) return;
    autoEnrichAttemptedRef.current.add(activeMovie.id);
    void enrichSingleMovie(activeMovie.id, { silent: true });
  }, [activeMovie, enrichSingleMovie]);

  const handleRefreshMovieDetails = useCallback(
    (movieId: string) => {
      void enrichSingleMovie(movieId, { refresh: true, silent: false });
    },
    [enrichSingleMovie]
  );

  const handleEnrichShelf = useCallback(async () => {
    if (enrichingAllRef.current) return;
    const all = moviesRef.current;
    if (all.length === 0) {
      showToast('Add a movie or series first.');
      return;
    }

    const legacyTargets = all.filter((m) => m.mediaType === undefined);
    const isRefreshAll = legacyTargets.length === 0;
    const targets = isRefreshAll ? [...all] : legacyTargets;

    enrichingAllRef.current = true;
    setEnrichingAll(true);

    let updatedCount = 0;
    let cursor = 0;
    const concurrency = 3;

    const worker = async () => {
      while (cursor < targets.length) {
        const index = cursor;
        cursor += 1;
        const item = targets[index];
        autoEnrichAttemptedRef.current.add(item.id);
        const ok = await enrichSingleMovie(item.id, {
          refresh: isRefreshAll,
          silent: true,
        });
        if (ok) {
          updatedCount += 1;
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(concurrency, targets.length) }, () => worker())
      );
      if (updatedCount === targets.length) {
        showToast(
          `Updated details for ${updatedCount} ${updatedCount === 1 ? 'title' : 'titles'}.`
        );
      } else {
        showToast(
          `Updated ${updatedCount} of ${targets.length} titles.`
        );
      }
    } finally {
      enrichingAllRef.current = false;
      setEnrichingAll(false);
    }
  }, [enrichSingleMovie, showToast]);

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
        mediaType: details.mediaType ?? mapSearchKindToMediaType(candidate.kind),
        trailerUrl: details.trailerUrl ?? null,
        seasonCount: details.seasonCount ?? null,
        watched: false,
        addedAt: new Date().toISOString(),
      };

      setMovies((prev) => [record, ...prev]);
      setWatchFilter('to-watch');
      showToast(`Saved “${record.title}”.`);
      syncUpsertMovie(record);
    },
    [movies, showToast, syncUpsertMovie]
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
        runtimeMinutes: input.runtimeMinutes,
        mediaType: input.mediaType,
        trailerUrl: null,
        seasonCount: null,
        sourceNote: input.sourceNote || undefined,
        watched: false,
        addedAt: new Date().toISOString(),
      };

      setMovies((prev) => [record, ...prev]);
      setManualAddOpen(false);
      setWatchFilter('to-watch');
      showToast(`Saved “${record.title}”.`);
      syncUpsertMovie(record);
    },
    [movies, showToast, syncUpsertMovie]
  );

  const handleToggleWatched = useCallback(
    (movieId: string) => {
      const target = movies.find((m) => m.id === movieId);
      if (!target) return;

      const nextWatched = !target.watched;
      const updated: MovieRecord = {
        ...target,
        watched: nextWatched,
        watchedAt: nextWatched ? new Date().toISOString() : undefined,
      };
      setMovies((prev) => prev.map((m) => (m.id === movieId ? updated : m)));
      showToast(nextWatched ? `Marked “${target.title}” as watched.` : `Moved “${target.title}” to To Watch.`);
      syncUpsertMovie(updated);
    },
    [movies, showToast, syncUpsertMovie]
  );

  const handleUpdateGenres = useCallback(
    (movieId: string, genres: CanonicalGenre[]) => {
      const target = moviesRef.current.find((m) => m.id === movieId);
      if (!target) return;
      const clean: CanonicalGenre[] = genres.length > 0 ? genres : ['Other'];
      const moods = deriveMoods(clean);
      const updated: MovieRecord = { ...target, genres: clean, moods };
      setMovies((prev) => prev.map((m) => (m.id === movieId ? updated : m)));
      syncUpsertMovie(updated);
    },
    [syncUpsertMovie]
  );

  const handleUpdateSourceNote = useCallback(
    (movieId: string, note: string) => {
      const target = moviesRef.current.find((m) => m.id === movieId);
      if (!target) return;
      const updated: MovieRecord = { ...target, sourceNote: note || undefined };
      setMovies((prev) => prev.map((m) => (m.id === movieId ? updated : m)));
      showToast('Note saved.');
      syncUpsertMovie(updated);
    },
    [showToast, syncUpsertMovie]
  );

  const handleRemoveMovie = useCallback(
    (movieId: string) => {
      const target = movies.find((m) => m.id === movieId);
      setMovies((prev) => prev.filter((m) => m.id !== movieId));
      setActiveMovieId(null);
      if (target) {
        showToast(`Removed “${target.title}”.`);
      }
      syncDeleteMovie(movieId);
    },
    [movies, showToast, syncDeleteMovie]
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

  const handleOpenAuth = useCallback(() => {
    setAuthOpen(true);
  }, []);

  const handleOpenReelImport = useCallback(
    (seedUrl?: string) => {
      const normalizedSeed = seedUrl?.trim() ?? '';
      if (cloudEnabled && !user) {
        setPendingReelAfterAuth({ seedUrl: normalizedSeed });
        showToast('Sign in to import movies from reels.');
        setAuthOpen(true);
        return;
      }
      setReelSeedUrl(normalizedSeed);
      setReelImportOpen(true);
    },
    [cloudEnabled, showToast, user]
  );

  const handleCloseReelImport = useCallback(() => {
    setReelImportOpen(false);
    setReelSeedUrl('');
  }, []);

  const handleReelAuthRequired = useCallback(
    (seedUrl?: string) => {
      setReelImportOpen(false);
      setPendingReelAfterAuth({ seedUrl: seedUrl ?? reelSeedUrl });
      if (userRef.current) {
        userRef.current = null;
        setUser(null);
      }
      showToast('Sign in to import movies from reels.');
      setAuthOpen(true);
    },
    [reelSeedUrl, showToast]
  );

  const handleBulkAddMovies = useCallback(
    (detailsList: MovieDetails[], sourceLabel: string): number => {
      if (detailsList.length === 0) return 0;

      const existing = moviesRef.current;
      const newRecords: MovieRecord[] = [];
      const seenPool: MovieRecord[] = [...existing];
      const nowIso = new Date().toISOString();
      const note = sourceLabel.trim() || 'Reel import';

      for (const details of detailsList) {
        const duplicate = findDuplicate(seenPool, {
          imdbId: details.imdbId,
          title: details.title,
          year: details.year,
        });
        if (duplicate) continue;

        const genres: CanonicalGenre[] = details.genres.length > 0 ? details.genres : ['Other'];
        const record: MovieRecord = {
          id: createMovieId(),
          imdbId: details.imdbId || undefined,
          title: details.title,
          year: details.year,
          posterUrl: details.posterUrl ?? null,
          synopsis: details.synopsis,
          genres,
          moods: details.moods.length > 0 ? details.moods : deriveMoods(genres),
          runtimeMinutes: details.runtimeMinutes,
          director: details.director,
          cast: details.cast || undefined,
          sourceNote: note,
          wikipediaUrl: details.wikipediaUrl,
          mediaType: details.mediaType ?? 'movie',
          trailerUrl: details.trailerUrl ?? null,
          seasonCount: details.seasonCount ?? null,
          watched: false,
          addedAt: nowIso,
        };
        newRecords.push(record);
        seenPool.push(record);
      }

      if (newRecords.length === 0) {
        showToast('All detected titles are already saved.');
        return 0;
      }

      const nextMovies = [...newRecords, ...existing];
      moviesRef.current = nextMovies;
      setMovies(nextMovies);
      saveMovies(nextMovies);
      setWatchFilter('to-watch');

      const count = newRecords.length;
      showToast(
        `Added ${count} ${count === 1 ? 'movie' : 'movies'} from ${note}.`
      );

      if (userRef.current) {
        void mergeCloudMoviesApi(newRecords)
          .then(({ movies: syncedMovies }) => {
            if (!userRef.current) return;
            moviesRef.current = syncedMovies;
            setMovies(syncedMovies);
            saveMovies(syncedMovies);
            lastSyncAtRef.current = Date.now();
          })
          .catch((err) => {
            handleCloudError(err, 'Saved locally, but cloud sync failed.');
          });
      }

      return count;
    },
    [handleCloudError, showToast]
  );

  const handleCloseAuth = useCallback(() => {
    setAuthOpen(false);
    setPendingReelAfterAuth(null);
  }, []);

  const handleAuthSuccess = useCallback(
    async (authenticatedUser: AuthUser) => {
      const pendingReel = pendingReelAfterAuthRef.current;
      pendingReelAfterAuthRef.current = null;
      setPendingReelAfterAuth(null);

      setAuthOpen(false);
      userRef.current = authenticatedUser;
      setUser(authenticatedUser);
      syncInFlightRef.current = true;
      setSyncing(true);

      try {
        const localMovies = moviesRef.current;
        if (localMovies.length > 0) {
          const { movies: syncedMovies, addedCount } = await mergeCloudMoviesApi(localMovies);
          setMovies(syncedMovies);
          saveMovies(syncedMovies);
          lastSyncAtRef.current = Date.now();
          if (addedCount > 0) {
            showToast(
              `Signed in as @${authenticatedUser.username}. Synced ${addedCount} new ${addedCount === 1 ? 'item' : 'items'}.`
            );
          } else {
            showToast(`Signed in as @${authenticatedUser.username}. Watchlist up to date.`);
          }
        } else {
          const cloudMovies = await fetchWatchlistApi();
          setMovies(cloudMovies);
          saveMovies(cloudMovies);
          lastSyncAtRef.current = Date.now();
          showToast(`Signed in as @${authenticatedUser.username}.`);
        }

        if (pendingReel !== null) {
          setReelSeedUrl(pendingReel.seedUrl);
          setReelImportOpen(true);
        }
      } catch (err) {
        handleCloudError(
          err,
          err instanceof Error ? err.message : 'Signed in, but could not sync your watchlist.'
        );
      } finally {
        syncInFlightRef.current = false;
        setSyncing(false);
      }
    },
    [handleCloudError, showToast]
  );

  const handleSyncNow = useCallback(() => {
    void pullCloudWatchlist({ showSuccessToast: true, showErrors: true });
  }, [pullCloudWatchlist]);

  const handleLogout = useCallback(async () => {
    try {
      await logoutApi();
    } catch {
      // Ignore network errors while clearing local signed-in state.
    }
    userRef.current = null;
    setUser(null);
    setActiveMovieId(null);
    setMovies([]);
    saveMovies([]);
    lastSyncAtRef.current = 0;
    showToast('Signed out.');
  }, [showToast]);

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

        if (userRef.current) {
          try {
            const { movies: syncedMovies } = await mergeCloudMoviesApi(valid);
            if (userRef.current) {
              setMovies(syncedMovies);
              saveMovies(syncedMovies);
              lastSyncAtRef.current = Date.now();
            }
          } catch (err) {
            handleCloudError(err, 'Imported locally, but cloud sync failed.');
          }
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Could not import this backup file.',
          true
        );
      }
    },
    [handleCloudError, movies, showToast]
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
        user={user}
        cloudEnabled={cloudEnabled}
        syncing={syncing}
        onOpenAuth={handleOpenAuth}
        onSyncNow={handleSyncNow}
        onLogout={() => void handleLogout()}
        pendingEnrichCount={pendingEnrichCount}
        enrichingAll={enrichingAll}
        onEnrichShelf={movies.length > 0 ? () => void handleEnrichShelf() : undefined}
      />

      <main className="app-main">
        <div className="container">
          <QuickAddBar
            movies={movies}
            onAddMovie={handleAddFromSearch}
            onOpenExisting={setActiveMovieId}
            onOpenManualAdd={handleOpenManualAdd}
            onOpenReelImport={handleOpenReelImport}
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
        isEnriching={activeMovie ? enrichingIds.has(activeMovie.id) : false}
        onRefreshDetails={handleRefreshMovieDetails}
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

      <AuthModal
        isOpen={authOpen}
        onClose={handleCloseAuth}
        onAuthenticated={(authenticatedUser) => void handleAuthSuccess(authenticatedUser)}
      />

      <ReelImportModal
        isOpen={reelImportOpen}
        seedUrl={reelSeedUrl}
        onClose={handleCloseReelImport}
        movies={movies}
        onBulkAdd={handleBulkAddMovies}
        onAuthRequired={handleReelAuthRequired}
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
