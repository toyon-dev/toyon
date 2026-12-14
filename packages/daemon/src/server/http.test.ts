import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGE_MAX_BYTES, KNOCK_MAX, type Knock } from "@toyon/shared";
import type { Server } from "bun";
import { AttachmentStore } from "../agent/attachments.ts";
import { UploadStore } from "../agent/uploads.ts";
import { UserError } from "../core/errors.ts";
import { GrantCodes } from "../core/grants.ts";
import { Knocks } from "../core/knocks.ts";
import { previewGrant } from "../core/remote.ts";
import type { RepoRegistry } from "../repos/registry.ts";
import type { PreviewHandler } from "../runtime/proxy.ts";
import { createFetch, type HttpOpts, type WsData } from "./http.ts";
import { type PairingDeps, pairingRoutes } from "./pairing.ts";

// The daemon's front door in local mode: loopback peers and loopback Host headers only (DNS
// rebinding), the token on /ws and /register, and /register mapping user mistakes to 400.

/** how long each request was given to answer, where a route asked for more than the default */
const waits: number[] = [];
function srv(ip = "127.0.0.1", upgrade = () => true) {
  return {
    requestIP: () => ({ address: ip }),
    upgrade,
    timeout: (_req: Request, seconds: number) => waits.push(seconds),
  } as unknown as Server<WsData>;
}
const repos = {
  register: async (path: string) => {
    if (path === "/bad") throw new UserError("not a git repo");
    if (path === "/boom") throw new Error("disk on fire");
    return { id: "r1" };
  },
} as unknown as RepoRegistry;
const attachmentsDir = mkdtempSync(join(tmpdir(), "toyon-http-"));
const uploads = new UploadStore(join(attachmentsDir, "uploads"));
const attachments = new AttachmentStore(attachmentsDir, uploads);
/** a png's first bytes, uploaded: what an image chip names */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const shot = async (name = "shot.png") => ({
  kind: "image" as const,
  name,
  mimeType: "image/png" as const,
  upload: (await uploads.put("image", "image/png", [PNG])).upload,
  bytes: 4,
  width: 2,
  height: 2,
});
afterAll(() => rmSync(attachmentsDir, { recursive: true, force: true }));
const learnedOrigins: (string | null)[] = [];
/** what `/send` passed on, as the route shaped it */
const sends: unknown[] = [];
/** what the daemon answers a restart with: a refusal, or null having taken it */
let restartRefusal: string | null = null;
let restartsAsked = 0;
/** whether the last restart asked was one that does not wait */
let restartNow = false;
let restartWaiting: string[] | null = null;
/** the login session as the daemon last read it, and as a fresh read would find it */
let sessionGone = false;
let sessionGoneNow = false;
let changelogText: string | null = "# Changelog\n\n## 0.2.0 (2026-01-02)\n\n### New\n- a thing\n";
/** the frame routes as the daemon wires them: one ticket for any page, framed at a fixed origin
 * by how the shell came in; `x.bin` is what the tickets refuse */
const framed: unknown[] = [];
const frames: HttpOpts["frames"] = {
  mint: async (source) => {
    framed.push(source);
    if (source.kind === "worktree" && source.path === "x.bin") throw new UserError("only an html page is rendered");
    return { code: "c".repeat(22), page: source.kind === "text" ? "page.html" : "docs/a b.html", ms: 1000 };
  },
  handler: { fetch: async (_req, origin) => new Response(`frame at ${origin}`) },
  origin: (kind) => (kind === "local" ? "http://127.0.0.1:5555" : "https://frames.toyon.example.com"),
  reason: () => "no frame origin is up",
};
const opts: HttpOpts = {
  token: "secret",
  shellDist: "/nonexistent",
  version: "0",
  repos,
  attachments,
  archivedAttachment: () => null,
  worktreeFile: async (id, path) =>
    id === "wt1" && path === "public/a b.png"
      ? join(attachmentsDir, "wt1", "1.png")
      : id === "wt1" && path === "media/ask.mp4"
        ? join(attachmentsDir, "wt1", "ask.mp4")
        : null,
  looseFile: (id) => (id === "g1" ? join(attachmentsDir, "wt1", "1.png") : null),
  branded: () => false,
  metrics: () => ({ lag: 0 }),
  session: {
    gone: () => sessionGone,
    fresh: async () => {
      sessionGone = sessionGoneNow;
      return sessionGone;
    },
  },
  noteShellOrigin: (o) => learnedOrigins.push(o),
  remote: () => null,
  managed: { source: null, hash: null },
  preview: () => null,
  frames,
  bootstrap: async () => ({ t: "hello", repos: [{ id: "r1" }] }),
  manifestGround: () => "#222222",
  offline: () => ({ install: "none", port: 4141 }),
  open: async (path) => {
    if (path === "/bad.bin") throw new UserError("bad.bin is not a text file");
    if (path === "/boom") throw new Error("disk on fire");
    return {
      kind: "loose",
      id: "g1",
      name: "notes.md",
      path,
      text: "# hi",
      binary: false,
      tooLarge: false,
      version: "v1",
      delivered: path === "/shown.md",
    };
  },
  clone: async (url, parent) => {
    if (url === "nope") throw new UserError("nope is not a git URL");
    return { delivered: parent === "/shown" };
  },
  send: async (req) => {
    if (req.path === "/nowhere") throw new UserError("/nowhere is not inside a git repository");
    sends.push(req);
    return { kind: "worktree", worktreeId: "w9", title: "Fix the thing", delivered: req.path === "/shown" };
  },
  restart: async (now) => {
    restartsAsked++;
    restartNow = now;
    return restartRefusal;
  },
  restartWait: () => ({ waiting: restartWaiting, asking: ["pick a colour"] }),
  grants: new GrantCodes(),
  tailscale: () => ({ state: "ready", name: "mac.tail1234.ts.net", line: "" }),
  origins: { isLoopback: (o) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(o) },
  pairing: (req, url, d) => pairing({})(req, url, d),
  trusted: () => trustedOrigins,
  mcp: async (_req, worktreeId) => {
    mcpHits.push(worktreeId);
    return new Response("mcp", { status: 200 });
  },
  changelog: async () => changelogText,
};
/** the worktree ids the MCP route handed on */
const mcpHits: string[] = [];
/** what the remote switch was asked, in order */
const switched: string[] = [];
/** the machines handed over */
const handed: { origin: string; token: string }[] = [];
/** a hub that hears nothing */
const quiet = { emit: () => {} };
/** the pairing routes over the fixture's services, any of them replaced */
function pairing(over: Partial<PairingDeps>) {
  const remote = over.remote ?? (() => null);
  return pairingRoutes({
    token: "secret",
    authed: (req) => req.headers.get("authorization") === "Bearer secret",
    remote,
    grantCookie: (r) => `toyon_preview=${previewGrant("secret")}; Domain=${r.host}`,
    origins: {
      isOwn: (o) => o === "http://localhost:4141" || o === `https://${remote()?.host}`,
      isLoopback: (o) => /^http:\/\/((w\d+\.toyon\.)?localhost|127\.0\.0\.1)(:\d+)?$/.test(o),
      // wt1's preview port, and every name under the shell's
      isPreview: (o) => o === "http://127.0.0.1:5173" || /^http:\/\/w\d+\.toyon\.localhost/.test(o),
    },
    knocks: new Knocks(quiet),
    onLetIn: () => {},
    tailnet: {
      view: async () => ({
        here: true,
        devices: [
          {
            name: "work",
            host: "work.tail1234.ts.net",
            kind: "machine" as const,
            reached: true,
            toyon: { machine: "work", answering: true },
          },
        ],
      }),
      // the Toyons elsewhere: the home desk and a second daemon on this box
      isToyon: async (origin) => origin === "https://home.tail1234.ts.net" || origin === "http://localhost:4242",
      up: async () => null,
      login: async () => ({ url: "https://login.tailscale.com/a/abc" }),
    },
    remoteSwitch: {
      turnOn: async () => {
        switched.push("on");
        return { host: "mac.tail1234.ts.net", previews: "https://mac.tail1234.ts.net:{port}", front: "local" };
      },
      use: (view) => {
        switched.push(`use ${view.host}`);
        return { ...view, front: "local" };
      },
      turnOff: async () => {
        switched.push("off");
      },
    },
    addMachine: (origin, token) => {
      if (!origin.startsWith("https://") || new URL(origin).origin !== origin)
        throw new UserError("not an https origin");
      handed.push({ origin, token });
    },
    ...over,
  });
}
/** a fetch over the fixture with the public name `host`, and its pairing routes over the same */
function withRemote(host: string | null, over: Partial<PairingDeps> = {}, http: Partial<HttpOpts> = {}) {
  const remote = () => (host ? { host, previews: `https://w{id}.${host}`, front: "local" as const } : null);
  return createFetch({ ...opts, remote, pairing: pairing({ remote, ...over }), ...http });
}
/** the shell origins on other machines the daemon has come to trust; tests push onto it */
const trustedOrigins: string[] = [];
const fetch = createFetch(opts);
const req = (path: string, init: RequestInit & { host?: string } = {}) =>
  new Request(`http://${init.host ?? "localhost"}${path}`, {
    ...init,
    headers: { host: init.host ?? "localhost", ...(init.headers as Record<string, string>) },
  });

