// Whether a worktree is ready to land, decided after every finished turn: the repo's check runs
// in the worktree with its output on the transcript, and beside it the agent's quick model is
// asked for a commit message, whether the work reads as done, and one sentence on where it stands.
// The check decides; the model's doubt is kept as a sentence. The verdict is about the tree, not
// the turn: one that says the work can land stands through a new turn for as long as the tree is
// the one it saw, so a message that only asks, or sends the agent to work somewhere else, leaves
// the word where it was. A turn Toyon itself sent to fix a failure is the one kind that is sure
// to move the tree, so it takes the verdict with it as it starts, before a file has moved: a
// press on the word while the agent rebases would meet the same conflict, or tear the agent's
// rebase down. A run still out when a turn starts goes on beside it by the same rule: the check
// and the message are about the tree the run started on, and they are kept if the tree is still
// that one when the answer comes, dropped the moment a file moves under the turn.
// A tree that changes under a verdict goes stale (service.gitStatus), and the
// same question can be asked again by hand, or the check alone re-run after a discard, which
// narrows the work without changing what the sentence and the message say about it. A message the
// question never came back with is asked for alone, by the land that needs it. The sentence
// is the turn's recap and stays with the turn.

import {
  type AgentStatus,
  baseOf,
  canLand,
  describeDuration,
  isBusy,
  keepsCopiesApart,
  type Landing,
  type LastTurn,
  type RepoInfo,
  timeoutFor,
  type WorktreeInfo,
} from "@toyon/shared";
import { answerPrompt, type LandInput, type LandVerdict, landPrompt } from "../agent/landing.ts";
import { firstAskOf, turnsSince } from "../agent/recap.ts";
import type { TranscriptEntry } from "../agent/transcript.ts";
import { UserError } from "../core/errors.ts";
import type { Hub } from "../core/hub.ts";
import { fireAndForget, log } from "../core/log.ts";
import type { StateStore } from "../core/state.ts";
import type { ExecOpts, ExecResult } from "../exec/service.ts";
import { git } from "../git/exec.ts";
import { aheadBehind, committedFiles, statusFiles, treeFingerprint } from "../git/status.ts";
import { configFor } from "../repos/config.ts";
import type { RunService } from "../runs/service.ts";
import { migrationMatch } from "./backend.ts";
import type { WorktreeService } from "./service.ts";
import type { TreeState } from "./treeState.ts";

export interface LandingServiceDeps {
  state: StateStore;
  hub: Hub;
  /** `tree` is the one reader of the row's git state (treeState.ts); without it (tests) the
   * work question asks git itself */
  worktrees: Pick<WorktreeService, "setLanding"> & { tree?: Pick<TreeState, "refresh"> };
  /** the wait on the check, as the row carries it: how long, what it printed last, whether it was killed */
  runs: Pick<RunService, "begin" | "drop">;
  transcript: (worktreeId: string) => readonly TranscriptEntry[];
  /** run the repo's check in the worktree and report how it ended: its rows on the transcript,
   * or only when it fails with `quiet`; killed at `timeoutMs` */
  check: (worktreeId: string, command: string, opts?: ExecOpts) => Promise<ExecResult>;
  /** the verdict and message from the worktree's own agent, or null; without it the check decides */
  judge?: (wt: WorktreeInfo, prompt: string) => Promise<LandVerdict | null>;
  /** the sentence alone, for a finished turn with nothing to land; without it the line is the facts */
  recap?: (wt: WorktreeInfo, prompt: string) => Promise<string | null>;
}

/** how much of a failed check the placeholder gets: its last lines, where the verdict usually is */
const TAIL_CHARS = 400;
/** how much of the next commit's diff summary the question carries */
const DIFF_CHARS = 2_000;
/** how much of the branch's committed summary rides along as context */
const CONTEXT_CHARS = 800;
/** how many of one repo's checks run at once. Four checks on one machine take longer than four
 * in a row, and every verdict is late instead of one; two keeps a second row moving while the
 * first is checked. Per repo, since a check's cost is the repo's, and the person waiting is
 * looking at one project. */
export const CHECK_SLOTS = 2;

/** A run of the verdict that is still out. The check reads the tree for as long as it runs, so
 * its answer is about the tree only if nothing else wrote there meanwhile. At rest nothing does
 * but the person's own hand; a turn might. */
