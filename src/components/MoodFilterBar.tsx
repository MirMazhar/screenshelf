import { ChevronDown, Dices } from 'lucide-react';
import { MOODS } from '../../shared/genres.ts';
import type { CanonicalGenre, MoodId } from '../../shared/types.ts';

export type WatchFilter = 'to-watch' | 'watched';
export type SortMode = 'genre' | 'added' | 'year' | 'title';

interface MoodFilterBarProps {
  watchFilter: WatchFilter;
  onWatchFilterChange: (filter: WatchFilter) => void;
  toWatchCount: number;
  watchedCount: number;
  sortMode: SortMode;
  onSortModeChange: (mode: SortMode) => void;
  selectedMood: MoodId | null;
  onSelectMood: (mood: MoodId | null) => void;
  availableGenres: CanonicalGenre[];
  selectedGenre: CanonicalGenre | null;
  onSelectGenre: (genre: CanonicalGenre | null) => void;
  onPickForMe: () => void;
  canPick: boolean;
}

export function MoodFilterBar({
  watchFilter,
  onWatchFilterChange,
  toWatchCount,
  watchedCount,
  sortMode,
  onSortModeChange,
  selectedMood,
  onSelectMood,
  availableGenres,
  selectedGenre,
  onSelectGenre,
  onPickForMe,
  canPick,
}: MoodFilterBarProps) {
  return (
    <section className="filter-bar" aria-label="Filter and sort movies">
      <div className="filter-top-row">
        <div className="segmented" role="group" aria-label="Watch status">
          <button
            type="button"
            className="segmented-btn"
            aria-pressed={watchFilter === 'to-watch'}
            onClick={() => onWatchFilterChange('to-watch')}
          >
            <span>To Watch</span>
            <span className="segmented-count">{toWatchCount}</span>
          </button>
          <button
            type="button"
            className="segmented-btn"
            aria-pressed={watchFilter === 'watched'}
            onClick={() => onWatchFilterChange('watched')}
          >
            <span>Watched</span>
            <span className="segmented-count">{watchedCount}</span>
          </button>
        </div>

        <div className="filter-controls-right">
          <div className="sort-select-wrap">
            <select
              className="sort-select"
              aria-label="Sort movies"
              value={sortMode}
              onChange={(event) => onSortModeChange(event.target.value as SortMode)}
            >
              <option value="genre">By Genre</option>
              <option value="added">Recently Added</option>
              <option value="year">Release Year</option>
              <option value="title">A–Z</option>
            </select>
            <ChevronDown size={14} className="sort-chevron" aria-hidden="true" />
          </div>

          <button
            type="button"
            className="pick-btn"
            onClick={onPickForMe}
            disabled={!canPick}
            title={canPick ? 'Pick a random movie to watch' : 'Add a movie to pick one'}
          >
            <Dices size={15} aria-hidden="true" />
            <span>Pick for Me</span>
          </button>
        </div>
      </div>

      <div className="pill-row" role="group" aria-label="Filter by mood">
        <button
          type="button"
          className="pill-btn"
          aria-pressed={selectedMood === null}
          onClick={() => onSelectMood(null)}
        >
          All Moods
        </button>

        {MOODS.map((mood) => (
          <button
            key={mood.id}
            type="button"
            className="pill-btn"
            aria-pressed={selectedMood === mood.id}
            title={mood.cue}
            onClick={() => onSelectMood(selectedMood === mood.id ? null : mood.id)}
          >
            {mood.label}
          </button>
        ))}
      </div>

      {availableGenres.length > 0 && (
        <div className="pill-row" role="group" aria-label="Filter by genre">
          <span className="pill-row-divider">Genre</span>
          <button
            type="button"
            className="pill-btn pill-btn--genre"
            aria-pressed={selectedGenre === null}
            onClick={() => onSelectGenre(null)}
          >
            All
          </button>

          {availableGenres.map((genre) => (
            <button
              key={genre}
              type="button"
              className="pill-btn pill-btn--genre"
              aria-pressed={selectedGenre === genre}
              onClick={() => onSelectGenre(selectedGenre === genre ? null : genre)}
            >
              {genre}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
