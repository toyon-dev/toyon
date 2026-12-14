// What the CLI and the daemon agree on about the daemon's home directory and its front door,
// without the CLI importing daemon code (the npm package ships them as separate bundles).

import { isTailnetName } from "./knock.ts";
import type { ManagedPolicy } from "./managed.ts";

/** the URL scheme the Mac app declares (packages/desktop); a link on it brings the app forward */
export const APP_SCHEME = "toyon";
/** the attributes on the not-running page's html element that the daemon fills on the way out:
 * how this Toyon was installed, which decides what the page says will start it, and the
 * daemon's port */
export const OFFLINE_SLOTS = { install: "data-install", port: "data-port" } as const;
/** the Mac app's bundle id (packages/desktop): how the CLI asks Launch Services for it */
export const APP_BUNDLE_ID = "dev.toyon.app";
/** a build of the Mac app made from a checkout, under an id of its own so that asking for the
 * installed app never opens one sitting in a worktree's dist folder */
export const APP_DEV_BUNDLE_ID = "dev.toyon.app.dev";
/** the token the Mac app adds to its user agent, as `ToyonApp/<version>`. It is how the shell
 * knows it is in that window, before first paint and with no script handed in from outside. */
export const APP_UA_TOKEN = "ToyonApp";
/** Whether there is a signed Mac app to download yet. A browser tab offers the app only once
 * this is true: until the first signed release is out, the offer would lead to a page with
 * nothing to download. Set to true in the commit that cuts that release. */
export const MAC_APP_RELEASED = false;

/** `session` in the daemon's `/health`, once macOS has ended the login session the daemon was
 * started in. A daemon outlives a logout and still answers on its port, but nothing it runs can
 * look up the account, read the Keychain or sign a commit, and only a start from the live session
 * mends that. Whoever finds one replaces it. The field is absent while the session stands. */
export const SESSION_GONE = "gone";
/** `/health?session=fresh` reads the login session again before it answers, for whoever is about
 * to use the daemon that does. A plain `/health` says what the daemon last read, and a logout
 * and a login fit between two of its reads. */
export const HEALTH_FRESH_QUERY = "session=fresh";

/** file names under TOYON_HOME; the CLI reads them, the daemon writes them */
/** under this many open-file descriptors a daemon with a few dozen worktrees runs out: every git
 * child holds three pipes, and from then on nothing spawns. The daemon says so at boot and doctor
 * repeats it, in these words. */
export const FD_LIMIT_LOW = 4096;
export const fdLimitLine = (n: number): string =>
  `open-file limit is ${n}; raise it with ulimit -n 8192 before toyon starts`;

export const DAEMON_FILES = {
  token: "token",
  /** the daemon's own pid, written after the server binds and removed on a clean exit */
  pid: "daemon.pid",
  /** the persisted repos and worktrees; `toyon uninstall` reads it to clean up through git */
  state: "state.json",
  /** the unsent text in every composer box, by box id */
  drafts: "drafts.json",
  /** where the CLI points the detached daemon's stdout and stderr */
  log: "daemon.log",
  /** `{ "host": "<name>", "previews": "<origin pattern>" }`: written by `toyon remote`, read at boot */
  remote: "remote.json",
} as const;

/** The name the shell is opened at from elsewhere, and who terminates TLS in front of it. A `local`
 * front (Caddy, tailscale serve) runs on this machine and connects from loopback; an `edge` front
 * (Fly's proxy) does not, so the peer check cannot hold there and the Host and https rules do the
 * work alone.
 *
 * `previews` says where each worktree's preview lives: an https origin with exactly one placeholder.
 * `{id}` names the worktree, routed by name on the front's one port, which needs a wildcard
 * certificate (`https://w{id}.toyon.example.com`). `{port}` is its proxy port, for a front that holds
 * certificates only for names it knows up front (`https://box.tail1234.ts.net:{port}` behind
 * tailscale serve, `https://app.fly.dev:{port}`). Every host it names is the public name or under it,
 * so the one grant cookie the shell is given reaches all of them. */
