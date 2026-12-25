import { Film } from 'lucide-react';
import { useEffect, useState } from 'react';

interface PosterImageProps {
  posterUrl: string | null | undefined;
  title: string;
  year?: number | null;
  compact?: boolean;
  className?: string;
}

export function PosterImage({ posterUrl, title, year, compact = false, className }: PosterImageProps) {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [posterUrl]);

  if (!posterUrl || hasError) {
    if (compact) {
      return (
        <div className="poster-fallback poster-fallback--compact" aria-hidden="true">
          <Film size={16} strokeWidth={1.6} />
        </div>
      );
    }

    return (
      <div className="poster-fallback" aria-hidden="true">
        <span className="poster-fallback-title">{title}</span>
        {year != null && <span className="poster-fallback-year">{year}</span>}
      </div>
    );
  }

  return (
    <img
      src={posterUrl}
      alt={compact ? '' : `${title}${year != null ? ` (${year})` : ''} poster`}
      className={className ? `poster-img ${className}` : 'poster-img'}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setHasError(true)}
    />
  );
}
