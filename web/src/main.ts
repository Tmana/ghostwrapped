import { renderStory } from "./cards";
import { reminderIcs } from "./ics";
import { summaryPng } from "./share";
import Worker from "./worker?worker";

const ENRICH_URL: string | null =
  import.meta.env.VITE_ENRICH_URL || (import.meta.env.DEV ? "http://127.0.0.1:8787/enrich" : null);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const landing = $("landing"), busy = $("busy"), story = $("story");
let stats: any = null;
if (import.meta.env.VITE_REPO_URL) $<HTMLAnchorElement>("repo").href = import.meta.env.VITE_REPO_URL;
let worker: Worker | null = null;

function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function show(which: "landing" | "busy" | "story") {
  landing.hidden = which !== "landing";
  busy.hidden = which !== "busy";
  story.hidden = which !== "story";
  window.scrollTo(0, 0);
}

function fail(msg: string) {
  show("landing");
  const e = $("err");
  e.textContent = msg;
  e.hidden = false;
}

function render(s: any) {
  stats = s;
  $("cards").innerHTML = renderStory(s);
  const sel = $<HTMLSelectElement>("year");
  sel.innerHTML = (s.years as number[]).map((y) => `<option value="${y}" ${y === s.year ? "selected" : ""}>${y}</option>`).join("");
  show("story");
}

async function analyze(fileList: FileList | File[]) {
  const files = await Promise.all([...fileList].map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
  if (!files.length) return;
  $("err").hidden = true;
  show("busy");
  $("busy-text").textContent = "Reading your export…";
  $("busy-bar").style.width = "5%";
  worker?.terminate();
  worker = new Worker();
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === "progress") {
      if (m.stage === "matching" && m.total) {
        $("busy-text").textContent = `Looking up ${m.total.toLocaleString()} tracks…`;
        $("busy-bar").style.width = `${10 + (85 * (m.done ?? 0)) / m.total}%`;
      } else if (m.stage === "scoring") {
        $("busy-text").textContent = "Counting ghosts…";
        $("busy-bar").style.width = "97%";
      }
    } else if (m.type === "result") render(m.stats);
    else if (m.type === "error") fail(m.message);
  };
  worker.postMessage(
    { type: "analyze", files, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, enrichUrl: ENRICH_URL },
    files.map((f) => f.data),
  );
}

const drop = $("drop"), input = $<HTMLInputElement>("file");
drop.addEventListener("click", () => input.click());
drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") input.click(); });
input.addEventListener("change", () => input.files && analyze(input.files));
for (const t of ["dragenter", "dragover"]) drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); });
for (const t of ["dragleave", "drop"]) drop.addEventListener(t, () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); if (e.dataTransfer?.files) analyze(e.dataTransfer.files); });

document.querySelectorAll<HTMLButtonElement>("[data-remind]").forEach((b) =>
  b.addEventListener("click", () => download(reminderIcs(+b.dataset.remind!, location.href), "spotify-data-reminder.ics")));

$("year").addEventListener("change", (e) => {
  worker?.postMessage({ type: "year", year: +(e.target as HTMLSelectElement).value });
});
$("save").addEventListener("click", async () => stats && download(await summaryPng(stats), `ghostwrapped-${stats.year}.png`));
$("restart").addEventListener("click", () => { worker?.terminate(); worker = null; input.value = ""; show("landing"); });