export interface Remote {
  host: string;
  previews: string;
  front: "local" | "edge";
}

/** Whether Tailscale on a machine can hold a name for Toyon, and if not, what stands in the way,
 * in the words the person reads on the card and in the terminal. `name` is the machine's own
 * when it is known, whatever the state. */
export interface TailscaleReadiness {
  /** `disconnected` is signed in and switched off, which `tailscale up` undoes; `signed-out`
   * needs a browser, which `tailscale login` offers a link for; `not-running` has no service
   * for the CLI to reach, which only the Tailscale app or the system service fixes */
  state:
    | "ready"
    | "not-installed"
    | "not-running"
    | "signed-out"
    | "disconnected"
    | "needs-approval"
    | "magicdns-off"
    | "https-off";
  name: string | null;
  /** the fix, or for `ready` the name as a sentence */
  line: string;
}

/** another machine a shell lists beside the one that served it: where it is and how to speak to it */
export interface PairedMachine {
  origin: string;
  token: string;
}

/** the shape `remote.json` holds: the name and where previews live. The front is not in the file;
 * the daemon works it out at boot, and the hello frame carries the whole `Remote`. */
export type RemoteView = Pick<Remote, "host" | "previews">;

/** What a machine is called in a shell that lists several. A tailnet name's first label is the
 * device's name on the tailnet, and a Fly app's is the app's name: both are what the person called
 * it, where the Fly machine's own hostname is an id nobody chose. Any other public name says less
 * about the box than its own hostname does, so the hostname's first label stands in. */
export function machineLabel(hostname: string, remote: Pick<Remote, "host"> | null): string {
  const of = (name: string) => name.split(".")[0]?.toLowerCase() ?? "";
  if (remote && (isTailnetName(remote.host) || isFlyName(remote.host))) return of(remote.host) || of(hostname);
  return of(hostname) || "toyon";
}

/** a Fly app's public name: the one edge front toyon deploys, so a shell listing a machine at
 * such a name knows before hearing from it that the machine sleeps while nothing is connected */
export function isFlyName(host: string): boolean {
  return host.toLowerCase().endsWith(".fly.dev");
}

/** An origin a shell holding a token may be served from, or a machine a shell may list: an
 * origin proper (no path, query or fragment), over https, or over http where the name can only
 * mean that page's own machine. A token would travel to any other plain-http origin in the clear. */
export function isShellOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
}

/** A shell's address with the token that opens it. The page reads the token off the fragment,
 * which no request carries, so the link is a shell on that machine for whoever holds it. */
export const shellLink = (origin: string, token: string): string => `${origin}/#token=${token}`;

/** the shell's two origins on its own machine: the portless branded host, and the port the daemon
 * always binds */
export const shellOrigins = (port: number): readonly [string, string] => [
  "http://toyon.localhost",
  `http://toyon.localhost:${port}`,
];

/** the shell's address: the portless branded host when the daemon bound it, else the port */
export function shellUrl(token: string, branded: boolean, port: number): string {
  const [bare, withPort] = shellOrigins(port);
  return shellLink(branded ? bare : withPort, token);
}

/** where previews live under a public name, as a phrase for a line someone reads */
export function previewsLine(r: RemoteView): string {
  return addressedByPort(r.previews)
    ? `previews on ports ${PREVIEW_PORTS.from}-${PREVIEW_PORTS.to}`
    : `previews at ${r.previews}`;
}

/** A remote setting as it may be applied, or why not: the one judge for the file read at start,
 * a change made while running, and the CLI writing the file with no daemon up. The host comes
 * back lowercased, since a name is matched against what a browser sends. */
export function acceptRemote(view: RemoteView, policy: Pick<ManagedPolicy, "remote">): RemoteView | string {
  if (policy.remote === "off") return "remote access is turned off by your organization's policy";
  const host = view.host.toLowerCase();
  if (!isRemoteHost(host)) return `${view.host} is not a name a front can answer for`;
  if (policy.remote === "tailscale" && !isTailnetName(host)) {
    return "your organization's policy allows remote access over Tailscale only";
  }
  const why = checkPreviews(view.previews, host);
  return why ?? { host, previews: view.previews };
}