/** a hello the size of a machine with rows: what gzip is for */
const bigHello = {
  t: "hello",
  rows: Array.from({ length: 80 }, (_, i) => ({ id: `wt-${i}`, title: `Worktree ${i}`, branch: `toyon/branch-${i}` })),
};
/** a body Bun's own decoding has not touched: `Response.json()` in a test reads the raw bytes */
const gunzipped = async (r: Response | undefined) =>
  JSON.parse(Buffer.from(Bun.gunzipSync(new Uint8Array(await r!.arrayBuffer()))).toString());

describe("bootstrap", () => {
  test("the hello frame, for the token, never cached", async () => {
    const r = await fetch(req("/bootstrap?token=secret"), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("cache-control")).toContain("no-store");
    expect(r?.headers.get("content-type")).toBe("application/json;charset=utf-8");
    expect(await r?.json()).toEqual({ t: "hello", repos: [{ id: "r1" }] });
  });
  test("refused without the token", async () => {
    expect((await fetch(req("/bootstrap"), srv()))?.status).toBe(401);
    expect((await fetch(req("/bootstrap?token=wrong"), srv()))?.status).toBe(401);
  });
  test("the hello goes out gzipped when the page takes it, still never cached, the cookie kept", async () => {
    const f = withRemote("mac.tail1234.ts.net", {}, { bootstrap: async () => bigHello });
    const r = await f(
      req("/bootstrap?token=secret", {
        host: "mac.tail1234.ts.net",
        headers: { "x-forwarded-proto": "https", "accept-encoding": "gzip, deflate, br" },
      }),
      srv(),
    );
    expect(r?.status).toBe(200);
    expect(r?.headers.get("content-encoding")).toBe("gzip");
    expect(r?.headers.get("vary")).toBe("accept-encoding");
    expect(r?.headers.get("cache-control")).toBe("no-store");
    expect(r?.headers.get("content-type")).toBe("application/json;charset=utf-8");
    expect(r?.headers.get("set-cookie")).toContain("toyon_preview=");
    expect(await gunzipped(r)).toEqual(bigHello);
  });
  test("a small hello, or one not asked for gzipped, goes out as it is", async () => {
    const small = await fetch(req("/bootstrap?token=secret", { headers: { "accept-encoding": "gzip" } }), srv());
    expect(small?.headers.get("content-encoding")).toBeNull();
    expect(await small?.json()).toEqual({ t: "hello", repos: [{ id: "r1" }] });
    const f = createFetch({ ...opts, bootstrap: async () => bigHello });
    const raw = await f(req("/bootstrap?token=secret"), srv());
    expect(raw?.headers.get("content-encoding")).toBeNull();
    expect(await raw?.json()).toEqual(bigHello);
  });
});

describe("static shell", () => {
  // a built dist: the page, a hashed asset with both siblings, one with none
  const dist = mkdtempSync(join(tmpdir(), "toyon-dist-"));
  mkdirSync(join(dist, "assets"));
  const html = `<!doctype html><html><head><title>Toyon</title><!-- ${"padding ".repeat(200)} --></head></html>`;
  writeFileSync(join(dist, "index.html"), html);
  writeFileSync(join(dist, "assets", "index-abc123.js"), "export default 1;");
  writeFileSync(join(dist, "assets", "index-abc123.js.br"), "br-bytes");
  writeFileSync(join(dist, "assets", "index-abc123.js.gz"), "gz-bytes");
  writeFileSync(join(dist, "assets", "plain-def456.js"), "export default 2;");
  afterAll(() => rmSync(dist, { recursive: true, force: true }));
  const f = createFetch({ ...opts, shellDist: dist });
  const get = (path: string, accept?: string) =>
    f(req(path, { headers: accept ? { "accept-encoding": accept } : {} }), srv());

  test("a hashed asset goes out brotli when the browser takes it, as the type of the file it stands for", async () => {
    const r = await get("/assets/index-abc123.js", "gzip, deflate, br");
    expect(r?.status).toBe(200);
    expect(r?.headers.get("content-encoding")).toBe("br");
    expect(r?.headers.get("content-type")).toContain("javascript");
    expect(r?.headers.get("vary")).toBe("accept-encoding");
    expect(r?.headers.get("cache-control")).toContain("immutable");
    expect(await r?.text()).toBe("br-bytes");
  });
  test("gzip when brotli is not offered, as over plain http", async () => {
    const r = await get("/assets/index-abc123.js", "gzip, deflate");
    expect(r?.headers.get("content-encoding")).toBe("gzip");
    expect(await r?.text()).toBe("gz-bytes");
  });
  test("the file itself when nothing is offered, or no sibling was built; vary says so either way", async () => {
    const r = await get("/assets/index-abc123.js");
    expect(r?.headers.get("content-encoding")).toBeNull();
    expect(r?.headers.get("vary")).toBe("accept-encoding");
    expect(await r?.text()).toBe("export default 1;");
    const plain = await get("/assets/plain-def456.js", "gzip, deflate, br");
    expect(plain?.headers.get("content-encoding")).toBeNull();
    expect(plain?.headers.get("cache-control")).toContain("immutable");
    expect(await plain?.text()).toBe("export default 2;");
  });
  test("a hashed asset that is gone is 404, never the page", async () => {
    expect((await get("/assets/old-000000.js", "br"))?.status).toBe(404);
  });
  test("the page goes out gzipped when taken, as the page for any route, and is still never stored", async () => {
    for (const path of ["/", "/some/deep/route"]) {
      const r = await get(path, "gzip, deflate, br");
      expect(r?.status).toBe(200);
      expect(r?.headers.get("content-encoding")).toBe("gzip");
      expect(r?.headers.get("content-type")).toBe("text/html;charset=utf-8");
      expect(r?.headers.get("cache-control")).toBe("no-store");
      expect(Buffer.from(Bun.gunzipSync(new Uint8Array(await r!.arrayBuffer()))).toString()).toBe(html);
    }
    const raw = await get("/");
    expect(raw?.headers.get("content-encoding")).toBeNull();
    expect(await raw?.text()).toBe(html);
  });
});

