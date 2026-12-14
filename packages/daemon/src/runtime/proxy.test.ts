import { describe, expect, test } from "bun:test";
import { brotliCompressSync, zstdCompressSync } from "node:zlib";
import type { Remote } from "@toyon/shared";
import { GrantCodes } from "../core/grants.ts";
import { previewGrant } from "../core/remote.ts";
import { listenPreview, startProxy } from "./proxy.ts";

// A real upstream that compresses, because the bug only appears when fetch() decodes a body and
// the upstream's content-encoding survives onto the response the browser gets.
function upstream(body: string, contentType: string) {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      return new Response(Bun.gzipSync(new TextEncoder().encode(body)), {
        headers: { "content-type": contentType, "content-encoding": "gzip" },
      });
    },
  });
}

// startProxy reports the port it was asked for, so pick a free one rather than passing 0
function freePort(): number {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const p = s.port ?? 0;
  s.stop(true);
  return p;
}

/** the one-time codes a shell on another machine spends to open a preview on a port here */
const codes = new GrantCodes();

function proxyTo(port: number, remote: Remote | null = null) {
  return startProxy({
    port: freePort(),
    hostname: "127.0.0.1",
    remote: () => remote,
    gate: () => remote && { grant: previewGrant("secret"), host: remote.host, redeem: (code) => codes.redeem(code) },
    bridgeScript: () => "",
    getTarget: () => ({ port, host: "127.0.0.1" }),
  });
}

/** an upstream that either takes websockets (greeting on open, echoing after) or refuses them the
 * way an app with an auth check does */
function wsUpstream(accept: boolean) {
  return Bun.serve<undefined, string>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      if (!accept) return new Response("unauthorized", { status: 401 });
      if (srv.upgrade(req)) return undefined as unknown as Response;
      return new Response("upgrade failed", { status: 400 });
    },
    websocket: {
      open(ws) {
        ws.send("greeting");
      },
      message(ws, m) {
        ws.send(`echo:${String(m)}`);
      },
    },
  });
}

