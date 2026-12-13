// The GitHub row's wiring, shared by the two places that draw it: the panel behind the welcome
// name on the new project page, and the name and email overlay.

import { type GithubState, isNoreplyEmail } from "@toyon/shared";
import { useRef } from "react";
import type { GithubConnectProps } from "../ui/GithubConnect.tsx";
import { useOnChange } from "../ui/hooks.ts";
import { useSock, useStore } from "./context.tsx";

export type GithubAccount = Extract<GithubState, { kind: "in" }>;

/** Git's name and email after a fill from the account. The address is the one the account shows
 * on its profile, or its private commit address when it shows none, and it replaces whatever the
 * field held. The name is the account's when it has set one; an account that has not (every new one)
 * leaves the field as it stands, and an empty field takes the login, since a name is what git and
 * the overlay's save both need. */
export function filled(
  identity: { name: string; email: string },
  account: Pick<GithubAccount, "login" | "name" | "email">,
): { name: string; email: string } {
  return { name: account.name ?? (identity.name.trim() ? identity.name : account.login), email: account.email };
}

/** The fill, said on its button before the press: the two values by name, since the address
 * replaces one the person may have typed. A private commit address reads as a wrong value to
 * anyone who has not met one, so it gets a line saying what it is. */
export function fillTip(fill: { name: string; email: string }): { text: string; detail?: string } {
  const text = `Fills in ${fill.name} and ${fill.email}`;
  if (!isNoreplyEmail(fill.email)) return { text };
  return {
    text,
    detail:
      "This is the private commit address GitHub gives your account. No mail reaches it. Commits with it still count as yours on GitHub.",
  };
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
 * changed in a terminal, so it is asked again each time the panel opens. `identity` is what the
 * fields hold, and `onFill` is handed what they should hold instead: after a sign-in pressed here,
 * and on "use for name and email", whose tip is worded from the same pair the press hands over.
 *
 * The press is remembered because the sign-in finishes minutes later, often with the panel shut,
 * and every shell hears of it: only the one that asked fills its fields. */
export function useGithubRow(
  open: boolean,
  identity: { name: string; email: string },
  onFill: (next: { name: string; email: string }) => void,
): GithubConnectProps | null {
  const github = useStore((s) => s.github);
  const fill = github?.kind === "in" ? filled(identity, github) : null;
  const sock = useSock();
  const pressed = useRef(false);
  useOnChange([open], () => {
    if (open) sock?.send({ t: "github-read" });
  });
  useOnChange([github?.kind], () => {
    if (!github) return;
    if (fill && pressed.current) onFill(fill);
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
    ...(fill ? { fillTip: fillTip(fill) } : {}),
    onFill: () => {
      if (fill) onFill(fill);
    },
  };
}
