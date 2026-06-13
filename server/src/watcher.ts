import chokidar, { type FSWatcher } from "chokidar";
import type { SessionIndex } from "./indexer.js";

/** Debounce window for both watchers' per-file callbacks. Transcript reads are
 *  cheap incremental tails, so keep this snappy. */
const TRANSCRIPT_DEBOUNCE_MS = 250;
/** Store add/change events route to applyStoreFileChange (a single-file
 *  incremental read); only unlink triggers a full rescan. Debounce both longer
 *  than transcripts to amortize bursts during an active Cowork session. */
const STORE_DEBOUNCE_MS = 1000;
/** projectsRoot layout is <projectsRoot>/<encoded-cwd>/<sessionId>.jsonl, so a
 *  transcript sits one directory below the root. depth:1 watches exactly that
 *  level and ignores the session resource subfolders (subagents/, tool-results/)
 *  that scan() also skips. */
const PROJECTS_WATCH_DEPTH = 1;
/** storeRoot layout is <storeRoot>/<org>/<user>/local_*.json — the file is two
 *  directories below the root, so depth:2 reaches it with no extra slack. */
const STORE_WATCH_DEPTH = 2;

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
  const onTranscript = makeDebouncer((p) => index.applyTranscriptChange(p), TRANSCRIPT_DEBOUNCE_MS);
  const onStoreFile = makeDebouncer((p) => index.applyStoreFileChange(p), STORE_DEBOUNCE_MS);
  // applyStoreChange takes no key; the debouncer's key ("store") is only its
  // bucket. Name the param to make the deliberate discard visible.
  const onStoreRescan = makeDebouncer((_key) => index.applyStoreChange(), STORE_DEBOUNCE_MS);
  const onTranscriptRemove = (p: string) => index.removeTranscript(p);

  const tw = chokidar
    .watch(projectsRoot, { ignoreInitial: true, depth: PROJECTS_WATCH_DEPTH })
    .on("add", (p) => p.endsWith(".jsonl") && onTranscript(p))
    .on("change", (p) => p.endsWith(".jsonl") && onTranscript(p))
    .on("unlink", (p) => p.endsWith(".jsonl") && onTranscriptRemove(p))
    .on("error", (err) => console.error("[hub] transcript watcher error:", err));

  const sw = chokidar
    .watch(storeRoot, { ignoreInitial: true, depth: STORE_WATCH_DEPTH })
    .on("add", (p) => p.endsWith(".json") && onStoreFile(p))
    .on("change", (p) => p.endsWith(".json") && onStoreFile(p))
    .on("unlink", () => onStoreRescan("store")) // deleted file: simplest to rescan
    .on("error", (err) => console.error("[hub] store watcher error:", err));

  return [tw, sw];
}
