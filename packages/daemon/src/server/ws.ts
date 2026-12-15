// WebSocket side of the daemon: socket registry, hello, inbound validation + dispatch, and the
// table of what gets pushed when a hub event fires.

import { homedir, hostname } from "node:os";
import {
  type HelloFull,
  type HelloMsg,
  MAC_APP_RELEASED,
  type ManagedResolved,
  machineLabel,
  managedView,
  PROTOCOL_VERSION,
  parseClientMsg,
  type Remote,
  type ServerMsg,
  type Stamps,
  streamKey,
  ThemeImportError,
  UPLOAD_MAX_BYTES,
  WS_CLOSE_UNAUTHORIZED,
} from "@toyon/shared";
import type { Server, ServerWebSocket } from "bun";
import { cloud } from "../core/cloud.ts";
import { UserError } from "../core/errors.ts";
import type { GrantCodes } from "../core/grants.ts";
import type { Knocks } from "../core/knocks.ts";
import { fireAndForget, log } from "../core/log.ts";
import type { LoginSession } from "../core/loginSession.ts";
import { macAppInstalled } from "../core/macApp.ts";
import { gitSpawns, lag, lagHist, limits, type SocketStats, syncHot, treeReads } from "../core/metrics.ts";
import type { Origins } from "../core/origins.ts";
import { grantCookie, previewGrant, sameSecret } from "../core/remote.ts";
import type { RemoteSwitch } from "../core/remoteSwitch.ts";
import type { Tailnet } from "../core/tailnet.ts";
import type { DraftStore } from "../drafts/store.ts";
import { pickTab, type TabPick } from "../preview/tabs.ts";
import { setWaitingColors } from "../runtime/proxy.ts";
import { dispatch, openedFrame, type Services } from "./handlers.ts";
import { createFetch, type HttpOpts, type WsData } from "./http.ts";
import { pairingRoutes } from "./pairing.ts";
import { Published, type RowsFrame } from "./rows.ts";
import { shapeHello, stampOf, stampsOf, visitsStamp } from "./stamps.ts";

/** how far behind a socket may fall before its terminal output is dropped instead of queued */
const DROP_ABOVE_BYTES = 4 * 1024 * 1024;
const DROPPED_NOTICE = "\r\n[toyon] output dropped: this pane was too far behind\r\n";

/** the frames that are a message sent from a composer box */
const SENDS = new Set(["chat", "create-worktree", "restore-worktree"]);

/** the box a frame that did not parse was sent from, read off the raw JSON; null when it is not a
 * send, or names no box */
function sentFrom(json: unknown): string | null {
  if (!json || typeof json !== "object") return null;
  const { t, boxId } = json as { t?: unknown; boxId?: unknown };
  if (typeof t !== "string" || !SENDS.has(t)) return null;
  return typeof boxId === "string" && boxId.length > 0 && boxId.length <= 200 ? boxId : null;
}

/** The answer to a frame that did not parse. A send that did not parse reached nobody and took
 * nothing: its box is as the daemon holds it, and the tab that emptied its own is handed that
 * back with the reason. Anything else is told the reason alone. */
export function unparsedReply(
  json: unknown,
  reason: string,
  drafts: Pick<DraftStore, "text" | "attachments">,
): ServerMsg {
  const message = `invalid message: ${reason}`;
  const boxId = sentFrom(json);
  if (boxId === null) return { t: "error", message };
  return { t: "unsent", boxId, text: drafts.text(boxId), items: drafts.attachments(boxId), message };
}

interface TermChunk {
  worktreeId: string;
  stream: string;
  data: string;
}

