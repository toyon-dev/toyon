// One handler per ClientMsg kind, exhaustive by type: adding a message without a handler is a
// compile error. Handlers marshal (pick fields, shape replies) and call a service; they do not
// run git or decide policy.

import type { AttachmentInput, ClientMsg, FileBlame, ServerMsg, TranscriptEntry, WorktreeInfo } from "@toyon/shared";
import { coalesce, isLead, pickTheme, SHELL_STREAM } from "@toyon/shared";
import type { AttachmentStore } from "../agent/attachments.ts";
import { agentConfigFiles, describeAgentConfig } from "../agent/config.ts";
import type { ToyonMcp } from "../agent/mcp.ts";
import type { AgentReadiness } from "../agent/readiness.ts";
import type { AgentRegistry } from "../agent/registry.ts";
import { after, lastSeq } from "../agent/transcript.ts";
import { GONE, uploadIds } from "../agent/uploads.ts";
import type { KeepAwake } from "../core/awake.ts";
import type { FolderDialog } from "../core/dialog.ts";
import { UserError } from "../core/errors.ts";
import type { Hub } from "../core/hub.ts";
import type { IdleExit } from "../core/idleExit.ts";
import { fireAndForget, log } from "../core/log.ts";
import type { Restarter } from "../core/restarter.ts";
import type { SelfWatch } from "../core/self.ts";
import type { StateStore } from "../core/state.ts";
import type { DesignService } from "../design/service.ts";
import type { DraftStore } from "../drafts/store.ts";
import type { ExecService } from "../exec/service.ts";
import type { OpenedOutside, OpenService } from "../files/open.ts";
import { type FileService, keptRead } from "../files/service.ts";
import type { GithubService } from "../github/service.ts";
import type { PageErrorService } from "../preview/errors.ts";
import type { PressTool } from "../preview/press.ts";
import type { ShotTool } from "../preview/shot.ts";
import type { AfterLand } from "../repos/afterLand.ts";
import { browsePath, describeFolder } from "../repos/browse.ts";
import type { RepoRegistry } from "../repos/registry.ts";
import type { RouteService } from "../routes/service.ts";
import type { RunService } from "../runs/service.ts";
import type { IdlePolicy } from "../runtime/idle.ts";
import type { RuntimeRegistry } from "../runtime/registry.ts";
import { daylightNow } from "../themes/daylight.ts";
import type { ThemeStore } from "../themes/store.ts";
import type { UpdateService } from "../update/service.ts";
import type { ChatSearch } from "../worktrees/chats.ts";
import type { FixService } from "../worktrees/fix.ts";
import type { HandoffService } from "../worktrees/handoff.ts";
import type { LandingService } from "../worktrees/landing.ts";
import type { OutsideSend } from "../worktrees/outside.ts";
import type { PrService } from "../worktrees/prs.ts";
import type { RefSearch } from "../worktrees/refs.ts";
import type { WorktreeService } from "../worktrees/service.ts";
import type { TurnService } from "../worktrees/turns.ts";
import type { Interest } from "./interest.ts";

export interface Services {
  state: StateStore;
  hub: Hub;
  repos: RepoRegistry;
  worktrees: WorktreeService;
  /** who is subscribed to which worktree (interest.ts), filled in by the socket layer */
  interest: Interest;
  /** how each worktree's agent last stopped, and whether anyone has looked since */
  turns: TurnService;
  files: FileService;
  /** files opened from outside the shell: the grants on files in no worktree, and their saves */
  opens: Pick<OpenService, "open" | "clone" | "file" | "where" | "viewable" | "write" | "takePending" | "delivered">;
  /** a message sent from a terminal (`toyon send`), for the row its directory is */
  outside: Pick<OutsideSend, "send">;
  /** the worktree's own design system, scanned from its source */
  design: DesignService;
  /** the route bar's list: which preview pages each repo is used on */
  routes: RouteService;
  runtime: RuntimeRegistry;
  /** which worktrees run: the ones tabs show, and what a turn or a command holds */
  idle: IdlePolicy;
  /** the daemon's own stop, once nothing has been connected or working for a while */
  idleExit: Pick<IdleExit, "clients">;
  keepAwake: Pick<KeepAwake, "setting" | "remoteShells">;
  /** one-off commands from the composer's `!` mode */
  exec: ExecService;
  /** the setup, check and commit runs out on each worktree, and the stop on them */
  runs: Pick<RunService, "stop">;
  /** the ref palette: branches and PRs a worktree could be opened on */
  refs: RefSearch;
  /** the chats palette: what a project's chats say, live worktrees and archived ones */
  chats: ChatSearch;
  /** the unsent text in every composer box */
  drafts: DraftStore;
  /** what GitHub says about the PRs toyon opened */
  prs: PrService;
  /** whether this machine is signed in to GitHub, and the sign-in the name and email panel starts */
  github: Pick<GithubService, "state" | "read" | "connect" | "cancel" | "signOut">;
  /** whether a worktree's work is ready to land, and the message it would land with: the verdict
   * asked for by hand, and the check alone again after a discard */
  landing: Pick<LandingService, "judge" | "recheck">;
  /** the press on a failed command's offer, which sends the agent the turn that fixes it, and the
   * press that sends it on after a stop or an error */
  fix: Pick<FixService, "press" | "goOn">;
  /** what each worktree's preview page threw, as the shell forwards it */
  pageErrors: Pick<PageErrorService, "report" | "loaded">;
  /** the pictures of a preview the agents asked for, as the tabs that drew them answer */
  shots: Pick<ShotTool, "taken" | "failed" | "gone">;
  /** the presses in a preview the agents asked for, as the one tab asked for each answers */
  presses: Pick<PressTool, "done" | "failed" | "gone">;
  /** a plan's pieces across worktrees: a fate moved on the list, the answer to Toyon's card, and
   * the verb that asks for a new worktree here or in another project */
  handoff: Pick<HandoffService, "fate" | "answer" | "ask">;
  /** Toyon's own tools for the agents, served over MCP by the http layer */
  mcp: Pick<ToyonMcp, "fetch">;
  themes: ThemeStore;
  agents: AgentRegistry;
  /** what each agent reported about itself (login, models), the check that reads it, and the one write (sign out) */
  readiness: AgentReadiness;
  /** images attached to chat messages; the http layer serves them back to the shell */
  attachments: AttachmentStore;
  /** whether the checkout this daemon runs from has moved on without it */
  self: SelfWatch;
  /** the repo's catch-up commands, so the notice above can offer to run them */
  afterLand: AfterLand;
  /** a restart someone asked for, held until no chat is mid-reply */
  restarter: Restarter;
  /** whether the Toyon installed is the one running */
  update: UpdateService;
  /** the OS folder dialog behind the new-project form's folder button (tests inject a stub) */
  folderDialog: FolderDialog;
}

