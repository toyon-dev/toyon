#!/usr/bin/env bun
// The Mac app, started the way a person's Mac starts it and asked what it did:
//
//   bun scripts/desktop-smoke.ts <path to Toyon.app>
//
// The app must be a release pack made with --smoke: it runs the Toyon inside its own bundle,
// keeps its window off the screen, and allows the debugging port this reads the window through.
// It is started with the bare environment an app opened from Finder has, and a home and a port
// of its own, so it meets no tool and no Toyon the machine already has. Each step says what it
// proves; the first that fails ends the run, and whatever was started is stopped either way.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const app = resolve(process.argv[2] ?? "");
const resources = join(app, "Contents", "Resources");
if (!existsSync(join(resources, "app.asar"))) {
  console.error("usage: bun scripts/desktop-smoke.ts <path to Toyon.app>");
  process.exit(2);
}

const PORT = 7791;
const DEBUG_PORT = 9333;
/** how long the app may take to start Toyon and load its shell */
const START_MS = 60_000;

const work = mkdtempSync(join(tmpdir(), "toyon-smoke-"));
const home = join(work, "home");
/** what an app opened from Finder is given, and nothing a developer's shell would add */
const bare: Record<string, string> = {
  HOME: homedir(),
  USER: process.env.USER ?? "",
  LOGNAME: process.env.USER ?? "",
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  TOYON_HOME: home,
  TOYON_PORT: String(PORT),
};
// adapters this machine already has are linked, as scripts/dev.sh does, so the run downloads none
const agents = join(homedir(), ".toyon", "agents");
if (existsSync(agents)) bare.TOYON_AGENTS_FROM = agents;

class Failed extends Error {}
const check = (ok: boolean, what: string): void => {
  if (!ok) throw new Failed(what);
  console.log(`ok   ${what}`);
};

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until<T>(what: string, ms: number, ask: () => Promise<T | null>): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await ask().catch(() => null);
    if (got !== null) return got;
    await sleep(500);
  }
  throw new Failed(`${what}: no answer in ${ms / 1000} seconds`);
}

