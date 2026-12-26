import { Check, ExternalLink, FileText, Image as ImageIcon, Link2, Loader2, Plus, Upload, X } from 'lucide-react';
import { type DragEvent, type FormEvent, type MutableRefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { MovieDetails, MovieRecord, ReelImportResult } from '../../shared/types.ts';
import { extractSocialVideoUrl } from '../hooks/usePwa.ts';
import {
  ApiError,
  importReelImageApi,
  importReelTextApi,
  importReelUrlApi,
  pollReelJobApi,
} from '../lib/api.ts';
import { compressScreenshotToDataUrl } from '../lib/imageResize.ts';
import { findDuplicate, normalizeTitle } from '../lib/storage.ts';
import { PosterImage } from './PosterImage.tsx';

type ImportTab = 'link' | 'text' | 'image';
type ImportPhase = 'idle' | 'loading' | 'results' | 'auto-added' | 'error';

const AUTO_IMPORT_STORAGE_KEY = 'screenshelf:v1:autoImportReel';
const MAX_TEXT_LENGTH = 8000;
const POLL_INTERVAL_MS = 2500;
const MAX_POLLS = 24;
const ACCEPTED_IMAGE_TYPES = 'image/jpeg,image/png,image/webp';
const ALLOWED_IMAGE_MIME_SET = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_SHOTS = 2;

const CONFIDENCE_LABELS = {
  high: 'High match',
  likely: 'Likely',
  possible: 'Possible',
} as const;

interface SelectedShot {
  id: string;
  file: File;
  previewUrl: string;
}

let shotCounter = 0;

function createShotId(): string {
  shotCounter += 1;
  return `shot-${Date.now()}-${shotCounter}`;
}

interface ReelImportModalProps {
  isOpen: boolean;
  seedUrl?: string;
  onClose: () => void;
  movies: MovieRecord[];
  onBulkAdd: (detailsList: MovieDetails[], sourceLabel: string) => number;
  onAuthRequired?: (seedUrl?: string) => void;
}

function loadAutoImportPref(): boolean {
  try {
    return localStorage.getItem(AUTO_IMPORT_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function saveAutoImportPref(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_IMPORT_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

function getResultItemKey(movie: MovieDetails, index: number): string {
  if (movie.imdbId) return `${movie.imdbId}:${index}`;
  return `${normalizeTitle(movie.title)}:${movie.year ?? 'na'}:${index}`;
}

function getPollStepLabel(pollCount: number): string {
  if (pollCount <= 1) return 'Fetching reel transcript…';
  if (pollCount <= 3) return 'Checking for movies & series…';
  return 'Matching posters & genres…';
}

function waitWithAbort(ms: number, signal: AbortSignal, timerRef: MutableRefObject<number | null>): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const onAbort = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      reject(new DOMException('Aborted', 'AbortError'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
  });
}

export function ReelImportModal({
  isOpen,
  seedUrl,
  onClose,
  movies,
  onBulkAdd,
  onAuthRequired,
}: ReelImportModalProps) {
  const [activeTab, setActiveTab] = useState<ImportTab>('link');
  const [urlInput, setUrlInput] = useState('');
  const [textInput, setTextInput] = useState('');
  const [shots, setShots] = useState<SelectedShot[]>([]);
  const [imageNote, setImageNote] = useState('');
  const [dragActive, setDragActive] = useState(false);

  const [phase, setPhase] = useState<ImportPhase>('idle');
  const [stepLabel, setStepLabel] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<ReelImportResult | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [autoAddEnabled, setAutoAddEnabled] = useState<boolean>(() => loadAutoImportPref());
  const [autoAddedCount, setAutoAddedCount] = useState(0);

  const urlInputRef = useRef<HTMLInputElement>(null);
  const textInputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const tabFocusTimerRef = useRef<number | null>(null);
  const shotPreviewUrlsRef = useRef<Set<string>>(new Set());
  const lastAutoSubmittedSeedRef = useRef<string | null>(null);

  const onCloseRef = useRef(onClose);
  const moviesRef = useRef(movies);
  const onBulkAddRef = useRef(onBulkAdd);
  const onAuthRequiredRef = useRef(onAuthRequired);
  const autoAddRef = useRef(autoAddEnabled);
  const urlInputValRef = useRef(urlInput);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    moviesRef.current = movies;
  }, [movies]);

  useEffect(() => {
    onBulkAddRef.current = onBulkAdd;
  }, [onBulkAdd]);

  useEffect(() => {
    onAuthRequiredRef.current = onAuthRequired;
  }, [onAuthRequired]);

  useEffect(() => {
    autoAddRef.current = autoAddEnabled;
  }, [autoAddEnabled]);

  useEffect(() => {
    urlInputValRef.current = urlInput;
  }, [urlInput]);

  const cancelInFlight = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const revokePreviewUrl = useCallback((url: string) => {
    if (shotPreviewUrlsRef.current.has(url)) {
      URL.revokeObjectURL(url);
      shotPreviewUrlsRef.current.delete(url);
    }
  }, []);

  const revokeAllPreviewUrls = useCallback(() => {
    shotPreviewUrlsRef.current.forEach((url) => {
      URL.revokeObjectURL(url);
    });
    shotPreviewUrlsRef.current.clear();
  }, []);

  const clearSelectedImages = useCallback(() => {
    revokeAllPreviewUrls();
    setShots([]);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [revokeAllPreviewUrls]);

  const removeShotById = useCallback(
    (shotId: string) => {
      setShots((prev) => {
        const target = prev.find((shot) => shot.id === shotId);
        if (target) {
          revokePreviewUrl(target.previewUrl);
        }
        return prev.filter((shot) => shot.id !== shotId);
      });
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    },
    [revokePreviewUrl]
  );

  const handleCompletedResult = useCallback((res: ReelImportResult) => {
    const isSceneGuess = res.matchMode === 'scene-guess';
    const shouldAutoAdd = !isSceneGuess && autoAddRef.current;
    const duplicateFlags = res.movies.map((m) =>
      Boolean(findDuplicate(moviesRef.current, { imdbId: m.imdbId, title: m.title, year: m.year }))
    );
    const newMovies = res.movies.filter((_, idx) => !duplicateFlags[idx]);

    setResult(res);

    if (res.isMovieRelated && res.movies.length > 0 && shouldAutoAdd && newMovies.length > 0) {
      const added = onBulkAddRef.current(newMovies, res.sourceLabel);
      setAutoAddedCount(added);
      setSelectedKeys(new Set());
      setPhase('auto-added');
      setStepLabel('');
      return;
    }

    const nextSelected = new Set<string>();
    if (!isSceneGuess) {
      res.movies.forEach((movie, idx) => {
        if (!duplicateFlags[idx]) {
          nextSelected.add(getResultItemKey(movie, idx));
        }
      });
    }
    setSelectedKeys(nextSelected);
    setPhase('results');
    setStepLabel('');
  }, []);

  const handleRequestError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (err instanceof ApiError && err.status === 401) {
        cancelInFlight();
        const seed = extractSocialVideoUrl(urlInputValRef.current) ?? undefined;
        onAuthRequiredRef.current?.(seed);
        return;
      }
      setErrorMessage(err instanceof Error && err.message ? err.message : fallback);
      setPhase('error');
      setStepLabel('');
    },
    [cancelInFlight]
  );

  const runUrlImport = useCallback(
    async (rawUrl: string) => {
      const trimmed = rawUrl.trim();
      const extracted = extractSocialVideoUrl(trimmed) ?? trimmed;
      if (!extracted) {
        setErrorMessage('Paste an Instagram, YouTube, TikTok, X, or Facebook link.');
        setPhase('error');
        return;
      }

      cancelInFlight();
      const controller = new AbortController();
      abortRef.current = controller;

      setUrlInput(extracted);
      setErrorMessage(null);
      setResult(null);
      setPhase('loading');
      setStepLabel('Fetching reel transcript…');

      try {
        let response = await importReelUrlApi(extracted, controller.signal);
        let polls = 0;

        while (response.status === 'pending') {
          if (controller.signal.aborted) return;
          if (polls >= MAX_POLLS) {
            throw new Error(
              'This reel is taking longer than expected. Try pasting the caption or uploading a screenshot.'
            );
          }

          polls += 1;
          setStepLabel(getPollStepLabel(polls));
          await waitWithAbort(POLL_INTERVAL_MS, controller.signal, pollTimerRef);
          if (controller.signal.aborted) return;

          response = await pollReelJobApi(
            response.jobId,
            response.jobToken,
            response.normalizedUrl,
            response.caption,
            controller.signal
          );
        }

        if (controller.signal.aborted) return;
        abortRef.current = null;
        handleCompletedResult(response);
      } catch (err) {
        if (controller.signal.aborted) return;
        abortRef.current = null;
        handleRequestError(
          err,
          'Could not read this reel link. Try pasting the caption or uploading a screenshot.'
        );
      }
    },
    [cancelInFlight, handleCompletedResult, handleRequestError]
  );

  const runTextImport = useCallback(async () => {
    const trimmed = textInput.trim();
    if (!trimmed) {
      setErrorMessage('Paste a caption, comment list, or message first.');
      setPhase('error');
      return;
    }

    cancelInFlight();
    const controller = new AbortController();
    abortRef.current = controller;

    setErrorMessage(null);
    setResult(null);
    setPhase('loading');
    setStepLabel('Checking for movies & series…');

    try {
      const sourceUrl = extractSocialVideoUrl(urlInput) ?? undefined;
      const res = await importReelTextApi(trimmed, sourceUrl, controller.signal);
      if (controller.signal.aborted) return;
      abortRef.current = null;
      handleCompletedResult(res);
    } catch (err) {
      if (controller.signal.aborted) return;
      abortRef.current = null;
      handleRequestError(err, 'Could not analyze this text right now.');
    }
  }, [cancelInFlight, handleCompletedResult, handleRequestError, textInput, urlInput]);

  const runImageImport = useCallback(async () => {
    if (shots.length === 0) {
      setErrorMessage('Choose 1 or 2 screenshot images first.');
      setPhase('error');
      return;
    }

    cancelInFlight();
    const controller = new AbortController();
    abortRef.current = controller;

    setErrorMessage(null);
    setResult(null);
    setPhase('loading');
    setStepLabel(shots.length === 2 ? 'Compressing screenshots…' : 'Compressing screenshot…');

    try {
      const maxDimension = shots.length >= 2 ? 1024 : 1280;
      const dataUrls = await Promise.all(
        shots.map((shot) => compressScreenshotToDataUrl(shot.file, maxDimension))
      );
      if (controller.signal.aborted) return;

      setStepLabel('Analyzing scene & clues…');
      const res = await importReelImageApi(
        dataUrls,
        imageNote.trim() || undefined,
        controller.signal
      );
      if (controller.signal.aborted) return;
      abortRef.current = null;
      handleCompletedResult(res);
    } catch (err) {
      if (controller.signal.aborted) return;
      abortRef.current = null;
      handleRequestError(err, 'Could not read these screenshots right now.');
    }
  }, [cancelInFlight, handleCompletedResult, handleRequestError, imageNote, shots]);

  // Modal lifecycle: reset state, manage focus, scroll lock, Escape close, and cleanup
  useEffect(() => {
    if (!isOpen) {
      lastAutoSubmittedSeedRef.current = null;
      cancelInFlight();
      return;
    }

    const initialSeed = seedUrl?.trim() ?? '';
    setActiveTab('link');
    setUrlInput(initialSeed);
    setTextInput('');
    setImageNote('');
    setDragActive(false);
    setPhase('idle');
    setStepLabel('');
    setErrorMessage(null);
    setResult(null);
    setSelectedKeys(new Set());
    setAutoAddEnabled(loadAutoImportPref());
    setAutoAddedCount(0);
    clearSelectedImages();

    lastFocusedRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      urlInputRef.current?.focus();
    }, 10);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelInFlight();
        onCloseRef.current();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      if (tabFocusTimerRef.current !== null) {
        window.clearTimeout(tabFocusTimerRef.current);
        tabFocusTimerRef.current = null;
      }
      cancelInFlight();
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', handleKeyDown);
      revokeAllPreviewUrls();
      lastFocusedRef.current?.focus();
    };
  }, [cancelInFlight, clearSelectedImages, isOpen, revokeAllPreviewUrls, seedUrl]);

  // Auto-submit once per distinct seedUrl while the modal is open
  useEffect(() => {
    if (!isOpen) return;
    const trimmed = seedUrl?.trim() ?? '';
    if (!trimmed || lastAutoSubmittedSeedRef.current === trimmed) return;
    lastAutoSubmittedSeedRef.current = trimmed;
    void runUrlImport(trimmed);
  }, [isOpen, runUrlImport, seedUrl]);

  if (!isOpen) return null;

  const switchTab = (nextTab: ImportTab) => {
    if (nextTab === activeTab && phase === 'idle') return;
    cancelInFlight();
    setActiveTab(nextTab);
    setPhase('idle');
    setErrorMessage(null);
    setResult(null);
    setStepLabel('');
    if (tabFocusTimerRef.current !== null) {
      window.clearTimeout(tabFocusTimerRef.current);
    }
    tabFocusTimerRef.current = window.setTimeout(() => {
      tabFocusTimerRef.current = null;
      if (nextTab === 'link') urlInputRef.current?.focus();
      if (nextTab === 'text') textInputRef.current?.focus();
    }, 10);
  };

  const handleCancelLoading = () => {
    cancelInFlight();
    setPhase('idle');
    setStepLabel('');
    setErrorMessage(null);
  };

  const handleFilesSelected = (fileList: FileList | File[] | null | undefined) => {
    if (!fileList || fileList.length === 0) return;

    const incoming = Array.from(fileList);
    const availableSlots = MAX_SHOTS - shots.length;
    if (availableSlots <= 0) {
      setErrorMessage('You can upload up to 2 screenshots. Remove one to add another.');
      setPhase('error');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const accepted: SelectedShot[] = [];
    for (const file of incoming.slice(0, availableSlots)) {
      if (!ALLOWED_IMAGE_MIME_SET.has(file.type)) {
        setErrorMessage('Choose a JPG, PNG, or WebP screenshot.');
        setPhase('error');
        continue;
      }
      if (file.size <= 0) {
        setErrorMessage('One of the selected image files appears to be empty.');
        setPhase('error');
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setErrorMessage('This screenshot is too large (max 10 MB).');
        setPhase('error');
        continue;
      }

      const previewUrl = URL.createObjectURL(file);
      shotPreviewUrlsRef.current.add(previewUrl);
      accepted.push({
        id: createShotId(),
        file,
        previewUrl,
      });
    }

    if (accepted.length > 0) {
      setErrorMessage(null);
      if (phase === 'error') setPhase('idle');
      setShots((prev) => [...prev, ...accepted].slice(0, MAX_SHOTS));
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    handleFilesSelected(event.dataTransfer.files);
  };

  const handleToggleAutoAdd = (checked: boolean) => {
    setAutoAddEnabled(checked);
    autoAddRef.current = checked;
    saveAutoImportPref(checked);
  };

  const handleToggleMovieKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleConfirmAdd = () => {
    if (!result) return;
    const toAdd = result.movies.filter((movie, idx) => {
      const duplicate = findDuplicate(movies, {
        imdbId: movie.imdbId,
        title: movie.title,
        year: movie.year,
      });
      if (duplicate) return false;
      return selectedKeys.has(getResultItemKey(movie, idx));
    });

    if (toAdd.length === 0) {
      onClose();
      return;
    }

    onBulkAdd(toAdd, result.sourceLabel);
    onClose();
  };

  const handleLinkSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runUrlImport(urlInput);
  };

  const handleTextSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runTextImport();
  };

  const handleImageSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runImageImport();
  };

  const isLoading = phase === 'loading';
  const showResults = phase === 'results' && result !== null;
  const showAutoAdded = phase === 'auto-added' && result !== null;
  const isSceneGuess = result?.matchMode === 'scene-guess';

  const resultRows = result
    ? result.movies.map((movie, index) => {
        const key = getResultItemKey(movie, index);
        const duplicate = Boolean(
          findDuplicate(movies, { imdbId: movie.imdbId, title: movie.title, year: movie.year })
        );
        return { movie, key, duplicate };
      })
    : [];

  const newRowsCount = resultRows.filter((row) => !row.duplicate).length;
  const selectedNewCount = resultRows.filter(
    (row) => !row.duplicate && selectedKeys.has(row.key)
  ).length;

  return (
    <div
      className="modal-backdrop modal-backdrop--center"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          cancelInFlight();
          onClose();
        }
      }}
    >
      <div
        className="dialog-panel reel-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reel-modal-title"
      >
        <div className="panel-header">
          <h2 id="reel-modal-title" className="panel-title">
            Import from Reel
          </h2>
          <button
            type="button"
            className="icon-btn icon-btn--square"
            onClick={() => {
              cancelInFlight();
              onClose();
            }}
            aria-label="Close reel import dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="panel-body">
          <div className="segmented reel-tabs" role="group" aria-label="Import source">
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={activeTab === 'link'}
              disabled={isLoading}
              onClick={() => switchTab('link')}
            >
              <Link2 size={15} aria-hidden="true" />
              <span>Reel Link</span>
            </button>
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={activeTab === 'text'}
              disabled={isLoading}
              onClick={() => switchTab('text')}
            >
              <FileText size={15} aria-hidden="true" />
              <span>Paste Text</span>
            </button>
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={activeTab === 'image'}
              disabled={isLoading}
              onClick={() => switchTab('image')}
            >
              <ImageIcon size={15} aria-hidden="true" />
              <span>Scene / Shot</span>
            </button>
          </div>

          {phase === 'loading' && (
            <div className="reel-progress" role="status" aria-live="polite">
              <Loader2 size={20} className="spin" aria-hidden="true" />
              <p className="reel-progress-text">{stepLabel || 'Working…'}</p>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={handleCancelLoading}
              >
                Cancel
              </button>
            </div>
          )}

          {phase === 'auto-added' && result && (
            <div className="reel-auto-added" role="status">
              <div className="reel-auto-added-badge" aria-hidden="true">
                <Check size={18} />
              </div>
              <h3 className="reel-empty-title">
                Added {autoAddedCount} {autoAddedCount === 1 ? 'title' : 'titles'} to your shelf.
              </h3>
              <p className="reel-empty-copy">
                Imported from {result.sourceLabel}.
              </p>
              {result.warning && (
                <p className="reel-warning">{result.warning}</p>
              )}
              <label className="reel-auto-toggle">
                <input
                  type="checkbox"
                  checked={autoAddEnabled}
                  onChange={(event) => handleToggleAutoAdd(event.target.checked)}
                />
                <span>Auto-add next time</span>
              </label>
            </div>
          )}

          {showResults && (!result.isMovieRelated || result.movies.length === 0) && (
            <div className="reel-empty-result" role="status">
              <h3 className="reel-empty-title">No titles found</h3>
              <p className="reel-empty-copy">
                {result.reason || 'No movie or series recommendations found in this reel.'}
              </p>
              {result.warning && <p className="reel-warning">{result.warning}</p>}
              <div className="reel-recovery-row">
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => switchTab('link')}
                >
                  Try another link
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => switchTab('text')}
                >
                  Paste text
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => switchTab('image')}
                >
                  Upload screenshot
                </button>
              </div>
            </div>
          )}

          {showResults && result.isMovieRelated && result.movies.length > 0 && (
            <>
              <div className="reel-result-head">
                <div className="reel-result-head-text">
                  <div className="reel-result-title-line">
                    {isSceneGuess ? (
                      <span className="reel-result-count">
                        Scene Detective · {result.movies.length}{' '}
                        {result.movies.length === 1 ? 'possible match' : 'possible matches'}
                      </span>
                    ) : (
                      <>
                        <span className="reel-result-count">
                          Found {result.movies.length}{' '}
                          {result.movies.length === 1 ? 'title' : 'titles'}
                        </span>
                        <span className="meta-dot" aria-hidden="true">
                          ·
                        </span>
                        <span className="reel-result-source">{result.sourceLabel}</span>
                      </>
                    )}
                  </div>
                  {isSceneGuess && result.reason && (
                    <p className="reel-result-sub">{result.reason}</p>
                  )}
                </div>
                <button
                  type="button"
                  className="text-action-btn"
                  onClick={() => {
                    setPhase('idle');
                    setResult(null);
                  }}
                >
                  Start over
                </button>
              </div>

              {result.warning && <p className="reel-warning">{result.warning}</p>}

              <ul
                className="reel-checklist"
                aria-label={isSceneGuess ? 'Possible movie matches' : 'Detected movies and series'}
              >
                {resultRows.map(({ movie, key, duplicate }) => {
                  const isChecked = !duplicate && selectedKeys.has(key);
                  const primaryGenre = movie.genres[0] ?? 'Other';
                  const meta = isSceneGuess && movie.imdbId ? result.matchMeta?.[movie.imdbId] : undefined;

                  return (
                    <li key={key}>
                      <label
                        className="reel-check-item"
                        data-duplicate={duplicate ? 'true' : 'false'}
                      >
                        <input
                          type="checkbox"
                          className="reel-checkbox"
                          checked={isChecked}
                          disabled={duplicate}
                          onChange={() => handleToggleMovieKey(key)}
                        />
                        <div className="reel-check-poster">
                          <PosterImage
                            posterUrl={movie.posterUrl}
                            title={movie.title}
                            year={movie.year}
                            compact
                          />
                        </div>
                        <div className="reel-check-meta">
                          <div className="reel-check-title-row">
                            <span className="reel-check-title">{movie.title}</span>
                            {meta && (
                              <span className={`scene-badge scene-badge--${meta.confidence}`}>
                                {CONFIDENCE_LABELS[meta.confidence]}
                              </span>
                            )}
                          </div>
                          <div className="reel-check-sub">
                            {movie.year != null && (
                              <>
                                <span className="search-result-year">{movie.year}</span>
                                <span className="meta-dot" aria-hidden="true">
                                  ·
                                </span>
                              </>
                            )}
                            <span>{primaryGenre}</span>
                          </div>
                          {isSceneGuess && movie.cast && (
                            <div className="reel-check-cast">{movie.cast}</div>
                          )}
                          {isSceneGuess && meta?.clue && (
                            <div className="reel-check-clue">{meta.clue}</div>
                          )}
                        </div>
                        {duplicate && (
                          <span className="reel-check-badge">Already saved</span>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>

              {isSceneGuess && (
                <p className="reel-lens-hint">
                  Not here? Try{' '}
                  <a
                    href="https://lens.google.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="reel-lens-link"
                  >
                    <span>Google Lens</span>
                    <ExternalLink size={13} aria-hidden="true" />
                  </a>
                </p>
              )}
            </>
          )}

          {(phase === 'idle' || phase === 'error') && (
            <>
              {errorMessage && (
                <div className="reel-error-block">
                  <div className="auth-error-banner" role="alert">
                    {errorMessage}
                  </div>
                  {activeTab === 'link' && (
                    <div className="reel-recovery-row">
                      <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={() => switchTab('text')}
                      >
                        Paste caption instead
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={() => switchTab('image')}
                      >
                        Upload screenshot
                      </button>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'link' && (
                <form
                  id="reel-link-form"
                  className="reel-form"
                  onSubmit={handleLinkSubmit}
                  noValidate
                >
                  <div className="field">
                    <label htmlFor="reel-url-input" className="field-label">
                      Video or reel URL
                    </label>
                    <input
                      ref={urlInputRef}
                      id="reel-url-input"
                      type="url"
                      className="input"
                      value={urlInput}
                      onChange={(event) => {
                        setUrlInput(event.target.value);
                        if (errorMessage) {
                          setErrorMessage(null);
                          setPhase('idle');
                        }
                      }}
                      placeholder="https://www.instagram.com/reel/..."
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                    <p className="field-hint">
                      Supports Instagram Reels, YouTube Shorts, TikTok, X, and Facebook links.
                    </p>
                  </div>
                </form>
              )}

              {activeTab === 'text' && (
                <form
                  id="reel-text-form"
                  className="reel-form"
                  onSubmit={handleTextSubmit}
                  noValidate
                >
                  <div className="field">
                    <label htmlFor="reel-text-input" className="field-label">
                      Caption, comments, or list
                    </label>
                    <textarea
                      ref={textInputRef}
                      id="reel-text-input"
                      className="textarea reel-textarea"
                      maxLength={MAX_TEXT_LENGTH}
                      value={textInput}
                      onChange={(event) => {
                        setTextInput(event.target.value);
                        if (errorMessage) {
                          setErrorMessage(null);
                          setPhase('idle');
                        }
                      }}
                      placeholder="Paste an Instagram caption, comment list, dialogue quote, or scene description…"
                      required
                    />
                    <div className="reel-char-row">
                      <span className="field-hint">
                        We’ll pull out mentioned films and series and match posters.
                      </span>
                      <span className="reel-char-count">
                        {textInput.length.toLocaleString()} / {MAX_TEXT_LENGTH.toLocaleString()}
                      </span>
                    </div>
                  </div>
                </form>
              )}

              {activeTab === 'image' && (
                <form
                  id="reel-image-form"
                  className="reel-form"
                  onSubmit={handleImageSubmit}
                  noValidate
                >
                  <div className="field">
                    <div
                      className="reel-dropzone"
                      data-drag-active={dragActive ? 'true' : 'false'}
                      onDragOver={(event) => {
                        event.preventDefault();
                        setDragActive(true);
                      }}
                      onDragLeave={() => setDragActive(false)}
                      onDrop={handleDrop}
                    >
                      <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept={ACCEPTED_IMAGE_TYPES}
                        className="reel-file-input"
                        aria-label="Choose 1 or 2 screenshot images"
                        onChange={(event) => handleFilesSelected(event.target.files)}
                      />

                      {shots.length > 0 ? (
                        <div className="reel-shot-grid">
                          {shots.map((shot, idx) => (
                            <div key={shot.id} className="reel-shot-thumb">
                              <img
                                src={shot.previewUrl}
                                alt={`Screenshot ${idx + 1} preview`}
                              />
                              <button
                                type="button"
                                className="reel-shot-remove"
                                onClick={() => removeShotById(shot.id)}
                                aria-label={`Remove screenshot ${idx + 1}`}
                              >
                                <X size={13} aria-hidden="true" />
                              </button>
                            </div>
                          ))}
                          {shots.length < MAX_SHOTS && (
                            <button
                              type="button"
                              className="reel-shot-add"
                              onClick={() => fileInputRef.current?.click()}
                            >
                              <Plus size={18} aria-hidden="true" />
                              <span>Add 2nd shot</span>
                            </button>
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="reel-dropzone-empty"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <Upload size={20} aria-hidden="true" />
                          <span className="reel-dropzone-title">
                            Drop 1–2 screenshots or tap to browse
                          </span>
                          <span className="field-hint">JPG, PNG, or WebP up to 10 MB each</span>
                        </button>
                      )}
                    </div>
                    <p className="field-hint">
                      Upload 1–2 screenshots of a movie list or a mystery scene.
                    </p>
                  </div>

                  <div className="field">
                    <label htmlFor="reel-image-note" className="field-label">
                      Clue <span className="field-optional">(optional)</span>
                    </label>
                    <input
                      id="reel-image-note"
                      type="text"
                      className="input"
                      maxLength={160}
                      value={imageNote}
                      onChange={(event) => setImageNote(event.target.value)}
                      placeholder="Actor, language, quote, or vibe (e.g. Korean thriller, elevator scene)…"
                    />
                  </div>
                </form>
              )}
            </>
          )}
        </div>

        <div className="panel-footer">
          {showAutoAdded ? (
            <>
              <span />
              <button type="button" className="btn btn--primary" onClick={onClose}>
                Done
              </button>
            </>
          ) : showResults && result.isMovieRelated && result.movies.length > 0 ? (
            <>
              {isSceneGuess ? (
                <span />
              ) : (
                <label className="reel-auto-toggle">
                  <input
                    type="checkbox"
                    checked={autoAddEnabled}
                    onChange={(event) => handleToggleAutoAdd(event.target.checked)}
                  />
                  <span>Auto-add next time</span>
                </label>
              )}
              <div className="reel-footer-actions">
                <button type="button" className="btn btn--secondary" onClick={onClose}>
                  {newRowsCount === 0 ? 'Close' : 'Cancel'}
                </button>
                {newRowsCount === 0 ? (
                  <button type="button" className="btn btn--primary" onClick={onClose}>
                    Done
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={selectedNewCount === 0}
                    onClick={handleConfirmAdd}
                  >
                    {isSceneGuess && selectedNewCount === 0
                      ? 'Select matches to add'
                      : `Add ${selectedNewCount} to Shelf`}
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => {
                  cancelInFlight();
                  onClose();
                }}
              >
                Close
              </button>
              {(phase === 'idle' || phase === 'error') && activeTab === 'link' && (
                <button
                  type="submit"
                  form="reel-link-form"
                  className="btn btn--primary"
                  disabled={!urlInput.trim()}
                >
                  Find Movies
                </button>
              )}
              {(phase === 'idle' || phase === 'error') && activeTab === 'text' && (
                <button
                  type="submit"
                  form="reel-text-form"
                  className="btn btn--primary"
                  disabled={!textInput.trim()}
                >
                  Find Movies
                </button>
              )}
              {(phase === 'idle' || phase === 'error') && activeTab === 'image' && (
                <button
                  type="submit"
                  form="reel-image-form"
                  className="btn btn--primary"
                  disabled={shots.length === 0}
                >
                  Identify Movies
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
