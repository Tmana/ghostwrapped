/// <reference lib="webworker" />
import { Analysis, analyzePaste } from "./pipeline";

let analysis: Analysis | null = null;

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data;
  try {
    if (msg.type === "analyze") {
      const post = (p: object) => self.postMessage({ type: "progress", ...p });
      post({ stage: "reading" });
      const bundle = (await import("./generated/detection.json")).default as any;
      analysis = new Analysis(msg.tz);
      await analysis.load(msg.files, bundle);
      await analysis.enrich(msg.enrichUrl, post);
      post({ stage: "scoring" });
      self.postMessage({ type: "result", stats: analysis.stats(null) });
    } else if (msg.type === "paste") {
      const post = (p: object) => self.postMessage({ type: "progress", ...p });
      const bundle = (await import("./generated/detection.json")).default as any;
      self.postMessage({ type: "result", stats: await analyzePaste(msg.parsed, msg.kind, bundle, msg.enrichUrl, post) });
    } else if (msg.type === "year" && analysis) {
      self.postMessage({ type: "result", stats: analysis.stats(msg.year) });
    }
  } catch (e) {
    self.postMessage({ type: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
