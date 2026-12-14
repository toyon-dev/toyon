// HTTP side of the daemon: loopback/host guards, /ws auth + upgrade, /health, /register (CLI),
// /uploads and /attachments (what the shell attached to chat messages), and the static shell. Business logic stays in the services it calls.

import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  type FrameMint,
  type FrameSource,
  frameAuthority,
  HEALTH_FRESH_QUERY,
  type InstallMethod,
  isLoopbackHost,
  MESSAGE_MAX_CHARS,
  machineLabel,
  OFFLINE_SLOTS,
  type PreviewGrantMint,
  parseKnown,
  RESTART_NOW,
  type Remote,
  type RestartWait,
  SENT_BY_MAX_CHARS,
  SESSION_GONE,
  type SendReply,
  type SendRequest,
  type Stamps,
  type TailscaleReadiness,
} from "@toyon/shared";
import type { Server } from "bun";
import { type AttachmentStore, drawnType } from "../agent/attachments.ts";
import { isUploadKind } from "../agent/uploads.ts";
import { UserError } from "../core/errors.ts";
import type { GrantCodes } from "../core/grants.ts";
import { log } from "../core/log.ts";
import type { LoginSession } from "../core/loginSession.ts";
import type { Origins } from "../core/origins.ts";
import {
  type Door,
  door,
  grantCookie,
  isLoopbackPeer,
  type PreviewGate,
  passPreview,
  previewGrant,
  sameSecret,
} from "../core/remote.ts";
import type { OpenReply } from "../files/open.ts";
import type { RepoRegistry } from "../repos/registry.ts";
import type { PreviewData, PreviewHandler } from "../runtime/proxy.ts";
import { preflight, withCors } from "./cors.ts";
import { acceptedEncodings, encoded, pickSibling } from "./encoding.ts";
import { type FrameHandler, harden } from "./frames.ts";
import { openToAnyOrigin } from "./pairing.ts";

export interface WsData {
  authed: boolean;
  /** worktree ids this socket receives streams for */
  subs: Set<string>;
  /** the streams this socket has a tab open on, as `worktreeId/stream`; term-data goes only there */
  terms: Set<string>;
  /** streams whose output is being dropped because this socket is behind; one notice each */
  dropped: Set<string>;
  sent: number;
  bytes: number;
  /** the worktree this socket's tab is showing; null while it shows none or is hidden */
  view: string | null;
  /** the stamps of what the page already holds, when it opened with `known`: the hello leaves
   * those parts out (server/stamps.ts) */
  known?: Stamps;
  /** the hello went out: the socket holds the published rows, and the frames that move them go here */
  helloed?: true;
  /** the shell on this socket was opened through the front: from another device */
  remote?: true;
  /** set on a socket a remote preview name upgraded: it is bridged to the app, never a shell */
  preview?: { handler: PreviewHandler; data: PreviewData };
}

