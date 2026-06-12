import chokidar, { type FSWatcher } from "chokidar";
import type { SessionIndex } from "./indexer.js";

export function makeDebouncer(
  fn: (key: string) => void,
  ms: number,
): (key: string) => void {
  const timers = new Map<string, NodeJS.Timeout>();
  return (key: string) => {
    const existing = timers.get(key);
    if (existing) clearTimeout(existing);
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        fn(key);
      }, ms),
    );
  };
}

export function startWatchers(
  index: SessionIndex,
  storeRoot: string,
  projectsRoot: string,
): FSWatcher[] {
  const onTranscript = makeDebouncer((p) => index.applyTranscriptChange(p), 250);
  const onStore = makeDebouncer(() => index.applyStoreChange(), 250);

  const tw = chokidar
    .watch(projectsRoot, { ignoreInitial: true, depth: 2 })
    .on("add", (p) => p.endsWith(".jsonl") && onTranscript(p))
    .on("change", (p) => p.endsWith(".jsonl") && onTranscript(p))
    .on("error", (err) => console.error("[hub] transcript watcher error:", err));

  const sw = chokidar
    .watch(storeRoot, { ignoreInitial: true, depth: 3 })
    .on("add", () => onStore("store"))
    .on("change", () => onStore("store"))
    .on("unlink", () => onStore("store"))
    .on("error", (err) => console.error("[hub] store watcher error:", err));

  return [tw, sw];
}
