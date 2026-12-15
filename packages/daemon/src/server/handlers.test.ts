import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  clientMsgSchema,
  FILE_MAX_CHARS,
  LOGIN_STREAM,
  listedFiles,
  listingDelta,
  parseClientMsg,
  type RepoInfo,
  type ServerMsg,
  SHELL_STREAM,
  type ShotAsk,
  streamKey,
} from "@toyon/shared";
import { fakeAgents, fakeFactories, fakeReadiness } from "../../test/helpers/fakes.ts";
import { sh, tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { AttachmentStore } from "../agent/attachments.ts";
import { AgentRegistry, BUILTIN_AGENTS } from "../agent/registry.ts";
import { transcriptPathFor } from "../agent/transcript.ts";
import { UploadStore } from "../agent/uploads.ts";
import { UserError } from "../core/errors.ts";
import { Hub } from "../core/hub.ts";
import { Restarter } from "../core/restarter.ts";
import { SelfWatch } from "../core/self.ts";
import { StateStore } from "../core/state.ts";
import { DesignService } from "../design/service.ts";
import { DraftStore } from "../drafts/store.ts";
import { ExecService } from "../exec/service.ts";
import { OpenService } from "../files/open.ts";
import { FileService } from "../files/service.ts";
import { GIT } from "../git/exec.ts";
import { statusFiles } from "../git/status.ts";
import { GithubService } from "../github/service.ts";
import { PageErrorService } from "../preview/errors.ts";
import { PressTool } from "../preview/press.ts";
import { ShotTool } from "../preview/shot.ts";
import { Views } from "../preview/views.ts";
import { AfterLand } from "../repos/afterLand.ts";
import { RepoRegistry } from "../repos/registry.ts";
import { type RouteFs, RouteService } from "../routes/service.ts";
import { IdlePolicy } from "../runtime/idle.ts";
import { RuntimeRegistry } from "../runtime/registry.ts";
import { ThemeStore } from "../themes/store.ts";
import { UpdateService } from "../update/service.ts";
import { ChatSearch } from "../worktrees/chats.ts";
import { FixService } from "../worktrees/fix.ts";
import { PrService } from "../worktrees/prs.ts";
import { RefSearch } from "../worktrees/refs.ts";
import { WorktreeService } from "../worktrees/service.ts";
import { ArchiveSweep } from "../worktrees/sweep.ts";
import { TurnService } from "../worktrees/turns.ts";
import { dispatch, type HandlerCtx, handlers, type Services } from "./handlers.ts";
import { Interest } from "./interest.ts";

let cleanup = () => {};

/** wait for a background reply (a clone reports through fireAndForget, after the handler returns) */
async function until(done: () => boolean, ms = 15_000): Promise<void> {
  const stop = Date.now() + ms;
  while (!done()) {
    if (Date.now() > stop) throw new Error("timed out waiting for a reply");
    await Bun.sleep(10);
  }
}

afterEach(() => cleanup());

/** a tab landing on the row: the subscribe that gives a cold worktree its agent, which the shell
 * always sends before it chats. Main starts nothing when its project opens, so a test that talks
 * to main's agent lands on it first. */
const opened = (id: string, ctx: HandlerCtx, services: Services) =>
  dispatch({ t: "subscribe", worktreeId: id }, ctx, services);

const IDENTITY = "[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n";

/** git reads a config of the test's own for the length of `fn`, so identity is what the test says and
 * the developer's own config is neither depended on nor written to */
async function withGitConfig(content: string, fn: (file: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "toyon-cfg-"));
  const file = join(dir, "gitconfig");
  writeFileSync(file, content);
  const saved = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = file;
  try {
    await fn(file);
  } finally {
    if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved;
    rmSync(dir, { recursive: true, force: true });
  }
}

function make() {
  const t = tmpRepo();
  cleanup = t.cleanup;
  const state = new StateStore(t.paths);
  const hub = new Hub();
  const f = fakeFactories();
  const agents = fakeAgents(t.paths.agentsDir);
  const readiness = fakeReadiness(agents);
  const uploads = new UploadStore(t.paths.uploadsDir);
  const attachments = new AttachmentStore(t.paths.attachmentsDir, uploads);
  const runtime = new RuntimeRegistry({
    hub,
    state,
    paths: t.paths,
    agents,
    readiness,
    attachments,
    bridgeScript: () => "",
    ...f.factories,
  });
  const drafts = new DraftStore({
    file: t.paths.draftsFile,
    attachmentsFile: t.paths.draftAttachmentsFile,
    hub,
    uploads,
    saveDelayMs: 0,
  });
  const fix = new FixService({ state, hub, runtime });
  const pageErrors = new PageErrorService({ hub, known: (id) => state.worktree(id) !== undefined });
  const interest = new Interest();
  const worktrees = new WorktreeService({
    interested: (id) => interest.isSubscribed(id),
    state,
    hub,
    runtime,
    paths: t.paths,
    agents,
    drafts,
    namer: async () => null,
    fix,
  });
  const turns = new TurnService({ state, hub, transcript: (id) => runtime.agentFor(id)?.transcript() ?? [] });
  // no tree behind this daemon, so nothing lands on it and afterLand has nothing to run
  const self = new SelfWatch(null);
  const afterLand = new AfterLand({ state, hub, self });
  const repos = new RepoRegistry({
    state,
    hub,
    runtime,
    worktrees,
    afterLand,
    self,
    // a fixed account, so what a project is labelled with is never the developer's own
    person: async () => ({ name: "Account Name", login: "account", host: "host" }),
  });
  const files = new FileService(state, runtime, (id) => worktrees.readable(id));
  const opens = new OpenService({
    state,
    hub,
    register: (path) => repos.register(path),
    found: () => worktrees.discovered(),
    refused: [t.paths.home],
  });
  const design = new DesignService((id) => worktrees.readable(id));
  const exec = new ExecService({ state, runtime });
  // a PR list that throws: gh is absent on most machines that run this, and its absence must be a
  // repo without PRs rather than a failed search
  const refs = new RefSearch({
    state,
    prs: async () => {
      throw new Error("no gh here");
    },
  });
  const chats = new ChatSearch({
    state,
    live: (id) => runtime.agentFor(id)?.transcript(),
    transcriptPath: (id) => transcriptPathFor(t.paths.transcriptsDir, id),
    archivedChats: (repoId) => worktrees.archivedChats(repoId),
  });
  const themes = new ThemeStore({ get: () => state.theme, set: (p) => state.setTheme(p) }, t.paths.themesDir);
  const routes = new RouteService({ state, hub, readable: (id) => worktrees.readable(id) });
  // GitHub is not asked in a test: a PR is whatever the test says it is
  const prs = new PrService({ state, hub, worktrees, view: async () => null, everyMs: 60 * 60_000 });
  // the verdict is the landing service's own business (landing.test.ts); here only that the
  // right call reaches it
  const landingCalls: string[] = [];
  const landing = {
    judge: async (id: string, note?: string) => {
      landingCalls.push(`judge ${id}${note ? ` note=${note}` : ""}`);
    },
    recheck: (id: string) => {
      landingCalls.push(`recheck ${id}`);
    },
  };
  // the handoff service's own behaviour is handoff.test.ts's; here only that the fields reach it
  const handoffCalls: string[] = [];
  const handoff = {
    fate: (id: string, card: string, pieceId: string, fate: string) => {
      handoffCalls.push(`fate ${id} ${card} ${pieceId} ${fate}`);
    },
    answer: async (id: string, card: string, go: boolean, note?: string) => {
      handoffCalls.push(`answer ${id} ${card} ${go}${note ? ` note=${note}` : ""}`);
    },
    ask: async (id: string, repoId: string, text?: string) => {
      handoffCalls.push(`ask ${id} ${repoId}${text ? ` text=${text}` : ""}`);
      if (text === "") throw new UserError("Write what it should do first");
    },
  };
  const mcp = { fetch: async () => new Response("not here", { status: 404 }) };
  const chosen: Array<string | null> = [];
  const restarts: number[] = [];
  const restarter = new Restarter({
    hub,
    state,
    runtime,
    refusal: async () => null,
    go: () => {
      restarts.push(Date.now());
    },
  });
  // nothing installed to compare: an update state only when a test asks for a restart
  const update = new UpdateService({
    hub,
    state,
    running: "0.0.0",
    method: "none",
    onPath: () => "none",
    npxRegistry: null,
    installed: async () => null,
    source: {
      name: async () => "",
      latest: async () => ({ version: null, registry: "" }),
      blocked: () => null,
      command: () => null,
      install: async () => ({ ok: true, line: "" }),
      restart: null,
    },
    run: async () => ({ ok: true, line: "" }),
    managedBy: null,
    restarter,
    busy: () => false,
    setInterval: () => {},
    setTimeout: () => {},
  });
  // no clock and no intervals: what a view starts is the question here, never what sleeps
  const idle = new IdlePolicy({
    runtime,
    state,
    hub,
    wake: (id) => repos.touch(id),
    warmSpare: (repoId) => repos.warm(repoId),
    sleepMs: null,
    setInterval: () => {},
  });
  const pictures = new Views();
  const shots = new ShotTool({
    hub,
    known: (id) => state.worktree(id) !== undefined,
    uploads,
    still: () => null,
    views: pictures,
    errors: pageErrors,
  });
  const presses = new PressTool({
    hub,
    standing: (id) => {
      const wt = state.worktree(id);
      return wt ? { mode: wt.mode, remotes: [] } : null;
    },
    turning: () => true,
    shots,
    views: pictures,
    errors: pageErrors,
    input: () => null,
    still: () => null,
  });
  // a gh that asks for its code and then waits, as the real one waits on a browser
  const github = new GithubService({
    hub,
    binDir: join(t.paths.home, "bin"),
    offered: true,
    which: () => "/opt/homebrew/bin/gh",
    // every call gh would make is faked: `which` names a real path, and a call left to its
    // default would run this machine's own gh
    hosts: async () => ({ kind: "list", hosts: [] }),
    user: async () => ({ kind: "out" }),
    setupGit: async () => ({ ok: true, out: "", err: "", exit: 0 }),
    helperSet: async () => true,
    logout: async () => ({ ok: true, out: "", err: "", exit: 0 }),
    login: ({ host, onCode, signal }) => {
      onCode("WDJB-MJHT", `https://${host}/login/device`);
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve({ ok: false, out: "", err: "", exit: "SIGTERM" }), {
          once: true,
        });
      });
    },
  });
  const services: Services = {
    state,
    hub,
    repos,
    worktrees,
    interest,
    turns,
    files,
    opens,
    outside: { send: async () => ({ kind: "sent", worktreeId: "", title: "", delivered: false }) },
    design,
    routes,
    runtime,
    idle,
    idleExit: { clients: () => {} },
    keepAwake: { setting: () => null, remoteShells: () => {} },
    exec,
    runs: worktrees.runs,
    refs,
    chats,
    drafts,
    prs,
    github,
    landing,
    fix,
    pageErrors,
    shots,
    presses,
    handoff,
    mcp,
    themes,
    agents,
    readiness,
    attachments,
    self,
    afterLand,
    restarter,
    update,
    folderDialog: { choose: async () => chosen.shift() ?? null, cancel: () => {} },
  };
  const replies: ServerMsg[] = [];
  const broadcasts: ServerMsg[] = [];
  const subs = new Set<string>();
  const terms = new Set<string>();
  const views: Array<string | null> = [];
  const ctx: HandlerCtx = {
    reply: (m) => replies.push(m),
    broadcast: (m) => broadcasts.push(m),
    subscribe: (id) => {
      if (subs.has(id)) return false;
      subs.add(id);
      services.interest.subscribe(ctx, id);
      return true;
    },
    unsubscribe: (id) => {
      if (subs.delete(id)) services.interest.unsubscribe(ctx, id);
      return true;
    },
    view: (id) => {
      views.push(id);
      idle.view(ctx, id);
    },
    watchTerminal: (id, stream) => terms.add(streamKey(id, stream)),
    unwatchTerminal: (id, stream) => terms.delete(streamKey(id, stream)),
    socket: {},
  };
  return {
    ...t,
    services,
    ctx,
    replies,
    broadcasts,
    subs,
    terms,
    views,
    chosen,
    restarts,
    landingCalls,
    handoffCalls,
    ...f,
  };
}

/** the repo registered, and its main row, which the file tests read and write through */
async function mainOf(services: Services, repo: string) {
  const r = await services.repos.register(repo);
  return services.state.worktrees.find((x) => x.repoId === r.id)!;
}

function lastOf<T extends ServerMsg["t"]>(replies: ServerMsg[], t: T) {
  return replies.findLast((m): m is Extract<ServerMsg, { t: T }> => m.t === t);
}

describe("list-files", () => {
  const seeded = async () => {
    const made = make();
    const main = await mainOf(made.services, made.repo);
    const { repo } = made;
    mkdirSync(join(repo, "docs"));
    writeFileSync(join(repo, "docs/c.md"), "c\n");
    for (const name of ["gone.ts", "kept.ts", "staged.ts"]) writeFileSync(join(repo, name), "x\n");
    writeFileSync(join(repo, ".gitignore"), ".env\n");
    sh(repo, "git", "add", "-A");
    sh(repo, "git", "commit", "-qm", "files");
    return { ...made, main };
  };

  test("answers with the index's paths, and with what git ignores apart", async () => {
    const { services, ctx, replies, repo, main } = await seeded();
    rmSync(join(repo, "gone.ts"));
    writeFileSync(join(repo, "new.ts"), "n\n");
    writeFileSync(join(repo, ".env"), "SECRET=1\n");

    await dispatch({ t: "list-files", worktreeId: main.id, tracked: true }, ctx, services);
    const files = lastOf(replies, "files");
    // the index: the file deleted on disk is still in it, and the untracked one is not
    expect(files?.paths.sort()).toEqual([".gitignore", "README.md", "docs/c.md", "gone.ts", "kept.ts", "staged.ts"]);
    expect(files?.submodules).toEqual([]);
    expect(lastOf(replies, "ignored-files")?.ignored).toEqual([".env"]);
  });

  test("with the index in hand, only what git ignores is walked again", async () => {
    const { services, ctx, replies, repo, main } = await seeded();
    writeFileSync(join(repo, ".env"), "SECRET=1\n");
    await dispatch({ t: "list-files", worktreeId: main.id, tracked: false }, ctx, services);
    expect(lastOf(replies, "files")).toBeUndefined();
    expect(lastOf(replies, "ignored-files")?.ignored).toEqual([".env"]);
  });

  test("an unmerged path is listed when its file is on disk and not when it is gone", async () => {
    const { services, ctx, replies, repo, main } = await seeded();
    sh(repo, "git", "checkout", "-q", "-b", "theirs");
    writeFileSync(join(repo, "kept.ts"), "theirs\n");
    writeFileSync(join(repo, "gone.ts"), "theirs\n");
    sh(repo, "git", "commit", "-qam", "theirs");
    sh(repo, "git", "checkout", "-q", "-");
    sh(repo, "git", "rm", "-q", "kept.ts", "gone.ts");
    sh(repo, "git", "commit", "-qm", "ours");
    // both conflict as deleted here and modified there, and the merge leaves both files; one is
    // then removed by hand, which the status reads no differently
    Bun.spawnSync([GIT, "merge", "theirs"], { cwd: repo });
    rmSync(join(repo, "gone.ts"));
    const status = await statusFiles(repo);
    expect(status.filter((f) => f.xy === "DU").map((f) => f.path)).toEqual(["gone.ts", "kept.ts"]);

    await dispatch({ t: "list-files", worktreeId: main.id, tracked: true }, ctx, services);
    const tracked = lastOf(replies, "files")?.paths ?? [];
    const files = listedFiles(tracked, listingDelta(tracked, status));
    expect([...files].sort()).toEqual([".gitignore", "README.md", "docs/c.md", "kept.ts", "staged.ts"]);
  });

  test("the index and the status make the files on disk, whatever was done to them", async () => {
    const { services, ctx, replies, repo, main } = await seeded();
    rmSync(join(repo, "gone.ts"));
    sh(repo, "mv", "docs/c.md", "docs/renamed.md");
    writeFileSync(join(repo, "new.ts"), "n\n");
    // dropped from the index and still on disk, removed from both, and new to the index
    sh(repo, "git", "rm", "-q", "--cached", "kept.ts");
    sh(repo, "git", "rm", "-q", "staged.ts");
    writeFileSync(join(repo, "added.ts"), "a\n");
    sh(repo, "git", "add", "added.ts");
    writeFileSync(join(repo, ".env"), "SECRET=1\n");

    await dispatch({ t: "list-files", worktreeId: main.id, tracked: true }, ctx, services);
    const tracked = lastOf(replies, "files")?.paths ?? [];
    const files = listedFiles(tracked, listingDelta(tracked, await statusFiles(repo)));
    expect([...files].sort()).toEqual([".gitignore", "README.md", "added.ts", "docs/renamed.md", "kept.ts", "new.ts"]);
  });
});

