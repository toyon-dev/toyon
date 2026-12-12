// Who the daemon runs as, read from the OS account: the name a first project's saves are
// labelled with when git has none, and the one the first-run page greets.

import { hostname, userInfo } from "node:os";
import { run } from "../git/exec.ts";

export interface Person {
  /** the account's full name; null when the OS gave none or could not be asked */
  name: string | null;
  login: string;
  /** the machine's own name, with no domain */
  host: string;
}

/** stdout of a short command that answers from the OS, or "" when it failed or is not there
 * (`run` reports a command that is missing as a failure and never throws) */
async function ask(cmd: string, args: string[]): Promise<string> {
  const r = await run(cmd, args, "/", undefined, { timeoutMs: 2000 });
  return r.ok ? r.out : "";
}

/** The name is the account's own: macOS keeps it as the user's full name, and Linux in the first
 * comma field of the passwd entry. The host is the name the machine gives itself: on a Mac
 * `os.hostname()` is whatever the network called it, often the router's domain. */
export async function readPerson(platform: NodeJS.Platform = process.platform): Promise<Person> {
  const login = userInfo().username;
  const mac = platform === "darwin";
  const name = mac
    ? await ask("id", ["-F"])
    : ((await ask("getent", ["passwd", login])).split(":")[4]?.split(",")[0] ?? "").trim();
  const local = mac ? await ask("scutil", ["--get", "LocalHostName"]) : "";
  return { name: name || null, login, host: local || (hostname().split(".")[0] ?? "") };
}

/** one side of an address, reduced to what every git host and mail parser reads the same way */
const part = (s: string, fallback: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || fallback;

/** What a project made here is labelled with when git has no name and email and the person gave
 * none. The address ends in `.local`, which no mail reaches and no account can claim. */
export function defaultGitIdentity(p: Person): { name: string; email: string } {
  return {
    name: p.name?.trim() || p.login,
    email: `${part(p.login, "user")}@${part(p.host, "localhost")}.local`,
  };
}

/** The person, read once and kept while it holds a name. A read that found no name is asked
 * again the next time: a daemon that could not look its user up at start is not left greeting by
 * login for as long as it runs. */
export function personReader(read: () => Promise<Person> = readPerson): () => Promise<Person> {
  let kept: Person | null = null;
  return async () => {
    if (kept) return kept;
    const p = await read();
    if (p.name) kept = p;
    return p;
  };
}
