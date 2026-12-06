import { describe, expect, test } from "bun:test";
import { MANAGED_NONE, type OwnedWorktree, type RepoInfo, type Theme } from "@toyon/shared";
import { defaultLayout } from "../../state/store.ts";
import { buildCommands, type Command, type CommandState, commandHits, filterCommands } from "./commands.ts";

describe("buildCommands", () => {
  const repo = {
    id: "r",
    path: "/r",
    name: "r",
    defaultBranch: "main",
    config: { run: { web: "vite" } },
    configFile: ".toyon/settings.json",
    needsSetup: false,
  } as RepoInfo;
  const wt = {
    id: "w1",
    repoId: "r",
    name: "feature",
    branch: "feature",
    path: "/r/wt/feature",
    worktree: {
      id: "w1",
      repoId: "r",
      title: "feature",
      branch: "toyon/feature",
      path: "/r/wt/feature",
      kind: "worktree",
      proxyPort: 1,
      createdAt: 0,
    },
    procs: [],
    agent: "idle",
    dirty: 0,
    ahead: 0,
    behind: 0,
  } as unknown as OwnedWorktree;
  const state = {
    picking: null,
    layout: { ...defaultLayout, changes: true },
    chatSide: "left",
    blackGround: false,
    railOpen: true,
    themePrefs: { mode: "system", dark: "t", light: "t" },
    themes: [{ id: "t", name: "Night", kind: "dark" } as Theme],
    systemDark: true,
    rows: [wt],
    visible: [wt],
    activeId: "w1",
    activeRepoId: "r",
    repos: [repo],
    agents: [],
    defaultAgent: "claude",
    shipping: {},
    remote: null,
    managed: MANAGED_NONE,
    frame: "desk",
    knocks: [],
    tailscale: { state: "not-installed", name: null, line: "" },
    hostname: "localhost",
  } as unknown as CommandState;

  // the rows are keyed by id, so an id twice leaves a stale row behind when the list changes
  test("gives every command its own id, the worktree's scoped under it", () => {
    const ids = buildCommands(state, () => {}, null, wt, repo).map((c) => c.id);
    expect(ids).toContain("terminal");
    expect(ids).toContain("wt:copy-branch");
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });
  test("a project with nothing to run offers none of a page's verbs, and no chat panel to toggle", () => {
    const pageVerbs = ["pick", "inspect", "mark", "widths", "reload", "chat", "design", "zen"];
    const web = buildCommands(state, () => {}, null, wt, repo).map((c) => c.id);
    for (const id of pageVerbs) expect(web).toContain(id);
    const bare = { ...repo, config: { run: {} } } as RepoInfo;
    const ids = buildCommands({ ...state, repos: [bare] }, () => {}, null, wt, bare).map((c) => c.id);
    for (const id of pageVerbs) expect(ids).not.toContain(id);
    expect(ids).toContain("terminal");
  });
  test("a command in a terminal has no page verbs, keeps the chat panel, and is rerun by the reload key", () => {
    const cliRepo = { ...repo, config: { run: { cli: { cmd: "cargo run", view: "terminal" } } } } as RepoInfo;
    const row = {
      ...wt,
      preview: { proc: "cli", view: "terminal" },
      procs: [
        { name: "cli", command: "cargo run", port: 1, status: "stopped", exitCode: 1, view: "terminal" },
        { name: "api", command: "bun api.ts", port: 2, status: "running" },
      ],
    } as unknown as OwnedWorktree;
    const sent: unknown[] = [];
    const sock = { send: (m: unknown) => sent.push(m), urls: { host: "localhost" } } as never;
    const cmds = buildCommands(
      { ...state, repos: [cliRepo], rows: [row], visible: [row] },
      () => {},
      sock,
      row,
      cliRepo,
    );
    const ids = cmds.map((c) => c.id);
    for (const id of ["pick", "inspect", "mark", "widths", "reload", "design", "zen"]) expect(ids).not.toContain(id);
    expect(ids).toContain("chat");
    const rerun = cmds.find((c) => c.id === "restart:cli");
    expect(rerun).toMatchObject({ label: "rerun cli", hint: "⌘R" });
    rerun?.run();
    expect(sent).toEqual([{ t: "term-restart", worktreeId: "w1", stream: "cli" }]);
    // a server beside it is restarted, with its port
    expect(cmds.find((c) => c.id === "restart:api")).toMatchObject({ label: "restart api", hint: "running on :2" });
  });
  test("the picture's row arms the mark, calls it off once it is up, and names the key only where there is one", () => {
    const row = (s: typeof state, into: unknown[] = []) =>
      buildCommands(s, (a) => into.push(a), null, wt, repo).find((c) => c.id === "mark");
    const actions: unknown[] = [];
    expect(row(state)).toMatchObject({ label: "attach a picture of the page", hint: "⌥" });
    row(state, actions)?.run();
    expect(actions).toEqual([{ a: "set-marking", v: "armed" }]);
    expect(row({ ...state, marking: "armed" })?.label).toBe("cancel the picture");
    expect(row({ ...state, frame: "phone" })?.hint).toBeUndefined();
  });
  test("the devices card is a row everywhere, and counts the devices asking to be let in", () => {
    const ids = (s: typeof state) => buildCommands(s, () => {}, null, wt, repo).map((c) => c.id);
    expect(ids(state)).toContain("devices");
    expect(ids({ ...state, frame: "phone" })).toContain("devices");
    const actions: unknown[] = [];
    const row = buildCommands(state, (a) => actions.push(a), null, wt, repo).find((c) => c.id === "devices");
    expect(row?.label).toBe("your devices");
    row?.run();
    expect(actions).toEqual([{ a: "open", overlay: { kind: "devices" } }]);
    const knocks = [{ id: "k1", word: "amber fox", from: null, since: 0 }];
    const asked = buildCommands({ ...state, knocks, frame: "phone" }, () => {}, null, wt, repo).find(
      (c) => c.id === "devices",
    );
    expect(asked?.label).toBe("let a device in (1)");
  });
  test("the handoff is on the palette with one project open: a new worktree here is always a target", () => {
    const ids = (s: CommandState) => buildCommands(s, () => {}, null, wt, repo).map((c) => c.id);
    expect(ids(state)).toContain("wt:handoff");
  });
  test("a guest's switch row names its project, since the rail's mark does", () => {
    const other = { ...repo, id: "r2", name: "acp", path: "/acp" } as RepoInfo;
    const guest = {
      ...wt,
      id: "g",
      repoId: "r2",
      name: "bump the pin",
      worktree: {
        ...wt.worktree,
        id: "g",
        repoId: "r2",
        title: "bump the pin",
        from: { kind: "worktree", ref: "toyon/feature", origin: { id: "w1", repoId: "r" } },
      },
    } as unknown as OwnedWorktree;
    const s = { ...state, repos: [repo, other], rows: [wt, guest], visible: [wt, guest] };
    const labels = buildCommands(s, () => {}, null, wt, repo).map((c) => c.label);
    expect(labels).toContain("switch to bump the pin in acp");
    // the same row on its own project's rail is a plain switch
    const own = { ...s, activeId: "g", activeRepoId: "r2", visible: [guest] };
    expect(buildCommands(own, () => {}, null, wt, repo).map((c) => c.label)).toContain("switch to bump the pin");
  });
  // the settings menu shows the theme rows as a group under a rule; the palette has no rules, so
  // the group is a word in front of each, and typing that word lists them all
  test("lists the whole theme cluster under its word", () => {
    const cmds = buildCommands(state, () => {}, null, wt, repo);
    const hits = filterCommands(cmds, "theme").map((c) => c.label);
    expect(hits.sort()).toEqual([
      "theme: dark slot override…",
      "theme: import a VS Code theme…",
      "theme: light or dark…",
      "theme: light slot override…",
      "theme: rescan editor themes",
      "theme…",
    ]);
  });

  describe("other machines in the palette", () => {
    test("their projects are rows naming the machine, and the machine can be forgotten", () => {
      const calls: string[] = [];
      const cross = {
        machines: [
          { origin: "https://work.tail1234.ts.net", name: "work", repos: [{ ...repo, id: "r2", name: "site" }] },
        ],
        switchTo: (origin: string, repoId: string) => calls.push(`switch ${origin} ${repoId}`),
        forget: (origin: string) => calls.push(`forget ${origin}`),
      };
      const cmds = buildCommands(state, () => {}, null, wt, repo, cross);
      const go = cmds.find((c) => c.id === "machine:https://work.tail1234.ts.net:r2");
      expect(go?.label).toBe("switch to project site on work");
      go?.run();
      const forget = cmds.find((c) => c.id === "forget-machine:https://work.tail1234.ts.net");
      expect(forget?.label).toBe("forget work");
      forget?.run();
      expect(calls).toEqual(["switch https://work.tail1234.ts.net r2", "forget https://work.tail1234.ts.net"]);
      expect(cmds.map((c) => c.id)).toContain("devices");
    });
    test("with no other machine the palette is what it was", () => {
      const ids = buildCommands(state, () => {}, null, wt, repo).map((c) => c.id);
      expect(ids.some((id) => id.startsWith("machine:") || id.startsWith("forget-machine:"))).toBe(false);
    });
  });
});

