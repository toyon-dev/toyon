import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type PermissionMode,
  PRESS_ELSEWHERE,
  PRESS_MOVED,
  PRESS_NO_PAGE,
  PRESS_TOOL,
  type PressAsk,
  pressedAt,
  type Seen,
} from "@toyon/shared";
import { UploadStore } from "../agent/uploads.ts";
import { Hub } from "../core/hub.ts";
import { PageErrorService } from "./errors.ts";
import type { InputMessage, InputSource } from "./input.ts";
import { PressTool, parse } from "./press.ts";
import { ShotTool } from "./shot.ts";
import type { Still, StillSource } from "./still.ts";
import { pickTab } from "./tabs.ts";
import { Views } from "./views.ts";

// The `press` tool: the daemon presses nothing itself, so the whole of it is what it lets
// through, that the one tab holding the agent's page is asked and no other, and what the agent
// is told.

const PNG = Buffer.from("\x89PNG\r\n\x1a\n a picture", "latin1");
const SEEN: Seen = [700, 450, 0, 120, 1765670000000];
/** a preview command that gives a still of its program's screen and takes input for it */
const STILL_AT: StillSource = { name: "web", path: "/still.png", url: "http://127.0.0.1:4100/still.png", port: 4100 };
const INPUT_AT: InputSource = { name: "web", path: "/input", url: "http://127.0.0.1:4100/input", port: 4100 };
const SCREEN: Still = { bytes: PNG, mimeType: "image/png", width: 1080, height: 2400 };
/** the words that lead a press sent to the program's own screen */
const PROGRAM = "This preview is a program behind a page, which has no page of yours";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(
  o: {
    /** the open tabs */
    tabs?: object[];
    mode?: PermissionMode;
    remotes?: Array<{ name: string; remote: string; url: string }>;
    outcomeMs?: number;
    pictureMs?: number;
    /** what the preview command says of a still and of input of its own */
    still?: StillSource | "down" | null;
    input?: InputSource | "down" | null;
    /** what reading its still gives; the screen above when absent */
    read?: Still | { failed: string };
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "toyon-press-"));
  dirs.push(dir);
  const hub = new Hub();
  const uploads = new UploadStore(dir);
  const views = new Views();
  const world = { tabs: o.tabs ?? [{ tab: "a" }], mode: o.mode ?? "sandbox", turning: true };
  const asks: Array<{ ask: PressAsk; tab: object }> = [];
  // the tabs, as the socket layer stands for them: one is picked, marked tried and named
  hub.on("pressAsk", (_worktreeId, ask, pick, sent) => {
    const to = pickTab(
      world.tabs.map((tab) => ({ tab, showing: false })),
      pick,
    );
    if (!to) return sent(null);
    pick.tried.add(to);
    asks.push({ ask, tab: to });
    sent(to);
  });
  // what the pages threw, as the shell would forward it, on a clock the test moves
  const clock = { now: 1000 };
  const errors = new PageErrorService({ hub, known: () => true, now: () => clock.now });
  /** what the command was posted, in order, and what its still reads as from here on */
  const posts: InputMessage[] = [];
  const screen = { read: o.read ?? SCREEN };
  const readStill = async () => screen.read;
  const shots = new ShotTool({
    hub,
    known: () => true,
    uploads,
    still: () => o.still ?? null,
    views,
    errors,
    readStill,
  });
  const tool = new PressTool({
    hub,
    standing: (id) => (id === "w1" ? { mode: world.mode, remotes: o.remotes ?? [] } : null),
    turning: () => world.turning,
    shots,
    views,
    errors,
    input: () => o.input ?? null,
    still: () => o.still ?? null,
    screen: {
      post: async (_src, message) => {
        posts.push(message);
        return { said: "" };
      },
      readStill,
      sleep: async () => {},
    },
    outcomeMs: o.outcomeMs,
    pictureMs: o.pictureMs,
  });
  /** The agent has a page of its own in that tab, on that page, as a picture would have left
   * it: with `seen`, a picture of the part on screen that a point can be read off. */
  const up = (tab: object, page = "/form", seen?: Seen) => {
    views.settle("w1", tab, page);
    views.note("w1", seen ? { width: 1400, height: 900, seen, page, tab } : null);
  };
  /** a picture a tab sends, uploaded the way the shell uploads one */
  const picture = async (ask: string, tab: object, extra: { seen?: Seen; page?: string; leftOut?: string[] } = {}) =>
    shots.taken(
      {
        ask,
        upload: (await uploads.put("image", "image/png", [PNG])).upload,
        agent: true,
        page: extra.page ?? "/done",
        width: 1400,
        height: 900,
        leftOut: extra.leftOut ?? [],
        ...(extra.seen ? { seen: extra.seen } : {}),
      },
      tab,
    );
  return { tool, shots, views, uploads, asks, world, picture, up, dir, errors, clock, posts, screen };
}

