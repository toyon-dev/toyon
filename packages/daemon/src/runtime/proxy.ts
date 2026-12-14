// Per-worktree reverse proxy: the preview iframe points here.
// - forwards HTTP to the worktree's preview proc
// - bridges WebSocket upgrades both ways (Vite HMR, app sockets)
// - injects the bridge script into text/html responses
// - serves the bridge script itself at /__toyon/bridge.js, the renderer it loads to draw the
//   page's picture at /__toyon/shot.js, and the images that picture needs from other sites at
//   /__toyon/image
//
// The handler does all of that and owns no listener. Each worktree's own port wraps it
// (`startProxy`), and in remote mode the daemon's listener routes `w<id>.<remote host>` to the same
// handler, so a TLS front forwards one port and holds one wildcard certificate. A front with no
// wildcard certificate forwards a few ports instead, and a worktree holding one has a second
// listener there on the same handler (`listenPreview`).

import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from "node:zlib";
import type { Remote } from "@toyon/shared";
import type { ServerWebSocket } from "bun";
import { door, type PreviewGate, passPreview, setsGrant } from "../core/remote.ts";

export interface PreviewData {
  upstream: WebSocket;
  /** what the upstream said between its own open and the browser's: nothing can receive it yet */
  pending: (string | Uint8Array)[];
}

/** the browser's end of a bridged socket, from whichever listener accepted it */
type BrowserSocket = Pick<ServerWebSocket<unknown>, "send" | "close">;

export interface PreviewHandler {
  /** answers the request, or hands `upgrade` the upstream it dialled and resolves undefined */
  fetch: (req: Request, upgrade: (data: PreviewData) => boolean) => Promise<Response | undefined>;
  open: (ws: BrowserSocket, data: PreviewData) => void;
  message: (data: PreviewData, message: string | Buffer) => void;
  close: (data: PreviewData) => void;
}

/** long enough for any dev server that already answers on its port, short enough that a socket
 * which accepts TCP and then says nothing fails the handshake instead of hanging the request */
const DIAL_TIMEOUT_MS = 5_000;

const frame = (ev: MessageEvent): string | Uint8Array =>
  typeof ev.data === "string" ? ev.data : new Uint8Array(ev.data as ArrayBuffer);

export interface WorktreeProxy {
  port: number;
  /** the listener-free half, for the daemon's own listener to route a remote preview name to */
  handler: PreviewHandler;
  stop: () => void;
  setTarget: (port: number | null) => void;
}

export interface ProxyTarget {
  port: number;
  host: string;
}

export interface PreviewOpts {
  bridgeScript: () => string;
  /** the renderer the bridge loads to draw the page's own picture, or null where there is none */
  shotScript?: () => string | null;
  /** returns current upstream for the preview proc, or null if not ready */
  getTarget: () => ProxyTarget | null;
  /** an http request came in: a page load, a fetch from the app, a curl. Never a websocket
   * upgrade or Vite's reconnect ping, which a dead page's client sends on its own and which must
   * not count as someone using the preview. */
  onRequest?: () => void;
  /** with no target for a plain request, wait for one before answering with the placeholder: a
   * worktree waking up answers the page that woke it rather than making it refresh into the app */
  ready?: () => Promise<ProxyTarget | null>;
}

/** The most of a body the proxy holds whole so as to send it with its length. Past this it goes
 * on as a stream, with none. */
const WHOLE_MAX_BYTES = 128 * 1024 * 1024;

/** The encodings the proxy can undo itself. It has to for a page, which it adds the bridge to;
 * everything else it carries as the app sent it. */
const DECODERS: Record<string, (bytes: Uint8Array) => Uint8Array> = {
  gzip: gunzipSync,
  "x-gzip": gunzipSync,
  deflate: inflateSync,
  br: brotliDecompressSync,
  zstd: zstdDecompressSync,
};

/** What to ask the app for: the encodings the browser offered, less any the proxy could not undo
 * on a page. Null when the browser offered none, and the app is then asked for none. */
export function offered(accept: string | null): string | null {
  const kept = (accept ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => {
      const name = part.split(";")[0]?.trim().toLowerCase() ?? "";
      return name === "identity" || name in DECODERS;
    });
  return kept.length > 0 ? kept.join(", ") : null;
}

/** A body with its encodings undone, last applied first; null when one of them is not the
 * proxy's to undo or the bytes are not what the header says. */
function decoded(bytes: Uint8Array, encoding: string | null): Uint8Array | null {
  let out = bytes;
  const names = (encoding ?? "").split(",").map((n) => n.trim().toLowerCase());
  for (const name of names.reverse()) {
    if (name === "" || name === "identity") continue;
    const undo = DECODERS[name];
    if (!undo) return null;
    try {
      out = undo(out);
    } catch {
      return null;
    }
  }
  return out;
}

