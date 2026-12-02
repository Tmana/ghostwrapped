/// <reference lib="webworker" />
import { Analysis, analyzePaste } from "./pipeline";

let analysis: Analysis | null = null;
let currentYear: number | null = null;

/** Post interim results at most every ~1.2 s so the page can re-render while lookups continue. */
function throttled(post: (stats: unknown) => void, ms = 1200) {
  let last = 0;
  return (stats: unknown) => {
    const now = Date.now();
    if (now - last >= ms) { last = now; post(stats); }
  };
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data;
  try {
    if (msg.type === "analyze") {
      const post = (p: object) => self.postMessage({ type: "progress", ...p });
      post({ stage: "reading" });
      const bundle = (await import("./generated/detection.json")).default as any;
      analysis = new Analysis(msg.tz);
      await analysis.load(msg.files, bundle);
      currentYear = null;
      const partial = throttled((stats) => self.postMessage({ type: "result", stats }));
      await analysis.enrich(msg.enrichUrl, post, partial, () => currentYear);
      post({ stage: "scoring" });
      self.postMessage({ type: "result", stats: analysis.stats(currentYear) });
    } else if (msg.type === "paste") {
      const post = (p: object) => self.postMessage({ type: "progress", ...p });
      const bundle = (await import("./generated/detection.json")).default as any;
      const partial = throttled((stats) => self.postMessage({ type: "result", stats }));
      self.postMessage({ type: "result", stats: await analyzePaste(msg.parsed, msg.kind, bundle, msg.enrichUrl, post, partial) });
    } else if (msg.type === "year" && analysis) {
      currentYear = msg.year;
      self.postMessage({ type: "result", stats: analysis.stats(msg.year) });
    }
  } catch (e) {
    self.postMessage({ type: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
