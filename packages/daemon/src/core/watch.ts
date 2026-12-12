// Every file watch the daemon holds, kept on a thread of its own. On a Mac, Bun runs all of a
// process's watchers through one FSEvents stream and rebuilds it on every start and every close,
// holding a lock the next start or close has to take. The rebuild is two calls into fseventsd,
// and a busy fseventsd answers them in seconds. A watch started or closed on the main thread
// while a rebuild is out waits on that lock, and the daemon answers nobody until it returns.
// Here only the worker waits: the main thread posts what it wants and hears events back.

import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { log } from "./log.ts";

export type ToWatcher = { t: "watch"; id: number; path: string; recursive: boolean } | { t: "close"; id: number };

export type FromWatcher =
  | { t: "events"; id: number; names: (string | null)[] }
  | { t: "error"; id: number; message: string; starting: boolean };

export interface WatchFailure {
  message: string;
  /** the watch never started (a path that is not there, most often) and nothing is held for it;
   * false for a running watch that reported an error, which stays until it is closed */
  starting: boolean;
}

export interface Watching {
  close(): void;
}

export interface WatchOptions {
  recursive?: boolean;
  onError?: (e: WatchFailure) => void;
}

/** what a watch reports: the changed entry's path under the watched one, null when the platform
 * names none */
export type WatchListener = (filename: string | null) => void;

interface Held {
  path: string;
  recursive: boolean;
  listener: WatchListener;
  onError?: (e: WatchFailure) => void;
}

/** how long a watcher thread that died is left before its watches are started on a new one: a
 * thread that cannot start at all must not be respawned in a loop */
const RESPAWN_MS = 1_000;

let entry = join(import.meta.dir, "watchWorker.ts");
let worker: Worker | null = null;
let respawn: ReturnType<typeof setTimeout> | null = null;
let nextId = 1;
const held = new Map<number, Held>();

/** where the worker's entry is in the layout the daemon runs from (core/assets.ts); the source
 * tree's is the default, which is what a test runs against */
export function setWatchWorker(path: string): void {
  entry = path;
}

function hear(m: FromWatcher): void {
  const h = held.get(m.id);
  // closed while the frame was on its way: a closed watch reports nothing
  if (!h) return;
  if (m.t === "events") {
    for (const name of m.names) h.listener(name);
    return;
  }
  if (m.starting) held.delete(m.id);
  h.onError?.({ message: m.message, starting: m.starting });
}

function start(): Worker {
  const w = new Worker(entry);
  // the watches are the daemon's to keep; the thread alone is no reason to stay up
  w.unref();
  w.on("message", (m: FromWatcher) => hear(m));
  w.on("error", (e) => log.warn("watch", "the watcher thread failed", e));
  w.on("exit", () => {
    if (worker !== w) return;
    worker = null;
    if (held.size === 0 || respawn) return;
    // every watch went with the thread, and a daemon that hears no edits shows stale numbers
    // until something else makes it read
    log.warn("watch", `the watcher thread stopped with ${held.size} watches out; starting them again`);
    respawn = setTimeout(() => {
      respawn = null;
      for (const [id, h] of held) post({ t: "watch", id, path: h.path, recursive: h.recursive });
    }, RESPAWN_MS);
    respawn.unref?.();
  });
  return w;
}

function post(m: ToWatcher): void {
  worker ??= start();
  worker.postMessage(m);
}

/** Watch a file or a directory, as `fs.watch` does, without the main thread ever waiting on the
 * platform. The watch starts a moment after this returns, so a failure to start arrives through
 * `onError` and is never thrown. Nothing is reported after `close`. */
export function watchPath(path: string, listener: WatchListener, opts: WatchOptions = {}): Watching {
  const id = nextId++;
  const recursive = opts.recursive ?? false;
  held.set(id, { path, recursive, listener, onError: opts.onError });
  // while a dead thread's watches wait to be started again, this one waits with them
  if (!respawn) post({ t: "watch", id, path, recursive });
  return {
    close() {
      if (!held.delete(id)) return;
      if (worker) post({ t: "close", id });
    },
  };
}
