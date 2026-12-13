// Signing in to a GitHub host through `gh`, with nobody at a terminal. `gh auth login --web` run
// without one asks the host for a one-time code, prints the code and the page to type it into,
// and waits until the person has approved it in a browser of their own. So the daemon reads those
// two lines and hands them to a shell, and the token goes from the host to gh's own store (the
// Keychain on a Mac) without passing through anything of Toyon's.
//
// The host is github.com, a company's own server or a `ghe.com` tenant: gh treats them alike
// behind `--hostname`, and every call here names the one it is for.

import { homedir } from "node:os";
import { githubName, stripAnsi } from "@toyon/shared";
import { type GitResult, git, runLive } from "./exec.ts";
import { GH_ENV, gh } from "./gh.ts";

/** what one of these calls may take: each is a request or two to the host, or none */
const CALL_MS = 20_000;

/** What a line gh printed says about the sign-in to `host`: the code, the page to type it into,
 * or that gh has given up on a code. gh words the code two ways, by whether it copied it to the
 * clipboard. A page is taken only over https and only on `host` itself, since what is taken here
 * is opened in the person's browser.
 *
 * `web` is gh falling back to its other sign-in on a server with no device flow: it prints an
 * authorize page and waits for that page to call back to a port on this machine, which only a
 * browser on the daemon's own machine could do. */
export function parseLogin(line: string, host: string): { code?: string; url?: string; web?: true } {
  const text = stripAnsi(line);
  const code = /one-time code:?\s*\(?([A-Z0-9]{4}-[A-Z0-9]{4})\)?/i.exec(text)?.[1];
  let url: string | undefined;
  let web = false;
  for (const [found] of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    let at: URL;
    try {
      at = new URL(found);
    } catch {
      // not an address after all: nothing to take from it
      continue;
    }
    if (at.host !== host) continue;
    if (at.pathname.startsWith("/login/device")) url ??= found;
    else if (at.pathname.startsWith("/login/oauth/authorize")) web = true;
  }
  return { ...(code ? { code } : {}), ...(url ? { url } : {}), ...(web ? { web: true as const } : {}) };
}

/** Run the sign-in to `host` until the person has approved it, turned it down, let the code run
 * out, or `signal` took it back. `onCode` hears the code and the page once, when gh has printed
 * both. `onWeb` hears, once, that gh wants a browser on this machine instead.
 *
 * `--git-protocol https` with no terminal skips every question gh would ask. `workflow` is asked
 * for beside gh's own scopes because GitHub refuses a push that touches a workflow file from a
 * token without it, which is the scope gh adds itself when it is asked to sign git in. */
export function login(o: {
  host: string;
  onCode: (code: string, url: string) => void;
  onWeb: () => void;
  signal: AbortSignal;
}): Promise<GitResult> {
  let code: string | undefined;
  let url: string | undefined;
  let told = false;
  return runLive(
    "gh",
    ["auth", "login", "--hostname", o.host, "--git-protocol", "https", "--web", "--scopes", "workflow"],
    homedir(),
    {
      env: { ...GH_ENV, NO_COLOR: "1" },
      signal: o.signal,
      onLine: (line) => {
        if (told) return;
        const printed = parseLogin(line, o.host);
        if (printed.web) {
          told = true;
          return o.onWeb();
        }
        code ??= printed.code;
        url ??= printed.url;
        if (!code || !url) return;
        told = true;
        o.onCode(code, url);
      },
    },
  );
}

/** Why a sign-in to `host` that ended on its own did not finish, from everything gh printed. The
 * lines up to the page's address are the code and the address themselves, so the reason is read
 * from what came after them. */
export function whyFailed(err: string, host: string): string {
  const lines = err
    .split("\n")
    .map((line) => stripAnsi(line).trim())
    .filter((line) => line !== "");
  let from = 0;
  lines.forEach((line, i) => {
    const printed = parseLogin(line, host);
    if (printed.code || printed.url || printed.web) from = i + 1;
  });
  const after = lines.slice(from);
  const all = after.join("\n");
  if (/access_denied/.test(all)) return `the sign-in was cancelled on ${githubName(host)}`;
  if (/timed out|expired_token/.test(all)) return "the code ran out";
  const last = (after.at(-1) ?? "").replace(/^.*failed to authenticate via web browser:\s*/, "").trim();
  return (last || "gh stopped without saying why").slice(0, 200);
}