describe("knock", () => {
  const name = "toyon.example.com";
  /** the Origin each let-in came from */
  const letInFrom: (string | null)[] = [];
  const remote = withRemote(name, { onLetIn: (origin) => letInFrom.push(origin) });
  const https = { "x-forwarded-proto": "https" };
  const knock = (headers: Record<string, string> = https, host = name) =>
    remote(req("/knock", { method: "POST", host, headers }), srv());
  const poll = (id: string, headers: Record<string, string> = https, host = name) =>
    remote(req(`/knock/${id}`, { host, headers }), srv());
  const answer = (id: string, letIn: boolean, auth = "Bearer secret") =>
    remote(
      req(`/knock/${id}/answer`, {
        method: "POST",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ letIn }),
      }),
      srv(),
    );
  const waiting = async (): Promise<Knock[]> => {
    const r = await remote(req("/knocks", { headers: { authorization: "Bearer secret" } }), srv());
    return (await r!.json()) as Knock[];
  };

  test("the tailnet is asked of Tailscale behind the token, whatever the name", async () => {
    const view = { here: true, devices: [] };
    const at = (host: string) =>
      withRemote(host, {
        tailnet: {
          view: async () => view,
          isToyon: async () => false,
          up: async () => null,
          login: async () => ({ why: "no" }),
        },
      });
    const ask = (f: ReturnType<typeof createFetch>, auth = "Bearer secret") =>
      f(req("/tailnet", { headers: { authorization: auth } }), srv());
    expect(await (await ask(at("mac.tail1234.ts.net")))?.json()).toEqual(view);
    expect(await (await ask(at(name)))?.json()).toEqual(view);
    expect((await ask(at("mac.tail1234.ts.net"), "Bearer wrong"))?.status).toBe(401);
  });

  test("a device knocks, the token holder lets it in, and the token comes once with the grant", async () => {
    const r = await knock();
    expect(r?.status).toBe(200);
    expect(r?.headers.get("cache-control")).toContain("no-store");
    const { id, word } = (await r!.json()) as { id: string; word: string };
    expect(word).toMatch(/^[a-z]+ [a-z]+$/);
    expect(await (await poll(id))?.json()).toEqual({ state: "waiting" });
    expect(await waiting()).toEqual([{ id, word, from: null }]);
    expect((await remote(req("/knocks", { headers: { authorization: "Bearer wrong" } }), srv()))?.status).toBe(401);

    expect((await answer(id, true, "Bearer wrong"))?.status).toBe(401);
    expect(letInFrom).toEqual([]);
    expect((await answer(id, true))?.status).toBe(204);
    expect(letInFrom).toEqual([null]);
    expect(await waiting()).toEqual([]);

    const got = await poll(id);
    expect(got?.status).toBe(200);
    expect(await got?.json()).toEqual({ state: "let-in", token: "secret" });
    expect(got?.headers.get("set-cookie")).toContain(`toyon_preview=${previewGrant("secret")}`);
    expect((await poll(id))?.status).toBe(404);
    expect((await answer(id, true))?.status).toBe(404);
  });

  test("a refused knock reads as refused, and lets nothing in", async () => {
    const { id } = (await (await knock())!.json()) as { id: string };
    const before = letInFrom.length;
    expect((await answer(id, false))?.status).toBe(204);
    expect(letInFrom.length).toBe(before);
    expect(await (await poll(id))?.json()).toEqual({ state: "refused" });
  });

  test("an answer that is not a yes or a no is a mistake, not a refusal", async () => {
    const { id } = (await (await knock())!.json()) as { id: string };
    const r = await remote(
      req(`/knock/${id}/answer`, { method: "POST", headers: { authorization: "Bearer secret" }, body: "nope" }),
      srv(),
    );
    expect(r?.status).toBe(400);
    expect(await (await poll(id))?.json()).toEqual({ state: "waiting" });
  });

  test("a knock off the https front is refused; on the loopback name a second daemon knocks and a web page cannot", async () => {
    expect((await knock({}))?.status).toBe(403);
    const stray = await remote(
      req("/knock", { method: "POST", headers: { origin: "https://home.tail1234.ts.net" } }),
      srv(),
    );
    expect(stray?.status).toBe(403);
    const local = await remote(req("/knock", { method: "POST", headers: { origin: "http://localhost:4242" } }), srv());
    expect(local?.status).toBe(200);
    const { id } = (await local!.json()) as { id: string };
    expect((await waiting()).at(-1)).toMatchObject({ id, from: "http://localhost:4242" });
    expect((await answer(id, true))?.status).toBe(204);
    expect(letInFrom.at(-1)).toBe("http://localhost:4242");
    // no front, no grant cookie: a loopback page reaches previews by port, which are not gated
    const got = await poll(id, {}, "localhost");
    expect(await got?.json()).toEqual({ state: "let-in", token: "secret" });
    expect(got?.headers.get("set-cookie")).toBeNull();
  });

  // a previewed app answers its own /health, so the ask proves nothing there: it is never made
  test("a page a worktree's app serves never knocks, whatever it answers and through either door", async () => {
    const asked: string[] = [];
    const f = withRemote(name, {
      tailnet: {
        view: async () => null,
        isToyon: async (origin) => {
          asked.push(origin);
          return true;
        },
        up: async () => null,
        login: async () => ({ why: "no" }),
      },
    });
    for (const origin of ["http://127.0.0.1:5173", "http://w3.toyon.localhost:4141"]) {
      const local = await f(req("/knock", { method: "POST", headers: { origin } }), srv());
      expect(local?.status).toBe(403);
      const fronted = await f(req("/knock", { method: "POST", host: name, headers: { ...https, origin } }), srv());
      expect(fronted?.status).toBe(403);
    }
    expect(asked).toEqual([]);
    const second = await f(req("/knock", { method: "POST", headers: { origin: "http://127.0.0.1:4242" } }), srv());
    expect(second?.status).toBe(200);
    expect(asked).toEqual(["http://127.0.0.1:4242"]);
  });

  // the ask is a fetch to an address the caller named; a caller past its share gets none made
  test("a page from elsewhere past the caps is turned away before it is asked anything", async () => {
    const asked: string[] = [];
    const f = withRemote(name, {
      tailnet: {
        view: async () => null,
        isToyon: async (origin) => {
          asked.push(origin);
          return false;
        },
        up: async () => null,
        login: async () => ({ why: "no" }),
      },
    });
    const by = (origin?: string) =>
      f(
        req("/knock", {
          method: "POST",
          host: name,
          headers: { ...https, "x-forwarded-for": "203.0.113.20", ...(origin ? { origin } : {}) },
        }),
        srv(),
      );
    expect((await by("https://stray.example"))?.status).toBe(403);
    expect(asked).toEqual(["https://stray.example"]);
    expect((await by())?.status).toBe(200);
    expect((await by())?.status).toBe(200);
    expect((await by("https://stray.example"))?.status).toBe(429);
    expect(asked).toEqual(["https://stray.example"]);
  });

  test("a page from elsewhere knocks only when it answers as a Toyon itself", async () => {
    const r = await knock({ ...https, origin: "https://evil.example" });
    expect(r?.status).toBe(403);
    expect(await r?.text()).toBe("not a Toyon page");
  });

  test("a knock from one of this daemon's own origins is a device here, not a page from elsewhere", async () => {
    const r = await remote(req("/knock", { method: "POST", headers: { origin: "http://localhost:4141" } }), srv());
    expect(r?.status).toBe(200);
    const { id } = (await r!.json()) as { id: string };
    expect((await waiting()).at(-1)).toMatchObject({ id, from: null });
    await answer(id, true);
    expect(letInFrom.at(-1)).toBeNull();
  });

  test("a page no shell could be served from may not even knock", async () => {
    const r = await knock({ ...https, origin: "http://evil.example" });
    expect(r?.status).toBe(403);
    expect(await r?.text()).toBe("not a Toyon page");
  });

  test("on the public name one address holds two slots, named by the front", async () => {
    const f = withRemote(name);
    const by = (ip: string, header = "x-forwarded-for") =>
      f(req("/knock", { method: "POST", host: name, headers: { ...https, [header]: ip } }), srv());
    expect((await by("203.0.113.9, 10.0.0.1"))?.status).toBe(200);
    expect((await by("203.0.113.9"))?.status).toBe(200);
    expect((await by("203.0.113.9"))?.status).toBe(429);
    expect((await by("203.0.113.9", "fly-client-ip"))?.status).toBe(429);
    expect((await by("203.0.113.10"))?.status).toBe(200);
  });

  test("past the cap a knock is turned away", async () => {
    const full = withRemote(null);
    for (let i = 0; i < KNOCK_MAX; i++)
      expect((await full(req("/knock", { method: "POST" }), srv()))?.status).toBe(200);
    const r = await full(req("/knock", { method: "POST" }), srv());
    expect(r?.status).toBe(429);
  });

  describe("across origins", () => {
    const home = "https://home.tail1234.ts.net";
    const cors = (r: Response | undefined) => r?.headers.get("access-control-allow-origin");

    test("any shell origin may knock and poll, and its let-in names where it came from", async () => {
      const pre = await remote(
        req("/knock", { method: "OPTIONS", host: name, headers: { ...https, origin: "https://stray.example" } }),
        srv(),
      );
      expect(pre?.status).toBe(204);
      expect(cors(pre)).toBe("https://stray.example");
      expect(pre?.headers.get("access-control-allow-headers")).toContain("authorization");
      expect(pre?.headers.get("vary")).toContain("Origin");

      const r = await knock({ ...https, origin: home });
      expect(r?.status).toBe(200);
      expect(cors(r)).toBe(home);
      const { id } = (await r!.json()) as { id: string };
      expect((await waiting()).at(-1)).toMatchObject({ id, from: home });
      expect(cors(await poll(id, { ...https, origin: home }))).toBe(home);
      await answer(id, true);
      expect(letInFrom.at(-1)).toBe(home);
      const got = await poll(id, { ...https, origin: home });
      expect(cors(got)).toBe(home);
      expect(await got?.json()).toEqual({ state: "let-in", token: "secret" });
    });

    test("the token routes answer a trusted origin and say nothing to an unknown one", async () => {
      trustedOrigins.push(home);
      try {
        const trusted = await remote(
          req("/knocks", { host: name, headers: { ...https, authorization: "Bearer secret", origin: home } }),
          srv(),
        );
        expect(trusted?.status).toBe(200);
        expect(cors(trusted)).toBe(home);
        expect(trusted?.headers.get("vary")).toContain("Origin");
        const health = await remote(req("/health", { host: name, headers: { ...https, origin: home } }), srv());
        expect(cors(health)).toBe(home);

        const stray = await remote(
          req("/knocks", {
            host: name,
            headers: { ...https, authorization: "Bearer secret", origin: "https://stray.example" },
          }),
          srv(),
        );
        expect(stray?.status).toBe(200);
        expect(cors(stray)).toBeNull();
        // a preflight from an unknown origin is not answered as one: the route sees an OPTIONS it
        // has no handler for, and the browser reads the missing header as the refusal it is
        const pre = await remote(
          req("/knocks", { method: "OPTIONS", host: name, headers: { ...https, origin: "https://stray.example" } }),
          srv(),
        );
        expect(cors(pre)).toBeNull();
      } finally {
        trustedOrigins.length = 0;
      }
    });

    test("on a loopback name a loopback origin is answered: a second daemon on this machine", async () => {
      const r = await fetch(req("/health", { headers: { origin: "http://localhost:4242" } }), srv());
      expect(cors(r)).toBe("http://localhost:4242");
      const far = await fetch(req("/health", { headers: { origin: "https://home.tail1234.ts.net" } }), srv());
      expect(cors(far)).toBeNull();
    });
  });
});

