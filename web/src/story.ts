/** Renders the "story so far" timeline on the landing page. Content lives in timeline.ts. */
import { esc } from "./cards";
import { THREADS, TIMELINE, type Thread } from "./timeline";

const PREVIEW = 8;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtDate(d: string): string {
  const [y, m, day] = d.split("-");
  if (!m) return y;
  return `${day ? `${+day} ` : ""}${MONTHS[+m - 1]} ${y}`;
}

export function mountTimeline(root: HTMLElement) {
  const chips = root.querySelector<HTMLElement>(".chips")!;
  const list = root.querySelector<HTMLOListElement>(".timeline")!;
  let active: Thread | "all" = "all";
  let expanded = false;
  const more = document.createElement("button");
  more.type = "button";
  more.className = "ghost more";
  list.after(more);
  more.addEventListener("click", () => { expanded = true; render(); });

  const render = () => {
    const shown = TIMELINE.filter((e) => active === "all" || e.thread === active);
    const visible = expanded ? shown : shown.slice(0, PREVIEW);
    more.hidden = visible.length === shown.length;
    more.textContent = `Show all ${shown.length} events`;
    list.innerHTML = visible.map((e) => `
      <li class="t-${e.thread}">
        <time datetime="${esc(e.date)}">${fmtDate(e.date)}</time>
        <span class="thread">${esc(THREADS[e.thread])}</span>
        <h3>${esc(e.title)}</h3>
        <p>${esc(e.text)}</p>
        <p class="src">${e.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>`).join(" · ")}</p>
      </li>`).join("");
    chips.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.thread === active)));
  };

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
