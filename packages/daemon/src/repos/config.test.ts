import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { configFileKind, configSibling, type RepoInfo, type WorktreeKind } from "@toyon/shared";
import {
  configBody,
  configFor,
  configTarget,
  configText,
  detectConfig,
  detectServices,
  inferPaths,
  isLocalDatabase,
  mergePatch,
  procCommand,
  readConfigFile,
  tierOf,
} from "./config.ts";

// a test can make several repos, so each one is kept for cleanup, not only the last
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "toyon-cfg-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    if (name.endsWith("/")) mkdirSync(join(dir, name), { recursive: true });
    else {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
  }
  return dir;
}
const pkg = (scripts: Record<string, string>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: "x", scripts, ...extra });

describe("detectServices", () => {
  test("a compose file at the root, a database URL in an env file, or nothing", () => {
    expect(detectServices(repo({ "package.json": "{}" }))).toBeUndefined();
    expect(detectServices(repo({ "docker-compose.yml": "services: {}" }))).toEqual({ compose: "docker-compose.yml" });
    expect(detectServices(repo({ ".env": "PORT=3000\nDATABASE_URL=postgres://localhost/app\n" }))).toEqual({
      envUrl: { name: "DATABASE_URL", file: ".env" },
    });
    // the first env file with one wins; a mention in a comment or a longer name is not one
    expect(
      detectServices(
        repo({
          ".env": "# DATABASE_URL=postgres://localhost/x\nMY_DATABASE_URL=postgres://localhost/y\n",
          ".env.local": "export DB_URL=postgres://localhost/z\n",
        }),
      ),
    ).toEqual({ envUrl: { name: "DB_URL", file: ".env.local" } });
    expect(detectServices(repo({ "compose.yaml": "", ".env": "MONGODB_URI=mongodb://db:27017/app\n" }))).toEqual({
      compose: "compose.yaml",
      envUrl: { name: "MONGODB_URI", file: ".env" },
    });
  });

  test("a hosted database is shared on purpose, so it is not reported", () => {
    expect(
      detectServices(repo({ ".env": "DATABASE_URL=postgres://user:pw@ep-x.eu-central-1.aws.neon.tech/app\n" })),
    ).toBeUndefined();
    expect(detectServices(repo({ ".env": 'DATABASE_URL="postgres://staging.example.com/app"\n' }))).toBeUndefined();
    for (const local of [
      "postgres://localhost/app",
      "postgres://127.0.0.1:5432/app",
      "postgresql://user@[::1]/app",
      "postgres://db:5432/app",
      "mysql://host.docker.internal/app",
      "sqlite:///./dev.db",
      "file:./dev.db",
    ]) {
      expect(isLocalDatabase(local), local).toBe(true);
    }
    expect(isLocalDatabase("postgres://db.internal.example/app")).toBe(false);
  });
});

describe("inferPaths", () => {
  test("reads folders and files off the command, a cd, a Python module, and a script one level down", () => {
    const dir = repo({
      "server/index.js": "",
      "app/main.py": "",
      "start.sh": "cd api && bun run dev\n",
      "api/package.json": "{}",
      "worker.js": "",
    });
    expect(inferPaths("node --watch server/index.js", dir)).toEqual(["server/index.js"]);
    expect(inferPaths("cd server && node index.js", dir)).toEqual(["server/**"]);
    expect(inferPaths("uvicorn app.main:app --port $PORT", dir)).toEqual(["app/**"]);
    expect(inferPaths("./start.sh", dir)).toEqual(["start.sh", "api/**"]);
    expect(inferPaths("node worker.js && node server/index.js", dir)).toEqual(["worker.js", "server/index.js"]);
    // what is not in the tree says nothing: a binary, a flag, a variable
    expect(inferPaths("vite --port $PORT --strictPort", dir)).toEqual([]);
    expect(inferPaths("cd ../elsewhere && make", dir)).toEqual([]);
  });
});

