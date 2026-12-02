-- Finished per-track lookups (public catalog metadata only; never listening history).
-- k = "sp:<spotify track id>" or "nm:<norm artist>\x1f<norm title>"; t = epoch ms.
CREATE TABLE IF NOT EXISTS track_cache (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  t INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS track_cache_t ON track_cache (t);