interface Flight {
  /** the run's stamp, the one `judging` holds while it is the newest */
  at: number;
  /** the tree's fingerprint as the run started */
  before: string;
  /** a turn is running beside the run, or ended with no reading of the tree yet: the answer
   * counts only if the tree is still the one the run started on */
  turning: boolean;
  /** the turn that was the last one as the run started: the sentence the answer carries is its */
  turn: number | undefined;
  /** the run's question, from when it is asked until the run is over: it settles on the answer
   * and never rejects, and a press that needs the message waits on this one rather than ask a
   * second beside it */
  asking?: Promise<LandVerdict | null>;
}

/** one run of the verdict: what it is for, and whether the model is asked or only the check runs */
interface Run {
  /** the moment this run was asked for; a run stamped later supersedes it */
  at: number;
  /** ask the model for the message and the sentence, or keep the ones the verdict has */
  ask: boolean;
  /** the check's rows on the transcript only when it fails */
  quiet: boolean;
  /** what the person typed after the verb: a fact the commit message is asked to carry */
  note?: string | undefined;
}

export class LandingService {
  /** the run each worktree's verdict is being written by, so a slower answer to an older run is dropped */
  private judging = new Map<string, number>();
  /** the runs still out, by worktree */
  private flights = new Map<string, Flight>();
  /** worktrees whose agent is mid-turn: a run started or still out then answers only for a tree
   * the turn left alone */
  private busy = new Set<string>();
  /** the daemon is going down: a run in flight writes nothing more, and its pending mark is left
   * for the next daemon to finish, since the check it was killed under and the question its agent
   * died under are not answers */
  private stopping = false;

  constructor(private d: LandingServiceDeps) {
    d.hub.on("turnSettled", (id, turn) => fireAndForget(id, this.settle(id, turn), "landing verdict"));
    // the message a hook turned down is written again, told what the hook said
    d.hub.on("messageRefused", (id, said) =>
      fireAndForget(
        id,
        this.judge(id, `The commit-msg hook refused the last message, saying: ${said}`),
        "landing message after a refusal",
      ),
    );
    d.hub.on("agentStatus", (id, status) => {
      this.note(id, status);
      if (status === "working") this.turnStarts(id);
    });
    // the fix turn is sent to change the tree, so no verdict about it stands; the check after
    // the turn decides again
    d.hub.on("fixAsked", (id) => this.clear(id));
    // a file moved under a check that a turn is running beside: nothing will read its answer
    d.hub.on("treeLeftCheck", (id) => {
      if (this.flying(id)?.turning) this.clear(id);
    });
  }

  /** A new turn may be new work or none. A verdict that says the work can land stays: the
   * fingerprint retires it the moment a file moves, and the turn's end reads the tree again. A
   * run still out stays the same way: a message that only asks should not cost the person the
   * suite's minutes and the message already written, and the run is dropped when a file moves
   * (treeLeftCheck) or when its answer finds a different tree. A failed check goes: it is what
   * the turn is most likely here to fix. */
  private turnStarts(worktreeId: string) {
    const landing = this.d.state.worktree(worktreeId)?.landing;
    const flight = this.flying(worktreeId);
    if (flight && landing?.check === "pending") {
      flight.turning = true;
      return;
    }
    if (!landing?.ready) return this.clear(worktreeId);
    // the check is in and its run's own question is still out: the message stays on its way the
    // same way, and is taken only if the turn leaves the tree as the verdict read it
    if (flight?.asking) {
      flight.turning = true;
      return;
    }
    // the words being refreshed behind a standing verdict were about the turn before this one
    this.judging.delete(worktreeId);
  }

  /** the run still out on a worktree, when it is the newest one asked for */
  private flying(worktreeId: string): Flight | undefined {
    const flight = this.flights.get(worktreeId);
    return flight && this.judging.get(worktreeId) === flight.at ? flight : undefined;
  }

  /** the commit message is being written: the newest run's question is still out. Read per
   * frame and kept nowhere, so a daemon that went down under the question leaves no mark of it. */
  writing(worktreeId: string): boolean {
    return !!this.flying(worktreeId)?.asking;
  }

  private note(worktreeId: string, status: AgentStatus) {
    if (isBusy(status)) this.busy.add(worktreeId);
    else this.busy.delete(worktreeId);
  }

  private clear(worktreeId: string) {
    this.judging.delete(worktreeId);
    this.flights.delete(worktreeId);
    // a check still running is about a tree that is changing: killed, since nothing will read its
    // answer, and a suite that takes twenty minutes is not left to run for nobody
    this.d.runs.drop(worktreeId, "check");
    this.d.worktrees.setLanding(worktreeId, undefined);
  }