export interface ServerOpts {
  port: number;
  token: string;
  shellDist: string;
  /** the release notes file (core/assets.ts), served to the shell as what's new */
  changelog: string;
  version: string;
  services: Services;
  /** where a shell authenticated from, passed on to the bridge script (see BridgeScript) */
  noteShellOrigin: (origin: string | null) => void;
  /** a shell on another machine has been let in here and is trusted from now on */
  onTrusted: (origin: string) => void;
  /** the one-time codes a shell on another machine spends to open a preview here */
  grants: GrantCodes;
  /** the public name and its front (core/remote.ts) as it stands now, or null */
  remote: () => Remote | null;
  remoteSwitch: RemoteSwitch;
  tailnet: Tailnet;
  /** whether the login session the daemon was started in still stands, for /health */
  session: Pick<LoginSession, "gone" | "fresh">;
  origins: Origins;
  /** the devices asking to be let in */
  knocks: Knocks;
  /** a knock was just let in, from a page on `from` (null for a page this machine served) */
  onLetIn: (from: string | null) => void;
  /** rendered pages on their own origin, as the http routes take them */
  frames: HttpOpts["frames"];
  /** the managed policy as read at boot: hello carries it, /health names its source and hash,
   * and the branded listener binds only where it allows */
  managed: ManagedResolved;
}