export interface HttpOpts {
  token: string;
  shellDist: string;
  version: string;
  repos: RepoRegistry;
  attachments: AttachmentStore;
  /** an image from an archived worktree's chat, which the store no longer holds; null when the
   * id or name is not one of ours */
  archivedAttachment: (worktreeId: string, file: string) => string | null;
  /** a file in a worktree the browser draws (an image), for the editor pane's viewer; null when
   * the path is not one */
  worktreeFile: (worktreeId: string, path: string) => Promise<string | null>;
  /** a granted file the browser draws, by its grant id, for the same viewer; null when the id is
   * not a grant or the file is no picture */
  looseFile: (id: string) => string | null;
  /** whether the portless http://toyon.localhost listener came up (known after bind) */
  branded: () => boolean;
  /** event-loop lag + per-socket traffic, for /health */
  metrics: () => unknown;
  /** the origin a shell just authenticated from, for the bridge's list of who may frame a preview */
  noteShellOrigin: (origin: string | null) => void;
  /** the public name and its front (core/remote.ts) as it stands now, or null when the shell is
   * only opened here; read per request, since `toyon remote` and the card change it while running */
  remote: () => Remote | null;
  /** whether Tailscale here could hold a name, as last read; null before the first read */
  tailscale: () => TailscaleReadiness | null;
  /** whether the login session the daemon was started in has ended: as last read, or read again
   * for a caller about to use this daemon */
  session: Pick<LoginSession, "gone" | "fresh">;
  /** which origins are this daemon's own (core/origins.ts) */
  origins: Pick<Origins, "isLoopback">;
  /** the pairing routes (pairing.ts): a reply, or undefined for a path that is not one of theirs */
  pairing: (req: Request, url: URL, d: Exclude<Door, { kind: "refused" }>) => Promise<Response | undefined>;
  /** where the managed policy this daemon runs under came from, and a hash of it, so doctor can
   * tell a daemon that booted before IT pushed a newer file */
  managed: { source: string | null; hash: string | null };
  /** a worktree's preview handler, for `w<id>.<remote host>`; null when its proxy is not up */
  preview: (worktreeId: string) => PreviewHandler | null;
  /** rendered pages on their own origin (server/frames.ts): the tickets `POST /frame` mints, the
   * handler that answers for the frame authority routed by name, and where a shell that came in
   * as `kind` frames at, or why it cannot */
  frames: {
    mint: (source: FrameSource) => Promise<{ code: string; page: string; ms: number }>;
    handler: FrameHandler;
    origin: (kind: "local" | "shell") => string | null;
    reason: () => string;
  };
  /** the hello frame, for a page that asks before its socket exists */
  bootstrap: () => Promise<unknown>;
  /** a path from outside the shell (the Dock icon, `toyon <path>`): a repo registers, a file
   * opens in its worktree or is granted; a `UserError` is the person's to read */
  open: (path: string) => Promise<OpenReply>;
  /** a git URL from outside the shell (`toyon <url>`): the new-project view opens with it, to
   * clone into `parent`; a `UserError` is the person's to read */
  clone: (url: string, parent: string) => Promise<{ delivered: boolean }>;
  /** a message from outside the shell (`toyon send`), for the row the terminal's directory is;
   * a `UserError` is the person's to read */
  send: (req: SendRequest) => Promise<SendReply>;
  /** ask for a restart; answers a refusal, or null having restarted or queued behind a reply.
   * `now` does not queue. */
  restart: (now: boolean) => Promise<string | null>;
  /** what a requested restart waits on, and the chats it goes past */
  restartWait: () => RestartWait;
  /** the one-time codes a page from another machine trades for a preview cookie */
  grants: GrantCodes;
  /** the shell origins on other machines that have been let in here, whose pages may read answers */
  trusted: () => string[];
  /** the chosen theme's ground for the manifest: the launch screen and what a phone paints its
   * status bar above an installed shell, both the list's, which is the screen the app opens on */
  manifestGround: () => string;
  /** what the not-running page is told on the way out: how this Toyon was installed, which is
   * what the page says to open or run, and the port this daemon is on */
  offline: () => { install: InstallMethod; port: number };
  /** Toyon's own tools for a worktree's agent, over MCP (agent/mcp.ts); the bearer check is its own */
  mcp: (req: Request, worktreeId: string) => Promise<Response>;
  /** the release notes shipped with this Toyon, read off disk each time so an install under the
   * running daemon is what the page gets; null when this copy carries none */
  changelog: () => Promise<string | null>;
}

/** the most a `/send` body may carry: a chat message's bound in characters, with room for the
 * path and the JSON around it, and for a character that is more than one byte */
const SEND_MAX_BYTES = MESSAGE_MAX_CHARS * 4 + 4 * 1024;

/** A request body read no further than `max` bytes: null past it. Content-Length says nothing
 * for a chunked body, so the stream is counted as it comes, the way an upload is. */