  /** The verdicts the last daemon left mid-run: a record still pending was written when its run
   * started and never settled, because the process went down under the check or the question.
   * Each runs again from the top, the check and the question both. */
  boot() {
    for (const wt of this.d.state.worktrees) {
      if (wt.landing?.check !== "pending" || !canLand(wt)) continue;
      fireAndForget(wt.id, this.run(wt, { at: wt.landing.at, ask: true, quiet: false }), "landing verdict resumed");
    }
  }

  /** before the agents are closed: whatever is mid-run stays pending for boot() to finish */
  stop() {
    this.stopping = true;
  }

  private async settle(worktreeId: string, turn: LastTurn) {
    const wt = this.d.state.worktree(worktreeId);
    if (!wt || !canLand(wt)) return;
    const tree = await treeFingerprint(wt.path);
    const l = wt.landing;
    // what is already said about the tree this turn left: a verdict written about these bytes, or
    // a run still out that started on them
    const settled = l && l.check !== "pending" && l.fingerprint === tree ? l : undefined;
    const held = settled?.ready ? settled : undefined;
    const flight = l?.check === "pending" ? this.flying(worktreeId) : undefined;
    const flying = flight?.before === tree ? flight : undefined;
    // read at rest and found as the run saw it: what moves the tree from here is the person's hand
    if (flying) flying.turning = false;
    if (turn.end !== "done") {
      if (!held && !flying) this.clear(worktreeId);
      return;
    }
    if (!(await this.hasWork(wt))) {
      // nothing to judge and no message to write, but the turn still said something worth a line
      this.clear(worktreeId);
      return this.recapAnswer(wt, turn);
    }
    if (held) return this.reword(wt, turn, held);
    // The turn changed nothing, and the check is running on these bytes or has failed on them
    // while the turn ran: neither is run again for a turn that only answered. The turn is owed
    // its sentence, asked for beside the run, whose own answer is about the turn before.
    if (flying || settled) return this.recapAnswer(wt, turn, true);
    await this.run(wt, { at: turn.at, ask: true, quiet: false });
  }

  /** A finished turn that left the tree as the verdict saw it. The check's answer was about these
   * same bytes, so it does not run again and the word never leaves the box. What the turn said can
   * still settle or raise a doubt, and the turn is owed its sentence, so the question is asked
   * again behind the standing verdict. The message stays the one already offered: the change it
   * names has not moved, and a subject that rewrote itself after every reply would not read as
   * the name of anything. */
  private async reword(wt: WorktreeInfo, turn: LastTurn, held: Landing) {
    if (!this.d.judge) return;
    const worktreeId = wt.id;
    const repo = this.d.state.requireRepo(wt.repoId);
    this.judging.set(worktreeId, turn.at);
    const started = Date.now();
    const prompt = landPrompt(await this.landInput(wt, repo));
    let verdict: LandVerdict | null = null;
    try {
      verdict = await this.d.judge(wt, prompt);
    } catch (e) {
      // the verdict as it stood is still true of the tree; only its words go unrefreshed
      log.warn(worktreeId, "landing verdict kept its words: the question went unanswered", e);
    }
    if (this.stopping || this.judging.get(worktreeId) !== turn.at) return;
    this.judging.delete(worktreeId);
    const row = this.d.state.worktree(worktreeId);
    // landed, discarded or checked again by hand while the question was out: not this verdict any more
    const now = row?.landing;
    if (!verdict || !row || !now?.ready || now.fingerprint !== held.fingerprint) return;
    // the doubt is rewritten from this answer, and the tree was just read as the one it saw
    const { why: _was, stale: _moved, ...rest } = now;
    const caveat = await this.sharedMigration(wt, repo);
    const doubt = [!verdict.ready && verdict.why ? verdict.why : "", caveat ?? ""].filter(Boolean).join(". ");
    const landing: Landing = { ...rest, at: turn.at, ...(doubt ? { why: doubt } : {}) };
    // a message is taken only where none was written, and with it goes the mark that one was owed
    if (!landing.subject && verdict.subject) {
      landing.subject = verdict.subject;
      if (verdict.body) landing.body = verdict.body;
      delete landing.unanswered;
    }
    if (row.lastTurn?.at === turn.at && verdict.recap) row.lastTurn.recap = { at: Date.now(), text: verdict.recap };
    log.info(
      worktreeId,
      `landing: tree unchanged, check not run again${doubt ? ", doubted" : ""}, ${Date.now() - started}ms`,
    );
    this.d.worktrees.setLanding(worktreeId, landing);
  }

