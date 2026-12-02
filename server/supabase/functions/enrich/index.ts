// Supabase Edge Function: POST /functions/v1/enrich
// Same contract as `ghostwrapped serve` (py/ghostwrapped/server.py). Catalog ids only.
import { createClient } from "jsr:@supabase/supabase-js@2.49.4";
import { type Cache, Enricher, MAX_ITEMS, Upstream, validate } from "../_shared/enrich.ts";

const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "*").split(",").map((s) => s.trim());
const TTL_DAYS = Number(Deno.env.get("CACHE_TTL_DAYS") ?? "30");

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const cache: Cache = {
  async getMany(ns, keys) {
    const since = new Date(Date.now() - TTL_DAYS * 86400_000).toISOString();
    const { data } = await db.from("enrich_cache").select("k, v").eq("ns", ns).in("k", keys).gte("t", since);
    return new Map((data ?? []).map((r: { k: string; v: unknown }) => [r.k, r.v]));
  },
  async put(ns, k, v) {
    await db.from("enrich_cache").upsert({ ns, k, v, t: new Date().toISOString() });
  },
};

// Module scope: shared by requests handled by the same isolate.
const deezer = new Upstream(45, 5000);
const spId = Deno.env.get("SPOTIFY_CLIENT_ID"), spSecret = Deno.env.get("SPOTIFY_CLIENT_SECRET");
const spotify = spId && spSecret ? { up: new Upstream(8, 1000), id: spId, secret: spSecret } : null;

function cors(origin: string | null): Record<string, string> {
  const allow = ALLOWED_ORIGINS.includes("*") ? "*" : origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
  };
}

Deno.serve(async (req) => {
  const h = cors(req.headers.get("Origin"));
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "POST") return Response.json({ error: "POST only" }, { status: 405, headers: h });
  let items;
  try {
    const text = await req.text();
    if (text.length > 200_000) throw new Error("body too large");
    items = validate(JSON.parse(text));
  } catch (e) {
    return Response.json({ error: (e as Error).message, max_items: MAX_ITEMS }, { status: 400, headers: h });
  }
  // A fresh Enricher per request (its memo is per request); limiters and token live at module scope.
  const tracks = await new Enricher(cache, deezer, spotify).enrichMany(items);
  return Response.json({ tracks }, { headers: h });
});
