#!/usr/bin/env bun
// `toyon [path]`: ensure the daemon is running, register the repo, open the shell. The verbs
// (stop, doctor, logs, version) are the operator surface a stranger needs to make it go away
// again. Runs under bun from the source tree; the npm shim replaces this shebang.

import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gitUrl } from "@toyon/shared";
import pkg from "../package.json" with { type: "json" };
import { focusShell, openShell } from "./app.ts";
import { type Command, HELP, parseArgs } from "./args.ts";
import { behind, ensureDaemon, health, post, shellLine } from "./daemon.ts";
import { deploy } from "./deploy/fly.ts";
import { doctor } from "./doctor.ts";
import { helper } from "./helper.ts";
import { restartCmd } from "./layout.ts";
import { link } from "./link.ts";
import { logs } from "./logs.ts";
import { pair } from "./pair.ts";
import { remote } from "./remote.ts";
import { restart } from "./restart.ts";
import {
  bwrapBlockedAdvice,
  bwrapStartError,
  missingSandboxTools,
  sandboxAdvice,
  userNamespacesRestricted,
} from "./sandboxDeps.ts";
import { send } from "./send.ts";
import { stop } from "./stop.ts";
import { uninstall } from "./uninstall.ts";
import { update } from "./update.ts";

async function open(cmd: Extract<Command, { kind: "open" }>): Promise<number> {
  // an explicit path is registered whatever it is (the daemon says if it is not a repo); a bare
  // `toyon` registers the cwd only when it is one, and otherwise just opens the shell, whose
  // project picker can create or clone from there
  const explicit = cmd.path !== null;
  // a git URL is a repository to get, not a path to look up: the shell opens on the new-project
  // view with it filled in, to clone into this directory on return, where `git clone` would put it
  const clone = cmd.path !== null ? gitUrl(cmd.path) : null;
  const target = resolve(cmd.path ?? process.cwd());
  const register = !clone && (explicit || existsSync(join(target, ".git")));

  // agent sandboxes on Linux need bubblewrap and socat, which a plain install often lacks, and
  // Ubuntu 24.04 and later stop an installed bubblewrap starting until AppArmor allows it
  if (process.platform === "linux") {
    const missing = missingSandboxTools();
    const blocked = missing.length === 0 ? bwrapStartError() : null;
    if (missing.length > 0) console.log(sandboxAdvice(missing));
    else if (blocked) console.log(bwrapBlockedAdvice(blocked, userNamespacesRestricted()));
  }

  const daemon = await ensureDaemon();
  if (!daemon) return 1;

  if (clone && cmd.path !== null) {
    // the daemon reads the URL itself and refuses here what the view would refuse on return
    const res = await post("/clone", daemon.token, { url: cmd.path, parent: process.cwd() });
    if (!res.ok) {
      console.error(`could not open ${cmd.path}: ${await res.text()}`);
      return 1;
    }
    console.log(`toyon: ${clone.name} is ready to clone into ${process.cwd()}; press return in Toyon to start`);
    if (((await res.json()) as { delivered: boolean }).delivered) focusShell();
    else openShell(daemon);
    return 0;
  }

  // a file is opened in the shell: in its worktree when it sits in one, on its own otherwise. A
  // shell up already shows it and is brought forward; with none, the daemon holds the file for the
  // window this goes on to open.
  const file = explicit && existsSync(target) && statSync(target).isFile();
  if (file) {
    const res = await post("/open", daemon.token, { path: target });
    if (!res.ok) {
      console.error(`could not open ${target}: ${await res.text()}`);
      return 1;
    }
    const opened = (await res.json()) as { kind: string; delivered: boolean };
    if (opened.delivered) {
      console.log(`toyon: ${target} is open in Toyon`);
      focusShell();
      return 0;
    }
    console.log(opened.kind === "file" ? `toyon: opening ${target} in its project` : `toyon: opening ${target}`);
  } else if (register) {
    const res = await post("/register", daemon.token, { path: target });
    if (!res.ok) {
      console.error(`could not open ${target}: ${await res.text()}`);
      return 1;
    }
  }

  openShell(daemon);
  return 0;
}

/** `toyon start`: the daemon up, the link printed, nothing opened */
async function start(fromApp: boolean): Promise<number> {
  const daemon = await ensureDaemon({ launcher: fromApp });
  if (!daemon) return 1;
  // The Mac app reads this line and loads it: the signed-in address, whole. It asks here rather
  // than working the address out itself, so that whether Toyon is up is decided once, by the
  // process that started it. The line goes down a pipe to the app and into no file.
  console.log(fromApp ? daemon.url : shellLine(daemon.url));
  return 0;
}

async function run(cmd: Command): Promise<number> {
  switch (cmd.kind) {
    case "start":
      return start(cmd.fromApp);
    case "helper":
      return helper(cmd.args);
    case "link":
      return link();
    case "help":
      process.stdout.write(HELP);
      return 0;
    case "error":
      console.error(`toyon: ${cmd.message}\n`);
      process.stderr.write(HELP);
      return 2;
    case "version": {
      const h = await health();
      if (!h) console.log(`toyon ${pkg.version}`);
      else if (!behind(h.version)) console.log(`toyon ${pkg.version} (daemon ${h.version} running)`);
      else console.log(`toyon ${pkg.version} (daemon ${h.version ?? "?"} running; \`${restartCmd}\` to update)`);
      return 0;
    }
    case "stop":
      return stop();
    case "restart":
      return restart();
    case "update":
      return update();
    case "doctor":
      return doctor();
    case "logs":
      return logs(cmd);
    case "uninstall":
      return uninstall(cmd);
    case "remote":
      return remote(cmd);
    case "pair":
      return pair();
    case "send":
      return send(cmd);
    case "deploy":
      return deploy(cmd);
    case "open":
      return open(cmd);
  }
}

// the exit code, not process.exit(): `open` hands the URL to a child that has to get off the ground
// before this process is gone, and the loop draining is what guarantees that
process.exitCode = await run(parseArgs(process.argv.slice(2)));