  /** The sentence for a turn that answered rather than changed anything. It is stamped only while
   * the turn it describes is still the last one: a new turn drops the question with the verdict's
   * own bookkeeping, and a slower answer to an older turn is left out. `beside` is the same
   * sentence asked while a run of the verdict is out or its answer stands: the bookkeeping is
   * the run's and stays untouched, and the turn's own stamp alone decides. */
  private async recapAnswer(wt: WorktreeInfo, turn: LastTurn, beside = false) {
    if (!this.d.recap) return;
    const worktreeId = wt.id;
    const entries = this.d.transcript(worktreeId);
    const turns = turnsSince(entries, 0);
    // a turn with no words, tools alone or an empty reply, has nothing to recap
    if (!turns.at(-1)?.reply.trim()) return;
    if (!beside) this.judging.set(worktreeId, turn.at);
    const started = Date.now();
    let text: string | null = null;
    try {
      text = await this.d.recap(wt, answerPrompt({ title: wt.title, firstAsk: firstAskOf(entries), turns }));
    } catch (e) {
      log.warn(worktreeId, "answer recap failed", e);
    }
    if (!beside) {
      if (this.judging.get(worktreeId) !== turn.at) return;
      this.judging.delete(worktreeId);
    }
    const record = this.d.state.worktree(worktreeId)?.lastTurn;
    if (!text || !record || record.at !== turn.at) return;
    record.recap = { at: Date.now(), text };
    log.info(worktreeId, `answer recap, ${Date.now() - started}ms`);
    this.d.state.save();
    this.d.hub.emit("worktreesChanged");
  }

  /** The verdict by hand: the same check and the same question, for a tree that moved under the
   * last one, a turn that stopped short of one, or a row that never had one. Refused with nothing
   * to land. Asked mid-turn it runs beside the turn, and its answer stands if the turn leaves the
   * tree alone; otherwise the turn's end asks again. The run goes on in the background; the box
   * reads pending from the first frame. A note typed after the verb goes to the model with the
   * question, so the message can say what the diff alone does not. */
  async judge(worktreeId: string, note?: string): Promise<void> {
    const wt = this.d.state.requireWorktree(worktreeId);
    if (!canLand(wt)) throw new UserError("nothing to land from here");
    if (!(await this.hasWork(wt))) throw new UserError("nothing to check: no changes here");
    const trimmed = note?.trim();
    fireAndForget(
      worktreeId,
      this.run(wt, { at: Date.now(), ask: true, quiet: false, ...(trimmed ? { note: trimmed } : {}) }),
      "landing verdict by hand",
    );
  }

  /** The check alone, after a discard narrowed the work: the sentence and the message still
   * describe what is left, so the model is not asked again, and a check that passes leaves no rows
   * on the transcript. A row with no verdict to refresh, or mid-turn, is left alone. */
  recheck(worktreeId: string): void {
    const wt = this.d.state.worktree(worktreeId);
    if (!wt?.landing || !canLand(wt) || this.busy.has(worktreeId)) return;
    fireAndForget(worktreeId, this.run(wt, { at: Date.now(), ask: false, quiet: true }), "landing recheck");
  }

  /** The message alone, for a land about to commit with none typed and none on the verdict: the
   * question went unanswered when the verdict was written, and the check's answer about these
   * bytes stands, so the press asks again rather than run the suite a second time for the sake of
   * a sentence. The answer goes on the verdict too, where a land that stops further on (a hook, a
   * conflict) leaves it in the box. None when nothing answers, and the land says one is owed. */
  async message(worktreeId: string): Promise<string | undefined> {
    const wt = this.d.state.worktree(worktreeId);
    if (!wt || !this.d.judge) return undefined;
    const repo = this.d.state.requireRepo(wt.repoId);
    // the run's own question is still out: its answer is the message, and a second question
    // beside it would only come later
    let verdict = (await this.flying(worktreeId)?.asking) ?? null;
    if (!verdict?.subject) {
      try {
        verdict = await this.d.judge(wt, landPrompt(await this.landInput(wt, repo)));
      } catch (e) {
        log.warn(worktreeId, "landing message unanswered at the press", e);
      }
    }
    if (!verdict?.subject) return undefined;
    const now = this.d.state.worktree(worktreeId)?.landing;
    if (now && !now.subject) {
      const { unanswered: _owed, ...rest } = now;
      this.d.worktrees.setLanding(worktreeId, {
        ...rest,
        subject: verdict.subject,
        ...(verdict.body ? { body: verdict.body } : {}),
      });
    }
    return verdict.body ? `${verdict.subject}\n\n${verdict.body}` : verdict.subject;
  }

