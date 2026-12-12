// The commands that find and install a newer Toyon. Where the install sits and what a version
// string says are read in shared, so the CLI's `toyon update` reads them the same way.

import { homedir } from "node:os";
import { type InstallMethod, installCommand } from "@toyon/shared";
import { run, runLive } from "../git/exec.ts";
import type { UpdateSource } from "./service.ts";

/** Updates through npm, for a copy npm, bun or npx put in place. A global install is replaced by
 * the same command a person would type. npx runs the copy it was handed and never another, and a
 * checkout has no package to replace: both can only be told what is out. */
export function npmSource(method: InstallMethod): UpdateSource {
  return {
    name: npmRegistry,
    latest: latestVersion,
    blocked: (version) => {
      if (installCommand(method, version) !== null) return null;
      return method === "npx" ? `Run npx toyon@${version} to use it` : "This copy does not update itself";
    },
    command: (version) => installCommand(method, version)?.join(" ") ?? null,
    install: (version) => runInstall(installCommand(method, version) ?? []),
    restart: "toyon restart",
  };
}

/** The newest version the registry has, asked through npm so the registry this machine is set up
 * for is the one asked, and never another: a company registry without toyon is said, not gone
 * around. `version` is null when that registry has no toyon, npm is missing, or nothing answers;
 * `registry` names the one asked, for saying so. */
export async function latestVersion(): Promise<{ version: string | null; registry: string }> {
  const registry = await npmRegistry();
  const r = await run("npm", ["view", "toyon", "version", "--json"], homedir(), undefined, { timeoutMs: NPM_MS });
  if (!r.ok) return { version: null, registry };
  try {
    const v = JSON.parse(r.out) as unknown;
    return { version: typeof v === "string" ? v : null, registry };
  } catch {
    // npm printed something other than the JSON asked for; the next check asks again
    return { version: null, registry };
  }
}

/** how long one npm command may take before it is given up on: the first page's hello waits on
 * the registry's name, and a check runs two of them, so a mirror that hangs costs a minute at
 * most and not the ten every other spawn gets */
const NPM_MS = 30_000;

/** the registry npm is set up for on this machine, read from its config and not asked anything;
 * a phrase when npm is missing, says nothing, or does not answer in time */
export async function npmRegistry(): Promise<string> {
  const config = await run("npm", ["config", "get", "registry"], homedir(), undefined, { timeoutMs: NPM_MS });
  return config.ok && config.out !== "" ? config.out : "the npm registry";
}

/** npm ends every failure by pointing at its log, which says nothing about what went wrong */
const LOG_POINTER = /complete log of this run/i;

/** Run an install. Answers whether it worked and the last line worth reading, which is what a
 * failure shows. */
export async function runInstall(command: string[]): Promise<{ ok: boolean; line: string }> {
  const [cmd, ...args] = command;
  if (!cmd) return { ok: false, line: "nothing to run" };
  const r = await runLive(cmd, args, homedir());
  const lines = `${r.out}\n${r.err}`
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !LOG_POINTER.test(l));
  return { ok: r.ok, line: lines.at(-1) ?? String(r.exit) };
}
