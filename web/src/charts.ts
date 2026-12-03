/**
 * Small dependency-free charts for the Explore section (dataviz skill specs): bars <= 24px with a
 * 4px rounded data-end and square baseline, 2px lines, >= 8px markers with a surface ring,
 * hairline recessive grid, one shared tooltip on hover AND keyboard focus, and a table view
 * under every chart so no value is hover-only. Text never wears the series color.
 * Labels come from fetched data: always inserted with textContent.
 */

export interface Tip { value: string; label: string; lines?: string[] }

const NS = "http://www.w3.org/2000/svg";
let tipEl: HTMLDivElement | null = null;

function tooltip(): HTMLDivElement {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "viz-tip";
    tipEl.setAttribute("role", "tooltip");
    tipEl.hidden = true;
    document.body.append(tipEl);
  }
  return tipEl;
}

function showTip(t: Tip, x: number, y: number) {
  const el = tooltip();
  el.replaceChildren();
  const v = document.createElement("strong");
  v.textContent = t.value;
  const l = document.createElement("span");
  l.textContent = t.label;
  el.append(v, l);
  for (const line of t.lines ?? []) {
    const p = document.createElement("small");
    p.textContent = line;
    el.append(p);
  }
  el.hidden = false;
  const r = el.getBoundingClientRect();
  const left = Math.min(window.innerWidth - r.width - 8, Math.max(8, x + 12));
  const top = y - r.height - 12 < 8 ? y + 16 : y - r.height - 12;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}
export const hideTip = () => { if (tipEl) tipEl.hidden = true; };

/** Hover + focus wiring for one mark (hit target = the whole row/column band, not just the paint). */
function interactive(el: Element, tip: Tip) {
  const h = el as HTMLElement;
  h.tabIndex = 0;
  h.setAttribute("aria-label", `${tip.label}: ${tip.value}`);
  h.addEventListener("pointermove", (e) => showTip(tip, (e as PointerEvent).clientX, (e as PointerEvent).clientY));
  h.addEventListener("pointerleave", hideTip);
  h.addEventListener("focus", () => { const r = h.getBoundingClientRect(); showTip(tip, r.left + r.width / 2, r.top); });
  h.addEventListener("blur", hideTip);
}

export const compact = (n: number) =>
  n >= 1e9 ? `${+(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}K` : `${n}`;

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v)!;
}

function table(headers: string[], rows: (string | number)[][]): HTMLDetailsElement {
  const d = document.createElement("details");
  d.className = "viz-table";
  const s = document.createElement("summary");
  s.textContent = "Show as table";
  const t = document.createElement("table");
  const head = t.createTHead().insertRow();
  for (const h of headers) { const th = document.createElement("th"); th.textContent = h; head.append(th); }
  const body = t.createTBody();
  for (const r of rows) { const tr = body.insertRow(); for (const c of r) tr.insertCell().textContent = String(c); }
  d.append(s, t);
  return d;
}

// ---- compact horizontal bar chart (rankings): SVG with a label axis, colour by series ----

export interface HRow {
  label: string; value: number; display: string; series?: string; href?: string; tip: Tip;
  segments?: { value: number; color: string }[]; // stacked parts, left to right (value = their sum)
  cells?: string[]; // table-view cells after the label (default: [display])
}

let measureCtx: CanvasRenderingContext2D | null = null;
/** Truncate to fit `max` px at the chart's 12px label font (labels are never clipped by their mark). */
function fit(text: string, max: number): string {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text;
  measureCtx.font = "600 12px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
  if (measureCtx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 2 && measureCtx.measureText(`${t}\u2026`).width > max) t = t.slice(0, -1);
  return `${t.trimEnd()}\u2026`;
}