/** The address the browser asked, for the app (RFC 7239). The Host the app receives is its own
 * port, so that a dev server which checks it sees a name it knows; an app that writes addresses
 * into what it serves (a manifest, an absolute redirect) reads this to name the one that
 * reaches it. The scheme is the front's word where there is a front. */
function forwarded(req: Request, url: URL): string {
  const host = (req.headers.get("host") ?? url.host).replace(/["\\]/g, "");
  const proto = req.headers.get("x-forwarded-proto") === "https" ? "https" : url.protocol.replace(":", "");
  return `host="${host}";proto=${proto}`;
}

/** Vite's client polls the server this way while its HMR socket is down */
const VITE_PING = "text/x-vite-ping";

/** Chrome puts frames of one site in one renderer process, and a site is scheme plus registrable
 * domain with the port ignored: `w<id>.toyon.localhost:<port>` is the shell's own site, on purpose,
 * so cookie login works inside the iframe. The one process is the cost. A preview that runs out
 * of memory or crashes takes the shell down with it, and every other preview too. This header asks
 * for an origin-keyed agent cluster, which Chrome takes as the hint to give the origin its own
 * process; the origin is still same-site, so its cookies still count as first-party. Chrome keys
 * an origin once per browsing context group, by the first document it loads from it, so the
 * placeholder has to carry the header as well as the app's pages: a placeholder without it would
 * pin the app that follows into the shared process. */
const ORIGIN_KEYED = "origin-agent-cluster";

function placeholder(status: number): Response {
  return new Response(waitingPage(), {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "retry-after": "2", [ORIGIN_KEYED]: "?1" },
  });
}

export function previewHandler(opts: PreviewOpts): PreviewHandler {
  const hostPart = (t: ProxyTarget) => (t.host.includes(":") ? `[${t.host}]` : t.host);

  return {
    async fetch(req, upgrade) {
      const url = new URL(req.url);

      if (url.pathname === "/__toyon/bridge.js") {
        return new Response(opts.bridgeScript(), {
          headers: { "content-type": "text/javascript", "cache-control": "no-store" },
        });
      }

      if (url.pathname === "/__toyon/shot.js") {
        const script = opts.shotScript?.() ?? null;
        if (script === null) return new Response("not built", { status: 404 });
        return new Response(script, {
          headers: { "content-type": "text/javascript", "cache-control": "no-store" },
        });
      }
      if (url.pathname === "/__toyon/image") return fetchImage(req, url);

      const isUpgrade = req.headers.get("upgrade")?.toLowerCase() === "websocket";
      const machine = isUpgrade || req.headers.get("accept") === VITE_PING;
      if (!machine) opts.onRequest?.();
      let target = opts.getTarget();
      if (target == null && !machine && opts.ready) target = await opts.ready();

      if (target == null) return placeholder(503);

      // WebSocket upgrade: dial the upstream first, and only then accept the browser's handshake.
      // Accepting first turns a socket the app refuses (an auth check on connect, a path it does
      // not serve) into an open that closes immediately. Every reconnecting client reads an open
      // as success and resets its backoff, so it retries in a hot loop instead of standing off,
      // and anything it sent in that window is dropped here with nothing to report it. A refusal
      // has to reach the browser as a refusal.
      if (isUpgrade) {
        const proto = req.headers.get("sec-websocket-protocol") ?? undefined;
        const upstreamUrl = `ws://${hostPart(target)}:${target.port}${url.pathname}${url.search}`;
        const pending: (string | Uint8Array)[] = [];
        const upstream = await dial(upstreamUrl, proto, pending);
        if (!upstream) return new Response("the preview's websocket upstream refused it", { status: 502 });
        if (upgrade({ upstream, pending })) return undefined;
        upstream.close();
        return new Response("upgrade failed", { status: 400 });
      }

      const upstreamUrl = `http://${hostPart(target)}:${target.port}${url.pathname}${url.search}`;
      const headers = new Headers(req.headers);
      headers.set("host", `localhost:${target.port}`);
      // a front that already says where the request came from knows better than this hop does
      if (!headers.has("forwarded")) headers.set("forwarded", forwarded(req, url));
      // The app is asked for what the browser offered and its answer is not decoded here, so a
      // file it serves compressed reaches the browser as it was sent, encoding and length with
      // it: a build shipped pre-compressed stays small, and a loader can count its bytes.
      const accept = offered(req.headers.get("accept-encoding"));
      if (accept) headers.set("accept-encoding", accept);
      else headers.delete("accept-encoding");
      let res: Response;
      try {
        res = await fetch(upstreamUrl, {
          method: req.method,
          headers,
          body: req.body,
          redirect: "manual",
          decompress: false,
        });
      } catch {
        return placeholder(502);
      }

      const html = (res.headers.get("content-type") ?? "").includes("text/html");
      const cookies = res.headers.getSetCookie();
      const grantSet = cookies.some(setsGrant);
      const h = new Headers(res.headers);
      // on every answer, not only HTML: whatever the frame navigates to is a document to Chrome
      h.set(ORIGIN_KEYED, "?1");
      if (grantSet) {
        h.delete("set-cookie");
        for (const c of cookies) if (!setsGrant(c)) h.append("set-cookie", c);
      }
      if (!html) {
        // A body of a known size is read whole and sent as that many bytes, so its length goes
        // out with it; handed on as a stream it leaves chunked, with none for a loader to count
        // against. One with no length is a stream by nature (events, a file still being made)
        // and stays one.
        const size = Number(res.headers.get("content-length") ?? Number.NaN);
        const whole = req.method !== "HEAD" && res.body !== null && size > 0 && size <= WHOLE_MAX_BYTES;
        const body = whole ? await res.arrayBuffer() : res.body;
        return new Response(body, { status: res.status, statusText: res.statusText, headers: h });
      }
      // A page is the one body the proxy changes, so it is the one it has to read. An encoding
      // the app used unasked and the proxy cannot undo leaves the page as sent, without the
      // bridge: a page that loads beats one that does not.
      const sent = new Uint8Array(await res.arrayBuffer());
      const page = decoded(sent, res.headers.get("content-encoding"));
      if (page === null) return new Response(sent, { status: res.status, headers: h });
      // the header names the encoding of a body that no longer has one, and a browser told to
      // gunzip plain text drops the resource
      h.delete("content-length");
      h.delete("content-encoding");
      return new Response(injectBridge(new TextDecoder().decode(page)), { status: res.status, headers: h });
    },

    open(ws, data) {
      const { upstream, pending } = data;
      // it was open when we accepted the handshake; it can still have gone away since
      if (upstream.readyState !== WebSocket.OPEN) {
        ws.close(1011, "upstream closed");
        return;
      }
      for (const m of pending) ws.send(m);
      data.pending = [];
      upstream.onmessage = (ev) => ws.send(frame(ev));
      upstream.onclose = (ev) => {
        try {
          ws.close(ev.code, ev.reason);
        } catch {
          // already closed by the client
        }
      };
      upstream.onerror = () => {
        try {
          ws.close(1011, "upstream error");
        } catch {
          // already closed by the client
        }
      };
    },

    message(data, message) {
      // no queue: the upstream was open before this socket existed, so the only miss is a frame
      // racing the upstream's close, and the close reaches the client right behind it
      if (data.upstream.readyState === WebSocket.OPEN) data.upstream.send(message);
    },

    close(data) {
      try {
        data.upstream.close();
      } catch {
        // already closed from the other side
      }
    },
  };
}

/** where a preview listener binds and what it admits */
export interface ListenOpts {
  port: number;
  /** loopback, or every interface behind an edge where each preview port is a public TLS port */
  hostname: string;
  /** the public name, whose front may forward this port (core/remote.ts), as it stands at each
   * request: the name can be turned on while this listener runs */
  remote: () => Remote | null;
  /** what a preview reached through the public name is checked against; null with no public name,
   * when the door never answers "preview" */
  gate: () => PreviewGate | null;
}

/** one port a worktree's preview answers on */
export interface PreviewListener {
  port: number;
  stop: () => void;
}

/** A listener in front of a preview handler. A worktree has one on its own port, and a second on
 * a port the front forwards while it holds one: both reach the one handler, so the page is the
 * same page at either address. */
export function listenPreview(handler: PreviewHandler, opts: ListenOpts): PreviewListener {
  const server = Bun.serve<PreviewData, string>({
    port: opts.port,
    hostname: opts.hostname,
    fetch: async (req, srv) => {
      // the same door as the daemon's own listener: a front that addresses previews by port
      // forwards this one, and it gets the same Host, https and grant rules
      const d = door(req, srv.requestIP(req)?.address ?? "", opts.remote(), "preview");
      if (d.kind === "refused") return d.response;
      let admitted = req;
      if (d.kind === "preview") {
        const gate = opts.gate();
        if (!gate) return new Response("forbidden", { status: 403 });
        const pass = passPreview(req, gate);
        if (!pass.ok) return pass.response;
        admitted = pass.req;
      }
      // the upgrade stays on the original request, which is the one Bun can hand a socket to
      return (await handler.fetch(admitted, (data) => srv.upgrade(req, { data }))) as Response;
    },
    websocket: {
      open: (ws) => handler.open(ws, ws.data),
      message: (ws, message) => handler.message(ws.data, message),
      close: (ws) => handler.close(ws.data),
    },
  });
  return { port: opts.port, stop: () => server.stop(true) };
}

export function startProxy(
  opts: PreviewOpts &
    ListenOpts & {
      /** message from the injected bridge script (element picker etc.) */
      onBridgeMessage?: (msg: unknown) => void;
    },
): WorktreeProxy {
  const handler = previewHandler(opts);
  const listener = listenPreview(handler, opts);
  return {
    port: opts.port,
    handler,
    stop: listener.stop,
    setTarget: () => {},
  };
}

/** Open the upstream socket, buffering whatever it says before the browser is attached (Vite's
 * HMR server greets on connect). Null when it refuses, closes, or never answers: the caller
 * fails the browser's handshake rather than accepting one it cannot honour. */
async function dial(
  url: string,
  protocol: string | undefined,
  pending: (string | Uint8Array)[],
): Promise<WebSocket | null> {
  const up = new WebSocket(url, protocol ? [protocol] : []);
  up.binaryType = "arraybuffer";
  up.onmessage = (ev) => pending.push(frame(ev));
  const opened = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), DIAL_TIMEOUT_MS);
    const settle = (v: boolean) => {
      clearTimeout(timer);
      resolve(v);
    };
    up.onopen = () => settle(true);
    up.onerror = () => settle(false);
    up.onclose = () => settle(false);
  });
  if (opened) return up;
  try {
    up.close();
  } catch {
    // refused before there was anything to close
  }
  return null;
}