/** the ask a call has sent, once it has */
async function sent(asks: Array<{ ask: PressAsk; tab: object }>, n = 1) {
  for (let i = 0; i < 50 && asks.length < n; i++) await new Promise((r) => setTimeout(r, 1));
  return asks[n - 1]!;
}

describe("parse", () => {
  test("each act keeps what it takes and nothing else, so one press reads one way", () => {
    expect(parse({ do: "click", on: " #save ", text: "ignored" })).toEqual({ do: "click", on: "#save" });
    expect(parse({ do: "click", at: [10, 20], count: 2 })).toEqual({ do: "click", at: [10, 20], count: 2 });
    expect(parse({ do: "type", text: "Ada", on: "#name", clear: true })).toEqual({
      do: "type",
      on: "#name",
      text: "Ada",
      clear: true,
    });
    expect(parse({ do: "type", text: "Ada" })).toEqual({ do: "type", text: "Ada" });
    expect(parse({ do: "key", key: "Enter", hold: 0 })).toEqual({ do: "key", key: "Enter" });
    expect(parse({ do: "scroll", by: [0, 300] })).toEqual({ do: "scroll", by: [0, 300] });
    expect(parse({ do: "drag", on: "#knob", to: [500, 600], by: [1, 1] })).toEqual({
      do: "drag",
      on: "#knob",
      to: [500, 600],
    });
    expect(parse({ do: "drag", at: [200, 500], to: [500, 600], over: 800 })).toEqual({
      do: "drag",
      at: [200, 500],
      to: [500, 600],
      over: 800,
    });
    expect(parse({ do: "hover", on: "#menu", count: 2 })).toEqual({ do: "hover", on: "#menu" });
    expect(parse({ do: "hover", at: [10, 20] })).toEqual({ do: "hover", at: [10, 20] });
  });

  test("what is no press is refused in words that say what one is", () => {
    for (const bad of [undefined, null, [], "click", {}, { do: "fly" }, { do: "click", on: 4 }]) {
      expect(parse(bad)).toStartWith("press takes");
    }
    expect(parse({ do: "click" })).toContain("needs a target");
    expect(parse({ do: "click", on: "#a", at: [1, 2] })).toContain("one way");
    expect(parse({ do: "click", at: [1] })).toContain("at is a point");
    expect(parse({ do: "click", on: "#a", count: 3 })).toContain("count is 2");
    expect(parse({ do: "type", on: "#a" })).toContain("needs text");
    expect(parse({ do: "type", on: "#a", text: "" })).toContain("needs text");
    expect(parse({ do: "type", text: "x".repeat(2001) })).toContain("2000");
    expect(parse({ do: "key" })).toContain("needs a key");
    expect(parse({ do: "key", key: "Enter", on: "#a" })).toContain("where the keyboard is");
    expect(parse({ do: "key", key: "a", hold: 2001 })).toContain("2000");
    expect(parse({ do: "scroll" })).toContain("scroll needs by");
    expect(parse({ do: "scroll", by: [0, 0] })).toContain("scroll needs by");
    expect(parse({ do: "scroll", by: [0, 99_999] })).toContain("10000");
    expect(parse({ do: "drag", to: [5, 5] })).toContain("needs where it starts");
    expect(parse({ do: "drag", on: "#knob" })).toContain("drag needs to");
    expect(parse({ do: "drag", on: "#knob", to: [5] })).toContain("drag needs to");
    expect(parse({ do: "drag", on: "#knob", to: [5, 5], over: 2001 })).toContain("2000");
    expect(parse({ do: "drag", on: "#knob", to: [5, 5], over: 1.5 })).toContain("how long the drag takes");
    expect(parse({ do: "hover" })).toContain("A hover needs a target");
    // going to a page is a look, which the screenshot tool does with `path`
    expect(parse({ do: "go", path: "/settings" })).toStartWith("press takes");
  });
});