export function hbarChart(root: HTMLElement, rows: HRow[], opts: {
  label: string; headers: string[]; color?: string; colors?: Record<string, string>;
  legend?: { name: string; color: string }[]; xMax?: number; xFmt?: (v: number) => string;
}) {
  const xFmt = opts.xFmt ?? compact;
  const colorOf = (r: HRow) => (r.series && opts.colors?.[r.series]) || opts.color || "#888";
  const draw = () => {
    root.replaceChildren();
    if (opts.legend && opts.legend.length > 1) { // a legend whenever colour carries identity
      const lg = document.createElement("ul");
      lg.className = "viz-legend";
      for (const l of opts.legend) {
        const li = document.createElement("li");
        const sw = document.createElement("span");
        sw.className = "viz-swatch";
        sw.style.background = l.color;
        li.append(sw, document.createTextNode(l.name));
        lg.append(li);
      }
      root.append(lg);
    }
    const w = Math.max(280, root.clientWidth || 320);
    const rowH = 22, bar = 12;
    const labelW = Math.min(190, Math.round(w * 0.42));
    const pad = { l: labelW + 8, r: 52, t: 4, b: 22 };
    const iw = w - pad.l - pad.r;
    const h = pad.t + rows.length * rowH + pad.b;
    const xMax = opts.xMax ?? niceMax(Math.max(...rows.map((r) => r.value), 0));
    const X = (v: number) => pad.l + (iw * v) / xMax;
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", String(w));
    svg.setAttribute("height", String(h));
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", opts.label);
    svg.classList.add("viz-svg");
    const steps = iw >= 300 ? 4 : 2; // fewer ticks when narrow, so tick labels never collide
    for (let i = 0; i <= steps; i++) { // vertical hairline grid + value ticks along the bottom
      const v = (xMax * i) / steps;
      const gl = document.createElementNS(NS, "line");
      Object.entries({ x1: X(v), x2: X(v), y1: pad.t, y2: h - pad.b }).forEach(([k, val]) => gl.setAttribute(k, String(val)));
      gl.setAttribute("class", i === 0 ? "viz-axis" : "viz-grid");
      const t = document.createElementNS(NS, "text");
      Object.entries({ x: X(v), y: h - 6, "text-anchor": i === 0 ? "start" : i === steps ? "end" : "middle" })
        .forEach(([k, val]) => t.setAttribute(k, String(val)));
      t.setAttribute("class", "viz-tick");
      t.textContent = xFmt(v);
      svg.append(gl, t);
    }
    rows.forEach((r, i) => {
      const y = pad.t + i * rowH;
      const g = document.createElementNS(NS, "g");
      g.setAttribute("class", "viz-row");
      const hit = document.createElementNS(NS, "rect");
      Object.entries({ x: 0, y, width: w, height: rowH, fill: "transparent" }).forEach(([k, v]) => hit.setAttribute(k, String(v)));
      const label = document.createElementNS(NS, "text");
      Object.entries({ x: labelW, y: y + rowH / 2 + 4, "text-anchor": "end" }).forEach(([k, v]) => label.setAttribute(k, String(v)));
      label.setAttribute("class", "viz-label");
      label.textContent = fit(r.label, labelW - 4);
      let labelNode: Element = label;
      if (r.href) {
        const a = document.createElementNS(NS, "a");
        a.setAttribute("href", r.href);
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener");
        a.append(label);
        labelNode = a;
      }
      const by = y + (rowH - bar) / 2;
      const parts = (r.segments ?? [{ value: r.value, color: colorOf(r) }]).filter((s) => s.value > 0);
      const marks: Element[] = [];
      let x0 = pad.l, acc = 0;
      parts.forEach((s, j) => {
        acc += s.value;
        const last = j === parts.length - 1;
        const x1 = X(Math.min(acc, xMax)) - (last ? 0 : 2); // 2px surface gap between stacked parts
        const bw = Math.max(1, x1 - x0), rad = last ? Math.min(4, bw / 2) : 0;
        const p = document.createElementNS(NS, "path"); // 4px rounded data-end, square at the baseline
        p.setAttribute("d", `M${x0},${by}H${x0 + bw - rad}Q${x0 + bw},${by} ${x0 + bw},${by + rad}V${by + bar - rad}Q${x0 + bw},${by + bar} ${x0 + bw - rad},${by + bar}H${x0}Z`);
        p.setAttribute("fill", s.color);
        marks.push(p);
        x0 = x1 + (last ? 0 : 2);
      });
      const end = parts.length ? x0 : pad.l + 1;
      const val = document.createElementNS(NS, "text");
      Object.entries({ x: end + 6, y: y + rowH / 2 + 4 }).forEach(([k, v]) => val.setAttribute(k, String(v)));
      val.setAttribute("class", "viz-tick");
      val.textContent = r.display;
      g.append(hit, labelNode, ...marks, val);
      interactive(g, r.tip);
      svg.append(g);
    });
    root.append(svg, table(opts.headers, rows.map((r) => [r.label + (r.series ? ` (${r.series})` : ""), ...(r.cells ?? [r.display])])));
  };
  draw();
  watchWidth(root, draw);
}

// ---- SVG frame shared by columns and lines ----

interface Frame { svg: SVGSVGElement; w: number; h: number; pad: { l: number; r: number; t: number; b: number } }