export interface HandlerCtx {
  /** to the socket that sent the message */
  reply(msg: ServerMsg): void;
  /** to every connected socket */
  broadcast(msg: ServerMsg): void;
  /** this socket wants a worktree's stream; false if it already had it */
  subscribe(worktreeId: string): boolean;
  unsubscribe(worktreeId: string): void;
  /** this socket's tab shows that worktree now, or none: what keeps its dev servers running */
  view(worktreeId: string | null): void;
  /** this socket has that stream's tab open: it gets its term-data / term-exit */
  watchTerminal(worktreeId: string, stream: string): void;
  unwatchTerminal(worktreeId: string, stream: string): void;
  /** the socket itself, as an identity: what runs on a socket's behalf and stops with its next
   * ask or its close (a search) is held under it. A ctx is built per message, so it is not one. */
  socket: object;
}

type Handler<K extends ClientMsg["t"]> = (
  msg: Extract<ClientMsg, { t: K }>,
  ctx: HandlerCtx,
  s: Services,
) => Promise<void> | void;

type Shipped = Extract<ServerMsg, { t: "shipped" }>;

/** the word on a landing op. The shell reads a failure on the worktree's chat and a merge as a row
 * there; a success with nothing to offer it says nothing about, since the panel and the row show
 * it. So only ops whose outcome is worth a line send one. */
const shipped = (worktreeId: string, ok: boolean, message: string, extra: Partial<Shipped> = {}) =>
  ({ t: "shipped", worktreeId, ok, message, ...extra }) satisfies ServerMsg;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** the worktree's git state for the caller alone: the record, read first when there is none, and
 * for a subscriber a moment's wait for the panel's tier so the first paint is one frame */
const gitStatus = async (s: Services, ctx: HandlerCtx, worktreeId: string) => {
  const info = s.worktrees.readable(worktreeId)
    ? await s.worktrees.tree.current(worktreeId, FIRST_FRAME_WAIT_MS)
    : await s.worktrees.archivedStatus(worktreeId);
  if (info) ctx.reply({ t: "git-status", worktreeId, ...info });
  return info;
};

/** how long a subscriber's first frame waits for the line counts and the committed list before
 * going out as the core alone, with the rest to follow */
const FIRST_FRAME_WAIT_MS = 250;

/** what a subscriber is sent after its backfill: the changes list, then the pages the worktree's
 * files define with their badges, so the route list is ready before anyone opens it */
const gitAndPages = async (s: Services, ctx: HandlerCtx, worktreeId: string) => {
  const info = await gitStatus(s, ctx, worktreeId);
  ctx.reply({ t: "routes", worktreeId, ...(await s.routes.pages(worktreeId, info ?? { files: [] })) });
};

/** the landing-op tail: tell the caller what happened, then refresh its changes panel. A failure
 * also rings the worktree's row: the reason waits on its chat, and the person may have moved on
 * while the op ran. */
const notify = async (s: Services, ctx: HandlerCtx, worktreeId: string, msg: Shipped) => {
  ctx.reply(msg);
  if (!msg.ok) s.turns.markUnread(worktreeId);
  await gitStatus(s, ctx, worktreeId);
};

const requireRun = (s: Services, id: string): WorktreeInfo => s.worktrees.requireRun(id);

/** The transcript as a backfill carries it: the whole of it, coalesced, or with `since` the part
 * the page is missing, marked with the `since` it follows. A `since` the transcript has not reached
 * is a chat from some other history (the page's record of a worktree that was deleted and its id
 * reused), and that page gets the whole of it and replaces what it holds. */
function backfillOf(entries: readonly TranscriptEntry[], since: number | undefined) {
  const last = lastSeq(entries);
  if (since === undefined || since > last) return { events: coalesce(entries), last };
  return { events: coalesce(after(entries, since)), last, after: since };
}