  /** What the question is asked with. The message is for the next commit, so the turns it reads
   * are the ones since the branch's last commit, or its last landing, after which the branch
   * restarted from main: the earlier turns describe work that is committed, and a model shown
   * them writes the subject for that work instead. The landing is read off the record's marks,
   * which every landing writes, the one git did by hand included. */
  private async landInput(wt: WorktreeInfo, repo: RepoInfo): Promise<LandInput> {
    const base = baseOf(repo);
    const entries = this.d.transcript(wt.id);
    const [diff, subjects, committedAt] = await Promise.all([
      diffSummary(wt.id, wt.path, base),
      recentSubjects(wt.path, base),
      lastOwnCommitAt(wt.id, wt.path, base),
    ]);
    const since = Math.max(committedAt, wt.lands?.at(-1)?.at ?? 0);
    return {
      title: wt.title,
      firstAsk: firstAskOf(entries),
      turns: turnsSince(entries, since),
      earlier: since > 0,
      diffStat: diff.own,
      committedStat: diff.committed,
      recentSubjects: subjects,
    };
  }

  private async hasWork(wt: WorktreeInfo): Promise<boolean> {
    const rec = await this.d.worktrees.tree?.refresh(wt.id);
    if (rec && rec.failedAt === undefined) return rec.core.files.length > 0 || (rec.core.ahead ?? 0) > 0;
    const repo = this.d.state.requireRepo(wt.repoId);
    const files = await statusFiles(wt.path);
    if (files.length > 0) return true;
    const { ahead } = await aheadBehind(wt.path, baseOf(repo));
    return ahead > 0;
  }