// The palette matcher's one rule: a character may only skip ahead to the start of a word, so a
// typo can't scavenge a match out of a long label. Everything else (ranking, hit positions for
// highlighting) follows from it.

const cmd = (label: string): Command => ({ id: label, label, run: () => {} });

describe("commandHits", () => {
  test("consecutive characters match in place", () => {
    expect(commandHits("Toggle changes", "tog")).toEqual([0, 1, 2]);
  });
  test("a skip lands only on a word start", () => {
    expect(commandHits("Toggle changes", "tc")).toEqual([0, 7]);
    // "e" occurs mid-word in "Toggle" but not at any word start after position 0
    expect(commandHits("Toggle changes", "te")).toBeNull();
  });
  test("punctuation opens a word", () => {
    expect(commandHits("light/dark mode…", "ld")).toEqual([0, 6]);
    expect(commandHits("switch to: main", "sm")).toEqual([0, 11]);
  });
  test("a typed space jumps to the next gap", () => {
    expect(commandHits("Toggle changes", "t c")).toEqual([0, 6, 7]);
  });
  test("case-insensitive", () => {
    expect(commandHits("Ship PR", "SP")).toEqual([0, 5]);
  });
  test("no match is null, not an empty list", () => {
    expect(commandHits("Ship PR", "x")).toBeNull();
  });
});

describe("filterCommands", () => {
  const cmds = [
    cmd("Toggle changes"),
    cmd("Toggle chat"),
    cmd("switch to you-ve-hit-your-session-limit"),
    cmd("theme…"),
  ];
  test("empty query keeps the order", () => {
    expect(filterCommands(cmds, "  ")).toBe(cmds);
  });
  test("the typo can't scavenge a match", () => {
    expect(filterCommands(cmds, "theem").map((c) => c.label)).toEqual([]);
  });
  test("exact prefix beats a scattered match, shorter label wins a tie", () => {
    expect(filterCommands(cmds, "toggle ch").map((c) => c.label)).toEqual(["Toggle chat", "Toggle changes"]);
  });
  test("word initials find the long label", () => {
    expect(filterCommands(cmds, "sy").map((c) => c.label)).toEqual(["switch to you-ve-hit-your-session-limit"]);
  });
});