describe("handlers", () => {
  test("every ClientMsg kind in the schema has a handler and nothing extra", () => {
    const kinds = clientMsgSchema.options.map((o) => o.shape.t.value).sort();
    expect(Object.keys(handlers).sort()).toEqual(kinds);
  });

  test("unknown worktree surfaces as a UserError, not a crash", async () => {
    const { services, ctx, replies } = make();
    await expect(dispatch({ t: "chat", worktreeId: "nope", text: "hi" }, ctx, services)).rejects.toBeInstanceOf(
      UserError,
    );
    await expect(dispatch({ t: "land", worktreeId: "nope" }, ctx, services)).rejects.toBeInstanceOf(UserError);
    // a write is answered with its refusal rather than thrown: the shell holds the file's next save
    // until the answer comes
    await dispatch({ t: "write-file", worktreeId: "nope", path: "a", content: "", base: null, seq: 1 }, ctx, services);
    expect(replies.at(-1)).toMatchObject({ t: "file-written", seq: 1, ok: false, reason: "refused" });
  });

  test("design-scan replies with an index of the worktree's own design system", async () => {
    const { services, ctx, replies, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await Bun.write(`${main.path}/src/styles.css`, ":root { --accent: #6fae5f }\n.btn { color: red }");
    await dispatch({ t: "design-scan", worktreeId: main.id }, ctx, services);
    const reply = replies.at(-1);
    expect(reply?.t).toBe("design-index");
    if (reply?.t !== "design-index") throw new Error("expected a design-index reply");
    expect(reply.index.tokens.map((t) => t.name)).toEqual(["--accent"]);
    expect(reply.index.classes.map((c) => c.name)).toEqual(["btn"]);
  });

  test("visits from any worktree of a repo make one list, most used first, and a page can come off it", async () => {
    const { services, ctx, repo, paths } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    // a worktree toyon only found on disk runs a preview too, and has no record in the store
    sh(repo, "git", "worktree", "add", "-q", "-b", "their-branch", join(dirname(repo), "theirs"), "main");
    services.worktrees.invalidateDiscovered();
    const found = (await services.worktrees.discovered())[0]!;
    const changed: string[] = [];
    services.hub.on("visitsChanged", (id) => changed.push(id));
    // a second apart each, so recency decides what a single visit each cannot: four visits inside
    // one millisecond tie, and the order would be the insertion order
    let now = 0;
    services.routes = new RouteService({
      state: services.state,
      hub: services.hub,
      readable: (id) => services.worktrees.readable(id),
      now: () => (now += 1000),
    });

    const order = () => services.routes.history(r.id).map((p) => p.path);

    await dispatch({ t: "visit", worktreeId: main.id, path: "/pricing", title: "Pricing  | Acme" }, ctx, services);
    await dispatch({ t: "visit", worktreeId: found.id, path: "/about" }, ctx, services);
    await dispatch({ t: "visit", worktreeId: found.id, path: "/pricing?tab=2" }, ctx, services);
    await dispatch({ t: "visit", worktreeId: main.id, path: "/pricing/" }, ctx, services);
    expect(order()).toEqual(["/pricing", "/about"]);
    expect(services.routes.historyAll()[r.id]?.map((p) => p.path)).toEqual(["/pricing", "/about"]);
    // a visit without a title keeps the one the page had, cleaned of its doubled space
    expect(services.routes.history(r.id)[0]?.title).toBe("Pricing | Acme");
    // the last visit left order and titles as they were, so it announced nothing
    expect(changed).toEqual([r.id, r.id, r.id]);

    // a title that settles later renames the page without counting a visit, and announces it once
    await dispatch({ t: "page-title", worktreeId: found.id, path: "/about", title: "About us" }, ctx, services);
    await dispatch({ t: "page-title", worktreeId: found.id, path: "/about", title: "About us" }, ctx, services);
    await dispatch({ t: "page-title", worktreeId: found.id, path: "/never-visited", title: "Nope" }, ctx, services);
    expect(services.routes.history(r.id)[1]).toMatchObject({ path: "/about", title: "About us" });
    expect(order()).toEqual(["/pricing", "/about"]);
    expect(changed).toHaveLength(4);

    // a frame whose worktree has gone is dropped without a toast
    await dispatch({ t: "visit", worktreeId: "gone", path: "/x" }, ctx, services);
    expect(order()).toEqual(["/pricing", "/about"]);

    await dispatch({ t: "forget-visit", repoId: r.id, path: "/pricing" }, ctx, services);
    expect(order()).toEqual(["/about"]);
    await expect(dispatch({ t: "forget-visit", repoId: "nope", path: "/a" }, ctx, services)).rejects.toBeInstanceOf(
      UserError,
    );

    services.routes.flush();
    expect(new StateStore(paths).visitsOf(r.id)).toEqual({ "/about": expect.objectContaining({ title: "About us" }) });
  });

  test("subscribe sends the pages a Next app's files define behind its git status, new ones marked", async () => {
    const { services, ctx, replies, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await Bun.write(`${main.path}/package.json`, JSON.stringify({ dependencies: { next: "15.0.0" } }));
    for (const f of ["app/page.tsx", "app/(marketing)/about/page.tsx", "app/users/[id]/page.tsx"]) {
      await Bun.write(`${main.path}/${f}`, "export default function Page() {\n  return null;\n}\n");
    }
    await dispatch({ t: "subscribe", worktreeId: main.id }, ctx, services);
    const reply = replies.at(-1);
    if (reply?.t !== "routes") throw new Error("expected the pages after git status");
    expect(reply.routes.map((x) => x.path)).toEqual(["/", "/about", "/users/[id]"]);
    expect(reply.routes.at(-1)).toMatchObject({ source: "next", file: "app/users/[id]/page.tsx", dynamic: true });
    // never opened here, and new to git
    expect(reply.unseen).toEqual({
      "app/page.tsx": "new",
      "app/(marketing)/about/page.tsx": "new",
      "app/users/[id]/page.tsx": "new",
    });
  });

  test("a changed page's badge goes once you have had it open, and comes back when it changes again", async () => {
    const { services, ctx, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await Bun.write(`${main.path}/package.json`, JSON.stringify({ dependencies: { next: "15.0.0" } }));
    await Bun.write(`${main.path}/app/page.tsx`, "export default () => null;\n");
    await Bun.write(`${main.path}/app/pricing/page.tsx`, "export default () => null;\n");
    const moved: string[] = [];
    services.hub.on("pagesChanged", (id) => moved.push(id));
    const pages = async () =>
      services.routes.pages(main.id, (await services.worktrees.gitStatus(main.id)) ?? { files: [] });

    expect((await pages()).unseen).toEqual({ "app/page.tsx": "new", "app/pricing/page.tsx": "new" });
    // on screen, a page carries no badge
    await dispatch({ t: "visit", worktreeId: main.id, path: "/pricing" }, ctx, services);
    expect(services.routes.cached(main.id)?.unseen).toEqual({ "app/page.tsx": "new" });
    // left for the home page, it was remembered as it stood, so it is not news
    await dispatch({ t: "visit", worktreeId: main.id, path: "/" }, ctx, services);
    expect(services.routes.cached(main.id)?.unseen).toEqual({});
    expect(moved).toEqual([main.id, main.id]);
    // an edit after that is
    await Bun.write(`${main.path}/app/pricing/page.tsx`, "export default () => 'plans';\n");
    expect((await pages()).unseen).toEqual({ "app/pricing/page.tsx": "changed" });
    expect(services.state.seenOf(main.id)?.here).toBe("app/page.tsx");
    // written now, rather than by a timer that would outlive this test's temp directory
    services.routes.flush();
  });

  test("a manifest is read again only when it changes", async () => {
    const { services, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await Bun.write(`${main.path}/package.json`, JSON.stringify({ dependencies: { next: "15.0.0" } }));
    await Bun.write(`${main.path}/app/page.tsx`, "export default () => null;\n");
    const reads: string[] = [];
    const fs: RouteFs = {
      stat: async (p) => {
        const s = await Bun.file(p).stat();
        return { size: s.size, mtimeMs: s.mtimeMs };
      },
      read: async (p) => {
        reads.push(p);
        return new Uint8Array(await Bun.file(p).arrayBuffer());
      },
    };
    const routes = new RouteService({
      state: services.state,
      hub: services.hub,
      readable: (id) => services.worktrees.readable(id),
      fs,
    });
    const manifestReads = () => reads.filter((p) => p.endsWith("package.json")).length;
    await routes.pages(main.id, { files: [] });
    await routes.pages(main.id, { files: [] });
    expect(manifestReads()).toBe(1);
    await Bun.write(`${main.path}/package.json`, JSON.stringify({ dependencies: { next: "15.10.0" } }));
    // the edit shows in the status the pages are asked for, which is what sets a scan off again
    const edited = { files: [{ xy: " M", path: "package.json" }] };
    expect((await routes.pages(main.id, edited)).routes.map((x) => x.path)).toEqual(["/"]);
    expect(manifestReads()).toBe(2);
    // the same status again: nothing to scan for
    await routes.pages(main.id, edited);
    expect(manifestReads()).toBe(2);
  });

  test("a React Router app's pages come from its code, each named for the module it renders", async () => {
    const { services, ctx, replies, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await Bun.write(`${main.path}/package.json`, JSON.stringify({ dependencies: { "react-router-dom": "7.0.0" } }));
    await Bun.write(
      `${main.path}/src/main.tsx`,
      [
        'import { createBrowserRouter } from "react-router-dom";',
        'import Home from "./pages/Home";',
        'import About from "./pages/About";',
        "export const router = createBrowserRouter([",
        '  { path: "/", element: <Home /> },',
        '  { path: "about", element: <About /> },',
        '  { path: "users/:id", lazy: () => import("./pages/User") },',
        "]);",
      ].join("\n"),
    );
    for (const page of ["Home", "About", "User"]) {
      await Bun.write(`${main.path}/src/pages/${page}.tsx`, "export default () => null;\n");
    }
    await dispatch({ t: "subscribe", worktreeId: main.id }, ctx, services);
    const reply = replies.at(-1);
    if (reply?.t !== "routes") throw new Error("expected the pages after git status");
    expect(reply.routes.map((x) => `${x.path} ${x.file} ${x.source}`)).toEqual([
      "/ src/pages/Home.tsx react-router",
      "/about src/pages/About.tsx react-router",
      "/users/:id src/pages/User.tsx react-router",
    ]);
    // each page is its own module, so each new one says so
    expect(reply.unseen).toEqual({
      "src/pages/Home.tsx": "new",
      "src/pages/About.tsx": "new",
      "src/pages/User.tsx": "new",
    });
  });

  test("a tab that subscribes while a command runs is sent what its row holds, after the transcript", async () => {
    const { services, ctx, replies, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    // made by the first subscribe; a second socket is the tab that comes late
    await opened(task.id, ctx, services);
    const agent = agents.get(task.id)!;
    agent.note({ type: "tool-start", toolId: "c1", name: "Bash", input: { command: "make" }, kind: "execute" });
    Object.assign(agent, { output: () => [{ toolId: "c1", text: "cc main.c\n", replace: true }] });
    ctx.unsubscribe(task.id);
    replies.length = 0;
    await dispatch({ t: "subscribe", worktreeId: task.id }, ctx, services);
    const kinds = replies.map((m) => m.t);
    expect(kinds.indexOf("tool-output")).toBe(kinds.indexOf("backfill") + 1);
    expect(replies.find((m) => m.t === "tool-output")).toEqual({
      t: "tool-output",
      worktreeId: task.id,
      toolId: "c1",
      text: "cc main.c\n",
      replace: true,
    });
    // the output is on no transcript: the backfill holds the call and nothing it printed
    const backfill = replies.find((m) => m.t === "backfill");
    if (backfill?.t !== "backfill") throw new Error("expected a backfill");
    expect(backfill.events.some((e) => e.event.type === "tool-delta")).toBe(false);
  });

  test("an edit reaches a subscriber as a new tree state, and the same tree again sends nothing", async () => {
    const { services, ctx, replies, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await dispatch({ t: "subscribe", worktreeId: main.id }, ctx, services);
    const first = replies.find((m) => m.t === "git-status");
    if (first?.t !== "git-status") throw new Error("expected a git-status");
    const frames: number[] = [];
    services.hub.on("treeChanged", (id) => {
      const f = services.worktrees.tree.frame(id);
      if (f) frames.push(f.version);
    });
    await Bun.write(`${main.path}/note.txt`, "hello\n");
    services.hub.emit("filesChanged", main.id);
    await services.worktrees.settled();
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0]).toBeGreaterThan(first.version);
    expect(services.worktrees.tree.frame(main.id)?.files).toMatchObject([{ path: "note.txt", xy: "??" }]);
    const before = frames.length;
    services.hub.emit("filesChanged", main.id);
    await services.worktrees.settled();
    expect(frames.length).toBe(before);
  });

  test("subscribe registers the socket and replies backfill + queue + commands + git-status to the caller only", async () => {
    const { services, ctx, replies, broadcasts, subs, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await dispatch({ t: "subscribe", worktreeId: main.id }, ctx, services);
    expect(replies.map((m) => m.t)).toEqual(["backfill", "queue", "agent-commands", "git-status", "routes"]);
    expect(broadcasts.length).toBe(0);
    expect([...subs]).toEqual([main.id]);
    await dispatch({ t: "unsubscribe", worktreeId: main.id }, ctx, services);
    expect(subs.size).toBe(0);
  });

  test("subscribe alone starts nothing; view is what starts the worktree, and a hidden tab lets go", async () => {
    const { services, ctx, views, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    // opening the project starts nothing: main is cold, the way a restart leaves it
    await dispatch({ t: "subscribe", worktreeId: main.id }, ctx, services);
    await new Promise((res) => setTimeout(res, 50));
    expect(services.runtime.get(main.id)?.procs ?? null).toBeNull();
    await dispatch({ t: "view", worktreeId: main.id }, ctx, services);
    await new Promise((res) => setTimeout(res, 50));
    expect(services.runtime.get(main.id)?.procs).toBeTruthy();
    expect(services.idle.isViewed(main.id)).toBe(true);
    expect(services.state.worktree(main.id)?.viewedAt).toBeGreaterThan(0);
    await dispatch({ t: "view", worktreeId: null }, ctx, services);
    expect(views).toEqual([main.id, null]);
    expect(services.idle.isViewed(main.id)).toBe(false);
    // a view of something toyon has no record for is fine: nothing to start
    await dispatch({ t: "view", worktreeId: "nope" }, ctx, services);
  });

  test("a look at a chat tells its agent the chat was opened; a subscription alone does not", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "feature");
    await dispatch({ t: "subscribe", worktreeId: wt.id }, ctx, services);
    expect(agents.get(wt.id)?.opens).toBe(0);
    await dispatch({ t: "view", worktreeId: wt.id }, ctx, services);
    expect(agents.get(wt.id)?.opens).toBe(1);
    // a hidden tab looks at nothing
    await dispatch({ t: "view", worktreeId: null }, ctx, services);
    expect(agents.get(wt.id)?.opens).toBe(1);
  });

  test("subscribe to a discovered worktree streams its git status and starts nothing", async () => {
    const { services, ctx, replies, repo, agents } = make();
    await services.repos.register(repo);
    sh(repo, "git", "worktree", "add", "-q", "-b", "their-branch", join(dirname(repo), "theirs"), "main");
    services.worktrees.invalidateDiscovered();
    const found = (await services.worktrees.discovered())[0]!;
    await dispatch({ t: "subscribe", worktreeId: found.id }, ctx, services);
    expect(replies.map((m) => m.t)).toEqual(["backfill", "queue", "agent-commands", "git-status", "routes"]);
    expect(replies[0]).toMatchObject({ t: "backfill", events: [], log: [] });
    expect(services.runtime.get(found.id)).toBeUndefined();
    expect(agents.get(found.id)).toBeUndefined();
    await expect(dispatch({ t: "subscribe", worktreeId: "nope" }, ctx, services)).rejects.toBeInstanceOf(UserError);
  });

  test("subscribe with since gets the tail past it, marked; a since the transcript has not reached gets it whole", async () => {
    const { services, ctx, replies, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    const agent = agents.get(wt.id)!;
    agent.note({ type: "user-message", text: "tidy the footer", ts: 1 });
    agent.note({ type: "turn-start", ts: 2 });
    agent.note({ type: "text-delta", text: "on " });
    agent.note({ type: "text-delta", text: "it" });
    await dispatch({ t: "subscribe", worktreeId: wt.id, since: 1 }, ctx, services);
    // the run past the since, coalesced, with the raw seq it reaches
    expect(replies[0]).toMatchObject({
      t: "backfill",
      events: [{ seq: 2, event: { type: "text-delta", text: "on it" } }],
      after: 1,
      last: 3,
    });
    await dispatch({ t: "unsubscribe", worktreeId: wt.id }, ctx, services);
    replies.length = 0;
    await dispatch({ t: "subscribe", worktreeId: wt.id, since: 3 }, ctx, services);
    expect(replies[0]).toMatchObject({ t: "backfill", events: [], after: 3, last: 3 });
    await dispatch({ t: "unsubscribe", worktreeId: wt.id }, ctx, services);
    replies.length = 0;
    // a page holding more than the transcript has is holding some other chat: the whole of this one
    await dispatch({ t: "subscribe", worktreeId: wt.id, since: 7 }, ctx, services);
    expect(replies[0]).toMatchObject({ t: "backfill", last: 3 });
    expect(replies[0]).not.toHaveProperty("after");
    expect((replies[0] as { events: unknown[] }).events).toHaveLength(3);
  });

  test("subscribe to an archived worktree replies its chat in place; a message on restore goes to the agent", async () => {
    const { services, ctx, replies, subs, repo, agents, paths } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    // a commit of its own, so the remove keeps something to restore
    writeFileSync(join(wt.path, "done.txt"), "x\n");
    sh(wt.path, "git", "add", "done.txt");
    sh(wt.path, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "done");
    const said = { type: "user-message" as const, text: "tidy the footer", ts: 1 };
    writeFileSync(transcriptPathFor(paths.transcriptsDir, wt.id), `${JSON.stringify({ seq: 0, event: said })}\n`);
    await dispatch({ t: "archive-worktree", worktreeId: wt.id }, ctx, services);
    expect(services.state.worktree(wt.id)).toBeUndefined();
    replies.length = 0;
    await dispatch({ t: "subscribe", worktreeId: wt.id }, ctx, services);
    expect(replies.map((m) => m.t)).toEqual(["backfill", "queue", "agent-commands", "git-status"]);
    expect(replies[0]).toMatchObject({ t: "backfill", events: [{ seq: 0, event: said }], log: [], last: 0 });
    expect(replies[0]).not.toHaveProperty("after");
    // what it left in git, for the changes panel on its page, and a file of it read from there
    expect(replies[3]).toMatchObject({
      t: "git-status",
      version: 0,
      files: [],
      extras: { committed: [{ path: "done.txt" }] },
    });
    expect([...subs]).toEqual([wt.id]);
    replies.length = 0;
    await dispatch({ t: "read-file", worktreeId: wt.id, path: "done.txt", seq: 1 }, ctx, services);
    expect(replies[0]).toMatchObject({ t: "file-read", before: "", after: "x\n", version: null, writable: false });
    await dispatch({ t: "restore-worktree", archiveId: wt.id, message: { text: "and the header" } }, ctx, services);
    expect(services.state.worktree(wt.id)).toBeDefined();
    expect(agents.get(wt.id)?.sent.at(-1)).toMatchObject({ text: "and the header" });
  });

  test("a restore git refuses after listing the row hands the message back unsent, into the page's box", async () => {
    const { services, ctx, replies, repo } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    writeFileSync(join(wt.path, "done.txt"), "x\n");
    sh(wt.path, "git", "add", "done.txt");
    sh(wt.path, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "done");
    await dispatch({ t: "archive-worktree", worktreeId: wt.id }, ctx, services);
    await dispatch({ t: "set-draft", boxId: wt.id, text: "and the header", clientId: "tab1" }, ctx, services);
    sh(repo, "git", "update-ref", "-d", `refs/toyon/archive/${wt.id}`);
    replies.length = 0;
    await dispatch(
      { t: "restore-worktree", archiveId: wt.id, clientId: "tab1", message: { text: "and the header" }, boxId: wt.id },
      ctx,
      services,
    );
    expect(services.state.worktree(wt.id)).toBeUndefined();
    expect(services.worktrees.hasArchived(wt.id)).toBe(true);
    expect(services.drafts.text(wt.id)).toBe("and the header");
    expect(lastOf(replies, "unsent")).toMatchObject({ boxId: wt.id, text: "and the header" });
    expect(lastOf(replies, "error")).toBeUndefined();
  });

  test("a chat for a worktree archived under the box restores it and hands the message on", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    writeFileSync(join(wt.path, "done.txt"), "x\n");
    sh(wt.path, "git", "add", "done.txt");
    sh(wt.path, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "done");
    // the send lands while the archive is still under way: it waits for it, then brings it back
    const archiving = dispatch({ t: "archive-worktree", worktreeId: wt.id }, ctx, services);
    await dispatch({ t: "chat", worktreeId: wt.id, text: "one more thing" }, ctx, services);
    await archiving;
    expect(services.state.worktree(wt.id)).toBeDefined();
    expect(services.worktrees.hasArchived(wt.id)).toBe(false);
    expect(agents.get(wt.id)?.sent.at(-1)).toMatchObject({ text: "one more thing" });
  });

  test("a subscribe while the archive is under way gets the chat and makes no agent; a restore waits it out", async () => {
    const { services, ctx, replies, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    writeFileSync(join(wt.path, "done.txt"), "x\n");
    sh(wt.path, "git", "add", "done.txt");
    sh(wt.path, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "done");
    const agent = agents.get(wt.id)!;
    const said = { type: "user-message" as const, text: "tidy the footer", ts: 1 };
    agent.note(said);
    const archiving = dispatch({ t: "archive-worktree", worktreeId: wt.id }, ctx, services);
    replies.length = 0;
    // the page its archived row opens from the press: the chat the stopping agent holds, and no
    // status read in a directory that is leaving
    await dispatch({ t: "subscribe", worktreeId: wt.id }, ctx, services);
    expect(replies.map((m) => m.t)).toEqual(["backfill", "queue", "agent-commands"]);
    expect(replies[0]).toMatchObject({ t: "backfill", events: [{ seq: 0, event: said }], last: 0 });
    expect(agents.get(wt.id)).toBe(agent);
    expect(services.runtime.agentFor(wt.id)).toBeUndefined();
    // the page's restore, pressed meanwhile, is asked of the archive and not of the row going
    const restoring = dispatch({ t: "restore-worktree", archiveId: wt.id }, ctx, services);
    await archiving;
    await restoring;
    expect(services.state.worktree(wt.id)).toBeDefined();
    expect(services.worktrees.hasArchived(wt.id)).toBe(false);
    expect(existsSync(join(services.state.worktree(wt.id)!.path, "done.txt"))).toBe(true);
  });

  test("a worktree with no agent up is read from its chat file while it is archived", async () => {
    const { services, ctx, replies, repo, paths } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    await services.runtime.stop(wt.id);
    const said = { type: "user-message" as const, text: "tidy the footer", ts: 1 };
    writeFileSync(transcriptPathFor(paths.transcriptsDir, wt.id), `${JSON.stringify({ seq: 0, event: said })}\n`);
    const archiving = dispatch({ t: "archive-worktree", worktreeId: wt.id }, ctx, services);
    replies.length = 0;
    await dispatch({ t: "subscribe", worktreeId: wt.id }, ctx, services);
    expect(replies[0]).toMatchObject({ t: "backfill", events: [{ seq: 0, event: said }], last: 0 });
    await archiving;
    expect(services.worktrees.archivingTranscript(wt.id)).toBeNull();
  });

  test("the sweep archives a finished task git has nothing on, and keeps one with a file written", async () => {
    const HOUR = 60 * 60_000;
    const { services, repo } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const quiet = await services.worktrees.create(r.id, "answer a question");
    const wrote = await services.worktrees.create(r.id, "write a file");
    writeFileSync(join(wrote.path, "notes.txt"), "x\n");
    const finished = {
      lastTurn: { at: 1, end: "done" as const, facts: { turns: 1, edits: 0, toolErrors: 0 } },
      seenAt: 2,
      viewedAt: 0,
      promptedAt: 1,
    };
    for (const wt of [quiet, wrote]) Object.assign(services.state.worktree(wt.id)!, finished);
    // five rows sent to more recently, so the rail position alone keeps neither
    for (const n of [1, 2, 3, 4, 5]) {
      services.state.addWorktree({ ...quiet, ...finished, id: `newer${n}`, promptedAt: 100 + n, viewedAt: 9 * HOUR });
    }
    const sweep = new ArchiveSweep({
      state: services.state,
      viewed: () => false,
      busy: (id) => services.runtime.busy(id),
      drafts: services.drafts,
      worktrees: services.worktrees,
      now: () => 10 * HOUR,
      setInterval: () => null,
    });
    await sweep.sweep();
    expect(services.state.worktree(quiet.id)).toBeUndefined();
    expect(services.worktrees.archived(r.id).find((a) => a.id === quiet.id)?.auto).toBe("no changes, not opened in 2h");
    expect(services.state.worktree(wrote.id)).toBeDefined();
  });

  test("two archives of one worktree share a run", async () => {
    const { services, repo } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    const [a, b] = await Promise.all([
      services.worktrees.archiveWorktree(wt.id),
      services.worktrees.archiveWorktree(wt.id),
    ]);
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    expect(services.worktrees.archived(r.id).map((x) => x.id)).toEqual([wt.id]);
  });

  test("words typed into main's box while it stood in go to the spare that takes the row", async () => {
    const { services, ctx, repo } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    r.config = { run: { web: "true" } };
    const main = services.state.worktrees.find((x) => x.repoId === r.id && x.kind === "main")!;
    await dispatch({ t: "set-draft", boxId: main.id, text: "half a thought", clientId: "tab1" }, ctx, services);
    await services.worktrees.spare.ensure(r.id);
    const spare = services.state.worktrees.find((x) => x.repoId === r.id && x.kind === "spare")!;
    expect(services.drafts.text(spare.id)).toBe("half a thought");
    expect(services.drafts.text(main.id)).toBe("");
  });

  test("what is attached in a box moves with it, and the upload behind a chip is kept through the move", async () => {
    const { services, ctx, repo } = make();
    const uploads = services.attachments.uploads;
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    r.config = { run: { web: "true" } };
    const main = services.state.worktrees.find((x) => x.repoId === r.id && x.kind === "main")!;
    const up = await uploads.put("file", "text/plain", [Buffer.from("notes")]);
    const items = [{ kind: "file" as const, name: "notes.txt", ...up }];
    const told: Array<[string, number, string | undefined]> = [];
    services.hub.on("attachmentsChanged", (boxId, list, clientId) => told.push([boxId, list.length, clientId]));
    await dispatch({ t: "set-attachments", boxId: main.id, items, clientId: "tab1" }, ctx, services);
    expect(told).toEqual([[main.id, 1, "tab1"]]);
    // chips alone are a box written in: its worktree is not archived out from under them
    expect(services.drafts.has(main.id)).toBe(true);
    // main's box to the spare that takes the row
    await services.worktrees.spare.ensure(r.id);
    const spare = services.state.worktrees.find((x) => x.repoId === r.id && x.kind === "spare")!;
    expect(services.drafts.attachments(spare.id)).toEqual(items);
    expect(services.drafts.attachments(main.id)).toEqual([]);
    expect(uploads.path(up.upload)).not.toBeNull();
    // and back: a spare that goes hands its box to main
    services.drafts.set(spare.id, "with words");
    services.drafts.move(spare.id, main.id, true);
    expect(services.drafts.attachments(main.id)).toEqual(items);
    expect(services.drafts.text(main.id)).toBe("with words");
    expect(uploads.path(up.upload)).not.toBeNull();
    // the chip is taken off: no box names the upload any more and no message holds it, so it goes
    await dispatch({ t: "set-attachments", boxId: main.id, items: [], clientId: "tab1" }, ctx, services);
    expect(services.drafts.uploadIds()).toEqual([]);
    expect(uploads.path(up.upload)).toBeNull();
  });

  test("a message holds its uploads from arrival, and one naming an upload that is gone is refused", async () => {
    const { services, ctx, repo, agents } = make();
    const uploads = services.attachments.uploads;
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    await opened(task.id, ctx, services);
    const up = await uploads.put("file", "text/plain", [Buffer.from("notes")]);
    const items = [{ kind: "file" as const, name: "notes.txt", ...up }];
    await dispatch({ t: "set-attachments", boxId: task.id, items }, ctx, services);
    let heldAtSend = false;
    const agent = agents.get(task.id)!;
    const send = agent.send.bind(agent);
    agent.send = (text, opts) => {
      // the box has emptied by the time the agent is reached, as it does when a worktree is made first
      services.drafts.setAttachments(task.id, []);
      heldAtSend = uploads.path(up.upload) !== null;
      send(text, opts);
    };
    await dispatch({ t: "chat", worktreeId: task.id, text: "see", attachments: items }, ctx, services);
    expect(heldAtSend).toBe(true);
    expect(agent.sent.at(-1)?.attachments).toEqual(items);
    // the fake agent records nothing and holds nothing, so the handler's release is the last
    expect(uploads.path(up.upload)).toBeNull();
    await expect(
      dispatch({ t: "chat", worktreeId: task.id, text: "again", attachments: items }, ctx, services),
    ).rejects.toThrow("attach it again");
    expect(agent.sent.at(-1)?.text).toBe("see");
  });

  test("a send takes the box, and a refusal puts it back and says why with unsent", async () => {
    const { services, ctx, replies, repo } = make();
    const uploads = services.attachments.uploads;
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const main = await mainOf(services, repo);
    const up = await uploads.put("file", "text/plain", [Buffer.from("notes")]);
    const items = [{ kind: "file" as const, name: "notes.txt", ...up }];
    await dispatch({ t: "set-draft", boxId: main.id, text: " see this ", clientId: "tab1" }, ctx, services);
    await dispatch({ t: "set-attachments", boxId: main.id, items, clientId: "tab1" }, ctx, services);
    const told: Array<[string, string | undefined]> = [];
    services.hub.on("draftChanged", (_box, text, clientId) => told.push([text, clientId]));
    const sent = dispatch(
      { t: "chat", worktreeId: main.id, clientId: "tab1", text: "see this", attachments: items, boxId: main.id },
      ctx,
      services,
    );
    // taken as the frame arrives, before anything is awaited, with the upload held across the gap
    expect(services.drafts.has(main.id)).toBe(false);
    expect(uploads.path(up.upload)).not.toBeNull();
    // nothing runs on main: no agent took it, and the handler answers rather than throws
    await sent;
    expect(services.drafts.text(main.id)).toBe(" see this ");
    expect(services.drafts.attachments(main.id)).toEqual(items);
    // both under the sender's name: it emptied its own box, and acts on `unsent` alone
    expect(told).toEqual([
      ["", "tab1"],
      [" see this ", "tab1"],
    ]);
    expect(lastOf(replies, "unsent")).toEqual({
      t: "unsent",
      boxId: main.id,
      text: " see this ",
      items,
      message: "nothing runs on main: the plus starts a worktree for it",
    });
    expect(lastOf(replies, "error")).toBeUndefined();
    // named again by the box before the handler let go
    expect(uploads.path(up.upload)).not.toBeNull();
  });

  test("words typed since a refused send stay, and a chip whose upload is gone is not put back", async () => {
    const { services, ctx, replies, repo } = make();
    const uploads = services.attachments.uploads;
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const main = await mainOf(services, repo);
    const up = await uploads.put("file", "text/plain", [Buffer.from("notes")]);
    const here = { kind: "file" as const, name: "notes.txt", ...up };
    const lost = { kind: "file" as const, name: "old.log", upload: "nope", bytes: 3, text: true };
    services.drafts.set(main.id, "first");
    services.drafts.setAttachments(main.id, [here, lost]);
    // refused only once the service has been asked, which is a moment the person can type in
    const sent = dispatch(
      { t: "chat", worktreeId: main.id, text: "first", attachments: [here], boxId: main.id },
      ctx,
      services,
    );
    services.drafts.set(main.id, "second thought");
    await sent;
    expect(services.drafts.text(main.id)).toBe("second thought");
    expect(services.drafts.attachments(main.id)).toEqual([here]);
    expect(lastOf(replies, "unsent")).toMatchObject({ text: "first", items: [here] });
    // a message that names a missing upload is refused whole, before any service hears of it
    services.drafts.set(main.id, "");
    await dispatch(
      { t: "chat", worktreeId: main.id, text: "again", attachments: [here, lost], boxId: main.id },
      ctx,
      services,
    );
    expect(lastOf(replies, "unsent")?.message).toContain("attach it again");
    expect(services.drafts.attachments(main.id)).toEqual([here]);
  });

  test("a message an agent took leaves the box empty, and one that failed after is a plain error", async () => {
    const { services, ctx, replies, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    await opened(task.id, ctx, services);
    services.drafts.set(task.id, "and this");
    await dispatch({ t: "chat", worktreeId: task.id, text: "and this", boxId: task.id }, ctx, services);
    expect(agents.get(task.id)!.sent.at(-1)?.text).toBe("and this");
    expect(services.drafts.has(task.id)).toBe(false);
    expect(lastOf(replies, "unsent")).toBeUndefined();
    // delivered and then failed: the agent has the message, so the box does not get it back
    services.drafts.set(task.id, "once more");
    const send = services.worktrees.send.bind(services.worktrees);
    services.worktrees.send = async (id, msg) => {
      await send(id, msg);
      throw new UserError("moved nothing", { delivered: true });
    };
    await expect(
      dispatch({ t: "chat", worktreeId: task.id, text: "once more", boxId: task.id }, ctx, services),
    ).rejects.toThrow("moved nothing");
    expect(services.drafts.has(task.id)).toBe(false);
    expect(lastOf(replies, "unsent")).toBeUndefined();
  });

  test("a queued message taken back to edit fills the worktree's box, its upload kept", async () => {
    const { services, ctx, repo, agents } = make();
    const uploads = services.attachments.uploads;
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    await opened(task.id, ctx, services);
    const up = await uploads.put("file", "text/plain", [Buffer.from("notes")]);
    const items = [{ kind: "file" as const, name: "notes.txt", ...up }];
    const agent = agents.get(task.id)!;
    // the queue holds it, as a session does from the send
    uploads.hold([up.upload]);
    agent.queued = [{ text: "first" }, { text: "then this", attachments: items }];
    await dispatch({ t: "unqueue", worktreeId: task.id, index: 1, edit: true }, ctx, services);
    uploads.release([up.upload]);
    expect(agent.queued).toEqual([{ text: "first" }]);
    expect(services.drafts.text(task.id)).toBe("then this");
    expect(services.drafts.attachments(task.id)).toEqual(items);
    expect(uploads.path(up.upload)).not.toBeNull();
    // without `edit` the message just goes
    await dispatch({ t: "unqueue", worktreeId: task.id, index: 0 }, ctx, services);
    expect(agent.queued).toEqual([]);
    expect(services.drafts.text(task.id)).toBe("then this");
  });

  test("redraft rebuilds the box from a sent message: its words, and a fresh upload for what it carried", async () => {
    const { services, ctx, repo, agents } = make();
    const store = services.attachments;
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    await opened(task.id, ctx, services);
    const img = await store.uploads.put("image", "image/png", [Buffer.from("png bytes")]);
    // a picture of the preview, with the element it was taken with: the two come back as one thing
    const input = {
      kind: "image" as const,
      name: "shot.png",
      mimeType: "image/png" as const,
      width: 2,
      height: 1,
      shows: ["#buy"],
      drawn: "outline" as const,
    };
    const image = await store.put(task.id, 1, { ...input, upload: img.upload, bytes: img.bytes });
    const paste = await store.put(task.id, 1, { kind: "paste", text: "a long paste", name: "log.txt" });
    const agent = agents.get(task.id)!;
    agent.note({ type: "turn-start", ts: 1 });
    agent.note({ type: "user-message", text: "look at this", ts: 2, attachments: [image.ref, paste.ref] });
    await dispatch({ t: "redraft", worktreeId: task.id, seq: 1 }, ctx, services);
    expect(services.drafts.text(task.id)).toBe("look at this");
    const [again, text] = services.drafts.attachments(task.id);
    expect(again).toMatchObject({ ...input, bytes: 9 });
    // a new upload, so the message it came from keeps its own copy
    const upload = again?.kind === "image" ? again.upload : "";
    expect(upload).not.toBe(img.upload);
    expect(await Bun.file(store.uploads.path(upload)!).text()).toBe("png bytes");
    expect(text).toEqual({ kind: "paste", text: "a long paste", name: "log.txt" });
    // only a message the person sent can come back
    await expect(dispatch({ t: "redraft", worktreeId: task.id, seq: 0 }, ctx, services)).rejects.toThrow(
      "no longer in this chat",
    );
  });

  test("reveal-attachment shows the daemon's copy of what a sent message carried, and refuses one that is gone", async () => {
    const { services, ctx, repo } = make();
    const store = services.attachments;
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    const up = await store.uploads.put("file", "text/csv", [Buffer.from("a,b\n1,2\n")]);
    const stored = await store.put(task.id, 1, { kind: "file", name: "foo.csv", ...up });
    if (stored.kind !== "file") throw new Error("not a file");
    // Finder is not opened in a test: only that the right path reaches the reveal
    const revealed: string[] = [];
    services.files.revealPath = (path) => {
      revealed.push(path);
    };
    await dispatch({ t: "reveal-attachment", worktreeId: task.id, file: stored.ref.file }, ctx, services);
    expect(revealed).toEqual([stored.path]);
    await expect(
      dispatch({ t: "reveal-attachment", worktreeId: task.id, file: "2-gone.csv" }, ctx, services),
    ).rejects.toThrow("no longer on this machine");
    expect(revealed).toHaveLength(1);
  });

  test("copy-file puts a worktree's file or one outside it on the clipboard, and refuses one that is gone", async () => {
    const { services, ctx, repo } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    // the clipboard is not written in a test: only that the right path reaches it
    const clipped: string[] = [];
    services.files.clipPath = async (path) => {
      clipped.push(path);
    };
    writeFileSync(join(task.path, "repro.json"), "{}");
    await dispatch({ t: "copy-file", worktreeId: task.id, path: "repro.json" }, ctx, services);
    await expect(dispatch({ t: "copy-file", worktreeId: task.id, path: "gone.json" }, ctx, services)).rejects.toThrow(
      "gone.json is no longer there",
    );
    await expect(
      dispatch({ t: "copy-file", worktreeId: task.id, path: "../../etc/hosts" }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
    const outside = join(mkdtempSync(join(tmpdir(), "toyon-clip-")), "out.csv");
    writeFileSync(outside, "a,b\n");
    await dispatch({ t: "copy-file-path", path: outside }, ctx, services);
    await expect(dispatch({ t: "copy-file-path", path: `${outside}.gone` }, ctx, services)).rejects.toThrow(
      "does not exist",
    );
    // both arrive as the disk names them, past the temp folder's symlink
    expect(clipped).toEqual([realpathSync(join(task.path, "repro.json")), realpathSync(outside)]);
    rmSync(dirname(outside), { recursive: true, force: true });
  });

  test("reveal-transcript shows the chat's file once something is written to it", async () => {
    const { services, ctx, repo, paths } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    const revealed: string[] = [];
    services.files.revealPath = (path) => {
      revealed.push(path);
    };
    // nothing said yet: the row carries no file, so the shell offers none, and the daemon refuses
    // the press a stale menu could still make
    const rowFile = () => services.worktrees.rows().find((w) => w.id === task.id)?.transcript;
    expect(rowFile()).toBeUndefined();
    await expect(dispatch({ t: "reveal-transcript", worktreeId: task.id }, ctx, services)).rejects.toThrow(
      "nothing has been written",
    );
    const file = transcriptPathFor(paths.transcriptsDir, task.id);
    writeFileSync(file, `${JSON.stringify({ seq: 0, event: { type: "user-message", text: "hi", ts: 1 } })}\n`);
    expect(rowFile()).toBe(file);
    await dispatch({ t: "reveal-transcript", worktreeId: task.id }, ctx, services);
    expect(revealed).toEqual([file]);
    // archived, the chat moved under the archive and the same id finds it there
    await dispatch({ t: "archive-worktree", worktreeId: task.id }, ctx, services);
    const kept = services.worktrees.archivedChats(r.id).find((a) => a.id === task.id)?.transcript;
    if (!kept) throw new Error("the archive kept no chat");
    await dispatch({ t: "reveal-transcript", worktreeId: task.id }, ctx, services);
    expect(revealed).toEqual([file, kept]);
    await expect(dispatch({ t: "reveal-transcript", worktreeId: "nobody" }, ctx, services)).rejects.toThrow(
      "nothing has been written",
    );
  });

  test("a first keystroke on the plus warms its agent once; an empty box, a task's box and a spare still warming do not", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    r.config = { run: { web: "true" } };
    const task = await services.worktrees.create(r.id, "a task");
    await services.worktrees.spare.ensure(r.id);
    const spare = services.state.worktrees.find((x) => x.repoId === r.id && x.kind === "spare")!;
    const agent = agents.get(spare.id)!;
    await dispatch({ t: "set-draft", boxId: spare.id, text: "   ", clientId: "tab1" }, ctx, services);
    expect(agent.warms).toBe(0);
    await dispatch({ t: "set-draft", boxId: spare.id, text: "f", clientId: "tab1" }, ctx, services);
    await dispatch({ t: "set-draft", boxId: spare.id, text: "fi", clientId: "tab1" }, ctx, services);
    expect(agent.warms).toBe(1);
    expect(agent.runningAgent).toBe("claude");
    await dispatch({ t: "set-draft", boxId: task.id, text: "x", clientId: "tab1" }, ctx, services);
    expect(agents.get(task.id)?.warms ?? 0).toBe(0);
    // a spare the pool no longer counts as ready (its warm-up rolled back, say) is not started
    await services.worktrees.spare.claim(r.id, "x", undefined, {}, async () => {});
    await services.worktrees.spare.ensure(r.id);
    const next = services.state.worktrees.find((x) => x.repoId === r.id && x.kind === "spare")!;
    expect(next.id).not.toBe(spare.id);
    await dispatch({ t: "set-draft", boxId: next.id, text: "g", clientId: "tab1" }, ctx, services);
    expect(agents.get(next.id)?.warms).toBe(1);
  });

  test("set-draft is kept and told with its writer, an archive keeps it, and deleting the archive drops it", async () => {
    const { services, ctx, repo } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    const told: Array<[string, string, string | undefined]> = [];
    let rows = 0;
    services.hub.on("draftChanged", (boxId, text, clientId) => told.push([boxId, text, clientId]));
    services.hub.on("worktreesChanged", () => rows++);
    await dispatch({ t: "set-draft", boxId: wt.id, text: "half a thought", clientId: "tab1" }, ctx, services);
    expect(told).toEqual([[wt.id, "half a thought", "tab1"]]);
    expect(rows).toBe(0);
    await dispatch({ t: "archive-worktree", worktreeId: wt.id }, ctx, services);
    expect(services.drafts.all()).toEqual({ [wt.id]: "half a thought" });
    await dispatch({ t: "delete-archived", archiveId: wt.id }, ctx, services);
    expect(services.drafts.all()).toEqual({});
    expect(told.at(-1)).toEqual([wt.id, "", undefined]);
  });

  test("a discovered worktree scans its design system, and its agent actions say to take it over", async () => {
    const { services, ctx, replies, repo } = make();
    await services.repos.register(repo);
    const theirs = join(dirname(repo), "theirs");
    sh(repo, "git", "worktree", "add", "-q", "-b", "their-branch", theirs, "main");
    await Bun.write(`${theirs}/src/styles.css`, ":root { --accent: #6fae5f }");
    services.worktrees.invalidateDiscovered();
    const found = (await services.worktrees.discovered())[0]!;
    await dispatch({ t: "design-scan", worktreeId: found.id }, ctx, services);
    const reply = replies.at(-1);
    if (reply?.t !== "design-index") throw new Error("expected a design-index reply");
    expect(reply.index.tokens.map((t) => t.name)).toEqual(["--accent"]);
    // the pane it opens with is the same one the running worktrees get, so the refusal it can
    // reach from there names the way out rather than calling the worktree unknown
    await expect(dispatch({ t: "chat", worktreeId: found.id, text: "hi" }, ctx, services)).rejects.toThrow(
      /take it over/,
    );
  });

  test("search-refs lists the repo's open branches even when the PR list fails, and open-ref makes a row", async () => {
    const { services, ctx, replies, repo } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    // parked has a commit main does not; landed has nothing main lacks, so it is hidden until named
    sh(repo, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "parked work");
    sh(repo, "git", "branch", "parked", "main");
    sh(repo, "git", "reset", "-q", "--hard", "HEAD~1");
    sh(repo, "git", "branch", "landed", "main");
    await dispatch({ t: "search-refs", repoId: r.id, query: "" }, ctx, services);
    const reply = replies.at(-1);
    if (reply?.t !== "refs") throw new Error("expected a refs reply");
    expect(reply.query).toBe("");
    expect(reply.refs.map((h) => `${h.kind}:${h.ref}`)).toEqual(["branch:parked"]);
    await dispatch({ t: "search-refs", repoId: r.id, query: "land" }, ctx, services);
    const found = replies.at(-1);
    if (found?.t !== "refs") throw new Error("expected a refs reply");
    expect(found.refs[0]).toMatchObject({ kind: "branch", ref: "landed", merged: true });
    await dispatch({ t: "open-ref", repoId: r.id, kind: "branch", ref: "parked", clientId: "tab" }, ctx, services);
    const wt = services.state.worktrees.find((x) => x.branch === "parked");
    expect(wt).toMatchObject({ kind: "worktree", createdBy: "tab", from: { kind: "branch", ref: "parked" } });
  });

  test("search-chats finds what a chat said, and still finds it once the worktree is archived", async () => {
    const { services, ctx, replies, repo, paths } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    // a commit of its own, so the remove keeps the worktree in the archive
    writeFileSync(join(wt.path, "done.txt"), "x\n");
    sh(wt.path, "git", "add", "done.txt");
    sh(wt.path, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "done");
    const said = { type: "user-message" as const, text: "Tidy the footer links", ts: 1 };
    writeFileSync(transcriptPathFor(paths.transcriptsDir, wt.id), `${JSON.stringify({ seq: 0, event: said })}\n`);
    await dispatch({ t: "archive-worktree", worktreeId: wt.id }, ctx, services);
    await dispatch({ t: "search-chats", repoId: r.id, query: "footer" }, ctx, services);
    const reply = replies.at(-1);
    if (reply?.t !== "chat-hits") throw new Error("expected a chat-hits reply");
    expect(reply).toMatchObject({ query: "footer", truncated: false, asks: { [wt.id]: "Tidy the footer links" } });
    expect(reply.hits).toEqual([
      {
        worktreeId: wt.id,
        archived: true,
        seq: 0,
        role: "user",
        text: "Tidy the footer links",
        match: [[9, 6]],
        ts: 1,
      },
    ]);
  });

  test("settings written in a new project's first worktree are its config, and only that worktree runs them", async () => {
    const { services, repo, procs } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = true;
    const wt = await services.worktrees.create(r.id, "make a site");
    await Bun.write(join(wt.path, "toyon.json"), JSON.stringify({ run: { web: "vite --port $PORT" } }));
    services.hub.emit("agent", wt.id, 0, { type: "turn-end", stopReason: "end_turn", ts: 0 });
    expect(r).toMatchObject({ needsSetup: false, config: { run: { web: "vite --port $PORT" } } });
    await until(() => procs.get(wt.id)?.started.some((p) => p.command === "vite --port $PORT") ?? false);
    // main has none of the scaffold the command needs until the worktree lands
    const main = services.state.worktrees.find((x) => x.repoId === r.id && x.kind === "main")!;
    expect(procs.get(main.id)?.started ?? []).toEqual([]);
  });

  test("sync-main over uncommitted work that no longer fits asks the agent, naming the files, with the work as it was", async () => {
    const { services, ctx, replies, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "feature");
    await Bun.write(join(wt.path, "README.md"), "mine, uncommitted\n");
    writeFileSync(join(repo, "README.md"), "main's\n");
    sh(repo, "git", "commit", "-qam", "main moves");
    await dispatch({ t: "sync-main", worktreeId: wt.id }, ctx, services);
    // no step on the chat shows the clash, so the ask carries the files itself
    expect(replies.find((m) => m.t === "shipped")).toMatchObject({ ok: false, asked: true });
    expect(agents.get(wt.id)?.sent.at(-1)).toMatchObject({
      text: expect.stringMatching(/^Rebase this branch onto main .*uncommitted changes, in README\.md\.$/),
      asked: { kind: "news", why: "to resolve the conflicts between the uncommitted changes and main" },
    });
    expect(readFileSync(join(wt.path, "README.md"), "utf8")).toBe("mine, uncommitted\n");
  });

  test("a sync that conflicts asks the agent for the rebase toyon's own branch is synced by, never a merge", async () => {
    const { services, ctx, replies, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "feature");
    writeFileSync(join(wt.path, "README.md"), "theirs\n");
    sh(wt.path, "git", "commit", "-qam", "theirs");
    writeFileSync(join(repo, "README.md"), "ours\n");
    sh(repo, "git", "commit", "-qam", "ours");
    await dispatch({ t: "sync-main", worktreeId: wt.id }, ctx, services);
    // the agent has it as Toyon's own message, and the frame says there is nothing left to draw
    expect(replies.find((m) => m.t === "shipped")).toMatchObject({ ok: false, asked: true });
    expect(agents.get(wt.id)?.sent.at(-1)).toMatchObject({
      text: expect.stringMatching(/^Rebase this branch onto main /),
      asked: { kind: "news", why: "to rebase onto main and resolve the conflicts" },
    });
  });

  test("fix hands a failed command's row to the agent, and only a row the daemon marked", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "feature");
    const failed = await services.exec.exec(wt.id, "echo 2 tests failed; exit 1");
    const agent = agents.get(wt.id)!;
    // a command that failed is offered, never sent: many fail on purpose
    expect(agent.sent.filter((m) => m.asked)).toEqual([]);
    await dispatch({ t: "fix", worktreeId: wt.id, toolId: failed.toolId }, ctx, services);
    expect(agent.sent.at(-1)).toMatchObject({
      text: expect.stringContaining("The user ran `echo 2 tests failed; exit 1` and it failed"),
      asked: { kind: "command", why: "`echo 2 tests failed; exit 1` failed", toolId: failed.toolId },
      context: ["The command that failed, and what it printed:\n$ echo 2 tests failed; exit 1\n2 tests failed"],
    });
    // a command that passed has no offer to press, whatever a client sends
    const passed = await services.exec.exec(wt.id, "true");
    await expect(dispatch({ t: "fix", worktreeId: wt.id, toolId: passed.toolId }, ctx, services)).rejects.toThrow(
      "nothing to fix on that row",
    );
    expect(agent.sent.filter((m) => m.asked)).toHaveLength(1);
  });

  test("an agent's picture of its own page is asked of a tab and answered through its upload", async () => {
    const { services, ctx, repo } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "feature");
    const shots = services.shots as ShotTool;
    const asks: ShotAsk[] = [];
    // the socket layer's part: one tab, once it is open, asked unless it already said no
    let open = false;
    services.hub.on("pageShotAsk", (id, ask, pick, sent) => {
      const mine = open && id === wt.id && !pick.tried.has(ctx.socket);
      if (mine) {
        pick.tried.add(ctx.socket);
        asks.push(ask);
      }
      sent(mine ? ctx.socket : null);
    });
    // no tab is open: nobody is asked
    expect((await shots.call(wt.id, {})).isError).toBe(true);
    expect(asks).toEqual([]);
    open = true;
    /** the ask a call has sent, once it has: the tool looks to the worktree's commands first */
    const asked = async (n: number) => {
      for (let i = 0; i < 50 && asks.length < n; i++) await new Promise((r) => setTimeout(r, 1));
    };
    // the tab draws nothing
    const missed = shots.call(wt.id, {});
    await asked(1);
    await dispatch({ t: "shot-failed", ask: asks[0]!.ask, why: "none", reason: "There is no picture." }, ctx, services);
    expect(await missed).toEqual({ text: "There is no picture.", isError: true });
    // the tab draws, uploads and names the upload
    const call = shots.call(wt.id, { path: "/a", measure: ["#save"] });
    await asked(2);
    expect(asks[1]).toEqual({ ask: asks[1]!.ask, path: "/a", measure: ["#save"] });
    const uploads = services.attachments.uploads;
    const up = await uploads.put("image", "image/png", [Buffer.from("png bytes")]);
    await dispatch(
      {
        t: "shot-taken",
        ask: asks[1]!.ask,
        upload: up.upload,
        page: "/a",
        agent: true,
        width: 800,
        height: 600,
        leftOut: [],
        // what the page read reaches the tool with the picture it came with
        measured: { view: [400, 300], of: [{ found: 0 }] },
      },
      ctx,
      services,
    );
    expect(await call).toEqual({
      text: "The part on screen of your page at /a, 800 by 600 pixels.\nMeasured in CSS pixels of the page, from the top left of the part on screen, which is 400 by 300. These are not the picture's pixels: press a measured element with `on`.\n`#save` names nothing on the page.",
      images: [{ data: Buffer.from("png bytes").toString("base64"), mimeType: "image/png" }],
    });
    expect(uploads.path(up.upload)).toBeNull();
  });

  test("what the page threw is held by the daemon for the next message, and a page starting over forgets it", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "feature");
    const agent = agents.get(wt.id)!;
    const held = services.pageErrors as PageErrorService;
    await dispatch({ t: "page-error", worktreeId: wt.id, message: "boom (src/a.tsx:1)" }, ctx, services);
    expect(held.recent(wt.id)).toEqual(["boom (src/a.tsx:1)"]);
    // nothing goes on the chat for it: the agent hears it behind the next message
    expect(agent.recorded.map((e) => e.type)).not.toContain("page-error");
    await dispatch({ t: "page-loaded", worktreeId: wt.id }, ctx, services);
    expect(held.recent(wt.id)).toEqual([]);
    // what the agent's own page threw is held apart, and is not what the next message says
    await dispatch({ t: "page-error", worktreeId: wt.id, message: "agent boom", agent: true }, ctx, services);
    expect(held.recent(wt.id)).toEqual([]);
    expect(held.ambient(wt.id)).toBeUndefined();
    expect(held.recent(wt.id, true)).toEqual(["agent boom"]);
    await dispatch({ t: "page-loaded", worktreeId: wt.id, agent: true }, ctx, services);
    expect(held.recent(wt.id, true)).toEqual([]);
  });

  test("continue sends the agent on after a stop, and only when the chat ends on one", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "feature");
    const agent = agents.get(wt.id)!;
    services.state.worktree(wt.id)!.promptedAt = 1;
    await expect(dispatch({ t: "continue", worktreeId: wt.id }, ctx, services)).rejects.toThrow(
      "nothing to go on from",
    );
    // a refused press is not a send, so the row's place on the rail holds
    expect(services.state.worktree(wt.id)?.promptedAt).toBe(1);
    agent.note({ type: "turn-end", stopReason: "interrupted", ts: 1 });
    await dispatch({ t: "continue", worktreeId: wt.id }, ctx, services);
    expect(agent.sent.at(-1)).toMatchObject({
      text: expect.stringContaining("Your last turn was stopped before it finished"),
      asked: { kind: "stopped", why: "to go on after the stop" },
    });
    // going on is the person's message, so the row moves up the rail like a send's
    expect(services.state.worktree(wt.id)?.promptedAt).toBeGreaterThan(1);
  });

  test("chat hands the text, context and attachments to the agent", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    await opened(task.id, ctx, services);
    const pick = {
      kind: "pick" as const,
      component: "App",
      file: "src/App.tsx",
      line: 3,
      callFile: "src/main.tsx",
      callLine: 9,
      tag: "div",
      selector: "div",
      text: "",
      html: "<div></div>",
    };
    const before = services.state.worktree(task.id)?.promptedAt ?? 0;
    await dispatch(
      { t: "chat", worktreeId: task.id, text: "hi", context: ["ctx"], attachments: [pick] },
      ctx,
      services,
    );
    expect(agents.get(task.id)?.sent.at(-1)).toEqual({ text: "hi", context: ["ctx"], attachments: [pick] });
    // a send is what moves a row up the rail
    expect(services.state.worktree(task.id)?.promptedAt).toBeGreaterThanOrEqual(before);
    expect(services.state.worktree(task.id)?.promptedAt).toBeGreaterThan(0);
  });

  test("chat and exec on main are refused: work never runs in the main checkout", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id && x.kind === "main")!;
    await opened(main.id, ctx, services);
    await expect(dispatch({ t: "chat", worktreeId: main.id, text: "hi" }, ctx, services)).rejects.toThrow(
      "nothing runs on main",
    );
    await expect(dispatch({ t: "exec", worktreeId: main.id, command: "ls" }, ctx, services)).rejects.toThrow(
      "nothing runs on main",
    );
    expect(agents.get(main.id)?.sent ?? []).toEqual([]);
    expect(agents.get(main.id)?.recorded ?? []).toEqual([]);
    expect(services.state.worktree(main.id)?.promptedAt).toBeUndefined();
  });

  test("chat images reach the agent as sent; the schema refuses formats the models do not take", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    await opened(task.id, ctx, services);
    const img = {
      kind: "image" as const,
      name: "a.png",
      mimeType: "image/png" as const,
      upload: (await services.attachments.uploads.put("image", "image/png", [Buffer.from("PNG")])).upload,
      bytes: 3,
      width: 2,
      height: 1,
    };
    await dispatch({ t: "chat", worktreeId: task.id, text: "see", attachments: [img] }, ctx, services);
    expect(agents.get(task.id)?.sent.at(-1)?.attachments).toEqual([img]);
    const bad = clientMsgSchema.safeParse({
      t: "chat",
      worktreeId: "w",
      text: "x",
      attachments: [{ ...img, mimeType: "image/svg+xml" }],
    });
    expect(bad.success).toBe(false);
  });

  test("create-worktree with carry moves main's changes, new files included, and leaves main clean", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const readme = readFileSync(join(repo, "README.md"), "utf8");
    writeFileSync(join(repo, "README.md"), `${readme}started by hand\n`);
    writeFileSync(join(repo, "notes.txt"), "a new file\n");
    // without a move the files stay, and the agent is told they are not in its tree, by the count
    // the rail last read for main
    services.worktrees.rows();
    await services.worktrees.settled();
    await dispatch({ t: "create-worktree", repoId: r.id, prompt: "unrelated", context: ["ctx"] }, ctx, services);
    const fresh = services.state.worktrees.find((x) => x.kind === "worktree")!;
    expect(existsSync(join(fresh.path, "notes.txt"))).toBe(false);
    expect(readFileSync(join(repo, "notes.txt"), "utf8")).toBe("a new file\n");
    expect(agents.get(fresh.id)?.sent[0]?.context).toEqual([
      "ctx",
      "main has 2 uncommitted files the person chose to leave there. This worktree does not have them.",
    ]);

    await dispatch({ t: "create-worktree", repoId: r.id, prompt: "finish it", carry: true }, ctx, services);
    const made = services.state.worktrees.find((x) => x.kind === "worktree" && x.id !== fresh.id)!;
    expect(readFileSync(join(made.path, "README.md"), "utf8")).toBe(`${readme}started by hand\n`);
    expect(readFileSync(join(made.path, "notes.txt"), "utf8")).toBe("a new file\n");
    expect(readFileSync(join(repo, "README.md"), "utf8")).toBe(readme);
    expect(existsSync(join(repo, "notes.txt"))).toBe(false);
    // the agent's first look is at the tree with the changes in it, and it is told so
    expect(agents.get(made.id)?.sent[0]?.text).toBe("finish it");
    expect(agents.get(made.id)?.sent[0]?.context).toEqual([
      "This worktree started with 2 uncommitted files the person moved here from main by hand. They are part of the task, not something to clean up.",
    ]);
    // a clean main says nothing
    await dispatch({ t: "create-worktree", repoId: r.id, prompt: "next" }, ctx, services);
    const next = services.state.worktrees.find((x) => x.kind === "worktree" && x.id !== fresh.id && x.id !== made.id)!;
    expect(agents.get(next.id)?.sent[0]?.context).toBeUndefined();
  });

  test("set-proc-source moves a worktree's page to a command's remote and back; the frame that picked a profile is gone", async () => {
    const { services, ctx, repo } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    r.config = {
      run: {
        web: "true",
        api: { cmd: "true", paths: ["server/**"], remotes: { stage: "https://api.stage.example.com" } },
      },
    };
    r.tier = { api: { paths: ["server/**"] } };
    services.state.save();
    await dispatch({ t: "create-worktree", repoId: r.id, prompt: "x" }, ctx, services);
    const made = services.state.worktrees.find((x) => x.kind === "worktree")!;
    const move = (source: "main" | "here" | { remote: string }) =>
      dispatch({ t: "set-proc-source", worktreeId: made.id, name: "api", source }, ctx, services);
    await move({ remote: "stage" });
    expect(services.state.requireWorktree(made.id).sources).toEqual({ api: { at: { remote: "stage" } } });
    await expect(move({ remote: "prod" })).rejects.toBeInstanceOf(UserError);
    await move("main");
    expect(services.state.requireWorktree(made.id).sources).toBeUndefined();
    expect(parseClientMsg({ t: "set-worktree-profile", worktreeId: made.id, profile: "x" }).ok).toBe(false);
  });

  test("create-worktree forwards the agent and takes the agent's picks; set-default-agent and the picks validate and persist", async () => {
    const { services, ctx, broadcasts, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    // what the composer picked for new worktrees of the agent is on its record at birth
    const pick = (agent: string, field: "model" | "effort", value: string) =>
      dispatch({ t: "set-agent-pick", agent, field, value }, ctx, services);
    await expect(pick("nope", "model", "big")).rejects.toBeInstanceOf(UserError);
    await pick("codex", "effort", "high");
    await pick("codex", "model", "big");
    await pick("codex", "model", "");
    expect(services.state.picks("codex")).toEqual({ effort: "high" });
    // the repo's picks the same way, behind what the frame names
    await dispatch({ t: "set-repo-pick", repoId: r.id, field: "mode", value: "plan" }, ctx, services);
    expect(services.state.requireRepo(r.id).picks).toEqual({ mode: "plan" });
    await dispatch(
      {
        t: "create-worktree",
        repoId: r.id,
        prompt: "x",
        agent: "codex",
        mode: "ask",
        attachments: [{ kind: "paste", text: "p" }],
      },
      ctx,
      services,
    );
    const made = services.state.worktrees.find((x) => x.kind === "worktree")!;
    expect(made.agent).toBe("codex");
    expect(made.mode).toBe("ask");
    expect(made.effort).toBe("high");
    expect(made.model).toBeUndefined();
    await dispatch({ t: "create-worktree", repoId: r.id, prompt: "y" }, ctx, services);
    const second = services.state.worktrees.find((x) => x.kind === "worktree" && x.id !== made.id)!;
    expect(second.mode).toBe("plan");
    // the first message's attachments reach the agent like a chat's do
    expect(agents.get(made.id)?.sent[0]?.attachments).toEqual([{ kind: "paste", text: "p" }]);
    await dispatch({ t: "set-worktree-effort", worktreeId: made.id, effort: "" }, ctx, services);
    expect(services.state.worktree(made.id)?.effort).toBeUndefined();
    await dispatch({ t: "set-worktree-mode", worktreeId: made.id, mode: "plan" }, ctx, services);
    expect(services.state.worktree(made.id)?.mode).toBe("plan");
    // the agent is told at once, so a turn already running takes the mode; the same mode again says nothing
    expect(agents.get(made.id)?.modeChanges).toBe(1);
    await dispatch({ t: "set-worktree-mode", worktreeId: made.id, mode: "plan" }, ctx, services);
    expect(agents.get(made.id)?.modeChanges).toBe(1);
    await dispatch({ t: "set-worktree-model", worktreeId: made.id, model: "big" }, ctx, services);
    expect(services.state.worktree(made.id)?.model).toBe("big");
    await dispatch({ t: "set-worktree-model", worktreeId: made.id, model: "" }, ctx, services);
    expect(services.state.worktree(made.id)?.model).toBeUndefined();
    await expect(dispatch({ t: "set-default-agent", agent: "nope" }, ctx, services)).rejects.toBeInstanceOf(UserError);
    await dispatch({ t: "set-default-agent", agent: "codex" }, ctx, services);
    expect(services.state.defaultAgent).toBe("codex");
    // the hub fans out to the socket layer, which tests do not wire; the handler's job ends at the emit
    expect(broadcasts.length).toBe(0);
  });

  test("set-default-agent takes an agent that is not on disk, and the choice starts its fetch", async () => {
    const { services, ctx, paths } = make();
    const calls: string[] = [];
    // offline, so nothing lands: the fetch being asked for is what is under test
    const agents = new AgentRegistry(BUILTIN_AGENTS, paths.agentsDir, async (_dir, pkg) => {
      calls.push(pkg);
      return { ok: false, err: "registry unreachable" };
    });
    expect(() => agents.require("codex")).toThrow("Codex is not ready: not installed");
    await dispatch({ t: "set-default-agent", agent: "codex" }, ctx, { ...services, agents });
    expect(services.state.defaultAgent).toBe("codex");
    await until(() => calls.length === 1);
    expect(calls).toEqual(["@agentclientprotocol/codex-acp"]);
    // one nothing here can make run is still refused, and the default stays
    const boxed = new AgentRegistry(BUILTIN_AGENTS, paths.agentsDir, undefined, undefined, {
      problem: () => "its sandbox needs bubblewrap",
    });
    await expect(
      dispatch({ t: "set-default-agent", agent: "claude" }, ctx, { ...services, agents: boxed }),
    ).rejects.toThrow("Claude Code is not ready: its sandbox needs bubblewrap");
    expect(services.state.defaultAgent).toBe("codex");
  });

  test("agent-auth: an agent method just runs; a terminal method runs as the login stream", async () => {
    const { services, ctx, replies, terminals, agents, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await opened(main.id, ctx, services);
    const agent = agents.get(main.id)!;
    await dispatch({ t: "agent-auth", worktreeId: main.id, methodId: "api-key", apiKey: "sk-1" }, ctx, services);
    expect(agent.auths).toEqual([["api-key", "sk-1"]]);
    // the login starts with no pane open, and the tab replays what it printed
    await dispatch({ t: "agent-auth", worktreeId: main.id, methodId: "terminal" }, ctx, services);
    const login = terminals.get(main.id)![0]!;
    expect(login.opts.file).toBe("/bin/login");
    expect(login.opts.args).toEqual(["--now"]);
    expect(login.opts.env.NO_BROWSER).toBe("1");
    login.emit("visit the link\n");
    await dispatch({ t: "term-open", worktreeId: main.id, stream: LOGIN_STREAM, cols: 80, rows: 24 }, ctx, services);
    expect(replies.at(-1)).toMatchObject({
      t: "term-snapshot",
      stream: LOGIN_STREAM,
      data: "visit the link\n",
      alive: true,
    });
    await dispatch({ t: "term-input", worktreeId: main.id, stream: LOGIN_STREAM, data: "code\r" }, ctx, services);
    expect(login.writes).toEqual(["code\r"]);
    login.exit(0);
    expect(agent.logins).toBe(1);
    await dispatch({ t: "agent-retry", worktreeId: main.id }, ctx, services);
    expect(agent.retries).toBe(1);
  });

  test("ask answers route to the worktree's agent, skip included", async () => {
    const { services, ctx, agents, repo } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await opened(main.id, ctx, services);
    const agent = agents.get(main.id)!;
    const answers = [{ selected: ["a"], note: "but only for now" }];
    const before = Date.now();
    await dispatch({ t: "agent-answer", worktreeId: main.id, askId: "k1", answers }, ctx, services);
    // an answer moves the row up the rail the way a send does
    expect(services.state.worktree(main.id)?.promptedAt).toBeGreaterThanOrEqual(before);
    await dispatch({ t: "agent-answer", worktreeId: main.id, askId: "k2" }, ctx, services);
    const decided = Date.now();
    await dispatch({ t: "agent-decide", worktreeId: main.id, askId: "k3", choiceId: "cancel" }, ctx, services);
    expect(services.state.worktree(main.id)?.promptedAt).toBeGreaterThanOrEqual(decided);
    expect(agent.answered).toEqual([
      ["k1", { kind: "answers", answers }, undefined],
      // no answers is the skip button, and the daemon must be able to tell it from an empty pick
      ["k2", { kind: "answers", answers: undefined }, undefined],
      ["k3", { kind: "choice", choiceId: "cancel" }, undefined],
    ]);
  });

  test("an answer with chips takes the card's box and hands them on behind the answer", async () => {
    const { services, ctx, agents, repo, replies } = make();
    const uploads = services.attachments.uploads;
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await opened(main.id, ctx, services);
    const agent = agents.get(main.id)!;
    const up = await uploads.put("file", "text/plain", [Buffer.from("notes")]);
    const items = [{ kind: "file" as const, name: "notes.txt", ...up }];
    await dispatch({ t: "set-attachments", boxId: "card:k1", items, clientId: "tab1" }, ctx, services);
    const answers = [{ selected: ["a"] }];
    await dispatch(
      {
        t: "agent-answer",
        worktreeId: main.id,
        askId: "k1",
        answers,
        attachments: items,
        boxId: "card:k1",
        clientId: "tab1",
      },
      ctx,
      services,
    );
    expect(agent.answered).toEqual([["k1", { kind: "answers", answers }, { attachments: items }]]);
    expect(services.drafts.attachments("card:k1")).toEqual([]);
    expect(lastOf(replies, "unsent")).toBeUndefined();
    // a chip whose upload is gone refuses the answer whole, and the box is filled again without it
    const gone = [{ kind: "file" as const, name: "lost.txt", upload: "nope", bytes: 1, text: true }];
    await dispatch({ t: "set-attachments", boxId: "card:k2", items: gone, clientId: "tab1" }, ctx, services);
    await dispatch(
      {
        t: "agent-answer",
        worktreeId: main.id,
        askId: "k2",
        answers,
        attachments: gone,
        boxId: "card:k2",
        clientId: "tab1",
      },
      ctx,
      services,
    );
    expect(agent.answered).toHaveLength(1);
    expect(lastOf(replies, "unsent")).toMatchObject({ t: "unsent", boxId: "card:k2", items: [] });
  });

  test("a pieces list's fate and Toyon's card's answer reach the service with their fields", async () => {
    const { services, ctx, repo, handoffCalls } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await dispatch({ t: "handoff-fate", worktreeId: main.id, id: "l1", pieceId: "p2", fate: "skip" }, ctx, services);
    await dispatch({ t: "handoff-answer", worktreeId: main.id, id: "l1", go: true, note: "and tests" }, ctx, services);
    await dispatch({ t: "handoff-answer", worktreeId: main.id, id: "l1", go: false }, ctx, services);
    expect(handoffCalls).toEqual([
      `fate ${main.id} l1 p2 skip`,
      `answer ${main.id} l1 true note=and tests`,
      `answer ${main.id} l1 false`,
    ]);
    await expect(
      dispatch({ t: "handoff-answer", worktreeId: "nope", id: "l1", go: true }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
  });

  test("the verb for a new worktree reaches the handoff service with its fields; a refusal is the error frame", async () => {
    const { services, ctx, repo, handoffCalls } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await dispatch({ t: "handoff-ask", worktreeId: main.id, repoId: "r2", text: "fix the form" }, ctx, services);
    expect(handoffCalls.at(-1)).toBe(`ask ${main.id} r2 text=fix the form`);
    await expect(
      dispatch({ t: "handoff-ask", worktreeId: main.id, repoId: "r2", text: "" }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
    // a worktree Toyon does not run is refused before the service hears of it
    await expect(
      dispatch({ t: "handoff-ask", worktreeId: "nope", repoId: "r2", text: "x" }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
    expect(handoffCalls.filter((c) => c.startsWith("ask"))).toHaveLength(2);
  });

  test("an ask answer for a worktree that is gone is a toast, not a crash", async () => {
    const { services, ctx } = make();
    await expect(
      dispatch({ t: "agent-answer", worktreeId: "nope", askId: "k1" }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
  });

  test("agent-logout: an unknown agent reaches the person as a toast", async () => {
    const { services, ctx } = make();
    // signing out is AgentReadiness' own test; what belongs here is that the message routes to it
    // and that its refusals surface instead of being swallowed
    await expect(dispatch({ t: "agent-logout", agent: "nope" }, ctx, services)).rejects.toBeInstanceOf(UserError);
  });

  test("agent-check: the look runs in the background and its outcome lands on the agent's row", async () => {
    const { services, ctx } = make();
    await dispatch({ t: "agent-check", agent: "claude" }, ctx, services);
    // the fake has nothing to connect to, which is a failure the row carries and never a throw
    for (let i = 0; i < 20 && !services.readiness.describe()[0]?.checkFailed; i++) await Bun.sleep(5);
    expect(services.readiness.describe()[0]?.checkFailed).toBe("fakeReadiness: no adapter to connect to");
    await dispatch({ t: "agent-check", agent: "nope" }, ctx, services);
  });

  test("read-file and write-file refuse paths outside the worktree, and still answer", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    await dispatch({ t: "read-file", worktreeId: main.id, path: "../x", seq: 1 }, ctx, services);
    expect(replies.at(-1)).toMatchObject({
      t: "file-read",
      seq: 1,
      writable: false,
      error: expect.stringContaining("escapes"),
    });
    await dispatch(
      { t: "write-file", worktreeId: main.id, path: "/etc/passwd", content: "", base: null, seq: 2 },
      ctx,
      services,
    );
    expect(replies.at(-1)).toMatchObject({
      t: "file-written",
      seq: 2,
      ok: false,
      reason: "refused",
      message: expect.stringContaining("escapes"),
    });
  });

  test("open-by-path answers the asking shell with the file in its worktree, or granted", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    await dispatch({ t: "open-by-path", path: join(repo, "README.md"), seq: 1 }, ctx, services);
    expect(replies.at(-1)).toEqual({ t: "open-path", worktreeId: main.id, path: "README.md" });
    const outside = join(dirname(repo), "stray.md");
    writeFileSync(outside, "stray\n");
    await dispatch({ t: "open-by-path", path: outside, seq: 2 }, ctx, services);
    expect(replies.at(-1)).toMatchObject({
      t: "open-loose",
      name: "stray.md",
      text: "stray\n",
      binary: false,
      tooLarge: false,
    });
    // a folder is refused to the link that asked, by its seq
    await dispatch({ t: "open-by-path", path: dirname(repo), seq: 3 }, ctx, services);
    expect(replies.at(-1)).toEqual({
      t: "open-refused",
      seq: 3,
      message: `${dirname(repo)} is a folder: Toyon opens files`,
    });
  });

  test("write-loose saves a granted file over its version, and answers a lost grant in words", async () => {
    const { services, ctx, replies, repo } = make();
    const outside = join(dirname(repo), "notes.md");
    writeFileSync(outside, "one\n");
    const opened = await services.opens.open(outside);
    if (opened.kind !== "loose") throw new Error("a file outside every project is granted");
    await dispatch({ t: "write-loose", id: opened.id, content: "two\n", base: opened.version, seq: 7 }, ctx, services);
    expect(replies.at(-1)).toMatchObject({ t: "loose-written", id: opened.id, seq: 7, ok: true });
    expect(readFileSync(outside, "utf8")).toBe("two\n");
    await dispatch({ t: "write-loose", id: "gone", content: "x", base: null, seq: 8 }, ctx, services);
    expect(replies.at(-1)).toMatchObject({
      t: "loose-written",
      seq: 8,
      ok: false,
      reason: "refused",
      message: expect.stringContaining("no longer open here"),
    });
  });

  test("term-open replies a snapshot and watches; input reaches the shell; term-close unwatches", async () => {
    const { services, ctx, replies, terms, repo, terminals } = make();
    const r = await services.repos.register(repo);
    const main = services.state.worktrees.find((x) => x.repoId === r.id)!;
    await dispatch({ t: "term-open", worktreeId: main.id, stream: SHELL_STREAM, cols: 80, rows: 24 }, ctx, services);
    expect(replies).toEqual([{ t: "term-snapshot", worktreeId: main.id, stream: SHELL_STREAM, data: "", alive: true }]);
    expect([...terms]).toEqual([streamKey(main.id, SHELL_STREAM)]);
    const term = terminals.get(main.id)![0]!;
    term.emit("$ ");
    await dispatch({ t: "term-input", worktreeId: main.id, stream: SHELL_STREAM, data: "ls\r" }, ctx, services);
    await dispatch({ t: "term-resize", worktreeId: main.id, stream: SHELL_STREAM, cols: 100, rows: 30 }, ctx, services);
    expect(term.writes).toEqual(["ls\r"]);
    expect(term.resizes).toEqual([[100, 30]]);
    // reopening replays what the shell printed; the pane resets and writes it back
    await dispatch({ t: "term-open", worktreeId: main.id, stream: SHELL_STREAM, cols: 100, rows: 30 }, ctx, services);
    expect(replies.at(-1)).toEqual({
      t: "term-snapshot",
      worktreeId: main.id,
      stream: SHELL_STREAM,
      data: "$ ",
      alive: true,
    });
    term.exit(2);
    await dispatch({ t: "term-input", worktreeId: main.id, stream: SHELL_STREAM, data: "x" }, ctx, services);
    expect(term.writes).toEqual(["ls\r"]);
    await dispatch({ t: "term-close", worktreeId: main.id, stream: SHELL_STREAM }, ctx, services);
    expect(terms.size).toBe(0);
    await dispatch({ t: "term-restart", worktreeId: main.id, stream: SHELL_STREAM }, ctx, services);
    await expect(
      dispatch({ t: "term-open", worktreeId: "nope", stream: SHELL_STREAM, cols: 1, rows: 1 }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
  });

  test("refresh-git recounts the project: a repo tick for its rows and open changes lists", async () => {
    const { services, ctx, repo } = make();
    const r = await services.repos.register(repo);
    const ticks: string[] = [];
    services.hub.on("repoTick", (id) => ticks.push(id));
    await dispatch({ t: "refresh-git", repoId: r.id }, ctx, services);
    expect(ticks).toEqual([r.id]);
  });

  test("exec runs the command in the worktree and records it on the transcript as a shell tool call", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    await opened(task.id, ctx, services);
    const agent = agents.get(task.id)!;
    await dispatch({ t: "exec", worktreeId: task.id, command: "printf hi; pwd -P" }, ctx, services);
    // a `!` command is working in the worktree too, so it counts as a send
    expect(services.state.worktree(task.id)?.promptedAt).toBeGreaterThan(0);
    expect(agent.recorded[0]).toMatchObject({
      type: "tool-start",
      name: "shell",
      kind: "execute",
      input: { command: "printf hi; pwd -P" },
    });
    // what it prints streams in as deltas between the two rows, so wait for the end itself
    const ends = () => agent.recorded.filter((e) => e.type === "tool-end");
    await until(() => ends().length === 1);
    const end = agent.recorded.at(-1)!;
    if (end.type !== "tool-end") throw new Error("expected a tool-end");
    expect(end.isError).toBe(false);
    // fenced, so the transcript draws it as a block; the cwd is the worktree
    expect(end.output).toBe(`\`\`\`\nhi${require("node:fs").realpathSync(task.path)}\n\`\`\``);
    expect(end.toolId).toBe((agent.recorded[0] as { toolId: string }).toolId);
    // a failing command says so under its output rather than in the output
    await dispatch({ t: "exec", worktreeId: task.id, command: "echo nope >&2; exit 3" }, ctx, services);
    await until(() => ends().length === 2);
    expect(agent.recorded.at(-1)).toMatchObject({ type: "tool-end", isError: true, output: "```\nnope\n```\nexit 3" });
    await expect(dispatch({ t: "exec", worktreeId: "nope", command: "ls" }, ctx, services)).rejects.toBeInstanceOf(
      UserError,
    );
  });

  test("exec-stop kills what is running and the row ends as killed", async () => {
    const { services, ctx, repo, agents } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const task = await services.worktrees.create(r.id, "a task");
    await opened(task.id, ctx, services);
    const agent = agents.get(task.id)!;
    await dispatch({ t: "exec", worktreeId: task.id, command: "echo started; sleep 30" }, ctx, services);
    // "started" streams in as a delta before the kill, so the kill lands on a running command
    await until(() => agent.recorded.some((e) => e.type === "tool-delta" && e.text === "started\n"));
    const toolId = (agent.recorded[0] as { toolId: string }).toolId;
    await dispatch({ t: "exec-stop", worktreeId: task.id, toolId }, ctx, services);
    await until(() => agent.recorded.at(-1)?.type === "tool-end");
    // the end carries what streamed in, fenced
    const end = agent.recorded.at(-1)!;
    if (end.type !== "tool-end") throw new Error("expected a tool-end");
    expect(end.isError).toBe(true);
    // zsh execs the last command of a -c string, so the signal can land on the sleep itself and
    // come back as its status rather than as the shell's signal
    expect(end.output).toMatch(/^```\nstarted\n```\n(killed \(SIGTERM\)|exit 143)$/);
  });

  test("register-repo opens a repo without a word back; forget-repo archives its task worktrees first", async () => {
    const { services, ctx, replies, repo } = make();
    const hubEvents: string[] = [];
    services.hub.on("reposChanged", () => hubEvents.push("repos"));
    await dispatch({ t: "register-repo", path: repo }, ctx, services);
    const r = services.state.repos[0]!;
    // the repos frame the hub pushes is the answer; nothing is said to the caller alone
    expect(replies.some((m) => m.t === "shipped")).toBe(false);
    expect(hubEvents).toEqual(["repos"]);
    // a second register of the same path is the same repo, not a duplicate
    await dispatch({ t: "register-repo", path: repo }, ctx, services);
    expect(services.state.repos.length).toBe(1);
    await expect(dispatch({ t: "register-repo", path: "/nope/never" }, ctx, services)).rejects.toBeInstanceOf(
      UserError,
    );

    r.needsSetup = false;
    await dispatch({ t: "create-worktree", repoId: r.id, prompt: "x" }, ctx, services);
    const task = services.state.worktrees.find((x) => x.kind === "worktree")!;
    await dispatch({ t: "forget-repo", repoId: r.id }, ctx, services);
    expect(services.state.repos).toEqual([]);
    expect(services.state.worktrees).toEqual([]);
    // the task went to the archive, not away: it is listed again once the project is
    await dispatch({ t: "register-repo", path: repo }, ctx, services);
    expect(services.worktrees.archived(services.state.repos[0]!.id)).toMatchObject([{ id: task.id }]);
    await dispatch({ t: "forget-repo", repoId: services.state.repos[0]!.id }, ctx, services);
    expect(services.state.repos).toEqual([]);
    expect(replies.some((m) => m.t === "shipped")).toBe(false);
    // the checkout itself is untouched
    expect(existsSync(join(repo, "README.md"))).toBe(true);
  });

  test("create-repo makes a project in a folder that was not one, and opens it", async () => {
    const { services, ctx, replies, repo } = make();
    const parent = dirname(repo); // the tmp root: exists, and outside any repo
    await withGitConfig(IDENTITY, async () => {
      await dispatch({ t: "create-repo", mode: "create", parent, name: "fresh" }, ctx, services);
      const r = services.state.repos.find((x) => x.name === "fresh");
      expect(r).toBeDefined();
      expect(replies.some((m) => m.t === "shipped")).toBe(false);
      // registration gives it a main pseudo-worktree, exactly as opening an existing repo does
      expect(services.state.worktrees.some((w) => w.repoId === r?.id && w.kind === "main")).toBe(true);
    });
  });

  test("create-repo refuses a bad name, and a spot inside a project toyon manages", async () => {
    const { services, ctx, repo } = make();
    const parent = dirname(repo);
    await expect(
      dispatch({ t: "create-repo", mode: "create", parent, name: "../escape" }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
    // nested inside a managed checkout is the case to prevent. A parent that merely happens to be
    // someone's dotfiles repo is not: that is an ordinary place to keep projects.
    await dispatch({ t: "register-repo", path: repo }, ctx, services);
    await expect(
      dispatch({ t: "create-repo", mode: "create", parent: repo, name: "nested" }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
  });

  test("choose-folder says what the picked folder is, and a cancel is an answer too", async () => {
    const { services, ctx, replies, repo, chosen } = make();
    const root = dirname(repo);
    const fresh = join(root, "made-in-finder");
    mkdirSync(fresh);
    writeFileSync(join(fresh, ".DS_Store"), "");
    chosen.push(fresh, repo, root, null);
    const kinds: Array<string | null> = [];
    for (let i = 0; i < 4; i++) {
      await dispatch({ t: "choose-folder", start: "~", purpose: "location" }, ctx, services);
      kinds.push(lastOf(replies, "folder-chosen")?.folder?.kind ?? null);
    }
    expect(kinds).toEqual(["empty", "project", "folder", null]);
  });

  test("a dialog that fails still answers, so the form stops waiting", async () => {
    const { services, ctx, replies } = make();
    services.folderDialog = {
      choose: async () => {
        throw new UserError("no dialog here");
      },
      cancel: () => {},
    };
    await expect(
      dispatch({ t: "choose-folder", start: "~", purpose: "location" }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
    expect(lastOf(replies, "folder-chosen")).toEqual({ t: "folder-chosen", folder: null });
  });

  test("cancel-folder closes the dialog that is up", async () => {
    const { services, ctx } = make();
    let cancels = 0;
    services.folderDialog = { choose: async () => null, cancel: () => cancels++ };
    await dispatch({ t: "cancel-folder" }, ctx, services);
    expect(cancels).toBe(1);
  });

  test("create-repo init makes an empty folder the project where it stands, name and all", async () => {
    const { services, ctx, replies, repo } = make();
    const parent = dirname(repo);
    mkdirSync(join(parent, "My App"));
    writeFileSync(join(parent, "My App", ".DS_Store"), "");
    await withGitConfig(IDENTITY, async () => {
      await dispatch({ t: "create-repo", mode: "init", parent, name: "My App" }, ctx, services);
      const made = services.state.repos.find((r) => r.path.endsWith("/My App"));
      expect(made).toBeDefined();
      expect(replies.some((m) => m.t === "shipped")).toBe(false);
      // Finder's litter must not cost it the first-run screen, which waits for main to read as empty
      expect(services.state.worktrees.find((w) => w.repoId === made?.id && w.kind === "main")?.empty).toBe(true);
      // an empty folder inside a project toyon manages is still inside it
      mkdirSync(join(repo, "inner"));
      await dispatch({ t: "register-repo", path: repo }, ctx, services);
      await expect(
        dispatch({ t: "create-repo", mode: "init", parent: repo, name: "inner" }, ctx, services),
      ).rejects.toBeInstanceOf(UserError);
    });
  });

  test("unmake-repo takes back exactly what create-repo made, while it is untouched", async () => {
    const { services, ctx, repo } = make();
    const parent = dirname(repo);
    await withGitConfig(IDENTITY, async () => {
      await dispatch({ t: "create-repo", mode: "create", parent, name: "fresh" }, ctx, services);
      const made = services.state.repos.find((r) => r.name === "fresh")!;
      expect(made.made).toBe("folder");
      await dispatch({ t: "unmake-repo", repoId: made.id }, ctx, services);
      expect(services.state.repos.some((r) => r.id === made.id)).toBe(false);
      expect(services.state.worktrees.some((w) => w.repoId === made.id)).toBe(false);
      expect(existsSync(join(parent, "fresh"))).toBe(false);

      // an empty folder that was already the person's stays theirs: only the .git goes
      mkdirSync(join(parent, "Mine"));
      writeFileSync(join(parent, "Mine", ".DS_Store"), "");
      await dispatch({ t: "create-repo", mode: "init", parent, name: "Mine" }, ctx, services);
      const init = services.state.repos.find((r) => r.name === "Mine")!;
      expect(init.made).toBe("git");
      await dispatch({ t: "unmake-repo", repoId: init.id }, ctx, services);
      expect(services.state.repos.some((r) => r.id === init.id)).toBe(false);
      expect(existsSync(join(parent, "Mine", ".DS_Store"))).toBe(true);
      expect(existsSync(join(parent, "Mine", ".git"))).toBe(false);
    });
  });

  test("the folder a project would be can be asked for with nothing made, and is refused as a create would be", async () => {
    const { services, ctx, repo } = make();
    const parent = realpathSync(dirname(repo));
    await withGitConfig(IDENTITY, async () => {
      expect(await services.repos.planNew({ parent, name: "fresh" })).toBe(join(parent, "fresh"));
      expect(existsSync(join(parent, "fresh"))).toBe(false);
      expect(services.state.repos).toHaveLength(0);
      await dispatch({ t: "register-repo", path: repo }, ctx, services);
      await expect(services.repos.planNew({ parent: repo, name: "inner" })).rejects.toThrow(
        "is inside a project Toyon already manages",
      );
    });
    // git with no name and email changes nothing the plan says: the made project gets the account's
    await withGitConfig("[commit]\n\tgpgsign = false\n", async () => {
      expect(await services.repos.planNew({ parent, name: "fresh" })).toBe(join(parent, "fresh"));
      const made = await services.repos.create({ parent, name: "fresh", mode: "create" });
      expect(sh(made.path, GIT, "log", "-1", "--format=%an <%ae>")).toBe("Account Name <account@host.local>");
    });
  });

  test("unmake-repo refuses a project that has been used, and one it did not make", async () => {
    const { services, ctx, repo } = make();
    const parent = dirname(repo);
    await withGitConfig(IDENTITY, async () => {
      const made = async (name: string) => {
        await dispatch({ t: "create-repo", mode: "create", parent, name }, ctx, services);
        return services.state.repos.find((r) => r.name === name)!;
      };
      const refused = async (r: RepoInfo, sign: RegExp) => {
        await expect(dispatch({ t: "unmake-repo", repoId: r.id }, ctx, services)).rejects.toThrow(sign);
        expect(services.state.repos.some((x) => x.id === r.id)).toBe(true);
        expect(existsSync(r.path)).toBe(true);
      };
      const files = await made("files");
      writeFileSync(join(files.path, "index.html"), "<h1>hi</h1>\n");
      await refused(files, /has files in it/);
      const commits = await made("commits");
      sh(commits.path, GIT, "commit", "--allow-empty", "-qm", "second");
      await refused(commits, /has commits/);
      // the agent's settings are excluded from git, so this is the one sign status cannot see
      const agent = await made("agent");
      mkdirSync(join(agent.path, ".claude"));
      await refused(agent, /agent has already run/);
      // a worktree archived without landing leaves no record and no commit on main: only its ref
      const archived = await made("archived");
      sh(archived.path, GIT, "update-ref", "refs/toyon/archive/wt-1a2b", "HEAD");
      await refused(archived, /has archived work/);
      await dispatch({ t: "register-repo", path: repo }, ctx, services);
      await refused(services.state.repos.find((r) => !r.made)!, /was opened/);
    });
  });

  test("create-repo writes the name and email it is given before it commits", async () => {
    const { services, ctx, repo } = make();
    const parent = dirname(repo);
    await withGitConfig("[commit]\n\tgpgsign = false\n", async (file) => {
      expect(await services.repos.gitIdentity()).toBe(false);
      await dispatch(
        {
          t: "create-repo",
          mode: "create",
          parent,
          name: "someone",
          identity: { name: "Ada", email: "ada@example.com" },
        },
        ctx,
        services,
      );
      const someone = services.state.repos.find((r) => r.name === "someone")!;
      expect(sh(someone.path, GIT, "log", "-1", "--format=%an <%ae>")).toBe("Ada <ada@example.com>");
      expect(readFileSync(file, "utf8")).toContain("ada@example.com");
      // read again after a create, so the next hello stops the page greeting
      expect(await services.repos.gitIdentity()).toBe(true);
    });
  });

  test("create-repo with only a name typed keeps it and takes the address from the account", async () => {
    const { services, ctx, repo } = make();
    const parent = dirname(repo);
    await withGitConfig("[commit]\n\tgpgsign = false\n", async () => {
      await dispatch(
        { t: "create-repo", mode: "create", parent, name: "half", identity: { name: "Ada" } },
        ctx,
        services,
      );
      const half = services.state.repos.find((r) => r.name === "half")!;
      expect(sh(half.path, GIT, "log", "-1", "--format=%an <%ae>")).toBe("Ada <account@host.local>");
    });
  });

  test("set-git-identity writes the pair with no project made, and tells every shell", async () => {
    const { services, ctx } = make();
    await withGitConfig("[commit]\n\tgpgsign = false\n", async (file) => {
      expect(await services.repos.gitIdentity()).toBe(false);
      let told = 0;
      services.hub.on("gitIdentityChanged", () => told++);
      await dispatch({ t: "set-git-identity", name: "Ada", email: "ada@example.com" }, ctx, services);
      expect(readFileSync(file, "utf8")).toContain("name = Ada");
      expect(readFileSync(file, "utf8")).toContain("ada@example.com");
      expect(await services.repos.gitIdentity()).toBe(true);
      expect(told).toBe(1);
      expect(services.state.repos).toHaveLength(0);
    });
  });

  test("read-git-identity answers the asking shell with what git holds, empty where it holds none", async () => {
    const { services, ctx, replies } = make();
    await withGitConfig("[commit]\n\tgpgsign = false\n", async () => {
      await dispatch({ t: "read-git-identity" }, ctx, services);
      expect(lastOf(replies, "git-identity-held")).toEqual({ t: "git-identity-held", name: "", email: "" });
      await dispatch({ t: "set-git-identity", name: "Ada", email: "ada@example.com" }, ctx, services);
      await dispatch({ t: "read-git-identity" }, ctx, services);
      expect(lastOf(replies, "git-identity-held")).toEqual({
        t: "git-identity-held",
        name: "Ada",
        email: "ada@example.com",
      });
    });
  });

  test("a GitHub sign-in is the daemon's to hold: the message is answered while it waits on its code", async () => {
    const { services, ctx } = make();
    let told = 0;
    services.hub.on("githubChanged", () => told++);
    await dispatch({ t: "github-connect" }, ctx, services);
    await until(() => services.github.state()?.signIn?.kind === "code");
    expect(services.github.state()).toEqual({
      accounts: [],
      signIn: { kind: "code", host: "github.com", code: "WDJB-MJHT", url: "https://github.com/login/device" },
    });
    expect(told).toBe(2);
    await dispatch({ t: "github-cancel" }, ctx, services);
    expect(services.github.state()).toEqual({ accounts: [], signIn: null });
  });

  test("a company's GitHub is signed in to by its name, and only a host's name is taken", async () => {
    const { services, ctx } = make();
    await dispatch({ t: "github-connect", host: "github.acme.com" }, ctx, services);
    await until(() => services.github.state()?.signIn?.kind === "code");
    expect(services.github.state()?.signIn).toEqual({
      kind: "code",
      host: "github.acme.com",
      code: "WDJB-MJHT",
      url: "https://github.acme.com/login/device",
    });
    await dispatch({ t: "github-cancel" }, ctx, services);
    // the name becomes gh's `--hostname`: the shell reduces what was typed, and anything it did
    // not reduce is refused before a handler sees it
    for (const host of [
      "github.acme.com:8443",
      "https://github.acme.com",
      "GitHub.Acme.com",
      "gist.github.com",
      "-x",
      "",
    ]) {
      expect(parseClientMsg({ t: "github-connect", host }).ok).toBe(false);
      expect(parseClientMsg({ t: "github-signout", host }).ok).toBe(false);
    }
    expect(parseClientMsg({ t: "github-connect" }).ok).toBe(true);
    expect(parseClientMsg({ t: "github-connect", host: "acme.ghe.com" }).ok).toBe(true);
    expect(parseClientMsg({ t: "github-signout" }).ok).toBe(false);
    expect(parseClientMsg({ t: "github-signout", host: "github.com" }).ok).toBe(true);
  });

  test("a clone becomes a pending project the daemon holds, then a real one", async () => {
    const { services, ctx, repo } = make();
    // a local path is a valid clone source, so this exercises the real path with no network
    await dispatch({ t: "create-repo", mode: "clone", parent: dirname(repo), name: "copy", url: repo }, ctx, services);
    // it is watchable immediately: the handler does not wait for git
    expect(services.repos.pending.map((p) => p.name)).toEqual(["copy"]);
    await until(() => services.state.repos.some((x) => x.name === "copy"));
    expect(services.repos.pending).toEqual([]);
  });

  test("a failed clone keeps its record, carrying the reason", async () => {
    const { services, ctx, repo } = make();
    await dispatch(
      { t: "create-repo", mode: "clone", parent: dirname(repo), name: "copy", url: "/definitely/not/a/repo" },
      ctx,
      services,
    );
    // a toast would be gone before someone who walked away from a long clone came back to it
    await until(() => !!services.repos.pending[0]?.error);
    expect(services.repos.pending[0]?.error).toMatch(/does not exist/);
    expect(services.state.repos.some((x) => x.name === "copy")).toBe(false);
    // and dismissing it is the same message that stops a running one
    await dispatch({ t: "cancel-import", id: services.repos.pending[0]!.id }, ctx, services);
    expect(services.repos.pending).toEqual([]);
  });

  test("a clone is refused up front for the same reasons a create is", async () => {
    const { services, ctx, repo } = make();
    await expect(
      dispatch({ t: "create-repo", mode: "clone", parent: dirname(repo), name: "../x", url: repo }, ctx, services),
    ).rejects.toBeInstanceOf(UserError);
    // validated before anything is announced, so there is no pending row that fails a moment later
    expect(services.repos.pending).toEqual([]);
  });

  test("a read names the version on disk, and a write over it answers with the next", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    const changed: string[] = [];
    services.hub.on("filesChanged", (id) => changed.push(id));
    await dispatch({ t: "read-file", worktreeId: main.id, path: "README.md", seq: 1 }, ctx, services);
    const read = lastOf(replies, "file-read");
    expect(read).toMatchObject({ seq: 1, before: "hello\n", after: "hello\n", writable: true, binary: false });
    expect(read?.version).toBeString();

    const write = { t: "write-file", worktreeId: main.id, path: "README.md", content: "edited\n", seq: 2 } as const;
    await dispatch({ ...write, base: read?.version ?? null }, ctx, services);
    const written = lastOf(replies, "file-written");
    expect(written).toMatchObject({ seq: 2, ok: true });
    expect(await Bun.file(join(repo, "README.md")).text()).toBe("edited\n");
    // the other tabs hear of it through the hub, not a reply to this socket
    expect(changed).toEqual([main.id]);

    await dispatch({ t: "read-file", worktreeId: main.id, path: "README.md", seq: 3 }, ctx, services);
    expect(lastOf(replies, "file-read")?.version).toBe(written?.ok ? written.version : "not ok");
  });

  test("a write over a file that moved since its base is refused and leaves the file alone", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    await dispatch({ t: "read-file", worktreeId: main.id, path: "README.md", seq: 1 }, ctx, services);
    const base = lastOf(replies, "file-read")?.version ?? null;
    // the agent's edit, landing between the editor's read and its save
    await Bun.write(join(repo, "README.md"), "agent\n");
    await dispatch(
      { t: "write-file", worktreeId: main.id, path: "README.md", content: "mine\n", base, seq: 2 },
      ctx,
      services,
    );
    const written = lastOf(replies, "file-written");
    expect(written).toMatchObject({ seq: 2, ok: false, reason: "changed" });
    expect(written?.version).toBeString();
    expect(written?.version).not.toBe(base);
    expect(await Bun.file(join(repo, "README.md")).text()).toBe("agent\n");
  });

  test("a write with no base makes the file and the folders on the way, and never covers one already there", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    await dispatch(
      { t: "write-file", worktreeId: main.id, path: "src/new/a.ts", content: "", base: null, seq: 1 },
      ctx,
      services,
    );
    expect(lastOf(replies, "file-written")).toMatchObject({ seq: 1, ok: true });
    expect(await Bun.file(join(repo, "src/new/a.ts")).exists()).toBe(true);
    // the files tab makes a file this way, and one that exists is left as it is
    await dispatch(
      { t: "write-file", worktreeId: main.id, path: "README.md", content: "", base: null, seq: 2 },
      ctx,
      services,
    );
    expect(lastOf(replies, "file-written")).toMatchObject({ seq: 2, ok: false, reason: "changed" });
    expect(await Bun.file(join(repo, "README.md")).text()).toBe("hello\n");
  });

  test("a link that leaves the worktree reads as the path it names, and one to a file opens the file", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    const outside = mkdtempSync(join(tmpdir(), "toyon-outside-"));
    try {
      symlinkSync(outside, join(repo, ".kit"));
      symlinkSync("nowhere", join(repo, "dangling"));
      symlinkSync("README.md", join(repo, "alias.md"));
      const read = async (path: string) => {
        await dispatch({ t: "read-file", worktreeId: main.id, path, seq: 1 }, ctx, services);
        return lastOf(replies, "file-read");
      };
      const kit = await read(".kit");
      expect(kit).toMatchObject({ before: "", after: outside, writable: false, binary: false });
      expect(kit?.error).toBeUndefined();
      expect(kit?.version).toBeString();
      expect(await read("dangling")).toMatchObject({ after: "nowhere", writable: false });
      expect(await read("alias.md")).toMatchObject({ after: "hello\n", writable: true });
      // through a linked folder is still a way out, and still refused
      expect(await read(".kit/x")).toMatchObject({ error: expect.stringContaining("escapes") });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("changed-ranges answers for a link, and answers nothing rather than an error", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    const outside = mkdtempSync(join(tmpdir(), "toyon-outside-"));
    try {
      symlinkSync(outside, join(repo, ".kit"));
      await dispatch({ t: "changed-ranges", worktreeId: main.id, path: ".kit" }, ctx, services);
      expect(replies.at(-1)).toEqual({
        t: "changed-ranges",
        worktreeId: main.id,
        path: ".kit",
        ranges: [[1, 1_000_000]],
        lineOffset: 0,
      });
      await dispatch({ t: "changed-ranges", worktreeId: main.id, path: "../x" }, ctx, services);
      expect(replies.at(-1)).toEqual({
        t: "changed-ranges",
        worktreeId: main.id,
        path: "../x",
        ranges: [],
        lineOffset: 0,
      });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("discarding a new link removes the link and leaves the file it names", async () => {
    const { services, ctx, repo } = make();
    const main = await mainOf(services, repo);
    symlinkSync("README.md", join(repo, "alias.md"));
    await dispatch({ t: "discard-files", worktreeId: main.id, paths: ["alias.md"] }, ctx, services);
    expect(lstatSync(join(repo, "alias.md"), { throwIfNoEntry: false })).toBeUndefined();
    expect(await Bun.file(join(repo, "README.md")).text()).toBe("hello\n");
  });

  test("two writes on one base: exactly one lands", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    await dispatch({ t: "read-file", worktreeId: main.id, path: "README.md", seq: 1 }, ctx, services);
    const base = lastOf(replies, "file-read")?.version ?? null;
    const write = (content: string, seq: number) =>
      dispatch({ t: "write-file", worktreeId: main.id, path: "README.md", content, base, seq }, ctx, services);
    await Promise.all([write("one\n", 2), write("two\n", 3)]);
    const answers = replies.filter((m) => m.t === "file-written");
    expect(answers.filter((m) => m.ok)).toHaveLength(1);
    expect(answers.filter((m) => !m.ok && m.reason === "changed")).toHaveLength(1);
  });

  test("a write sent again after it landed is ok, and a new file wants a null base", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    const write = (content: string, base: string | null, seq: number) =>
      dispatch({ t: "write-file", worktreeId: main.id, path: "new.txt", content, base, seq }, ctx, services);
    await write("abc", null, 1);
    expect(lastOf(replies, "file-written")).toMatchObject({ seq: 1, ok: true });
    // the same bytes again, as a resend after a reconnect would be
    await write("abc", null, 2);
    expect(lastOf(replies, "file-written")).toMatchObject({ seq: 2, ok: true });
    await write("xyz", null, 3);
    expect(lastOf(replies, "file-written")).toMatchObject({ seq: 3, ok: false, reason: "changed" });

    await dispatch({ t: "read-file", worktreeId: main.id, path: "gone.txt", seq: 4 }, ctx, services);
    expect(lastOf(replies, "file-read")).toMatchObject({ seq: 4, version: null, after: "", writable: true });
  });

  test("a BOM survives a save, and bytes that are not text open read-only", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    await Bun.write(join(repo, "bom.txt"), new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]));
    await dispatch({ t: "read-file", worktreeId: main.id, path: "bom.txt", seq: 1 }, ctx, services);
    const read = lastOf(replies, "file-read");
    expect(read).toMatchObject({ after: "hi", writable: true, binary: false });
    await dispatch(
      { t: "write-file", worktreeId: main.id, path: "bom.txt", content: "hey", base: read?.version ?? null, seq: 2 },
      ctx,
      services,
    );
    expect(lastOf(replies, "file-written")).toMatchObject({ ok: true });
    const saved = new Uint8Array(await Bun.file(join(repo, "bom.txt")).arrayBuffer());
    expect(Array.from(saved)).toEqual([0xef, 0xbb, 0xbf, 0x68, 0x65, 0x79]);

    await Bun.write(join(repo, "blob.bin"), new Uint8Array([0x00, 0x01, 0xff]));
    await dispatch({ t: "read-file", worktreeId: main.id, path: "blob.bin", seq: 3 }, ctx, services);
    const blob = lastOf(replies, "file-read");
    expect(blob).toMatchObject({ binary: true, writable: false, before: "", after: "" });
    await dispatch(
      { t: "write-file", worktreeId: main.id, path: "blob.bin", content: "x", base: blob?.version ?? null, seq: 4 },
      ctx,
      services,
    );
    expect(lastOf(replies, "file-written")).toMatchObject({ seq: 4, ok: false, reason: "refused" });
  });

  test("a file a viewer draws, or a rendered page reaches for, is found in the worktree; anything else is not", async () => {
    const { services, repo } = make();
    const main = await mainOf(services, repo);
    await Bun.write(join(repo, "pic.PNG"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    await Bun.write(join(repo, "notes.txt"), "hi");
    await Bun.write(join(repo, "style.css"), "h1 { color: red }");
    await Bun.write(join(repo, "app.js"), "alert(1)");
    await Bun.write(join(repo, "page.html"), "<h1>hi</h1>");
    mkdirSync(join(repo, "dir.png"));
    expect(await services.files.viewableFile(main.id, "pic.PNG")).toEndWith("/pic.PNG");
    expect(await services.files.viewableFile(main.id, "style.css")).toEndWith("/style.css");
    expect(await services.files.viewableFile(main.id, "app.js")).toBeNull();
    expect(await services.files.viewableFile(main.id, "page.html")).toBeNull();
    expect(await services.files.viewableFile(main.id, "notes.txt")).toBeNull();
    expect(await services.files.viewableFile(main.id, "gone.png")).toBeNull();
    expect(await services.files.viewableFile(main.id, "dir.png")).toBeNull();
    expect(await services.files.viewableFile(main.id, "../outside.png")).toBeNull();
    expect(await services.files.viewableFile("nope", "pic.PNG")).toBeNull();
  });

  test("a file over the cap reads as too large, with no text", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    await Bun.write(join(repo, "big.txt"), "x".repeat(FILE_MAX_CHARS + 1));
    await dispatch({ t: "read-file", worktreeId: main.id, path: "big.txt", seq: 1 }, ctx, services);
    expect(lastOf(replies, "file-read")).toMatchObject({ tooLarge: true, writable: false, after: "" });
  });

  test("a commit's copy is read-only and names no version", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    const ref = sh(repo, GIT, "rev-parse", "HEAD");
    await dispatch({ t: "read-file", worktreeId: main.id, path: "README.md", ref, seq: 1 }, ctx, services);
    expect(lastOf(replies, "file-read")).toMatchObject({
      ref,
      before: "",
      after: "hello\n",
      version: null,
      writable: false,
    });
  });

  test("a discard says nothing back and tells every tab the files changed", async () => {
    const { services, ctx, replies, repo } = make();
    const main = await mainOf(services, repo);
    const changed: string[] = [];
    services.hub.on("filesChanged", (id) => changed.push(id));
    await Bun.write(join(repo, "README.md"), "edited\n");
    await Bun.write(join(repo, "new.txt"), "abc");

    replies.length = 0;
    await dispatch({ t: "discard-files", worktreeId: main.id, paths: ["README.md"] }, ctx, services);
    expect(await Bun.file(join(repo, "README.md")).text()).toBe("hello\n");
    expect(replies).toEqual([]);

    await dispatch({ t: "discard-files", worktreeId: main.id, paths: ["new.txt"] }, ctx, services);
    expect(existsSync(join(repo, "new.txt"))).toBe(false);
    expect(changed).toEqual([main.id, main.id]);
  });

  test("a discard of several files tells the tabs once, after the last of them", async () => {
    const { services, ctx, repo } = make();
    const main = await mainOf(services, repo);
    const changed: string[] = [];
    services.hub.on("filesChanged", (id) => changed.push(id));
    await Bun.write(join(repo, "README.md"), "edited\n");
    await Bun.write(join(repo, "new.txt"), "abc");
    await Bun.write(join(repo, "other.txt"), "def");

    await dispatch(
      { t: "discard-files", worktreeId: main.id, paths: ["README.md", "new.txt", "other.txt"] },
      ctx,
      services,
    );
    expect(await Bun.file(join(repo, "README.md")).text()).toBe("hello\n");
    expect(existsSync(join(repo, "new.txt"))).toBe(false);
    expect(existsSync(join(repo, "other.txt"))).toBe(false);
    expect(changed).toEqual([main.id]);
  });

  test("a discard that stops on one file still says the ones before it changed", async () => {
    const { services, ctx, repo } = make();
    const main = await mainOf(services, repo);
    const changed: string[] = [];
    services.hub.on("filesChanged", (id) => changed.push(id));
    await Bun.write(join(repo, "new.txt"), "abc");

    // the second path has no uncommitted changes, so the run is refused there
    await expect(
      dispatch({ t: "discard-files", worktreeId: main.id, paths: ["new.txt", "README.md"] }, ctx, services),
    ).rejects.toThrow(/no uncommitted changes/);
    expect(existsSync(join(repo, "new.txt"))).toBe(false);
    expect(changed).toEqual([main.id]);
  });

  test("run-after-land on a project with no afterLand says where to put one", async () => {
    const { services, ctx, repo } = make();
    const r = await services.repos.register(repo);
    await expect(dispatch({ t: "run-after-land", repoId: r.id }, ctx, services)).rejects.toThrow(
      /no afterLand commands/,
    );
  });

  test("run-after-land starts the commands and answers with the state they are in", async () => {
    const { services, ctx, replies, repo } = make();
    const r = await services.repos.register(repo);
    r.config = { ...r.config, afterLand: ["true"] };
    await dispatch({ t: "run-after-land", repoId: r.id }, ctx, services);
    expect(lastOf(replies, "self")).toBeDefined();
    // the run reports itself from here on; what matters is that the handler did not wait for it
    await until(() => !services.afterLand.busy(r.id));
  });

  test("a restart waits for a turn to settle rather than taking the session down with it", async () => {
    const { services, ctx, restarts, repo, agents } = make();
    const main = await mainOf(services, repo);
    services.runtime.ensureAgent(main);
    const agent = agents.get(main.id);
    if (!agent) throw new Error("no agent for main");
    agent.status = "working";
    await dispatch({ t: "restart-daemon" }, ctx, services);
    expect(restarts).toHaveLength(0);
    // the wait is said where the chip reads it, naming who it waits on
    expect(services.update.get()?.restarting).toEqual([main.title]);

    agent.status = "idle";
    services.hub.emit("agentStatus", main.id, "idle");
    expect(restarts).toHaveLength(1);
  });
});

describe("the verdict by hand", () => {
  test("discard-files hands the worktree to the check again, after the files are gone", async () => {
    const { services, ctx, repo, landingCalls } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    writeFileSync(join(wt.path, "b.txt"), "b\n");
    await dispatch({ t: "discard-files", worktreeId: wt.id, paths: ["b.txt"] }, ctx, services);
    expect(existsSync(join(wt.path, "b.txt"))).toBe(false);
    expect(landingCalls).toEqual([`recheck ${wt.id}`]);
  });

  test("judge asks for the verdict on the worktree named", async () => {
    const { services, ctx, repo, landingCalls } = make();
    const r = await services.repos.register(repo);
    r.needsSetup = false;
    const wt = await services.worktrees.create(r.id, "tidy the footer");
    await dispatch({ t: "judge", worktreeId: wt.id }, ctx, services);
    expect(landingCalls).toEqual([`judge ${wt.id}`]);
    // the note typed after the verb reaches the question
    await dispatch({ t: "judge", worktreeId: wt.id, note: "relates to the sync ticket" }, ctx, services);
    expect(landingCalls.at(-1)).toBe(`judge ${wt.id} note=relates to the sync ticket`);
  });
});