describe("preview proxy", () => {
  test("a compressed asset arrives decodable: the body is what its header says it is", async () => {
    const js = `console.log(${JSON.stringify("x".repeat(5000))});`;
    const up = upstream(js, "application/javascript");
    const proxy = proxyTo(up.port ?? 0);
    try {
      const res = await fetch(`http://127.0.0.1:${proxy.port}/app.js`, {
        headers: { "accept-encoding": "gzip, deflate, br" },
      });
      // Claiming gzip over a decoded body is what makes a browser discard the resource: the
      // client here decodes by the header, so reading the script back is the proof they agree.
      expect(res.headers.get("content-encoding")).toBe("gzip");
      expect(await res.text()).toBe(js);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  test("html still gets the bridge injected and loses its stale encoding header", async () => {
    const up = upstream("<html><head></head><body>hi</body></html>", "text/html; charset=utf-8");
    const proxy = proxyTo(up.port ?? 0);
    try {
      const res = await fetch(`http://127.0.0.1:${proxy.port}/`, {
        headers: { "accept-encoding": "gzip, deflate, br" },
      });
      expect(res.headers.get("content-encoding")).toBeNull();
      expect(await res.text()).toContain("hi");
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  describe("what the app sends compressed", () => {
    const text = `console.log(${JSON.stringify("x".repeat(20_000))});`;
    const raw = new TextEncoder().encode(text);
    /** an app that serves one script in the encoding its path names, and says what it was asked */
    function app() {
      const asked: Array<string | null> = [];
      const packed: Record<string, [string, Uint8Array]> = {
        "/br.js": ["br", brotliCompressSync(raw)],
        "/gzip.js": ["gzip", Bun.gzipSync(raw)],
        "/zstd.js": ["zstd", zstdCompressSync(raw)],
      };
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch(req) {
          const path = new URL(req.url).pathname;
          asked.push(req.headers.get("accept-encoding"));
          const page = path.endsWith(".html");
          const [encoding, body] = packed[page ? path.replace(".html", ".js") : path] ?? ["", raw];
          const bytes = page ? compress(encoding, "<html><head></head><body>hi</body></html>") : body;
          // a copy on a buffer of its own, which is what a response body is typed to take
          return new Response(new Uint8Array(bytes), {
            headers: {
              "content-type": page ? "text/html" : "text/javascript",
              ...(encoding ? { "content-encoding": encoding } : {}),
            },
          });
        },
      });
      return { server, asked };
    }
    const compress = (encoding: string, html: string): Uint8Array => {
      const bytes = new TextEncoder().encode(html);
      if (encoding === "br") return brotliCompressSync(bytes);
      if (encoding === "zstd") return zstdCompressSync(bytes);
      return encoding === "gzip" ? Bun.gzipSync(bytes) : bytes;
    };
    /** the answer as it travelled: its bytes not decoded on the way in */
    const get = (port: number, path: string, accept?: string) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        decompress: false,
        headers: accept ? { "accept-encoding": accept } : {},
      });

    test("a script reaches the browser byte for byte, with its encoding and its length", async () => {
      const { server } = app();
      const proxy = proxyTo(server.port ?? 0);
      try {
        for (const [path, encoding] of [
          ["/br.js", "br"],
          ["/gzip.js", "gzip"],
          ["/zstd.js", "zstd"],
        ] as const) {
          const direct = await get(server.port ?? 0, path, "gzip, deflate, br, zstd");
          const res = await get(proxy.port, path, "gzip, deflate, br, zstd");
          expect([path, res.headers.get("content-encoding")]).toEqual([path, encoding]);
          const sent = new Uint8Array(await direct.arrayBuffer());
          expect(new Uint8Array(await res.arrayBuffer())).toEqual(sent);
          expect(res.headers.get("content-length")).toBe(String(sent.byteLength));
          expect(sent.byteLength).toBeLessThan(raw.byteLength);
        }
        // and a browser that decodes it reads the script
        const read = await fetch(`http://127.0.0.1:${proxy.port}/br.js`, { headers: { "accept-encoding": "br" } });
        expect(await read.text()).toBe(text);
      } finally {
        proxy.stop();
        server.stop(true);
      }
    });

    test("a file too large to arrive in one read still goes out with its length; a stream stays a stream", async () => {
      // bytes that do not compress, so the size on the wire is the size made
      const big = new Uint8Array(3 * 1024 * 1024);
      for (let at = 0; at < big.length; at += 65_536) crypto.getRandomValues(big.subarray(at, at + 65_536));
      // the stream's second piece waits on the test, which lets it go only once the first has
      // arrived: a proxy that held the body whole would never deliver the first
      let release = () => {};
      const held = new Promise<void>((r) => {
        release = r;
      });
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch(req) {
          if (new URL(req.url).pathname === "/build.data")
            return new Response(big, { headers: { "content-type": "application/octet-stream" } });
          const said = new ReadableStream({
            async start(c) {
              c.enqueue(new TextEncoder().encode("one\n"));
              await held;
              c.enqueue(new TextEncoder().encode("two\n"));
              c.close();
            },
          });
          return new Response(said, { headers: { "content-type": "text/event-stream" } });
        },
      });
      const proxy = proxyTo(server.port ?? 0);
      try {
        const file = await get(proxy.port, "/build.data");
        expect(file.headers.get("content-length")).toBe(String(big.byteLength));
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(big);
        const events = await get(proxy.port, "/events");
        const reader = events.body!.getReader();
        const first = await reader.read();
        expect(new TextDecoder().decode(first.value)).toBe("one\n");
        release();
        const second = await reader.read();
        expect(new TextDecoder().decode(second.value)).toBe("two\n");
      } finally {
        release();
        proxy.stop();
        server.stop(true);
      }
    });

    test("the app is asked for what the browser offered, less what the proxy could not undo", async () => {
      const { server, asked } = app();
      const proxy = proxyTo(server.port ?? 0);
      try {
        await get(proxy.port, "/plain.js", "gzip;q=0.8, sdch, br, compress");
        await get(proxy.port, "/plain.js");
        await get(proxy.port, "/plain.js", "sdch");
        expect(asked).toEqual(["gzip;q=0.8, br", null, null]);
      } finally {
        proxy.stop();
        server.stop(true);
      }
    });

    test("a page is read whatever it was packed in, gets the bridge, and goes out plain", async () => {
      const { server } = app();
      const proxy = proxyTo(server.port ?? 0);
      try {
        for (const path of ["/br.html", "/gzip.html", "/zstd.html", "/plain.html"]) {
          const res = await get(proxy.port, path, "gzip, br, zstd");
          expect([path, res.headers.get("content-encoding")]).toEqual([path, null]);
          const html = await res.text();
          expect([path, html]).toEqual([
            path,
            '<html><head><script src="/__toyon/bridge.js"></script></head><body>hi</body></html>',
          ]);
        }
      } finally {
        proxy.stop();
        server.stop(true);
      }
    });

    test("a page in an encoding the proxy cannot undo goes through as sent, without the bridge", async () => {
      const sent = new TextEncoder().encode("not really compressed");
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () => new Response(sent, { headers: { "content-type": "text/html", "content-encoding": "compress" } }),
      });
      const proxy = proxyTo(server.port ?? 0);
      try {
        const res = await get(proxy.port, "/", "gzip");
        expect(res.headers.get("content-encoding")).toBe("compress");
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(sent);
      } finally {
        proxy.stop();
        server.stop(true);
      }
    });
  });

  describe("the address the browser asked", () => {
    /** an app that answers with the headers it received */
    const echo = () =>
      Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: (req) => Response.json({ host: req.headers.get("host"), forwarded: req.headers.get("forwarded") }),
      });

    test("the app keeps a Host it knows and is told the address that reached it", async () => {
      const up = echo();
      const proxy = proxyTo(up.port ?? 0);
      try {
        const said = await (await fetch(`http://127.0.0.1:${proxy.port}/`)).json();
        expect(said).toEqual({
          host: `localhost:${up.port}`,
          forwarded: `host="127.0.0.1:${proxy.port}";proto=http`,
        });
      } finally {
        proxy.stop();
        up.stop(true);
      }
    });

    test("a front's word on the scheme is kept, and a front that already said where it came from is left alone", async () => {
      const up = echo();
      const proxy = proxyTo(up.port ?? 0);
      try {
        const at = `http://127.0.0.1:${proxy.port}/`;
        const tls = await (await fetch(at, { headers: { "x-forwarded-proto": "https" } })).json();
        expect(tls.forwarded).toBe(`host="127.0.0.1:${proxy.port}";proto=https`);
        const fronted = await (
          await fetch(at, { headers: { forwarded: 'host="phone.example.test";proto=https' } })
        ).json();
        expect(fronted.forwarded).toBe('host="phone.example.test";proto=https');
      } finally {
        proxy.stop();
        up.stop(true);
      }
    });
  });

  // Chrome keys an origin's process placement once per browsing context group, by the first
  // document it loads from the origin, so the header has to be on the placeholder and on every
  // answer the app gives, not only its HTML.
  test("every document the preview serves asks Chrome for its own process", async () => {
    const up = upstream("<html><head></head><body>hi</body></html>", "text/html; charset=utf-8");
    const proxy = proxyTo(up.port ?? 0);
    const waiting = startProxy({
      port: freePort(),
      hostname: "127.0.0.1",
      remote: () => null,
      gate: () => null,
      bridgeScript: () => "",
      getTarget: () => null,
    });
    try {
      const page = await fetch(`http://127.0.0.1:${proxy.port}/`);
      expect(page.headers.get("origin-agent-cluster")).toBe("?1");
      const asset = await fetch(`http://127.0.0.1:${proxy.port}/data.json`);
      expect(asset.headers.get("origin-agent-cluster")).toBe("?1");
      const placeholder = await fetch(`http://127.0.0.1:${waiting.port}/`);
      expect(placeholder.status).toBe(503);
      expect(placeholder.headers.get("origin-agent-cluster")).toBe("?1");
    } finally {
      proxy.stop();
      waiting.stop();
      up.stop(true);
    }
  });

  // An open that closes reads as success to every reconnecting client: it resets the backoff and
  // the retry becomes a hot loop, with whatever it sent in between dropped in the proxy.
  test("a websocket the app refuses fails the handshake instead of opening first", async () => {
    const up = wsUpstream(false);
    const proxy = proxyTo(up.port ?? 0);
    const seen: string[] = [];
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/socket`);
      const done = Promise.withResolvers<void>();
      ws.onopen = () => seen.push("open");
      ws.onerror = () => {
        seen.push("error");
        done.resolve();
      };
      ws.onclose = () => {
        seen.push("close");
        done.resolve();
      };
      const bail = setTimeout(() => done.resolve(), 3000);
      await done.promise;
      clearTimeout(bail);
      ws.close();
      expect(seen).not.toContain("open");
      expect(seen.length).toBeGreaterThan(0);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  test("an upstream that sets the grant cookie cannot overwrite it; its own cookies still reach the browser", async () => {
    const up = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response("ok", {
          headers: [
            ["set-cookie", "toyon_preview=stolen; Path=/"],
            ["set-cookie", "sid=1; Path=/"],
          ],
        }),
    });
    const proxy = proxyTo(up.port ?? 0);
    try {
      const res = await fetch(`http://127.0.0.1:${proxy.port}/`);
      expect(res.headers.getSetCookie()).toEqual(["sid=1; Path=/"]);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  test("an accepted websocket bridges both ways, including what the upstream says on connect", async () => {
    const up = wsUpstream(true);
    const proxy = proxyTo(up.port ?? 0);
    const got: string[] = [];
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/socket`);
      const done = Promise.withResolvers<void>();
      // the greeting is sent before this client's handshake finishes: it only arrives if the
      // proxy held it while the browser side was still connecting
      ws.onmessage = (e) => {
        got.push(String(e.data));
        if (got.length === 2) done.resolve();
      };
      ws.onopen = () => ws.send("ping");
      ws.onerror = () => done.resolve();
      const bail = setTimeout(() => done.resolve(), 3000);
      await done.promise;
      clearTimeout(bail);
      ws.close();
      expect(got).toEqual(["greeting", "echo:ping"]);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });
});

// A request to a sleeping worktree wakes it. The proxy tells the runtime a request came in and,
// with no target yet, waits for one, so the page that woke the worktree is answered by the app
// rather than by a placeholder it then has to refresh out of.
describe("what a preview draws its own picture with", () => {
  /** another site: an image with no CORS headers, a page, and a body far past the cap */
  function elsewhere() {
    return Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/photo.png") return new Response("png-bytes", { headers: { "content-type": "image/png" } });
        if (path === "/huge.png")
          return new Response(new Uint8Array(11 * 1024 * 1024), { headers: { "content-type": "image/png" } });
        return new Response("<p>private</p>", { headers: { "content-type": "text/html" } });
      },
    });
  }
  const page = { "sec-fetch-site": "same-origin" };

  function proxyWith(shot: string | null) {
    return startProxy({
      port: freePort(),
      hostname: "127.0.0.1",
      remote: () => null,
      gate: () => null,
      bridgeScript: () => "",
      shotScript: () => shot,
      getTarget: () => null,
    });
  }

  test("the renderer is served where the bridge asks for it, and is missing where it was not built", async () => {
    const built = proxyWith("/* shot */");
    const bare = proxyWith(null);
    try {
      const res = await fetch(`http://127.0.0.1:${built.port}/__toyon/shot.js`);
      expect(res.headers.get("content-type")).toBe("text/javascript");
      expect(await res.text()).toBe("/* shot */");
      expect((await fetch(`http://127.0.0.1:${bare.port}/__toyon/shot.js`)).status).toBe(404);
    } finally {
      built.stop();
      bare.stop();
    }
  });

  test("an image from another site is fetched for the page, as an image and nothing more", async () => {
    const other = elsewhere();
    const proxy = proxyWith(null);
    const ask = (target: string, headers: Record<string, string> = page) =>
      fetch(`http://127.0.0.1:${proxy.port}/__toyon/image?u=${encodeURIComponent(target)}`, { headers });
    try {
      const got = await ask(`http://127.0.0.1:${other.port}/photo.png`);
      expect(got.status).toBe(200);
      expect(got.headers.get("content-type")).toBe("image/png");
      expect(got.headers.get("content-security-policy")).toContain("sandbox");
      expect(await got.text()).toBe("png-bytes");
      // what is not an image stays where it is: this is not a way to read another site's pages
      expect((await ask(`http://127.0.0.1:${other.port}/account`)).status).toBe(415);
      expect((await ask(`http://127.0.0.1:${other.port}/huge.png`)).status).toBe(413);
      expect((await ask("file:///etc/hosts")).status).toBe(400);
      expect((await ask("not a url")).status).toBe(400);
    } finally {
      proxy.stop();
      other.stop(true);
    }
  });

  test("only the page itself may ask: another site's image tag pointed here is refused", async () => {
    const other = elsewhere();
    const proxy = proxyWith(null);
    const target = encodeURIComponent(`http://127.0.0.1:${other.port}/photo.png`);
    try {
      const others: Record<string, string>[] = [
        {},
        { "sec-fetch-site": "cross-site" },
        { "sec-fetch-site": "same-site" },
      ];
      for (const headers of others) {
        const res = await fetch(`http://127.0.0.1:${proxy.port}/__toyon/image?u=${target}`, { headers });
        expect(res.status).toBe(403);
      }
      const posted = await fetch(`http://127.0.0.1:${proxy.port}/__toyon/image?u=${target}`, {
        method: "POST",
        headers: page,
      });
      expect(posted.status).toBe(403);
    } finally {
      proxy.stop();
      other.stop(true);
    }
  });
});

