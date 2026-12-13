// `toyon doctor`: everything a "connecting to daemon" that never resolves could mean, checked from
// the terminal and named. Exit 1 when any line fails, so it can gate a bug report.

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  describeManaged,
  FD_LIMIT_LOW,
  fdLimitLine,
  GH_QUIET_ENV,
  type ManagedResolved,
  WS_CLOSE_UNAUTHORIZED,
} from "@toyon/shared";
import { previousLog } from "@toyon/shared/logfile";
import { loadManaged } from "@toyon/shared/managed-load";
import { gitBinary, isStub, stubbed } from "@toyon/shared/tool-path";
import pkg from "../package.json" with { type: "json" };
import { alive, base, type Health, health, home, logFile, port, readPid, readToken, tokenFile } from "./daemon.ts";
import { method, restartCmd } from "./layout.ts";
import {
  bwrapBlockedAdvice,
  bwrapStartError,
  missingSandboxTools,
  sandboxAdvice,
  userNamespacesRestricted,
} from "./sandboxDeps.ts";

type Line = { ok: boolean; label: string; detail: string };

function line(ok: boolean, label: string, detail: string): Line {
  return { ok, label, detail };
}

async function toolVersion(
  cmd: string,
  args: string[],
  env?: Record<string, string | undefined>,
): Promise<string | null> {
  try {
    const p = Bun.spawn([cmd, ...args], { stdout: "pipe", stderr: "pipe", ...(env ? { env } : {}) });
    const out = await new Response(p.stdout).text();
    await p.exited;
    return p.exitCode === 0 ? out.trim().split("\n")[0]! : null;
  } catch {
    return null;
  }
}

/** The git line. `file` is the git Toyon would run: a real one's path, the one the Mac app
 * carries, or the bare name when nothing better was found. On a Mac without developer tools the
 * bare name is Apple's placeholder, which is never run: it would answer with an install dialog. */
export async function gitLine(
  file: string = gitBinary(),
  isStubbed: boolean = stubbed(),
  version: (cmd: string, args: string[]) => Promise<string | null> = toolVersion,
): Promise<Line> {
  if (isStubbed && (file === "git" || isStub(file, isStubbed))) {
    return line(
      false,
      "git",
      "not installed: /usr/bin/git is Apple's placeholder for the command line tools. Run xcode-select --install",
    );
  }
  const found = await version(file, ["--version"]);
  return found ? line(true, "git", found) : line(false, "git", "not found on PATH; Toyon needs git 2.x");
}

/** what the GitHub CLI can do here: missing, installed but with no account, or signed in */
export type GhStatus =
  | { kind: "missing" }
  | { kind: "signedOut"; version: string }
  | { kind: "ready"; version: string };

/** `gh auth status` validates the token against GitHub, so it is bounded: offline it hangs on a
 * socket, and a hung doctor is worse than a wrong line */
const GH_AUTH_TIMEOUT_MS = 8000;

/** The gh Toyon would run: one on PATH, else the one the daemon fetched into its home for a
 * machine that had none. The daemon finds that one through its own PATH, which a terminal does
 * not share, so it is looked for by name here. */
export function ghFile(
  which: (name: string) => string | null = (name) => Bun.which(name),
  toyonHome: string = home,
  exists: (path: string) => boolean = existsSync,
): string | null {
  const fetched = join(toyonHome, "bin", "gh");
  return which("gh") ?? (exists(fetched) ? fetched : null);
}

async function ghStatus(): Promise<GhStatus> {
  const file = ghFile();
  const env = { ...process.env, ...GH_QUIET_ENV };
  const version = file ? await toolVersion(file, ["--version"], env) : null;
  if (!file || !version) return { kind: "missing" };
  try {
    const p = Bun.spawn([file, "auth", "status"], {
      stdout: "ignore",
      stderr: "ignore",
      env,
      timeout: GH_AUTH_TIMEOUT_MS,
    });
    await p.exited;
    return p.exitCode === 0 ? { kind: "ready", version } : { kind: "signedOut", version };
  } catch {
    return { kind: "signedOut", version };
  }
}

/** The GitHub CLI, which only the `pr` land route uses: Toyon runs without it, so no state here
 * fails. Without it, or without an account, that route still pushes the branch and leaves the
 * pull request to the person, and this line is where that is said before the first landing. */
export function githubLine(status: GhStatus, platform: NodeJS.Platform = process.platform): Line {
  const install = platform === "darwin" ? "brew install gh" : "sudo apt install gh";
  if (status.kind === "missing") {
    return line(
      true,
      "github",
      `gh is not installed, so the pull request land route pushes and leaves the pull request to you; connect GitHub from Toyon's command palette, or \`${install}\`, then \`gh auth login\``,
    );
  }
  if (status.kind === "signedOut") {
    return line(
      true,
      "github",
      `${status.version}, but not signed in or GitHub was out of reach, so the pull request land route pushes and leaves the pull request to you; \`gh auth login\``,
    );
  }
  return line(
    true,
    "github",
    `${status.version}, signed in; the pull request land route can open and merge pull requests`,
  );
}

