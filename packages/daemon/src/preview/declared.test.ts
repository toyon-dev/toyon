import { afterAll, describe, expect, test } from "bun:test";
import { DECLARED_PATH, type DeclaredSource, parseDeclared, readDeclared } from "./declared.ts";

describe("parseDeclared", () => {
  test("an adapter's document names its paths, and a field it does not know is passed over", () => {
    expect(parseDeclared('{"toyon":"adapter","still":"/still.png","input":"/input"}')).toEqual({
      still: "/still.png",
      input: "/input",
    });
    expect(parseDeclared('{"toyon":"adapter","still":"/frame.jpg?scale=2","sound":"/sound","version":3}')).toEqual({
      still: "/frame.jpg?scale=2",
    });
    // an adapter that serves neither says so by naming neither
    expect(parseDeclared('{"toyon":"adapter"}')).toEqual({});
  });

  test("nothing is declared without the mark, whatever else the answer holds", () => {
    expect(parseDeclared('{"still":"/still.png","input":"/input"}')).toEqual({});
    expect(parseDeclared('{"toyon":"1.0","still":"/still.png"}')).toEqual({});
    expect(parseDeclared('{"toyon":true,"still":"/still.png"}')).toEqual({});
    expect(parseDeclared('[{"toyon":"adapter","still":"/still.png"}]')).toEqual({});
    expect(parseDeclared('"adapter"')).toEqual({});
    expect(parseDeclared("null")).toEqual({});
    expect(parseDeclared("<!doctype html><title>app</title>")).toEqual({});
    expect(parseDeclared("")).toEqual({});
  });

  test("a marked document that names a path which cannot be one is wrong as a whole", () => {
    const wrong = (doc: object) => "wrong" in parseDeclared(JSON.stringify({ toyon: "adapter", ...doc }));
    expect(wrong({ still: "still.png" })).toBe(true);
    expect(wrong({ still: "//elsewhere.example/still.png" })).toBe(true);
    expect(wrong({ still: "http://elsewhere.example/still.png" })).toBe(true);
    expect(wrong({ still: "/still.png", input: 7 })).toBe(true);
    expect(wrong({ still: null })).toBe(true);
    expect(wrong({ still: "/a still.png" })).toBe(true);
    expect(wrong({ still: `/${"a".repeat(2000)}` })).toBe(true);
    expect(parseDeclared('{"toyon":"adapter","input":"input"}')).toEqual({
      wrong: '"input" is not a path on the command\'s own port, starting with one slash',
    });
  });
});

describe("readDeclared", () => {
  const hung: Array<() => void> = [];
  const asked: Array<{ method: string; host: string | null; accept: string | null }> = [];
  const doc = { toyon: "adapter", still: "/still.png", input: "/input" };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req): Promise<Response> {
      const { pathname: path, port } = new URL(req.url);
      const json = (body: unknown, type = "application/json") =>
        new Response(typeof body === "string" ? body : JSON.stringify(body), { headers: { "content-type": type } });
      if (path === DECLARED_PATH) {
        asked.push({ method: req.method, host: req.headers.get("host"), accept: req.headers.get("accept") });
        return json(doc, "application/json; charset=utf-8");
      }
      // a dev server that sends its index page for a path it does not know
      if (path === "/spa") return json("<!doctype html><div id=root></div>", "text/html");
      // an API that answers any path with JSON of its own
      if (path === "/api") return json({ still: "/still.png", ok: true });
      // the right words under another content type, as a static server gives a file it cannot name
      if (path === "/text") return json(doc, "text/plain");
      if (path === "/missing") return new Response("not found", { status: 404 });
      if (path === "/error")
        return new Response(JSON.stringify(doc), { status: 500, headers: { "content-type": "application/json" } });
      if (path === "/moved") return Response.redirect(`http://127.0.0.1:${port}${DECLARED_PATH}`, 302);
      if (path === "/wrong") return json({ ...doc, input: "input" });
      if (path === "/long") return json({ ...doc, pad: "x".repeat(5000) });
      if (path === "/hang") {
        await new Promise<void>((resolve) => hung.push(resolve));
        return json(doc);
      }
      return new Response(null, { status: 404 });
    },
  });
  afterAll(() => {
    for (const release of hung) release();
    server.stop(true);
  });
  const at = (path: string): DeclaredSource => ({
    name: "web",
    url: `http://127.0.0.1:${server.port}${path}`,
    port: server.port ?? 0,
  });

  test("reads the document from the command itself, with a GET", async () => {
    expect(await readDeclared(at(DECLARED_PATH))).toEqual({ still: "/still.png", input: "/input" });
    expect(asked).toEqual([{ method: "GET", host: `localhost:${server.port}`, accept: "application/json" }]);
  });

  test("an answer that is no declaration declares nothing", async () => {
    for (const path of ["/spa", "/api", "/text", "/missing", "/error", "/wrong", "/long"]) {
      expect([path, await readDeclared(at(path))]).toEqual([path, {}]);
    }
  });

  test("a redirect is not followed", async () => {
    asked.length = 0;
    expect(await readDeclared(at("/moved"))).toEqual({});
    expect(asked).toEqual([]);
  });

  test("a command that does not answer has said nothing", async () => {
    expect(await readDeclared(at("/hang"), 50)).toBeNull();
    const closed = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
    const port = closed.port ?? 0;
    closed.stop(true);
    expect(await readDeclared({ name: "web", url: `http://127.0.0.1:${port}${DECLARED_PATH}`, port })).toBeNull();
  });
});
