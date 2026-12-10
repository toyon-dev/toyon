import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { binFiles, fallbackPath, writeBin } from "./bin.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "toyon-bin-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** what a shell with this PATH answers, as a command Toyon starts would see it */
function sh(path: string, script: string): string {
  const r = Bun.spawnSync(["/bin/sh", "-c", script], { env: { PATH: path } });
  return `${r.stdout.toString()}${r.stderr.toString()}`.trim();
}

describe("fallbackPath", () => {
  test("the folder goes last, so what was there is found first", () => {
    expect(fallbackPath("/usr/bin:/bin", "/home/.toyon/bin")).toBe("/usr/bin:/bin:/home/.toyon/bin");
  });

  test("once: a daemon restarted under its own PATH does not grow it, and the folder still ends up last", () => {
    expect(fallbackPath("/usr/bin:/t/bin:/bin", "/t/bin")).toBe("/usr/bin:/bin:/t/bin");
    expect(fallbackPath(fallbackPath("/usr/bin", "/t/bin"), "/t/bin")).toBe("/usr/bin:/t/bin");
  });

  test("alone when there is no PATH to add to", () => {
    expect(fallbackPath(undefined, "/t/bin")).toBe("/t/bin");
    expect(fallbackPath("", "/t/bin")).toBe("/t/bin");
  });
});

describe("writeBin", () => {
  test("bun and bunx hand over to the daemon's own bun, whatever its path holds", () => {
    expect(binFiles("/opt/bun/bin/bun")).toEqual({
      bun: `#!/bin/sh\nexec '/opt/bun/bin/bun' "$@"\n`,
      bunx: `#!/bin/sh\nexec '/opt/bun/bin/bun' x "$@"\n`,
    });
    expect(binFiles("/Users/o'neil/my bun/bun").bun).toBe(`#!/bin/sh\nexec '/Users/o'\\''neil/my bun/bun' "$@"\n`);
  });

  test("both are written to be run, and left alone when nothing changed", () => {
    const dir = join(home, "bin");
    expect(writeBin({ dir, bun: process.execPath })).toBe(true);
    for (const name of ["bun", "bunx"]) expect(statSync(join(dir, name)).mode & 0o777).toBe(0o755);
    const before = statSync(join(dir, "bun")).mtimeMs;
    Bun.sleepSync(20);
    writeBin({ dir, bun: process.execPath });
    expect(statSync(join(dir, "bun")).mtimeMs).toBe(before);
    // the bun moved: an update, or an npx cache rebuilt
    writeBin({ dir, bun: "/elsewhere/bun" });
    expect(readFileSync(join(dir, "bunx"), "utf8")).toBe(`#!/bin/sh\nexec '/elsewhere/bun' x "$@"\n`);
  });

  test("a home that cannot be written costs the fallback and nothing else", () => {
    writeFileSync(join(home, "bin"), "a file where the folder would go");
    expect(writeBin({ dir: join(home, "bin"), bun: process.execPath })).toBe(false);
  });

  test("a command with no bun on its PATH gets the daemon's, through a path with a space and a quote in it", () => {
    // the daemon's bun, reached the awkward way a real one can be
    const odd = join(home, "o'neil's bun");
    mkdirSync(odd);
    symlinkSync(process.execPath, join(odd, "bun"));
    const dir = join(home, "bin");
    writeBin({ dir, bun: join(odd, "bun") });
    const path = fallbackPath("/usr/bin:/bin", dir);
    expect(sh(path, "command -v bun")).toBe(join(dir, "bun"));
    expect(sh(path, "bun --version")).toBe(Bun.version);
    expect(sh(path, "bunx --version")).toBe(Bun.version);
    expect(sh(path, 'bun -e "console.log(process.argv.slice(-2).join(\\"|\\"))" "a b" c')).toBe("a b|c");
  });

  test("a bun the person installed comes first and is the one used", () => {
    const theirs = join(home, "theirs");
    mkdirSync(theirs);
    writeFileSync(join(theirs, "bun"), "#!/bin/sh\necho their own bun\n", { mode: 0o755 });
    const dir = join(home, "bin");
    writeBin({ dir, bun: process.execPath });
    expect(sh(fallbackPath(`${theirs}:/usr/bin:/bin`, dir), "bun --version")).toBe("their own bun");
  });
});
