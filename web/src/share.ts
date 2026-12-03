/** Draw a 1080x1920 summary card to PNG for sharing (no external libs, no network). */
import { range } from "./cards";
import { KINDS } from "./paste-stats";

export async function summaryPng(s: any): Promise<Blob> {
  const W = 1080, H = 1920;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d")!;
  const bg = g.createLinearGradient(0, 0, W * 0.6, H);
  bg.addColorStop(0, "#2a1650"); bg.addColorStop(0.55, "#0c0a14"); bg.addColorStop(1, "#0f3d34");
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  const font = (w: number, px: number) => `${w} ${px}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`;
  const text = (t: string, x: number, y: number, px: number, color: string, w = 600) => {
    g.font = font(w, px); g.fillStyle = color; g.fillText(t, x, y);
  };
  const fit = (t: string, max: number, px: number, w = 600) => {
    g.font = font(w, px);
    while (g.measureText(t).width > max && t.length > 4) t = t.slice(0, -2).trimEnd() + "…";
    return t;
  };
  const X = 96;
  const paste = s.mode === "paste";
  text(`GHOSTWRAPPED · ${paste ? (KINDS[s.kind] ?? KINDS.other).label.toUpperCase() : (s.year ?? "ALL TIME")}`, X, 180, 34, "#a59fc0", 600);
  text(paste ? "Who's really" : "Who was really", X, 320, 96, "#f4f1ff", 800);
  text(paste ? "on here?" : "playing?", X, 430, 96, "#f4f1ff", 800);

  if (paste) {
    const flagged = (s.flagged_artists ?? []) as any[];
    text("FLAGGED ARTISTS", X, 620, 34, "#a59fc0");
    text(String(flagged.length), X, 800, 190, "#c9a7ff", 800);
    let yy = 940;
    for (const a of flagged.slice(0, 6)) {
      const ghost = a.pfc?.reasons.some((r: any) => r.signal === "alias" || r.signal === "alias_medium");
      const kind = [a.pfc && (ghost ? "ghost" : "stock"), a.ai && "AI"].filter(Boolean).join(" + ");
      text(fit(`${a.name}`, W - 2 * X - 160, 50, 700), X, yy, 50, "#f4f1ff", 700);
      text(kind, W - X - 150, yy, 34, a.ai && !a.pfc ? "#7cf2c8" : "#c9a7ff", 600);
      yy += 92;
    }
    if (flagged.length > 6) text(`+ ${flagged.length - 6} more`, X, yy, 36, "#a59fc0");
    text(`${s.total.toLocaleString("en-US")} checked · reasons and sources on the site`, X, H - 120, 30, "#a59fc0", 500);
    return new Promise((res) => c.toBlob((b) => res(b!), "image/png"));
  }
  text("AI-GENERATED", X, 620, 34, "#a59fc0");
  text(range(s.ai.pct), X, 790, 170, "#7cf2c8", 800);
  text("GHOST & STOCK MUSIC", X, 960, 34, "#a59fc0");
  text(range(s.pfc.pct), X, 1130, 170, "#c9a7ff", 800);

  let y = 1290;
  const topGhost = s.pfc.top_tracks?.[0];
  const topAi = s.ai.top_tracks?.[0];
  if (topGhost) {
    text("TOP GHOST", X, y, 30, "#a59fc0"); y += 56;
    text(fit(`${topGhost.artist} – ${topGhost.track}`, W - 2 * X, 46), X, y, 46, "#f4f1ff"); y += 100;
  }
  if (topAi) {
    text("TOP AI TRACK", X, y, 30, "#a59fc0"); y += 56;
    text(fit(`${topAi.artist} – ${topAi.track}`, W - 2 * X, 46), X, y, 46, "#f4f1ff"); y += 100;
  }
  const comp = s.pfc.composers?.[0];
  if (comp && comp.aliases.length > 1) {
    text(fit(`${comp.aliases.length} ${paste ? "artists here" : "of my artists"} are reportedly ${comp.producer}`, W - 2 * X, 40), X, y, 40, "#c9a7ff");
  }
  const foot = paste ? `${s.total.toLocaleString("en-US")} songs checked` : `${s.totals.minutes.toLocaleString("en-US")} minutes analysed`;
  text(`${foot} · estimates with sources`, X, H - 120, 30, "#a59fc0", 500);
  return new Promise((res) => c.toBlob((b) => res(b!), "image/png"));
}
