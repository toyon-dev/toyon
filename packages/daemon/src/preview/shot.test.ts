import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHOT_TOOL, type ShotAsk } from "@toyon/shared";
import { UploadStore } from "../agent/uploads.ts";
import { Hub, type ShotAudience } from "../core/hub.ts";
import { PageErrorService } from "./errors.ts";
import { ShotTool } from "./shot.ts";
import type { Still, StillSource } from "./still.ts";

// The `screenshot` tool: the daemon draws nothing itself, so the whole of it is who gets asked,
// in which order, whose answer counts, and what the agent is told when no picture comes.

const PNG = Buffer.from("\x89PNG\r\n\x1a\n a picture", "latin1");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SOURCE: StillSource = { name: "web", path: "/still.png", url: "http://127.0.0.1:4100/still.png", port: 4100 };
const STILL: Still = { bytes: PNG, mimeType: "image/png", width: 160, height: 144 };

function setup(
  o: {
    /** how many tabs have the row on screen, and how many more are open on something else */
    viewers?: number;
    others?: number;
    waitMs?: number;
    /** what the preview command says of a still of its own, and what reading it gives */
    still?: StillSource | "down" | null;
    read?: Still | { failed: string };
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "toyon-shot-"));
  dirs.push(dir);
  const hub = new Hub();
  const uploads = new UploadStore(dir);
  const asks: Array<[string, ShotAsk, ShotAudience]> = [];
  const world = { viewers: o.viewers ?? 1, others: o.others ?? 0 };
  // the tabs, as the socket layer stands for them: an ask goes to one audience and is counted
  hub.on("shotAsk", (worktreeId, ask, to, sent) => {
    const tabs = to === "showing" ? world.viewers : world.others;
    if (tabs > 0) asks.push([worktreeId, ask, to]);
    sent(tabs);
  });
  const reads: StillSource[] = [];
  // what the page threw, as the shell would forward it
  const errors = new PageErrorService({ hub, known: (id) => id === "w1" });
  const tool = new ShotTool({
    hub,
    known: (id) => id === "w1",
    uploads,
    still: () => o.still ?? null,
    errors,
    readStill: async (src) => {
      reads.push(src);
      return o.read ?? STILL;
    },
    waitMs: o.waitMs,
  });
  /** a tab's picture, uploaded the way the shell uploads one */
  const drawn = async () => (await uploads.put("image", "image/png", [PNG])).upload;
  const taken = (ask: string, upload: string, leftOut: string[] = [], fresh = false) =>
    tool.taken({ ask, upload, page: "/settings", fresh, width: 1400, height: 900, leftOut });
  return { tool, uploads, asks, world, drawn, taken, dir, reads, errors };
}

/** the ask a call has sent, once it has */
async function sent(asks: Array<[string, ShotAsk, ShotAudience]>, n = 1): Promise<ShotAsk> {
  for (let i = 0; i < 50 && asks.length < n; i++) await new Promise((r) => setTimeout(r, 1));
  return asks[n - 1]![1];
}

