// The thread core/watch.ts keeps the daemon's file watches on. It starts and closes them as it is
// told and posts what they report; a start or a close that waits on the platform waits here.
// Bundled as an entry of its own (scripts/pack.ts), so it imports nothing but types.

import { type FSWatcher, watch } from "node:fs";
import { parentPort } from "node:worker_threads";
import type { FromWatcher, ToWatcher } from "./watch.ts";

/** events are posted in batches this far apart, each name once: an install or a build reports
 * thousands of entries in a burst, and every reader of a watch debounces by far more than this */
const FLUSH_MS = 20;

const watchers = new Map<number, FSWatcher>();
const pending = new Map<number, Set<string | null>>();
let timer: ReturnType<typeof setTimeout> | null = null;

const post = (m: FromWatcher) => parentPort?.postMessage(m);

const flush = () => {
  timer = null;
  for (const [id, names] of pending) post({ t: "events", id, names: [...names] });
  pending.clear();
};

const note = (id: number, name: string | null) => {
  let names = pending.get(id);
  if (!names) {
    names = new Set();
    pending.set(id, names);
  }
  names.add(name);
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
};

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

parentPort?.on("message", (m: ToWatcher) => {
  if (m.t === "close") {
    watchers.get(m.id)?.close();
    watchers.delete(m.id);
    pending.delete(m.id);
    return;
  }
  try {
    const w = watch(m.path, { recursive: m.recursive }, (_event, filename) =>
      note(m.id, filename === null ? null : String(filename)),
    );
    w.on("error", (err) => post({ t: "error", id: m.id, message: text(err), starting: false }));
    watchers.set(m.id, w);
  } catch (err) {
    post({ t: "error", id: m.id, message: text(err), starting: true });
  }
});
