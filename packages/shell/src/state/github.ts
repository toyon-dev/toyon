// The GitHub row's wiring, shared by the two places that draw it: the panel behind the welcome
// name on the new project page, and the name and email overlay.

import type { GithubState } from "@toyon/shared";
import { useRef } from "react";
import type { GithubConnectProps } from "../ui/GithubConnect.tsx";
import { useOnChange } from "../ui/hooks.ts";
import { useSock, useStore } from "./context.tsx";

export type GithubAccount = Extract<GithubState, { kind: "in" }>;

/** Git's name and email after a fill from the account. The address is the account's own commit
 * address. The name is the account's when it has set one; an account that has not (every new one)
 * leaves the field as it stands, and an empty field takes the login, since a name is what git and
 * the overlay's save both need. */
export function filled(
  identity: { name: string; email: string },
  account: Pick<GithubAccount, "login" | "name" | "email">,
): { name: string; email: string } {
  return { name: account.name ?? (identity.name.trim() ? identity.name : account.login), email: account.email };
}

/** the account in a word, for a line that names the current value: the login, or that there is none */
export const githubLabel = (github: GithubState): string => (github.kind === "in" ? github.login : "not connected");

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
  if (github?.kind === "in") {
    return {
      label: "GitHub",
      value: github.login,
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
 * changed in a terminal, so it is asked again each time the panel opens. `onAccount` fills the
 * fields: after a sign-in pressed here, and on "use for name and email".
 *
 * The press is remembered because the sign-in finishes minutes later, often with the panel shut,
 * and every shell hears of it: only the one that asked fills its fields. */
export function useGithubRow(open: boolean, onAccount: (account: GithubAccount) => void): GithubConnectProps | null {
  const github = useStore((s) => s.github);
  const sock = useSock();
  const pressed = useRef(false);
  useOnChange([open], () => {
    if (open) sock?.send({ t: "github-read" });
  });
  useOnChange([github?.kind], () => {
    if (!github) return;
    if (github.kind === "in" && pressed.current) onAccount(github);
    // the sign-in has ended, however it ended: a later one from another shell is not this one's
    if (github.kind === "in" || github.kind === "out" || github.kind === "failed") pressed.current = false;
  });
  if (!github) return null;
  return {
    state: github,
    onConnect: () => {
      pressed.current = true;
      sock?.send({ t: "github-connect" });
    },
    onCancel: () => sock?.send({ t: "github-cancel" }),
    onSignOut: () => sock?.send({ t: "github-signout" }),
    onFill: () => {
      if (github.kind === "in") onAccount(github);
    },
  };
}
