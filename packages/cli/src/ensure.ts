// A daemon up and fit to use: the one that answers, a new one when none does, and a new one in
// place of one left over from a login session that has ended.

import { SESSION_GONE } from "@toyon/shared";
import pkg from "../package.json" with { type: "json" };
import {
  behind,
  type Daemon,
  type Health,
  health,
  logFile,
  readToken,
  type StartOptions,
  shellUrl,
  startDaemon,
} from "./daemon.ts";
import { restartCmd } from "./layout.ts";
import { stop } from "./stop.ts";

export interface EnsureDeps {
  health: (opts?: { fresh?: boolean }) => Promise<Health | null>;
  /** stop the running daemon and wait for it to be gone; 0 when it is */
  stop: () => Promise<number>;
  /** start a daemon and wait for its first answer; false when none came */
  start: (opts: StartOptions) => Promise<boolean>;
  token: () => string | null;
  say: (line: string) => void;
  fail: (line: string) => void;
}

const real: EnsureDeps = {
  health,
  stop,
  start: startDaemon,
  token: readToken,
  say: (line) => console.log(line),
  fail: (line) => console.error(line),
};

/** A daemon up, with its token and address in hand, or null with the reason already printed.
 *
 * One that answers is used, with one exception. A daemon outlives a logout from macOS, and after
 * it nothing that daemon runs can look up the account, read the Keychain or sign a commit; only a
 * start from the live session mends that, and this process is in it. So a daemon that says its
 * session is gone is stopped and another started, whatever it is in the middle of: its chats
 * cannot reach their agent's sign-in as it is. It is asked to read its session again first, since
 * a logout and a login fit between two of its own reads. */
export async function ensureDaemon(opts: StartOptions = {}, d: EnsureDeps = real): Promise<Daemon | null> {
  let running = await d.health({ fresh: true });
  if (running?.session === SESSION_GONE) {
    d.say("toyon: the running daemon is from a login session that has ended; starting it again");
    if ((await d.stop()) !== 0) return null;
    running = null;
  }
  if (!running) {
    d.say("starting Toyon daemon…");
    running = (await d.start(opts)) ? await d.health() : null;
    if (!running) {
      d.fail(`daemon failed to start; \`toyon logs\` shows why (${logFile})`);
      return null;
    }
  } else if (behind(running.version)) {
    // what opens is served by the running daemon, so say it is not the one installed
    d.say(`toyon: the running daemon is ${running.version ?? "older"}; \`${restartCmd}\` starts ${pkg.version}`);
  }
  const token = d.token();
  if (!token) {
    d.fail("daemon token missing; `toyon doctor` says where it looked");
    return null;
  }
  return { token, url: shellUrl(token, running.branded === true), remote: running.remote ?? null };
}