describe("tierOf", () => {
  test("shares a command by the folder it names or the paths written; the page and the copy's never", () => {
    const dir = repo({ "server/index.js": "", "cron.js": "" });
    const tier = tierOf(
      {
        run: {
          web: "vite",
          api: "node server/index.js",
          worker: { cmd: "node worker.js", paths: ["jobs/**"] },
          cron: "node cron.js",
          jobs: { cmd: "node server/jobs.js", from: "copy" },
        },
      },
      dir,
    );
    expect(tier).toEqual({ api: { paths: ["server/**"] }, worker: { paths: ["jobs/**"] } });
  });

  test("the trunk's with no folder to watch is shared with no paths, so no change flips it", () => {
    const dir = repo({ "server/index.js": "", "compose.yaml": "" });
    const tier = tierOf(
      {
        run: {
          web: "vite",
          db: { cmd: "docker compose up db", from: "trunk" },
          api: { cmd: "node server/index.js", from: "trunk" },
        },
      },
      dir,
    );
    expect(tier).toEqual({ db: { paths: [] }, api: { paths: ["server/**"] } });
    // a compose command the file says nothing about is every copy's: it names nothing to watch
    expect(tierOf({ run: { web: "vite", db: "docker compose up db" } }, dir)).toEqual({});
  });

  test("a terminal command is every copy's, whatever folder it names", () => {
    const dir = repo({ "src/cli.py": "" });
    expect(tierOf({ run: { web: "vite", cli: { cmd: "python src/cli.py", view: "terminal" } } }, dir)).toEqual({});
    expect(tierOf({ run: { web: "vite", cli: "python src/cli.py" } }, dir)).toEqual({ cli: { paths: ["src/**"] } });
  });
});