  private async run(wt: WorktreeInfo, opts: Run) {
    const worktreeId = wt.id;
    const repo = this.d.state.requireRepo(wt.repoId);
    if (!(await this.hasWork(wt))) return this.clear(worktreeId);
    const before = await treeFingerprint(wt.path);
    // what the verdict keeps when only the check runs again: the words, never the old check's result
    const held = opts.ask ? undefined : wt.landing;
    const kept = {
      ...(held?.why ? { why: held.why } : {}),
      ...(held?.subject ? { subject: held.subject } : {}),
      ...(held?.body ? { body: held.body } : {}),
      ...(held?.unanswered ? { unanswered: true as const } : {}),
    };

    this.judging.set(worktreeId, opts.at);
    // a run asked for under a turn (by hand, or by a turn's end that the next send overtook) is
    // beside it from the start
    const flight: Flight = { at: opts.at, before, turning: this.busy.has(worktreeId), turn: wt.lastTurn?.at };
    this.flights.set(worktreeId, flight);
    const started = Date.now();
    // the box says the check is running rather than going back to its plain placeholder: the gap
    // between the agent's last word and the verdict is where a person is reading. The fingerprint
    // is the tree the run started on, so a file moving under a turn beside it can be told.
    const pending: Landing = { at: opts.at, check: "pending", ready: false, fingerprint: before, ...kept };
    this.d.worktrees.setLanding(worktreeId, pending);
    // still the run being judged: a newer run, or a new turn since, means this answer is stale,
    // and a daemon on its way down means the answer is not one
    const live = () =>
      !this.stopping && this.judging.get(worktreeId) === opts.at && !!this.d.state.worktree(worktreeId);

    // The check and the question go out together: neither reads the other's answer, and each is
    // on the row as soon as it is in. A message that waited on the check was missing for as long
    // as the suite ran, and for good when it hung; a word that waited on the message read as a
    // check still running after it had passed, and a repo with no check read as checking after
    // every turn. The check alone decides the word, so its answer is the verdict the moment it
    // arrives, marked as owed a message until the question's answer is folded in; the message is
    // there for a commit while the check is out, and stays on a failed check for the commit that
    // fixes it. A run that goes stale under either answer writes nothing more.
    const asks = opts.ask && !!this.d.judge;
    // the check is the branch's own: its file names the suite its code passes
    const { config } = configFor(wt, repo);
    const command = config.check?.trim();
    let checkDone = false;
    // the pass was announced as the check ended
    let passed = false;
    const checked = async (): Promise<Checked | undefined> => {
      if (!command) return { check: "none" };
      const ceiling = timeoutFor(config, "check");
      // a check from an earlier run of the verdict is still going: its answer is moot now
      this.d.runs.drop(worktreeId, "check");
      const run = this.d.runs.begin(worktreeId, "check", {
        timeoutMs: ceiling,
        slot: { key: repo.path, max: CHECK_SLOTS },
        memory: true,
      });
      // queued behind the repo's other checks until a slot frees, and then while memory is
      // short; one dropped meanwhile (a new turn, a newer run) never spawns, and one admitted for
      // a run that has since gone stale gives its slot straight back
      if (!(await run.admitted)) return undefined;
      if (!live()) {
        run.finish(null);
        return undefined;
      }
      const waited = Date.now() - started;
      let r: ExecResult;
      try {
        r = await this.d.check(worktreeId, command, { quiet: opts.quiet, timeoutMs: ceiling, onSpawn: run.spawned });
      } catch (e) {
        this.d.runs.drop(worktreeId, "check");
        throw e;
      }
      run.finish(r.exit);
      if (!live()) return undefined;
      const check = r.exit === 0 ? "pass" : "fail";
      let checkTail: string | undefined;
      if (r.exit === "timeout") {
        // the first line of the tail is what the placeholder says, so the ceiling goes first
        checkTail = [`gave up after ${describeDuration(ceiling)}`, tail(r.text)].filter(Boolean).join("\n");
      } else if (check === "fail") checkTail = tail(r.text) || `exit ${r.exit}`;
      // still live and no turn beside it: the tree that passed is the tree as it stands. Beside
      // a turn that is known only once the tree is read, below.
      else if (!flight.turning) {
        passed = true;
        this.d.hub.emit("checkPassed", worktreeId);
      }
      return { check, ran: r, waited, ...(checkTail ? { checkTail } : {}) };
    };
    const asked = async (): Promise<Asked | undefined> => {
      if (!asks || !this.d.judge) return { verdict: null, unanswered: false };
      const prompt = landPrompt({ ...(await this.landInput(wt, repo)), ...(opts.note ? { note: opts.note } : {}) });
      let verdict: LandVerdict | null = null;
      let unanswered = false;
      try {
        verdict = await this.d.judge(wt, prompt);
      } catch (e) {
        if (!live()) return undefined;
        // the question was never put (the agent died, or would not open a session), which is not
        // the model declining: no message is made up, and the verdict says one is still owed, so
        // the land that commits asks again before it does
        log.warn(worktreeId, "landing verdict unanswered", e);
        unanswered = true;
      }
      if (!live()) return undefined;
      // the check is still out: the message and the sentence go on the row now, under the
      // pending mark, rather than waiting on it
      if (!checkDone && verdict) {
        this.recapTurn(worktreeId, verdict, flight);
        this.d.worktrees.setLanding(worktreeId, { ...pending, ...messageOf(verdict) });
      }
      return { verdict, unanswered };
    };
    // what the row's doubt says whatever the model does: read when the check's answer is written
    let caveat: string | undefined;
    /** The check's answer on the row, with the question's when that is in too (`answer`); without
     * it the verdict says a message is owed, which is true for as long as the question is out and
     * after, should it never come back. False when the run went stale, or the tree it read is gone. */
    const write = async (checkResult: Checked, answer: Asked | undefined): Promise<boolean> => {
      const { check, checkTail, waited = 0 } = checkResult;
      const fingerprint = await treeFingerprint(wt.path);
      if (!live()) return false;
      // A turn ran beside the check and the tree is not the one the run started on: the answer is
      // about bytes that are gone, pass or fail, and so is the message. The turn's end asks again
      // about what it leaves.
      if (flight.turning && fingerprint !== flight.before) {
        log.info(worktreeId, `landing: check ${check} dropped, the tree moved under a turn beside it`);
        this.clear(worktreeId);
        return false;
      }
      if (check === "pass" && !passed) {
        passed = true;
        this.d.hub.emit("checkPassed", worktreeId);
      }
      const landing: Landing = {
        at: opts.at,
        check,
        ...(checkTail ? { checkTail } : {}),
        // the facts decide: the model's doubt rides beside the word as `why`, never in front of it
        ready: check !== "fail",
        ...kept,
        ...(answer?.verdict ? messageOf(answer.verdict) : {}),
        ...(!answer || answer.unanswered ? { unanswered: true as const } : {}),
        fingerprint,
      };
      // a migration on a branch whose settings keep no worktree apart lands on the database every
      // other worktree is using: said beside the word, where the doubt is read, never as a toast
      caveat = await this.sharedMigration(wt, repo);
      if (caveat) landing.why = landing.why ? `${landing.why}. ${caveat}` : caveat;
      if (!live()) return false;
      if (answer) {
        this.judging.delete(worktreeId);
        this.flights.delete(worktreeId);
        // the sentence goes on the turn it describes; setLanding saves and broadcasts the record with it
        if (answer.verdict) this.recapTurn(worktreeId, answer.verdict, flight);
      }
      // how long the word took to appear: the check and the side question are the two costs here,
      // and a wait to start, behind the repo's other checks or for memory, is named so a slow
      // verdict has a reason
      log.info(
        worktreeId,
        `landing: check ${check}${landing.why ? ", doubted" : ""}${opts.ask ? "" : ", check only"}${answer ? "" : ", message still out"}, ${Date.now() - started}ms${waited > 100 ? ` (waited ${waited}ms to start)` : ""}`,
      );
      this.d.worktrees.setLanding(worktreeId, landing);
      return true;
    };
    /** The question's answer, for a verdict the check has already written. The record is read as
     * it stands now: the check's answer was about the tree as the check left it, so the
     * fingerprint and a stale mark set since stay, and a commit made meanwhile took the mark that
     * a message was owed, so the words about work now in git are left out. False when the
     * verdict is no longer this run's to add to. */
    const fold = async (answer: Asked): Promise<boolean> => {
      // a turn started beside the question: the words are about the tree the verdict read, and
      // are dropped with a tree that has moved since, which the turn's end asks about again
      const moved =
        flight.turning && (await treeFingerprint(wt.path)) !== this.d.state.worktree(worktreeId)?.landing?.fingerprint;
      if (!live()) return false;
      this.judging.delete(worktreeId);
      this.flights.delete(worktreeId);
      const now = this.d.state.worktree(worktreeId)?.landing;
      if (!now || now.at !== opts.at || now.check === "pending" || moved) {
        // nothing of this answer is written, and the last frame still says a message is on its way
        this.d.hub.emit("worktreesChanged");
        return false;
      }
      const { verdict } = answer;
      if (verdict) this.recapTurn(worktreeId, verdict, flight);
      if (!now.unanswered || now.subject) {
        this.d.worktrees.setLanding(worktreeId, now);
        return true;
      }
      const { unanswered: _owed, why: _caveat, ...rest } = now;
      const doubt = [verdict && !verdict.ready && verdict.why ? verdict.why : "", caveat ?? ""]
        .filter(Boolean)
        .join(". ");
      log.info(
        worktreeId,
        `landing: message ${verdict?.subject ? "written" : "not written"}, ${Date.now() - started}ms`,
      );
      this.d.worktrees.setLanding(worktreeId, {
        ...rest,
        ...(verdict?.subject ? { subject: verdict.subject } : {}),
        ...(verdict?.body ? { body: verdict.body } : {}),
        ...(doubt ? { why: doubt } : {}),
        ...(answer.unanswered ? { unanswered: true as const } : {}),
      });
      return true;
    };

    let askDone = false;
    const checking = checked().finally(() => {
      checkDone = true;
    });
    const asking = asked().finally(() => {
      askDone = true;
    });
    // held on the flight until the run is over with its answer, not only until the answer is in:
    // the row says a message is being written up to the frame that carries it
    if (asks) {
      flight.asking = asking.then(
        (a) => a?.verdict ?? null,
        () => null,
      );
    }
    // the check is in and the question is not: the word does not wait on a sentence
    let early = false;
    const checkedFirst = checking.then(async (c) => {
      if (c && asks && !askDone) early = await write(c, undefined);
    });
    const [checkResult, askResult] = await Promise.all([checking, asking, checkedFirst]).catch((e) => {
      delete flight.asking;
      throw e;
    });
    if (!checkResult || !askResult || !live()) {
      delete flight.asking;
      return;
    }
    if (!(early ? await fold(askResult) : await write(checkResult, askResult))) return;
    // After the verdict is on the row, since the turn this starts is what takes the verdict down.
    // Not for a check killed at its ceiling or stopped, which names nothing to fix, and not for
    // the quiet one after a discard: the person just took work out, and an agent set going on
    // what is left could put it back.
    const { check, ran } = checkResult;
    if (command && check === "fail" && ran && typeof ran.exit === "number" && !opts.quiet)
      this.d.hub.emit("checkFailed", worktreeId, { toolId: ran.toolId, command, text: ran.text });
  }