describe("preview proxy waking", () => {
  const plain = () =>
    Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("app", { headers: { "content-type": "text/plain" } }),
    });

  test("a target that arrives while the proxy waits answers the request that asked for it", async () => {
    const up = plain();
    let target: { port: number; host: string } | null = null;
    const requests: number[] = [];
    const proxy = startProxy({
      port: freePort(),
      hostname: "127.0.0.1",
      remote: () => null,
      gate: () => null,
      bridgeScript: () => "",
      getTarget: () => target,
      onRequest: () => requests.push(Date.now()),
      ready: async () => {
        await Bun.sleep(100);
        target = { port: up.port ?? 0, host: "127.0.0.1" };
        return target;
      },
    });
    try {
      const res = await fetch(`http://127.0.0.1:${proxy.port}/`);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("app");
      expect(requests).toHaveLength(1);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  test("a wait that gives up answers the placeholder", async () => {
    const proxy = startProxy({
      port: freePort(),
      hostname: "127.0.0.1",
      remote: () => null,
      gate: () => null,
      bridgeScript: () => "",
      getTarget: () => null,
      ready: async () => null,
    });
    try {
      const res = await fetch(`http://127.0.0.1:${proxy.port}/`);
      expect(res.status).toBe(503);
      expect(await res.text()).toContain("starting dev server");
    } finally {
      proxy.stop();
    }
  });

  test("a page load counts as a request; a websocket upgrade and Vite's ping do not", async () => {
    const up = wsUpstream(true);
    let requests = 0;
    let readied = 0;
    const proxy = startProxy({
      port: freePort(),
      hostname: "127.0.0.1",
      remote: () => null,
      gate: () => null,
      bridgeScript: () => "",
      getTarget: () => ({ port: up.port ?? 0, host: "127.0.0.1" }),
      onRequest: () => requests++,
      ready: async () => {
        readied++;
        return null;
      },
    });
    try {
      await fetch(`http://127.0.0.1:${proxy.port}/`);
      expect(requests).toBe(1);
      await fetch(`http://127.0.0.1:${proxy.port}/`, { headers: { accept: "text/x-vite-ping" } });
      expect(requests).toBe(1);
      const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/socket`);
      await new Promise<void>((r) => {
        ws.onopen = () => r();
        ws.onerror = () => r();
        setTimeout(r, 2000);
      });
      ws.close();
      expect(requests).toBe(1);
      // a target was there every time, so nothing waited
      expect(readied).toBe(0);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });
});

// A front that cannot hold a wildcard certificate (tailscale serve, *.fly.dev) forwards each preview
// port as the public name at that port. The port gets the same rules as the daemon's own listener.
describe("preview port behind a port-addressed front", () => {
  const remote: Remote = {
    host: "box.tail1234.ts.net",
    previews: "https://box.tail1234.ts.net:{port}",
    front: "local",
  };
  const grant = previewGrant("secret");
  const through = (proxyPort: number, extra: Record<string, string> = {}) => ({
    host: `box.tail1234.ts.net:${proxyPort}`,
    "x-forwarded-proto": "https",
    ...extra,
  });
  const cookieEcho = () =>
    Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) =>
        new Response(`cookie=${req.headers.get("cookie")}`, { headers: { "content-type": "text/plain" } }),
    });

  test("without the grant, or with a stale one, the preview is refused", async () => {
    const up = cookieEcho();
    const proxy = proxyTo(up.port ?? 0, remote);
    try {
      const bare = await fetch(`http://127.0.0.1:${proxy.port}/`, { headers: through(proxy.port) });
      expect(bare.status).toBe(403);
      const stale = await fetch(`http://127.0.0.1:${proxy.port}/`, {
        headers: through(proxy.port, { cookie: `toyon_preview=${previewGrant("old")}` }),
      });
      expect(stale.status).toBe(403);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  test("a second listener on a forwarded port is the same page, each port under its own rule", async () => {
    const up = cookieEcho();
    // the worktree's own port, and the one the front forwards beside it
    const proxy = proxyTo(up.port ?? 0, remote);
    const front = listenPreview(proxy.handler, {
      port: freePort(),
      hostname: "127.0.0.1",
      remote: () => remote,
      gate: () => ({ grant, host: remote.host, redeem: (code) => codes.redeem(code) }),
    });
    try {
      // the shell on this machine frames the own port by its loopback name, with no grant
      const here = await fetch(`http://127.0.0.1:${proxy.port}/`);
      expect(here.status).toBe(200);
      expect(await here.text()).toBe("cookie=null");
      // another device comes in under the public name on the forwarded port, and needs the grant
      expect((await fetch(`http://127.0.0.1:${front.port}/`, { headers: through(front.port) })).status).toBe(403);
      const there = await fetch(`http://127.0.0.1:${front.port}/`, {
        headers: through(front.port, { cookie: `sid=1; toyon_preview=${grant}` }),
      });
      expect(there.status).toBe(200);
      expect(await there.text()).toBe("cookie=sid=1");
      // the forwarded listener going leaves the own port answering
      front.stop();
      expect((await fetch(`http://127.0.0.1:${proxy.port}/`)).status).toBe(200);
    } finally {
      front.stop();
      proxy.stop();
      up.stop(true);
    }
  });

  test("with the grant it is the app, and the app never sees the grant", async () => {
    const up = cookieEcho();
    const proxy = proxyTo(up.port ?? 0, remote);
    try {
      const res = await fetch(`http://127.0.0.1:${proxy.port}/`, {
        headers: through(proxy.port, { cookie: `sid=1; toyon_preview=${grant}` }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("cookie=sid=1");
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  test("a one-time code in the address becomes the cookie on this port, and the address loses it", async () => {
    const up = cookieEcho();
    const proxy = proxyTo(up.port ?? 0, remote);
    try {
      const { code } = codes.mint();
      const res = await fetch(`http://127.0.0.1:${proxy.port}/app?x=1&toyon_grant=${code}`, {
        headers: through(proxy.port, { "sec-fetch-site": "cross-site" }),
        redirect: "manual",
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/app?x=1");
      const cookie = res.headers.get("set-cookie") ?? "";
      expect(cookie).toContain(`toyon_preview=${grant}`);
      expect(cookie).toContain("Partitioned");
      // spent: the same code opens nothing a second time
      const again = await fetch(`http://127.0.0.1:${proxy.port}/app?toyon_grant=${code}`, {
        headers: through(proxy.port),
        redirect: "manual",
      });
      expect(again.status).toBe(403);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  test("a front that sends the port in x-forwarded-port rather than Host still reaches the app with the grant", async () => {
    const up = cookieEcho();
    const proxy = proxyTo(up.port ?? 0, remote);
    try {
      const headers = {
        host: "box.tail1234.ts.net",
        "x-forwarded-port": String(proxy.port),
        "x-forwarded-proto": "https",
      };
      expect((await fetch(`http://127.0.0.1:${proxy.port}/`, { headers })).status).toBe(403);
      const res = await fetch(`http://127.0.0.1:${proxy.port}/`, {
        headers: { ...headers, cookie: `toyon_preview=${grant}` },
      });
      expect(res.status).toBe(200);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  test("the name over plain http is refused, and the shell on this machine still frames it by loopback", async () => {
    const up = cookieEcho();
    const proxy = proxyTo(up.port ?? 0, remote);
    try {
      const plain = await fetch(`http://127.0.0.1:${proxy.port}/`, {
        headers: { host: `box.tail1234.ts.net:${proxy.port}`, cookie: `toyon_preview=${grant}` },
      });
      expect(plain.status).toBe(403);
      const local = await fetch(`http://127.0.0.1:${proxy.port}/`);
      expect(local.status).toBe(200);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });

  test("a websocket without the grant is refused before the upstream is dialled", async () => {
    let dialled = false;
    const up = Bun.serve<undefined, string>({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req, srv) {
        dialled = true;
        return srv.upgrade(req) ? (undefined as unknown as Response) : new Response("no", { status: 400 });
      },
      websocket: { message() {} },
    });
    const proxy = proxyTo(up.port ?? 0, remote);
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/socket`, { headers: through(proxy.port) } as never);
      const opened = await new Promise<boolean>((resolve) => {
        ws.onopen = () => resolve(true);
        ws.onerror = () => resolve(false);
        ws.onclose = () => resolve(false);
        setTimeout(() => resolve(false), 3000);
      });
      ws.close();
      expect(opened).toBe(false);
      expect(dialled).toBe(false);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });
});