describe("detectConfig", () => {
  test("dev script → web, dev:api → api, runner from the lockfile", () => {
    const d = detectConfig(repo({ "package.json": pkg({ dev: "next dev", "dev:api": "x" }), "bun.lock": "" }));
    expect(d).toEqual({
      config: { run: { web: "bun run dev", api: "bun run dev:api" }, setup: ["bun install"] },
      needsSetup: true,
      from: "package.json",
    });
    // a repo with nothing to read names no file; a confirmed file is not a guess
    expect(detectConfig(repo({ "README.md": "" })).from).toBeUndefined();
    expect(detectConfig(repo({ "toyon.json": JSON.stringify({ run: {} }) })).from).toBeUndefined();
    expect(detectConfig(repo({ "start.sh": "" })).from).toBe("start.sh");
  });

  test("a vite script gets the port flag, since vite never reads $PORT; npm needs the `--`", () => {
    expect(procCommand("bun", "dev", "vite")).toBe("bun run dev --port $PORT --strictPort");
    expect(procCommand("npm", "dev", "vite --open")).toBe("npm run dev -- --port $PORT --strictPort");
    expect(procCommand("pnpm", "dev", "vitepress dev docs")).toBe("pnpm run dev --port $PORT --strictPort");
    expect(procCommand("npm", "dev", "astro dev")).toBe("npm run dev -- --port $PORT");
    // a script that already threads $PORT, or a tool that reads it, is left alone
    expect(procCommand("npm", "dev", "vite --port $PORT")).toBe("npm run dev");
    expect(procCommand("npm", "dev", "next dev")).toBe("npm run dev");
    expect(procCommand("npm", "dev", "invite-service")).toBe("npm run dev");
  });

  test("start script counts when there is no dev; yarn from yarn.lock or packageManager", () => {
    expect(detectConfig(repo({ "package.json": pkg({ start: "next start" }), "yarn.lock": "" })).config.run).toEqual({
      web: "yarn run start",
    });
    expect(
      detectConfig(repo({ "package.json": pkg({ start: "next start" }, { packageManager: "yarn@4.12.0" }) })).config,
    ).toEqual({ run: { web: "yarn run start" }, setup: ["yarn install"] });
    // dev wins over start when both exist
    expect(detectConfig(repo({ "package.json": pkg({ dev: "a", start: "b" }) })).config.run).toEqual({
      web: "npm run dev",
    });
  });

  test("no lockfile on a machine with bun and no npm: the guess is bun's, and a lockfile still wins", () => {
    const bare = repo({ "package.json": pkg({ dev: "vite" }) });
    expect(detectConfig(bare).config).toEqual({
      setup: ["npm install"],
      run: { web: "npm run dev -- --port $PORT --strictPort" },
    });
    expect(detectConfig(bare, "bun").config).toEqual({
      setup: ["bun install"],
      run: { web: "bun run dev --port $PORT --strictPort" },
    });
    for (const [lock, runner] of [
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["bun.lock", "bun"],
    ]) {
      const locked = repo({ "package.json": pkg({ start: "next start" }), [lock as string]: "" });
      expect(detectConfig(locked, "bun").config.setup).toEqual([`${runner} install`]);
    }
  });

  test("a pages app on a machine with no npm runs wrangler through bunx, whatever the runner", () => {
    const files = {
      "package.json": pkg({ dev: "vite", build: "vite build" }),
      "wrangler.jsonc": '{ "pages_build_output_dir": "dist" }',
      "functions/": "",
    };
    expect(detectConfig(repo(files), "bun").config.run).toEqual({
      web: "bun run build && bunx wrangler pages dev dist --ip 127.0.0.1 --port $PORT",
    });
    expect(detectConfig(repo({ ...files, "pnpm-lock.yaml": "" }), "bun").config.run).toEqual({
      web: "pnpm run build && bunx wrangler pages dev dist --ip 127.0.0.1 --port $PORT",
    });
  });

  test("wrangler config plus functions detects as a pages app, not the dev script", () => {
    const d = detectConfig(
      repo({
        "package.json": pkg({ dev: "next dev", build: "next build" }),
        "wrangler.jsonc": '{\n  // trailing comma and comment\n  "pages_build_output_dir": "dist",\n}',
        "functions/": "",
      }),
    );
    expect(d).toEqual({
      config: {
        run: { web: "npm run build && npx wrangler pages dev dist --ip 127.0.0.1 --port $PORT" },
        setup: ["npm install"],
      },
      needsSetup: true,
      from: "package.json",
    });
  });

  test("pages detection needs all three signals, else the dev script wins", () => {
    const wrangler = '{ "pages_build_output_dir": "dist" }';
    // no functions/ directory: a plain worker, whose dev server does serve everything
    expect(
      detectConfig(repo({ "package.json": pkg({ dev: "next dev", build: "b" }), "wrangler.jsonc": wrangler })).config
        .run,
    ).toEqual({ web: "npm run dev" });
    // no build script: nothing to point wrangler at
    expect(
      detectConfig(repo({ "package.json": pkg({ dev: "next dev" }), "wrangler.jsonc": wrangler, "functions/": "" }))
        .config.run,
    ).toEqual({ web: "npm run dev" });
    // no output dir in the config
    expect(
      detectConfig(
        repo({ "package.json": pkg({ dev: "next dev", build: "b" }), "wrangler.jsonc": "{}", "functions/": "" }),
      ).config.run,
    ).toEqual({ web: "npm run dev" });
  });

  test("start.sh, then nothing", () => {
    expect(detectConfig(repo({ "start.sh": "#!/bin/sh" })).config.run).toEqual({ app: "./start.sh" });
    expect(detectConfig(repo({}))).toEqual({ config: { run: {} }, needsSetup: true });
  });

  test("a build file with nothing that serves a page is assumed to have nothing to run", () => {
    expect(detectConfig(repo({ "Cargo.toml": '[package]\nname = "ledger"\n' }))).toEqual({
      config: { run: {} },
      needsSetup: true,
      assumed: "Cargo.toml",
    });
    expect(detectConfig(repo({ "go.mod": "module example.com/tool\n" })).assumed).toBe("go.mod");
    expect(detectConfig(repo({ "pyproject.toml": '[project]\ndependencies = ["click"]\n' })).assumed).toBe(
      "pyproject.toml",
    );
    expect(detectConfig(repo({ Gemfile: 'gem "rspec"\n' })).assumed).toBe("Gemfile");
    expect(detectConfig(repo({ "ledger.gemspec": "" })).assumed).toBe("ledger.gemspec");
    // a package.json with nothing to start, beside the build file, is tooling
    expect(detectConfig(repo({ "Cargo.toml": "", "package.json": pkg({ fmt: "prettier" }) })).assumed).toBe(
      "Cargo.toml",
    );
    // an assumption names no file to copy a start command from
    expect(detectConfig(repo({ "Cargo.toml": "" })).from).toBeUndefined();
  });

  test("anything that serves a page keeps the form, however the repo is built", () => {
    const assumed = (files: Record<string, string>) => detectConfig(repo(files)).assumed;
    expect(assumed({ "pyproject.toml": 'dependencies = ["Django>=5"]' })).toBeUndefined();
    expect(assumed({ "pyproject.toml": "", "requirements.txt": "fastapi==0.110\n" })).toBeUndefined();
    expect(assumed({ "pyproject.toml": "", "manage.py": "" })).toBeUndefined();
    expect(assumed({ Gemfile: 'gem "rails", "~> 7.1"' })).toBeUndefined();
    expect(assumed({ Gemfile: "", "config.ru": "" })).toBeUndefined();
    expect(assumed({ "Cargo.toml": '[dependencies]\naxum = "0.7"' })).toBeUndefined();
    expect(assumed({ "go.mod": "require github.com/gin-gonic/gin v1.9.1" })).toBeUndefined();
    expect(assumed({ "Cargo.toml": "", Procfile: "web: ./server\n" })).toBeUndefined();
    expect(assumed({ "Cargo.toml": "", "index.html": "" })).toBeUndefined();
    // a front end one folder down
    expect(assumed({ "Cargo.toml": "", "web/": "", "web/package.json": pkg({ dev: "vite" }) })).toBeUndefined();
    // a name inside a longer one is not the framework
    expect(assumed({ "Cargo.toml": '[dependencies]\nrocketry = "1"' })).toBe("Cargo.toml");
    // a start command still wins, and a settings file is not a guess at all
    expect(detectConfig(repo({ "Cargo.toml": "", "package.json": pkg({ dev: "vite" }) })).from).toBe("package.json");
    expect(detectConfig(repo({ "Cargo.toml": "", "toyon.json": JSON.stringify({ run: {} }) }))).toEqual({
      config: { run: {} },
      needsSetup: false,
    });
  });

  test("a valid toyon.json is confirmed as written, the long form included", () => {
    const cfg = {
      run: { api: { cmd: "a", setup: ["uv sync"], remotes: { stage: "https://api.stage.example.com" } }, web: "w" },
    };
    expect(detectConfig(repo({ "toyon.json": JSON.stringify(cfg) }))).toEqual({ config: cfg, needsSetup: false });
  });

  test("an invalid toyon.json is reported and detection falls through", () => {
    const bad = repo({ "toyon.json": "{ nope", "package.json": pkg({ dev: "next dev" }) });
    const f = readConfigFile(bad);
    expect(f?.ok).toBe(false);
    if (f && !f.ok) expect(f.reason).toMatch(/not valid JSON/);
    expect(detectConfig(bad).needsSetup).toBe(true);
    expect(detectConfig(bad).config.run.web).toBe("npm run dev");

    const typo = repo({ "toyon.json": JSON.stringify({ run: { web: "w", api: { cmd: "a", from: "main" } } }) });
    const t = readConfigFile(typo);
    expect(t?.ok).toBe(false);
    if (t && !t.ok) expect(t.reason).toMatch(/run\.api/);
    expect(readConfigFile(repo({}))).toBeNull();
  });
});

