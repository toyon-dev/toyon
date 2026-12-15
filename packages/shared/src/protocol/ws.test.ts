import { describe, expect, test } from "bun:test";
import { ATTACHMENT_LIMITS } from "../attachment.ts";
import { IMAGE_MAX_BYTES, PASTE_MAX_CHARS, UPLOAD_MAX_BYTES } from "./limits.ts";
import { issueReason, parseClientMsg, toyonConfigSchema } from "./ws.ts";

describe("toyonConfigSchema", () => {
  // the terminal pane's shell tab is the stream named "shell", so a proc by that name would be unreachable
  test("refuses a proc named shell, and says why rather than that a key was invalid", () => {
    expect(toyonConfigSchema.safeParse({ run: { web: "bun dev" } }).success).toBe(true);
    const r = toyonConfigSchema.safeParse({ run: { shell: "bun dev" } });
    expect(r.success).toBe(false);
    expect(r.error && issueReason(r.error, "invalid")).toBe('run.shell: "shell" is reserved for the shell tab');
  });

  test("check is one shell command, or absent", () => {
    expect(toyonConfigSchema.safeParse({ run: {}, check: "bun run check" }).success).toBe(true);
    expect(toyonConfigSchema.safeParse({ run: {}, check: ["bun run check"] }).success).toBe(false);
  });

  test("a timeout is a duration with one unit, inside the bounds a ceiling makes sense at", () => {
    expect(
      toyonConfigSchema.safeParse({ run: {}, timeouts: { check: "30m", commit: "1h", setup: "90s" } }).success,
    ).toBe(true);
    const words = toyonConfigSchema.safeParse({ run: {}, timeouts: { check: "thirty minutes" } });
    expect(words.success).toBe(false);
    expect(words.error && issueReason(words.error, "invalid")).toBe(
      'timeouts.check: "thirty minutes" is not a duration like 30m, 90s or 1h',
    );
    const low = toyonConfigSchema.safeParse({ run: {}, timeouts: { commit: "2s" } });
    expect(low.error && issueReason(low.error, "invalid")).toBe('timeouts.commit: "2s" is under 10s');
    expect(toyonConfigSchema.safeParse({ run: {}, timeouts: { setup: "25h" } }).success).toBe(false);
    expect(toyonConfigSchema.safeParse({ run: {}, timeouts: { check: 30 } }).success).toBe(false);
  });

  test("cache is a list of paths or the long form, each path inside the root", () => {
    expect(toyonConfigSchema.safeParse({ run: {}, cache: ["node_modules", ".mypy_cache"] }).success).toBe(true);
    expect(
      toyonConfigSchema.safeParse({
        run: {},
        cache: { paths: [".testmondata"], key: ["pyproject.toml"], tools: ["python3 --version"] },
      }).success,
    ).toBe(true);
    expect(toyonConfigSchema.safeParse({ run: {}, cache: [] }).success).toBe(false);
    for (const [bad, why] of [
      ["../shared", "must stay inside the root"],
      ["/abs", "must be relative to the root"],
      [".git", "cannot name .git"],
      ["a//b", "must stay inside the root"],
    ]) {
      const r = toyonConfigSchema.safeParse({ run: {}, cache: [bad] });
      expect(r.success).toBe(false);
      expect(r.error && issueReason(r.error, "invalid")).toBe(`cache.0: ${why}`);
    }
    const r = toyonConfigSchema.safeParse({ run: {}, cache: { paths: ["ok"], key: ["../x"] } });
    expect(r.success).toBe(false);
    expect(r.error && issueReason(r.error, "invalid")).toBe("cache.key.0: must stay inside the root");
  });

  test("a terminal command is the long form with a view", () => {
    const r = toyonConfigSchema.safeParse({
      run: {
        cli: { cmd: "cargo run -- demo.txt", view: "terminal", rerun: false, from: "copy", setup: ["cargo fetch"] },
      },
    });
    expect(r.success).toBe(true);
    expect(r.data?.run.cli).toMatchObject({ view: "terminal", rerun: false });
    expect(toyonConfigSchema.safeParse({ run: { web: { cmd: "vite", view: "page" } } }).success).toBe(true);
    expect(toyonConfigSchema.safeParse({ run: { web: { cmd: "vite", view: "window" } } }).success).toBe(false);
  });

  test("a still is a path on the command's own port", () => {
    const ok = (still: unknown) => toyonConfigSchema.safeParse({ run: { web: { cmd: "bun p.ts", still } } }).success;
    expect(ok("/still.png")).toBe(true);
    expect(ok("/frames/last.jpg?scale=2")).toBe(true);
    // another host, however it is spelled, and nothing a browser would read as one
    expect(ok("//elsewhere.example/still.png")).toBe(false);
    expect(ok("/\\elsewhere.example/still.png")).toBe(false);
    expect(ok("http://elsewhere.example/still.png")).toBe(false);
    expect(ok("still.png")).toBe(false);
    expect(ok("/a still.png")).toBe(false);
    expect(ok(`/${"x".repeat(2000)}`)).toBe(false);
    const r = toyonConfigSchema.safeParse({
      run: { web: "vite", cli: { cmd: "cargo run", view: "terminal", still: "/still.png" } },
    });
    expect(r.success ? null : issueReason(r.error, "invalid")).toBe(
      'run.cli: "cli" is a terminal command and has a still; it serves nothing',
    );
  });

  test("an input is a path on the command's own port, beside a still", () => {
    const why = (web: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
      const r = toyonConfigSchema.safeParse({ run: { web: { cmd: "bun p.ts", ...web }, ...extra } });
      return r.success ? null : issueReason(r.error, "invalid");
    };
    expect(why({ still: "/still.png", input: "/input" })).toBeNull();
    expect(why({ still: "/still.png", input: "/device/input?from=toyon" })).toBeNull();
    // another host, however it is spelled
    expect(why({ still: "/still.png", input: "//elsewhere.example/input" })).not.toBeNull();
    expect(why({ still: "/still.png", input: "http://elsewhere.example/input" })).not.toBeNull();
    expect(why({ still: "/still.png", input: "input" })).not.toBeNull();
    // the point is read off the still, and the still after it is the answer
    expect(why({ input: "/input" })).toBe(
      'run.web: "web" has an input and no still; a press there is read off its still',
    );
    expect(why({}, { cli: { cmd: "cargo run", view: "terminal", input: "/input" } })).toBe(
      'run.cli: "cli" is a terminal command and has an input; it serves nothing',
    );
  });

  test("a command's stopTimeout is a duration from 1s to 30s", () => {
    const why = (stopTimeout: unknown) => {
      const r = toyonConfigSchema.safeParse({ run: { emulator: { cmd: "./emulator.sh", stopTimeout } } });
      return r.success ? null : issueReason(r.error, "invalid");
    };
    expect(why("15s")).toBeNull();
    expect(why("1s")).toBeNull();
    expect(why("30s")).toBeNull();
    expect(why("0.5m")).toBeNull();
    expect(why("45s")).toBe('run.emulator.stopTimeout: "45s" is over 30s');
    expect(why("2m")).toBe('run.emulator.stopTimeout: "2m" is over 30s');
    expect(why("0.5s")).toBe('run.emulator.stopTimeout: "0.5s" is under 1s');
    expect(why("soon")).toBe('run.emulator.stopTimeout: "soon" is not a duration like 15s');
    expect(why(15)).not.toBeNull();
    // a terminal command may save on its way out too
    expect(
      toyonConfigSchema.safeParse({ run: { cli: { cmd: "cargo run", view: "terminal", stopTimeout: "10s" } } }).success,
    ).toBe(true);
  });

  test("a terminal command is refused what only a server has", () => {
    const why = (run: unknown) => {
      const r = toyonConfigSchema.safeParse({ run });
      return r.success ? null : issueReason(r.error, "invalid");
    };
    expect(why({ web: { cmd: "vite", rerun: false } })).toBe(
      'run.web: "web" has rerun without "view": "terminal"; only a terminal command is run again',
    );
    expect(why({ web: "vite", job: { cmd: "bun job.ts", view: "terminal", from: "trunk" } })).toBe(
      'run.job: "job" is a terminal command and cannot be from the trunk; every copy runs its own',
    );
    expect(why({ web: "vite", job: { cmd: "bun job.ts", view: "terminal", paths: ["jobs/**"] } })).toBe(
      'run.job: "job" is a terminal command and has paths; drop them',
    );
    expect(
      why({ web: "vite", job: { cmd: "bun job.ts", view: "terminal", remotes: { stage: "https://x.example.com" } } }),
    ).toBe('run.job: "job" is a terminal command and cannot point at a remote');
  });
});