describe("PressTool", () => {
  test("the tool is named, and takes one act", () => {
    const { tool } = setup();
    expect(tool.tool().name).toBe(PRESS_TOOL);
    expect(tool.tool().inputSchema.required).toEqual(["do"]);
  });

  test("with no page of its own up, nothing is pressed and no tab is asked: a picture comes first", async () => {
    const tab = { tab: "a" };
    const { tool, asks, views } = setup({ tabs: [tab] });
    expect(await tool.call("w1", { do: "click", on: "#save" })).toEqual({
      text: "You have no page up, so nothing was pressed: a press is made on the page you were last shown. Take a picture with screenshot first.",
      isError: true,
    });
    // one it had, which has since come down
    views.settle("w1", tab, "/form");
    views.lost("w1");
    expect((await tool.call("w1", { do: "click", on: "#save" })).text).toStartWith(
      "Your page has come down, so nothing was pressed, and what you typed or opened on it is gone.",
    );
    expect(asks).toEqual([]);
  });

  test("the tab that holds the page is asked, and the answer is what the page said with the picture after it", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, views, dir, up } = setup({ tabs: [{ tab: "b" }, tab] });
    up(tab, "/form");
    const call = tool.call("w1", { do: "click", on: "#save" });
    const { ask, tab: asked } = await sent(asks);
    expect(asked).toBe(tab);
    expect(ask.act).toEqual({ do: "click", on: "#save" });
    // held to the page the agent was shown, and with no point to no view
    expect(ask.page).toBe("/form");
    expect(ask.seen).toBeUndefined();
    tool.done(ask.ask, tab, { did: 'clicked <button#save> "Save"', at: [51, 25], page: "/form" });
    await picture(ask.ask, tab, { seen: SEEN });
    const result = await call;
    expect(result.isError).toBeUndefined();
    // where it landed is said in the picture's pixels: twice the page's, in a picture 1400
    // across of a view 700 across
    expect(result.text).toBe(
      'Clicked <button#save> "Save". The picture is of your page at /done after it, 1400 by 900 pixels, with the press at 102, 50.',
    );
    expect(result.images).toEqual([{ data: PNG.toString("base64"), mimeType: "image/png" }]);
    // one tab, once
    expect(asks).toHaveLength(1);
    // the picture is the agent's last now, where the page is is where the press left it, and
    // its upload is let go of
    expect(views.of("w1")).toMatchObject({ width: 1400, seen: SEEN, page: "/done", tab });
    expect(views.path("w1")).toBe("/done");
    expect(readdirSync(dir)).toEqual([]);
  });

  test("an answer from a tab that was not the one asked is not heard", async () => {
    const tab = { tab: "a" };
    const other = { tab: "b" };
    const { tool, asks, up } = setup({ tabs: [tab, other] });
    up(tab);
    const call = tool.call("w1", { do: "click", on: "#save" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, other, { did: "clicked something else", page: "/" });
    tool.failed(ask.ask, other, "refused", "no");
    tool.failed(ask.ask, tab, "refused", "the button is disabled");
    expect((await call).text).toBe("The button is disabled.");
  });

  test("a tab that no longer holds the page, or is gone, means a picture first: no other tab is asked", async () => {
    const tab = { tab: "a" };
    const said = setup({ tabs: [tab, { tab: "b" }] });
    said.up(tab);
    const call = said.tool.call("w1", { do: "click", on: "#save" });
    const { ask } = await sent(said.asks);
    said.tool.failed(ask.ask, tab, "none", PRESS_NO_PAGE);
    expect((await call).text).toStartWith("Your page has come down, so nothing was pressed");
    expect(said.asks).toHaveLength(1);
    expect(said.views.home("w1")).toBeUndefined();
    // where it was is kept, for the page to go back up at
    expect(said.views.path("w1")).toBe("/form");

    const closed = setup({ tabs: [{ tab: "b" }] });
    closed.up(tab);
    expect((await closed.tool.call("w1", { do: "click", on: "#save" })).text).toStartWith(
      "Your page has come down, so nothing was pressed",
    );
    expect(closed.asks).toEqual([]);
  });

  test("the page's refusal, a press that went unanswered and a closed tab each end the call", async () => {
    const tab = { tab: "a" };
    const refusal = setup({ tabs: [tab] });
    refusal.up(tab, "/form", SEEN);
    const refused = refusal.tool.call("w1", { do: "click", on: "#send" });
    refusal.tool.failed((await sent(refusal.asks)).ask.ask, tab, "refused", '<button#send> "Send" is disabled.');
    expect(await refused).toEqual({ text: '<button#send> "Send" is disabled.', isError: true });
    // nothing was done to the page: the last picture still holds
    expect(refusal.views.of("w1")).toBeDefined();

    const silent = setup({ tabs: [tab], outcomeMs: 5 });
    silent.up(tab, "/form", SEEN);
    const unanswered = silent.tool.call("w1", { do: "click", on: "#send" });
    await sent(silent.asks);
    expect(await unanswered).toEqual({
      text: "The tab that holds your page did not answer, so the press may or may not have landed. Take a picture to see.",
      isError: true,
    });
    // whatever the page is now, it is not known to be what the last picture showed
    expect(silent.views.of("w1")).toBeUndefined();

    const closing = setup({ tabs: [tab] });
    closing.up(tab);
    const dropped = closing.tool.call("w1", { do: "click", on: "#send" });
    await sent(closing.asks);
    closing.tool.gone(tab);
    expect((await dropped).text).toStartWith("The tab that holds your page did not answer");
  });

  test("a page that moved on under the picture asks for a new one, and any other nothing says why", async () => {
    const tab = { tab: "a" };
    for (const reason of [PRESS_MOVED, PRESS_ELSEWHERE]) {
      const { tool, asks, views, up } = setup({ tabs: [tab] });
      up(tab, "/form", SEEN);
      const call = tool.call("w1", { do: "click", on: "#save" });
      tool.failed((await sent(asks)).ask.ask, tab, "none", reason);
      expect((await call).text).toStartWith("Your page is not as it was in your last picture");
      expect(views.of("w1")).toBeUndefined();
      // the page is still that tab's
      expect(views.home("w1")).toBe(tab);
    }
    const busy = setup({ tabs: [tab] });
    busy.up(tab);
    const call = busy.tool.call("w1", { do: "click", on: "#save" });
    busy.tool.failed((await sent(busy.asks)).ask.ask, tab, "none", "the preview was busy with other pictures");
    expect(await call).toEqual({
      text: "Nothing was pressed: The preview was busy with other pictures.",
      isError: true,
    });
  });

  test("a press with no picture after it is still told, and leaves no picture to read a point off", async () => {
    const tab = { tab: "a" };
    const { tool, asks, shots, views, up } = setup({ tabs: [tab] });
    up(tab, "/form", SEEN);
    const call = tool.call("w1", { do: "click", on: "a#next" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, tab, { did: 'clicked <a#next> "Next"', page: "/next" });
    shots.failed(ask.ask, "refused", "There is no picture: the page did not draw its picture.", tab);
    expect(await call).toEqual({
      text: 'Clicked <a#next> "Next". No picture came after it: There is no picture: the page did not draw its picture. Call screenshot to see the page.',
    });
    expect(views.of("w1")).toBeUndefined();
    // where the page said it was is all there is to hold the next press to
    expect(views.path("w1")).toBe("/next");
  });

  test("a point is scaled from the last picture's pixels and sent with the view it was read off", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, views, up } = setup({ tabs: [{ tab: "other" }, tab] });
    // a picture 1400 pixels wide of a view 700 CSS pixels across: two to one
    up(tab, "/form?step=2", SEEN);
    const call = tool.call("w1", { do: "click", at: [824, 601] });
    const { ask, tab: asked } = await sent(asks);
    expect(asked).toBe(tab);
    expect(ask.act).toEqual({ do: "click", at: [412, 300.5] });
    // the page presses only while it is still this view of this page
    expect(ask.seen).toEqual(SEEN);
    expect(ask.page).toBe("/form?step=2");
    tool.done(ask.ask, tab, { did: "clicked <canvas#game>", at: [412, 300.5], page: "/form?step=2" });
    await picture(ask.ask, tab, { seen: SEEN, page: "/form?step=2" });
    expect((await call).isError).toBeUndefined();

    // a picture drawn down to fit: 2576 pixels of a view 3000 across
    views.note("w1", { width: 2576, height: 1000, seen: [3000, 1165, 0, 0, 1], page: "/form?step=2", tab });
    const wide = tool.call("w1", { do: "scroll", at: [1288, 500], by: [0, 100] });
    expect((await sent(asks, 2)).ask.act).toEqual({ do: "scroll", at: [1500, 582.3], by: [0, 100] });
    tool.failed((await sent(asks, 2)).ask.ask, tab, "refused", "nothing there");
    await wide;
  });

  test("a press that landed at no point says none, and what the picture left out is on a line of its own", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, up } = setup({ tabs: [tab] });
    up(tab, "/done");
    const call = tool.call("w1", { do: "key", key: "Enter" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, tab, { did: "pressed Enter on <input#name>,\nwhich submitted its form", page: "/done" });
    await picture(ask.ask, tab, { seen: SEEN, leftOut: ["a frame from another site"] });
    expect((await call).text).toBe(
      "Pressed Enter on <input#name>, which submitted its form. The picture is of your page at /done after it, 1400 by 900 pixels.\nNot in the picture: a frame from another site.",
    );
    // a picture that does not say what view it is of gives the point nothing to be scaled by
    const blind = tool.call("w1", { do: "click", on: "#save" });
    const second = (await sent(asks, 2)).ask;
    tool.done(second.ask, tab, { did: "clicked <button#save>", at: [51, 25], page: "/done" });
    await picture(second.ask, tab);
    expect((await blind).text).toBe(
      "Clicked <button#save>. The picture is of your page at /done after it, 1400 by 900 pixels.",
    );
    // the view's last pixel rounds to the picture's edge and is held inside it; a point the
    // picture does not hold, on a page that changed size under the press, is not said
    const cases: Array<[at: [number, number], said: string]> = [
      [[700, 450], ", with the press at 1399, 899."],
      [[900, 200], "1400 by 900 pixels."],
    ];
    for (const [i, [at, said]] of cases.entries()) {
      const call = tool.call("w1", { do: "click", on: "#save" });
      const { ask: asked } = await sent(asks, 3 + i);
      tool.done(asked.ask, tab, { did: "clicked <button#save>", at, page: "/done" });
      await picture(asked.ask, tab, { seen: SEEN });
      expect((await call).text).toEndWith(said);
    }
  });

  test("a drag's end is a point: both ends are scaled, and it is held to the picture whatever names its start", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, up } = setup({ tabs: [tab] });
    // a page with no picture of the part on screen: no point to end at
    up(tab, "/board");
    const none = await tool.call("w1", { do: "drag", on: "#knob", to: [500, 600] });
    expect(none.text).toBe(
      "A drag ends at a point read off a picture of the part on screen of your page. Take one with screenshot, without full, width or height.",
    );
    up(tab, "/board", SEEN);
    const out = await tool.call("w1", { do: "drag", at: [200, 500], to: [1400, 600] });
    expect(out.text).toBe("1400, 600 is outside your last picture, which is 1400 by 900 pixels.");
    expect(asks).toEqual([]);

    const call = tool.call("w1", { do: "drag", at: [200, 500], to: [500, 601], over: 800 });
    const { ask } = await sent(asks);
    expect(ask.act).toEqual({ do: "drag", at: [100, 250], to: [250, 300.5], over: 800 });
    expect(ask.seen).toEqual(SEEN);
    // the page says where it let go, and the answer says it in the new picture's pixels
    tool.done(ask.ask, tab, { did: "dragged <div.card> and let go over <ul#done>", at: [250, 301], page: "/board" });
    await picture(ask.ask, tab, { seen: SEEN, page: "/board" });
    expect((await call).text).toBe(
      "Dragged <div.card> and let go over <ul#done>. The picture is of your page at /board after it, 1400 by 900 pixels, with the press at 500, 602.",
    );

    // named by selector, its end still binds it to the view
    const named = tool.call("w1", { do: "drag", on: "#knob", to: [500, 600] });
    const second = await sent(asks, 2);
    expect(second.ask.act).toEqual({ do: "drag", on: "#knob", to: [250, 300] });
    expect(second.ask.seen).toEqual(SEEN);
    tool.failed(second.ask.ask, tab, "none", PRESS_MOVED);
    expect((await named).text).toStartWith("Your page is not as it was in your last picture");
    expect(asks).toHaveLength(2);
  });

  test("a point with no picture of the agent's page to read it off, or outside the picture, is refused before any tab is asked", async () => {
    const tab = { tab: "a" };
    const { tool, asks, views, up } = setup({ tabs: [tab] });
    // a page that is up, with a last picture no point can be read off (the whole page, a width)
    up(tab);
    expect((await tool.call("w1", { do: "click", at: [10, 10] })).text).toBe(
      "A point is read off a picture of the part on screen of your page. Take one with screenshot, without full, width or height, or name the element with on.",
    );
    // the last picture was of the person's own preview, where nothing is pressed
    views.noteTheirs("w1");
    expect((await tool.call("w1", { do: "click", at: [10, 10] })).text).toStartWith(
      "Your last picture was of the person's own preview, where no press is made.",
    );
    up(tab, "/form", SEEN);
    for (const at of [
      [1400, 10],
      [10, 900],
      [-1, 10],
    ]) {
      expect((await tool.call("w1", { do: "click", at })).text).toBe(
        "That point is outside your last picture, which is 1400 by 900 pixels.",
      );
    }
    expect(asks).toEqual([]);
  });

  test("plan mode refuses, and so does a page pointed at a backend other people share", async () => {
    const tab = { tab: "a" };
    const plan = setup({ tabs: [tab], mode: "plan" });
    plan.up(tab);
    expect(await plan.tool.call("w1", { do: "click", on: "#save" })).toEqual({
      text: "This worktree is in plan mode, where nothing is changed. Say in the plan what you would press.",
      isError: true,
    });
    const far = setup({
      tabs: [tab],
      remotes: [{ name: "api", remote: "stage", url: "https://api.stage.example.com" }],
    });
    far.up(tab);
    const r = await far.tool.call("w1", { do: "click", on: "#save" });
    expect(r.isError).toBe(true);
    expect(r.text).toStartWith("The page here points api at stage (https://api.stage.example.com)");
    expect([...plan.asks, ...far.asks]).toEqual([]);
    expect((await plan.tool.call("nope", { do: "click", on: "#save" })).text).toBe("unknown worktree");
  });

  test("a hover goes to the page like any press: the page says what kind of hover it could make", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, up } = setup({ tabs: [tab] });
    up(tab, "/done");
    const call = tool.call("w1", { do: "hover", on: "#menu" });
    const { ask } = await sent(asks);
    expect(ask.act).toEqual({ do: "hover", on: "#menu" });
    tool.done(ask.ask, tab, {
      did: "sent hover events to <button#menu>: a menu a script opens is open, one a stylesheet opens with :hover is not",
      page: "/done",
    });
    await picture(ask.ask, tab);
    expect((await call).text).toStartWith(
      "Sent hover events to <button#menu>: a menu a script opens is open, one a stylesheet opens with :hover is not. The picture is of your page at /done after it",
    );
  });

  test("ask mode takes a press only with the person's yes to that very press, on that page, once", async () => {
    const tab = { tab: "a" };
    const { tool, asks, views, up } = setup({ tabs: [tab], mode: "ask" });
    up(tab, "/signup");
    const act = { do: "type", text: "Ada", on: "#name" };
    const unasked = await tool.call("w1", act);
    expect(unasked.isError).toBe(true);
    expect(unasked.text).toStartWith("This worktree is in ask mode, and nobody was asked about this press.");
    // a yes to another press is no yes to this one
    tool.grant("w1", { do: "type", text: "Mallory", on: "#name" });
    expect((await tool.call("w1", act)).isError).toBe(true);
    // the yes, as the card's own input: read the way the call is
    tool.grant("w1", { on: " #name", do: "type", text: "Ada" });
    const call = tool.call("w1", act);
    const { ask } = await sent(asks);
    tool.failed(ask.ask, tab, "refused", "no");
    await call;
    // spent: the same call again was not asked about
    expect((await tool.call("w1", act)).text).toStartWith("This worktree is in ask mode");
    expect(asks).toHaveLength(1);
    // and a yes given in another worktree is not this one's
    tool.grant("w2", act);
    expect((await tool.call("w1", act)).isError).toBe(true);
    // a yes given with the agent's page on one page is no yes once it is on another
    tool.grant("w1", act);
    views.settle("w1", tab, "/account/delete");
    expect((await tool.call("w1", act)).text).toStartWith("This worktree is in ask mode");
    expect(asks).toHaveLength(1);
  });

  test("what the agent's page threw after the press ends the answer, under the line the row reads the point off", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, errors, clock, up } = setup({ tabs: [tab] });
    up(tab, "/done");
    // thrown before the press, and thrown by the person's own page: neither is this press's
    errors.report("w1", "ResizeObserver loop limit exceeded", true);
    clock.now += 5000;
    const call = tool.call("w1", { do: "click", on: "#save" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, tab, { did: 'clicked <button#save> "Save"', at: [51, 25], page: "/done" });
    // the page throws while it settles, before it draws
    clock.now += 100;
    errors.report("w1", "unhandled rejection: TypeError: Failed to fetch", true);
    clock.now += 20;
    errors.report("w1", "save is not a function (src/Form.tsx:41)", true);
    errors.report("w1", "the person's page threw meanwhile");
    await picture(ask.ask, tab, { seen: SEEN, leftOut: ["a frame from another site"] });
    const { text } = await call;
    expect(text).toBe(
      [
        'Clicked <button#save> "Save". The picture is of your page at /done after it, 1400 by 900 pixels, with the press at 102, 50.',
        "Not in the picture: a frame from another site.",
        "Your page has thrown since the press:",
        "- unhandled rejection: TypeError: Failed to fetch",
        "- save is not a function (src/Form.tsx:41)",
      ].join("\n"),
    );
    // the ring's point is still read off the first line, whatever a throw says of itself
    expect(pressedAt(text)).toEqual([102 / 1400, 50 / 900]);

    const spoof = tool.call("w1", { do: "key", key: "Enter" });
    const second = (await sent(asks, 2)).ask;
    tool.done(second.ask, tab, { did: "pressed Enter on <input#name>", page: "/done" });
    clock.now += 100;
    errors.report("w1", "x, 1400 by 900 pixels, with the press at 7, 7.", true);
    await picture(second.ask, tab, { seen: SEEN });
    const told = (await spoof).text;
    expect(told).toEndWith("\nYour page has thrown since the press:\n- x, 1400 by 900 pixels, with the press at 7, 7.");
    expect(pressedAt(told)).toBeNull();
  });

  test("a press that loaded a page is told what the new page threw, and is held to that page from then on", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, errors, clock, up } = setup({ tabs: [tab] });
    up(tab, "/");
    const call = tool.call("w1", { do: "click", on: "a#next" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, tab, { did: 'clicked <a#next> "Next"', page: "/" });
    clock.now += 10;
    errors.report("w1", "the old page's last word", true);
    // the press left the page: what the old one threw went with it
    errors.loaded("w1", true);
    clock.now += 200;
    errors.report("w1", "items is undefined (src/Next.tsx:9)", true);
    await picture(ask.ask, tab, { seen: SEEN, page: "/next" });
    expect((await call).text).toBe(
      'Clicked <a#next> "Next". The picture is of your page at /next after it, 1400 by 900 pixels.\nYour page has thrown since the press:\n- items is undefined (src/Next.tsx:9)',
    );
    // the next press is asked for the page the picture showed, not the one the press began on
    const next = tool.call("w1", { do: "click", on: "#save" });
    const second = (await sent(asks, 2)).ask;
    expect(second.page).toBe("/next");
    tool.failed(second.ask, tab, "refused", "no");
    await next;
  });

  test("two presses of one worktree go one behind the other, and a stopped turn's second is not made", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, up } = setup({ tabs: [tab] });
    up(tab, "/done");
    const first = tool.call("w1", { do: "type", text: "Ada", on: "#name" });
    const second = tool.call("w1", { do: "key", key: "Enter" });
    const one = await sent(asks);
    await new Promise((r) => setTimeout(r, 5));
    // the second waits on the first's whole answer
    expect(asks).toHaveLength(1);
    tool.done(one.ask.ask, tab, { did: "typed 3 characters into <input#name>", page: "/done" });
    await picture(one.ask.ask, tab);
    await first;
    const two = await sent(asks, 2);
    expect(two.ask.act).toEqual({ do: "key", key: "Enter" });
    tool.failed(two.ask.ask, tab, "refused", "no");
    await second;

    const stopped = setup({ tabs: [tab] });
    stopped.up(tab);
    const a = stopped.tool.call("w1", { do: "click", on: "#one" });
    const b = stopped.tool.call("w1", { do: "click", on: "#two" });
    const asked = await sent(stopped.asks);
    stopped.world.turning = false;
    stopped.tool.failed(asked.ask.ask, tab, "refused", "no");
    await a;
    expect(await b).toEqual({
      text: "The turn this press was part of was stopped before its turn came, so nothing was pressed.",
      isError: true,
    });
    expect(stopped.asks).toHaveLength(1);
  });

  describe("a preview command that gives a still of its own: a program behind a page", () => {
    const own = { still: STILL_AT, input: INPUT_AT };

    test("a key goes to the command, with a tab open or none, and the still after it is the answer", async () => {
      for (const tabs of [[], [{ tab: "a" }]]) {
        const { tool, posts, views, asks } = setup({ tabs, ...own });
        const r = await tool.call("w1", { do: "key", key: "Enter" });
        expect(posts).toEqual([
          { t: "key", key: "Enter", code: "Enter", down: true, repeat: false },
          { t: "key", key: "Enter", code: "Enter", down: false, repeat: false },
        ]);
        expect(r).toEqual({
          text: `${PROGRAM}, so this went to \`web\`'s own screen (/input): pressed Enter. The picture is its still (/still.png) after it, the program's screen without the page around it, 1080 by 2400 pixels.`,
          images: [{ data: PNG.toString("base64"), mimeType: "image/png" }],
        });
        // no page of the agent's is asked for: a second viewer could take the program's screen
        expect(asks).toEqual([]);
        // the next point is read off that still
        expect(views.still("w1")).toEqual({ width: 1080, height: 2400 });
      }
    });

    test("a point is read off the command's still: the one screenshot gave, then the one each press gives", async () => {
      const { tool, shots, posts, views, screen } = setup({ tabs: [{ tab: "a" }], ...own });
      // no picture yet: there is nothing a point could have been read off
      expect((await tool.call("w1", { do: "click", at: [540, 600] })).text).toContain(
        "A place on the program's screen is read off a picture of it.",
      );
      expect(posts).toEqual([]);
      await shots.call("w1", {});
      expect(views.still("w1")).toEqual({ width: 1080, height: 2400 });
      // the screen turns on its side with the press, and the next point is in the new still
      screen.read = { ...SCREEN, width: 2400, height: 1080 };
      const r = await tool.call("w1", { do: "click", at: [540, 600] });
      expect(r.text).toStartWith(
        `${PROGRAM}, so this went to \`web\`'s own screen (/input): tapped at 540, 600. The picture is its still (/still.png) after it, the program's screen without the page around it, 2400 by 1080 pixels, with the press at 1200, 270.`,
      );
      expect(pressedAt(r.text)).toEqual([0.5, 0.25]);
      expect(posts).toEqual([
        { t: "touch", phase: "start", id: 0, x: 0.5, y: 0.25 },
        { t: "touch", phase: "end", id: 0, x: 0.5, y: 0.25 },
      ]);
      await tool.call("w1", { do: "click", at: [600, 540] });
      expect(posts.at(-1)).toEqual({ t: "touch", phase: "end", id: 0, x: 0.25, y: 0.5 });
      expect((await tool.call("w1", { do: "click", at: [600, 1500] })).text).toContain(
        "600, 1500 is outside the picture, which is 2400 by 1080 pixels.",
      );
    });

    test("a drag between two points of the still is one finger carried across the program's screen", async () => {
      const { tool, asks, posts, views } = setup({ tabs: [{ tab: "a" }], ...own });
      // an element is a page's, and the program's screen has none
      expect((await tool.call("w1", { do: "drag", on: "#knob", to: [540, 1200] })).isError).toBe(true);
      views.noteStill("w1", { width: 1080, height: 2400 });
      const r = await tool.call("w1", { do: "drag", at: [108, 240], to: [540, 1200] });
      expect(r.text).toStartWith(
        `${PROGRAM}, so this went to \`web\`'s own screen (/input): dragged a finger from 108, 240 to 540, 1200.`,
      );
      expect(asks).toEqual([]);
      expect(posts[0]).toEqual({ t: "touch", phase: "start", id: 0, x: 0.1, y: 0.1 });
      expect(posts.at(-1)).toEqual({ t: "touch", phase: "end", id: 0, x: 0.5, y: 0.5 });
      expect(posts).toHaveLength(10);
    });

    test("what a screen cannot take is refused with nothing sent, and the still stays the picture", async () => {
      const { tool, posts, views } = setup({ tabs: [], ...own });
      views.noteStill("w1", { width: 1080, height: 2400 });
      for (const act of [
        { do: "click", on: "#save" },
        { do: "hover", at: [10, 10] },
      ]) {
        const r = await tool.call("w1", act);
        expect(r.isError).toBe(true);
        expect(r.text).toStartWith(`${PROGRAM}, so a press goes to \`web\`'s own screen (/input). `);
      }
      expect(posts).toEqual([]);
      expect(views.still("w1")).toEqual({ width: 1080, height: 2400 });
    });

    test("a press that went out and brought no still back leaves no picture to read a point off", async () => {
      const failed = "/still.png on `web` answered 503.";
      const { tool, posts, views } = setup({ tabs: [], ...own, read: { failed } });
      views.noteStill("w1", { width: 1080, height: 2400 });
      const r = await tool.call("w1", { do: "click", at: [540, 600] });
      expect(r).toEqual({
        text: `${PROGRAM}, so this went to \`web\`'s own screen (/input): tapped at 540, 600. No picture came after it: ${failed}`,
      });
      expect(posts).toHaveLength(2);
      expect(views.still("w1")).toBeUndefined();
      expect((await tool.call("w1", { do: "click", at: [540, 600] })).isError).toBe(true);
      expect(posts).toHaveLength(2);
    });

    test("the gates hold before the command is sent anything", async () => {
      const plan = setup({ tabs: [], mode: "plan", ...own });
      expect((await plan.tool.call("w1", { do: "key", key: "Enter" })).text).toContain("plan mode");
      const ask = setup({ tabs: [], mode: "ask", ...own });
      expect((await ask.tool.call("w1", { do: "key", key: "Enter" })).text).toContain("nobody was asked");
      const stopped = setup({ tabs: [], ...own });
      stopped.world.turning = false;
      expect((await stopped.tool.call("w1", { do: "key", key: "Enter" })).text).toContain("was stopped");
      expect([...plan.posts, ...ask.posts, ...stopped.posts]).toEqual([]);
    });

    test("a command that names no input path, or is not running, takes none", async () => {
      const none = setup({ tabs: [{ tab: "a" }], still: STILL_AT });
      none.views.noteStill("w1", { width: 1080, height: 2400 });
      expect(await none.tool.call("w1", { do: "click", at: [540, 600] })).toEqual({
        text: `${PROGRAM}, and its command names no \`input\` path to take a press on its screen. Add \`input\` beside \`still\` in the settings file, or say what you would press.`,
        isError: true,
      });
      // no page of the agent's is put in its place
      expect(none.asks).toEqual([]);
      const down = setup({ tabs: [], still: "down", input: "down" });
      expect(await down.tool.call("w1", { do: "key", key: "Enter" })).toEqual({
        text: `${PROGRAM}. Its preview command takes input for its own screen, and is not running to take any.`,
        isError: true,
      });
      expect([...none.posts, ...down.posts]).toEqual([]);
    });
  });
});

describe("Views", () => {
  const tab = {};

  test("a picture of the agent's page takes the still's place as the last one, and the still takes a page's", () => {
    const views = new Views();
    views.noteStill("w1", { width: 160, height: 144 });
    views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab });
    expect(views.still("w1")).toBeUndefined();
    views.noteStill("w1", { width: 160, height: 144 });
    expect(views.of("w1")).toBeUndefined();
    expect(views.still("w1")).toEqual({ width: 160, height: 144 });
    views.noteTheirs("w1");
    expect(views.still("w1")).toBeUndefined();
    expect(views.wasTheirs("w1")).toBe(true);
    views.note("w1", null);
    expect(views.wasTheirs("w1")).toBe(false);
  });

  test("a tab that closed took the pages it held, and each is remembered as one the agent had", () => {
    const views = new Views();
    const other = {};
    views.settle("w1", tab, "/form");
    views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/form", tab });
    views.settle("w2", other, "/");
    views.left(tab);
    expect(views.home("w1")).toBeUndefined();
    expect(views.of("w1")).toBeUndefined();
    expect(views.path("w1")).toBe("/form");
    expect(views.had("w1")).toBe(true);
    expect(views.home("w2")).toBe(other);
    expect(views.had("w3")).toBe(false);
  });
});
