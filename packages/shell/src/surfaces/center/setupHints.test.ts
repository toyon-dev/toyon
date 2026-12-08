import { describe, expect, test } from "bun:test";
import { entryParts, runEntries, startLine, tierHint } from "./setupHints.ts";

describe("a save writes back what the pane does not edit", () => {
  test("a terminal command keeps its view and its rerun through the form", () => {
    const file = {
      web: "vite --port $PORT",
      cli: { cmd: "cargo run -- demo.txt", view: "terminal" as const, rerun: false },
      api: { cmd: "node server.js", from: "copy" as const, setup: ["npm ci"] },
    };
    const rows = Object.entries(file).map(([name, entry]) => ({ name, ...entryParts(entry) }));
    expect(rows[1]).toEqual({
      name: "cli",
      cmd: "cargo run -- demo.txt",
      from: "auto",
      rest: { view: "terminal", rerun: false },
    });
    expect(runEntries(rows)).toEqual(file);
  });

  test("an entry the long form adds nothing to stays the command alone, and an empty row is dropped", () => {
    const rows = [
      { name: " web ", cmd: " vite ", from: "auto" as const, rest: {} },
      { name: "", cmd: "x", from: "auto" as const, rest: {} },
      { name: "job", cmd: "", from: "auto" as const, rest: {} },
    ];
    expect(runEntries(rows)).toEqual({ web: "vite" });
  });

  test("the first row is the page, which no `from` applies to", () => {
    const rows = [
      { name: "web", cmd: "vite", from: "copy" as const, rest: {} },
      { name: "api", cmd: "node api.js", from: "trunk" as const, rest: {} },
    ];
    expect(runEntries(rows)).toEqual({ web: "vite", api: { cmd: "node api.js", from: "trunk" } });
  });
});

describe("tierHint", () => {
  const repo = {
    config: {
      run: {
        web: "vite",
        api: { cmd: "node server/index.js" },
        cron: "node cron.js",
        db: { cmd: "d", from: "trunk" as const },
      },
    },
    tier: { api: { paths: ["server/**"] }, db: { paths: [] } },
  };
  test("says what the saved file comes to, and nothing for a row the file does not have yet", () => {
    expect(tierHint("api", "node server/index.js", "auto", repo)).toBe(
      "main runs it; a worktree that changes server/** runs its own",
    );
    expect(tierHint("db", "d", "trunk", repo)).toBe("main runs it for every worktree; no change here flips it");
    expect(tierHint("cron", "node cron.js", "auto", repo)).toBe(
      "every worktree runs its own: the command names nothing Toyon can watch",
    );
    // the chip moved to always before the save: what saving it comes to
    expect(tierHint("cron", "node cron.js", "trunk", repo)).toBe(
      "main runs it for every worktree; no change here flips it",
    );
    // the chip says it
    expect(tierHint("api", "node server/index.js", "copy", repo)).toBeNull();
    // edited or new: no tier to read yet
    expect(tierHint("api", "node server/other.js", "auto", repo)).toBeNull();
    expect(tierHint("worker", "node worker.js", "auto", repo)).toBeNull();
  });
});

describe("startLine", () => {
  const said = (install: string[], rows: Array<{ name: string; cmd: string }>) =>
    startLine(install, rows)
      .map((p) => `${p.join}${p.cmd}`)
      .join("");

  test("the install lines run in turn, then the servers start together", () => {
    expect(said(["bun install"], [{ name: "web", cmd: "bun run dev" }])).toBe("bun install, then bun run dev");
    expect(
      said(
        ["bun install", "cp $TOYON_ROOT/dev.db ."],
        [
          { name: "web", cmd: "bun run dev" },
          { name: "api", cmd: "bun run dev:api" },
        ],
      ),
    ).toBe("bun install, then cp $TOYON_ROOT/dev.db ., then bun run dev and bun run dev:api");
  });

  test("a start with nothing to install leads the line, and a row a save drops is not named", () => {
    expect(
      said(
        [],
        [
          { name: "app", cmd: " ./start.sh " },
          { name: "", cmd: "x" },
          { name: "job", cmd: "" },
        ],
      ),
    ).toBe("./start.sh");
    expect(startLine([], [{ name: "web", cmd: "" }])).toEqual([]);
  });
});
