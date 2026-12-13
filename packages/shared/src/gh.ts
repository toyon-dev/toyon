// What the daemon, the CLI and the shell agree on about the GitHub CLI: the environment every
// `gh` Toyon runs is given, what counts as a GitHub host's name, and the address a github.com
// account commits under.

/** gh's own switches for a `gh` nobody is watching: no prompt (a prompt nobody can see is a
 * hang), no update notice on stderr, and none of gh's usage telemetry, which would otherwise
 * report every pull request poll Toyon makes on the person's behalf */
export const GH_QUIET_ENV = {
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  GH_TELEMETRY: "0",
} as const;

export const GITHUB_HOST = "github.com";

/** a host as a sentence names it: github.com is GitHub, any other is its own address */
export const githubName = (host: string): string => (host === GITHUB_HOST ? "GitHub" : host);

/** one label of a host name: letters, digits and inner hyphens */
const LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const HOST = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);

/** The name of a GitHub host out of what someone typed or pasted for it: github.com, a company's
 * own server, or a `ghe.com` tenant. Lowercased, with a scheme, a user and a path dropped, so a
 * pasted repository address gives its host. Null for anything that is not a host name, and for
 * one with a port, which gh takes none of.
 *
 * Two families are folded the way gh folds them, since gh signs in to the folded name and prints
 * that one back: anything under github.com is github.com, and anything under a tenant is the
 * tenant. What this answers is what `--hostname` is given, so it lets nothing through but a name. */
export function githubHost(text: string): string | null {
  let s = text.trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^[^@/]*@/, "");
  s = s.split(/[/?#]/)[0] ?? "";
  const colon = s.indexOf(":");
  if (colon !== -1) {
    // `git@host:org/repo` ends its host at the colon; a number after it is a port
    if (/^\d+$/.test(s.slice(colon + 1))) return null;
    s = s.slice(0, colon);
  }
  if (!HOST.test(s) || s.length > 253) return null;
  if (s.endsWith(`.${GITHUB_HOST}`)) return GITHUB_HOST;
  const tenant = /(?:^|\.)([a-z0-9-]+)\.ghe\.com$/.exec(s);
  return tenant ? `${tenant[1]}.ghe.com` : s;
}

/** The address GitHub gives every account to commit under: it reaches no inbox and still counts
 * as the account's own. The id leads it, so it stays the account's after a change of login. */
export function noreplyEmail(id: number, login: string): string {
  return `${id}+${login}@users.noreply.github.com`;
}

/** whether `email` is one of those addresses, whichever account's */
export function isNoreplyEmail(email: string): boolean {
  return /@users\.noreply\.github\.com$/i.test(email.trim());
}