function frame(root: HTMLElement, height: number, yMax: number, yFmt: (v: number) => string, label: string): Frame {
  const w = Math.max(280, root.clientWidth || 320);
  const pad = { l: 44, r: 12, t: 12, b: 26 };
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", String(w));
  svg.setAttribute("height", String(height));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);
  svg.classList.add("viz-svg");
  const ih = height - pad.t - pad.b;
  for (let i = 0; i <= 4; i++) {
    const v = (yMax * i) / 4;
    const y = pad.t + ih - (ih * i) / 4;
    const line = document.createElementNS(NS, "line");
    Object.entries({ x1: pad.l, x2: w - pad.r, y1: y, y2: y }).forEach(([k, val]) => line.setAttribute(k, String(val)));
    line.setAttribute("class", i === 0 ? "viz-axis" : "viz-grid");
    const t = document.createElementNS(NS, "text");
    t.setAttribute("x", String(pad.l - 6));
    t.setAttribute("y", String(y + 4));
    t.setAttribute("text-anchor", "end");
    t.setAttribute("class", "viz-tick");
    t.textContent = yFmt(v);
    svg.append(line, t);
  }
  return { svg, w, h: height, pad };
}

function xLabel(f: Frame, x: number, text: string, anchor = "middle") {
  const t = document.createElementNS(NS, "text");
  t.setAttribute("x", String(x));
  t.setAttribute("y", String(f.h - 8));
  t.setAttribute("text-anchor", anchor);
  t.setAttribute("class", "viz-tick");
  t.textContent = text;
  f.svg.append(t);
}

// ---- columns (counts over categories / time buckets) ----

export interface ColRow { label: string; value: number; tip: Tip; tick?: boolean }

export function columns(root: HTMLElement, rows: ColRow[], opts: { color: string; headers: [string, string]; label: string; height?: number }) {
  const draw = () => {
    root.replaceChildren();
    const yMax = niceMax(Math.max(...rows.map((r) => r.value), 0));
    const f = frame(root, opts.height ?? 220, yMax, compact, opts.label);
    const iw = f.w - f.pad.l - f.pad.r, ih = f.h - f.pad.t - f.pad.b;
    const band = iw / Math.max(1, rows.length);
    const bw = Math.min(24, Math.max(2, band - 2)); // 2px surface gap between touching columns
    const every = Math.ceil(rows.length / Math.floor(iw / 44));
    rows.forEach((r, i) => {
      const x = f.pad.l + i * band + (band - bw) / 2;
      const hgt = (ih * r.value) / yMax;
      const y = f.pad.t + ih - hgt;
      const g = document.createElementNS(NS, "g");
      g.setAttribute("class", "viz-col");
      const hit = document.createElementNS(NS, "rect");
      Object.entries({ x: f.pad.l + i * band, y: f.pad.t, width: band, height: ih, fill: "transparent" })
        .forEach(([k, v]) => hit.setAttribute(k, String(v)));
      const rad = Math.min(4, bw / 2, hgt);
      const p = document.createElementNS(NS, "path"); // 4px rounded top, square at the baseline
      p.setAttribute("d", hgt <= 0 ? "" : `M${x},${y + hgt}V${y + rad}Q${x},${y} ${x + rad},${y}H${x + bw - rad}Q${x + bw},${y} ${x + bw},${y + rad}V${y + hgt}Z`);
      p.setAttribute("fill", opts.color);
      g.append(hit, p);
      interactive(g, r.tip);
      f.svg.append(g);
      if (r.tick ?? i % every === 0) xLabel(f, x + bw / 2, r.label);
    });
    root.append(f.svg, table(opts.headers, rows.map((r) => [r.label, r.tip.value])));
  };
  draw();
  watchWidth(root, draw);
}

// ---- line (change over time; crosshair snaps to the nearest point) ----

export interface LinePoint { t: number; y: number; tip: Tip }

