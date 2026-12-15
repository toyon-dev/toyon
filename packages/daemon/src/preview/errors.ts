// What the preview's page threw, per worktree, as the person's browser reported it through the
// bridge and the shell. Held here rather than in the shell: the block behind every message is
// composed here, and that block is how the agent hears it. What is held is what the page has
// thrown since it last loaded; a load wipes it, so a page that comes back clean after a fix has
// nothing to say. Nothing goes on the transcript and nothing goes to the agent unasked: the dev
// server hot-swaps every file the agent writes, a half-written edit throws as a matter of course,
// and a row for each would fill the chat with the turn's rough drafts. The agent's own look at
// the page is asked: the answer to a picture or a press carries what the page threw (`thrown`),
// since a throw a moment after a press leaves the picture as it was and says nothing of why.
//
// Two pages of a worktree throw: the person's preview, and the agent's own page of it, which a
// tab keeps where nobody sees it. Each is held apart. What the agent's page threw answers the
// agent's own pictures and presses of that page and nothing else: the block behind a message is
// about the page the person has in front of them.

import type { Hub } from "../core/hub.ts";
import { log } from "../core/log.ts";

export interface PageErrorDeps {
  hub: Hub;
  /** whether the worktree is on the record: a tab holding a row that has since gone, or any
   * client naming an id, holds nothing here */
  known: (worktreeId: string) => boolean;
  now?: () => number;
}

/** how many of a page's errors are kept: the first ones say what broke, the rest repeat it */
const KEPT = 5;
/** two tabs showing one preview forward the same throw twice; closer than this, it is one */
const TWICE_MS = 1000;
/** how much of one throw a tool's answer carries */
const SAID_MAX = 300;
/** where in the source a throw was, as the shell words it at the end of the message */
const WHERE = / \([^() ]{1,120}:(?:\d+|\?)\)$/;

/** One throw on one line, cut to length for a tool's answer. The cut is before the end, which
 * says where in the source it was thrown. */
function said(error: string): string {
  const s = error.replace(/\s+/g, " ").trim();
  if (s.length <= SAID_MAX) return s;
  const where = WHERE.exec(s)?.[0] ?? "";
  return `${s.slice(0, SAID_MAX - where.length - 1)}…${where}`;
}

/** What a tool's answer says of the throws, as lines to end it with: the sentence that leads
 * them in, then one line each, oldest first. Nothing for no throws, so a page that threw nothing
 * adds no words to the answer. */
export function thrown(lead: string, errors: string[]): string {
  if (errors.length === 0) return "";
  return `\n${lead}:\n${errors.map((e) => `- ${said(e)}`).join("\n")}`;
}

/** `again` is when a throw was last heard a second time and taken for the one before it */
type Held = Map<string, Array<{ message: string; ts: number; again?: number }>>;

export class PageErrorService {
  /** what the person's preview threw, and what the agent's own page did, by worktree */
  private theirs: Held = new Map();
  private agents: Held = new Map();

  constructor(private d: PageErrorDeps) {
    // a worktree that went takes what its pages threw with it
    d.hub.on("worktreesChanged", () => {
      for (const held of [this.theirs, this.agents]) for (const id of held.keys()) if (!d.known(id)) held.delete(id);
    });
  }

  private held(agent: boolean): Held {
    return agent ? this.agents : this.theirs;
  }

  /** a page threw, as the bridge worded it: the person's preview, or with `agent` the agent's
   * own page */
  report(worktreeId: string, message: string, agent = false): void {
    if (!this.d.known(worktreeId)) {
      log.debug("pages", `an error from unknown worktree ${worktreeId} was dropped`);
      return;
    }
    const held = this.held(agent);
    let h = held.get(worktreeId);
    if (!h) {
      h = [];
      held.set(worktreeId, h);
    }
    const now = this.now();
    const last = h.at(-1);
    if (last && last.message === message && now - last.ts < TWICE_MS) {
      last.again = now;
      return;
    }
    h.push({ message, ts: now });
    if (h.length > KEPT) h.splice(0, h.length - KEPT);
  }

  /** the page started over, or hot-swapped what it runs: what it threw before is gone with it,
   * and a throw that is still there comes again on the fresh render */
  loaded(worktreeId: string, agent = false): void {
    this.held(agent).delete(worktreeId);
  }

  /** what the page has thrown since it last loaded, oldest first */
  recent(worktreeId: string, agent = false): string[] {
    return (
      this.held(agent)
        .get(worktreeId)
        ?.map((e) => e.message) ?? []
    );
  }

  /** the moment on the clock the throws are stamped with, to ask `since` about later */
  now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** What the page has thrown after that moment, oldest first. Not at it: what a call set off
   * comes back from a browser, never in the millisecond the call began. A page that loaded in
   * between holds only what it threw since. A throw heard twice counts by the second hearing: the
   * same press made twice in a second throws the same thing, and the second call is told so too. */
  since(worktreeId: string, from: number, agent = false): string[] {
    const held = this.held(agent).get(worktreeId) ?? [];
    return held.filter((e) => (e.again ?? e.ts) > from).map((e) => e.message);
  }

  /** the paragraph behind a message that says what the person's preview has thrown, or nothing */
  ambient(worktreeId: string): string | undefined {
    const errors = this.recent(worktreeId);
    if (errors.length === 0) return undefined;
    return `The preview has thrown since it last loaded:\n${errors.map((e) => `- ${e}`).join("\n")}`;
  }
}
