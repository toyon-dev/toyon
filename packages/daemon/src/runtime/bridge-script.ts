import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/** how many framing origins one daemon will remember; a browser can only teach it the handful of
 * ports its shells are served from, so anything past this is noise */
const LEARNED_MAX = 8;

/** Serves the built bridge bundle to preview proxies, with the shell's allowed origins prepended
 * so the bridge can refuse every other sender (see bridge.ts). */
export class BridgeScript {
  private cache: string | null = null;
  private stamp = "";
  private origins: string[] = [];
  private learned = new Set<string>();
  private shotCache: string | null = null;
  private shotStamp = "";

  constructor(private path: string) {}

  /** origins the shell can be served from (empty = unknown: bridge falls back to open) */
  setShellOrigins(origins: string[]) {
    this.origins = origins;
    this.cache = null;
  }

  /** every origin a shell is at, as the bridge is told: the ones set, and the ones learned */
  shellOrigins(): string[] {
    return [...this.origins, ...this.learned];
  }

  /** the origins shells have actually come from, apart from the ones set */
  learnedOrigins(): string[] {
    return [...this.learned];
  }

  /** An origin a shell actually reached us from, taken off an authenticated /ws handshake. The
   * daemon can work out the origins it serves itself, but not one it is framed at: a shell running
   * as someone else's preview (toyon inside toyon) arrives through that proxy's port, and the
   * bridge in its own previews has to accept it or picking from the inner shell goes nowhere. */
  learnShellOrigin(origin: string | null | undefined) {
    if (!origin || this.learned.has(origin) || this.origins.includes(origin)) return;
    if (!servedLocally(origin)) return;
    // oldest out: a long-lived daemon shouldn't accumulate ports from worktrees that are gone
    if (this.learned.size >= LEARNED_MAX) {
      const oldest = this.learned.values().next().value;
      if (oldest) this.learned.delete(oldest);
    }
    this.learned.add(origin);
    this.cache = null;
  }

  /** The renderer a preview draws its own picture with (bridge/src/shot.ts), built beside the
   * bridge and fetched by it on demand; null where it was not built. Re-read when the file
   * changes, for the reason `get` is. */
  shot(): string | null {
    const path = join(dirname(this.path), "shot.js");
    if (!existsSync(path)) return null;
    const s = statSync(path);
    const stamp = `${s.mtimeMs}:${s.size}`;
    if (this.shotCache === null || stamp !== this.shotStamp) {
      this.shotStamp = stamp;
      this.shotCache = readFileSync(path, "utf8");
    }
    return this.shotCache;
  }

  get(): string {
    if (!existsSync(this.path)) return "// toyon bridge not built";
    // `bun run build` rewrites the bundle under a daemon that has been up for hours, and --watch
    // doesn't see it (it's read, not imported): without this a rebuilt bridge never reaches a
    // preview, and a reload looks like the change didn't work
    const s = statSync(this.path);
    const stamp = `${s.mtimeMs}:${s.size}`;
    if (this.cache && stamp === this.stamp) return this.cache;
    this.stamp = stamp;
    this.cache = `window.__toyonShellOrigins=${JSON.stringify(this.shellOrigins())};\n${readFileSync(this.path, "utf8")}`;
    return this.cache;
  }
}

/** Only a loopback origin is learned: the public name, the one other origin a shell is served from,
 * is set up front with the rest (index.ts), so nothing a handshake says can widen the list. */
function servedLocally(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const h = url.hostname;
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]" || h.endsWith(".localhost");
}