/** the query parameter a one-time preview grant rides in, for a preview on a machine the page was
 * not served from: `https://w3.box.ts.net/?toyon_grant=<code>` */
export const PREVIEW_GRANT_PARAM = "toyon_grant";

/** what `POST /preview-grant` answers: a code, and how long it can be spent. A duration rather than
 * a time, because the page that asked may not share the daemon's clock. */
export interface PreviewGrantMint {
  code: string;
  ms: number;
}

/** the preview ports a port-addressed front forwards, when TOYON_PROXY_PORTS does not say: each is
 * declared to the front up front, so they cannot be ephemeral */
export const PREVIEW_PORTS = { from: 10001, to: 10008 } as const;

/** The frame origin: where the editor pane's rendered html page is served from, apart from the
 * shell and the token, since the page's scripts run (the daemon's server/frames.ts). Under a public
 * name it is a label under the name when previews are routed by name, and the port before the
 * previews' when they have their own: one forwarded port more than the previews take. */
export const FRAME_PORT = 10000;
export const FRAME_LABEL = "frames";

/** the authority (`host`, or `host:port`) the frame origin answers for under a public name */
export function frameAuthority(r: RemoteView): string {
  return addressedByPort(r.previews) ? `${r.host}:${FRAME_PORT}` : `${FRAME_LABEL}.${r.host}`;
}

/** what `POST /frame` answers: the address a page is framed at, and how long the address lasts */
export interface FrameMint {
  url: string;
  ms: number;
}

/** what the shell asks to frame: a page in a worktree, a file granted from outside one, or text
 * nothing on disk holds (a commit's copy) */
export type FrameSource =
  | { kind: "worktree"; worktreeId: string; path: string }
  | { kind: "loose"; grantId: string }
  | { kind: "text"; text: string };

const DNS_NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** A host name that can only mean this machine: the loopback addresses (an IPv6 one as a URL's
 * hostname carries its brackets), `localhost`, and `*.localhost`, which browsers hardwire to
 * loopback and public DNS cannot serve (RFC 6761). The daemon admits these names without a public
 * name set, a page on one is open on the daemon's own machine, and a token over plain http is safe
 * only to one of them. */
export function isLoopbackHost(host: string): boolean {
  return (
    host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "localhost" || host.endsWith(".localhost")
  );
}

/** A name a TLS front on this machine can hold a certificate for: a dotted DNS name, lowercase, no
 * scheme or port. Not an IP (the last label is never all digits) and not a *.localhost name, which
 * the local guard already admits and which a remote device resolves to itself. */
export function isRemoteHost(name: string): boolean {
  return DNS_NAME.test(name) && !/\.\d+$/.test(name) && name !== "localhost" && !name.endsWith(".localhost");
}

/** previews routed by name under `host`, on the front's one port */
export const hostPreviews = (host: string) => `https://w{id}.${host}`;
/** previews on their own ports of `host` */
export const portPreviews = (host: string) => `https://${host}:{port}`;
/** whether the front forwards each preview port, so the ports have to be fixed up front */
export const addressedByPort = (previews: string) => previews.includes("{port}");

const PLACEHOLDER = /\{(id|port)\}/g;

/** Why a previews pattern cannot serve the public name `host`, or null when it can. A pattern whose
 * hosts sit on another site (Codespaces' `cs-{port}.app.github.dev`) is refused: one `Domain=`
 * cookie cannot reach them, and nothing yet hands each of them a grant of its own. */
