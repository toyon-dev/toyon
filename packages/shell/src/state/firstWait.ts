// The wait between a first project's first message and the chat that answers it. A machine new
// to Toyon is still downloading its agent when that message is written, and an agent nobody has
// used is not signed in, so the message meets one or both before it can be read. This says which
// stands in the way, for the page that takes the centre while it does.
//
// Nothing new holds the message. Before the agent can take it, it is the send the new-project
// view left for the project's own box (`autoSend`), which the composer spends once the agent is
// up. After that it is with the daemon, which keeps a message refused for want of a login and
// sends it again when one goes through.

import { type AgentInfo, isOwned } from "@toyon/shared";
import { type ChatItem, isGreenfield, localOf, repoById, type State, trunkOf, worktreeById } from "./store.ts";

/** `download`: the agent's adapter is on its way. `failed`: it is not, and why. `starting`: it is
 * here, and whether it is signed in is still being found out. `signin`: it asked to be. */
export type FirstWaitStage = "download" | "failed" | "starting" | "signin";

/** The daemon has looked at the agent and said what it found: models to offer, who it is signed
 * in as, or why the look failed. Until then nothing says whether a message would be taken. */
export function agentAnswered(a: AgentInfo): boolean {
  return !!a.models?.length || a.auth !== undefined || !!a.checkFailed;
}

/** the daemon's look found no login: a message sent now is refused and kept until there is one */
const signedOut = (a: AgentInfo | undefined): boolean => !!a && (a.auth?.kind === "none" || !!a.checkFailed);

type AuthItem = Extract<ChatItem, { kind: "auth" }>;

/** The first message's own row once it is sent: the one worktree of a project that still has
 * nothing in it, whose chat holds nothing from the agent yet. Null on any other row. */
function firstTurn(s: State): { id: string; chat: ChatItem[]; agent: string } | null {
  const wt = worktreeById(s, s.activeId);
  if (wt?.worktree.kind !== "worktree") return null;
  const repo = repoById(s, wt.repoId);
  if (!repo?.needsSetup || !trunkOf(s, wt.repoId)?.empty) return null;
  const started = s.rows.filter((w) => isOwned(w) && w.repoId === wt.repoId && w.worktree.kind === "worktree");
  if (started.length !== 1) return null;
  const chat = localOf(s, wt.id).chat;
  // the person's words, the ask for a login and what the provider said of it are all that may be
  // there: anything else is the agent at work, and the chat is the place to read it
  if (chat.some((i) => i.kind !== "user" && i.kind !== "auth" && i.kind !== "error")) return null;
  return { id: wt.id, chat, agent: wt.worktree.agent ?? s.defaultAgent };
}

/** the login the agent asked for on the first message's row, while it is still owed */
export function firstWaitAuth(s: State): AuthItem | null {
  const turn = firstTurn(s);
  if (!turn || turn.chat.some((i) => i.kind === "auth" && i.done)) return null;
  return turn.chat.find((i): i is AuthItem => i.kind === "auth") ?? null;
}

/** the agent the first message waits on: the one picked for new work, or the row's own once sent */
export function firstWaitAgent(s: State): AgentInfo | undefined {
  const id = firstTurn(s)?.agent ?? s.defaultAgent;
  return s.agents.find((a) => a.id === id);
}

/** Which wait stands between the first message and its chat, or null when none does: the agent
 * is up and signed in, or this is not a first project's first message at all. */
export function firstWaitStage(s: State): FirstWaitStage | null {
  if (isGreenfield(s)) {
    const a = firstWaitAgent(s);
    if (!a) return null;
    // sent a moment ago, and the row made for it is not listed yet: the page that was up stays,
    // so the box does not show through between two stages of one wait
    if (localOf(s, s.activeId).sending?.message) return signedOut(a) ? "starting" : null;
    if (!s.autoSend || s.autoSend !== s.activeId) return null;
    if (a.available) return agentAnswered(a) ? null : "starting";
    return a.installing || a.install === "missing" ? "download" : "failed";
  }
  const turn = firstTurn(s);
  if (!turn) return null;
  // a login that went through closes every card at once, and the message is on its way again
  if (turn.chat.some((i) => i.kind === "auth" && i.done)) return null;
  if (turn.chat.some((i) => i.kind === "auth")) return "signin";
  // an error with no login asked for is the agent's own failure, which the chat reports
  if (turn.chat.some((i) => i.kind === "error")) return null;
  return signedOut(firstWaitAgent(s)) ? "starting" : null;
}

/** the wait is on the first message's own row, sent: the chat dock would show the same login
 * beside the page, so it stays shut until the page is done */
export function firstWaitSent(s: State): boolean {
  return !isGreenfield(s) && firstWaitStage(s) !== null;
}

/** the message that is waiting, as it was written: in the box, on its way, or first on the chat */
export function firstWaitMessage(s: State): string {
  const l = localOf(s, s.activeId);
  if (isGreenfield(s)) return (l.sending?.message?.text ?? l.draft).trim();
  const said = l.chat.find((i): i is Extract<ChatItem, { kind: "user" }> => i.kind === "user");
  return (said?.text ?? l.sending?.message?.text ?? "").trim();
}
