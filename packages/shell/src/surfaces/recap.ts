// The recap line: where the work stands, as the agent's own sentence about it. The composer opens
// on it as its placeholder, and the rail row's tip carries it.

import type { Landing, LandMark, LastTurn, PrState, TurnFacts } from "@toyon/shared";
import { ago } from "./util.ts";

/** a clause that ends the line gets its full stop, unless it brought its own; a cut line's
 * ellipsis is its end */
export const ended = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** the longest line a card prints of text it did not write (a first message, what a landing
 * carried): past it the line is cut at a word */
export const LINE_MAX = 160;

/** one line of someone else's text: whitespace folded, cut at a word past the measure; a place
 * that shows two lines passes twice the measure */
export function clipLine(text: string, max = LINE_MAX): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).trimEnd()}…`;
}

/** What one landing carried, as a clause with no stop: its subjects on one line, cut at the
 * measure. Nothing for a landing with no subjects: the state above already says it landed. The
 * PR it went through is not named here; `landedLine` puts it in front. */
export function landedWhat(mark: Pick<LandMark, "subjects">): string | undefined {
  return mark.subjects.length ? clipLine(mark.subjects.join("; ")) : undefined;
}

/** what one landing carried, led by the PR it went through when it did */
export function landedLine(mark: LandMark): string | undefined {
  const what = landedWhat(mark);
  if (!what) return undefined;
  return mark.pr === undefined ? what : clipLine(`PR #${mark.pr}: ${what}`);
}

/** A pull request as a row's press names it: by its number. A piece's landing knows only where
 * the pull request is, so the number is read off the address when the record carries none, and
 * an address with no number in it is "the PR". */
export function prWord(url: string, pr?: number): string {
  const n = pr ?? url.match(/\/pull\/(\d+)/)?.[1];
  return n === undefined ? "the PR" : `#${n}`;
}

/** The lines that say what a row landed, under a card's state or an archived chat's last word:
 * one per landing, oldest to newest and the newest `max` of them, led by how many landings came
 * before those. One landing is its line alone; several carry their age, which is what tells them
 * apart. A landing with nothing to say is skipped. The subjects stay as they were written, like
 * the first message above them: a capital put on "shell: fix" reads as Toyon's word, not git's. */
export function landedLines(lands: readonly LandMark[] | undefined, max = 3): string[] {
  const said: Array<{ at: number; line: string }> = [];
  for (const m of lands ?? []) {
    const line = landedLine(m);
    if (line) said.push({ at: m.at, line });
  }
  if (said.length === 0) return [];
  const shown = said.slice(-max);
  const earlier = said.length - shown.length;
  const lines = shown.map(({ at, line }) =>
    said.length === 1 ? ended(line) : `${capital(when(ago(at)))}: ${ended(line)}`,
  );
  return earlier > 0 ? [`${earlier} earlier landing${earlier === 1 ? "" : "s"}.`, ...lines] : lines;
}

/** the PR line's clauses that are a way somewhere, as the line says them */
export const CHECKS_RUNNING = "checks running";
export const CHECKS_FAILED = "checks failed";
export const PREVIEW_UP = "preview up";

/** a clause of the line that opens somewhere: its words, the place, the tip on it, and the
 * context menu's word for opening it */
export type LineLink = { text: string; url: string; tip: string; open: string };

/** The PR line's clauses the composer makes pressable, in the line's order: the checks while
 * they run or once they failed, since that is where the person goes next, and the branch on the
 * team's host. The number stays text: the word before the line is the way to the PR itself. */
export function prLinks(pr: PrState): LineLink[] {
  if (pr.state !== "open") return [];
  const links: LineLink[] = [];
  if (pr.checks === "pending" || pr.checks === "fail") {
    links.push({
      text: pr.checks === "fail" ? CHECKS_FAILED : CHECKS_RUNNING,
      url: `${pr.url}/checks`,
      tip: "Open the checks on GitHub",
      open: "open the checks",
    });
  }
  if (pr.preview) {
    links.push({
      text: PREVIEW_UP,
      url: pr.preview,
      tip: `Open the branch on ${new URL(pr.preview).hostname}`,
      open: "open the preview",
    });
  }
  return links;
}

/** The line cut at its pressable clauses: text and links in reading order, for the composer to
 * draw. A clause counts only whole, between the line's own joins and before its stop, so a line
 * that happens to use the words mid-sentence is left alone, and a link whose clause the line
 * does not say (checks pending under automerge, which the line does not mention) is dropped. */