async function readBounded(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (!req.body) return "";
  for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** how long a tool call on the agents' server may take to answer, in seconds: above the longest
 * wait any tool holds, and well above the ten the server gives a request by default */
const MCP_WAIT_S = 60;
/** a year, and never revalidate: for a name that cannot mean different bytes later */
const IMMUTABLE = "private, max-age=31536000, immutable";
/** vite content-hashes everything under /assets, so those are immutable by construction. Nothing
 * else the shell serves is: index.html is what maps those hashes to the current build, and a
 * cached one boots an asset graph the daemon no longer has. That lands on the stale-build screen
 * whose reload button reads the same cached index again, with no way out. manifest.json, icon.svg
 * and sw.js are unhashed for the same reason, and a cached worker script is slow to replace. The
 * worker itself keeps a copy of the index off loopback, for a navigation the network fails and
 * not for freshness: a daemon that answers always replaces it. */
const NO_STORE = "no-store";

/** How something a person attached goes back out. One of the image types is drawn as that type and
 * nothing else; everything else is plain text, whatever it is. An uploaded page or SVG must never
 * run on the origin that holds the token, so the type is fixed, sniffing is off, and a browser
 * that navigates there anyway gets a sandboxed document. */
function attachedHeaders(imageType: string | null): Record<string, string> {
  return {
    "content-type": imageType ?? "text/plain; charset=utf-8",
    "x-content-type-options": "nosniff",
    ...(imageType ? {} : { "content-security-policy": "sandbox" }),
  };
}

/** What a file out of a worktree goes out with. The address carries the token, and an SVG is a
 * document when a tab is pointed at it (an image opened in a new tab), so its script would run on
 * the shell's origin holding that address; the sandbox makes that document an origin of its own
 * with scripts off. An `<img>`, a `<video>` or a stylesheet reads no policy off what it loads. */
const DRAWN_HEADERS = {
  "cache-control": NO_STORE,
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox",
};

export function createFetch(opts: HttpOpts) {
  const grant = previewGrant(opts.token);
  /** the token as a bearer: what every route a shell or the CLI calls on purpose sits behind */
  const authed = (req: Request) => sameSecret(req.headers.get("authorization"), `Bearer ${opts.token}`);
  const unauthorized = () => new Response("unauthorized", { status: 401 });
  /** what a preview routed by name is checked against; the gate on each preview port is the same */
  const gateFor = (remote: Remote | null): PreviewGate | null =>
    remote && { grant, host: remote.host, redeem: (code) => opts.grants.redeem(code) };
  /** index.html, gzipped when taken. Never a sibling on disk: the page keeps one name across
   * builds, so a sibling from the last build could outlive its page for the seconds between the
   * two writes, and a stale page boots an asset graph the daemon no longer has. */
  const page = async (req: Request, file: string) =>
    encoded(req, await Bun.file(file).text(), { "content-type": "text/html;charset=utf-8", "cache-control": NO_STORE });
  const health = async (url: URL) => {
    const remote = opts.remote();
    const gone = url.search.slice(1) === HEALTH_FRESH_QUERY ? await opts.session.fresh() : opts.session.gone();
    return Response.json({
      ok: true,
      version: opts.version,
      pid: process.pid,
      ...(gone ? { session: SESSION_GONE } : {}),
      branded: opts.branded(),
      remote: remote && { host: remote.host, previews: remote.previews },
      machine: machineLabel(hostname(), remote),
      tailscale: opts.tailscale(),
      managed: opts.managed,
      ...(opts.metrics() as object),
    });
  };

  /** Which page may read the answer, by its Origin header; null for none. Any origin may knock and
   * poll its knock, since that is how a shell on another machine first comes to be trusted; a
   * trusted one may call everything behind the token; and on a loopback name a loopback origin may
   * too, which is a second daemon on this machine, or the Vite dev shell. A preview is never
   * answered across origins: what runs there is not toyon's. */
  const corsAllow = (req: Request, url: URL, d: Door): string | null => {
    const origin = req.headers.get("origin");
    if (!origin || (d.kind !== "local" && d.kind !== "shell")) return null;
    if (openToAnyOrigin(url)) return origin;
    if (opts.trusted().includes(origin)) return origin;
    return d.kind === "local" && opts.origins.isLoopback(origin) ? origin : null;
  };

  async function route(
    req: Request,
    srv: Server<WsData>,
    url: URL,
    d: Exclude<Door, { kind: "refused" }>,
  ): Promise<Response | undefined> {
    /** the request came through the front for the shell's own name */
    const remoteShell = d.kind === "shell";
    const remote = opts.remote();

    // A preview name is the app, whole: none of toyon's own routes answer under it. Anyone who can
    // reach the front could otherwise open a dev server, which is a wide surface (dev-only routes,
    // env values in responses, the bundler's file serving), so it takes the grant cookie the shell
    // was given, checked before saying whether the worktree exists.
    const gate = gateFor(remote);
    if (d.kind === "preview" && d.worktreeId !== null && gate) {
      const pass = passPreview(req, gate);
      if (!pass.ok) return pass.response;
      const handler = opts.preview(d.worktreeId);
      if (!handler) return new Response("no preview is running for this worktree", { status: 404 });
      // the upgrade stays on the original request, which is the one Bun can hand a socket to
      return handler.fetch(pass.req, (data) =>
        srv.upgrade(req, {
          data: {
            authed: false,
            subs: new Set(),
            terms: new Set(),
            dropped: new Set(),
            sent: 0,
            bytes: 0,
            view: null,
            preview: { handler, data },
          },
        }),
      );
    }

    // the frame authority routed by name: a rendered page and its files, by ticket, and nothing of
    // toyon's own, as a preview name is the app whole
    if (d.kind === "frame") {
      try {
        return await opts.frames.handler.fetch(req, `https://${remote ? frameAuthority(remote) : ""}`);
      } catch (e) {
        // never Bun's own error page on the frame origin: that would be a document there without the sandbox
        log.warn("frames", "a frame request failed", e);
        return harden(new Response("error", { status: 500 }));
      }
    }

    if (url.pathname === "/ws") {
      const authed = sameSecret(url.searchParams.get("token"), opts.token);
      // after the token, never before: this is what teaches the daemon it is being framed
      if (authed) opts.noteShellOrigin(req.headers.get("origin"));
      const known = parseKnown(url.searchParams.get("known"));
      const data: WsData = {
        authed,
        subs: new Set(),
        terms: new Set(),
        dropped: new Set(),
        sent: 0,
        bytes: 0,
        view: null,
        ...(known ? { known } : {}),
        ...(remoteShell ? { remote: true as const } : {}),
      };
      // a wrong token is still upgraded, then closed with WS_CLOSE_UNAUTHORIZED from `open`: a
      // browser reports a refused handshake as a bare 1006, the same as a daemon that is down, and
      // the shell needs to tell those apart. Nothing is sent on the socket before that close.
      // a shell on the remote name gets the preview grant here too, for a page that reconnects
      // without loading again
      const headers = authed && remote && remoteShell ? { "set-cookie": grantCookie(grant, remote.host) } : undefined;
      if (srv.upgrade(req, { data, headers })) return undefined;
      return new Response(authed ? "upgrade failed" : "unauthorized", { status: authed ? 400 : 401 });
    }

    if (url.pathname === "/health") return health(url);

    // CLI: register a repo with the running daemon
    // The same frame the socket opens with, fetched by an inline script while the bundle is still
    // loading, so the first paint is the real project and not a placeholder. Token in the query
    // like /ws: the page has it before any of its own code runs.
    if (url.pathname === "/bootstrap") {
      if (!sameSecret(url.searchParams.get("token"), opts.token)) return new Response("unauthorized", { status: 401 });
      const headers: Record<string, string> = {
        "content-type": "application/json;charset=utf-8",
        "cache-control": NO_STORE,
      };
      // before first paint, so the preview iframes that paint make their first request with it
      if (remote && remoteShell) headers["set-cookie"] = grantCookie(grant, remote.host);
      // gzipped on the way out: the hello is the one answer a phone's first paint waits on, and
      // with every row and theme in it, it is hundreds of KB raw and a few tens gzipped
      return encoded(req, JSON.stringify(await opts.bootstrap()), headers);
    }

    // A page served from files newer than the daemon speaks another protocol and has stopped its
    // socket, so the restart that brings the two level comes over plain HTTP, token in the query
    // like /bootstrap. The same page then asks what the restart is waiting on, and those are chat
    // titles, so the answer sits behind the token and not in /health.
    if (url.pathname === "/restart" && (req.method === "POST" || req.method === "GET")) {
      if (!sameSecret(url.searchParams.get("token"), opts.token)) return new Response("unauthorized", { status: 401 });
      if (req.method === "GET") return Response.json(opts.restartWait(), { headers: { "cache-control": NO_STORE } });
      const refused = await opts.restart(url.searchParams.has(RESTART_NOW));
      return refused ? new Response(refused, { status: 409 }) : new Response(null, { status: 202 });
    }

    // the release notes, for the view the shell shows after Toyon updated itself. Public text,
    // but behind the token like every other route the shell reads on purpose; markdown by type, so
    // a page can tell it from the shell's index.html, which an older daemon answers any path with
    if (url.pathname === "/changelog" && req.method === "GET") {
      if (!authed(req)) return unauthorized();
      const text = await opts.changelog();
      if (text === null) return new Response("this copy of Toyon carries no release notes", { status: 404 });
      return new Response(text, {
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": NO_STORE,
          "x-content-type-options": "nosniff",
        },
      });
    }

    // a share into the installed app (the manifest's share_target) that the browser's worker did
    // not take in: the files cannot reach a composer from here, so the browser is sent on to the
    // shell, as the worker sends it, with nothing attached
    if (url.pathname === "/share" && req.method === "POST") {
      return new Response(null, { status: 303, headers: { location: "/", "cache-control": NO_STORE } });
    }

    // pairing: knocks and their answers, the tailnet, the name itself, and the machines handed over
    const paired = await opts.pairing(req, url, d);
    if (paired) return paired;

    // A one-time code that opens a preview here from a page another machine served: that page's
    // frames and tabs are on another site, so the cookie this machine's own shell gets never
    // reaches them, and each carries a code in its address instead (core/remote.ts).
    if (url.pathname === "/preview-grant" && req.method === "POST") {
      if (!authed(req)) return unauthorized();
      if (!remote) return new Response("previews here are not reached by name", { status: 400 });
      const body: PreviewGrantMint = opts.grants.mint();
      return Response.json(body, { headers: { "cache-control": NO_STORE } });
    }

    // A ticket to frame a page on the frame origin (core/frames.ts): the whole address is built
    // here, so the shell never learns the origin's shape, and which origin depends on how this shell
    // came in, since a local and a remote one can both be open at once.
    if (url.pathname === "/frame" && req.method === "POST") {
      if (!authed(req)) return unauthorized();
      const source = frameSource(await req.json().catch(() => null));
      if (!source) return new Response("not a page to frame", { status: 400 });
      const origin = opts.frames.origin(d.kind === "shell" ? "shell" : "local");
      if (!origin) return new Response(opts.frames.reason(), { status: 503 });
      try {
        const t = await opts.frames.mint(source);
        const page = t.page.split("/").map(encodeURIComponent).join("/");
        const body: FrameMint = { url: `${origin}/${t.code}/${page}`, ms: t.ms };
        return Response.json(body, { headers: { "cache-control": NO_STORE } });
      } catch (e) {
        if (e instanceof UserError) return new Response(e.message, { status: 400 });
        throw e;
      }
    }

    if (url.pathname === "/register" && req.method === "POST") {
      if (!authed(req)) return unauthorized();
      const body = (await req.json().catch(() => ({}))) as { path?: string };
      if (!body.path) return new Response("missing path", { status: 400 });
      try {
        const repo = await opts.repos.register(body.path);
        return Response.json({ repoId: repo.id });
      } catch (e) {
        if (e instanceof UserError) return new Response(e.message, { status: 400 });
        log.error("http", "register failed", e);
        return new Response("register failed; see daemon log", { status: 500 });
      }
    }

    // The CLI and the Mac app: open a path, whatever it is. A shell connected now is told at once,
    // and the reply says so, so the caller opens no second window; with none, one that connects
    // within the next while is told then, since the caller opens the window after this returns.
    if (url.pathname === "/open" && req.method === "POST") {
      if (!authed(req)) return unauthorized();
      const body = (await req.json().catch(() => ({}))) as { path?: string };
      if (!body.path) return new Response("missing path", { status: 400 });
      try {
        return Response.json(await opts.open(body.path));
      } catch (e) {
        if (e instanceof UserError) return new Response(e.message, { status: 400 });
        log.error("http", "open failed", e);
        return new Response("open failed; see daemon log", { status: 500 });
      }
    }

    // CLI: a git URL to clone into the terminal's folder, delivered or held the way an open is
    if (url.pathname === "/clone" && req.method === "POST") {
      if (!authed(req)) return unauthorized();
      const body = (await req.json().catch(() => ({}))) as { url?: string; parent?: string };
      if (!body.url || !body.parent) return new Response("missing url or parent", { status: 400 });
      try {
        return Response.json(await opts.clone(body.url, body.parent));
      } catch (e) {
        if (e instanceof UserError) return new Response(e.message, { status: 400 });
        log.error("http", "clone failed", e);
        return new Response("clone failed; see daemon log", { status: 500 });
      }
    }

    // CLI: a message for the row the terminal's directory is. Bounded as a chat message is, while
    // the body is read, since a terminal can pipe anything in; `by` is a label the context
    // paragraph vouches for, so it is held to a label's length.
    if (url.pathname === "/send" && req.method === "POST") {
      if (!authed(req)) return unauthorized();
      const raw = await readBounded(req, SEND_MAX_BYTES).catch(() => "");
      if (raw === null) return new Response("the message is too long", { status: 413 });
      let body: { path?: string; text?: string; by?: string; carry?: boolean } = {};
      try {
        body = JSON.parse(raw);
      } catch {
        // not JSON: the empty body is refused below as a missing path
      }
      if (!body.path || typeof body.text !== "string" || !body.text.trim()) {
        return new Response("missing path or text", { status: 400 });
      }
      if (body.text.length > MESSAGE_MAX_CHARS) return new Response("the message is too long", { status: 413 });
      if (body.by !== undefined && (typeof body.by !== "string" || body.by.length > SENT_BY_MAX_CHARS)) {
        return new Response("by is a short label", { status: 400 });
      }
      try {
        return Response.json(
          await opts.send({
            path: body.path,
            text: body.text,
            ...(body.by ? { by: body.by } : {}),
            ...(body.carry === true ? { carry: true } : {}),
          }),
        );
      } catch (e) {
        if (e instanceof UserError) return new Response(e.message, { status: 400 });
        log.error("http", "send failed", e);
        return new Response("send failed; see daemon log", { status: 500 });
      }
    }

    // An image or a file, uploaded as its chip appears: the body is the bytes, the type is the
    // header's, and the answer is the id a message names it by. Refused before the body is read
    // when the length already says too much; the store counts what actually arrives.
    if (url.pathname === "/uploads" && req.method === "POST") {
      if (!authed(req)) return unauthorized();
      const kind = url.searchParams.get("kind");
      if (!isUploadKind(kind)) return new Response("missing kind", { status: 400 });
      const mime = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      try {
        // a body is read chunk by chunk under Bun, which the DOM's type for it does not say
        const body = req.body as AsyncIterable<Uint8Array> | null;
        return Response.json(await opts.attachments.uploads.put(kind, mime, body), {
          headers: { "cache-control": NO_STORE },
        });
      } catch (e) {
        if (e instanceof UserError) return new Response(e.message, { status: 400 });
        log.error("http", "upload failed", e);
        return new Response("upload failed; see daemon log", { status: 500 });
      }
    }

    // an upload back, for a chip that outlived the page that attached it. An id never means other
    // bytes later, so the browser may keep it.
    if (url.pathname.startsWith("/uploads/")) {
      if (!sameSecret(url.searchParams.get("token"), opts.token)) return new Response("unauthorized", { status: 401 });
      const id = url.pathname.slice("/uploads/".length);
      const path = opts.attachments.uploads.path(id);
      if (!path || !existsSync(path)) return new Response("not found", { status: 404 });
      return new Response(Bun.file(path), {
        headers: { "cache-control": IMMUTABLE, ...attachedHeaders(opts.attachments.uploads.imageType(id)) },
      });
    }

    // what the shell attached to chat messages (image thumbnails, the text behind a paste or a
    // file chip), back for the transcript. The token rides in the query like /ws does: an
    // <img src> cannot carry a header. Files never change once written, so the browser may keep them.
    if (url.pathname.startsWith("/attachments/")) {
      if (!sameSecret(url.searchParams.get("token"), opts.token)) return new Response("unauthorized", { status: 401 });
      const [worktreeId, file, extra] = url.pathname.slice("/attachments/".length).split("/");
      // a removed worktree's chat is shown from the archive, where its images went with it
      const places =
        worktreeId && file && !extra
          ? [opts.attachments.fileFor(worktreeId, file), opts.archivedAttachment(worktreeId, file)]
          : [];
      // a picture a tool returned is named on the chat before its bytes have landed
      if (worktreeId && file) await opts.attachments.whenWritten(worktreeId, file);
      const path = places.find((p): p is string => !!p && existsSync(p));
      if (!path) return new Response("not found", { status: 404 });
      // `where` asks for the path and not the bytes: a chip's copy path, which the browser puts
      // on the clipboard, needs the daemon's word on where its copy is
      if (url.searchParams.has("where")) {
        return new Response(path, {
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        });
      }
      return new Response(Bun.file(path), {
        headers: { "cache-control": IMMUTABLE, ...attachedHeaders(drawnType(file ?? "")) },
      });
    }

    // a file in a worktree the browser draws (a picture, a clip), for the editor pane's viewer.
    // Token in the query for the same <img> reason. The bytes under a path change as the agent
    // works, so nothing is kept; nosniff holds the type to the extension the service checked.
    // Bun answers a Range on a file response itself, which is what lets a clip seek.
    if (url.pathname.startsWith("/files/")) {
      if (!sameSecret(url.searchParams.get("token"), opts.token)) return new Response("unauthorized", { status: 401 });
      const [worktreeId, ...rest] = url.pathname.slice("/files/".length).split("/");
      let rel = "";
      try {
        rel = rest.map(decodeURIComponent).join("/");
      } catch {
        // a malformed escape names no file: the 404 below
      }
      const path = worktreeId && rel ? await opts.worktreeFile(worktreeId, rel) : null;
      if (!path) return new Response("not found", { status: 404 });
      return new Response(Bun.file(path), {
        headers: DRAWN_HEADERS,
      });
    }

    // a granted file the browser draws (a picture opened from the Dock, the terminal or a link in
    // the chat), by its grant id, served as a worktree's file is
    if (url.pathname.startsWith("/loose/")) {
      if (!sameSecret(url.searchParams.get("token"), opts.token)) return new Response("unauthorized", { status: 401 });
      const path = opts.looseFile(url.pathname.slice("/loose/".length));
      if (!path) return new Response("not found", { status: 404 });
      return new Response(Bun.file(path), {
        headers: DRAWN_HEADERS,
      });
    }

    // static shell
    const rel = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = join(opts.shellDist, rel.replaceAll("..", ""));
    const hashed = rel.startsWith("/assets/");
    if (existsSync(file) && Bun.file(file).size > 0) {
      // some browsers colour an installed app's bars from the manifest alone and never read the
      // page's theme-color, so the file on disk is only the shape: the colours are the theme's.
      // A phone standing its theme on black says so in the link it points here (theme.ts), since
      // that switch is the browser's own and the theme the daemon holds knows nothing of it
      if (rel === "/manifest.json") {
        const ground = url.searchParams.get("black") === "1" ? "#000000" : opts.manifestGround();
        const manifest = { ...(await Bun.file(file).json()), theme_color: ground, background_color: ground };
        return Response.json(manifest, {
          headers: { "content-type": "application/manifest+json", "cache-control": NO_STORE },
        });
      }
      // the page the worker shows when nothing answers here is told now, while something does,
      // how this Toyon is started
      if (rel === "/offline.html") {
        const { install, port } = opts.offline();
        const html = (await Bun.file(file).text())
          .replace(`${OFFLINE_SLOTS.install}=""`, `${OFFLINE_SLOTS.install}="${install}"`)
          .replace(`${OFFLINE_SLOTS.port}=""`, `${OFFLINE_SLOTS.port}="${port}"`);
        return new Response(html, {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": NO_STORE },
        });
      }
      // A hashed asset goes out as the sibling the build compressed for it when the browser takes
      // one, under the type of the file it stands for (a .br file's own guess is octet-stream,
      // which would fail a module import). `vary` goes on the identity answer too, so a cache that
      // held it never hands it to a request the next one would answer encoded.
      if (hashed) {
        const sibling = pickSibling(file, acceptedEncodings(req.headers.get("accept-encoding")));
        return new Response(Bun.file(sibling.path), {
          headers: {
            "content-type": Bun.file(file).type,
            "cache-control": IMMUTABLE,
            vary: "accept-encoding",
            ...(sibling.encoding ? { "content-encoding": sibling.encoding } : {}),
          },
        });
      }
      if (rel === "/index.html") return page(req, file);
      return new Response(Bun.file(file), { headers: { "cache-control": NO_STORE } });
    }
    // a hashed asset that is gone means the shell was rebuilt under an open tab. Falling through to
    // index.html would answer a module request with HTML, so the import fails on MIME rather than
    // status and the tab can't tell why; 404 lets vite raise preloadError instead.
    if (hashed) return new Response("not found", { status: 404 });
    const index = join(opts.shellDist, "index.html");
    if (existsSync(index)) return page(req, index);
    return new Response("Toyon daemon running; shell not built (run: bun run build)", { status: 200 });
  }

  return async function fetch(req: Request, srv: Server<WsData>): Promise<Response | undefined> {
    const url = new URL(req.url);

    // Behind an edge, the platform's health check comes from inside its own network and names the
    // machine's address rather than the public name. /health carries nothing a caller could use.
    if (opts.remote()?.front === "edge" && url.pathname === "/health") return health(url);

    // An agent on this machine calling Toyon's tools. It reaches the daemon by its loopback
    // address in every mode, and behind an edge the door refuses a loopback name as someone
    // guessing, so this route sits in front of it with a guard of its own: a loopback peer, and
    // the per-worktree bearer checked inside.
    // Only under a loopback name: the frame authority routed by name passes this listener too,
    // and nothing may answer there without the frame's own headers.
    const askedHost = (req.headers.get("host") ?? "").toLowerCase().replace(/:\d+$/, "");
    if (url.pathname.startsWith("/mcp/") && isLoopbackHost(askedHost)) {
      const peer = srv.requestIP(req)?.address ?? "";
      if (!isLoopbackPeer(peer)) return new Response("forbidden", { status: 403 });
      const worktreeId = url.pathname.slice("/mcp/".length);
      if (!worktreeId || worktreeId.includes("/")) return new Response("not found", { status: 404 });
      // a tool may wait on a browser (a picture of the preview): longer than the server lets a
      // request sit with nothing sent
      srv.timeout(req, MCP_WAIT_S);
      return opts.mcp(req, worktreeId);
    }

    const d = door(req, srv.requestIP(req)?.address ?? "", opts.remote(), "daemon");
    if (d.kind === "refused") return d.response;
    // a page on another machine: its browser asks first, and reads the answer only if it is named
    const allow = corsAllow(req, url, d);
    if (allow && req.method === "OPTIONS") return preflight(allow);
    const res = await route(req, srv, url, d);
    return res && allow ? withCors(res, allow) : res;
  };
}

/** the body of `POST /frame` as one of the sources, or null for anything else */
function frameSource(body: unknown): FrameSource | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.text === "string") return { kind: "text", text: b.text };
  if (typeof b.grantId === "string" && b.grantId) return { kind: "loose", grantId: b.grantId };
  if (typeof b.worktreeId === "string" && b.worktreeId && typeof b.path === "string" && b.path) {
    return { kind: "worktree", worktreeId: b.worktreeId, path: b.path };
  }
  return null;
}