describe("settings files", () => {
  const folder = (shared?: unknown, local?: unknown) =>
    repo({
      ".toyon/": "",
      ...(shared === undefined ? {} : { ".toyon/settings.json": JSON.stringify(shared) }),
      ...(local === undefined ? {} : { ".toyon/settings.local.json": JSON.stringify(local) }),
    });

  test("the local file merges over the shared one: maps by key, lists replace, null removes", () => {
    const d = folder(
      { run: { web: "w", api: "a" }, setup: ["bun install"], check: "c", land: { route: "pr", automerge: true } },
      { run: { api: "a2", docs: "d" }, setup: ["make"], check: null, land: { method: "squash" } },
    );
    expect(readConfigFile(d)).toEqual({
      ok: true,
      config: {
        run: { web: "w", api: "a2", docs: "d" },
        setup: ["make"],
        land: { route: "pr", automerge: true, method: "squash" },
      },
    });
  });

  test("a local file alone is a whole config; settings in both places are refused", () => {
    expect(readConfigFile(folder(undefined, { run: { web: "w" } }))?.ok).toBe(true);
    const both = repo({
      "toyon.json": JSON.stringify({ run: {} }),
      ".toyon/": "",
      ".toyon/settings.local.json": JSON.stringify({ run: {} }),
    });
    const r = readConfigFile(both);
    expect(r).toMatchObject({ ok: false, conflict: true });
    if (r && !r.ok) expect(r.reason).toContain("toyon.json");
    expect(detectConfig(both).needsSetup).toBe(true);
  });

  test("a file that names nothing to run is a project with nothing to run, confirmed as written", () => {
    const lib = folder({ setup: ["bun install"], check: "bun test" });
    expect(readConfigFile(lib)).toEqual({
      ok: true,
      config: { setup: ["bun install"], check: "bun test", run: {} },
    });
    expect(detectConfig(lib)).toMatchObject({ needsSetup: false, config: { run: {} } });
    // a `run` that is there and wrong is still refused
    const wrong = readConfigFile(folder({ run: "bun dev" }));
    expect(wrong?.ok).toBe(false);
    if (wrong && !wrong.ok) expect(wrong.reason).toMatch(/run/);
  });

  test("an unknown key is ignored rather than refused, so a file for a newer toyon still runs", () => {
    const r = readConfigFile(folder({ $schema: "./schema.json", run: { web: "w" }, someday: 1, land: { later: 1 } }));
    expect(r).toEqual({
      ok: true,
      config: { $schema: "./schema.json", run: { web: "w" }, land: {} },
      ignored: [".toyon/settings.json: someday", ".toyon/settings.json: land.later"],
    });
  });

  test("an unknown key inside a run entry is named with its proc", () => {
    const r = readConfigFile(folder({ run: { cli: { cmd: "cargo run", veiw: "terminal" }, web: "w" } }));
    expect(r).toEqual({
      ok: true,
      config: { run: { cli: { cmd: "cargo run" }, web: "w" } },
      ignored: [".toyon/settings.json: run.cli.veiw"],
    });
  });

  test("auto-merge needs the pr route", () => {
    const r = readConfigFile(folder({ run: {}, land: { automerge: true } }));
    expect(r?.ok).toBe(false);
    if (r && !r.ok) expect(r.reason).toMatch(/land\.automerge/);
  });

  test("a merge command needs the pr route, and stands in auto-merge's place, never beside it", () => {
    const ok = readConfigFile(folder({ run: {}, land: { route: "pr", mergeWith: "gh pr merge --admin" } }));
    expect(ok).toMatchObject({ ok: true, config: { land: { route: "pr", mergeWith: "gh pr merge --admin" } } });
    const local = readConfigFile(folder({ run: {}, land: { mergeWith: "gh pr merge --admin" } }));
    expect(local?.ok).toBe(false);
    if (local && !local.ok) expect(local.reason).toMatch(/land\.mergeWith/);
    const both = readConfigFile(folder({ run: {}, land: { route: "pr", automerge: true, mergeWith: "x" } }));
    expect(both?.ok).toBe(false);
    if (both && !both.ok) expect(both.reason).toMatch(/keep one/);
  });

  test("a save writes the local file, else the shared one, else a new file by how the project arrived", () => {
    expect(configTarget(repo({}), false)).toBe(".toyon/settings.local.json");
    expect(configTarget(repo({}), true)).toBe(".toyon/settings.json");
    expect(configTarget(repo({ "toyon.json": "{}" }), false)).toBe("toyon.json");
    expect(configTarget(repo({ "toyon.json": "{}", "toyon.local.json": "{}" }), true)).toBe("toyon.local.json");
    expect(configTarget(folder({ run: {} }), false)).toBe(".toyon/settings.json");
  });

  test("the setup pane's committed-or-local choice swaps within the place, and defaults to the folder", () => {
    expect(configSibling(".toyon/settings.local.json", "shared")).toBe(".toyon/settings.json");
    expect(configSibling("toyon.json", "local")).toBe("toyon.local.json");
    expect(configSibling("toyon.json", "shared")).toBe("toyon.json");
    expect(configSibling("elsewhere.json", "local")).toBe(".toyon/settings.local.json");
    expect(configFileKind("toyon.local.json")).toBe("local");
    expect(configFileKind(".toyon/settings.json")).toBe("shared");
  });

  test("a save beside a shared file writes only the difference, a removal as null", () => {
    const shared = { run: { web: "w", api: "a" }, setup: ["bun install"], check: "c" };
    const next = { run: { web: "w2" }, setup: ["bun install"] };
    const body = configBody(folder(shared), ".toyon/settings.local.json", next);
    expect(body).toEqual({ run: { web: "w2", api: null }, check: null });
    expect(mergePatch(shared, body)).toEqual(next);
    // nothing shared to differ from, or a save to the shared file itself: the whole config
    expect(configBody(repo({}), ".toyon/settings.local.json", next)).toEqual(next);
    expect(configBody(folder(shared), ".toyon/settings.json", next)).toEqual(next);
  });

  test("comments and trailing commas read, and a save keeps them around what it changes", () => {
    const text = `{
  // the dev server
  "run": {
    "api": "a",
    "web": "w", // keeps its port
  },
  /* before every commit */
  "check": "c",
}
`;
    const d = repo({ ".toyon/": "", ".toyon/settings.json": text });
    expect(readConfigFile(d)).toEqual({ ok: true, config: { run: { web: "w", api: "a" }, check: "c" } });

    const saved = configText(d, ".toyon/settings.json", { run: { web: "w2" }, check: "c", setup: ["make"] });
    expect(saved).toContain("// the dev server");
    expect(saved).toContain('"web": "w2", // keeps its port');
    expect(saved).toContain("/* before every commit */");
    expect(saved).not.toContain('"api"');
    writeFileSync(join(d, ".toyon/settings.json"), saved);
    expect(readConfigFile(d)).toEqual({ ok: true, config: { run: { web: "w2" }, check: "c", setup: ["make"] } });

    const broken = repo({ "toyon.json": '{\n  // note\n  "run": {\n}' });
    const r = readConfigFile(broken);
    if (r && !r.ok) expect(r.reason).toMatch(/toyon\.json is not valid JSON: .* at line 4/);
    else throw new Error("expected a refusal");
  });
});