/** Name the gh that is running as git's way in to `host`, in the global git config. gh writes
 * its own absolute path there, and finds git on PATH to do it: on a Mac with no developer tools
 * that is the bundled git, which the daemon placed ahead of Apple's placeholder. */
export function setupGit(host: string): Promise<GitResult> {
  return gh(["auth", "setup-git", "--hostname", host], homedir(), CALL_MS);
}

/** whether git's global config already names a gh as its way in to `host` */
export async function helperSet(host: string): Promise<boolean> {
  const r = await git(homedir(), "config", "--global", "--get-all", `credential.https://${host}.helper`);
  return r.ok && r.out.includes("auth git-credential");
}

/** who gh is signed in as on a host, when it can be told. `email` is the address the account
 * shows on its profile, null for an account that shows none, which is how every account starts. */
export type GhUser =
  | { kind: "in"; login: string; id: number; name: string | null; email: string | null }
  /** gh said nobody is signed in, or the host refused the token it holds */
  | { kind: "out" }
  /** no gh, no network, no answer in time: nothing was learned either way */
  | { kind: "unknown" };

/** gh's exit when a command needs a sign-in and there is none */
const EXIT_NO_AUTH = 4;

export async function user(host: string): Promise<GhUser> {
  const r = await gh(["api", "user", "--hostname", host, "--jq", "{login, id, name, email}"], homedir(), CALL_MS);
  if (r.ok) return parseUser(r.out) ?? { kind: "unknown" };
  return r.exit === EXIT_NO_AUTH || /HTTP 401/.test(r.err) ? { kind: "out" } : { kind: "unknown" };
}

/** a field GitHub leaves null, or holds blank, is one the account has not set */
const said = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** gh's answer for the account, kept defensively: anything but a login and an id is no answer */
export function parseUser(json: string): GhUser | null {
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    if (typeof o.login !== "string" || o.login === "" || typeof o.id !== "number") return null;
    return { kind: "in", login: o.login, id: o.id, name: said(o.name), email: said(o.email) };
  } catch {
    // gh printed something other than the JSON asked for: no answer
    return null;
  }
}

/** the hosts gh holds an account for, each with the login that is active on it */
export type GhHosts =
  | { kind: "list"; hosts: Array<{ host: string; login: string }> }
  /** a gh from before `auth status` could answer as JSON: it cannot be asked which hosts it holds */
  | { kind: "unsupported" }
  /** no gh, no answer in time, or an answer that was not the list: nothing was learned */
  | { kind: "unknown" };

/** Which hosts gh is signed in to. gh checks each token against its host to answer, and says
 * `error` for a host it could not reach as well as for one that refused, so what it says about
 * each host's state is not used: `user` asks the host itself, and tells the two apart. */
export async function hosts(): Promise<GhHosts> {
  const r = await gh(["auth", "status", "--active", "--json", "hosts"], homedir(), CALL_MS);
  if (r.ok) return parseHosts(r.out) ?? { kind: "unknown" };
  if (/unknown flag: --json/.test(r.err)) return { kind: "unsupported" };
  // with nobody signed in anywhere gh may refuse outright, in these words: that is an empty list
  return /not logged in(?:to)? any/i.test(r.err) ? { kind: "list", hosts: [] } : { kind: "unknown" };
}

/** gh's JSON for its hosts, kept defensively: a host with no active login is not listed */
export function parseHosts(json: string): GhHosts | null {
  try {
    const o = JSON.parse(json) as { hosts?: unknown };
    if (!o.hosts || typeof o.hosts !== "object") return null;
    const listed: Array<{ host: string; login: string }> = [];
    for (const [host, entries] of Object.entries(o.hosts as Record<string, unknown>)) {
      if (!Array.isArray(entries)) continue;
      const active = (entries as Array<Record<string, unknown>>).find((e) => e?.active === true) ?? entries[0];
      const login = said((active as Record<string, unknown> | undefined)?.login);
      if (login) listed.push({ host, login });
    }
    return { kind: "list", hosts: listed };
  } catch {
    // gh printed something other than the JSON asked for: no answer
    return null;
  }
}

/** sign gh out of `login` on `host`: the token leaves gh's store, here and in every terminal */
export function logout(host: string, login: string): Promise<GitResult> {
  return gh(["auth", "logout", "--hostname", host, "--user", login], homedir(), CALL_MS);
}
