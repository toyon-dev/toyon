// Signing in to GitHub through `gh`, with nobody at a terminal. `gh auth login --web` run without
// one asks GitHub for a one-time code, prints the code and the page to type it into, and waits
// until the person has approved it in a browser of their own. So the daemon reads those two lines
// and hands them to a shell, and the token goes from GitHub to gh's own store (the Keychain on a
// Mac) without passing through anything of Toyon's.

import { homedir } from "node:os";
import { GITHUB_HOST, stripAnsi } from "@toyon/shared";
import { type GitResult, git, runLive } from "./exec.ts";
import { GH_ENV, gh } from "./gh.ts";

/** what one of these calls may take: each is a request or two to GitHub, or none */
const CALL_MS = 20_000;

/** The code and the page, out of a line gh printed. gh words the code two ways, by whether it
 * copied it to the clipboard. Only a page under github.com's own device path is ever taken, since
 * what is taken here is opened in the person's browser. */
export function parseLogin(line: string): { code?: string; url?: string } {
  const text = stripAnsi(line);
  const code = /one-time code:?\s*\(?([A-Z0-9]{4}-[A-Z0-9]{4})\)?/i.exec(text)?.[1];
  const url = /(https:\/\/github\.com\/login\/device[^\s"'<>]*)/.exec(text)?.[1];
  return { ...(code ? { code } : {}), ...(url ? { url } : {}) };
}

/** Run the sign-in until the person has approved it, turned it down, let the code run out, or
 * `signal` took it back. `onCode` hears the code and the page once, when gh has printed both.
 *
 * `--git-protocol https` with no terminal skips every question gh would ask. `workflow` is asked
 * for beside gh's own scopes because GitHub refuses a push that touches a workflow file from a
 * token without it, which is the scope gh adds itself when it is asked to sign git in. */
export function login(o: { onCode: (code: string, url: string) => void; signal: AbortSignal }): Promise<GitResult> {
  let code: string | undefined;
  let url: string | undefined;
  let told = false;
  return runLive(
    "gh",
    ["auth", "login", "--hostname", GITHUB_HOST, "--git-protocol", "https", "--web", "--scopes", "workflow"],
    homedir(),
    {
      env: { ...GH_ENV, NO_COLOR: "1" },
      signal: o.signal,
      onLine: (line) => {
        const said = parseLogin(line);
        code ??= said.code;
        url ??= said.url;
        if (told || !code || !url) return;
        told = true;
        o.onCode(code, url);
      },
    },
  );
}

/** Why a sign-in that ended on its own did not finish, from everything gh printed. The lines up
 * to the page's address are the code and the address themselves, so the reason is read from what
 * came after them. */
export function whyFailed(err: string): string {
  const lines = err
    .split("\n")
    .map((line) => stripAnsi(line).trim())
    .filter((line) => line !== "");
  let from = 0;
  lines.forEach((line, i) => {
    const said = parseLogin(line);
    if (said.code || said.url) from = i + 1;
  });
  const after = lines.slice(from);
  const all = after.join("\n");
  if (/access_denied/.test(all)) return "the sign-in was cancelled on GitHub";
  if (/timed out|expired_token/.test(all)) return "the code ran out";
  const last = (after.at(-1) ?? "").replace(/^.*failed to authenticate via web browser:\s*/, "").trim();
  return (last || "gh stopped without saying why").slice(0, 200);
}

/** Name the gh that is running as git's way in to github.com, in the global git config. gh
 * writes its own absolute path there, and finds git on PATH to do it: on a Mac with no developer
 * tools that is the bundled git, which the daemon placed ahead of Apple's placeholder. */
export function setupGit(): Promise<GitResult> {
  return gh(["auth", "setup-git", "--hostname", GITHUB_HOST], homedir(), CALL_MS);
}

/** whether git's global config already names a gh as its way in to github.com */
export async function helperSet(): Promise<boolean> {
  const r = await git(homedir(), "config", "--global", "--get-all", `credential.https://${GITHUB_HOST}.helper`);
  return r.ok && r.out.includes("auth git-credential");
}

/** who gh is signed in as, when it can be told. `email` is the address the account shows on its
 * profile, null for an account that shows none, which is how every account starts. */
export type GhUser =
  | { kind: "in"; login: string; id: number; name: string | null; email: string | null }
  /** gh said nobody is signed in, or GitHub refused the token it holds */
  | { kind: "out" }
  /** no gh, no network, no answer in time: nothing was learned either way */
  | { kind: "unknown" };

/** gh's exit when a command needs a sign-in and there is none */
const EXIT_NO_AUTH = 4;

export async function user(): Promise<GhUser> {
  const r = await gh(
    ["api", "user", "--hostname", GITHUB_HOST, "--jq", "{login, id, name, email}"],
    homedir(),
    CALL_MS,
  );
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

/** sign gh out of `login` on this machine: the token leaves gh's store, here and in every terminal */
export function logout(login: string): Promise<GitResult> {
  return gh(["auth", "logout", "--hostname", GITHUB_HOST, "--user", login], homedir(), CALL_MS);
}
