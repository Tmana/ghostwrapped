-- Shared catalog cache for the enrich function. Holds only public catalog metadata
-- (Deezer/Spotify responses keyed by track/album/artist id or normalised name), never listening history.
create table if not exists public.enrich_cache (
  ns text not null,
  k  text not null,
  v  jsonb not null,
  t  timestamptz not null default now(),
  primary key (ns, k)
);
create index if not exists enrich_cache_t on public.enrich_cache (t);
-- Only the service role (the edge function) may touch it.
alter table public.enrich_cache enable row level security;
