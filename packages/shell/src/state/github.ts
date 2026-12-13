// The GitHub row's wiring, shared by the two places that draw it: the panel behind the welcome
// name on the new project page, and the name and email overlay.

import { GITHUB_HOST, type GithubAccount, type GithubState, isNoreplyEmail } from "@toyon/shared";
import { useRef } from "react";
import type { GithubConnectProps } from "../ui/GithubConnect.tsx";
import { useOnChange } from "../ui/hooks.ts";
import { useSock, useStore } from "./context.tsx";

/** Git's name and email after a fill from an account. The address is the one the account shows
 * on its profile, or on github.com its private commit address when it shows none, and it replaces
 * whatever the field held. An account on a company's GitHub that shows none has none to give, so
 * there the field keeps what it holds. The name is the account's when it has set one; an account
 * that has not (every new one) leaves the field as it stands, and an empty field takes the login,
 * since a name is what git and the overlay's save both need. */
export function filled(
  identity: { name: string; email: string },
  account: Pick<GithubAccount, "login" | "name" | "email">,
): { name: string; email: string } {
  return {
    name: account.name ?? (identity.name.trim() ? identity.name : account.login),
    email: account.email ?? identity.email,
  };
}

/** The fill, said on its button before the press: the two values by name, since the address
 * replaces one the person may have typed. A private commit address reads as a wrong value to
 * anyone who has not met one, so it gets a line saying what it is. An account with no address to
 * give fills the name alone, and says so, since the Email field is then left as it stands. */
export function fillTip(
  fill: { name: string; email: string },
  account?: Pick<GithubAccount, "email">,
): { text: string; detail?: string } {
  if (account && account.email === null) {
    return {
      text: `Fills in ${fill.name}`,
      detail: "This account shows no email address, so Email is left as it is.",
    };
  }
  const text = `Fills in ${fill.name} and ${fill.email}`;
  if (!isNoreplyEmail(fill.email)) return { text };
  return {
    text,
    detail:
      "This is the private commit address GitHub gives your account. No mail reaches it. Commits with it still count as yours on GitHub.",
  };
}

/** The accounts in a word, for a line that names the current value: the first one's login
 * (github.com's, when it is among them), how many more hosts there are, or that there is none. */
export function githubLabel(github: GithubState): string {
  const [first, ...rest] = github.accounts;
  if (!first) return "not connected";
  return rest.length > 0 ? `${first.login} +${rest.length}` : first.login;
}

/** The settings card's one line for git. It opens the one panel that holds both the name and
 * email and the GitHub sign-in, so it is one row, named for whichever it is showing: the GitHub
 * account once this machine is signed in to one, and before that the name git labels saves with.
 * The tip carries the other half, the label in full. `held` is what git holds when the shell has
 * asked; until it has, `known` says only whether there is a pair. */
export function gitRow(
  github: GithubState | null,
  held: { name: string; email: string } | null,
  known: boolean,
): { label: string; value: string; tip: string } {
  const labelled = held?.name ? (held.email ? `${held.name} <${held.email}>` : held.name) : null;
  if (github && github.accounts.length > 0) {
    return {
      label: "GitHub",
      value: githubLabel(github),
      tip: labelled ? `saves are labelled ${labelled}` : "the account this machine pushes with",
    };
  }
  return {
    label: "name and email",
    value: held?.name || (known ? "set" : "not set"),
    tip: labelled ? `saves are labelled ${labelled}` : "what your saves are labelled with",
  };
}

/** What the row is drawn with, or null where the daemon does not offer the sign-in. `open` is
 * whether the panel holding the row is on screen: who is signed in is gh's to say and may have
 * changed in a terminal, so it is asked again each time the panel opens. `identity` is what the
 * fields hold, and `onFill` is handed what they should hold instead: after a sign-in pressed here,
 * and on an account's "use for name and email", whose tip is worded from the same pair the press
 * hands over.
 *
 * The press is remembered, by the host it was for, because the sign-in finishes minutes later,
 * often with the panel shut, and every shell hears of it: only the one that asked fills its
 * fields, and from that host's account. */
export function useGithubRow(
  open: boolean,
  identity: { name: string; email: string },
  onFill: (next: { name: string; email: string }) => void,
): GithubConnectProps | null {
  const github = useStore((s) => s.github);
  const sock = useSock();
  const pressed = useRef<string | null>(null);
  useOnChange([open], () => {
    if (open) sock?.send({ t: "github-read" });
  });
  // everything that can end a sign-in: an account arriving for a host, and the sign-in's own step
  const hosts = github?.accounts.map((a) => a.host).join(" ") ?? "";
  useOnChange([hosts, github?.signIn?.kind, github?.signIn?.host], () => {
    const host = pressed.current;
    if (!github || host === null) return;
    const account = github.accounts.find((a) => a.host === host);
    if (account) onFill(filled(identity, account));
    // over, however it ended: with its account, with a failure, taken back, or given way to a
    // sign-in for another host. A later one from another shell is not this one's.
    const under = github.signIn;
    if (account || !under || under.kind === "failed" || under.host !== host) pressed.current = null;
  });
  if (!github) return null;
  return {
    state: github,
    onConnect: (host = GITHUB_HOST) => {
      pressed.current = host;
      sock?.send(host === GITHUB_HOST ? { t: "github-connect" } : { t: "github-connect", host });
    },
    onCancel: () => sock?.send({ t: "github-cancel" }),
    onSignOut: (host) => sock?.send({ t: "github-signout", host }),
    fillTip: (account) => fillTip(filled(identity, account), account),
    onFill: (account) => onFill(filled(identity, account)),
  };
}
