// A bun for the commands Toyon starts, on a machine that has none of its own. Toyon runs on a bun
// it carries (the npm package brings one), and that bun is on nobody's PATH: started through npx
// there may be no `bun` to find at all. A settings file that runs a preview adapter says
// `bunx <package>`, and so would a person or an agent trying the same line by hand, so the
// daemon's own bun is put where they can all reach it: two scripts in the daemon's home, and
// that folder last on the PATH the daemon hands its children. Last, so a bun the person
// installed is the one their commands get, and nothing changes on a machine that has one.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { log } from "./log.ts";

/** `path` with `dir` after everything on it, once: what is already there keeps its place */
export function fallbackPath(path: string | undefined, dir: string): string {
  const parts = (path ?? "").split(delimiter).filter((p) => p !== "" && p !== dir);
  return [...parts, dir].join(delimiter);
}

/** a path as one word of a shell script, whatever is in it */
const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

/** the scripts and what each hands over to: `bunx` is `bun x`, as bun's own install links it */
export function binFiles(bun: string): Record<string, string> {
  const script = (args: string) => `#!/bin/sh\nexec ${quoted(bun)}${args} "$@"\n`;
  return { bun: script(""), bunx: script(" x") };
}

/** Write the scripts into `dir`, each only when its text differs: the bun moves with an update,
 * or with an npx cache that was rebuilt. True when they are there to be used. A home that cannot
 * be written costs the fallback and nothing else, so it is logged and the daemon goes on. */
export function writeBin(o: { dir: string; bun: string }): boolean {
  try {
    mkdirSync(o.dir, { recursive: true });
    for (const [name, text] of Object.entries(binFiles(o.bun))) {
      const file = join(o.dir, name);
      let was: string | null = null;
      try {
        was = readFileSync(file, "utf8");
      } catch {
        // not written yet
      }
      if (was !== text) writeFileSync(file, text);
      chmodSync(file, 0o755);
    }
    return true;
  } catch (e) {
    log.warn("daemon", "could not write the fallback bun; commands see only the bun on PATH", e);
    return false;
  }
}