/** the same handshake the shell makes; resolves with what the daemon said about the token. The
 * socket opening proves nothing, since a wrong token is opened and then closed with a code: the
 * daemon's first frame (its hello) is what an accepted token looks like. */
function handshake(token: string): Promise<"ok" | "unauthorized" | "blocked"> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const timer = setTimeout(() => {
      ws.close();
      resolve("blocked");
    }, 3000);
    ws.onmessage = () => {
      clearTimeout(timer);
      ws.close();
      resolve("ok");
    };
    ws.onclose = (ev) => {
      clearTimeout(timer);
      resolve(ev.code === WS_CLOSE_UNAUTHORIZED ? "unauthorized" : "blocked");
    };
  });
}

/** The policy in effect: none, the file and what it turns off, or the failure that turned
 * everything off. A second line when the running daemon booted under another version of it,
 * since the daemon reads the file once and IT may have pushed a newer one since. */
export function policyLines(m: ManagedResolved, daemon: Health["managed"] | undefined): Line[] {
  const lines: Line[] = [];
  if (m.problem !== null) lines.push(line(false, "policy", `${m.problem} (everything it governs is off)`));
  else if (m.source === null) lines.push(line(true, "policy", "none"));
  else lines.push(line(true, "policy", `${m.source}: ${describeManaged(m.policy).join(", ") || "nothing turned off"}`));
  if (daemon && (daemon.source !== m.source || daemon.hash !== m.hash)) {
    lines.push(line(false, "daemon", `read an older policy; \`${restartCmd}\` applies this one`));
  }
  return lines;
}

/** The agent adapters the daemon runs. One ok line while each is the version this Toyon pins; an
 * adapter whose install failed gets its own failing line, because the daemon keeps launching the
 * old one and the only other trace is a line in the log. One off the pin with no failure recorded
 * is still installing: a fresh daemon reads that way for its first minute, so it stays ok. */
export function agentLines(agents: NonNullable<Health["agents"]>): Line[] {
  const level = agents.filter((a) => a.installed === a.pinned);
  const lines: Line[] = [];
  if (level.length > 0) lines.push(line(true, "agents", level.map((a) => `${a.id} ${a.installed}`).join(", ")));
  for (const a of agents) {
    if (a.installed === a.pinned) continue;
    const state =
      a.installed === null
        ? `${a.id} ${a.pinned} is not installed`
        : `${a.id} runs ${a.installed}, not the pinned ${a.pinned}`;
    // a fetch a rule of the machine's held fails the same on a restart; only the press past it lands
    if (a.error)
      lines.push(
        line(
          false,
          "agents",
          a.held
            ? `${state}: ${a.error}. The agent's install anyway button in Settings runs it past the rule`
            : `${state}: ${a.error}. The agent's install button in Settings or \`${restartCmd}\` tries again`,
        ),
      );
    else lines.push(line(true, "agents", `${state}; it may still be installing`));
  }
  return lines;
}