export function checkPreviews(previews: string, host: string): string | null {
  const found = [...previews.matchAll(PLACEHOLDER)];
  if (found.length !== 1) return `${previews} needs exactly one of {id} or {port}`;
  if (!/^https:\/\/[^/?#@]+$/.test(previews)) return `${previews} must be an https origin, with nothing after the name`;
  if (previews.includes(":{id}")) return `${previews} puts {id} where the port goes`;
  let hostname: string;
  try {
    hostname = new URL(previewOrigin(previews, "0", 1)).hostname;
  } catch {
    return `${previews} is not an origin`;
  }
  if (hostname !== host && !hostname.endsWith(`.${host}`)) {
    return `previews at ${hostname} are not ${host} or under it, so the preview cookie cannot reach them`;
  }
  // the frame origin is a label under the name too, and a preview must never be read as it
  if (
    previews.includes("{id}") &&
    new URL(previewOrigin(previews, FRAME_LABEL, 1)).hostname === `${FRAME_LABEL}.${host}`
  ) {
    return `${previews} would put a preview at ${FRAME_LABEL}.${host}, which is where rendered pages live`;
  }
  return null;
}

/** where one worktree's preview lives */
export function previewOrigin(previews: string, worktreeId: string, port: number): string {
  return previews.replace("{id}", worktreeId).replace("{port}", String(port));
}

const matchers = new Map<string, RegExp>();

/** Which preview a request's Host names under the pattern: the worktree when previews are routed by
 * name, the port when they have their own, or null when it names none. */
export function matchPreview(previews: string, authority: string): { id: string } | { port: number } | null {
  let re = matchers.get(previews);
  if (!re) {
    const escaped = previews.slice("https://".length).replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    re = new RegExp(`^${escaped.replace("{id}", "([0-9a-z]+)").replace("{port}", "(\\d{1,5})")}$`);
    matchers.set(previews, re);
  }
  const m = authority.match(re)?.[1];
  if (m === undefined) return null;
  return previews.includes("{id}") ? { id: m } : { port: Number(m) };
}

/** `remote.json` as written; null for a file that does not parse, or names no valid host or no
 * previews that host can serve. A file without `previews` routes them by name, the shape
 * `toyon remote <name>` writes. */
export function parseRemote(text: string): RemoteView | null {
  try {
    const v = JSON.parse(text) as { host?: unknown; previews?: unknown };
    if (typeof v?.host !== "string" || !isRemoteHost(v.host)) return null;
    const previews = v.previews ?? hostPreviews(v.host);
    if (typeof previews !== "string" || checkPreviews(previews, v.host) !== null) return null;
    return { host: v.host, previews };
  } catch {
    return null; // a hand-edited file that is not JSON reads as off; both callers say so
  }
}

/** the /ws close code for a wrong token. The upgrade is accepted and then closed with this, because
 * a browser hides an HTTP 401 on a websocket behind a generic 1006, so the shell could not tell a
 * bad token from a daemon that is down. 4000-4999 is the range the RFC leaves to applications. */
export const WS_CLOSE_UNAUTHORIZED = 4401;

/** why the shell could not reach the daemon, decided from the close code and a /health probe */
export type ConnectFailure = "unauthorized" | "blocked" | "down";

/** `toyon send` from a terminal: the message the composer would send, from the row the
 * terminal's directory is (POST /send). What the CLI posts and what the daemon answers. */
export interface SendRequest {
  /** the terminal's directory */
  path: string;
  text: string;
  /** who was at the keyboard, when the terminal's environment named an agent */
  by?: string;
  /** move main's uncommitted changes into the worktree started for it */
  carry?: boolean;
}

export interface SendReply {
  /** `worktree`: a row started or taken over with the message as its first; `sent`: into the
   * chat of a row Toyon already ran */
  kind: "worktree" | "sent";
  worktreeId: string;
  title: string;
  /** whether a shell up now selected the row; the terminal opens one otherwise */
  delivered: boolean;
  /** main's uncommitted files left where they were, when a worktree was started without carry */
  stayed?: number;
  /** the message reached the row, but something beside it did not go as asked: a carry that
   * stayed on main; said in the terminal after the row's line */
  notice?: string;
}

/** who may be named as at the keyboard: a short label, never prose */
export const SENT_BY_MAX_CHARS = 64;