export const handlers: { [K in ClientMsg["t"]]: Handler<K> } = {
  async subscribe(msg, ctx, s) {
    // on its way into the archive: its archived row is on the rail from the press, and the page
    // that row opens reads the chat as it stands. The chat is all it gets. An agent made here
    // would outlive the record, the queue went with the stop, and the directory git would be
    // read in is leaving; the page asks again once the row is gone, for what git kept.
    const going = s.worktrees.archivingTranscript(msg.worktreeId);
    if (going) {
      if (!ctx.subscribe(msg.worktreeId)) return;
      ctx.reply({ t: "backfill", worktreeId: msg.worktreeId, ...backfillOf(going, msg.since), log: [] });
      ctx.reply({ t: "queue", worktreeId: msg.worktreeId, items: [] });
      ctx.reply({ t: "agent-commands", worktreeId: msg.worktreeId, commands: [] });
      return;
    }
    const r = s.worktrees.readable(msg.worktreeId);
    if (!r) {
      // an archived worktree: its chat as it was, read in place. Nothing runs and nothing is on
      // disk to have a status, so the transcript is the whole stream; the subscription is under
      // the same id the worktree comes back with, so a restore's events reach this socket
      const kept = s.worktrees.archivedTranscript(msg.worktreeId);
      if (!kept) throw new UserError("unknown worktree");
      if (!ctx.subscribe(msg.worktreeId)) return;
      ctx.reply({ t: "backfill", worktreeId: msg.worktreeId, ...backfillOf(kept, msg.since), log: [] });
      ctx.reply({ t: "queue", worktreeId: msg.worktreeId, items: [] });
      ctx.reply({ t: "agent-commands", worktreeId: msg.worktreeId, commands: [] });
      // and what it left in git, which the changes panel on its page reads
      await gitStatus(s, ctx, msg.worktreeId);
      return;
    }
    // the shell re-asserts its whole subscription set on every switch; only a NEW subscription
    // needs the backfill (an existing one has been receiving the stream all along)
    if (!ctx.subscribe(msg.worktreeId)) return;
    // a worktree toyon merely knows about has no transcript, no queue and nothing to start: the
    // stream it gets is git status, which is what the changes panel and the rail badges read
    if (!r.wt) {
      ctx.reply({ t: "backfill", worktreeId: msg.worktreeId, events: [], last: -1, log: [] });
      ctx.reply({ t: "queue", worktreeId: msg.worktreeId, items: [] });
      ctx.reply({ t: "agent-commands", worktreeId: msg.worktreeId, commands: [] });
      await gitAndPages(s, ctx, msg.worktreeId);
      return;
    }
    // the adapter, not the runtime: a cold worktree has its transcript on disk and nothing else.
    // The whole session goes: scrolling up has to reach the first prompt
    const agent = s.runtime.ensureAgent(r.wt).agent;
    ctx.reply({
      t: "backfill",
      worktreeId: msg.worktreeId,
      ...backfillOf(agent.transcript(), msg.since),
      log: s.runtime.recentLogs(msg.worktreeId),
    });
    // what a command running now has printed is on no transcript: the row gets it here, whole
    for (const output of agent.output?.() ?? []) ctx.reply({ t: "tool-output", worktreeId: msg.worktreeId, ...output });
    ctx.reply({ t: "queue", worktreeId: msg.worktreeId, items: agent.queueItems });
    ctx.reply({ t: "agent-commands", worktreeId: msg.worktreeId, commands: agent.commands });
    await gitAndPages(s, ctx, msg.worktreeId);
  },

  unsubscribe(msg, ctx) {
    ctx.unsubscribe(msg.worktreeId);
  },

  // looking is what starts a cold worktree and wakes a sleeping one; the reply does not wait for it
  view(msg, ctx, s) {
    ctx.view(msg.worktreeId);
    // opening the plus is when the trunk follows origin: the row shown is the latest main, and
    // the fetch this costs is the one the plus is allowed
    const wt = msg.worktreeId ? s.state.worktree(msg.worktreeId) : undefined;
    if (wt && isLead(wt)) fireAndForget(wt.repoId, s.worktrees.syncTrunk(wt.repoId), "trunk sync");
    // A look, not a subscription: a page keeps its last few rows subscribed and re-asserts them
    // all on a reconnect, which would start every one of them as a daemon comes up. The agent is
    // there already, made by the subscribe the page sends ahead of its look.
    if (wt) s.runtime.agentFor(wt.id)?.opened();
    // the row now on screen, and the rows of a project just opened, kept their last numbers
    // while nothing drew them: they are read now
    s.worktrees.looked();
  },

  seen(msg, _ctx, s) {
    s.turns.markSeen(msg.worktreeId);
  },

  "mark-unread"(msg, _ctx, s) {
    s.turns.markUnread(msg.worktreeId);
  },

  "set-draft"(msg, _ctx, s) {
    s.drafts.set(msg.boxId, msg.text, msg.clientId);
    s.worktrees.spare.typed(msg.boxId, msg.text);
  },

  "set-attachments"(msg, _ctx, s) {
    s.drafts.setAttachments(msg.boxId, msg.items, msg.clientId);
  },

  "refresh-git"(msg, _ctx, s) {
    // the recount's repoTick also asks GitHub about the repo's open PRs (PrService)
    s.worktrees.recount(msg.repoId);
  },

  async visit(msg, _ctx, s) {
    await s.routes.visit(msg.worktreeId, msg.path, msg.title);
  },

  "page-title"(msg, _ctx, s) {
    s.routes.retitle(msg.worktreeId, msg.path, msg.title);
  },

  "forget-visit"(msg, _ctx, s) {
    s.routes.forget(msg.repoId, msg.path);
  },

  "page-error"(msg, _ctx, s) {
    s.pageErrors.report(msg.worktreeId, msg.message, msg.agent);
  },

  "page-loaded"(msg, _ctx, s) {
    s.pageErrors.loaded(msg.worktreeId, msg.agent);
  },

  async "shot-taken"(msg, ctx, s) {
    const { t: _t, ...taken } = msg;
    // with the tab it came from: a point read off this picture is pressed in that tab alone
    await s.shots.taken(taken, ctx.socket);
  },

  "shot-failed"(msg, ctx, s) {
    s.shots.failed(msg.ask, msg.why, msg.reason, ctx.socket);
  },

  "press-done"(msg, ctx, s) {
    s.presses.done(msg.ask, ctx.socket, { did: msg.did, ...(msg.at ? { at: msg.at } : {}), page: msg.page });
  },

  "press-failed"(msg, ctx, s) {
    s.presses.failed(msg.ask, ctx.socket, msg.why, msg.reason);
  },

  async chat(msg, ctx, s) {
    await sending(s, ctx, msg, msg.attachments, () =>
      s.worktrees.send(msg.worktreeId, {
        text: msg.text,
        clientId: msg.clientId,
        context: msg.context,
        attachments: msg.attachments,
      }),
    );
  },

  async "create-worktree"(msg, ctx, s) {
    const opts = {
      createdBy: msg.clientId,
      context: msg.context,
      attachments: msg.attachments,
      agent: msg.agent,
      mode: msg.mode,
      carry: msg.carry,
    };
    await sending(s, ctx, msg, msg.attachments, async () => {
      await s.worktrees.create(msg.repoId, msg.prompt, { ...opts, worktreeId: msg.worktreeId });
    });
  },

  async "set-proc-source"(msg, _ctx, s) {
    await s.worktrees.setProcSource(msg.worktreeId, msg.name, msg.source);
  },

  "set-worktree-mode"(msg, _ctx, s) {
    s.worktrees.setMode(msg.worktreeId, msg.mode);
  },

  "set-worktree-model"(msg, _ctx, s) {
    s.worktrees.setModel(msg.worktreeId, msg.model);
  },

  "set-worktree-effort"(msg, _ctx, s) {
    s.worktrees.setEffort(msg.worktreeId, msg.effort);
  },

  async "archive-worktree"(msg, _ctx, s) {
    // no word back: the row leaving is the answer, and the rail's archived section is where an
    // archive says it can be undone
    await s.worktrees.archiveWorktree(msg.worktreeId);
  },

  "list-archived"(msg, ctx, s) {
    ctx.reply({ t: "archived", repoId: msg.repoId, items: s.worktrees.archived(msg.repoId) });
  },

  async "restore-worktree"(msg, ctx, s) {
    await sending(s, ctx, msg, msg.message?.attachments, async () => {
      await s.worktrees.restore(msg.archiveId, msg.clientId, msg.message);
    });
  },

  async "delete-archived"(msg, _ctx, s) {
    await s.worktrees.deleteArchived(msg.archiveId);
  },

  async "adopt-worktree"(msg, ctx, s) {
    await sending(s, ctx, msg, msg.message?.attachments, async () => {
      await s.worktrees.adopt(msg.worktreeId, msg.clientId, msg.message);
    });
  },

  async "git-status"(msg, ctx, s) {
    await gitStatus(s, ctx, msg.worktreeId);
  },

  async "read-file"(msg, ctx, s) {
    const head = {
      t: "file-read",
      worktreeId: msg.worktreeId,
      path: msg.path,
      ref: msg.ref,
      since: msg.since,
      seq: msg.seq,
    } as const;
    try {
      // an archived worktree's files are only in git, and its page reads them from there
      const kept = s.worktrees.readable(msg.worktreeId)
        ? null
        : await s.worktrees.archivedFile(msg.worktreeId, msg.path, msg.ref);
      const read = kept
        ? keptRead(kept.before, kept.after)
        : await s.files.read(msg.worktreeId, msg.path, msg.ref, msg.since);
      ctx.reply({ ...head, ...read });
    } catch (e) {
      // answered either way: the shell holds one request per open file until this comes back
      if (!(e instanceof UserError)) log.error(msg.worktreeId, "read-file failed", e);
      const nothing = { before: "", after: "", version: null, writable: false, binary: false, tooLarge: false };
      ctx.reply({ ...head, ...nothing, error: errorText(e) });
    }
  },

  async "blame-file"(msg, ctx, s) {
    const head = { t: "file-blame", worktreeId: msg.worktreeId, path: msg.path, ref: msg.ref, seq: msg.seq } as const;
    let blame: FileBlame = { commits: [], lines: [] };
    try {
      // an archived worktree's files are only in git, and its page reads them read-only: no ghost there
      if (s.worktrees.readable(msg.worktreeId)) blame = await s.files.blame(msg.worktreeId, msg.path, msg.ref);
    } catch (e) {
      // the read of the same path already said why on the chat; the ghost simply stays away
      log.warn(msg.worktreeId, "blame-file failed", errorText(e));
    }
    ctx.reply({ ...head, ...blame });
  },

  async "git-log"(msg, ctx, s) {
    const commits = await s.worktrees.gitLog(msg.worktreeId);
    ctx.reply({ t: "git-log", worktreeId: msg.worktreeId, commits });
  },

  async "git-commit"(msg, ctx, s) {
    const files = await s.worktrees.commitFiles(msg.worktreeId, msg.sha);
    ctx.reply({ t: "git-commit", worktreeId: msg.worktreeId, sha: msg.sha, files });
  },

  async land(msg, ctx, s) {
    const { result } = await s.worktrees.land(msg.worktreeId, msg.message);
    // a PR opened or merged: GitHub's word on it follows, so the box can say where it stands
    if (result.ok && (result.pr || s.state.worktree(msg.worktreeId)?.pr)) {
      fireAndForget(msg.worktreeId, s.prs.refresh(msg.worktreeId), "pr refresh");
    }
    // a land that merged is on the transcript already, as the service's own event; this frame
    // ends the op and carries the failure, or the page to open
    await notify(
      s,
      ctx,
      msg.worktreeId,
      shipped(msg.worktreeId, result.ok, result.message, {
        url: result.url,
        ...(result.asked ? { asked: true as const } : {}),
      }),
    );
  },

  async "sync-main"(msg, ctx, s) {
    const { result } = await s.worktrees.sync(msg.worktreeId);
    await notify(
      s,
      ctx,
      msg.worktreeId,
      shipped(msg.worktreeId, result.ok, result.message, result.asked ? { asked: true } : {}),
    );
  },

  "unqueue-sync"(msg, _ctx, s) {
    s.worktrees.unqueueSync(msg.worktreeId);
  },

  async "pull-main"(msg, ctx, s) {
    const result = await s.worktrees.pull(msg.worktreeId);
    await notify(s, ctx, msg.worktreeId, shipped(msg.worktreeId, result.ok, result.message));
  },

  "run-after-land"(msg, ctx, s) {
    // the run reports itself: `building` goes out on a self frame the moment it starts, and again
    // with whatever stopped it. All that is left here is the case where there is nothing to run.
    const repo = s.state.repo(msg.repoId);
    if (!repo) throw new UserError("no such project");
    if ((repo.config.afterLand ?? []).length === 0) {
      throw new UserError(`${repo.name} has no afterLand commands in ${repo.configFile}`);
    }
    s.afterLand.run(msg.repoId);
    ctx.reply({ t: "self", self: s.self.get() });
  },

  "forget-machine"(msg, _ctx, s) {
    s.state.forgetMachine(msg.origin);
    s.hub.emit("machinesChanged");
  },

  async "restart-daemon"(_msg, _ctx, s) {
    const refused = await s.restarter.request();
    if (refused) throw new UserError(refused);
  },

  "update-now"(_msg, _ctx, s) {
    return s.update.updateNow();
  },

  async "check-update"(_msg, ctx, s) {
    ctx.reply({ t: "update-checked", check: await s.update.checkNow() });
  },

  "install-global"(_msg, _ctx, s) {
    return s.update.installGlobal();
  },

  "dismiss-global-install"(_msg, _ctx, s) {
    s.update.dismissGlobal();
  },
  async commit(msg, ctx, s) {
    const result = await s.worktrees.commit(msg.worktreeId, msg.message);
    await notify(
      s,
      ctx,
      msg.worktreeId,
      shipped(msg.worktreeId, result.ok, result.message, result.asked ? { asked: true } : {}),
    );
  },

  async graft(msg, ctx, s) {
    const { target } = await s.worktrees.graft(msg.targetId, msg.sourceIds);
    // the graft row on the target's chat is the word on it; the changes panel still needs telling
    await gitStatus(s, ctx, target.id);
  },

  async "rename-worktree"(msg, _ctx, s) {
    await s.worktrees.rename(msg.worktreeId, msg.title);
  },

  "list-commands"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    const agent = s.runtime.agentFor(msg.worktreeId);
    // best effort and slow (it spawns the adapter): the reply, if any, is the agent-commands push
    if (agent) fireAndForget(msg.worktreeId, agent.warmCommands(), "warm commands");
  },

  async "list-files"(msg, ctx, s) {
    const { worktreeId } = msg;
    // each is sent as it is ready: the index is one read and the ignored files are a walk of the
    // checkout, which the tree's first rows do not wait for
    await Promise.all([
      msg.tracked && s.files.tracked(worktreeId).then((l) => ctx.reply({ t: "files", worktreeId, ...l })),
      s.files.ignored(worktreeId).then((ignored) => ctx.reply({ t: "ignored-files", worktreeId, ignored })),
    ]);
  },

  async search(msg, ctx, s) {
    // a search the next query stopped sends no more parts; the shell keeps the page it shows
    // until the newer query's first part arrives
    await s.files.search(msg.worktreeId, msg.query, ctx.socket, (part) =>
      ctx.reply({ t: "search-results", worktreeId: msg.worktreeId, query: msg.query, ...part }),
    );
  },
  "search-stop"(_msg, ctx, s) {
    s.files.stopSearch(ctx.socket);
  },

  async "find-element"(msg, ctx, s) {
    const { hits, sure } = await s.files.findElement(msg.worktreeId, msg.element);
    ctx.reply({ t: "element-sources", worktreeId: msg.worktreeId, seq: msg.seq, hits, sure });
  },

  async "design-scan"(msg, ctx, s) {
    const index = await s.design.scan(msg.worktreeId);
    ctx.reply({ t: "design-index", worktreeId: msg.worktreeId, index });
  },

  "stop-agent"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    s.turns.stoppedByPerson(msg.worktreeId);
    s.runtime.agentFor(msg.worktreeId)?.stop();
  },

  unqueue(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    s.runtime.agentFor(msg.worktreeId)?.unqueue(
      msg.index,
      // taken back to be changed: into the worktree's box, for every tab
      msg.edit ? (m) => s.drafts.putBack(msg.worktreeId, { text: m.text, items: m.attachments ?? [] }) : undefined,
    );
  },

  async redraft(msg, _ctx, s) {
    const r = s.worktrees.readable(msg.worktreeId);
    // one on its way into the archive is read as its page's subscribe reads it, with no agent made
    const events =
      s.worktrees.archivingTranscript(msg.worktreeId) ??
      (r?.wt ? s.runtime.ensureAgent(r.wt).agent.transcript() : (s.worktrees.archivedTranscript(msg.worktreeId) ?? []));
    const event = events.find((e) => e.seq === msg.seq)?.event;
    if (event?.type !== "user-message") throw new UserError("that message is no longer in this chat");
    const items: AttachmentInput[] = [];
    for (const ref of event.attachments ?? []) {
      const item = await s.attachments.reattach(msg.worktreeId, ref, (file) =>
        s.worktrees.archivedAttachment(msg.worktreeId, file),
      );
      if (item) items.push(item);
    }
    s.drafts.putBack(msg.worktreeId, { text: event.text, items });
  },

  async "changed-ranges"(msg, ctx, s) {
    const head = { t: "changed-ranges", worktreeId: msg.worktreeId, path: msg.path } as const;
    try {
      ctx.reply({ ...head, ...(await s.files.changedRanges(msg.worktreeId, msg.path)) });
    } catch (e) {
      // Asked by a hover or an arrow key over a row, which is no press to answer on the chat: a
      // path with no lines to name lights nothing, and the answer keeps the row from asking again.
      log.warn(msg.worktreeId, "changed-ranges failed", errorText(e));
      ctx.reply({ ...head, ranges: [], lineOffset: 0 });
    }
  },

  "pr-comments"(msg, ctx, s) {
    ctx.reply({ t: "pr-comments", worktreeId: msg.worktreeId, comments: s.prs.commentsOf(msg.worktreeId) });
  },

  reveal(msg, _ctx, s) {
    s.files.reveal(msg.worktreeId, msg.path);
  },

  // a link in the chat to a file outside this worktree: shown in Finder where it sits, on the
  // daemon's screen, which is the person's since the shell offers the reveal on loopback alone
  async "reveal-path"(msg, _ctx, s) {
    s.files.revealPath(await s.opens.where(msg.path));
  },

  async "copy-file"(msg, _ctx, s) {
    await s.files.clip(msg.worktreeId, msg.path);
  },

  // a link in the chat to a file outside this worktree, onto the clipboard of the daemon's
  // machine, which is the person's since the shell offers the copy on loopback alone
  async "copy-file-path"(msg, _ctx, s) {
    await s.files.clipPath(await s.opens.where(msg.path));
  },

  // a chip on a sent message: the daemon's copy of what was attached, which is the file the agent
  // read, shown where it sits; an archived chat's copy moved out of the store with it
  async "reveal-attachment"(msg, _ctx, s) {
    const path = await s.attachments.locate(msg.worktreeId, msg.file, (file) =>
      s.worktrees.archivedAttachment(msg.worktreeId, file),
    );
    if (!path) throw new UserError("that attachment is no longer on this machine");
    s.files.revealPath(path);
  },

  // the chat as the file under Toyon's home that a second tool is pointed at, shown where it
  // sits: beside the live transcripts, or under the archive once the row archived
  "reveal-transcript"(msg, _ctx, s) {
    s.files.revealPath(s.worktrees.transcriptPath(msg.worktreeId));
  },

  async "discard-files"(msg, _ctx, s) {
    // one at a time: each takes its file's lock, and a refusal on one (its changes are already
    // gone) stops the run there, with the files before it discarded and the status saying so
    try {
      for (const path of msg.paths) await s.files.discard(msg.worktreeId, path);
    } finally {
      // every tab's changes list re-reads from the git-status this pushes, and an editor open on
      // a file re-reads the file from that; the files leaving the list are the word on it
      s.hub.emit("filesChanged", msg.worktreeId);
      // the work is narrower, not different: the verdict's words stand, the check runs again
      s.landing.recheck(msg.worktreeId);
    }
  },

  async judge(msg, _ctx, s) {
    await s.landing.judge(msg.worktreeId, msg.note);
  },

  async "fix-preview"(msg, _ctx, s) {
    await s.worktrees.fixPreview(msg.worktreeId, msg.clientId);
  },

  fix(msg, _ctx, s) {
    s.fix.press(msg.worktreeId, msg.toolId);
  },

  continue(msg, _ctx, s) {
    s.fix.goOn(msg.worktreeId);
    // going on is the person's message to the agent, so its row moves up the rail like a send's
    s.worktrees.markPrompted(msg.worktreeId);
  },

  async "write-file"(msg, ctx, s) {
    const head = { t: "file-written", worktreeId: msg.worktreeId, path: msg.path, seq: msg.seq } as const;
    try {
      const written = await s.files.write(msg.worktreeId, msg.path, msg.content, msg.base);
      ctx.reply({ ...head, ...written });
      // nothing said beyond the frame: autosave fires constantly; the changes list is the feedback, on every tab
      if (written.ok) s.hub.emit("filesChanged", msg.worktreeId);
    } catch (e) {
      // answered either way, as a read is: an unanswered write would hold the file's next save forever
      if (!(e instanceof UserError)) log.error(msg.worktreeId, "write-file failed", e);
      ctx.reply({ ...head, ok: false, reason: "refused", version: null, message: errorText(e) });
    }
  },

  // a link in the chat to a file outside this worktree: the same open the Dock icon gets, answered
  // to the shell that clicked
  async "open-by-path"(msg, ctx, s) {
    try {
      ctx.reply(openedFrame(await s.opens.file(msg.path)));
    } catch (e) {
      // answered by seq, so the shell reads the refusal at the link that was pressed; the socket's
      // error frame would name no link
      if (!(e instanceof UserError)) log.error("open", "open-by-path failed", e);
      ctx.reply({ t: "open-refused", seq: msg.seq, message: errorText(e) });
    }
  },

  async "write-loose"(msg, ctx, s) {
    const head = { t: "loose-written", id: msg.id, seq: msg.seq } as const;
    try {
      ctx.reply({ ...head, ...(await s.opens.write(msg.id, msg.content, msg.base)) });
    } catch (e) {
      // answered either way, as a worktree write is: an unanswered save would hold the next forever
      if (!(e instanceof UserError)) log.error("open", "write-loose failed", e);
      ctx.reply({ ...head, ok: false, reason: "refused", version: null, message: errorText(e) });
    }
  },

  async "confirm-config"(msg, _ctx, s) {
    await s.repos.confirmConfig(msg.repoId, msg.config, msg.kind);
  },

  async "register-repo"(msg, _ctx, s) {
    // the project's name in the pill and its rows in the rail are the answer
    await s.repos.register(msg.path);
  },

  async "create-repo"(msg, _ctx, s) {
    // A clone runs long enough that it becomes a thing the daemon holds and the shell watches,
    // rather than a promise this socket waits on: startImport validates and returns at once, and
    // the import pane is the feedback from there. A create is fast, so it stays a plain await.
    if (msg.mode === "clone") {
      s.repos.startImport({ parent: msg.parent, name: msg.name, url: msg.url ?? "", branch: msg.branch });
      return;
    }
    await s.repos.create(msg);
  },

  async "set-git-identity"(msg, _ctx, s) {
    await s.repos.setIdentity({ name: msg.name, email: msg.email });
  },

  async "read-git-identity"(_msg, ctx, s) {
    ctx.reply({ t: "git-identity-held", ...(await s.repos.heldIdentity()) });
  },

  // A sign-in waits on a person in a browser for up to a quarter of an hour, so it is a thing the
  // daemon holds and every shell watches (`github` frames), as a clone is: this answers at once.
  "github-connect"(msg, _ctx, s) {
    fireAndForget("github", s.github.connect(msg.host), "github sign-in");
  },

  "github-cancel"(_msg, _ctx, s) {
    s.github.cancel();
  },

  async "github-signout"(msg, _ctx, s) {
    await s.github.signOut(msg.host);
  },

  "github-read"(_msg, _ctx, s) {
    fireAndForget("github", s.github.read(), "github read");
  },

  async "unmake-repo"(msg, _ctx, s) {
    // nothing said: the page it was asked from is the answer, with the project's name back in its field
    await s.repos.unmake(msg.repoId);
  },

  "cancel-import"(msg, _ctx, s) {
    s.repos.cancelImport(msg.id);
  },

  async "browse-path"(msg, ctx, _s) {
    ctx.reply({ t: "path-entries", query: msg.path, ...(await browsePath(msg.path)) });
  },

  async "choose-folder"(msg, ctx, s) {
    let path: string | null;
    try {
      path = await s.folderDialog.choose(msg.start, msg.purpose);
    } catch (e) {
      // the form is waiting on an answer to stop looking busy; the throw still reaches it as an error frame
      ctx.reply({ t: "folder-chosen", folder: null });
      throw e;
    }
    ctx.reply({ t: "folder-chosen", folder: path ? await describeFolder(path) : null });
  },

  // the project picker's file button: the file picked in Finder is opened as a link in the chat
  // opens one, to the socket that asked. A cancel is answered with nothing, since the picker that
  // asked has closed; a refusal is thrown, so it reads as a toast there.
  async "choose-file"(msg, ctx, s) {
    const path = await s.folderDialog.choose(msg.start, "file");
    if (path) ctx.reply(openedFrame(await s.opens.file(path)));
  },

  "cancel-folder"(_msg, _ctx, s) {
    // the choose waiting on the dialog answers null, which is what tells the form it is over
    s.folderDialog.cancel();
  },

  async "forget-repo"(msg, _ctx, s) {
    await s.repos.forget(msg.repoId);
  },

  "set-theme"(msg, _ctx, s) {
    s.themes.setPrefs(msg.prefs);
    s.hub.emit("themesChanged");
  },

  // Stateless on purpose: the shell owns the clock, because it is the one that sleeps with the
  // laptop and has to recheck on waking. This just answers where the sun is for a zone.
  zone(msg, ctx, _s) {
    ctx.reply({ t: "daylight", ...daylightNow(msg.tz) });
  },

  "import-theme"(msg, _ctx, s) {
    const theme = s.themes.import(msg.name, msg.source);
    s.themes.setPrefs(pickTheme(s.themes.prefs, theme, s.themes.themes));
    s.hub.emit("themesChanged");
  },

  "install-agent"(msg, _ctx, s) {
    if (!s.agents.get(msg.agent)) throw new UserError(`unknown agent "${msg.agent}"`);
    fireAndForget(msg.agent, s.agents.install(msg.agent, { anyway: msg.anyway === true }), "agent install");
  },

  async "agent-auth"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    const agent = s.runtime.agentFor(msg.worktreeId);
    if (!agent) throw new UserError("worktree still starting; try again in a moment");
    const r = await agent.authenticate(msg.methodId, msg.apiKey);
    if (r.kind === "terminal") s.runtime.startLogin(msg.worktreeId, r.run);
  },

  "agent-retry"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    s.runtime.agentFor(msg.worktreeId)?.retry();
  },

  // No UserError when the ask has already closed: two shells can watch one worktree, and the
  // loser of that race would read a refusal about a card that is about to disappear anyway.
  // the card's box is taken with the frame like a message's: what was attached follows the answer
  // into the turn, and a gone upload refuses the frame whole and fills the card's box again
  async "agent-answer"(msg, ctx, s) {
    requireRun(s, msg.worktreeId);
    await sending(s, ctx, msg, msg.attachments, async () => {
      const followUp = msg.attachments?.length ? { attachments: msg.attachments } : undefined;
      s.runtime.agentFor(msg.worktreeId)?.answer(msg.askId, { kind: "answers", answers: msg.answers }, followUp);
    });
    // an answer is the person's message to the agent, so its row moves up the rail like a send's
    s.worktrees.markPrompted(msg.worktreeId);
  },

  "agent-decide"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    s.runtime
      .agentFor(msg.worktreeId)
      ?.answer(msg.askId, { kind: "choice", choiceId: msg.choiceId, ...(msg.note ? { note: msg.note } : {}) });
    s.worktrees.markPrompted(msg.worktreeId);
  },

  // the card's events are the word on it, on every tab; only a refusal comes back here, as the
  // error frame tagged with the worktree
  async "handoff-ask"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    await s.handoff.ask(msg.worktreeId, msg.repoId, msg.text);
  },

  "handoff-fate"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    s.handoff.fate(msg.worktreeId, msg.id, msg.pieceId, msg.fate);
  },

  async "handoff-answer"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    await s.handoff.answer(msg.worktreeId, msg.id, msg.go, msg.note);
  },

  "agent-config"(msg, ctx, s) {
    const spec = s.agents.require(msg.agent);
    const repoPath = msg.repoId ? (s.state.repo(msg.repoId)?.path ?? null) : null;
    ctx.reply({ t: "agent-config", ...describeAgentConfig(spec, repoPath) });
  },

  "reveal-agent-file"(msg, _ctx, s) {
    // only a path the listing named: the shell echoes an id, never a path of its own
    const spec = s.agents.require(msg.agent);
    const repoPath = msg.repoId ? (s.state.repo(msg.repoId)?.path ?? null) : null;
    const file = agentConfigFiles(spec, repoPath).find((f) => f.id === msg.file);
    if (!file) throw new UserError("no such file");
    s.files.revealPath(file.path);
  },

  async "agent-logout"(msg, _ctx, s) {
    await s.readiness.logout(msg.agent);
    s.hub.emit("agentsChanged");
  },

  "agent-check"(msg, _ctx, s) {
    // the service decides whether a look is due and says so on the agents broadcast itself
    fireAndForget("agents", s.readiness.check(msg.agent), "agent check");
  },

  "set-default-agent"(msg, _ctx, s) {
    // one that is not on disk may be chosen: only the default is fetched at boot, so the choice
    // is how any other agent gets asked for, and the fetch starts with it
    s.agents.choosable(msg.agent);
    s.state.setDefaultAgent(msg.agent);
    s.hub.emit("agentsChanged");
    fireAndForget(msg.agent, s.agents.install(msg.agent), "agent install");
  },

  // the pick rides on the agent's row, so a change is the same broadcast the agent default makes
  "set-agent-pick"(msg, _ctx, s) {
    // remembered for an agent still on its way too: the model is picked in the same press that
    // picks the agent
    s.agents.choosable(msg.agent);
    s.state.setPick(msg.agent, msg.field, msg.value);
    s.hub.emit("agentsChanged");
  },

  "set-repo-pick"(msg, _ctx, s) {
    s.state.setRepoPick(msg.repoId, msg.field, msg.value);
    s.hub.emit("reposChanged");
  },

  "set-keep-awake"(msg, _ctx, s) {
    s.state.setKeepAwake(msg.mode);
    s.hub.emit("keepAwakeChanged");
  },

  "rescan-themes"(_msg, _ctx, s) {
    s.themes.load();
    s.hub.emit("themesChanged");
  },

  "term-open"(msg, ctx, s) {
    // open, watch and reply in one synchronous block: pty output only arrives on later ticks, so
    // nothing the stream prints can fall between the snapshot and the watch
    const loose = looseCwd(s, msg.worktreeId, msg.stream);
    const { snapshot, alive } = loose
      ? s.runtime.openLooseShell(msg.worktreeId, loose, msg.cols, msg.rows)
      : s.runtime.openTerminal(msg.worktreeId, msg.stream, msg.cols, msg.rows);
    ctx.watchTerminal(msg.worktreeId, msg.stream);
    ctx.reply({ t: "term-snapshot", worktreeId: msg.worktreeId, stream: msg.stream, data: snapshot, alive });
  },

  "term-input"(msg, _ctx, s) {
    const loose = s.runtime.looseShell(msg.worktreeId);
    if (loose) loose.write(msg.data);
    else s.runtime.terminalInput(msg.worktreeId, msg.stream, msg.data);
  },

  "term-resize"(msg, _ctx, s) {
    const loose = s.runtime.looseShell(msg.worktreeId);
    if (loose) loose.resize(msg.cols, msg.rows);
    else s.runtime.terminalResize(msg.worktreeId, msg.stream, msg.cols, msg.rows);
  },

  "term-restart"(msg, _ctx, s) {
    // a loose shell restarts by dying: the next term-open respawns it, same as a worktree's own
    const loose = s.runtime.looseShell(msg.worktreeId);
    if (loose) {
      fireAndForget("term-restart", Promise.resolve(loose.kill()));
      return;
    }
    requireRun(s, msg.worktreeId);
    // the tab reopens on its own once the stream is gone; nothing waits on the restart
    fireAndForget("term-restart", s.runtime.restartStream(msg.worktreeId, msg.stream));
  },

  "term-close"(msg, ctx) {
    ctx.unwatchTerminal(msg.worktreeId, msg.stream);
  },

  exec(msg, _ctx, s) {
    s.exec.run(msg.worktreeId, msg.command);
    s.worktrees.markPrompted(msg.worktreeId);
  },

  "exec-stop"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    // the kill waits out a grace before it escalates; the row says when the command is gone
    fireAndForget(msg.worktreeId, s.exec.stop(msg.worktreeId, msg.toolId), "exec stop");
  },

  "run-stop"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    if (!s.runs.stop(msg.worktreeId, msg.kind)) throw new UserError(`no ${msg.kind} is running here`);
  },

  "preview-start"(msg, _ctx, s) {
    requireRun(s, msg.worktreeId);
    s.worktrees.retryPreview(msg.worktreeId);
  },

  async "search-refs"(msg, ctx, s) {
    const refs = await s.refs.search(msg.repoId, msg.query);
    ctx.reply({ t: "refs", repoId: msg.repoId, query: msg.query, refs });
  },

  async "search-chats"(msg, ctx, s) {
    const { hits, truncated, asks } = await s.chats.search(msg.repoId, msg.query);
    ctx.reply({ t: "chat-hits", repoId: msg.repoId, query: msg.query, hits, truncated, asks });
  },

  async "open-ref"(msg, _ctx, s) {
    await s.worktrees.openRef(msg.repoId, msg.kind, msg.ref, { createdBy: msg.clientId, pr: msg.pr });
  },
};

