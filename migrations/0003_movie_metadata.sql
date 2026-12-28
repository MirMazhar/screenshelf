-- Add media type (movie/series), official YouTube trailer URL, and season count for series
ALTER TABLE movies ADD COLUMN media_type TEXT;
ALTER TABLE movies ADD COLUMN trailer_url TEXT;
ALTER TABLE movies ADD COLUMN season_count INTEGER;