describe("parseClientMsg", () => {
  test("accepts every well-formed kind it is given", () => {
    for (const msg of [
      { t: "subscribe", worktreeId: "a" },
      { t: "view", worktreeId: "a" },
      { t: "view", worktreeId: null },
      { t: "design-scan", worktreeId: "a" },
      { t: "chat", worktreeId: "a", text: "hi" },
      {
        t: "chat",
        worktreeId: "a",
        text: "hi",
        attachments: [
          { kind: "pick", component: null, file: null, line: null, tag: "div", selector: "div", text: "", html: "" },
        ],
      },
      { t: "unqueue", worktreeId: "a", index: 0, edit: true },
      { t: "redraft", worktreeId: "a", seq: 12 },
      { t: "create-worktree", repoId: "r", prompt: "x", agent: "codex" },
      { t: "set-default-agent", agent: "codex" },
      { t: "set-agent-pick", agent: "codex", field: "model", value: "big" },
      { t: "set-agent-pick", agent: "codex", field: "effort", value: "" },
      { t: "set-repo-pick", repoId: "r", field: "mode", value: "ask" },
      { t: "set-repo-pick", repoId: "r", field: "mode", value: "" },
      { t: "install-agent", agent: "codex" },
      { t: "install-agent", agent: "codex", anyway: true },
      { t: "agent-auth", worktreeId: "a", methodId: "api-key", apiKey: "sk-x" },
      { t: "agent-retry", worktreeId: "a" },
      { t: "agent-answer", worktreeId: "a", askId: "k1", answers: [{ selected: ["yes"], note: "with a caveat" }] },
      // no answers at all is the skip button
      { t: "agent-answer", worktreeId: "a", askId: "k1" },
      { t: "agent-decide", worktreeId: "a", askId: "k1", choiceId: "allow_once" },
      { t: "agent-logout", agent: "codex" },
      { t: "graft", targetId: "a", sourceIds: ["b"] },
      { t: "confirm-config", repoId: "r", config: { run: { web: "bun dev" } }, kind: "local" },
      {
        t: "confirm-config",
        repoId: "r",
        config: {
          run: {
            web: "w",
            api: {
              cmd: "a",
              setup: ["uv sync", 'createdb -T app_template "app_$TOYON_WORKTREE"'],
              teardown: ['dropdb --if-exists "app_$TOYON_WORKTREE"'],
              remotes: { stage: "https://api.stage.example.com" },
            },
            worker: { cmd: "w2", from: "copy" },
            db: { cmd: "docker compose up db", from: "trunk" },
          },
        },
        kind: "shared",
      },
      { t: "set-proc-source", worktreeId: "a", name: "api", source: "here" },
      { t: "set-proc-source", worktreeId: "a", name: "api", source: "main" },
      { t: "set-proc-source", worktreeId: "a", name: "api", source: { remote: "stage" } },
      { t: "set-worktree-effort", worktreeId: "a", effort: "high" },
      { t: "chat", worktreeId: "a", text: "hi", attachments: [{ kind: "paste", text: "a\nb" }] },
      { t: "chat", worktreeId: "a", text: "hi", attachments: [{ kind: "paste", text: "x", name: "App.tsx" }] },
      { t: "create-worktree", repoId: "r", prompt: "x", attachments: [{ kind: "paste", text: "x" }] },
      { t: "list-commands", worktreeId: "a" },
      { t: "set-theme", prefs: { mode: "system", light: "l", dark: "d" } },
      { t: "rescan-themes" },
      { t: "term-open", worktreeId: "a", stream: "shell", cols: 80, rows: 24 },
      { t: "term-input", worktreeId: "a", stream: "shell", data: "ls\r" },
      { t: "term-resize", worktreeId: "a", stream: "web", cols: 1, rows: 500 },
      { t: "term-restart", worktreeId: "a", stream: "web" },
      { t: "term-close", worktreeId: "a", stream: "shell" },
      { t: "visit", worktreeId: "a", path: "/pricing" },
      { t: "visit", worktreeId: "a", path: "/pricing", title: "Pricing | Acme" },
      { t: "page-title", worktreeId: "a", path: "/pricing", title: "Pricing | Acme" },
      { t: "forget-visit", repoId: "r", path: "/#/about" },
    ]) {
      const r = parseClientMsg(msg);
      expect(r.ok, JSON.stringify(msg)).toBe(true);
    }
  });

  test("rejects non-objects and unknown kinds", () => {
    expect(parseClientMsg(null).ok).toBe(false);
    expect(parseClientMsg("subscribe").ok).toBe(false);
    expect(parseClientMsg({ t: "nope" }).ok).toBe(false);
  });

  test("names the offending field", () => {
    const r = parseClientMsg({ t: "confirm-config", repoId: "r", config: {}, kind: "local" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/config\.run/);
    // committed or kept local is the shell's to say, never guessed here
    expect(parseClientMsg({ t: "confirm-config", repoId: "r", config: { run: {} } }).ok).toBe(false);
    const w = parseClientMsg({ t: "write-file", worktreeId: "a", path: "", content: "", base: null, seq: 0 });
    if (!w.ok) expect(w.reason).toMatch(/^path/);
    const a = parseClientMsg({ t: "agent-answer", worktreeId: "a", askId: "k", answers: [{ selected: "one" }] });
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.reason).toMatch(/answers/);
  });

  test("an ask answer is bounded: a browser sends it, and a card can be old", () => {
    const answer = (answers: unknown) => parseClientMsg({ t: "agent-answer", worktreeId: "a", askId: "k", answers });
    expect(answer([{ selected: Array.from({ length: 33 }, () => "x") }]).ok).toBe(false);
    expect(answer(Array.from({ length: 9 }, () => ({ selected: [] }))).ok).toBe(false);
    expect(answer([{ selected: ["x"], note: "n".repeat(10_001) }]).ok).toBe(false);
    expect(answer([{ selected: ["x"], note: "n".repeat(10_000) }]).ok).toBe(true);
    // a decision needs the option it is deciding for
    expect(parseClientMsg({ t: "agent-decide", worktreeId: "a", askId: "k" }).ok).toBe(false);
  });

  test("profiles are gone: a file that still has them loses them, and the frames that picked one are refused", () => {
    const cfg = (config: unknown) => parseClientMsg({ t: "confirm-config", repoId: "r", config, kind: "local" });
    const run = { web: "w", api: "a" };
    const r = cfg({ run, profiles: { a: { run: ["web"] } }, defaultProfile: "a" });
    expect(r.ok).toBe(true);
    if (r.ok && r.msg.t === "confirm-config") expect(Object.keys(r.msg.config)).toEqual(["run"]);
    expect(parseClientMsg({ t: "set-worktree-profile", worktreeId: "a", profile: "a" }).ok).toBe(false);
    const create = parseClientMsg({ t: "create-worktree", repoId: "r", prompt: "x", profile: "fe" });
    expect(create.ok).toBe(true);
    if (create.ok) expect("profile" in create.msg).toBe(false);
    expect(parseClientMsg({ t: "set-repo-pick", repoId: "r", field: "profile", value: "" }).ok).toBe(false);
  });

  test("a run entry may take the long form, and the preview is never the trunk's or a remote's", () => {
    const cfg = (config: unknown) => parseClientMsg({ t: "confirm-config", repoId: "r", config, kind: "local" });
    expect(cfg({ run: { web: "w", api: { cmd: "a", from: "trunk", paths: ["server/**"] } } }).ok).toBe(true);
    expect(cfg({ run: { web: "w", api: { cmd: "a" } } }).ok).toBe(true);
    expect(cfg({ run: { web: { cmd: "w", from: "copy" }, api: "a" } }).ok).toBe(true);
    expect(cfg({ run: { web: "w", api: { cmd: "a", remotes: { stage: "http://localhost:8000" } } } }).ok).toBe(true);
    const bad = [
      { run: { web: { cmd: "w", from: "trunk" }, api: "a" } },
      { run: { api: { cmd: "a", from: "trunk" } } },
      { run: { web: "w", api: { cmd: "a", from: "trunk" } }, preview: "api" },
      { run: { web: "w", api: { cmd: "a", from: "main" } } },
      { run: { web: { cmd: "w", remotes: { stage: "https://x.example" } }, api: "a" } },
      { run: { web: "w", api: { cmd: "a", remotes: { stage: "ftp://x.example" } } } },
      { run: { web: "w", api: { cmd: "a", remotes: { stage: "api.stage.example.com" } } } },
      { run: { web: "w", api: { cmd: "a", from: "copy", paths: ["server/**"] } } },
    ];
    for (const c of bad) expect(cfg(c).ok, JSON.stringify(c)).toBe(false);
    const r = cfg(bad[0]);
    if (!r.ok) expect(r.reason).toMatch(/cannot be from the trunk/);
  });

  test("an empty paths list is refused, naming the trunk as the way to say no change flips it", () => {
    const cfg = (config: unknown) => parseClientMsg({ t: "confirm-config", repoId: "r", config, kind: "local" });
    const r = cfg({ run: { web: "w", db: { cmd: "docker compose up db", paths: [] } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('"db" has an empty paths list; use "from": "trunk"');
    expect(cfg({ run: { web: "w", db: { cmd: "docker compose up db", from: "trunk" } } }).ok).toBe(true);
  });

  test("a paste must have text, and there are caps on size and on each kind's count", () => {
    const chat = (attachments: unknown) => parseClientMsg({ t: "chat", worktreeId: "a", text: "hi", attachments });
    const paste = (text: string) => ({ kind: "paste", text });
    const pick = {
      kind: "pick",
      component: null,
      file: null,
      line: null,
      tag: "div",
      selector: "div",
      text: "",
      html: "",
    };
    expect(chat([paste("")]).ok).toBe(false);
    // a message names the box it was written in, which the daemon takes
    expect(parseClientMsg({ t: "chat", worktreeId: "a", text: "hi", boxId: "a" }).ok).toBe(true);
    expect(parseClientMsg({ t: "chat", worktreeId: "a", text: "hi", boxId: "" }).ok).toBe(false);
    expect(parseClientMsg({ t: "redraft", worktreeId: "a", seq: -1 }).ok).toBe(false);
    expect(chat([paste("x".repeat(PASTE_MAX_CHARS + 1))]).ok).toBe(false);
    expect(chat(Array(ATTACHMENT_LIMITS.paste + 1).fill(paste("x"))).ok).toBe(false);
    // a full count of one kind leaves every other kind its own room
    const full = [...Array(ATTACHMENT_LIMITS.paste).fill(paste("x")), ...Array(ATTACHMENT_LIMITS.pick).fill(pick)];
    expect(chat(full).ok).toBe(true);
    const r = chat([paste("")]);
    if (!r.ok) expect(r.reason).toMatch(/^attachments/);
    const over = chat(Array(ATTACHMENT_LIMITS.pick + 1).fill(pick));
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.reason).toContain(`at most ${ATTACHMENT_LIMITS.pick} elements per message`);
  });
  test("an image and a file name an upload by id; neither carries bytes in the frame", () => {
    const chat = (attachments: unknown) => parseClientMsg({ t: "chat", worktreeId: "a", text: "hi", attachments });
    const image = {
      kind: "image",
      name: "a.png",
      mimeType: "image/png",
      upload: "u_1-A",
      bytes: 3,
      width: 2,
      height: 1,
    };
    const file = { kind: "file", name: "run.jsonl", upload: "u2", bytes: 108_544, text: true };
    expect(chat([image, file]).ok).toBe(true);
    // the shape from before uploads, and an id that could be a path
    expect(chat([{ ...image, upload: undefined, data: "UE5H" }]).ok).toBe(false);
    expect(chat([{ ...image, upload: "../x" }]).ok).toBe(false);
    expect(chat([{ ...image, mimeType: "image/svg+xml" }]).ok).toBe(false);
    // a picture of the preview names the picked elements it was taken with and what was drawn on it
    const tied = chat([{ ...image, shows: ["#buy"], drawn: "outline" }]);
    expect(tied.ok && tied.msg.t === "chat" && tied.msg.attachments?.[0]).toMatchObject({
      shows: ["#buy"],
      drawn: "outline",
    });
    expect(chat([{ ...image, shows: Array(ATTACHMENT_LIMITS.pick + 1).fill("div") }]).ok).toBe(false);
    expect(chat([{ ...image, drawn: "arrow" }]).ok).toBe(false);
    expect(chat([{ ...image, bytes: IMAGE_MAX_BYTES + 1 }]).ok).toBe(false);
    expect(chat([{ ...file, bytes: UPLOAD_MAX_BYTES + 1 }]).ok).toBe(false);
    expect(chat([{ ...file, name: "" }]).ok).toBe(false);
    expect(chat([{ ...file, text: undefined }]).ok).toBe(false);
    expect(chat(Array(ATTACHMENT_LIMITS.file).fill(file)).ok).toBe(true);
    const over = chat(Array(ATTACHMENT_LIMITS.file + 1).fill(file));
    if (!over.ok) expect(over.reason).toContain(`at most ${ATTACHMENT_LIMITS.file} files per message`);
    expect(over.ok).toBe(false);
  });
  test("set-attachments carries a box's list, bounded like a message's, and may be empty", () => {
    const set = (items: unknown) => parseClientMsg({ t: "set-attachments", boxId: "wt-a", items, clientId: "tab1" });
    const file = { kind: "file", name: "run.jsonl", upload: "u2", bytes: 1, text: false };
    expect(set([file, { kind: "paste", text: "x" }]).ok).toBe(true);
    expect(set([]).ok).toBe(true);
    expect(set(undefined).ok).toBe(false);
    expect(set(Array(ATTACHMENT_LIMITS.file + 1).fill(file)).ok).toBe(false);
  });
  test("an attachment of no known kind is refused", () => {
    expect(parseClientMsg({ t: "chat", worktreeId: "a", text: "hi", attachments: [{ kind: "video" }] }).ok).toBe(false);
  });

  test("graft needs a source; unqueue index is a non-negative integer", () => {
    expect(parseClientMsg({ t: "graft", targetId: "a", sourceIds: [] }).ok).toBe(false);
    expect(parseClientMsg({ t: "unqueue", worktreeId: "a", index: -1 }).ok).toBe(false);
    expect(parseClientMsg({ t: "unqueue", worktreeId: "a", index: 1.5 }).ok).toBe(false);
  });

  test("terminal sizes are 1-500 integers and input is bounded", () => {
    const open = (cols: number, rows: number) =>
      parseClientMsg({ t: "term-open", worktreeId: "a", stream: "shell", cols, rows });
    expect(open(0, 24).ok).toBe(false);
    expect(open(80, 501).ok).toBe(false);
    expect(open(80.5, 24).ok).toBe(false);
    const r = open(0, 24);
    if (!r.ok) expect(r.reason).toMatch(/^cols/);
    expect(parseClientMsg({ t: "term-input", worktreeId: "a", stream: "shell", data: "x".repeat(65_537) }).ok).toBe(
      false,
    );
  });

  test("a visit names a page, and a page is bounded", () => {
    expect(parseClientMsg({ t: "visit", worktreeId: "a", path: "" }).ok).toBe(false);
    expect(parseClientMsg({ t: "visit", worktreeId: "a", path: `/${"x".repeat(2_000)}` }).ok).toBe(false);
    expect(parseClientMsg({ t: "forget-visit", repoId: "r" }).ok).toBe(false);
    // a title is bounded before the daemon ever trims it, and a rename needs one
    expect(parseClientMsg({ t: "visit", worktreeId: "a", path: "/a", title: "x".repeat(1_001) }).ok).toBe(false);
    expect(parseClientMsg({ t: "page-title", worktreeId: "a", path: "/a" }).ok).toBe(false);
  });

  test("a picture's answer names an upload within the image bounds, or says why there is none", () => {
    const taken = {
      t: "shot-taken",
      ask: "k",
      upload: "u1",
      page: "/a?b#c",
      agent: true,
      width: 1400,
      height: 900,
      leftOut: [],
    };
    expect(parseClientMsg(taken).ok).toBe(true);
    expect(parseClientMsg({ ...taken, leftOut: ["a frame from another site"] }).ok).toBe(true);
    expect(parseClientMsg({ ...taken, agent: false, opened: true, across: 700 }).ok).toBe(true);
    // a tab says whose page it drew, and a page it did not put up says nothing of putting one up
    const { agent: _agent, ...whose } = taken;
    expect(parseClientMsg(whose).ok).toBe(false);
    expect(parseClientMsg({ ...taken, opened: false }).ok).toBe(false);
    const failed = { t: "shot-failed", ask: "k", why: "none", reason: "There is no picture." };
    expect(parseClientMsg(failed).ok).toBe(true);
    // and a tab that drew nothing says whether it did anything to a page
    expect(parseClientMsg({ t: "shot-failed", ask: "k", reason: "There is no picture." }).ok).toBe(false);
    expect(parseClientMsg({ ...failed, why: "maybe" }).ok).toBe(false);
    // bytes never ride the frame, and a size past what an image may be is not one the shell sends
    expect(parseClientMsg({ ...taken, upload: "../x" }).ok).toBe(false);
    expect(parseClientMsg({ ...taken, width: 2577 }).ok).toBe(false);
    expect(parseClientMsg({ ...taken, leftOut: Array(13).fill("x") }).ok).toBe(false);
    expect(parseClientMsg({ ...failed, reason: "" }).ok).toBe(false);
    expect(parseClientMsg({ ...failed, reason: "x".repeat(201) }).ok).toBe(false);
  });

  test("a picture of the part on screen may say the view it showed", () => {
    const taken = {
      t: "shot-taken",
      ask: "k",
      upload: "u1",
      page: "/",
      agent: true,
      width: 1400,
      height: 900,
      leftOut: [],
    };
    expect(parseClientMsg({ ...taken, seen: [700, 450, 0, 120, 1765670000000] }).ok).toBe(true);
    expect(parseClientMsg({ ...taken, seen: [700, 450, 0, 120] }).ok).toBe(false);
  });

  test("a picture may come with what its page measured, each number within any document", () => {
    const taken = {
      t: "shot-taken",
      ask: "k",
      upload: "u1",
      page: "/",
      agent: true,
      width: 1400,
      height: 900,
      leftOut: [],
    };
    const one = { el: "<div#a>", box: [0.5, -38, 1280, 662], over: [0, 94], at: [0, 0], scrolls: [false, true] };
    const measured = (of: unknown[], view: unknown = [1280, 700]) =>
      parseClientMsg({ ...taken, measured: { view, of } }).ok;
    expect(measured([one, { ...one, page: true }, { found: 0 }, { unread: true }])).toBe(true);
    // the daemon puts these in a sentence: nothing unbounded, and nothing that is not a number
    expect(measured([{ ...one, box: [0, 0, 1e8, 1] }])).toBe(false);
    expect(measured([{ ...one, at: [0, Number.NaN] }])).toBe(false);
    expect(measured([{ ...one, over: [0, Number.POSITIVE_INFINITY] }])).toBe(false);
    expect(measured([{ ...one, el: "x".repeat(101) }])).toBe(false);
    expect(measured([{ found: -1 }])).toBe(false);
    expect(measured(Array(5).fill({ found: 0 }))).toBe(false);
    expect(measured([one], [1280])).toBe(false);
  });

  test("a press's answer is what the page did, or which way nothing is known to have been done", () => {
    const done = { t: "press-done", ask: "k", did: 'clicked <button#save> "Save"', page: "/a?b#c" };
    expect(parseClientMsg(done).ok).toBe(true);
    expect(parseClientMsg({ ...done, at: [412, 300] }).ok).toBe(true);
    expect(parseClientMsg({ ...done, did: "" }).ok).toBe(false);
    expect(parseClientMsg({ ...done, did: "x".repeat(301) }).ok).toBe(false);
    expect(parseClientMsg({ ...done, at: [412] }).ok).toBe(false);
    for (const why of ["none", "refused", "unknown"]) {
      expect(parseClientMsg({ t: "press-failed", ask: "k", why, reason: "this tab cannot draw that preview" }).ok).toBe(
        true,
      );
    }
    // a tab says which of the three, never a way of its own
    expect(parseClientMsg({ t: "press-failed", ask: "k", why: "maybe", reason: "x" }).ok).toBe(false);
    expect(parseClientMsg({ t: "press-failed", ask: "k", why: "none", reason: "" }).ok).toBe(false);
  });

  test("unknown extra fields are dropped, not rejected", () => {
    const r = parseClientMsg({ t: "subscribe", worktreeId: "a", extra: 1 });
    expect(r.ok).toBe(true);
    if (r.ok) expect("extra" in r.msg).toBe(false);
  });
});