describe("configFor", () => {
  const info = (path: string, over: Partial<RepoInfo> = {}): RepoInfo => ({
    id: "r",
    path,
    name: "x",
    defaultBranch: "main",
    config: { run: { web: "repo" } },
    configFile: ".toyon/settings.json",
    needsSetup: false,
    ...over,
  });
  const wt = (path: string, kind: WorktreeKind = "worktree") => ({ id: "w", path, kind });
  const file = (body: unknown) => ({ ".toyon/settings.json": JSON.stringify(body) });

  test("the worktree's own shared file wins over the repo's config", () => {
    const r = info(repo(file({ run: { web: "main" } })));
    const own = repo(file({ run: { web: "branch" }, check: "c" }));
    expect(configFor(wt(own), r)).toEqual({
      config: { run: { web: "branch" }, check: "c" },
      file: ".toyon/settings.json",
    });
    // the place is the worktree's own: a branch that keeps the file at the root reads from there
    const root = repo({ "toyon.json": JSON.stringify({ run: { web: "root" } }) });
    expect(configFor(wt(root), r)).toEqual({ config: { run: { web: "root" } }, file: "toyon.json" });
  });

  test("the person's local file layers over the worktree's shared one, and one in the worktree over that", () => {
    const r = info(
      repo({ ...file({ run: { web: "main" } }), ".toyon/settings.local.json": JSON.stringify({ run: { api: "a" } }) }),
      {
        configFile: ".toyon/settings.local.json",
      },
    );
    const own = repo(file({ run: { web: "branch" }, setup: ["make"] }));
    expect(configFor(wt(own), r).config).toEqual({ run: { web: "branch", api: "a" }, setup: ["make"] });
    const twice = repo({
      ...file({ run: { web: "branch" } }),
      ".toyon/settings.local.json": JSON.stringify({ run: { api: "mine" } }),
    });
    expect(configFor(wt(twice), r).config).toEqual({ run: { web: "branch", api: "mine" } });
  });

  test("no shared file in the worktree, no directory, or an unconfirmed repo: the repo's", () => {
    const r = info(repo(file({ run: { web: "main" } })));
    const repos = { config: r.config, file: r.configFile };
    expect(configFor(wt(repo({})), r)).toEqual(repos);
    expect(configFor(wt(join(r.path, "gone")), r)).toEqual(repos);
    // a local file alone in the worktree is this person's, not the branch's
    expect(configFor(wt(repo({ ".toyon/settings.local.json": JSON.stringify({ run: { web: "x" } }) })), r)).toEqual(
      repos,
    );
    const own = repo(file({ run: { web: "branch" } }));
    expect(configFor(wt(own), { ...r, needsSetup: true })).toEqual(repos);
    expect(configFor(wt(own, "main"), r)).toEqual(repos);
    expect(configFor(wt(r.path), r)).toEqual(repos);
  });

  test("a worktree file that will not read is passed over, with the reason", () => {
    const r = info(repo(file({ run: { web: "main" } })));
    const broken = configFor(wt(repo({ ".toyon/settings.json": "{ nope" })), r);
    expect(broken.config).toEqual(r.config);
    expect(broken.reason).toMatch(/not valid JSON/);
    const both = repo({ ...file({ run: {} }), "toyon.json": JSON.stringify({ run: {} }) });
    expect(configFor(wt(both), r).reason).toMatch(/two places/);
  });
});