export function lineParts(line: string, links: LineLink[]): (string | LineLink)[] {
  const parts: (string | LineLink)[] = [];
  let rest = line;
  for (const link of links) {
    const m = new RegExp(`(^|; |, )${link.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=;|\\.|$)`).exec(rest);
    if (!m) continue;
    const at = m.index + (m[1] ?? "").length;
    if (at > 0) parts.push(rest.slice(0, at));
    parts.push(link);
    rest = rest.slice(at + link.text.length);
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The worktree's PR as the placeholder's first line: what GitHub is waiting on, or that it is
 * done. Read while the PR stands between the work and main. */
export function prLine(pr: PrState): string {
  const n = `PR #${pr.number}`;
  if (pr.state === "merged") return `${n} merged.`;
  if (pr.state === "closed") return `${n} was closed without merging.`;
  // the branch running on the team's host is a fact beside what GitHub waits on, said last
  const up = pr.preview ? `; ${PREVIEW_UP}.` : ".";
  // in the queue, what GitHub waits on is the queue's own business: the PR's checks and review
  // are behind it. "the queue's checks": the PR's checks tab does not show them, so the words
  // are not the ones the line links.
  if (pr.queued) {
    if (pr.queued === "failed") return `${n} failed in the merge queue${up}`;
    const doing = { waiting: "", checking: "; the queue's checks are running", merging: "; merging now" }[pr.queued];
    return `${n} in the merge queue${doing}${up}`;
  }
  if (pr.automerge) {
    const on = pr.review === "review_required" ? "it is approved and checks pass" : "checks pass";
    return `${n} open; GitHub ${pr.queue ? "queues" : "merges"} it when ${on}${up}`;
  }
  if (pr.mergeable === false) return `${n} open; it conflicts with main${up}`;
  if (pr.review === "changes_requested") return `${n} open; changes requested${up}`;
  if (pr.checks === "fail") return `${n} open; checks failed${up}`;
  if (pr.checks === "pending") return `${n} open; checks running${up}`;
  if (pr.review === "review_required") return `${n} open; waiting on review${up}`;
  if (pr.review === "approved") return `${n} approved${pr.checks === "pass" ? ", checks pass" : ""}${up}`;
  return `${n} open and ready to merge${up}`;
}

/** what the land press does to an open PR, for the word's tip: the repo's own command where the
 * settings name one, else a merge, or on a base branch that merges through a queue, a place in
 * the queue */
export function mergeTip(pr: Pick<PrState, "queue">, mergeWith?: string): string {
  if (mergeWith) return `Land the PR with ${mergeWith}`;
  return pr.queue
    ? "Add the PR to the merge queue; GitHub merges it in turn"
    : "Merge the PR now, by the method the repo allows";
}

/** GitHub would take the merge now: nothing waiting, nothing failed, nothing conflicting, and
 * not in a merge queue already, which is a merge under way. Where the repo's own command lands
 * the PR (`mergeWith`), an open PR is enough: when it may land is the command's to say, and a
 * command that failed is run again by the same press. */
export function prCanMerge(pr: PrState, mergeWith?: string): boolean {
  if (mergeWith) return pr.state === "open";
  return (
    pr.state === "open" &&
    !pr.automerge &&
    !pr.queued &&
    pr.mergeable !== false &&
    pr.review !== "changes_requested" &&
    pr.review !== "review_required" &&
    pr.checks !== "fail" &&
    pr.checks !== "pending"
  );
}

export const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** Why the verdict has no commit message, when it has none and the work needs one to land:
 * `unwritten` when no verdict has been written, or the tree moved under the one there is, so the
 * check writes it; `pending` while that runs; `unanswered` when the question went unanswered and
 * is worth asking again (the agent was down, or its reply carried no message, which an agent with
 * a quick model can be asked to redo), which the land does itself before it commits, so the word
 * stays; `unasked` when nothing could answer it (`quick` false: the agent has no quick model), so
 * the message is the person's to write and the land waits on it. Null with a message in
 * hand, or with nothing uncommitted, since a land only commits first when there is something to
 * commit. A failed check is null too: its own line stands in front, and the message is not what
 * is missing. */
export type MessageGap = "unwritten" | "pending" | "unanswered" | "unasked";
export function messageGap(l: Landing | undefined, dirty: number, quick: boolean): MessageGap | null {
  if (dirty === 0 || l?.subject) return null;
  if (!l || l.stale) return "unwritten";
  if (l.check === "pending") return "pending";
  if (l.check === "fail") return null;
  return l.unanswered || quick ? "unanswered" : "unasked";
}

/** The check word's tooltip, the same on the composer and the commit box: what the press runs and
 * what it writes, and why it is offered again when it is. */
export function checkTip(l: Landing | undefined, hasCheck: boolean): string {
  if (l?.stale)
    return `The work changed since this was written. ${hasCheck ? "Run the check again and refresh" : "Refresh"} the message.`;
  return `${hasCheck ? "Run the repo's check here and write" : "Write"} the recap and the commit message.`;
}

/** The land word's tip for a commit whose message the question never came back with: the press
 * asks again, and the check is not run for it. */
export const MESSAGE_AT_PRESS = "No commit message yet: one is written before the commit.";

/** The line for a message nobody here can write: which agent cannot, when known, and the field
 * it is written in. The agent's own page says the same once, with what would change it. */
export function noMessageLine(who?: string): string {
  return who
    ? `No commit message: ${who} has no quick model to write one. Write it in the changes panel.`
    : "No commit message yet: write one in the changes panel.";
}

/** What stands between the work and landing, as the placeholder's first line: the check running,
 * the check failed, or a message that has to be written by hand. Null once the work can land,
 * when the line is the verb and the recap. `dirty` is the uncommitted count, since a land with
 * nothing to commit needs no message; `quick` and `who` are the worktree's agent, for the gap. */
export function landingLine(l: Landing, dirty = 0, quick = true, who?: string): string | null {
  if (l.check === "pending") return "Checking the work…";
  if (l.check === "fail") {
    const first = l.checkTail
      ?.split("\n")
      .find((line) => line.trim())
      ?.trim();
    return `Check failed${first ? `: ${ended(first)}` : "."}`;
  }
  if (messageGap(l, dirty, quick) === "unasked") return noMessageLine(who);
  return null;
}

/** What would land, for the verb's tooltip: `count` is the files that would go, uncommitted or
 * committed. Empty when there is nothing to count and no check ran. */
export function landFacts(l: Landing, count: number): string {
  const facts = factsOf(l, count);
  return facts ? ended(capital(facts)) : "";
}

/** the facts as a clause, no capital and no stop, so a label can lead them */
function factsOf(l: Landing, count: number): string {
  const files = count > 0 ? `${count} ${count === 1 ? "file" : "files"} changed` : "";
  const check = l.check === "pass" ? "check passed" : "";
  return [files, check].filter(Boolean).join(", ");
}

/** a clause after a label: the model's opening capital comes down when the first word is a plain
 * one; a name (ChatLog.tsx, API) keeps its case */
const clause = (text: string) =>
  /^[A-Z][a-z]+(\s|$)/.test(text) ? `${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;

/** How far the branch trails main, for the land verb's tooltip: the count is decided at the
 * press, since land takes main in before anything else, so it is said there and not on a row of
 * its own under the box, which would leave as the land ran and move the verb from under the
 * cursor. Empty when the branch is level. */
export function behindFact(defaultBranch: string, behind: number | undefined): string {
  const n = behind ?? 0;
  return n > 0 ? `${n} behind ${defaultBranch}; land takes it in first.` : "";
}

/** What is here to check, when no sentence and no message says it: the count alone */
export function filesLine(count: number): string {
  return count > 0 ? ended(capital(`${count} ${count === 1 ? "file" : "files"} changed`)) : "";
}

/** Under the verb's line, what is in the way, so a second line is itself the signal: rewritten
 * after every turn, the box is scanned far more often than it is read. What is left when the
 * model did not read the work as done, behind a fixed label. A tree that moved since the verdict
 * was written says so instead, which is why the word above is `check` and not `land`. Never a
 * refusal: the word stays. Null when the work is ready: the word alone says so, and its tooltip
 * carries the facts. */
export function verdictLine(l: Landing): string | null {
  if (l.stale) return "Changed since this was written.";
  return l.why ? `Not ready: ${ended(clause(l.why))}` : null;
}

/** what the verb's line says after the word, as a whole sentence */
export function verbLine(text: string): string {
  return ended(text);
}

/** How it stopped, for a stop with no sentence to say it: recaps set to facts, a sentence still
 * being written, or none that came back. The counts of turns and edits are not among them; they
 * are on the transcript right above, and in the line they read as noise in front of the reason. */
/** an age as a clause: "just now", "12m ago" */
export const when = (age: string) => (age === "now" ? "just now" : `${age} ago`);

function facts(end: LastTurn["end"], f: TurnFacts, age: string): string {
  switch (end) {
    case "asking":
      return `Waiting on you${age === "now" ? "" : ` for ${age}`}${f.ask ? `: ${ended(f.ask)}` : "."}`;
    case "failed":
      if (f.auth) return `Stopped ${when(age)}: not logged in.`;
      return f.error ? `Failed ${when(age)}: ${ended(f.error)}` : `Failed ${when(age)}.`;
    case "stopped":
      // the agent ends its turn on a plan sent back and waits for the notes; this line is the
      // composer's placeholder, so it says what to type
      return f.planBack ? `Sent the plan back ${when(age)}. Say what to change.` : `Stopped ${when(age)}.`;
    case "done":
      return f.cut ? `Ended early ${when(age)} (${f.cut}).` : `Finished ${when(age)}.`;
  }
}

/** The sentence is the whole line when there is one: the rail row beside it carries the time, and
 * how it ended is what the sentence says. Without one, the facts are all there is, and they lead
 * with how long ago because nothing else would say it. */
export function recapLine(turn: LastTurn): string {
  const text = turn.recap?.text;
  return text ? ended(text) : facts(turn.end, turn.facts, ago(turn.at));
}

/** The last stop's sentence under a busy row's state. The agent has been sent on since, so the
 * line is marked as that stop's and dated, or "ready to land" under "Agent working" reads as the
 * turn in flight. Nothing when the stop left no sentence: an unfinished stop (an ask, a failure)
 * has only its facts, and those are what the row moved on from. */
export function lastStopLine(turn: LastTurn): string | undefined {
  const text = turn.recap?.text;
  return text ? `Last stop, ${when(ago(turn.at))}: ${ended(clause(text))}` : undefined;
}