describe("remote switch, tailnet and handed machines", () => {
  const post = (
    path: string,
    body: unknown,
    auth = "Bearer secret",
    host?: string,
    headers: Record<string, string> = {},
  ) =>
    fetch(
      req(path, {
        method: "POST",
        host,
        headers: { authorization: auth, "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      srv(),
    );

  test("/remote turns the name on or off behind the token, and a refusal is read as one", async () => {
    expect((await post("/remote", { tailscale: true }, "Bearer wrong"))?.status).toBe(401);
    const on = await post("/remote", { tailscale: true });
    expect(on?.status).toBe(200);
    expect(((await on!.json()) as { remote: { host: string } }).remote.host).toBe("mac.tail1234.ts.net");
    const off = await post("/remote", { off: true });
    expect(off?.status).toBe(200);
    expect(await off?.json()).toEqual({ remote: null });
    expect(
      (await post("/remote", { host: "toyon.example.com", previews: "https://w{id}.toyon.example.com" }))?.status,
    ).toBe(200);
    expect(switched).toEqual(["on", "off", "use toyon.example.com"]);
    expect((await post("/remote", {}))?.status).toBe(400);
    const refusing = withRemote(null, {
      remoteSwitch: {
        turnOn: async () => {
          throw new UserError("Tailscale is signed out");
        },
        use: () => {
          throw new UserError("no");
        },
        turnOff: async () => {},
      },
    });
    const r = await refusing(
      req("/remote", {
        method: "POST",
        headers: { authorization: "Bearer secret", "content-type": "application/json" },
        body: JSON.stringify({ tailscale: true }),
      }),
      srv(),
    );
    expect(r?.status).toBe(409);
    expect(await r?.text()).toBe("Tailscale is signed out");
  });

  test("/health says whether Tailscale could hold a name", async () => {
    const body = (await (await fetch(req("/health"), srv()))?.json()) as { tailscale?: { state: string } };
    expect(body.tailscale?.state).toBe("ready");
  });

  test("/tailscale brings Tailscale back behind the token: up, or the link to sign in at", async () => {
    expect((await post("/tailscale", { up: true }, "Bearer wrong"))?.status).toBe(401);
    expect(await (await post("/tailscale", { up: true }))?.json()).toEqual({ refused: null });
    expect(await (await post("/tailscale", { login: true }))?.json()).toEqual({
      url: "https://login.tailscale.com/a/abc",
    });
    expect((await post("/tailscale", {}))?.status).toBe(400);
  });

  test("/tailnet lists the devices behind the token", async () => {
    expect((await fetch(req("/tailnet", { headers: { authorization: "Bearer wrong" } }), srv()))?.status).toBe(401);
    const r = await fetch(req("/tailnet", { headers: { authorization: "Bearer secret" } }), srv());
    expect(await r?.json()).toEqual({
      here: true,
      devices: [
        {
          name: "work",
          host: "work.tail1234.ts.net",
          kind: "machine",
          reached: true,
          toyon: { machine: "work", answering: true },
        },
      ],
    });
  });

  test("/machines takes an https origin and its token, from this box or a shell through the front", async () => {
    expect((await post("/machines", { origin: "https://app.fly.dev", token: "t" }, "Bearer wrong"))?.status).toBe(401);
    expect((await post("/machines", { origin: "http://app.fly.dev", token: "t" }))?.status).toBe(400);
    expect((await post("/machines", { origin: "https://app.fly.dev/x", token: "t" }))?.status).toBe(400);
    expect((await post("/machines", { origin: "https://app.fly.dev" }))?.status).toBe(400);
    expect((await post("/machines", { origin: "https://app.fly.dev", token: "t" }))?.status).toBe(204);
    expect(handed).toEqual([{ origin: "https://app.fly.dev", token: "t" }]);
    const name = "toyon.example.com";
    const remote = withRemote(name);
    const far = await remote(
      req("/machines", {
        method: "POST",
        host: name,
        headers: { "x-forwarded-proto": "https", authorization: "Bearer secret", "content-type": "application/json" },
        body: JSON.stringify({ origin: "https://app.fly.dev", token: "t" }),
      }),
      srv(),
    );
    expect(far?.status).toBe(204);
    expect(handed).toHaveLength(2);
  });
});

describe("guards", () => {
  test("a remote peer is refused even with the token", async () => {
    const r = await fetch(req("/ws?token=secret"), srv("10.0.0.5"));
    expect(r?.status).toBe(403);
  });
  test("a non-loopback Host header is refused (DNS rebinding)", async () => {
    const r = await fetch(req("/health", { host: "evil.example" }), srv());
    expect(r?.status).toBe(403);
  });
  test("*.localhost and 127.0.0.1 hosts pass", async () => {
    expect((await fetch(req("/health", { host: "toyon.localhost" }), srv()))?.status).toBe(200);
    expect((await fetch(req("/health", { host: "127.0.0.1:4141" }), srv("::1")))?.status).toBe(200);
  });
  test("/health says the login session is gone as last read, and reads again only when asked to", async () => {
    const session = async (path: string) => {
      const body = (await (await fetch(req(path), srv()))?.json()) as { session?: string } | undefined;
      return body?.session;
    };
    expect(await session("/health")).toBeUndefined();
    // the session ended since the daemon last read: a plain answer does not know yet
    sessionGoneNow = true;
    expect(await session("/health")).toBeUndefined();
    expect(await session("/health?session=fresh")).toBe("gone");
    expect(await session("/health")).toBe("gone");
    sessionGone = false;
    sessionGoneNow = false;
  });
  test("/health names the machine, as hello does, so a shell adding it can say who answered", async () => {
    const body = (await (await fetch(req("/health"), srv()))?.json()) as { machine?: unknown };
    expect(typeof body.machine).toBe("string");
    expect(body.machine).not.toBe("");
    expect(body.machine).not.toContain(".");
  });
});

describe("guards, remote mode", () => {
  const app: PreviewHandler = {
    fetch: async (r) => new Response(`app ${new URL(r.url).pathname} cookie=${r.headers.get("cookie")}`),
    open: () => {},
    message: () => {},
    close: () => {},
  };
  const remote = createFetch({
    ...opts,
    remote: () => ({ host: "toyon.example.com", previews: "https://w{id}.toyon.example.com", front: "local" }),
    preview: (id) => (id === "a1b2c3" ? app : null),
  });
  const https = { "x-forwarded-proto": "https" };
  const granted = { ...https, cookie: `theme=dark; toyon_preview=${previewGrant("secret")}; sid=1` };

  test("the remote name passes when the front on this machine says the hop was https", async () => {
    const r = await remote(req("/health", { host: "toyon.example.com", headers: https }), srv());
    expect(r?.status).toBe(200);
    expect(await r?.json()).toMatchObject({
      remote: { host: "toyon.example.com", previews: "https://w{id}.toyon.example.com" },
    });
  });
  test("the remote name over plain http is refused, saying why", async () => {
    const r = await remote(req("/health", { host: "toyon.example.com" }), srv());
    expect(r?.status).toBe(403);
    expect(await r?.text()).toContain("https");
  });
  test("a peer off this machine is sent to https and gets nothing: the front is local", async () => {
    const r = await remote(req("/health", { host: "toyon.example.com", headers: https }), srv("100.64.0.7"));
    expect(r?.status).toBe(302);
    expect(r?.headers.get("location")).toBe("https://toyon.example.com/health");
    expect(await r?.text()).not.toContain("pid");
    const other = await remote(req("/health", { host: "evil.example", headers: https }), srv("100.64.0.7"));
    expect(other?.status).toBe(403);
  });
  test("any other name is refused, including labels under the remote name that are not a preview", async () => {
    for (const host of [
      "evil.example",
      "toyon.example.com.evil.example",
      "x1.toyon.example.com",
      "w-1.toyon.example.com",
      "wa1.wb2.toyon.example.com",
      "w1toyon.example.com",
    ]) {
      expect((await remote(req("/health", { host, headers: https }), srv()))?.status).toBe(403);
    }
  });
  test("w<id>.<name> is that worktree's app, whole, and the app never sees the grant", async () => {
    const r = await remote(req("/health", { host: "wa1b2c3.toyon.example.com", headers: granted }), srv());
    expect(r?.status).toBe(200);
    expect(await r?.text()).toBe("app /health cookie=theme=dark; sid=1");
  });
  test("a one-time grant from /preview-grant opens a preview by name, then the address loses it", async () => {
    const minted = await remote(
      req("/preview-grant", {
        method: "POST",
        host: "toyon.example.com",
        headers: { ...https, authorization: "Bearer secret" },
      }),
      srv(),
    );
    expect(minted?.status).toBe(200);
    const { code, ms } = (await minted!.json()) as { code: string; ms: number };
    expect(ms).toBeGreaterThan(0);
    const r = await remote(
      req(`/page?a=1&toyon_grant=${code}`, { host: "wa1b2c3.toyon.example.com", headers: https }),
      srv(),
    );
    expect(r?.status).toBe(302);
    expect(r?.headers.get("location")).toBe("/page?a=1");
    expect(r?.headers.get("set-cookie")).toContain(`toyon_preview=${previewGrant("secret")}`);
    const spent = await remote(
      req(`/page?toyon_grant=${code}`, { host: "wa1b2c3.toyon.example.com", headers: https }),
      srv(),
    );
    expect(spent?.status).toBe(403);
  });
  test("a grant needs the token, and a public name", async () => {
    const r = await remote(req("/preview-grant", { method: "POST", host: "toyon.example.com", headers: https }), srv());
    expect(r?.status).toBe(401);
    const local = await fetch(
      req("/preview-grant", { method: "POST", headers: { authorization: "Bearer secret" } }),
      srv(),
    );
    expect(local?.status).toBe(400);
  });
  test("a preview is never answered across origins, whoever asks", async () => {
    const r = await remote(
      req("/health", {
        host: "wa1b2c3.toyon.example.com",
        headers: { ...granted, origin: "https://toyon.example.com" },
      }),
      srv(),
    );
    expect(r?.status).toBe(200);
    expect(r?.headers.get("access-control-allow-origin")).toBeNull();
  });
  test("a request carrying only the grant reaches the app with no cookie header at all", async () => {
    const only = { ...https, cookie: `toyon_preview=${previewGrant("secret")}` };
    const r = await remote(req("/", { host: "wa1b2c3.toyon.example.com", headers: only }), srv());
    expect(await r?.text()).toBe("app / cookie=null");
  });
  test("a preview name for a worktree with no proxy up is 404, once granted", async () => {
    const r = await remote(req("/", { host: "wffff.toyon.example.com", headers: granted }), srv());
    expect(r?.status).toBe(404);
  });
  test("without the grant, or with a wrong one, a preview is refused before saying whether it exists", async () => {
    for (const host of ["wa1b2c3.toyon.example.com", "wffff.toyon.example.com"]) {
      expect((await remote(req("/", { host, headers: https }), srv()))?.status).toBe(403);
      const wrong = { ...https, cookie: `toyon_preview=${previewGrant("other")}` };
      expect((await remote(req("/", { host, headers: wrong }), srv()))?.status).toBe(403);
    }
  });
  test("/bootstrap on the remote name hands out the grant for every preview under it", async () => {
    const r = await remote(req("/bootstrap?token=secret", { host: "toyon.example.com", headers: https }), srv());
    const cookie = r?.headers.get("set-cookie") ?? "";
    expect(cookie).toStartWith(`toyon_preview=${previewGrant("secret")};`);
    for (const attr of ["Domain=toyon.example.com", "HttpOnly", "Secure", "SameSite=Strict"])
      expect(cookie).toContain(attr);
  });
  test("the grant is not handed out for a wrong token, nor to a local shell", async () => {
    const bad = await remote(req("/bootstrap?token=wrong", { host: "toyon.example.com", headers: https }), srv());
    expect(bad?.headers.get("set-cookie")).toBeNull();
    const local = await remote(req("/bootstrap?token=secret", { host: "toyon.localhost" }), srv());
    expect(local?.headers.get("set-cookie")).toBeNull();
  });
  test("the grant is not the token", () => {
    expect(previewGrant("secret")).not.toContain("secret");
    expect(previewGrant("secret")).toMatch(/^[0-9a-f]{64}$/);
  });
  test("a preview name over plain http, or from off this machine, is refused", async () => {
    expect((await remote(req("/", { host: "wa1b2c3.toyon.example.com" }), srv()))?.status).toBe(403);
    const far = await remote(req("/", { host: "wa1b2c3.toyon.example.com", headers: https }), srv("10.0.0.5"));
    expect(far?.status).toBe(403);
  });
  test("with remote off, the name is refused like any other", async () => {
    const r = await fetch(req("/health", { host: "toyon.example.com", headers: https }), srv());
    expect(r?.status).toBe(403);
  });
  test("a refused preview is a page that reloads itself, so a frame that raced the cookie recovers", async () => {
    const r = await remote(req("/", { host: "wa1b2c3.toyon.example.com", headers: https }), srv());
    expect(r?.headers.get("cache-control")).toBe("no-store");
    expect(await r?.text()).toContain('http-equiv="refresh"');
  });
});

describe("guards, a local front with previews on ports", () => {
  const ports = createFetch({
    ...opts,
    remote: () => ({ host: "box.tail1234.ts.net", previews: "https://box.tail1234.ts.net:{port}", front: "local" }),
  });
  const https = { "x-forwarded-proto": "https" };

  test("the name is the shell, and hands out the grant", async () => {
    const r = await ports(req("/bootstrap?token=secret", { host: "box.tail1234.ts.net", headers: https }), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("set-cookie")).toContain("Domain=box.tail1234.ts.net");
  });
  test("no preview is routed by name: previews answer on their own ports", async () => {
    const r = await ports(req("/", { host: "wa1b2c3.box.tail1234.ts.net", headers: https }), srv());
    expect(r?.status).toBe(403);
  });
});

describe("the agent's tools at /mcp/<id>", () => {
  const edge = createFetch({
    ...opts,
    remote: () => ({ host: "app.fly.dev", previews: "https://app.fly.dev:{port}", front: "edge" }),
  });
  test("a loopback peer reaches the handler with the worktree id, before the door", async () => {
    mcpHits.length = 0;
    waits.length = 0;
    const r = await fetch(req("/mcp/w1", { method: "POST", host: "127.0.0.1:4141" }), srv());
    expect(r?.status).toBe(200);
    expect(await r?.text()).toBe("mcp");
    // a tool that waits on a browser outlasts the ten seconds a request gets by default
    expect(waits).toEqual([60]);
    // behind an edge the door refuses every loopback name; the agent on that machine still gets in
    const far = await edge(req("/mcp/w2", { method: "POST", host: "127.0.0.1:4141" }), srv("::1"));
    expect(far?.status).toBe(200);
    expect(mcpHits).toEqual(["w1", "w2"]);
  });
  test("a peer that is not loopback is refused, whatever the front", async () => {
    mcpHits.length = 0;
    expect((await fetch(req("/mcp/w1", { method: "POST" }), srv("10.0.0.5")))?.status).toBe(403);
    expect((await edge(req("/mcp/w1", { method: "POST" }), srv("172.19.0.2")))?.status).toBe(403);
    expect(mcpHits).toEqual([]);
  });
  test("no id, or more than an id, is not found", async () => {
    mcpHits.length = 0;
    expect((await fetch(req("/mcp/", { method: "POST" }), srv()))?.status).toBe(404);
    expect((await fetch(req("/mcp/a/b", { method: "POST" }), srv()))?.status).toBe(404);
    expect(mcpHits).toEqual([]);
  });
});

describe("guards, an edge front", () => {
  const edge = createFetch({
    ...opts,
    remote: () => ({ host: "app.fly.dev", previews: "https://app.fly.dev:{port}", front: "edge" }),
  });
  const https = { "x-forwarded-proto": "https" };
  const flyPeer = "172.19.0.2";

  test("the public name over https passes from a peer that is not loopback, since the edge never is", async () => {
    const r = await edge(req("/bootstrap?token=secret", { host: "app.fly.dev", headers: https }), srv(flyPeer));
    expect(r?.status).toBe(200);
    expect(r?.headers.get("set-cookie")).toContain("Domain=app.fly.dev");
  });
  test("a foreign name, a loopback name, or the name over plain http is refused", async () => {
    const tries: [string, Record<string, string>][] = [
      ["evil.example", https],
      ["localhost", https],
      ["toyon.localhost", https],
      ["app.fly.dev", {}],
    ];
    for (const [host, headers] of tries) {
      expect((await edge(req("/bootstrap?token=secret", { host, headers }), srv(flyPeer)))?.status).toBe(403);
    }
  });
  test("/health answers the platform's own check, which names the machine and not the public name", async () => {
    const r = await edge(req("/health", { host: "172.19.0.3:4141" }), srv(flyPeer));
    expect(r?.status).toBe(200);
  });
  test("the token still guards the socket behind the edge", async () => {
    let data: WsData | undefined;
    const s = srv(flyPeer, ((_r: Request, o: { data: WsData }) => {
      data = o.data;
      return true;
    }) as never);
    await edge(req("/ws?token=nope", { host: "app.fly.dev", headers: https }), s);
    expect(data?.authed).toBe(false);
  });
});

describe("/ws", () => {
  test("wrong token upgrades unauthenticated, for open() to close with a code the shell can read", async () => {
    let data: WsData | undefined;
    const s = srv("127.0.0.1", ((_r: Request, o: { data: WsData }) => {
      data = o.data;
      return true;
    }) as never);
    expect(await fetch(req("/ws?token=nope"), s)).toBeUndefined();
    expect(data?.authed).toBe(false);
  });
  test("wrong token on a request that is not a websocket is 401", async () => {
    expect(
      (
        await fetch(
          req("/ws?token=nope"),
          srv("127.0.0.1", () => false),
        )
      )?.status,
    ).toBe(401);
  });
  test("the framing origin is learned from an authenticated handshake, never a refused one", async () => {
    learnedOrigins.length = 0;
    const s = srv("127.0.0.1", (() => true) as never);
    await fetch(req("/ws?token=nope", { headers: { origin: "http://evil.example" } }), s);
    expect(learnedOrigins).toEqual([]);
    await fetch(req("/ws?token=secret", { headers: { origin: "http://w1.toyon.localhost:5173" } }), s);
    expect(learnedOrigins).toEqual(["http://w1.toyon.localhost:5173"]);
  });
  test("right token upgrades (no response) with a fresh subscription set", async () => {
    let data: WsData | undefined;
    const s = srv("127.0.0.1", ((_r: Request, o: { data: WsData }) => {
      data = o.data;
      return true;
    }) as never);
    expect(await fetch(req("/ws?token=secret"), s)).toBeUndefined();
    expect(data?.subs.size).toBe(0);
    expect(data?.authed).toBe(true);
  });
});

describe("/open", () => {
  const post = (body: unknown, auth = "Bearer secret") =>
    req("/open", { method: "POST", body: JSON.stringify(body), headers: { authorization: auth } });
  test("needs the bearer token, and a path", async () => {
    expect((await fetch(post({ path: "/x" }, "Bearer nope"), srv()))?.status).toBe(401);
    expect((await fetch(post({}), srv()))?.status).toBe(400);
  });
  test("a refusal is 400 in the daemon's words; an internal failure is a generic 500", async () => {
    const bad = await fetch(post({ path: "/bad.bin" }), srv());
    expect(bad?.status).toBe(400);
    expect(await bad?.text()).toBe("bad.bin is not a text file");
    const boom = await fetch(post({ path: "/boom" }), srv());
    expect(boom?.status).toBe(500);
    expect(await boom?.text()).not.toContain("disk");
  });
  test("success says what the path became, and whether a shell is showing it already", async () => {
    const r = await fetch(post({ path: "/notes.md" }), srv());
    expect(await r?.json()).toEqual({
      kind: "loose",
      id: "g1",
      name: "notes.md",
      path: "/notes.md",
      text: "# hi",
      binary: false,
      tooLarge: false,
      version: "v1",
      delivered: false,
    });
    // the CLI reads this to leave the window that took the file alone
    const shown = await fetch(post({ path: "/shown.md" }), srv());
    const body = (await shown?.json()) as { delivered: boolean } | undefined;
    expect(body?.delivered).toBe(true);
  });
});

describe("/clone", () => {
  const post = (body: unknown, auth = "Bearer secret") =>
    req("/clone", { method: "POST", body: JSON.stringify(body), headers: { authorization: auth } });
  test("needs the bearer token, a url and a parent", async () => {
    expect((await fetch(post({ url: "https://x/y", parent: "/p" }, "Bearer nope"), srv()))?.status).toBe(401);
    expect((await fetch(post({ url: "https://x/y" }), srv()))?.status).toBe(400);
    expect((await fetch(post({ parent: "/p" }), srv()))?.status).toBe(400);
  });
  test("a refusal is 400 in the daemon's words; the reply says whether a shell has it", async () => {
    const bad = await fetch(post({ url: "nope", parent: "/p" }), srv());
    expect(bad?.status).toBe(400);
    expect(await bad?.text()).toBe("nope is not a git URL");
    expect(await (await fetch(post({ url: "https://x/y", parent: "/p" }), srv()))?.json()).toEqual({
      delivered: false,
    });
    expect(await (await fetch(post({ url: "https://x/y", parent: "/shown" }), srv()))?.json()).toEqual({
      delivered: true,
    });
  });
});

describe("/send", () => {
  const post = (body: unknown, auth = "Bearer secret") =>
    req("/send", { method: "POST", body: JSON.stringify(body), headers: { authorization: auth } });
  test("needs the bearer token, a path and a message with words in it", async () => {
    expect((await fetch(post({ path: "/p", text: "hi" }, "Bearer nope"), srv()))?.status).toBe(401);
    expect((await fetch(post({ text: "hi" }), srv()))?.status).toBe(400);
    expect((await fetch(post({ path: "/p" }), srv()))?.status).toBe(400);
    expect((await fetch(post({ path: "/p", text: "   " }), srv()))?.status).toBe(400);
  });
  test("a refusal is 400 in the daemon's words; the reply names the row and whether a shell has it", async () => {
    const bad = await fetch(post({ path: "/nowhere", text: "hi" }), srv());
    expect(bad?.status).toBe(400);
    expect(await bad?.text()).toBe("/nowhere is not inside a git repository");
    sends.length = 0;
    const reply = await (
      await fetch(post({ path: "/shown", text: "hi", by: "Claude Code", carry: true }), srv())
    )?.json();
    expect(reply).toEqual({ kind: "worktree", worktreeId: "w9", title: "Fix the thing", delivered: true });
    expect(sends).toEqual([{ path: "/shown", text: "hi", by: "Claude Code", carry: true }]);
    // an empty by and a carry that is not true are not passed on
    await fetch(post({ path: "/p", text: "hi", by: "", carry: "yes" }), srv());
    expect(sends.at(-1)).toEqual({ path: "/p", text: "hi" });
  });
  test("a body past the chat message's bound is refused, with or without a content-length to say so", async () => {
    const headed = await fetch(
      req("/send", {
        method: "POST",
        body: JSON.stringify({ path: "/p", text: "x" }),
        headers: { authorization: "Bearer secret", "content-length": String(2_000_000) },
      }),
      srv(),
    );
    expect(headed?.status).toBe(413);
    // streamed in with no length: counted as it arrives
    const big = JSON.stringify({ path: "/p", text: "y".repeat(900_000) });
    const chunked = await fetch(
      new Request("http://127.0.0.1/send", {
        method: "POST",
        body: new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(big));
            c.close();
          },
        }),
        headers: { authorization: "Bearer secret", host: "127.0.0.1" },
        // @ts-expect-error bun takes the standard option for a streamed body
        duplex: "half",
      }),
      srv(),
    );
    expect(chunked?.status).toBe(413);
    // under the byte bound but over the chat's character bound
    const long = await fetch(post({ path: "/p", text: "z".repeat(200_001) }), srv());
    expect(long?.status).toBe(413);
    // a label, not prose
    expect((await fetch(post({ path: "/p", text: "hi", by: "x".repeat(65) }), srv()))?.status).toBe(400);
  });
});