describe("ShotTool", () => {
  test("the description says nothing of what is open right now, since it is read once a session", () => {
    const { tool, world } = setup();
    expect(tool.tool("w1").name).toBe(SHOT_TOOL);
    const said = tool.tool("w1").description;
    world.viewers = 0;
    expect(tool.tool("w1").description).toBe(said);
    expect(said).not.toContain("Right now");
  });

  test("the tabs showing the row are asked, and the first picture is the answer", async () => {
    const { tool, asks, drawn, taken, uploads, dir } = setup();
    const call = tool.call("w1", { full: true, path: "/settings" });
    const ask = await sent(asks);
    expect(asks[0]![0]).toBe("w1");
    expect(ask).toEqual({ ask: ask.ask, full: true, path: "/settings" });
    const upload = await drawn();
    await taken(ask.ask, upload, ["a frame from another site", "a backdrop blur"]);
    expect(await call).toEqual({
      text: "The whole page of the preview at /settings, 1400 by 900 pixels. Not in the picture: a frame from another site, a backdrop blur. That is what the page could not draw of itself, and no fault in the page.",
      images: [{ data: PNG.toString("base64"), mimeType: "image/png" }],
    });
    // the upload was only ever the way in: nothing is left of it
    expect(uploads.path(upload)).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a picture of the part on screen with nothing left out says only what it is", async () => {
    const { tool, asks, drawn, taken } = setup();
    const call = tool.call("w1", {});
    const ask = await sent(asks);
    expect(ask).toEqual({ ask: ask.ask });
    await taken(ask.ask, await drawn());
    expect((await call).text).toBe("The part on screen of the preview at /settings, 1400 by 900 pixels.");
  });

  test("a picture of a page loaded in a frame of its own says the person's preview did not move", async () => {
    const { tool, asks, drawn, taken } = setup();
    const call = tool.call("w1", { path: "/settings", width: 390 });
    const ask = await sent(asks);
    expect(ask).toEqual({ ask: ask.ask, path: "/settings", width: 390 });
    await taken(ask.ask, await drawn(), ["a backdrop blur"], true);
    expect((await call).text).toBe(
      "The first screen, laid out 390 wide, of the preview at /settings, 1400 by 900 pixels. It was loaded for this picture in a frame the person does not see: their own preview has not moved, and nothing they typed or opened is in the picture. A press is made in their preview, so nothing in this picture can be pressed until press sends it there with do: go. Not in the picture: a backdrop blur. That is what the page could not draw of itself, and no fault in the page.",
    );
  });

  test("a picture of a page that threw says what it has thrown since it loaded, after what it says of the picture", async () => {
    const { tool, asks, drawn, taken, errors } = setup();
    errors.report("w1", "the page before's");
    // the page loaded: what the one before threw went with the load
    errors.loaded("w1");
    const call = tool.call("w1", {});
    const ask = await sent(asks);
    errors.report("w1", "theme is not defined (src/Settings.tsx:12)");
    errors.report("w1", "unhandled rejection: TypeError: Failed to fetch");
    await taken(ask.ask, await drawn(), ["a frame from another site"]);
    expect((await call).text).toBe(
      [
        "The part on screen of the preview at /settings, 1400 by 900 pixels. Not in the picture: a frame from another site. That is what the page could not draw of itself, and no fault in the page.",
        "The preview has thrown since it last loaded:",
        "- theme is not defined (src/Settings.tsx:12)",
        "- unhandled rejection: TypeError: Failed to fetch",
      ].join("\n"),
    );
    // it is what the page holds, so the next picture says it again, until the page loads
    const again = tool.call("w1", {});
    await taken((await sent(asks, 2)).ask, await drawn());
    expect((await again).text).toContain("\n- theme is not defined (src/Settings.tsx:12)\n");
    // a page loaded in a frame of its own is not the one that threw them
    const apart = tool.call("w1", { path: "/settings" });
    await taken((await sent(asks, 3)).ask, await drawn(), [], true);
    expect((await apart).text).not.toContain("thrown");
    errors.loaded("w1");
    const clean = tool.call("w1", {});
    await taken((await sent(asks, 4)).ask, await drawn());
    expect((await clean).text).toBe("The part on screen of the preview at /settings, 1400 by 900 pixels.");
  });

  test("with no tab open nobody is asked and the answer says why", async () => {
    const { tool, asks } = setup({ viewers: 0 });
    const r = await tool.call("w1", {});
    expect(r.isError).toBe(true);
    expect(r.text).toBe(
      "Toyon is not open in any browser tab, so there is no page to draw: the picture is drawn in the person's browser. Go on without it, and say so if the look mattered.",
    );
    expect(r.images).toBeUndefined();
    expect(asks).toEqual([]);
  });

  test("with no tab showing the row, the tabs open on something else are asked and one draws it", async () => {
    const { tool, asks, drawn, taken } = setup({ viewers: 0, others: 2 });
    const call = tool.call("w1", { path: "/settings" });
    const ask = await sent(asks);
    expect(asks).toEqual([["w1", { ask: ask.ask, path: "/settings" }, "others"]]);
    tool.failed(ask.ask, "There is no picture: this tab cannot draw that preview.");
    await taken(ask.ask, await drawn());
    expect((await call).text).toBe("The part on screen of the preview at /settings, 1400 by 900 pixels.");
  });

  test("a tab showing the row that draws nothing leaves the other tabs to draw it", async () => {
    const { tool, asks, drawn, taken } = setup({ viewers: 1, others: 1 });
    const call = tool.call("w1", {});
    const first = await sent(asks);
    tool.failed(first.ask, "There is no picture: this tab cannot draw that preview.");
    const second = await sent(asks, 2);
    expect(asks.map(([, , to]) => to)).toEqual(["showing", "others"]);
    // a round of its own: an answer to the first no longer counts for anything
    expect(second.ask).not.toBe(first.ask);
    await taken(second.ask, await drawn());
    expect((await call).images).toHaveLength(1);
  });

  test("every tab drawing nothing ends on what the last of them said", async () => {
    const { tool, asks } = setup({ viewers: 1, others: 1 });
    const call = tool.call("w1", {});
    tool.failed((await sent(asks)).ask, "first");
    tool.failed((await sent(asks, 2)).ask, "There is no picture: this worktree's preview is not running.");
    expect(await call).toEqual({
      text: "There is no picture: this worktree's preview is not running.",
      isError: true,
    });
  });

  test("one tab that drew nothing ends the ask with its reason", async () => {
    const { tool, asks } = setup();
    const call = tool.call("w1", {});
    const ask = await sent(asks);
    tool.failed(ask.ask, "There is no picture: the page did not draw its picture.");
    expect(await call).toEqual({ text: "There is no picture: the page did not draw its picture.", isError: true });
  });

  test("with two tabs asked, one failing leaves the other to answer, and a second picture is dropped", async () => {
    const { tool, asks, drawn, taken, uploads } = setup({ viewers: 2 });
    const call = tool.call("w1", {});
    const ask = await sent(asks);
    tool.failed(ask.ask, "not on screen");
    const first = await drawn();
    await taken(ask.ask, first);
    expect((await call).images).toHaveLength(1);
    // the other tab drew one as well, too late to matter: its upload goes
    const second = await drawn();
    await taken(ask.ask, second);
    expect(uploads.path(second)).toBeNull();
    // and an answer to an ask nobody made is nothing
    tool.failed("nope", "x");
  });

  test("both tabs failing ends the ask on the last reason", async () => {
    const { tool, asks } = setup({ viewers: 2 });
    const call = tool.call("w1", {});
    const ask = await sent(asks);
    tool.failed(ask.ask, "first");
    tool.failed(ask.ask, "second");
    expect(await call).toEqual({ text: "second", isError: true });
  });

  test("a tab that never answers is waited out", async () => {
    const { tool, asks, drawn, taken, uploads } = setup({ waitMs: 5 });
    const r = await tool.call("w1", {});
    expect(r).toEqual({
      text: "The Toyon tab that was asked did not answer in time, so there is no picture.",
      isError: true,
    });
    // its picture, when it does come, is let go of
    const late = await drawn();
    await taken(asks[0]![1].ask, late);
    expect(uploads.path(late)).toBeNull();
  });

  test("an answer naming an upload that is not there is no picture", async () => {
    const { tool, asks, taken } = setup();
    const call = tool.call("w1", {});
    const ask = await sent(asks);
    await taken(ask.ask, "gone");
    expect(await call).toEqual({ text: "The picture was drawn and did not reach Toyon.", isError: true });
  });

  test("a width goes to the tab with the ask, and the answer says the page was laid out for it", async () => {
    const { tool, asks, drawn, taken } = setup();
    const call = tool.call("w1", { width: 390 });
    const ask = await sent(asks);
    expect(ask).toEqual({ ask: ask.ask, width: 390 });
    await taken(ask.ask, await drawn());
    expect((await call).text).toBe(
      "The part on screen, laid out 390 wide, of the preview at /settings, 1400 by 900 pixels.",
    );
  });

  test("a width is a whole number of pixels a screen could be", async () => {
    const { tool, asks } = setup();
    for (const width of [0, 319, 1921, 100000]) {
      const said = await tool.call("w1", { width });
      expect(said.isError).toBe(true);
      expect(said.text).toContain("from 320 to 1920");
    }
    for (const width of [390.5, "390", null]) {
      expect((await tool.call("w1", { width })).text).toBe(
        "screenshot takes { full?: boolean, path?: string, width?: number }.",
      );
    }
    expect(asks).toEqual([]);
  });

  test("a path is a page on the preview's own origin and nothing else", async () => {
    const { tool, asks } = setup();
    for (const path of ["//evil.example/x", "/\\evil.example", "https://evil.example", "settings", "/a b", ""]) {
      expect(await tool.call("w1", { path })).toEqual({
        text: "path is a page of the preview, starting with one slash: /settings, /orders?tab=open.",
        isError: true,
      });
    }
    expect((await tool.call("w1", { path: `/${"a".repeat(2000)}` })).isError).toBe(true);
    expect((await tool.call("w1", { full: "yes" })).text).toBe(
      "screenshot takes { full?: boolean, path?: string, width?: number }.",
    );
    expect((await tool.call("w1", [])).isError).toBe(true);
    expect((await tool.call("gone", {})).text).toBe("unknown worktree");
    // none of them got as far as an ask
    expect(asks).toEqual([]);
  });

  describe("a preview command that gives a still of its own", () => {
    test("with no tab, its still is the picture, and the answer says what it is", async () => {
      const { tool, asks, reads } = setup({ viewers: 0, still: SOURCE });
      const r = await tool.call("w1", {});
      expect(r.isError).toBeUndefined();
      expect(r.text).toBe(
        "Toyon is not open in any browser tab, so this is `web`'s own still (/still.png), 160 by 144 pixels: the program's screen, without the page around it.",
      );
      expect(r.images).toEqual([{ data: PNG.toString("base64"), mimeType: "image/png" }]);
      expect(asks).toEqual([]);
      expect(reads).toEqual([SOURCE]);
    });

    test("what the command says of its still is given with it, after what does not apply", async () => {
      const { tool } = setup({ viewers: 0, still: SOURCE, read: { ...STILL, said: "The picture is 42 seconds old." } });
      expect((await tool.call("w1", {})).text).toEndWith(
        'the program\'s screen, without the page around it. `web` says of it: "The picture is 42 seconds old.".',
      );
      expect((await tool.call("w1", { width: 390 })).text).toEndWith(
        '`width` does not apply to a still. `web` says of it: "The picture is 42 seconds old.".',
      );
    });

    test("with every tab drawing nothing, its still is the picture", async () => {
      const { tool, asks, reads } = setup({ still: SOURCE });
      const call = tool.call("w1", {});
      tool.failed((await sent(asks)).ask, "The tab does not have its preview on screen.");
      const r = await call;
      expect(r.isError).toBeUndefined();
      expect(r.text).toStartWith("No tab could draw this preview, so this is `web`'s own still");
      expect(r.images).toHaveLength(1);
      expect(reads).toHaveLength(1);
    });

    test("a tab that draws is the answer, and the command is never asked", async () => {
      const { tool, asks, drawn, taken, reads } = setup({ still: SOURCE });
      const call = tool.call("w1", {});
      await taken((await sent(asks)).ask, await drawn());
      const r = await call;
      expect(r.text).toStartWith("The part on screen of the preview at /settings");
      expect(reads).toEqual([]);
    });

    test("what was asked of a page does not apply to a still, and the answer says so", async () => {
      const { tool } = setup({ viewers: 0, still: SOURCE });
      expect((await tool.call("w1", { width: 390 })).text).toEndWith("`width` does not apply to a still.");
      expect((await tool.call("w1", { path: "/settings", full: true })).text).toEndWith(
        "`path` and `full` do not apply to a still.",
      );
    });

    test("a still that does not come leaves both reasons", async () => {
      const failed = "/still.png on `web` answered 404.";
      const none = setup({ viewers: 0, still: SOURCE, read: { failed } });
      const r = await none.tool.call("w1", {});
      expect(r.isError).toBe(true);
      expect(r.images).toBeUndefined();
      expect(r.text).toBe(
        `Toyon is not open in any browser tab. The command's own still did not come either: ${failed}`,
      );
      const covered = setup({ still: SOURCE, read: { failed } });
      const call = covered.tool.call("w1", {});
      covered.tool.failed((await sent(covered.asks)).ask, "The tab does not have its preview on screen.");
      expect((await call).text).toBe(
        `The tab does not have its preview on screen. The command's own still did not come either: ${failed}`,
      );
    });

    test("a still is the program's screen and not the page, so it says nothing of what a page threw", async () => {
      const { tool, errors } = setup({ viewers: 0, still: SOURCE });
      errors.report("w1", "boom");
      expect((await tool.call("w1", {})).text).not.toContain("thrown");
    });

    test("a command that is not running has no still to give, and is not asked", async () => {
      const { tool, reads } = setup({ viewers: 0, still: "down" });
      const r = await tool.call("w1", {});
      expect(r.isError).toBe(true);
      expect(r.text).toBe(
        "Toyon is not open in any browser tab. Its preview command gives a still of its own screen, and is not running to give one.",
      );
      expect(reads).toEqual([]);
    });
  });
});