export function line(root: HTMLElement, pts: LinePoint[], opts: {
  color: string; headers: [string, string]; label: string; yFmt?: (v: number) => string; yMax?: number;
  xFmt: (t: number) => string; area?: boolean; height?: number;
}) {
  const yFmt = opts.yFmt ?? compact;
  const draw = () => {
    root.replaceChildren();
    const yMax = opts.yMax ?? niceMax(Math.max(...pts.map((p) => p.y), 0));
    const f = frame(root, opts.height ?? 220, yMax, yFmt, opts.label);
    const iw = f.w - f.pad.l - f.pad.r, ih = f.h - f.pad.t - f.pad.b;
    const t0 = Math.min(...pts.map((p) => p.t)), t1 = Math.max(...pts.map((p) => p.t));
    const X = (t: number) => f.pad.l + (t1 === t0 ? iw / 2 : (iw * (t - t0)) / (t1 - t0));
    const Y = (v: number) => f.pad.t + ih - (ih * v) / yMax;
    const d = pts.map((p, i) => `${i ? "L" : "M"}${X(p.t)},${Y(p.y)}`).join("");
    if (opts.area && pts.length > 1) {
      const a = document.createElementNS(NS, "path");
      a.setAttribute("d", `${d}L${X(pts[pts.length - 1].t)},${Y(0)}L${X(pts[0].t)},${Y(0)}Z`);
      a.setAttribute("fill", opts.color);
      a.setAttribute("opacity", "0.1");
      f.svg.append(a);
    }
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("class", "viz-line");
    path.setAttribute("stroke", opts.color);
    f.svg.append(path);
    const sparse = pts.length <= 12;
    for (const p of pts) {
      if (!sparse && p !== pts[pts.length - 1]) continue; // dense series: end marker only
      const c = document.createElementNS(NS, "circle");
      Object.entries({ cx: X(p.t), cy: Y(p.y), r: 4.5, fill: opts.color }).forEach(([k, v]) => c.setAttribute(k, String(v)));
      c.setAttribute("class", "viz-dot");
      f.svg.append(c);
    }
    // x ticks: first, last, and a few between
    const n = Math.min(pts.length, Math.max(2, Math.floor(iw / 90)));
    const tickIdx = [...new Set(Array.from({ length: n }, (_, i) => Math.round((i * (pts.length - 1)) / Math.max(1, n - 1))))];
    tickIdx.forEach((i, k) => xLabel(f, X(pts[i].t), opts.xFmt(pts[i].t), k === 0 ? "start" : k === tickIdx.length - 1 ? "end" : "middle"));
    // crosshair + snapping hit layer
    const hair = document.createElementNS(NS, "line");
    hair.setAttribute("class", "viz-hair");
    hair.setAttribute("y1", String(f.pad.t));
    hair.setAttribute("y2", String(f.pad.t + ih));
    hair.style.display = "none";
    const hit = document.createElementNS(NS, "rect");
    Object.entries({ x: f.pad.l - 8, y: f.pad.t, width: iw + 16, height: ih, fill: "transparent" }).forEach(([k, v]) => hit.setAttribute(k, String(v)));
    const nearest = (clientX: number) => {
      const bx = f.svg.getBoundingClientRect().left;
      return pts.reduce((a, p) => (Math.abs(X(p.t) + bx - clientX) < Math.abs(X(a.t) + bx - clientX) ? p : a));
    };
    const at = (p: LinePoint, cx: number, cy: number) => {
      hair.setAttribute("x1", String(X(p.t)));
      hair.setAttribute("x2", String(X(p.t)));
      hair.style.display = "";
      showTip(p.tip, cx, cy);
    };
    hit.addEventListener("pointermove", (e) => { const p = nearest(e.clientX); const b = f.svg.getBoundingClientRect(); at(p, b.left + X(p.t), b.top + Y(p.y)); });
    hit.addEventListener("pointerleave", () => { hair.style.display = "none"; hideTip(); });
    // keyboard: focus the chart, arrows step through points
    let k = pts.length - 1;
    f.svg.setAttribute("tabindex", "0");
    const kb = () => { const b = f.svg.getBoundingClientRect(); at(pts[k], b.left + X(pts[k].t), b.top + Y(pts[k].y)); };
    f.svg.addEventListener("focus", kb);
    f.svg.addEventListener("blur", () => { hair.style.display = "none"; hideTip(); });
    f.svg.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { k = Math.max(0, Math.min(pts.length - 1, k + (e.key === "ArrowLeft" ? -1 : 1))); kb(); e.preventDefault(); }
    });
    f.svg.append(hair, hit);
    root.append(f.svg, table(opts.headers, pts.map((p) => [opts.xFmt(p.t), p.tip.value])));
  };
  draw();
  watchWidth(root, draw);
}

function watchWidth(root: HTMLElement, draw: () => void) {
  if (!("ResizeObserver" in window)) return;
  let w = root.clientWidth;
  new ResizeObserver(() => {
    if (Math.abs(root.clientWidth - w) > 8) { w = root.clientWidth; draw(); }
  }).observe(root);
}