describe("/register", () => {
  const post = (body: unknown, auth = "Bearer secret") =>
    req("/register", { method: "POST", body: JSON.stringify(body), headers: { authorization: auth } });
  test("needs the bearer token", async () => {
    expect((await fetch(post({ path: "/x" }, "Bearer nope"), srv()))?.status).toBe(401);
  });
  test("missing or malformed body is 400", async () => {
    expect((await fetch(post({}), srv()))?.status).toBe(400);
    const r = await fetch(
      req("/register", { method: "POST", body: "{", headers: { authorization: "Bearer secret" } }),
      srv(),
    );
    expect(r?.status).toBe(400);
  });
  test("a user mistake is 400 with the message; an internal failure is a generic 500", async () => {
    const bad = await fetch(post({ path: "/bad" }), srv());
    expect(bad?.status).toBe(400);
    expect(await bad?.text()).toBe("not a git repo");
    const boom = await fetch(post({ path: "/boom" }), srv());
    expect(boom?.status).toBe(500);
    expect(await boom?.text()).not.toContain("disk");
  });
  test("success returns the repo id", async () => {
    const r = await fetch(post({ path: "/ok" }), srv());
    expect(await r?.json()).toEqual({ repoId: "r1" });
  });
});

describe("/attachments", () => {
  const png = PNG.toString("base64");
  test("serves a stored image with the token, immutable, as the image it is and nothing else", async () => {
    await attachments.put("wt1", 1, await shot());
    const r = await fetch(req("/attachments/wt1/1.png?token=secret"), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("cache-control")).toContain("immutable");
    expect(r?.headers.get("content-type")).toBe("image/png");
    expect(r?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await r!.arrayBuffer()).toString("base64")).toBe(png);
  });
  test("a stored file goes out as plain text in a sandbox, whatever it is named", async () => {
    const page = await uploads.put("file", "text/html", [Buffer.from("<script>alert(1)</script>")]);
    await attachments.put("wt1", 1, { kind: "file", name: "page.html", ...page });
    await attachments.put("wt1", 2, { kind: "file", name: "x.png", ...(await uploads.put("file", "", [PNG])) });
    for (const file of ["1-page.html", "2-x.png"]) {
      const r = await fetch(req(`/attachments/wt1/${file}?token=secret`), srv());
      expect(r?.status).toBe(200);
      expect(r?.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(r?.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r?.headers.get("content-security-policy")).toBe("sandbox");
    }
  });
  test("an image the archive holds is served once the store no longer has it", async () => {
    const archiveDir = mkdtempSync(join(tmpdir(), "toyon-archive-"));
    mkdirSync(join(archiveDir, "wt2"));
    writeFileSync(join(archiveDir, "wt2", "1.png"), Buffer.from(png, "base64"));
    const serve = createFetch({ ...opts, archivedAttachment: (id, file) => join(archiveDir, id, file) });
    const r = await serve(req("/attachments/wt2/1.png?token=secret"), srv());
    expect(r?.status).toBe(200);
    expect(Buffer.from(await r!.arrayBuffer()).toString("base64")).toBe(png);
    rmSync(archiveDir, { recursive: true, force: true });
  });
  test("where answers the path of the copy and not its bytes, for a chip's copy path", async () => {
    const r = await fetch(req("/attachments/wt1/1.png?token=secret&where"), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(r?.headers.get("cache-control")).toBe("no-store");
    expect(await r?.text()).toBe(join(attachmentsDir, "wt1", "1.png"));
    expect((await fetch(req("/attachments/wt1/9.png?token=secret&where"), srv()))?.status).toBe(404);
    expect((await fetch(req("/attachments/wt1/1.png?where"), srv()))?.status).toBe(401);
  });
  test("no token is 401; a missing or malformed path is 404", async () => {
    expect((await fetch(req("/attachments/wt1/1.png"), srv()))?.status).toBe(401);
    expect((await fetch(req("/attachments/wt1/9.png?token=secret"), srv()))?.status).toBe(404);
    expect((await fetch(req("/attachments/..%2F..%2Fetc/passwd?token=secret"), srv()))?.status).toBe(404);
    expect((await fetch(req("/attachments/wt1/1.png/x?token=secret"), srv()))?.status).toBe(404);
  });
});

describe("/uploads", () => {
  const post = (
    kind: string,
    type: string,
    body: BodyInit,
    auth = "Bearer secret",
    more: Record<string, string> = {},
  ) =>
    req(`/uploads?kind=${kind}`, {
      method: "POST",
      body,
      headers: { authorization: auth, "content-type": type, ...more },
    });
  test("takes the bytes with the bearer token and answers the id a message names them by", async () => {
    const r = await fetch(post("file", "application/x-ndjson", '{"a":1}\n'), srv());
    expect(r?.status).toBe(200);
    const up = (await r!.json()) as { upload: string; bytes: number; text: boolean };
    expect(up).toMatchObject({ bytes: 8, text: true });
    expect(await Bun.file(uploads.path(up.upload)!).text()).toBe('{"a":1}\n');
    expect((await fetch(post("file", "text/plain", "x", "Bearer nope"), srv()))?.status).toBe(401);
    expect((await fetch(post("video", "text/plain", "x"), srv()))?.status).toBe(400);
  });
  test("refuses an image of a type the models do not take, and one over the image cap, in words", async () => {
    const svg = await fetch(post("image", "image/svg+xml", "<svg/>"), srv());
    expect(svg?.status).toBe(400);
    expect(await svg?.text()).toContain("not an image format");
    const big = await fetch(post("image", "image/png; charset=binary", new Uint8Array(IMAGE_MAX_BYTES + 1)), srv());
    expect(big?.status).toBe(400);
    expect(await big?.text()).toContain("larger than");
    expect((await fetch(post("file", "text/plain", ""), srv()))?.status).toBe(400);
  });
  test("serves an upload back by id with the token: an image as its type, a page as plain text", async () => {
    const img = await shot();
    const r = await fetch(req(`/uploads/${img.upload}?token=secret`), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("content-type")).toBe("image/png");
    expect(r?.headers.get("x-content-type-options")).toBe("nosniff");
    const page = await uploads.put("file", "text/html", [Buffer.from("<script>alert(1)</script>")]);
    const p = await fetch(req(`/uploads/${page.upload}?token=secret`), srv());
    expect(p?.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(p?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(p?.headers.get("content-security-policy")).toBe("sandbox");
    expect(await p?.text()).toBe("<script>alert(1)</script>");
    expect((await fetch(req(`/uploads/${img.upload}`), srv()))?.status).toBe(401);
    expect((await fetch(req("/uploads/nope?token=secret"), srv()))?.status).toBe(404);
    expect((await fetch(req("/uploads/..%2Fx?token=secret"), srv()))?.status).toBe(404);
  });
});

describe("/files", () => {
  test("serves a worktree's file by its decoded path, never cached", async () => {
    await attachments.put("wt1", 1, await shot("a.png"));
    const r = await fetch(req("/files/wt1/public/a%20b.png?token=secret"), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("cache-control")).toBe("no-store");
    expect(r?.headers.get("x-content-type-options")).toBe("nosniff");
  });
  // the address carries the token, and a tab pointed at an SVG makes a document of it: sandboxed,
  // its script never runs on the shell's origin. A picture in an <img> is drawn all the same
  test("a worktree's file and a granted one go out sandboxed", async () => {
    await attachments.put("wt1", 1, await shot("a.png"));
    for (const path of ["/files/wt1/public/a%20b.png?token=secret", "/loose/g1?token=secret"]) {
      const r = await fetch(req(path), srv());
      expect(r?.status).toBe(200);
      expect(r?.headers.get("content-security-policy")).toBe("sandbox");
    }
  });
  // the type is the file's own, which nosniff then holds; a Range (what lets the player seek) is
  // answered by Bun.serve as the file response goes out, not by the handler under test here
  test("a clip goes out under its own type, for the pane's player", async () => {
    await Bun.write(join(attachmentsDir, "wt1", "ask.mp4"), new Uint8Array(64));
    const r = await fetch(req("/files/wt1/media/ask.mp4?token=secret"), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("content-type")).toBe("video/mp4");
    expect(r?.headers.get("cache-control")).toBe("no-store");
  });
  test("serves a granted picture by its grant id, never cached; no token is 401, an unknown id is 404", async () => {
    await attachments.put("wt1", 1, await shot("a.png"));
    const r = await fetch(req("/loose/g1?token=secret"), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("cache-control")).toBe("no-store");
    expect(r?.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await fetch(req("/loose/g1"), srv()))?.status).toBe(401);
    expect((await fetch(req("/loose/g2?token=secret"), srv()))?.status).toBe(404);
  });
  test("no token is 401; anything the service does not name is 404", async () => {
    expect((await fetch(req("/files/wt1/public/a%20b.png"), srv()))?.status).toBe(401);
    expect((await fetch(req("/files/wt1/other.png?token=secret"), srv()))?.status).toBe(404);
    expect((await fetch(req("/files/wt1/%E0%A4%A.png?token=secret"), srv()))?.status).toBe(404);
    expect((await fetch(req("/files/wt1?token=secret"), srv()))?.status).toBe(404);
  });
});

describe("/restart", () => {
  // the page asking is one whose socket stopped at a protocol mismatch, so this is plain HTTP
  const post = (path: string) => fetch(req(path, { method: "POST" }), srv());

  test("no token is 401, and nothing is asked of the daemon", async () => {
    const before = restartsAsked;
    expect((await post("/restart"))?.status).toBe(401);
    expect((await post("/restart?token=wrong"))?.status).toBe(401);
    expect(restartsAsked).toBe(before);
  });

  test("a taken request is 202, and a refusal is 409 with the reason to read", async () => {
    restartRefusal = null;
    expect((await post("/restart?token=secret"))?.status).toBe(202);
    restartRefusal = "restart it from its terminal tab";
    const refused = await post("/restart?token=secret");
    expect(refused?.status).toBe(409);
    expect(await refused?.text()).toBe("restart it from its terminal tab");
    restartRefusal = null;
  });

  test("a GET is not a restart: it answers what one is waiting on", async () => {
    const before = restartsAsked;
    restartWaiting = ["fix login", "docs"];
    const r = await fetch(req("/restart?token=secret"), srv());
    expect(restartsAsked).toBe(before);
    expect(await r?.json()).toEqual({ waiting: ["fix login", "docs"], asking: ["pick a colour"] });
    expect(r?.headers.get("cache-control")).toBe("no-store");
    restartWaiting = null;
    expect(await (await fetch(req("/restart?token=secret"), srv()))?.json()).toEqual({
      waiting: null,
      asking: ["pick a colour"],
    });
  });

  test("chat titles are not for a caller without the token", async () => {
    restartWaiting = ["fix login"];
    expect((await fetch(req("/restart"), srv()))?.status).toBe(401);
    expect(await (await fetch(req("/health"), srv()))?.text()).not.toContain("fix login");
    restartWaiting = null;
  });

  test("`now` is passed on, and only when the page said it", async () => {
    await post("/restart?token=secret");
    expect(restartNow).toBe(false);
    await post("/restart?token=secret&now");
    expect(restartNow).toBe(true);
  });
});

describe("/changelog", () => {
  const get = (headers: Record<string, string> = {}) => fetch(req("/changelog", { headers }), srv());

  test("no bearer is 401", async () => {
    expect((await get())?.status).toBe(401);
    expect((await get({ authorization: "Bearer wrong" }))?.status).toBe(401);
  });

  test("the notes come back as markdown, never cached", async () => {
    const r = await get({ authorization: "Bearer secret" });
    expect(r?.status).toBe(200);
    expect(await r?.text()).toBe(changelogText as string);
    expect(r?.headers.get("content-type")).toStartWith("text/markdown");
    expect(r?.headers.get("cache-control")).toBe("no-store");
  });

  test("a copy without the file is a 404, not an empty page", async () => {
    const had = changelogText;
    changelogText = null;
    try {
      expect((await get({ authorization: "Bearer secret" }))?.status).toBe(404);
    } finally {
      changelogText = had;
    }
  });
});

describe("static shell", () => {
  const dist = mkdtempSync(join(tmpdir(), "toyon-dist-"));
  afterAll(() => rmSync(dist, { recursive: true, force: true }));
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>toyon</title>");
  writeFileSync(join(dist, "sw.js"), "// worker");
  writeFileSync(join(dist, "manifest.json"), JSON.stringify({ name: "Toyon", theme_color: "#000000" }));
  writeFileSync(
    join(dist, "offline.html"),
    '<!doctype html><html lang="en" data-install="" data-port=""><title>off</title>',
  );
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "assets", "index-abc123.js"), "export default 1;");
  const serve = createFetch({
    token: "secret",
    shellDist: dist,
    version: "0",
    repos,
    attachments,
    archivedAttachment: () => null,
    worktreeFile: async () => null,
    looseFile: () => null,
    open: opts.open,
    clone: opts.clone,
    send: opts.send,
    branded: () => false,
    noteShellOrigin: () => {},
    remote: () => null,
    tailscale: () => null,
    origins: opts.origins,
    pairing: opts.pairing,
    managed: { source: null, hash: null },
    preview: () => null,
    frames,
    metrics: () => ({ lag: 0 }),
    session: { gone: () => false, fresh: async () => false },
    bootstrap: async () => ({}),
    manifestGround: () => "#222222",
    offline: () => ({ install: "npm", port: 4242 }),
    restart: async () => null,
    restartWait: () => ({ waiting: null, asking: [] }),
    grants: new GrantCodes(),
    trusted: () => [],
    mcp: opts.mcp,
    changelog: opts.changelog,
  });

  test("the manifest carries the chosen theme's colours, whatever the file on disk says", async () => {
    const r = await serve(req("/manifest.json"), srv());
    expect(r?.headers.get("cache-control")).toBe("no-store");
    expect(await r?.json()).toEqual({ name: "Toyon", theme_color: "#222222", background_color: "#222222" });
  });
  test("a phone that stands its theme on black asks for a black manifest", async () => {
    const r = await serve(req("/manifest.json?black=1"), srv());
    expect(await r?.json()).toEqual({ name: "Toyon", theme_color: "#000000", background_color: "#000000" });
  });
  test("the not-running page is told how this Toyon was installed and this daemon's port", async () => {
    const r = await serve(req("/offline.html"), srv());
    expect(r?.headers.get("cache-control")).toBe("no-store");
    expect(r?.headers.get("content-type")).toContain("text/html");
    const html = await r?.text();
    expect(html).toContain('data-install="npm"');
    expect(html).toContain('data-port="4242"');
  });
  test("a route falls back to index.html so the SPA can handle it", async () => {
    const r = await serve(req("/some/deep/route"), srv());
    expect(r?.status).toBe(200);
    expect(await r?.text()).toContain("<!doctype html>");
  });
  test("a hashed asset that is gone is 404, never index.html", async () => {
    // a rebuilt shell rotates every hashed name; HTML here would fail the open tab's module
    // import on MIME instead of status, and it could not tell a reload is the fix
    const r = await serve(req("/assets/MonacoDiff-old.js"), srv());
    expect(r?.status).toBe(404);
    expect(await r?.text()).not.toContain("doctype");
  });

  test("a hashed asset is immutable: the name cannot mean different bytes later", async () => {
    const r = await serve(req("/assets/index-abc123.js"), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("cache-control")).toContain("immutable");
  });

  // index.html is what maps hashes to the current build. Cached, a rebuilt daemon leaves the tab
  // booting an asset graph that is gone, and the stale-build screen's reload reads it again.
  test("index.html is never stored", async () => {
    const r = await serve(req("/"), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("cache-control")).toBe("no-store");
  });
  test("the SPA fallback is never stored either", async () => {
    const r = await serve(req("/some/deep/route"), srv());
    expect(r?.headers.get("cache-control")).toBe("no-store");
  });
  test("an unhashed file beside the shell is never stored", async () => {
    const r = await serve(req("/sw.js"), srv());
    expect(r?.status).toBe(200);
    expect(r?.headers.get("cache-control")).toBe("no-store");
  });
});

