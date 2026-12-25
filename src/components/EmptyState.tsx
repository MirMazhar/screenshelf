import { Plus, Search } from 'lucide-react';

interface EmptyStateProps {
  variant: 'empty-library' | 'empty-watched' | 'no-matches';
  onQuickSearch?: (title: string) => void;
  onClearFilters?: () => void;
  onSwitchToWatchlist?: () => void;
  onOpenManualAdd?: () => void;
}

const STARTER_SUGGESTIONS = ['Inception', '3 Idiots', 'Parasite'] as const;

export function EmptyState({
  variant,
  onQuickSearch,
  onClearFilters,
  onSwitchToWatchlist,
  onOpenManualAdd,
}: EmptyStateProps) {
  if (variant === 'empty-library') {
    return (
      <section className="empty-state" aria-label="Empty watchlist">
        <h1 className="empty-headline">Start your watchlist.</h1>
        <p className="empty-sub">
          Search for a film above to save its poster, synopsis, and mood in seconds.
        </p>

        <div className="empty-chips">
          {STARTER_SUGGESTIONS.map((title) => (
            <button
              key={title}
              type="button"
              className="suggestion-chip"
              onClick={() => onQuickSearch?.(title)}
            >
              <Search size={14} aria-hidden="true" />
              <span>{title}</span>
            </button>
          ))}
        </div>

        {onOpenManualAdd && (
          <button type="button" className="text-action-btn" onClick={onOpenManualAdd}>
            <Plus size={14} aria-hidden="true" />
            <span>Add a movie manually</span>
          </button>
        )}
      </section>
    );
  }

  if (variant === 'empty-watched') {
    return (
      <section className="empty-state" aria-label="No watched movies">
        <h2 className="empty-headline">Nothing watched yet.</h2>
        <p className="empty-sub">
          Mark films as watched from your queue to keep a quiet log of everything you have seen.
        </p>
        {onSwitchToWatchlist && (
          <button type="button" className="btn btn--secondary" onClick={onSwitchToWatchlist}>
            Back to To Watch
          </button>
        )}
      </section>
    );
  }

  return (
    <section className="empty-state" aria-label="No matching movies">
      <h2 className="empty-headline">No films match this view.</h2>
      <p className="empty-sub">Try another mood or genre, or reset your filters to see everything saved.</p>
      {onClearFilters && (
        <button type="button" className="btn btn--secondary" onClick={onClearFilters}>
          Clear filters
        </button>
      )}
    </section>
  );
}
