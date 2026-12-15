import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type PressMiss, type Seen, SHOT_TOOL, type ShotAsk } from "@toyon/shared";
import { UploadStore } from "../agent/uploads.ts";
import { Hub, type ShotAudience } from "../core/hub.ts";
import { PageErrorService } from "./errors.ts";
import { type ShotTaken, ShotTool } from "./shot.ts";
import type { Still, StillSource } from "./still.ts";
import { pickTab } from "./tabs.ts";
import { Views } from "./views.ts";

// The `screenshot` tool: the daemon draws nothing itself, so the whole of it is whose page is
// asked for, which tab is asked, whose answer counts, and what the agent is told when no picture
// comes.

const PNG = Buffer.from("\x89PNG\r\n\x1a\n a picture", "latin1");
const SEEN: Seen = [700, 450, 0, 0, 1765670000000];

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SOURCE: StillSource = { name: "web", path: "/still.png", url: "http://127.0.0.1:4100/still.png", port: 4100 };
const STILL: Still = { bytes: PNG, mimeType: "image/png", width: 160, height: 144 };

interface Tab {
  tab: object;
  showing: boolean;
}

function setup(
  o: {
    /** the tabs that are open, by a name, and whether each has the row on screen */
    tabs?: Array<{ name: string; showing?: boolean }>;
    waitMs?: number;
    /** what the preview command says of a still of its own, and what reading it gives */
    still?: StillSource | "down" | null;
    read?: Still | { failed: string };
    /** what waking the worktree's commands comes to */
    wake?: () => Promise<string | null>;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "toyon-shot-"));
  dirs.push(dir);
  const hub = new Hub();
  const uploads = new UploadStore(dir);
  const tabs: Tab[] = (o.tabs ?? [{ name: "a", showing: true }]).map((t) => ({
    tab: { name: t.name },
    showing: t.showing ?? false,
  }));
  const named = (name: string) => tabs.find((t) => (t.tab as { name: string }).name === name)?.tab as object;
  // the asks for the agent's own page, each with the tab it went to
  const asks: Array<{ ask: ShotAsk; tab: string }> = [];
  // the asks for the person's preview, each with the audience it went to
  const rounds: Array<[ShotAsk, ShotAudience]> = [];
  // the tabs, as the socket layer stands for them
  hub.on("pageShotAsk", (_id, ask, pick, sent) => {
    const tab = pickTab(tabs, pick);
    if (tab) {
      pick.tried.add(tab);
      asks.push({ ask, tab: (tab as { name: string }).name });
    }
    sent(tab);
  });
  hub.on("shotAsk", (_id, ask, to, sent) => {
    const count = tabs.filter((t) => t.showing === (to === "showing")).length;
    if (count > 0) rounds.push([ask, to]);
    sent(count);
  });
  const reads: StillSource[] = [];
  // what the pages threw, as the shell would forward it
  const errors = new PageErrorService({ hub, known: (id) => id === "w1" });
  const views = new Views();
  const tool = new ShotTool({
    hub,
    known: (id) => id === "w1",
    uploads,
    still: () => o.still ?? null,
    errors,
    views,
    wake: o.wake,
    readStill: async (src) => {
      reads.push(src);
      return o.read ?? STILL;
    },
    waitMs: o.waitMs,
  });
  /** a tab's picture, uploaded the way the shell uploads one, and its answer */
  const taken = async (ask: string, from: string, extra: Partial<ShotTaken> = {}) =>
    tool.taken(
      {
        ask,
        upload: (await uploads.put("image", "image/png", [PNG])).upload,
        page: "/settings",
        agent: true,
        width: 1400,
        height: 900,
        across: 700,
        leftOut: [],
        ...extra,
      },
      named(from),
    );
  const failed = (ask: string, from: string, why: PressMiss, reason: string) =>
    tool.failed(ask, why, reason, named(from));
  return { tool, uploads, asks, rounds, tabs, named, taken, failed, dir, reads, errors, views };
}

