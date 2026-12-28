import { X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { CANONICAL_GENRES } from '../../shared/genres.ts';
import type { CanonicalGenre, MediaType } from '../../shared/types.ts';

export interface ManualMovieInput {
  title: string;
  year: number | null;
  genre: CanonicalGenre;
  mediaType: MediaType;
  runtimeMinutes: number | null;
  sourceNote: string;
  synopsis: string;
}

interface ManualAddModalProps {
  isOpen: boolean;
  initialTitle?: string;
  onClose: () => void;
  onAdd: (input: ManualMovieInput) => void;
}

export function ManualAddModal({ isOpen, initialTitle = '', onClose, onAdd }: ManualAddModalProps) {
  const [title, setTitle] = useState('');
  const [yearInput, setYearInput] = useState('');
  const [runtimeInput, setRuntimeInput] = useState('');
  const [mediaType, setMediaType] = useState<MediaType>('movie');
  const [genre, setGenre] = useState<CanonicalGenre>('Drama');
  const [sourceNote, setSourceNote] = useState('');
  const [synopsis, setSynopsis] = useState('');
  const [titleError, setTitleError] = useState<string | null>(null);
  const [yearError, setYearError] = useState<string | null>(null);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;

    setTitle(initialTitle);
    setYearInput('');
    setRuntimeInput('');
    setMediaType('movie');
    setGenre('Drama');
    setSourceNote('');
    setSynopsis('');
    setTitleError(null);
    setYearError(null);

    lastFocusedRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      titleInputRef.current?.focus();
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
  }, [initialTitle, isOpen]);

  if (!isOpen) return null;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const cleanTitle = title.trim();
    const cleanYear = yearInput.trim();
    let hasError = false;

    if (!cleanTitle) {
      setTitleError('Enter a movie title.');
      hasError = true;
    } else {
      setTitleError(null);
    }

    let parsedYear: number | null = null;
    if (cleanYear) {
      if (!/^\d{4}$/.test(cleanYear)) {
        setYearError('Use a 4-digit year.');
        hasError = true;
      } else {
        const num = Number(cleanYear);
        if (num < 1888 || num > 2100) {
          setYearError('Year must be 1888–2100.');
          hasError = true;
        } else {
          parsedYear = num;
          setYearError(null);
        }
      }
    } else {
      setYearError(null);
    }

    if (hasError) return;

    const cleanRuntime = runtimeInput.trim();
    let parsedRuntime: number | null = null;
    if (cleanRuntime) {
      const num = Number(cleanRuntime);
      if (Number.isFinite(num) && num >= 1 && num <= 1500) {
        parsedRuntime = Math.round(num);
      }
    }

    onAdd({
      title: cleanTitle,
      year: parsedYear,
      genre,
      mediaType,
      runtimeMinutes: parsedRuntime,
      sourceNote: sourceNote.trim(),
      synopsis: synopsis.trim(),
    });
  };

  return (
    <div
      className="modal-backdrop modal-backdrop--center"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="dialog-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="manual-add-title"
      >
        <div className="panel-header">
          <h2 id="manual-add-title" className="panel-title">
            Add movie manually
          </h2>
          <button
            type="button"
            className="icon-btn icon-btn--square"
            onClick={onClose}
            aria-label="Close manual add dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
          <div className="panel-body">
            <div className="field">
              <label htmlFor="manual-title" className="field-label">
                Title
              </label>
              <input
                ref={titleInputRef}
                id="manual-title"
                type="text"
                className="input"
                maxLength={200}
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                  if (titleError) setTitleError(null);
                }}
                placeholder="e.g. Past Lives"
                required
                aria-invalid={titleError ? 'true' : undefined}
              />
              {titleError && (
                <p className="field-error" role="alert">
                  {titleError}
                </p>
              )}
            </div>

            <div className="field-row">
              <div className="field">
                <span className="field-label" id="manual-type-label">
                  Type
                </span>
                <div className="segmented manual-type-segmented" role="group" aria-labelledby="manual-type-label">
                  <button
                    type="button"
                    className="segmented-btn"
                    aria-pressed={mediaType === 'movie'}
                    onClick={() => setMediaType('movie')}
                  >
                    Movie
                  </button>
                  <button
                    type="button"
                    className="segmented-btn"
                    aria-pressed={mediaType === 'series'}
                    onClick={() => setMediaType('series')}
                  >
                    Series
                  </button>
                </div>
              </div>

              <div className="field">
                <label htmlFor="manual-runtime" className="field-label">
                  {mediaType === 'series' ? 'Episode (min)' : 'Runtime (min)'}{' '}
                  <span className="field-optional">(opt.)</span>
                </label>
                <input
                  id="manual-runtime"
                  type="text"
                  inputMode="numeric"
                  className="input tabular"
                  maxLength={4}
                  value={runtimeInput}
                  onChange={(event) => {
                    setRuntimeInput(event.target.value.replace(/\D/g, '').slice(0, 4));
                  }}
                  placeholder={mediaType === 'series' ? '45' : '120'}
                />
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label htmlFor="manual-year" className="field-label">
                  Year <span className="field-optional">(opt.)</span>
                </label>
                <input
                  id="manual-year"
                  type="text"
                  inputMode="numeric"
                  className="input tabular"
                  maxLength={4}
                  value={yearInput}
                  onChange={(event) => {
                    setYearInput(event.target.value.replace(/\D/g, '').slice(0, 4));
                    if (yearError) setYearError(null);
                  }}
                  placeholder="2023"
                  aria-invalid={yearError ? 'true' : undefined}
                />
                {yearError && (
                  <p className="field-error" role="alert">
                    {yearError}
                  </p>
                )}
              </div>

              <div className="field">
                <label htmlFor="manual-genre" className="field-label">
                  Primary genre
                </label>
                <select
                  id="manual-genre"
                  className="select"
                  value={genre}
                  onChange={(event) => setGenre(event.target.value as CanonicalGenre)}
                >
                  {CANONICAL_GENRES.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label htmlFor="manual-note" className="field-label">
                Where I heard about it <span className="field-optional">(optional)</span>
              </label>
              <input
                id="manual-note"
                type="text"
                className="input"
                maxLength={160}
                value={sourceNote}
                onChange={(event) => setSourceNote(event.target.value)}
                placeholder="e.g. Instagram reel"
              />
            </div>

            <div className="field">
              <label htmlFor="manual-synopsis" className="field-label">
                Short synopsis <span className="field-optional">(optional)</span>
              </label>
              <textarea
                id="manual-synopsis"
                className="textarea"
                maxLength={1200}
                value={synopsis}
                onChange={(event) => setSynopsis(event.target.value)}
                placeholder="A quick note on what the film is about…"
              />
            </div>
          </div>

          <div className="panel-footer">
            <button type="button" className="btn btn--secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn--primary">
              {mediaType === 'series' ? 'Add Series' : 'Add Movie'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
