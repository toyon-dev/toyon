// What the daemon and the CLI agree on about the GitHub CLI: the environment every `gh` Toyon
// runs is given, the one host the sign-in covers, and the address a GitHub account commits under.

/** gh's own switches for a `gh` nobody is watching: no prompt (a prompt nobody can see is a
 * hang), no update notice on stderr, and none of gh's usage telemetry, which would otherwise
 * report every pull request poll Toyon makes on the person's behalf */
export const GH_QUIET_ENV = {
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  GH_TELEMETRY: "0",
} as const;

export const GITHUB_HOST = "github.com";

/** The address GitHub gives every account to commit under: it reaches no inbox and still counts
 * as the account's own. The id leads it, so it stays the account's after a change of login. */
export function noreplyEmail(id: number, login: string): string {
  return `${id}+${login}@users.noreply.github.com`;
}

/** whether `email` is one of those addresses, whichever account's */
export function isNoreplyEmail(email: string): boolean {
  return /@users\.noreply\.github\.com$/i.test(email.trim());
}
