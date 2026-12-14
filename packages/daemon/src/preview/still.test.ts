import { afterAll, describe, expect, test } from "bun:test";
import { IMAGE_MAX_BYTES } from "@toyon/shared";
import { imageSize, readStill, type StillSource } from "./still.ts";

/** a PNG as far as its header: the signature and the first chunk, which carries the size */
function png(width: number, height: number, pad = 0): Buffer {
  const head = Buffer.alloc(33 + pad);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "latin1");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return head;
}

/** a JPEG as far as its frame header, behind the application segment every encoder writes first */
function jpeg(width: number, height: number): Buffer {
  const app = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const frame = Buffer.alloc(19);
  frame.set([0xff, 0xc0, 0x00, 0x11, 8]);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app, frame]);
}

describe("imageSize", () => {
  test("a PNG and a JPEG, by their own bytes", () => {
    expect(imageSize(png(160, 144))).toEqual({ mimeType: "image/png", width: 160, height: 144 });
    expect(imageSize(jpeg(1388, 2182))).toEqual({ mimeType: "image/jpeg", width: 1388, height: 2182 });
    // a progressive frame is a frame too; a table that shares the marker's range is not one
    const progressive = jpeg(640, 480);
    progressive[progressive.indexOf(0xc0)] = 0xc2;
    expect(imageSize(progressive)?.width).toBe(640);
  });

  test("nothing else, whatever it is called", () => {
    expect(imageSize(Buffer.from("<!doctype html><title>still</title>"))).toBeNull();
    expect(imageSize(Buffer.from("GIF89a\x01\x00\x01\x00", "latin1"))).toBeNull();
    expect(imageSize(Buffer.alloc(0))).toBeNull();
    // cut off before its frame header
    expect(imageSize(jpeg(10, 10).subarray(0, 12))).toBeNull();
    expect(imageSize(png(10, 10).subarray(0, 20))).toBeNull();
  });
});

describe("readStill", () => {
  const hung: Array<() => void> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req): Promise<Response> {
      const { pathname: path, port } = new URL(req.url);
      const image = (body: Buffer, type = "image/png") =>
        new Response(new Uint8Array(body), { headers: { "content-type": type } });
      if (path === "/still.png") return image(png(160, 144));
      if (path === "/still.jpg") return image(jpeg(960, 540), "image/jpeg");
      // what the command says of its picture, beside it
      const noted = (note: string) =>
        new Response(new Uint8Array(png(160, 144)), { headers: { "content-type": "image/png", "x-toyon-note": note } });
      if (path === "/noted") return noted("The game as the open page has it.");
      if (path === "/noted-long") return noted(`  drawn\tfrom a cold start ${"x".repeat(400)}`);
      // written as UTF-8, which a header hands over a byte a character
      if (path === "/noted-utf8") return noted(Buffer.from("42 s old, à la carte").toString("latin1"));
      if (path === "/noted-latin1") return noted("café");
      if (path === "/noted-blank") return noted("   ");
      if (path === "/host") return image(req.headers.get("host") === `localhost:${port}` ? png(1, 1) : png(2, 2));
      if (path === "/moved") return Response.redirect("http://127.0.0.1:1/still.png", 302);
      if (path === "/page") return image(Buffer.from("<!doctype html><p>no picture here</p>"));
      if (path === "/huge") return image(png(4000, 300));
      if (path === "/empty") return image(png(0, 0));
      if (path === "/long") return image(png(10, 10, IMAGE_MAX_BYTES));
      if (path === "/unsized") {
        // more than the limit, in pieces and with no length up front
        const piece = new Uint8Array(1024 * 1024);
        let sent = 0;
        return new Response(
          new ReadableStream({
            pull(c) {
              if (sent++ === 0) c.enqueue(new Uint8Array(png(10, 10)));
              else if (sent < 9) c.enqueue(piece);
              else c.close();
            },
          }),
          { headers: { "content-type": "image/png" } },
        );
      }
      if (path === "/never") {
        await new Promise<void>((r) => hung.push(r));
        return new Response("late");
      }
      return new Response("not found", { status: 404 });
    },
  });
  afterAll(() => {
    for (const let_go of hung) let_go();
    void server.stop(true);
  });
  const at = (path: string): StillSource => ({
    name: "web",
    path,
    url: `http://127.0.0.1:${server.port}${path}`,
    port: server.port ?? 0,
  });
  const why = async (path: string, waitMs?: number) => {
    const r = await readStill(at(path), waitMs);
    return "failed" in r ? r.failed : `a picture ${r.width} by ${r.height}`;
  };

  test("a PNG and a JPEG come back with their type and size", async () => {
    const a = await readStill(at("/still.png"));
    expect(a).toMatchObject({ mimeType: "image/png", width: 160, height: 144 });
    expect("bytes" in a && a.bytes.equals(png(160, 144))).toBe(true);
    expect(await readStill(at("/still.jpg"))).toMatchObject({ mimeType: "image/jpeg", width: 960, height: 540 });
  });

  test("what the command says of its still, in the note header, comes with it as one line", async () => {
    expect(await readStill(at("/noted"))).toMatchObject({ width: 160, said: "The game as the open page has it." });
    const long = await readStill(at("/noted-long"));
    expect("said" in long && long.said).toStartWith("drawn from a cold start xxx");
    expect("said" in long && long.said).toHaveLength(300);
    expect(await readStill(at("/noted-utf8"))).toMatchObject({ said: "42 s old, à la carte" });
    expect(await readStill(at("/noted-latin1"))).toMatchObject({ said: "café" });
    // a still that says nothing, or nothing in print, has no words
    expect(await readStill(at("/noted-blank"))).not.toHaveProperty("said");
    expect(await readStill(at("/still.png"))).not.toHaveProperty("said");
  });

  test("the command is asked under the host name the proxy asks it under", async () => {
    expect(await why("/host")).toBe("a picture 1 by 1");
  });

  test("a redirect is refused and not followed", async () => {
    expect(await why("/moved")).toBe(
      "/moved on `web` answered with a redirect (302). A still is read from the command itself.",
    );
  });

  test("an answer that is no picture is refused, whatever type it claims", async () => {
    expect(await why("/page")).toBe("/page on `web` did not answer with a PNG or a JPEG.");
    expect(await why("/missing")).toBe("/missing on `web` answered 404.");
  });

  test("a picture too large to send an agent is refused, by its sides or by its bytes", async () => {
    expect(await why("/huge")).toBe("/huge on `web` is 4000 by 300 pixels. A picture can be 2576 on a side at most.");
    expect(await why("/empty")).toContain("is 0 by 0 pixels");
    expect(await why("/long")).toBe("/long on `web` is over 5.0 MB, the most a picture can be.");
    expect(await why("/unsized")).toBe("/unsized on `web` is over 5.0 MB, the most a picture can be.");
  });

  test("a command that does not answer is waited out, and one that is not there is said so", async () => {
    expect(await why("/never", 150)).toBe("/never on `web` did not answer within 0.15 seconds.");
    const gone: StillSource = { name: "web", path: "/still.png", url: "http://127.0.0.1:1/still.png", port: 1 };
    expect(await readStill(gone)).toEqual({ failed: "/still.png on `web` could not be reached." });
  });
});