/** the nth ask a call has sent, once it has */
async function sent<T>(asks: T[], n = 1): Promise<T> {
  for (let i = 0; i < 50 && asks.length < n; i++) await new Promise((r) => setTimeout(r, 1));
  return asks[n - 1] as T;
}

describe("ShotTool", () => {
  test("the description says nothing of what is open right now, since it is read once a session", () => {
    const { tool, tabs } = setup();
    expect(tool.tool("w1").name).toBe(SHOT_TOOL);
    const said = tool.tool("w1").description;
    tabs.length = 0;
    expect(tool.tool("w1").description).toBe(said);
    expect(said).not.toContain("Right now");
  });

  describe("the agent's own page", () => {
    test("one tab is asked, and its picture is the answer", async () => {
      const { tool, asks, taken, uploads, dir, views, named } = setup();
      const call = tool.call("w1", { full: true, path: "/settings" });
      const { ask, tab } = await sent(asks);
      expect(tab).toBe("a");
      expect(ask).toEqual({ ask: ask.ask, full: true, path: "/settings" });
      await taken(ask.ask, "a", { leftOut: ["a frame from another site", "a backdrop blur"], opened: true });
      expect(await call).toEqual({
        text: "The whole of your page at /settings, 1400 by 900 pixels, the page laid out 700 wide. It was loaded new for this picture, so it has nothing the person typed, opened or scrolled to. For what is on their screen, ask with `theirs`. Not in the picture: a frame from another site, a backdrop blur. That is what the page could not draw of itself, and no fault in the page.",
        images: [{ data: PNG.toString("base64"), mimeType: "image/png" }],
      });
      // the upload was only ever the way in: nothing is left of it
      expect(readdirSync(dir)).toEqual([]);
      expect(uploads.path("gone")).toBeNull();
      // that tab holds the page from here on, on that page
      expect(views.home("w1")).toBe(named("a"));
      expect(views.path("w1")).toBe("/settings");
    });

    test("a picture of the part on screen of a page that was up says only what it is, and is a view to press in", async () => {
      const { tool, asks, taken, views, named } = setup();
      const call = tool.call("w1", {});
      const { ask } = await sent(asks);
      expect(ask).toEqual({ ask: ask.ask });
      await taken(ask.ask, "a", { seen: SEEN });
      expect((await call).text).toBe(
        "The part on screen of your page at /settings, 1400 by 900 pixels, the page laid out 700 wide.",
      );
      expect(views.of("w1")).toEqual({ width: 1400, height: 900, seen: SEEN, page: "/settings", tab: named("a") });
    });

    test("the tab that holds the page is asked first, and told where the page was in case it came down", async () => {
      const { tool, asks, taken } = setup({
        tabs: [{ name: "a", showing: true }, { name: "b" }],
      });
      // the first picture went to the tab showing the row
      const first = tool.call("w1", { path: "/form" });
      await taken((await sent(asks)).ask.ask, "a", { page: "/form", opened: true });
      await first;
      // that tab holds the page now, and is the one asked again
      const second = tool.call("w1", {});
      const next = await sent(asks, 2);
      expect(next.tab).toBe("a");
      expect(next.ask).toEqual({ ask: next.ask.ask, at: "/form" });
      await taken(next.ask.ask, "a", { page: "/form" });
      await second;
      // a path asked for is where it goes, so where it was is not sent
      const third = tool.call("w1", { path: "/x" });
      expect((await sent(asks, 3)).ask).not.toHaveProperty("at");
      await taken(asks[2]!.ask.ask, "a", { page: "/x" });
      await third;
    });

    test("a page that had come down says what went with it", async () => {
      const { tool, asks, taken } = setup();
      const first = tool.call("w1", {});
      await taken((await sent(asks)).ask.ask, "a", { opened: true });
      expect((await first).text).toContain("It was loaded new for this picture");
      const again = tool.call("w1", {});
      await taken((await sent(asks, 2)).ask.ask, "a", { opened: true });
      expect((await again).text).toBe(
        "The part on screen of your page at /settings, 1400 by 900 pixels, the page laid out 700 wide. Your page had come down and was loaded new, so what you typed or opened on it before is gone, and it has nothing of the person's either.",
      );
    });

    test("a tab that did nothing leaves the next to be asked, one at a time", async () => {
      const { tool, asks, taken, failed } = setup({
        tabs: [{ name: "a", showing: true }, { name: "b" }],
      });
      const call = tool.call("w1", {});
      const first = await sent(asks);
      expect(first.tab).toBe("a");
      // only one tab has been asked: a second would put up a second page
      expect(asks).toHaveLength(1);
      failed(first.ask.ask, "a", "none", "There is no picture: this tab has another machine open.");
      const second = await sent(asks, 2);
      expect(second.tab).toBe("b");
      await taken(second.ask.ask, "b");
      expect((await call).isError).toBeUndefined();
    });

    test("every tab doing nothing ends on what the last of them said", async () => {
      const { tool, asks, failed } = setup({ tabs: [{ name: "a" }, { name: "b" }] });
      const call = tool.call("w1", {});
      failed((await sent(asks)).ask.ask, "a", "none", "There is no picture: this tab cannot draw that preview.");
      failed(
        (await sent(asks, 2)).ask.ask,
        "b",
        "none",
        "There is no picture: this worktree's preview is not running.",
      );
      expect(await call).toEqual({
        text: "There is no picture: this worktree's preview is not running.",
        isError: true,
      });
    });

    test("a tab that holds the page and drew nothing ends the ask: no other tab is asked", async () => {
      const { tool, asks, failed, views, taken } = setup({
        tabs: [{ name: "a", showing: true }, { name: "b" }],
      });
      const first = tool.call("w1", {});
      await taken((await sent(asks)).ask.ask, "a", { seen: SEEN });
      await first;
      const call = tool.call("w1", {});
      failed((await sent(asks, 2)).ask.ask, "a", "refused", "There is no picture: the page did not draw its picture.");
      expect(await call).toEqual({ text: "There is no picture: the page did not draw its picture.", isError: true });
      expect(asks).toHaveLength(2);
      // the page is still that tab's, and what the agent saw of it is not known to hold
      expect(views.home("w1")).toBeDefined();
      expect(views.of("w1")).toBeUndefined();
    });

    test("a page that may be anywhere is not the agent's to press on until it looks again", async () => {
      const { tool, asks, failed, views, taken } = setup();
      const first = tool.call("w1", {});
      await taken((await sent(asks)).ask.ask, "a");
      await first;
      const call = tool.call("w1", { path: "/slow" });
      failed((await sent(asks, 2)).ask.ask, "a", "unknown", "There is no picture: the page did not load in the tab.");
      expect((await call).isError).toBe(true);
      expect(views.home("w1")).toBeUndefined();
      // where it was is kept for the next picture to put it up at
      expect(views.path("w1")).toBe("/settings");
    });

    test("an answer from another tab than the one asked is not this ask's", async () => {
      const { tool, asks, failed, taken } = setup({ tabs: [{ name: "a", showing: true }, { name: "b" }] });
      const call = tool.call("w1", {});
      const { ask } = await sent(asks);
      failed(ask.ask, "b", "none", "not mine");
      expect(asks).toHaveLength(1);
      await taken(ask.ask, "a");
      expect((await call).isError).toBeUndefined();
    });

    test("the tab closing ends the ask, and takes the page it kept with it", async () => {
      const { tool, asks, taken, views, named } = setup();
      const first = tool.call("w1", {});
      await taken((await sent(asks)).ask.ask, "a", { seen: SEEN });
      await first;
      const call = tool.call("w1", {});
      await sent(asks, 2);
      tool.gone(named("a"));
      expect((await call).text).toBe("The Toyon tab that was asked did not answer in time, so there is no picture.");
      expect(views.home("w1")).toBeUndefined();
      expect(views.of("w1")).toBeUndefined();
      // it had a page before: the next one put up is one put up again
      expect(views.had("w1")).toBe(true);
    });

    test("with no tab open nobody is asked and the answer says why", async () => {
      const { tool, asks } = setup({ tabs: [] });
      expect(await tool.call("w1", {})).toEqual({
        text: "Toyon is not open in any browser tab, so there is no page to draw: a page is drawn in a browser that has Toyon open. Go on without it, and say so if the look mattered.",
        isError: true,
      });
      expect(asks).toEqual([]);
    });

    test("a tab that never answers is waited out", async () => {
      const { tool, asks } = setup({ waitMs: 5 });
      const call = tool.call("w1", {});
      await sent(asks);
      expect(await call).toEqual({
        text: "The Toyon tab that was asked did not answer in time, so there is no picture.",
        isError: true,
      });
    });

    test("an answer naming an upload that is not there is no picture", async () => {
      const { tool, asks, named } = setup();
      const call = tool.call("w1", {});
      const { ask } = await sent(asks);
      await tool.taken(
        { ask: ask.ask, upload: "0".repeat(32), page: "/", agent: true, width: 1, height: 1, leftOut: [] },
        named("a"),
      );
      expect(await call).toEqual({ text: "The picture was drawn and did not reach Toyon.", isError: true });
    });

    test("a width goes to the tab with the ask, and the answer says it was for that picture", async () => {
      const { tool, asks, taken, views } = setup();
      const call = tool.call("w1", { width: 390 });
      const { ask } = await sent(asks);
      expect(ask).toEqual({ ask: ask.ask, width: 390 });
      await taken(ask.ask, "a", { across: 390 });
      expect((await call).text).toBe(
        "The part on screen of your page at /settings, 1400 by 900 pixels, the page laid out 390 wide. That width is for this picture only.",
      );
      expect(views.of("w1")).toBeUndefined();
    });

    test("a height goes with the ask as a width does, and the answer says how tall the page was laid out", async () => {
      const { tool, asks, taken, views } = setup();
      const call = tool.call("w1", { height: 700 });
      const { ask } = await sent(asks);
      expect(ask).toEqual({ ask: ask.ask, height: 700 });
      await taken(ask.ask, "a", { across: 1280 });
      expect((await call).text).toBe(
        "The part on screen of your page at /settings, 1400 by 900 pixels, the page laid out 1280 wide and 700 tall. That height is for this picture only.",
      );
      // no point is read off a picture of a size the page does not keep
      expect(views.of("w1")).toBeUndefined();
      const both = tool.call("w1", { width: 390, height: 667 });
      const second = (await sent(asks, 2)).ask;
      // the page is up by now, so the ask also says where it was last
      expect(second).toEqual({ ask: second.ask, at: "/settings", width: 390, height: 667 });
      await taken(second.ask, "a", { across: 390 });
      expect((await both).text).toBe(
        "The part on screen of your page at /settings, 1400 by 900 pixels, the page laid out 390 wide and 667 tall. That size is for this picture only.",
      );
    });

    test("a measure goes with the ask, and what the page read follows the picture's sentence and leads what it threw", async () => {
      const { tool, asks, taken, errors } = setup();
      errors.report("w1", "TypeError: rows is undefined (/src/Table.tsx:14)", true);
      const call = tool.call("w1", { height: 700, measure: [" #keys-help ", ".keys-stack"] });
      const { ask } = await sent(asks);
      expect(ask).toEqual({ ask: ask.ask, height: 700, measure: ["#keys-help", ".keys-stack"] });
      await taken(ask.ask, "a", {
        across: 1280,
        measured: {
          view: [1280, 700],
          of: [
            { el: "<div#keys-help>", box: [0, 38, 1280, 662], over: [0, 94], at: [0, 0], scrolls: [false, true] },
            { el: "<div.keys-stack>", box: [400, 50, 480, 732], over: [0, 0], at: [0, 0], scrolls: [false, false] },
          ],
        },
      });
      expect((await call).text).toBe(
        [
          "The part on screen of your page at /settings, 1400 by 900 pixels, the page laid out 1280 wide and 700 tall. That height is for this picture only.",
          "Measured in CSS pixels of the page, from the top left of the part on screen, which is 1280 by 700. These are not the picture's pixels: press a measured element with `on`.",
          "`#keys-help` is <div#keys-help>: at 0, 38, 1280 by 662. Its content is 94 taller than it, and it scrolls: it is 0 down.",
          "`.keys-stack` is <div.keys-stack>: at 400, 50, 480 by 732.",
          "Your page has thrown since it last loaded:",
          "- TypeError: rows is undefined (/src/Table.tsx:14)",
        ].join("\n"),
      );
    });

    test("a measure the tab's answer does not carry is said, and the picture still comes", async () => {
      const { tool, asks, taken } = setup();
      const call = tool.call("w1", { measure: ["#save"] });
      await taken((await sent(asks)).ask.ask, "a");
      const answer = await call;
      expect(answer.images).toHaveLength(1);
      expect(answer.text).toBe(
        "The part on screen of your page at /settings, 1400 by 900 pixels, the page laid out 700 wide.\nNothing was measured: the page in that tab did not answer it. Load the page again with `path` and ask once more.",
      );
    });

    test("what the agent's page threw ends the answer, and what the person's threw is not in it", async () => {
      const { tool, asks, taken, errors } = setup();
      errors.report("w1", "the person's page threw");
      errors.report("w1", "TypeError: rows is undefined (/src/Table.tsx:14)", true);
      const call = tool.call("w1", {});
      await taken((await sent(asks)).ask.ask, "a");
      expect((await call).text).toBe(
        "The part on screen of your page at /settings, 1400 by 900 pixels, the page laid out 700 wide.\nYour page has thrown since it last loaded:\n- TypeError: rows is undefined (/src/Table.tsx:14)",
      );
    });
  });

  describe("the person's own preview", () => {
    test("the tabs showing the row are asked, the first picture is the answer, and nothing in it can be pressed", async () => {
      const { tool, rounds, asks, taken, views, errors } = setup();
      errors.report("w1", "ReferenceError: cart is not defined (/src/Cart.tsx:9)");
      errors.report("w1", "the agent's page threw", true);
      const call = tool.call("w1", { theirs: true, full: true });
      const [ask, to] = await sent(rounds);
      expect(to).toBe("showing");
      expect(ask).toEqual({ ask: ask.ask, theirs: true, full: true });
      await taken(ask.ask, "a", { agent: false, page: "/cart", seen: undefined });
      expect((await call).text).toBe(
        "The whole of the person's own preview at /cart, 1400 by 900 pixels, the page laid out 700 wide. It is their page as it stands: nothing in this picture can be pressed, and a press is made on your own page.\nThe person's preview has thrown since it last loaded:\n- ReferenceError: cart is not defined (/src/Cart.tsx:9)",
      );
      // no page of the agent's was asked for, and no view was kept
      expect(asks).toEqual([]);
      expect(views.of("w1")).toBeUndefined();
      expect(views.wasTheirs("w1")).toBe(true);
      expect(views.home("w1")).toBeUndefined();
    });

    test("with no tab showing the row, the tabs open on something else are asked and one draws it", async () => {
      const { tool, rounds, taken } = setup({ tabs: [{ name: "a" }] });
      const call = tool.call("w1", { theirs: true });
      const [ask, to] = await sent(rounds);
      expect(to).toBe("others");
      await taken(ask.ask, "a", { agent: false });
      expect((await call).isError).toBeUndefined();
    });

    test("a tab showing the row that draws nothing leaves the other tabs to draw it", async () => {
      const { tool, rounds, taken, failed } = setup({ tabs: [{ name: "a", showing: true }, { name: "b" }] });
      const call = tool.call("w1", { theirs: true });
      failed((await sent(rounds))[0].ask, "a", "none", "There is no picture: the page did not draw its picture.");
      const [ask, to] = await sent(rounds, 2);
      expect(to).toBe("others");
      await taken(ask.ask, "b", { agent: false });
      expect((await call).isError).toBeUndefined();
    });

    test("with two tabs asked, one failing leaves the other to answer, and a second picture is dropped", async () => {
      const { tool, rounds, taken, failed, dir } = setup({
        tabs: [
          { name: "a", showing: true },
          { name: "b", showing: true },
        ],
      });
      const call = tool.call("w1", { theirs: true });
      const [ask] = await sent(rounds);
      failed(ask.ask, "a", "none", "There is no picture: the page did not draw its picture.");
      await taken(ask.ask, "b", { agent: false });
      expect((await call).isError).toBeUndefined();
      await taken(ask.ask, "a", { agent: false });
      expect(readdirSync(dir)).toEqual([]);
    });

    test("every tab drawing nothing ends on what the last of them said", async () => {
      const { tool, rounds, failed } = setup({ tabs: [{ name: "a", showing: true }, { name: "b" }] });
      const call = tool.call("w1", { theirs: true });
      failed((await sent(rounds))[0].ask, "a", "none", "first");
      failed((await sent(rounds, 2))[0].ask, "b", "none", "There is no picture: this tab cannot draw that preview.");
      expect(await call).toEqual({ text: "There is no picture: this tab cannot draw that preview.", isError: true });
    });

    test("their preview is never sent to a page, made another size or measured for a picture", async () => {
      const { tool, rounds } = setup();
      for (const args of [
        { theirs: true, path: "/settings" },
        { theirs: true, width: 390 },
        { theirs: true, height: 700 },
        { theirs: true, measure: ["#save"] },
      ]) {
        const r = await tool.call("w1", args);
        expect(r.isError).toBe(true);
        expect(r.text).toStartWith("The person's own preview is drawn as it stands");
      }
      expect(rounds).toEqual([]);
    });
  });

  test("what is asked for is checked before anybody is asked", async () => {
    const { tool, asks } = setup();
    for (const args of [{ width: 100 }, { width: 5000 }]) {
      expect((await tool.call("w1", args)).text).toStartWith("width is the screen's width in CSS pixels");
    }
    for (const args of [{ height: 100 }, { height: 5000 }]) {
      expect((await tool.call("w1", args)).text).toStartWith("height is the window's height in CSS pixels");
    }
    for (const args of [
      { width: 390.5 },
      { width: "390" },
      { height: 700.5 },
      { height: "700" },
      { full: "yes" },
      { theirs: 1 },
      { path: 7 },
      "x",
      [],
    ]) {
      expect((await tool.call("w1", args)).text).toStartWith("screenshot takes {");
    }
    for (const measure of ["#save", [], ["a", "b", "c", "d", "e"], ["#save", 7], ["  "], ["x".repeat(501)]]) {
      expect((await tool.call("w1", { measure })).text).toStartWith("measure is one to four CSS selectors");
    }
    expect((await tool.call("w1", { full: true, measure: ["#save"] })).text).toStartWith(
      "measure reads where elements stand in the part on screen.",
    );
    for (const path of ["settings", "//evil.example/x", "/a b", "https://evil.example/", `/${"x".repeat(3000)}`]) {
      expect((await tool.call("w1", { path })).text).toStartWith("path is a page of the preview");
    }
    expect((await tool.call("nope", {})).text).toBe("unknown worktree");
    expect(asks).toEqual([]);
  });

  describe("a worktree whose commands are asleep", () => {
    test("the look wakes them before any tab is asked", async () => {
      const order: string[] = [];
      const { tool, asks, taken } = setup({
        wake: async () => {
          order.push("woken");
          return null;
        },
      });
      const call = tool.call("w1", {});
      const { ask } = await sent(asks);
      order.push("asked");
      await taken(ask.ask, "a");
      await call;
      expect(order).toEqual(["woken", "asked"]);
    });

    test("commands that do not come up are the answer, and nobody is asked", async () => {
      const why = "This worktree's commands were asleep and have not come up: the machine is short of memory.";
      const { tool, asks, rounds } = setup({ wake: async () => why });
      expect(await tool.call("w1", {})).toEqual({ text: why, isError: true });
      expect(await tool.call("w1", { theirs: true })).toEqual({ text: why, isError: true });
      expect([...asks, ...rounds]).toEqual([]);
    });
  });

  describe("a preview command that gives a still of its own", () => {
    test("its still is the agent's picture, whatever tabs are open: a program has no page of the agent's", async () => {
      const { tool, asks, reads, views } = setup({ still: SOURCE });
      const r = await tool.call("w1", {});
      expect(r.isError).toBeUndefined();
      expect(r.text).toBe(
        "This preview is a program behind a page, which has no page of yours, so this is `web`'s own still (/still.png), 160 by 144 pixels: the program's screen, without the page around it.",
      );
      expect(r.images).toEqual([{ data: PNG.toString("base64"), mimeType: "image/png" }]);
      expect(asks).toEqual([]);
      expect(reads).toEqual([SOURCE]);
      expect(views.still("w1")).toEqual({ width: 160, height: 144 });
    });

    test("what the command says of its still is given with it, after what does not apply", async () => {
      const { tool } = setup({ still: SOURCE, read: { ...STILL, said: "The picture is 42 seconds old." } });
      expect((await tool.call("w1", {})).text).toEndWith(
        'the program\'s screen, without the page around it. `web` says of it: "The picture is 42 seconds old.".',
      );
      expect((await tool.call("w1", { width: 390 })).text).toEndWith(
        '`width` does not apply to a still. `web` says of it: "The picture is 42 seconds old.".',
      );
      expect((await tool.call("w1", { path: "/settings", full: true })).text).toContain(
        "`path` and `full` do not apply to a still.",
      );
      expect((await tool.call("w1", { height: 700, measure: ["#save"] })).text).toContain(
        "`height` and `measure` do not apply to a still.",
      );
    });

    test("the person's preview is still a page a tab draws, and the still stands in when none does", async () => {
      const drawn = setup({ still: SOURCE });
      const call = drawn.tool.call("w1", { theirs: true });
      await drawn.taken((await sent(drawn.rounds))[0].ask, "a", { agent: false });
      expect((await call).text).toStartWith("The part on screen of the person's own preview at /settings");
      expect(drawn.reads).toEqual([]);

      const none = setup({ still: SOURCE, tabs: [] });
      const r = await none.tool.call("w1", { theirs: true });
      expect(r.text).toBe(
        "Toyon is not open in any browser tab, so this is `web`'s own still (/still.png), 160 by 144 pixels: the program's screen, without the page around it. `theirs` does not apply to a still.",
      );

      const undrawn = setup({ still: SOURCE });
      const failing = undrawn.tool.call("w1", { theirs: true });
      undrawn.failed((await sent(undrawn.rounds))[0].ask, "a", "none", "The tab does not have its preview on screen.");
      expect((await failing).text).toStartWith("No tab could draw this preview, so this is `web`'s own still");
    });

    test("a still that does not come is the reason", async () => {
      const failed = "/still.png on `web` answered 404.";
      const none = setup({ still: SOURCE, read: { failed } });
      const r = await none.tool.call("w1", {});
      expect(r.isError).toBe(true);
      expect(r.images).toBeUndefined();
      expect(r.text).toBe(`This preview is a program behind a page. The command's own still did not come: ${failed}`);
      const theirs = setup({ still: SOURCE, read: { failed }, tabs: [] });
      expect((await theirs.tool.call("w1", { theirs: true })).text).toBe(
        `Toyon is not open in any browser tab. The command's own still did not come either: ${failed}`,
      );
    });

    test("a still is the program's screen and not a page, so it says nothing of what a page threw", async () => {
      const { tool, errors } = setup({ still: SOURCE });
      errors.report("w1", "boom");
      errors.report("w1", "boom", true);
      expect((await tool.call("w1", {})).text).not.toContain("thrown");
    });

    test("a command that is not running has no still to give, and is not asked", async () => {
      const { tool, reads } = setup({ still: "down" });
      const r = await tool.call("w1", {});
      expect(r.isError).toBe(true);
      expect(r.text).toBe(
        "This preview is a program behind a page. Its preview command gives a still of its own screen, and is not running to give one.",
      );
      expect(reads).toEqual([]);
    });
  });
});
