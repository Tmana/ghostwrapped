/** Renders the "story so far" timeline on the landing page. Content lives in timeline.ts. */
import { esc } from "./cards";
import { THREADS, TIMELINE, type Thread } from "./timeline";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtDate(d: string): string {
  const [y, m, day] = d.split("-");
  if (!m) return y;
  return `${day ? `${+day} ` : ""}${MONTHS[+m - 1]} ${y}`;
}

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export function mountTimeline(root: HTMLElement) {
  const chips = root.querySelector<HTMLElement>(".chips")!;
  const list = root.querySelector<HTMLOListElement>(".timeline")!;
  const fill = document.createElement("div");
  fill.className = "timeline-fill";
  fill.setAttribute("aria-hidden", "true");
  list.before(fill);
  let active: Thread | "all" = "all";

  // Entries (and year markers) slide in as they scroll into view.
  const io = "IntersectionObserver" in window
    ? new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) { e.target.classList.add("in"); io!.unobserve(e.target); }
      }, { rootMargin: "0px 0px -12% 0px", threshold: 0.15 })
    : null;

  const render = () => {
    let year = "";
    const html: string[] = [];
    for (const e of TIMELINE.filter((x) => active === "all" || x.thread === active)) {
      const y = e.date.slice(0, 4);
      if (y !== year) {
        year = y;
        html.push(`<li class="year" aria-hidden="true"><span>${y}</span></li>`);
      }
      html.push(`
      <li class="event t-${e.thread}">
        <time datetime="${esc(e.date)}">${fmtDate(e.date)}</time>
        <span class="thread">${esc(THREADS[e.thread])}</span>
        <h3>${esc(e.title)}</h3>
        <p>${esc(e.text)}</p>
        <p class="src">${e.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>`).join(" · ")}</p>
      </li>`);
    }
    list.innerHTML = html.join("");
    chips.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.thread === active)));
    const items = list.querySelectorAll("li");
    if (!io || reducedMotion()) items.forEach((li) => li.classList.add("in"));
    else items.forEach((li) => io.observe(li));
    updateFill();
  };

  // The line "draws" down the timeline as the reader scrolls through it.
  let ticking = false;
  function updateFill() {
    ticking = false;
    const r = list.getBoundingClientRect();
    const progress = Math.min(1, Math.max(0, (window.innerHeight * 0.6 - r.top) / Math.max(1, r.height)));
    fill.style.top = `${list.offsetTop}px`;
    fill.style.height = `${r.height * progress}px`;
  }
  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(updateFill); } };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);

  chips.innerHTML = [["all", "Everything"], ...Object.entries(THREADS)]
    .map(([k, v]) => `<button type="button" class="chip c-${k}" data-thread="${k}">${esc(v)}</button>`).join("");
  chips.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest("button");
    if (!b) return;
    active = b.dataset.thread as Thread | "all";
    render();
  });
  render();
}