export async function doctor(): Promise<number> {
  const lines: Line[] = [];
  lines.push(line(true, "cli", `toyon ${pkg.version}, bun ${Bun.version}, ${process.platform} ${process.arch}`));
  lines.push(line(true, "home", home));
  const managed = await loadManaged();

  lines.push(await gitLine());
  lines.push(githubLine(await ghStatus()));

  if (process.platform === "linux") {
    const missing = missingSandboxTools();
    const blocked = missing.length === 0 ? bwrapStartError() : null;
    lines.push(
      missing.length > 0
        ? line(false, "sandbox", sandboxAdvice(missing))
        : blocked
          ? line(false, "sandbox", bwrapBlockedAdvice(blocked, userNamespacesRestricted()))
          : line(true, "sandbox", "bubblewrap and socat found, and bubblewrap starts a sandbox"),
    );
  }

  const h = await health();
  lines.push(...policyLines(managed, h?.managed));
  if (!h) {
    const pid = readPid();
    const stale = pid !== null && !alive(pid);
    lines.push(
      line(
        false,
        "daemon",
        stale
          ? `not running at ${base}; ${pid} in daemon.pid is dead, so it did not exit cleanly. \`toyon logs\` has its last words`
          : pid !== null
            ? `pid ${pid} is alive but nothing answers at ${base}; it may still be booting, or another program holds the port`
            : method === "app"
              ? `not running at ${base}; open Toyon to start it`
              : `not running at ${base}; \`toyon\` starts it`,
      ),
    );
  } else {
    const version = h.version ?? "?";
    lines.push(
      line(
        true,
        "daemon",
        `${version} at ${base}, pid ${h.pid ?? "?"}${h.branded ? ", also http://toyon.localhost" : ""}` +
          (h.lag ? `, event loop worst ${h.lag.max}ms${h.lag.maxCause ? ` (${h.lag.maxCause})` : ""}` : ""),
      ),
    );
    // every git child holds three pipes; a daemon with a few dozen worktrees runs out under a low
    // limit, and from then on nothing spawns
    if (h.fdLimit !== undefined && h.fdLimit < FD_LIMIT_LOW) lines.push(line(false, "limits", fdLimitLine(h.fdLimit)));
    if (h.remote) {
      lines.push(
        line(
          true,
          "remote",
          `https://${h.remote.host}/ through a TLS front on 127.0.0.1:${port}, previews at ${h.remote.previews}`,
        ),
      );
    }
    if (h.worktrees) {
      const { total, running } = h.worktrees;
      lines.push(line(true, "running", `${running} of ${total} worktrees started; the rest start when opened`));
    }
    if (h.agents) lines.push(...agentLines(h.agents));
    if (version !== pkg.version) {
      lines.push(
        line(
          false,
          "version",
          `cli is ${pkg.version} and the daemon is ${version}; \`${restartCmd}\` brings them level`,
        ),
      );
    }
    // updates only go through the registry npm is set up for, so a registry without toyon is said
    // here rather than gone around
    if (h.updates?.managedBy === "policy") {
      lines.push(line(true, "updates", "off by your organization's policy"));
    } else if (h.updates?.managedBy === "env") {
      lines.push(line(true, "updates", "off for this machine (TOYON_UPDATES=off)"));
    } else if (h.install === "app") {
      // the Mac app replaces itself from GitHub's releases; npm has no part in it
      lines.push(
        h.updates?.unreachable
          ? line(false, "updates", "could not reach GitHub, so the Mac app cannot see whether a newer version is out")
          : line(
              true,
              "updates",
              `from GitHub releases; ${h.updates?.latest ? `${h.updates.latest} is out` : `${version} is the newest it lists`}`,
            ),
      );
    } else if (h.updates?.unreachable) {
      lines.push(
        line(
          false,
          "updates",
          `npm could not get toyon from ${h.updates.unreachable}, so Toyon cannot update itself; if you may use the public registry, run npm install -g toyon --registry=https://registry.npmjs.org/`,
        ),
      );
    } else if (h.updates?.registry) {
      // a company mirror can lag the public registry by releases, so where "newest" was read from
      // is said beside it
      const newest = h.updates.latest ? `${h.updates.latest} is out` : `${version} is the newest it lists`;
      lines.push(line(true, "updates", `from ${h.updates.registry}; ${newest}`));
    }
  }

  const token = readToken();
  if (!token) {
    lines.push(line(false, "token", `${tokenFile} is missing; the daemon writes it on first start`));
  } else if (h) {
    const r = await handshake(token);
    lines.push(
      r === "ok"
        ? line(true, "websocket", "handshake accepted with the token on disk")
        : r === "unauthorized"
          ? line(false, "websocket", "the daemon refused the token on disk; it was started with another TOYON_HOME")
          : line(
              false,
              "websocket",
              "the daemon answers HTTP but the websocket never opened; a proxy or VPN in the way?",
            ),
    );
  } else {
    lines.push(line(true, "token", "present"));
  }

  if (h) {
    try {
      const r = await fetch(`${base}/`, { signal: AbortSignal.timeout(1000) });
      const body = await r.text();
      const built = r.ok && !body.startsWith("Toyon daemon running; shell not built");
      lines.push(
        built
          ? line(true, "shell", "served")
          : line(false, "shell", "not built: run `bun run build` in the Toyon checkout"),
      );
    } catch (e) {
      lines.push(line(false, "shell", `could not fetch: ${(e as Error).message}`));
    }
  }

  if (existsSync(logFile)) {
    const kb = (p: string) => Math.round(statSync(p).size / 1024);
    const before = previousLog(logFile);
    const kept = existsSync(before) ? `, and ${kb(before)} KB kept from before` : "";
    lines.push(line(true, "log", `${logFile} (${kb(logFile)} KB${kept})`));
  }

  const width = Math.max(...lines.map((l) => l.label.length));
  for (const l of lines) {
    console.log(`${l.ok ? "ok  " : "FAIL"} ${l.label.padEnd(width)}  ${l.detail}`);
  }
  return lines.every((l) => l.ok) ? 0 : 1;
}