function out(file: string, args: string[], cwd: string, env: Record<string, string> = bare) {
  const r = Bun.spawnSync([file, ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  return { ok: r.exitCode === 0, text: `${r.stdout.toString()}${r.stderr.toString()}`.trim() };
}

/** one expression evaluated in the app's page, over the debugging port */
async function inPage(socket: string, expression: string): Promise<unknown> {
  const ws = new WebSocket(socket);
  await new Promise<void>((opened, refused) => {
    ws.onopen = () => opened();
    ws.onerror = () => refused(new Failed("the debugging port refused the connection"));
    setTimeout(() => refused(new Failed("the debugging port did not open")), 5000);
  });
  try {
    return await new Promise((answered, refused) => {
      ws.onmessage = (m) => {
        const d = JSON.parse(String(m.data)) as { id?: number; result?: { result?: { value?: unknown } } };
        if (d.id === 1) answered(d.result?.result?.value);
      };
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
      setTimeout(() => refused(new Failed("the page did not answer")), 8000);
    });
  } finally {
    ws.close();
  }
}

const bun = join(resources, "bin", "bun");
const started = Bun.spawn(
  [join(app, "Contents", "MacOS", "Toyon"), `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${join(work, "user-data")}`],
  { env: bare, stdout: "ignore", stderr: "pipe" },
);

let failed: string | null = null;
try {
  check(out("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], work).ok, "the bundle's signature holds");

  // the window on the shell: the app started Toyon through its own CLI, and its Chromium resolved
  // the shell's name to this machine
  const page = await until("the app's window on the shell", START_MS, async () => {
    const list = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()) as {
      type: string;
      url: string;
      webSocketDebuggerUrl: string;
    }[];
    return list.find((p) => p.type === "page" && /^http:\/\/toyon\.localhost(:\d+)?\//.test(p.url)) ?? null;
  });
  check(true, "the window loaded the shell at toyon.localhost");

  const seen = (await until("the shell's top bar", 20_000, async () => {
    const v = (await inPage(
      page.webSocketDebuggerUrl,
      `JSON.stringify({ mark: document.documentElement.dataset.macApp, bar: !!document.querySelector(".top-bar"), ua: navigator.userAgent })`,
    )) as string | undefined;
    const got = v ? (JSON.parse(v) as { mark?: string; bar: boolean; ua: string }) : null;
    return got?.bar ? got : null;
  })) as { mark?: string; bar: boolean; ua: string };
  check(seen.mark === "", "the shell knows it is in the Mac app's window");
  check(/ ToyonApp\//.test(seen.ua) && !/Electron\//.test(seen.ua), "pages are told Chrome and the app's token, and not Electron");
  // the preload script, read from inside the app's archive
  const point = await inPage(page.webSocketDebuggerUrl, "typeof window.toyonApp?.point");
  check(point === "function", "the shell's page can ask for the app's pointer");

  const health = (await (await fetch(`http://127.0.0.1:${PORT}/health`)).json()) as { install?: string; pid?: number };
  check(health.install === "app", "the daemon reads its install as the Mac app");
  const command = out("/bin/ps", ["-o", "command=", "-p", String(health.pid)], work).text;
  check(command.includes(bun), "the daemon runs on the bun inside the bundle");
  const environment = out("/bin/ps", ["eww", "-o", "command=", "-p", String(health.pid)], work).text;
  check(!/\bELECTRON_[A-Z_]+=/.test(environment), "nothing of Electron's reached the daemon's environment");

  // what the daemon loads at run time, loaded the way it loads them: under the bundle's bun, from
  // beside the packed daemon. The hardened runtime is on, so this is also bun compiling and
  // calling into a library with the entitlements it was signed with.
  const dist = join(resources, "toyon", "dist");
  const pty = out(
    bun,
    [
      "-e",
      `import { spawn } from "bun-pty";
       let seen = "";
       const p = spawn("/bin/echo", ["pty-ok"], { name: "xterm-256color", cols: 80, rows: 24, cwd: process.cwd(), env: { PATH: "/usr/bin:/bin" } });
       p.onData((d) => { seen += d; });
       p.onExit(() => { console.log(seen.includes("pty-ok") ? "ran" : "silent"); process.exit(0); });
       setTimeout(() => { console.log("stuck"); process.exit(1); }, 5000);`,
    ],
    dist,
  );
  check(pty.ok && pty.text.includes("ran"), "the terminal library runs a program");
  const rg = out(bun, ["-e", `import { rgPath } from "@vscode/ripgrep"; console.log(rgPath);`], dist);
  check(rg.ok && rg.text.startsWith(resources), "ripgrep is found inside the bundle");
  check(out(rg.text, ["--version"], work).ok, "ripgrep runs");

  // the bundle's git on a machine with none: PATH holds only the system's folders
  const git = join(resources, "bin", "git");
  const repo = join(work, "repo");
  const author = { ...bare, HOME: work, GIT_AUTHOR_NAME: "smoke", GIT_AUTHOR_EMAIL: "smoke@localhost", GIT_COMMITTER_NAME: "smoke", GIT_COMMITTER_EMAIL: "smoke@localhost" };
  check(out(git, ["init", "-q", repo], work, author).ok, "the bundled git makes a repository");
  check(out(git, ["-C", repo, "commit", "-q", "--allow-empty", "-m", "first"], work, author).ok, "and commits to it");
  check(out(git, ["-C", repo, "branch", "--show-current"], work, author).text === "main", "its first branch is main");
  check(out(git, ["--exec-path"], work, author).text.startsWith(resources), "git's own parts are the bundle's");

  // Install Command Line Tool, as the app runs it: `toyon link` asks the login shell for the PATH.
  // The person here has a profile that sets the whole PATH, so no `toyon` this machine already
  // has is on it, and a folder of their own is.
  const toyon = join(resources, "bin", "toyon");
  const person = join(work, "person");
  mkdirSync(join(person, "bin"), { recursive: true });
  writeFileSync(join(person, ".profile"), `export PATH="${join(person, "bin")}:/usr/bin:/bin"\n`);
  const asPerson = { ...bare, HOME: person, SHELL: "/bin/sh" };
  const made = out(toyon, ["link"], work, asPerson);
  check(made.ok && made.text.includes('"kind":"made"'), "toyon link puts the command in a folder on the person's PATH");
  const ran = (file: string) => {
    const said = out(file, ["version"], work);
    return said.ok && /^toyon \d+\.\d+\.\d+/.test(said.text);
  };
  check(ran(join(person, "bin", "toyon")), "and the command runs through that link");
  check(out(toyon, ["link"], work, asPerson).text.includes('"kind":"already"'), "asked again, it leaves the link alone");
  // a link somebody wrote relative to its folder resolves the same way
  symlinkSync(relative(realpathSync(join(person, "bin")), toyon), join(person, "bin", "toyon-relative"));
  check(ran(join(person, "bin", "toyon-relative")), "a relative link to the command runs too");
} catch (e) {
  failed = e instanceof Failed ? e.message : String(e);
} finally {
  started.kill();
  await started.exited;
  // the daemon outlives the app by design: stopped through the bundle's own command
  const stop = out(join(resources, "bin", "toyon"), ["stop"], work);
  if (!stop.ok && failed === null && existsSync(join(home, "daemon.pid"))) failed = `toyon stop: ${stop.text}`;
}

// what the app said while it ran: Electron names every page a window was given and could not load
const said = (await new Response(started.stderr).text()).trim();
if (failed === null) {
  const lost = said.split("\n").find((line) => line.includes("Failed to load URL"));
  if (lost === undefined) console.log("ok   every page the window was given loaded");
  else failed = `a page did not load: ${lost.slice(0, 300)}`;
}

if (failed === null) {
  // nothing the app or the daemon did wrote into the bundle, which a signature forbids
  const sealed = out("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], work);
  if (sealed.ok) console.log("ok   the bundle is unchanged after the run");
  else failed = `the bundle changed while it ran: ${sealed.text}`;
}

if (failed !== null) {
  console.error(`FAIL ${failed}`);
  const log = join(home, "daemon.log");
  if (existsSync(log)) console.error(readFileSync(log, "utf8").split("\n").slice(-15).join("\n"));
  if (said !== "") console.error(said.split("\n").slice(-10).join("\n"));
}
rmSync(work, { recursive: true, force: true });
process.exit(failed === null ? 0 : 1);