  /** the sentence goes on the turn it describes, when the answer carried one: the turn that was
   * the last one as the run started, and not one that ended beside the run since */
  private recapTurn(worktreeId: string, verdict: LandVerdict, flight: Flight) {
    const record = this.d.state.worktree(worktreeId)?.lastTurn;
    if (record && record.at === flight.turn && verdict.recap) record.recap = { at: Date.now(), text: verdict.recap };
  }

  /** whether the work touches a migration while the tree names a shared database or stack and
   * the settings give no worktree its own */
  private async sharedMigration(wt: WorktreeInfo, repo: RepoInfo): Promise<string | undefined> {
    if (!repo.services || keepsCopiesApart(repo.config)) return undefined;
    const files = [...(await statusFiles(wt.path)), ...(await committedFiles(wt.path, baseOf(repo)))];
    if (!files.some((f) => migrationMatch(f.path))) return undefined;
    return "this changes migrations, and the worktrees share the database";
  }
}

/** how the check ended, for the record: `none` with no command to run */
interface Checked {
  check: Landing["check"];
  checkTail?: string;
  ran?: ExecResult;
  /** how long the run stood in the repo's line for a slot before its check started */
  waited?: number;
}

/** what the question came back with: no verdict and not unanswered when nothing was asked */
interface Asked {
  verdict: LandVerdict | null;
  unanswered: boolean;
}