describe("/frame", () => {
  const https = { "x-forwarded-proto": "https" };
  const mint = (
    body: unknown,
    auth = "Bearer secret",
    f = fetch,
    host?: string,
    headers: Record<string, string> = {},
  ) =>
    f(
      req("/frame", {
        method: "POST",
        host,
        headers: { authorization: auth, "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      srv(),
    );

  test("no bearer is 401, and nothing is minted", async () => {
    const before = framed.length;
    expect((await mint({ worktreeId: "wt1", path: "docs/a b.html" }, "Bearer wrong"))?.status).toBe(401);
    expect(framed.length).toBe(before);
  });
  test("a worktree page is framed at the local origin, its path escaped, and the token nowhere in it", async () => {
    const r = await mint({ worktreeId: "wt1", path: "docs/a b.html" });
    expect(r?.status).toBe(200);
    expect(r?.headers.get("cache-control")).toBe("no-store");
    const body = (await r?.json()) as { url: string; ms: number };
    expect(body).toEqual({ url: `http://127.0.0.1:5555/${"c".repeat(22)}/docs/a%20b.html`, ms: 1000 });
    expect(body.url).not.toContain("secret");
    expect(framed.at(-1)).toEqual({ kind: "worktree", worktreeId: "wt1", path: "docs/a b.html" });
  });
  test("a granted file and text are sources too; anything else is 400", async () => {
    expect((await mint({ grantId: "g1" }))?.status).toBe(200);
    expect(framed.at(-1)).toEqual({ kind: "loose", grantId: "g1" });
    expect((await mint({ text: "<p>hi</p>" }))?.status).toBe(200);
    expect(framed.at(-1)).toEqual({ kind: "text", text: "<p>hi</p>" });
    expect((await mint({ worktreeId: "wt1" }))?.status).toBe(400);
    expect((await mint("nope"))?.status).toBe(400);
  });
  test("what the tickets refuse is 400 with their words", async () => {
    const r = await mint({ worktreeId: "wt1", path: "x.bin" });
    expect(r?.status).toBe(400);
    expect(await r?.text()).toBe("only an html page is rendered");
  });
  test("no frame origin is 503 with the reason", async () => {
    const f = createFetch({ ...opts, frames: { ...frames, origin: () => null } });
    const r = await mint({ text: "x" }, "Bearer secret", f);
    expect(r?.status).toBe(503);
    expect(await r?.text()).toBe("no frame origin is up");
  });
  test("a shell on the public name frames at the frame authority", async () => {
    const name = "toyon.example.com";
    const r = await mint({ text: "x" }, "Bearer secret", withRemote(name), name, https);
    expect(r?.status).toBe(200);
    expect(await r?.json()).toEqual({ url: `https://frames.${name}/${"c".repeat(22)}/page.html`, ms: 1000 });
  });
  test("the frame authority on the daemon's listener is the frame handler's, and nothing of toyon's, the agents' route included", async () => {
    const remote = withRemote("toyon.example.com");
    const r = await remote(req("/ws?token=secret", { host: "frames.toyon.example.com", headers: https }), srv());
    expect(r?.status).toBe(200);
    expect(await r?.text()).toBe("frame at https://frames.toyon.example.com");
    const before = mcpHits.length;
    const m = await remote(req("/mcp/wt1", { host: "frames.toyon.example.com", headers: https }), srv());
    expect(await m?.text()).toBe("frame at https://frames.toyon.example.com");
    expect(mcpHits.length).toBe(before);
  });
  test("a frame request that throws is a sandboxed 500, never the server's own error page", async () => {
    const f = createFetch({
      ...opts,
      remote: () => ({ host: "toyon.example.com", previews: "https://w{id}.toyon.example.com", front: "local" }),
      frames: {
        ...frames,
        handler: {
          fetch: async () => {
            throw new Error("disk on fire");
          },
        },
      },
    });
    const r = await f(req("/x", { host: "frames.toyon.example.com", headers: https }), srv());
    expect(r?.status).toBe(500);
    expect(r?.headers.get("content-security-policy")).toBe("sandbox");
  });
});