/** Deliver a message sent from a composer box. A send takes the box: it is emptied here, before
 * anything is awaited, with its uploads held first so none goes in the moment no list names it. A
 * worktree can take seconds to make, and the agent takes its own hold when the message reaches it,
 * which is before `deliver` settles. A message no agent took goes back: the box is filled again,
 * less the chips whose uploads are gone, and the sender is told why with `unsent`. One that did
 * arrive and then failed (main's changes did not move) leaves the box empty and is a plain error. */
async function sending(
  s: Services,
  ctx: HandlerCtx,
  from: { boxId?: string; clientId?: string },
  attachments: AttachmentInput[] | undefined,
  deliver: () => Promise<void>,
): Promise<void> {
  const uploads = s.attachments.uploads;
  const { boxId, clientId } = from;
  const named = uploadIds(attachments);
  const boxed = boxId ? uploadIds(s.drafts.attachments(boxId)) : [];
  const ids = [...new Set([...named, ...boxed])].filter((id) => uploads.has(id));
  uploads.hold(ids);
  const was = boxId ? s.drafts.take(boxId, clientId) : null;
  try {
    // refused whole, in words the person reads
    if (named.some((id) => !uploads.has(id))) throw new UserError(GONE);
    await deliver();
  } catch (e) {
    if (!boxId || !was || (e instanceof UserError && e.delivered)) throw e;
    if (!(e instanceof UserError)) log.error("ws", "a message reached no agent", e);
    const items = was.items.filter((a) => !("upload" in a) || uploads.has(a.upload));
    s.drafts.putBack(boxId, { text: was.text, items }, clientId);
    ctx.reply({ t: "unsent", boxId, text: was.text, items, message: e instanceof Error ? e.message : String(e) });
  } finally {
    // after the put-back, so the box names them again before this lets go
    uploads.release(ids);
  }
}