export function startServer(opts: ServerOpts): { server: Server<WsData>; branded: boolean; stop: () => void } {
  const { services: s, token, version } = opts;
  const sockets = new Set<ServerWebSocket<WsData>>();
  // every socket that was let in, shell or preview: what the daemon's own idle stop counts. A
  // preview page open on its own, with no shell, is still someone using it.
  const linked = new Set<ServerWebSocket<WsData>>();
  // the ones that came from another device, a shell or a preview page on the remote name: someone
  // is using this machine from somewhere its own keyboard cannot tell
  const counted = () => {
    s.idleExit.clients(linked.size);
    s.keepAwake.remoteShells([...linked].filter((ws) => ws.data.remote || ws.data.preview).length);
  };
  const link = (ws: ServerWebSocket<WsData>) => {
    linked.add(ws);
    counted();
  };
  const unlink = (ws: ServerWebSocket<WsData>) => {
    if (linked.delete(ws)) counted();
  };

  const raw = (ws: ServerWebSocket<WsData>, json: string) => {
    try {
      // the flag is what deflates a frame: negotiating the extension below compresses nothing by
      // itself. Every shell frame is JSON, and the hello on each open is the largest of them.
      ws.send(json, true);
      ws.data.sent++;
      ws.data.bytes += json.length;
    } catch (e) {
      // a reply to a socket that closed meanwhile (a background op finishing late) is not an error
      log.debug("ws", "send to closed socket dropped", e);
    }
  };
  const send = (ws: ServerWebSocket<WsData>, msg: ServerMsg) => raw(ws, JSON.stringify(msg));
  /** every socket: worktree list, proc changes, themes, repos */
  const broadcast = (msg: ServerMsg) => {
    const json = JSON.stringify(msg);
    for (const ws of sockets) raw(ws, json);
  };
  const sendWhere = (worktreeId: string, msg: ServerMsg, set: (d: WsData) => Set<string>) => {
    let json: string | null = null;
    for (const ws of sockets) {
      if (!set(ws.data).has(worktreeId)) continue;
      json ??= JSON.stringify(msg);
      raw(ws, json);
    }
  };
  /** only sockets subscribed to the worktree: its agent stream, logs, queue, git status */
  const sendTo = (worktreeId: string, msg: ServerMsg) => sendWhere(worktreeId, msg, (d) => d.subs);
  /** only sockets with that exact tab open: a stream nobody is looking at streams nowhere */
  const sendTerm = (worktreeId: string, stream: string, msg: ServerMsg) => {
    const key = streamKey(worktreeId, stream);
    let json: string | null = null;
    for (const ws of sockets) {
      if (!ws.data.terms.has(key)) continue;
      json ??= JSON.stringify(msg);
      raw(ws, json);
    }
  };

  // term-data is the only high-rate frame, and Hub.emit is synchronous, so a pty read loop runs
  // the whole fan-out inline. Coalesce a tick's worth per socket per stream into one frame, and
  // when a socket is already behind, drop what piled up rather than queueing it forever.
  const pending = new Map<ServerWebSocket<WsData>, Map<string, TermChunk>>();
  let flushQueued = false;
  const queueTerm = (worktreeId: string, stream: string, data: string) => {
    const key = streamKey(worktreeId, stream);
    for (const ws of sockets) {
      if (!ws.data.terms.has(key)) continue;
      let perSocket = pending.get(ws);
      if (!perSocket) {
        perSocket = new Map();
        pending.set(ws, perSocket);
      }
      const chunk = perSocket.get(key);
      if (chunk) chunk.data += data;
      else perSocket.set(key, { worktreeId, stream, data });
    }
    if (pending.size > 0 && !flushQueued) {
      flushQueued = true;
      setImmediate(flushTerm);
    }
  };
  const flushTerm = () => {
    flushQueued = false;
    for (const [ws, perSocket] of pending) {
      const behind = ws.getBufferedAmount() > DROP_ABOVE_BYTES;
      for (const [key, chunk] of perSocket) {
        if (behind) {
          // one notice per stream until it catches up, else the notice becomes the flood
          if (!ws.data.dropped.has(key)) {
            ws.data.dropped.add(key);
            send(ws, { t: "term-data", worktreeId: chunk.worktreeId, stream: chunk.stream, data: DROPPED_NOTICE });
          }
          continue;
        }
        ws.data.dropped.delete(key);
        send(ws, { t: "term-data", worktreeId: chunk.worktreeId, stream: chunk.stream, data: chunk.data });
      }
    }
    pending.clear();
  };
  const metrics = () => ({
    lag,
    lagHist,
    gitSpawns,
    treeReads,
    syncHot,
    fdLimit: limits.fdLimit || undefined,
    // what the daemon is running, for `toyon doctor`: worktrees start when opened, not at boot
    worktrees: {
      total: s.state.worktrees.filter((w) => w.kind !== "spare").length,
      running: s.runtime.runningCount(),
      ...s.runtime.tiers(),
    },
    /** resident memory of each awake worktree's procs at the last sample, KB */
    costs: s.idle.costs(),
    /** whether updates are off for the machine, or the registry has no toyon: doctor says so */
    updates: s.update.status(),
    /** how this Toyon was installed: a page reads it before it has a token, and the Mac app's
     * smoke test checks that the daemon it started is the bundle's own */
    install: s.update.install(),
    /** a chat is replying or an install is under way: the Mac app replaces itself only when not */
    busy: s.runtime.anyBusy() || s.update.get()?.installing === true,
    /** the adapter versions on disk beside the pinned ones: doctor names an upgrade that failed */
    agents: s.agents.adapters(s.agents.defaultId(s.state.defaultAgent)),
    sockets: [...sockets].map(
      (ws): SocketStats => ({ subs: [...ws.data.subs], sent: ws.data.sent, bytes: ws.data.bytes }),
    ),
  });

  // ---- what a hub event pushes to clients ----
  // The rows every page holds are one published set (rows.ts): a page's hello carries it and
  // every frame after moves it by the rows that changed. A frame goes only to a socket that has
  // its hello, since a socket still waiting on its hello's reads has nothing to move.
  const published = new Published();
  const sendRows = (frame: RowsFrame) => {
    const json = JSON.stringify(frame);
    for (const ws of sockets) if (ws.data.helloed) raw(ws, json);
  };
  const publishRows = () => {
    try {
      const frame = published.publish(s.worktrees.snapshot());
      if (frame) sendRows(frame);
    } catch (e) {
      log.warn("ws", "worktrees broadcast failed", e);
    }
  };
  // One frame per burst: the events of one tick (a create's save and its emit, ten proc events)
  // build one snapshot, after the tick has finished changing state. The snapshot waits on nothing,
  // so frames cannot land out of order and a send moves its row at the press.
  let statusesQueued = false;
  const worktreesChanged = () => {
    if (statusesQueued) return;
    statusesQueued = true;
    setTimeout(() => {
      statusesQueued = false;
      publishRows();
    }, 0);
  };
  s.hub.on("worktreesChanged", worktreesChanged);
  s.hub.on("agentStatus", worktreesChanged);
  s.hub.on("agentHolding", worktreesChanged);
  // a proc's state is on its row: the same frame, which is one row and not one per page
  s.hub.on("proc", worktreesChanged);
  s.hub.on("reposChanged", () => broadcast({ t: "repos", repos: s.state.repos, stamp: stampOf(s.state.repos) }));
  s.hub.on("pendingChanged", () => broadcast({ t: "pending-repos", pending: s.repos.pending }));
  s.hub.on("log", (worktreeId, proc, line, retract) =>
    sendTo(worktreeId, retract ? { t: "log", worktreeId, proc, line, retract } : { t: "log", worktreeId, proc, line }),
  );
  // the agent's stream itself: every event the transcript records, as it is recorded, to the tabs
  // reading that worktree. The tree-state owner hears the same events for its own reads; this is
  // the only path by which they reach a shell live, so a backfill on subscribe is all a tab would
  // ever see without it
  s.hub.on("agent", (worktreeId, seq, event) => sendTo(worktreeId, { t: "agent", worktreeId, seq, event }));
  // and the one thing a row shows that the transcript never records: a running command's output
  s.hub.on("toolOutput", (worktreeId, output) => sendTo(worktreeId, { t: "tool-output", worktreeId, ...output }));
  s.hub.on("queue", (worktreeId, items) => sendTo(worktreeId, { t: "queue", worktreeId, items }));
  s.hub.on("agentCommands", (worktreeId, commands) =>
    sendTo(worktreeId, { t: "agent-commands", worktreeId, commands }),
  );
  s.hub.on("termData", (worktreeId, stream, data) => queueTerm(worktreeId, stream, data));
  s.hub.on("termExit", (worktreeId, stream, exitCode) => {
    // what the stream wrote in this tick is still waiting on its flush: it goes first, so a
    // program that prints and exits at once is not read as exiting and then printing
    if (pending.size > 0) flushTerm();
    sendTerm(worktreeId, stream, { t: "term-exit", worktreeId, stream, exitCode });
  });
  // a worktree's tree-state record moved (worktrees/treeState.ts, which hears the agent's edits,
  // the editor's saves, the shell going quiet, the turn settling and main moving, and reads once
  // per real change): whoever is subscribed gets the frame, read off the record
  s.hub.on("treeChanged", (worktreeId) => {
    const frame = s.worktrees.tree.frame(worktreeId);
    if (!frame) return;
    sendTo(worktreeId, { t: "git-status", worktreeId, ...frame });
    // the pages ride behind the panel's tier, sent only when they moved: a core frame carries
    // nothing the route list reads that the last one did not
    if (frame.extras)
      fireAndForget(
        worktreeId,
        s.routes.pages(worktreeId, frame).then((p) => sendPages(worktreeId, p)),
        "pages after git status",
      );
  });
  // a file opened from outside: every shell up now is told, and the open is done with; with none
  // up it waits for the next socket (below), since the CLI opens the window after the file
  s.hub.on("opened", (o) => {
    if (sockets.size === 0) return;
    broadcast(openedFrame(o));
    s.opens.delivered();
  });
  // an agent's ask for a picture of the person's own preview: to the tabs with that row on
  // screen, or to every other tab with its hello, and the tool is told how many that was, since it
  // waits on each
  s.hub.on("shotAsk", (worktreeId, ask, to, sent) => {
    let tabs = 0;
    for (const ws of sockets) {
      if (!ws.data.helloed || (ws.data.view === worktreeId) !== (to === "showing")) continue;
      send(ws, { t: "shot-ask", worktreeId, ...ask });
      tabs++;
    }
    sent(tabs);
  });
  // An ask about an agent's own page, which one tab keeps: to one tab, since each one asked would
  // put a page up or press. Which one is the tool's to say (preview/tabs.ts).
  const oneTab = (worktreeId: string, pick: TabPick): ServerWebSocket<WsData> | null => {
    const open = [...sockets].filter((ws) => ws.data.helloed);
    const tab = pickTab(
      open.map((ws) => ({ tab: ws.data, showing: ws.data.view === worktreeId })),
      pick,
    );
    if (!tab) return null;
    pick.tried.add(tab);
    return open.find((ws) => ws.data === tab) ?? null;
  };
  s.hub.on("pageShotAsk", (worktreeId, ask, pick, sent) => {
    const to = oneTab(worktreeId, pick);
    if (to) send(to, { t: "shot-ask", worktreeId, ...ask });
    sent(to?.data ?? null);
  });
  s.hub.on("pressAsk", (worktreeId, ask, pick, sent) => {
    const to = oneTab(worktreeId, pick);
    if (to) send(to, { t: "press-ask", worktreeId, ...ask });
    sent(to?.data ?? null);
  });
  // a refused open names no worktree, so the shell says it under the composer on screen
  s.hub.on("openRefused", (message) => broadcast({ t: "error", message }));
  // a worktree's pages ride behind its git status: the same pushes, sent only when they moved, so the
  // route list is current before anyone opens it
  const sentPages = new Map<string, string>();
  const sendPages = (worktreeId: string, pages: Awaited<ReturnType<typeof s.routes.pages>>) => {
    const json = JSON.stringify(pages);
    if (sentPages.get(worktreeId) === json) return;
    sentPages.set(worktreeId, json);
    sendTo(worktreeId, { t: "routes", worktreeId, ...pages });
  };
  s.hub.on("pagesChanged", (worktreeId) => {
    const pages = s.routes.cached(worktreeId);
    if (pages) sendPages(worktreeId, pages);
  });
  // main moved: the badges of every row of the repo read again (the owner marks them; the frame's
  // snapshot reads the ones someone looks at now and the rest a few at a time)
  s.hub.on("repoTick", () => worktreesChanged());
  const themesChanged = () => {
    const cur = s.themes.current();
    setWaitingColors({ bg: cur.colors.surface0, fg: cur.colors.text1 });
    broadcast({ t: "themes", themes: s.themes.themes, prefs: s.themes.prefs, stamp: stampOf(s.themes.themes) });
  };
  s.hub.on("themesChanged", themesChanged);
  themesChanged();
  const agentsMsg = () =>
    ({
      t: "agents",
      agents: s.readiness.describe(),
      defaultAgent: s.agents.defaultId(s.state.defaultAgent),
      agentChosen: s.state.defaultAgent !== undefined,
    }) satisfies ServerMsg;
  s.hub.on("agentsChanged", () => broadcast(agentsMsg()));
  s.hub.on("gitIdentityChanged", () =>
    fireAndForget(
      "git",
      s.repos.gitIdentity().then((known) => broadcast({ t: "git-identity", known })),
      "git identity broadcast",
    ),
  );
  s.hub.on("githubChanged", () => {
    const github = s.github.state();
    if (github) broadcast({ t: "github", github });
  });
  s.hub.on("keepAwakeChanged", () => broadcast({ t: "keep-awake", mode: s.keepAwake.setting() }));
  s.hub.on("machinesChanged", () => broadcast({ t: "machines", machines: s.state.machines }));
  s.hub.on("knocksChanged", () => broadcast({ t: "knocks", knocks: opts.knocks.pending(), letIn: s.state.letIn }));
  s.hub.on("tailscaleChanged", () => {
    const tailscale = opts.tailnet.readiness();
    if (tailscale) broadcast({ t: "tailscale", tailscale });
  });
  s.hub.on("remoteChanged", () => {
    const remote = opts.remote();
    broadcast({ t: "remote", remote, machine: machineLabel(hostname(), remote) });
  });
  s.hub.on("selfChanged", () => broadcast({ t: "self", self: s.self.get() }));
  // every tab, not the worktree's subscribers: the person who landed has moved on to some other
  // row by now, and the shell reads a main worktree's error under whichever composer is on screen
  s.hub.on("failed", (worktreeId, message) => broadcast({ t: "error", message, worktreeId }));
  s.hub.on("updateChanged", () => broadcast({ t: "update", update: s.update.get() }));
  s.hub.on("globalInstallChanged", () => broadcast({ t: "global-install", globalInstall: s.update.globalInstall() }));
  s.hub.on("visitsChanged", (repoId) =>
    broadcast({ t: "visits", repoId, pages: s.routes.history(repoId), stamp: visitsStamp(s.routes.historyAll()) }),
  );
  s.hub.on("archiveChanged", (repoId) => broadcast({ t: "archived", repoId, items: s.worktrees.archived(repoId) }));
  // every tab, the writer included: it knows its own frame by the client id and leaves its box alone
  s.hub.on("draftChanged", (boxId, text, clientId) =>
    broadcast({ t: "draft", boxId, text, ...(clientId ? { clientId } : {}) }),
  );
  s.hub.on("attachmentsChanged", (boxId, items, clientId) =>
    broadcast({ t: "attachments", boxId, items, ...(clientId ? { clientId } : {}) }),
  );

  // What a page learns first, over the socket or over the bootstrap fetch that precedes it. The
  // rows go out from what is known and the counts follow, rather than every page load waiting on a
  // git pass across every worktree. A socket that opened with `known` gets the parts it does not
  // hold (stamps.ts); the bootstrap fetch knows nothing yet and gets them all. In two steps: the
  // reads that wait, then the frame itself with no wait in it, so the rows a hello carries are the
  // set published at that moment and the socket is marked as holding them in the same breath.
  const helloReads = async () => {
    // a page load is when an install done in a terminal first matters to anyone
    await s.update.refresh();
    return {
      registry: await s.update.registry(),
      gitIdentity: await s.repos.gitIdentity(),
      person: await s.repos.personName(),
    };
  };
  const helloNow = (read: Awaited<ReturnType<typeof helloReads>>, known: Stamps | null): HelloMsg => {
    publishRows();
    const { rows, trunks } = published.current();
    const parts = { rows, trunks, repos: s.state.repos, visits: s.routes.historyAll(), themes: s.themes.themes };
    const full: HelloFull = {
      t: "hello",
      version,
      install: s.update.install(),
      // null where there is no app to offer: not a Mac, or no release of the app yet
      macApp: MAC_APP_RELEASED && process.platform === "darwin" && !cloud.enabled ? macAppInstalled() : null,
      registry: read.registry,
      protocol: PROTOCOL_VERSION,
      ...parts,
      stamps: stampsOf(parts),
      themePrefs: s.themes.prefs,
      agents: s.readiness.describe(),
      defaultAgent: s.agents.defaultId(s.state.defaultAgent),
      agentChosen: s.state.defaultAgent !== undefined,
      home: homedir(),
      folderDialog: process.platform === "darwin" && !cloud.enabled,
      keepAwake: s.keepAwake.setting(),
      remote: opts.remote(),
      machine: machineLabel(hostname(), opts.remote()),
      tailscale: opts.tailnet.readiness(),
      machines: s.state.machines,
      letIn: s.state.letIn,
      knocks: opts.knocks.pending(),
      gitIdentity: read.gitIdentity,
      person: read.person,
      github: s.github.state(),
      pending: s.repos.pending,
      self: s.self.get(),
      update: s.update.get(),
      globalInstall: s.update.globalInstall(),
      drafts: s.drafts.all(),
      attachments: s.drafts.allAttachments(),
      managed: managedView(opts.managed),
    };
    return shapeHello(full, known);
  };

  let branded = false;
  const authed = (req: Request) => sameSecret(req.headers.get("authorization"), `Bearer ${token}`);
  const serverConfig = {
    // an upload is the largest body anything sends; the store counts the bytes that arrive too
    maxRequestBodySize: UPLOAD_MAX_BYTES,
    hostname: cloud.bindHost,
    fetch: createFetch({
      token,
      shellDist: opts.shellDist,
      version,
      repos: s.repos,
      attachments: s.attachments,
      archivedAttachment: (id, file) => s.worktrees.archivedAttachment(id, file),
      worktreeFile: (id, path) => s.files.viewableFile(id, path),
      looseFile: (id) => s.opens.viewable(id),
      branded: () => branded,
      metrics,
      noteShellOrigin: opts.noteShellOrigin,
      offline: () => ({ install: s.update.install(), port: opts.port }),
      remote: opts.remote,
      tailscale: () => opts.tailnet.readiness(),
      session: opts.session,
      origins: opts.origins,
      pairing: pairingRoutes({
        token,
        authed,
        remote: opts.remote,
        grantCookie: (remote) => grantCookie(previewGrant(token), remote.host),
        origins: opts.origins,
        knocks: opts.knocks,
        onLetIn: opts.onLetIn,
        tailnet: opts.tailnet,
        remoteSwitch: opts.remoteSwitch,
        addMachine: (origin, machineToken) => {
          s.state.addMachine(origin, machineToken);
          s.hub.emit("machinesChanged");
        },
      }),
      managed: { source: opts.managed.source, hash: opts.managed.hash },
      preview: (id) => s.runtime.get(id)?.proxy?.handler ?? null,
      frames: opts.frames,
      bootstrap: async () => helloNow(await helloReads(), null),
      // the launch screen and the status bar over it are the list's ground, which is the screen an
      // installed app opens on and what the page then paints under the inset (theme.ts); a bar
      // in a colour of its own made the first screen two bands
      manifestGround: () => s.themes.current().colors.surface1,
      open: (path) => s.opens.open(path),
      clone: (url, parent) => s.opens.clone(url, parent),
      send: (req) => s.outside.send(req),
      restart: (now) => s.restarter.request({ now }),
      restartWait: () => ({ waiting: s.restarter.waitingOn(), asking: s.restarter.asking() }),
      grants: opts.grants,
      trusted: () => s.state.trustedOrigins,
      mcp: (req, id) => s.mcp.fetch(req, id),
      // a package built without the file is the only way this fails, and the route answers 404 for it
      changelog: () =>
        Bun.file(opts.changelog)
          .text()
          .catch(() => null),
    }),
    websocket: {
      // idleTimeout and sendPings stay at Bun's defaults (120 s, on): they are what close a tab that
      // died without a word, which is what lets go of the worktree it was showing
      //
      // permessage-deflate, which every browser offers: the hello goes out again on each open,
      // and a phone opens a socket every time it leaves a pocket. One shared compressor with no
      // window per socket; a front that strips the extension leaves the frames as they were. If
      // /health's lag rises on a busy daemon, `{ compress: "shared", decompress: false }` keeps
      // the daemon's side of it alone.
      perMessageDeflate: true,
      async open(ws: ServerWebSocket<WsData>) {
        const preview = ws.data.preview;
        if (preview) {
          link(ws);
          preview.handler.open(ws, preview.data);
          return;
        }
        if (!ws.data.authed) {
          ws.close(WS_CLOSE_UNAUTHORIZED, "unauthorized");
          return;
        }
        sockets.add(ws);
        link(ws);
        const read = await helloReads();
        // no wait between these three: the hello carries the set published here, and the socket
        // holds it from the next frame on
        send(ws, helloNow(read, ws.data.known ?? null));
        ws.data.helloed = true;
        // an adapter whose install failed at boot gets another try now: the network may have
        // come back since, and the shell is where someone would otherwise find it still failed
        fireAndForget("agents", s.agents.retryFailed(), "agent install retry");
        // who is signed in to GitHub is gh's to say and may have changed in a terminal: asked
        // again when a shell arrives, at most once a minute
        fireAndForget("github", s.github.read(), "github read");
        // what was opened from outside while no shell was up: the Dock icon's file, arriving
        // before the window it also opened
        for (const o of s.opens.takePending()) send(ws, openedFrame(o));
      },
      close(ws: ServerWebSocket<WsData>) {
        if (ws.data.preview) ws.data.preview.handler.close(ws.data.preview.data);
        // a tab that went away without a word (a closed lid) closes here once the socket's own
        // idle timeout and pings give it up, and whatever it was showing is released with it
        else {
          s.idle.drop(ws.data);
          s.interest.drop(ws.data);
        }
        s.files.stopSearch(ws.data);
        // a press this tab was asked for and never answered may have landed
        s.presses.gone(ws.data);
        // and an agent's own page it kept is gone with it, with any picture asked of it alone
        s.shots.gone(ws.data);
        sockets.delete(ws);
        unlink(ws);
      },
      async message(ws: ServerWebSocket<WsData>, raw: string | Buffer) {
        if (ws.data.preview) {
          ws.data.preview.handler.message(ws.data.preview.data, raw);
          return;
        }
        // closed in `open`; a frame that raced the close is not a client
        if (!ws.data.authed) return;
        let json: unknown;
        try {
          json = JSON.parse(String(raw));
        } catch {
          send(ws, { t: "error", message: "invalid message: not JSON" });
          return;
        }
        const parsed = parseClientMsg(json);
        if (!parsed.ok) {
          send(ws, unparsedReply(json, parsed.reason, s.drafts));
          return;
        }
        const ctx = {
          reply: (m: ServerMsg) => send(ws, m),
          broadcast,
          subscribe: (id: string) => {
            if (ws.data.subs.has(id)) return false;
            ws.data.subs.add(id);
            s.interest.subscribe(ws.data, id);
            return true;
          },
          unsubscribe: (id: string) => {
            if (ws.data.subs.delete(id)) s.interest.unsubscribe(ws.data, id);
            if (ws.data.view === id) {
              ws.data.view = null;
              s.idle.view(ws.data, null);
            }
          },
          view: (id: string | null) => {
            ws.data.view = id;
            s.idle.view(ws.data, id);
          },
          watchTerminal: (id: string, stream: string) => {
            ws.data.terms.add(streamKey(id, stream));
          },
          unwatchTerminal: (id: string, stream: string) => {
            const key = streamKey(id, stream);
            ws.data.terms.delete(key);
            ws.data.dropped.delete(key);
          },
          socket: ws.data,
        };
        try {
          await dispatch(parsed.msg, ctx, s);
        } catch (e) {
          // theme import errors are the user's file, not our bug
          if (!(e instanceof UserError || e instanceof ThemeImportError)) log.error("ws", `${parsed.msg.t} failed`, e);
          // the worktree the message named, so the shell can answer on its chat; a restore names its
          // archive, which is the same id the worktree comes back under
          const m = parsed.msg;
          const worktreeId = "worktreeId" in m ? m.worktreeId : "archiveId" in m ? m.archiveId : undefined;
          send(ws, {
            t: "error",
            message: e instanceof Error ? e.message : String(e),
            ...(worktreeId ? { worktreeId } : {}),
          });
        }
      },
    },
  };

  const server = Bun.serve<WsData, string>({ ...serverConfig, port: opts.port });
  // best-effort port 80 so the branded http://toyon.localhost works portless (macOS allows
  // unprivileged low-port binds; failure is fine, :4141 remains). A managed policy can keep it
  // off: endpoint monitoring alerts on a new wildcard listener, and IT would rather not explain it.
  let brandedServer: Server<WsData> | null = null;
  if (opts.port !== 80 && !cloud.enabled && opts.managed.policy.brandedListener) {
    try {
      // wildcard bind is required for unprivileged :80 on macOS; the loopback peer check in
      // fetch() keeps it effectively local-only
      brandedServer = Bun.serve<WsData, string>({ ...serverConfig, hostname: "0.0.0.0", port: 80 });
      branded = true;
    } catch {}
  }

  return {
    server,
    branded,
    stop: () => {
      server.stop(true);
      brandedServer?.stop(true);
    },
  };
}