/** what the answer puts on the record: the message, and the doubt when the work did not read as done */
function messageOf(verdict: LandVerdict): Pick<Landing, "why" | "subject" | "body"> {
  return {
    ...(!verdict.ready && verdict.why ? { why: verdict.why } : {}),
    ...(verdict.subject ? { subject: verdict.subject } : {}),
    ...(verdict.body ? { body: verdict.body } : {}),
  };
}

function tail(text: string): string {
  const t = text.replace(/\s+$/, "");
  return t.length > TAIL_CHARS ? t.slice(-TAIL_CHARS) : t;
}

/** These summaries are prose for a model, read and never parsed, so they stay in lines; the
 * switch keeps a name past ASCII as its own letters where git would print octal escapes. */
const PLAIN_NAMES = ["-c", "core.quotePath=false"];

/** what the next commit would contain and what the branch committed already, as git's own
 * summaries: the uncommitted part against HEAD with the files git does not track yet, and the
 * committed part against the merge base. Two texts, since the prompt labels them differently. */
async function diffSummary(id: string, path: string, defaultBr: string): Promise<{ own: string; committed: string }> {
  const [base, dirty, untracked] = await Promise.all([
    git(path, "merge-base", "HEAD", defaultBr),
    git(path, ...PLAIN_NAMES, "diff", "HEAD", "--stat"),
    git(path, ...PLAIN_NAMES, "ls-files", "--others", "--exclude-standard"),
  ]);
  // a base git cannot place (not fetched yet, an unrelated history) leaves the branch's commits
  // out of the question, which then reads as the model's mistake: said here instead
  if (!base.ok) log.warn(id, `landing question: no merge base with ${defaultBr}: ${base.err.trim()}`);
  const committed = base.ok && base.out ? await git(path, ...PLAIN_NAMES, "diff", "--stat", base.out, "HEAD") : null;
  const own = [dirty.out ? `Uncommitted:\n${dirty.out}` : "", untracked.out ? `New files:\n${untracked.out}` : ""]
    .filter(Boolean)
    .join("\n\n");
  return { own: cap(own, DIFF_CHARS), committed: cap(committed?.out ?? "", CONTEXT_CHARS) };
}

function cap(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n...` : text;
}

/** When the branch last took a commit of its own, in ms, or zero with none: the author time of
 * the newest non-merge commit over the base. Author time, since taking main in rebases the
 * branch and that rewrites the committer time; non-merge, since a merge sync on an adopted branch
 * makes a merge commit dated now. Zero with no commits of its own, so the turns since a landing
 * come from the transcript's landed mark instead. */
async function lastOwnCommitAt(id: string, path: string, defaultBr: string): Promise<number> {
  const r = await git(path, "log", "-1", "--no-merges", "--format=%at", `${defaultBr}..HEAD`);
  if (!r.ok) log.warn(id, `landing question: could not read the branch's commits over ${defaultBr}: ${r.err.trim()}`);
  const seconds = Number(r.out.trim());
  return r.ok && Number.isFinite(seconds) ? seconds * 1000 : 0;
}

async function recentSubjects(path: string, defaultBr: string): Promise<string[]> {
  const r = await git(path, "log", "--format=%s", "-n", "5", defaultBr);
  return r.ok ? r.out.split("\n").filter(Boolean) : [];
}