/** The directory a loose shell should open in, or null when this id is an ordinary worktree.
 * A discovered worktree runs nothing, so its only stream is a shell: asking for a proc's stream on
 * one is a bug in the caller, not a tab to open. */
function looseCwd(s: Services, id: string, stream: string): string | null {
  const disc = s.worktrees.discoveredById(id);
  if (!disc) return null;
  if (stream !== SHELL_STREAM) throw new UserError(`${disc.name} runs no processes: only a shell`);
  return disc.path;
}

/** dispatch one validated message */
/** the frame a shell shows an outside open as: in its worktree, loose under the daemon's grant, or
 * as the new-project view with a repository to clone */
export const openedFrame = (o: OpenedOutside): ServerMsg =>
  o.kind === "file"
    ? { t: "open-path", worktreeId: o.worktreeId, path: o.path }
    : o.kind === "worktree"
      ? { t: "open-worktree", worktreeId: o.worktreeId }
      : o.kind === "clone"
        ? { t: "open-clone", url: o.url, name: o.name, parent: o.parent, ...(o.branch ? { branch: o.branch } : {}) }
        : {
            t: "open-loose",
            id: o.id,
            name: o.name,
            path: o.path,
            text: o.text,
            binary: o.binary,
            tooLarge: o.tooLarge,
            version: o.version,
          };

export async function dispatch(msg: ClientMsg, ctx: HandlerCtx, s: Services): Promise<void> {
  const h = handlers[msg.t] as Handler<typeof msg.t>;
  await h(msg, ctx, s);
}
