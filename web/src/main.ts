import { renderPlaylist, renderStory } from "./cards";
import { mountExplore } from "./explore";
import { mountTimeline } from "./story";
import { INTRO } from "./timeline";
import { parsePaste, type ParsedPaste } from "./paste";
import { PASTE_SAMPLE } from "./pipeline";
import { googleCalendarUrl, reminderIcs } from "./ics";
import { VERDICT_MAX } from "./paste-stats";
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
  const sel = $<HTMLSelectElement>("year");
  if (s.mode === "paste") {
    $("cards").innerHTML = renderPlaylist(s);
    sel.hidden = true;
  } else {
    $("cards").innerHTML = renderStory(s);
    sel.hidden = false;
    sel.innerHTML = (s.years as number[]).map((y) => `<option value="${y}" ${y === s.year ? "selected" : ""}>${y}</option>`).join("");
  }
  const r = s.refining;
  $("refining").hidden = !r;
  if (r) {
    $("refining-text").textContent =
      `Checking labels and catalog data: ${r.done.toLocaleString()} of ${r.total.toLocaleString()} songs. The numbers will update as we go.`;
    $("refining-bar").style.width = `${r.total ? (100 * r.done) / r.total : 0}%`;
  }
  if (story.hidden) show("story"); // interim updates keep the reader's scroll position
}

function startWorker(firstText: string): Worker {
  $("err").hidden = true;
  show("busy");
  $("busy-text").textContent = firstText;
  $("busy-bar").style.width = "5%";
  worker?.terminate();
  worker = new Worker();
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === "progress") {
      if (m.note) $("busy-text").textContent = m.note;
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
  return worker;
}

async function analyze(fileList: FileList | File[]) {
  const files = await Promise.all([...fileList].map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
  if (!files.length) return;
  startWorker("Reading your export…").postMessage(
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

// ---- reminders ----
const appUrl = location.origin + location.pathname;
const remindDays = () => +(document.querySelector<HTMLInputElement>('input[name="remind-days"]:checked')?.value ?? 6);
const syncReminder = () => { $<HTMLAnchorElement>("remind-google").href = googleCalendarUrl(remindDays(), appUrl); };
document.querySelectorAll('input[name="remind-days"]').forEach((r) => r.addEventListener("change", syncReminder));
syncReminder();
$("remind-ics").addEventListener("click", () => download(reminderIcs(remindDays(), appUrl), "spotify-data-reminder.ics"));

// ---- paste a playlist ----
const pasteBox = $<HTMLTextAreaElement>("paste"), pasteInfo = $("paste-info"), pasteGo = $<HTMLButtonElement>("paste-go");
let pastedHtml = "";
let parsed: ParsedPaste | null = null;

function updatePaste() {
  parsed = parsePaste(pasteBox.value, pastedHtml);
  const n = parsed.tracks.length;
  const notes: string[] = [];
  if (n) {
    const artists = parsed.tracks.filter((t) => t.kind === "artist").length, songs = n - artists;
    const parts = [songs && `${songs.toLocaleString()} song${songs === 1 ? "" : "s"}`, artists && `${artists} artist${artists === 1 ? "" : "s"}`].filter(Boolean);
    notes.push(`${parts.join(" and ")} to check${parsed.duplicates ? ` (${parsed.duplicates} duplicates skipped)` : ""}.`);
  }
  if (n > PASTE_SAMPLE) notes.push(`We'll check a random ${PASTE_SAMPLE.toLocaleString()} of them and estimate the rest.`);
  const lists = parsed.containers.filter((c) => c.kind === "playlist" || c.kind === "album").length;
  if (lists) notes.push(`${lists} ${lists === 1 ? "playlist/album link" : "playlist/album links"}: we'll read the first 100 songs of each (public lists only).`);
  if (parsed.containers.some((c) => c.kind === "collection"))
    notes.push("Liked Songs can't be opened from a link. Open Liked Songs in the desktop app, select all the songs and copy those instead.");
  else if (!n && pasteBox.value.trim()) notes.push("Nothing to check in that text yet.");
  pasteInfo.textContent = notes.join(" ");
  pasteGo.disabled = !n && !lists;
  $("kind-field").hidden = n + lists * 100 <= VERDICT_MAX;
}
pasteBox.addEventListener("paste", (e) => { pastedHtml = e.clipboardData?.getData("text/html") ?? ""; });
pasteBox.addEventListener("input", () => { if (!pasteBox.value.trim()) pastedHtml = ""; updatePaste(); });
pasteGo.addEventListener("click", () => {
  if (!parsed?.tracks.length && !parsed?.containers.length) return;
  startWorker("Checking your songs…").postMessage({
    type: "paste", parsed, kind: $("kind-field").hidden ? "other" : $<HTMLSelectElement>("kind").value, enrichUrl: ENRICH_URL,
  });
});

$("year").addEventListener("change", (e) => {
  worker?.postMessage({ type: "year", year: +(e.target as HTMLSelectElement).value });
});
$("save").addEventListener("click", async () => stats && download(await summaryPng(stats), `ghostwrapped-${stats.mode === "paste" ? stats.kind : stats.year}.png`));
$("restart").addEventListener("click", () => { worker?.terminate(); worker = null; input.value = ""; show("landing"); });

$("story-intro").innerHTML = INTRO;
mountTimeline($("story-section"));
mountExplore($("explore-section"), `${import.meta.env.BASE_URL}explore.json`);