/** the largest image the proxy carries for a picture, and how long it waits for one */
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_WAIT_MS = 10_000;

/**
 * An image another site serves, fetched here for the page's picture of itself (bridge/src/shot.ts).
 * A page cannot read an image served without CORS, and the renderer has to inline every image it
 * draws.
 *
 * This is a fetch made from where the daemon stands on a page's say-so, and the page is not
 * trusted, so it carries only what a picture needs. The page itself has to be the one asking: the
 * browser says so in a header no script can set, which leaves out another site pointing an image
 * tag here. Nothing of the asker's rides along, cookies least of all. And there is an answer only
 * when what comes back calls itself an image and is the size of one. A loopback address is not
 * refused: an app's uploads on another local port are the common case in development.
 */
async function fetchImage(req: Request, url: URL): Promise<Response> {
  const refuse = (status: number, why: string) => new Response(why, { status });
  if (req.method !== "GET" || req.headers.get("sec-fetch-site") !== "same-origin") return refuse(403, "refused");
  let target: URL;
  try {
    target = new URL(url.searchParams.get("u") ?? "");
  } catch {
    return refuse(400, "not a url");
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return refuse(400, "not a url");
  try {
    const res = await fetch(target, { headers: { accept: "image/*" }, signal: AbortSignal.timeout(IMAGE_WAIT_MS) });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.toLowerCase().startsWith("image/")) return refuse(415, "not an image");
    if (Number(res.headers.get("content-length") ?? 0) > IMAGE_MAX_BYTES) return refuse(413, "too large");
    // read under the cap whatever length was claimed
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = res.body?.getReader();
    for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
      size += next.value.byteLength;
      if (size > IMAGE_MAX_BYTES) {
        await reader?.cancel();
        return refuse(413, "too large");
      }
      parts.push(next.value);
    }
    return new Response(new Blob(parts as BlobPart[]), {
      headers: {
        "content-type": type,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        // an SVG opened as a page of its own runs nothing here
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  } catch {
    return refuse(502, "could not fetch");
  }
}

function injectBridge(html: string): string {
  // served with cache-control: no-store, so every page load gets the current bridge
  const tag = `<script src="/__toyon/bridge.js"></script>`;
  if (html.includes("</head>")) return html.replace("</head>", `${tag}</head>`);
  if (html.includes("<body")) return html.replace(/<body([^>]*)>/, `<body$1>${tag}`);
  return html + tag;
}

// painted with the selected shell theme so the placeholder doesn't flash a foreign color
let waitingColors = { bg: "#32302d", fg: "#9e927e" };
export function setWaitingColors(c: { bg: string; fg: string }) {
  waitingColors = c;
}

function waitingPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="2"><style>
  body{background:${waitingColors.bg};color:${waitingColors.fg};font:14px/1.6 ui-monospace,monospace;display:grid;place-items:center;height:100vh;margin:0}
  </style></head><body><div>starting dev server…</div></body></html>`;
}
