-- Same cache, cheaper on D1's free-plan "rows written" allowance: WITHOUT ROWID keyed by k and no
-- secondary index, so each upsert writes one row (track_cache wrote the row, its rowid key index and
-- the unused t index, twice over for INSERT OR REPLACE). Starts empty; entries rebuild on use.
CREATE TABLE IF NOT EXISTS cache (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  t INTEGER NOT NULL
) WITHOUT ROWID;
DROP TABLE IF EXISTS track_cache;
