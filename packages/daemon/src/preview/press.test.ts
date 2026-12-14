import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type PermissionMode,
  PRESS_ELSEWHERE,
  PRESS_MOVED,
  PRESS_NO_POINTER,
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
import { Views } from "./views.ts";

// The `press` tool: the daemon presses nothing itself, so the whole of it is what it lets
// through, which one tab is asked, when another may be, and what the agent is told.

const PNG = Buffer.from("\x89PNG\r\n\x1a\n a picture", "latin1");
const SEEN: Seen = [700, 450, 0, 120, 1765670000000];
/** a preview command that gives a still of its program's screen and takes input for it */
const STILL_AT: StillSource = { name: "web", path: "/still.png", url: "http://127.0.0.1:4100/still.png", port: 4100 };
const INPUT_AT: InputSource = { name: "web", path: "/input", url: "http://127.0.0.1:4100/input", port: 4100 };
const SCREEN: Still = { bytes: PNG, mimeType: "image/png", width: 1080, height: 2400 };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(
  o: {
    /** the open tabs, in the order the socket layer would rank them */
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
    const open = world.tabs.filter((t) => !pick.tried.has(t));
    const to = pick.only ? open.find((t) => t === pick.only) : (open.find((t) => t === pick.prefer) ?? open[0]);
    if (!to) return sent(null);
    pick.tried.add(to);
    asks.push({ ask, tab: to });
    sent(to);
  });
  // what the page threw, as the shell would forward it, on a clock the test moves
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
  /** a picture a tab sends, uploaded the way the shell uploads one */
  const picture = async (ask: string, tab: object, extra: { seen?: Seen; page?: string; leftOut?: string[] } = {}) =>
    shots.taken(
      {
        ask,
        upload: (await uploads.put("image", "image/png", [PNG])).upload,
        fresh: false,
        page: extra.page ?? "/done",
        width: 1400,
        height: 900,
        leftOut: extra.leftOut ?? [],
        ...(extra.seen ? { seen: extra.seen } : {}),
      },
      tab,
    );
  return { tool, shots, views, uploads, asks, world, picture, dir, errors, clock, posts, screen };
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
    expect(parse({ do: "go", path: "/orders?tab=open#top", count: 2 })).toEqual({
      do: "go",
      path: "/orders?tab=open#top",
    });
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
    expect(parse({ do: "go" })).toContain("go needs path");
    // a page of the preview and nothing else: no other site, no scheme, no second slash
    for (const path of ["settings", "//evil.example/x", "https://evil.example", "/a b", "", `/${"x".repeat(2000)}`]) {
      expect(parse({ do: "go", path })).toContain("go needs path");
    }
    expect(parse({ do: "go", path: "/settings", on: "#save" })).toContain("no target");
  });
});

describe("PressTool", () => {
  test("the tool is named, and takes one act", () => {
    const { tool } = setup();
    expect(tool.tool().name).toBe(PRESS_TOOL);
    expect(tool.tool().inputSchema.required).toEqual(["do"]);
  });

  test("one tab is asked, and the answer is what the page said with the picture after it", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, views, dir } = setup({ tabs: [tab, { tab: "b" }] });
    const call = tool.call("w1", { do: "click", on: "#save" });
    const { ask } = await sent(asks);
    expect(ask.act).toEqual({ do: "click", on: "#save" });
    // a press by selector is bound to no view
    expect(ask.seen).toBeUndefined();
    tool.done(ask.ask, tab, { did: 'clicked <button#save> "Save"', at: [51, 25], page: "/form" });
    await picture(ask.ask, tab, { seen: SEEN });
    const result = await call;
    expect(result.isError).toBeUndefined();
    // where it landed is said in the picture's pixels: twice the page's, in a picture 1400
    // across of a view 700 across
    expect(result.text).toBe(
      'Clicked <button#save> "Save". The picture is of /done after it, 1400 by 900 pixels, with the press at 102, 50.',
    );
    expect(result.images).toEqual([{ data: PNG.toString("base64"), mimeType: "image/png" }]);
    // one tab, once
    expect(asks).toHaveLength(1);
    // the picture is the agent's last now, and its upload is let go of
    expect(views.of("w1")).toMatchObject({ width: 1400, seen: SEEN, page: "/done", tab });
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a go is asked of one tab like any press, and its picture is one a point can be read off", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, views } = setup({ tabs: [tab] });
    // the last picture was of a page loaded in a frame of its own: no point could be read off it
    expect(views.of("w1")).toBeUndefined();
    const call = tool.call("w1", { do: "go", path: "/settings" });
    const { ask } = await sent(asks);
    expect(ask).toEqual({ ask: ask.ask, act: { do: "go", path: "/settings" } });
    tool.done(ask.ask, tab, { did: "went to /settings", page: "/settings" });
    await picture(ask.ask, tab, { seen: SEEN, page: "/settings" });
    const result = await call;
    expect(result.isError).toBeUndefined();
    expect(result.text).toBe("Went to /settings. The picture is of /settings after it, 1400 by 900 pixels.");
    expect(views.of("w1")).toMatchObject({ seen: SEEN, page: "/settings", tab });
  });

  test("a go whose page never says it loaded is told as that, and leaves no picture to read a point off", async () => {
    const tab = { tab: "a" };
    const { tool, asks, views } = setup({ tabs: [tab, { tab: "b" }] });
    views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab });
    const call = tool.call("w1", { do: "go", path: "/nope" });
    const { ask } = await sent(asks);
    tool.failed(ask.ask, tab, "unknown", "the preview did not open that page");
    const result = await call;
    expect(result.isError).toBe(true);
    expect(result.text).toStartWith("No page said it loaded after the preview was sent to that path");
    // the frame was sent somewhere: no other tab is asked to send its own
    expect(asks).toHaveLength(1);
    expect(views.of("w1")).toBeUndefined();
  });

  test("an answer from a tab that was not the one asked is not heard", async () => {
    const tab = { tab: "a" };
    const { tool, asks } = setup({ tabs: [tab], outcomeMs: 30 });
    const call = tool.call("w1", { do: "click", on: "#save" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, { tab: "stranger" }, { did: "clicked it", page: "/" });
    expect((await call).text).toContain("may or may not have landed");
  });

  test("a tab that sent its page nothing lets the next be asked; no tab at all says Toyon is not open", async () => {
    const a = { tab: "a" };
    const b = { tab: "b" };
    const { tool, asks, picture } = setup({ tabs: [a, b] });
    const call = tool.call("w1", { do: "key", key: "Enter" });
    const first = await sent(asks);
    expect(first.tab).toBe(a);
    tool.failed(first.ask.ask, a, "none", "this tab cannot draw that preview");
    const second = await sent(asks, 2);
    expect(second.tab).toBe(b);
    // each tab is asked under a name of its own
    expect(second.ask.ask).not.toBe(first.ask.ask);
    tool.done(second.ask.ask, b, { did: "pressed Enter on <input#name>", page: "/" });
    await picture(second.ask.ask, b);
    expect((await call).text).toStartWith("Pressed Enter on <input#name>.");

    const none = setup({ tabs: [] });
    const refused = await none.tool.call("w1", { do: "click", on: "#save" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toStartWith("Toyon is not open in any browser tab");
  });

  test("when every tab sent nothing, the agent is told what the last one said", async () => {
    const a = { tab: "a" };
    const { tool, asks } = setup({ tabs: [a] });
    const call = tool.call("w1", { do: "click", on: "#save" });
    const { ask } = await sent(asks);
    tool.failed(ask.ask, a, "none", "this worktree's preview is not running");
    const result = await call;
    expect(result.isError).toBe(true);
    expect(result.text).toBe("No tab could press in this preview: this worktree's preview is not running.");
  });

  test("the page's refusal, a press that went unanswered and a closed tab each end the call: no other tab is asked", async () => {
    const a = { tab: "a" };
    const b = { tab: "b" };
    const refusedBy = setup({ tabs: [a, b] });
    const no = refusedBy.tool.call("w1", { do: "click", on: "#send" });
    const one = await sent(refusedBy.asks);
    refusedBy.tool.failed(one.ask.ask, a, "refused", '<button#send> "Send" is disabled.');
    expect(await no).toEqual({ text: '<button#send> "Send" is disabled.', isError: true });
    expect(refusedBy.asks).toHaveLength(1);

    const lost = setup({ tabs: [a, b] });
    lost.views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab: a });
    const maybe = lost.tool.call("w1", { do: "click", on: "#save" });
    const two = await sent(lost.asks);
    lost.tool.failed(two.ask.ask, a, "unknown", "the page did not say what the press did");
    expect((await maybe).text).toContain("may or may not have landed");
    expect(lost.asks).toHaveLength(1);
    // whatever the page is now, it is not known to be the last picture's
    expect(lost.views.of("w1")).toBeUndefined();

    const closed = setup({ tabs: [a, b] });
    const gone = closed.tool.call("w1", { do: "click", on: "#save" });
    await sent(closed.asks);
    closed.tool.gone(a);
    expect((await gone).text).toContain("may or may not have landed");
    expect(closed.asks).toHaveLength(1);

    const silent = setup({ tabs: [a, b], outcomeMs: 30 });
    expect((await silent.tool.call("w1", { do: "click", on: "#save" })).text).toContain("may or may not have landed");
    expect(silent.asks).toHaveLength(1);
  });

  test("a picture of a page loaded in a frame of its own leaves no picture to read a point off", async () => {
    const tab = { tab: "a" };
    const { tool, shots, views, asks } = setup({ tabs: [tab] });
    views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab });
    const taken = { ask: "k", upload: "u", page: "/settings", width: 1400, height: 900, leftOut: [] };
    // the frame it was drawn in is gone, whatever view its picture names
    shots.note("w1", { bytes: PNG, mimeType: "image/png", taken: { ...taken, fresh: true, seen: SEEN }, tab });
    expect(views.of("w1")).toBeUndefined();
    const refused = await tool.call("w1", { do: "click", at: [10, 10] });
    expect(refused.isError).toBe(true);
    expect(asks).toEqual([]);
    // the person's own page, drawn as it stands, is one again
    shots.note("w1", { bytes: PNG, mimeType: "image/png", taken: { ...taken, fresh: false, seen: SEEN }, tab });
    expect(views.of("w1")).toMatchObject({ page: "/settings", tab });
  });

  test("a press with no picture after it is still told, and leaves no picture to read a point off", async () => {
    const tab = { tab: "a" };
    const { tool, asks, shots, views } = setup({ tabs: [tab] });
    views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab });
    const call = tool.call("w1", { do: "click", on: "a#next" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, tab, { did: 'clicked <a#next> "Next"', page: "/" });
    shots.failed(ask.ask, "There is no picture: the page did not draw its picture.");
    const result = await call;
    expect(result.isError).toBeUndefined();
    expect(result.text).toBe(
      'Clicked <a#next> "Next". No picture came after it: There is no picture: the page did not draw its picture. Call screenshot to see the page.',
    );
    expect(views.of("w1")).toBeUndefined();

    const slow = setup({ tabs: [tab], outcomeMs: 20, pictureMs: 20 });
    const late = slow.tool.call("w1", { do: "click", on: "a#next" });
    const second = await sent(slow.asks);
    slow.tool.done(second.ask.ask, tab, { did: "clicked it", page: "/" });
    expect((await late).text).toContain("No picture came after it");
  });

  test("a point is scaled from the last picture's pixels and asked only of the tab that drew it", async () => {
    const drew = { tab: "drew" };
    const other = { tab: "other" };
    const { tool, asks, picture, views } = setup({ tabs: [other, drew] });
    // a picture 1400 pixels wide of a view 700 CSS pixels across: two to one
    views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/form?step=2", tab: drew });
    const call = tool.call("w1", { do: "click", at: [824, 601] });
    const { ask, tab } = await sent(asks);
    expect(tab).toBe(drew);
    expect(ask.act).toEqual({ do: "click", at: [412, 300.5] });
    // the page presses only while it is still this view of this page
    expect(ask.seen).toEqual(SEEN);
    expect(ask.page).toBe("/form?step=2");
    tool.done(ask.ask, drew, { did: "clicked <canvas#game>", at: [412, 300.5], page: "/form?step=2" });
    await picture(ask.ask, drew, { seen: SEEN, page: "/form?step=2" });
    expect((await call).isError).toBeUndefined();

    // a picture drawn down to fit: 2576 pixels of a view 3000 across
    views.note("w1", { width: 2576, height: 1000, seen: [3000, 1165, 0, 0, 1], page: "/", tab: drew });
    const wide = tool.call("w1", { do: "scroll", at: [1288, 500], by: [0, 100] });
    expect((await sent(asks, 2)).ask.act).toEqual({ do: "scroll", at: [1500, 582.3], by: [0, 100] });
    tool.failed((await sent(asks, 2)).ask.ask, drew, "refused", "nothing there");
    await wide;
  });

  test("a press that landed at no point says none, and what the picture left out is on a line of its own", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture } = setup({ tabs: [tab] });
    const call = tool.call("w1", { do: "key", key: "Enter" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, tab, { did: "pressed Enter on <input#name>,\nwhich submitted its form", page: "/form" });
    await picture(ask.ask, tab, { seen: SEEN, leftOut: ["a frame from another site"] });
    expect((await call).text).toBe(
      "Pressed Enter on <input#name>, which submitted its form. The picture is of /done after it, 1400 by 900 pixels.\nNot in the picture: a frame from another site.",
    );
    // a picture that does not say what view it is of gives the point nothing to be scaled by
    const blind = tool.call("w1", { do: "click", on: "#save" });
    const second = (await sent(asks, 2)).ask;
    tool.done(second.ask, tab, { did: "clicked <button#save>", at: [51, 25], page: "/form" });
    await picture(second.ask, tab);
    expect((await blind).text).toBe("Clicked <button#save>. The picture is of /done after it, 1400 by 900 pixels.");
    // the view's last pixel rounds to the picture's edge and is held inside it; a point the
    // picture does not hold, on a page that changed size under the press, is not said
    const cases: Array<[at: [number, number], said: string]> = [
      [[700, 450], ", with the press at 1399, 899."],
      [[900, 200], "1400 by 900 pixels."],
    ];
    for (const [i, [at, said]] of cases.entries()) {
      const call = tool.call("w1", { do: "click", on: "#save" });
      const { ask: asked } = await sent(asks, 3 + i);
      tool.done(asked.ask, tab, { did: "clicked <button#save>", at, page: "/form" });
      await picture(asked.ask, tab, { seen: SEEN });
      expect((await call).text).toEndWith(said);
    }
  });

  test("a drag's end is a point: both ends are scaled, and it is held to the picture whatever names its start", async () => {
    const drew = { tab: "drew" };
    const { tool, asks, views, picture } = setup({ tabs: [{ tab: "other" }, drew] });
    // no picture, no point to end at
    const none = await tool.call("w1", { do: "drag", on: "#knob", to: [500, 600] });
    expect(none.text).toStartWith("A drag ends at a point read off a picture of the part on screen.");
    views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/board", tab: drew });
    const out = await tool.call("w1", { do: "drag", at: [200, 500], to: [1400, 600] });
    expect(out.text).toBe("1400, 600 is outside your last picture, which is 1400 by 900 pixels.");
    expect(asks).toEqual([]);

    const call = tool.call("w1", { do: "drag", at: [200, 500], to: [500, 601], over: 800 });
    const { ask, tab } = await sent(asks);
    expect(tab).toBe(drew);
    expect(ask.act).toEqual({ do: "drag", at: [100, 250], to: [250, 300.5], over: 800 });
    expect(ask.seen).toEqual(SEEN);
    // the page says where it let go, and the answer says it in the new picture's pixels
    tool.done(ask.ask, drew, { did: "dragged <div.card> and let go over <ul#done>", at: [250, 301], page: "/board" });
    await picture(ask.ask, drew, { seen: SEEN, page: "/board" });
    expect((await call).text).toBe(
      "Dragged <div.card> and let go over <ul#done>. The picture is of /board after it, 1400 by 900 pixels, with the press at 500, 602.",
    );

    // named by selector, its end still binds it to the tab that drew and to the view
    const named = tool.call("w1", { do: "drag", on: "#knob", to: [500, 600] });
    const second = await sent(asks, 2);
    expect(second.tab).toBe(drew);
    expect(second.ask.act).toEqual({ do: "drag", on: "#knob", to: [250, 300] });
    expect(second.ask.seen).toEqual(SEEN);
    tool.failed(second.ask.ask, drew, "none", PRESS_MOVED);
    expect((await named).text).toStartWith("The preview is not as it was in your last picture");
    expect(asks).toHaveLength(2);
  });

  test("a point with no picture to read it off, or outside the picture, is refused before any tab is asked", async () => {
    const tab = { tab: "a" };
    const { tool, asks, views } = setup({ tabs: [tab] });
    const none = await tool.call("w1", { do: "click", at: [10, 10] });
    expect(none.isError).toBe(true);
    expect(none.text).toStartWith("A point is read off a picture of the part on screen.");
    views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab });
    const out = await tool.call("w1", { do: "click", at: [1400, 10] });
    expect(out.text).toBe("That point is outside your last picture, which is 1400 by 900 pixels.");
    expect(asks).toEqual([]);
  });

  test("a point whose page moved on, or whose tab is gone, asks for a new picture; another tab is never tried", async () => {
    const drew = { tab: "drew" };
    const other = { tab: "other" };
    for (const reason of [PRESS_MOVED, PRESS_ELSEWHERE]) {
      const { tool, asks, views } = setup({ tabs: [drew, other] });
      views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab: drew });
      const call = tool.call("w1", { do: "click", at: [10, 10] });
      const { ask } = await sent(asks);
      tool.failed(ask.ask, drew, "none", reason);
      const result = await call;
      expect(result.isError).toBe(true);
      expect(result.text).toStartWith("The preview is not as it was in your last picture");
      expect(asks).toHaveLength(1);
    }
    const gone = setup({ tabs: [other] });
    gone.views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab: drew });
    const result = await gone.tool.call("w1", { do: "click", at: [10, 10] });
    expect(result.text).toStartWith("The preview is not as it was in your last picture");
    expect(gone.asks).toEqual([]);
    // the tab is there and cannot press for a reason of its own: that reason is passed on
    const busy = setup({ tabs: [drew] });
    busy.views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab: drew });
    const call = busy.tool.call("w1", { do: "click", at: [10, 10] });
    busy.tool.failed((await sent(busy.asks)).ask.ask, drew, "none", "the person is picking an element in the preview");
    expect((await call).text).toBe(
      "No tab could press in this preview: the person is picking an element in the preview.",
    );
  });

  test("a press by selector goes first to the tab that drew the agent's last picture", async () => {
    const drew = { tab: "drew" };
    const { tool, asks, views } = setup({ tabs: [{ tab: "first" }, drew] });
    views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab: drew });
    const call = tool.call("w1", { do: "click", on: "#save" });
    const { ask, tab } = await sent(asks);
    expect(tab).toBe(drew);
    tool.failed(ask.ask, drew, "refused", "no");
    await call;
  });

  test("plan mode refuses, and so does a page pointed at a backend other people share", async () => {
    const plan = setup({ mode: "plan" });
    const inPlan = await plan.tool.call("w1", { do: "click", on: "#save" });
    expect(inPlan).toEqual({
      text: "This worktree is in plan mode, where nothing is changed. Say in the plan what you would press.",
      isError: true,
    });
    const far = setup({ remotes: [{ name: "api", remote: "stage", url: "https://api.stage.example.com" }] });
    const pointed = await far.tool.call("w1", { do: "click", on: "#save" });
    expect(pointed.isError).toBe(true);
    expect(pointed.text).toBe(
      "The page here points api at stage (https://api.stage.example.com), a backend other people share, so a press there is the person's to make. Say what you would press.",
    );
    expect([...plan.asks, ...far.asks]).toEqual([]);
    expect((await setup().tool.call("nope", { do: "click", on: "#save" })).text).toBe("unknown worktree");
  });

  test("a hover goes on past a tab with no real pointer, and with none anywhere says where one is", async () => {
    const browser = { tab: "browser" };
    const app = { tab: "app" };
    const both = setup({ tabs: [browser, app] });
    const call = both.tool.call("w1", { do: "hover", on: "#menu" });
    const first = await sent(both.asks);
    expect(first.ask.act).toEqual({ do: "hover", on: "#menu" });
    both.tool.failed(first.ask.ask, browser, "none", PRESS_NO_POINTER);
    const second = await sent(both.asks, 2);
    expect(second.tab).toBe(app);
    both.tool.done(second.ask.ask, app, { did: 'moved the pointer onto <a#menu> "Products"', at: [80, 40], page: "/" });
    await both.picture(second.ask.ask, app);
    expect((await call).text).toStartWith('Moved the pointer onto <a#menu> "Products".');

    const alone = setup({ tabs: [browser] });
    const refused = alone.tool.call("w1", { do: "hover", on: "#menu" });
    const { ask } = await sent(alone.asks);
    alone.tool.failed(ask.ask, browser, "none", PRESS_NO_POINTER);
    const result = await refused;
    expect(result.isError).toBe(true);
    expect(result.text).toStartWith("Hover needs Toyon's Mac app, where the pointer is real.");
  });

  test("ask mode takes a press only with the person's yes to that very press, once", async () => {
    const tab = { tab: "a" };
    const { tool, asks } = setup({ tabs: [tab], mode: "ask" });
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
    // a hover is a press like any other here
    const hover = { do: "hover", on: "#menu" };
    expect((await tool.call("w1", hover)).text).toStartWith("This worktree is in ask mode");
    tool.grant("w1", hover);
    const hovered = tool.call("w1", hover);
    const asked = await sent(asks, 2);
    tool.failed(asked.ask.ask, tab, "refused", "no");
    expect((await hovered).text).toBe("No.");
  });

  test("what the page threw after the press ends the answer, under the line the row reads the point off", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, errors, clock } = setup({ tabs: [tab] });
    // thrown before the press: the paragraph behind a message says it, and this answer does not
    errors.report("w1", "ResizeObserver loop limit exceeded");
    clock.now += 5000;
    const call = tool.call("w1", { do: "click", on: "#save" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, tab, { did: 'clicked <button#save> "Save"', at: [51, 25], page: "/form" });
    // the page throws while it settles, before it draws
    clock.now += 100;
    errors.report("w1", "unhandled rejection: TypeError: Failed to fetch");
    clock.now += 20;
    errors.report("w1", "save is not a function (src/Form.tsx:41)");
    await picture(ask.ask, tab, { seen: SEEN, leftOut: ["a frame from another site"] });
    const { text } = await call;
    expect(text).toBe(
      [
        'Clicked <button#save> "Save". The picture is of /done after it, 1400 by 900 pixels, with the press at 102, 50.',
        "Not in the picture: a frame from another site.",
        "The page has thrown since the press:",
        "- unhandled rejection: TypeError: Failed to fetch",
        "- save is not a function (src/Form.tsx:41)",
      ].join("\n"),
    );
    // the ring's point is still read off the first line, whatever a throw says of itself
    expect(pressedAt(text)).toEqual([102 / 1400, 50 / 900]);

    const spoof = tool.call("w1", { do: "key", key: "Enter" });
    const second = (await sent(asks, 2)).ask;
    tool.done(second.ask, tab, { did: "pressed Enter on <input#name>", page: "/form" });
    clock.now += 100;
    errors.report("w1", "x, 1400 by 900 pixels, with the press at 7, 7.");
    await picture(second.ask, tab, { seen: SEEN });
    const told = (await spoof).text;
    expect(told).toEndWith("\nThe page has thrown since the press:\n- x, 1400 by 900 pixels, with the press at 7, 7.");
    expect(pressedAt(told)).toBeNull();
  });

  test("a press that loaded a page is told what the new page threw, and one with no picture is told all the same", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture, shots, errors, clock } = setup({ tabs: [tab] });
    const call = tool.call("w1", { do: "click", on: "a#next" });
    const { ask } = await sent(asks);
    tool.done(ask.ask, tab, { did: 'clicked <a#next> "Next"', page: "/" });
    clock.now += 10;
    errors.report("w1", "the old page's last word");
    // the press left the page: what the old one threw went with it
    errors.loaded("w1");
    clock.now += 200;
    errors.report("w1", "items is undefined (src/Next.tsx:9)");
    await picture(ask.ask, tab, { seen: SEEN, page: "/next" });
    expect((await call).text).toBe(
      'Clicked <a#next> "Next". The picture is of /next after it, 1400 by 900 pixels.\nThe page has thrown since the press:\n- items is undefined (src/Next.tsx:9)',
    );

    clock.now += 5000;
    const blind = tool.call("w1", { do: "click", on: "#save" });
    const second = (await sent(asks, 2)).ask;
    tool.done(second.ask, tab, { did: "clicked <button#save>", page: "/next" });
    clock.now += 100;
    errors.report("w1", "boom");
    shots.failed(second.ask, "There is no picture: the page did not draw its picture.");
    expect((await blind).text).toBe(
      "Clicked <button#save>. No picture came after it: There is no picture: the page did not draw its picture. Call screenshot to see the page.\nThe page has thrown since the press:\n- boom",
    );
  });

  test("two presses of one worktree go one behind the other, and a stopped turn's second is not made", async () => {
    const tab = { tab: "a" };
    const { tool, asks, picture } = setup({ tabs: [tab] });
    const first = tool.call("w1", { do: "type", text: "Ada", on: "#name" });
    const second = tool.call("w1", { do: "key", key: "Enter" });
    const one = await sent(asks);
    await new Promise((r) => setTimeout(r, 5));
    // the second waits on the first's whole answer
    expect(asks).toHaveLength(1);
    tool.done(one.ask.ask, tab, { did: "typed 3 characters into <input#name>", page: "/" });
    await picture(one.ask.ask, tab);
    await first;
    const two = await sent(asks, 2);
    expect(two.ask.act).toEqual({ do: "key", key: "Enter" });
    tool.failed(two.ask.ask, tab, "refused", "no");
    await second;

    const stopped = setup({ tabs: [tab] });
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

  describe("a preview command that takes input for its own program", () => {
    const own = { still: STILL_AT, input: INPUT_AT };

    test("with no tab, a key goes to the command, and the still after it is the answer", async () => {
      const { tool, posts, views } = setup({ tabs: [], ...own });
      const r = await tool.call("w1", { do: "key", key: "Enter" });
      expect(posts).toEqual([
        { t: "key", key: "Enter", code: "Enter", down: true, repeat: false },
        { t: "key", key: "Enter", code: "Enter", down: false, repeat: false },
      ]);
      expect(r).toEqual({
        text: "Toyon is not open in any browser tab, so this went to `web`'s own screen (/input): pressed Enter. The picture is its still (/still.png) after it, the program's screen without the page around it, 1080 by 2400 pixels.",
        images: [{ data: PNG.toString("base64"), mimeType: "image/png" }],
      });
      // the next point is read off that still
      expect(views.still("w1")).toEqual({ width: 1080, height: 2400 });
    });

    test("a point is read off the command's still: the one screenshot gave, then the one each press gives", async () => {
      const { tool, shots, posts, views, screen } = setup({ tabs: [], ...own });
      // no picture yet: there is nothing a point could have been read off
      expect((await tool.call("w1", { do: "click", at: [540, 600] })).text).toStartWith(
        "A point is read off a picture",
      );
      expect(posts).toEqual([]);
      await shots.call("w1", {});
      expect(views.still("w1")).toEqual({ width: 1080, height: 2400 });
      // the screen turns on its side with the press, and the next point is in the new still
      screen.read = { ...SCREEN, width: 2400, height: 1080 };
      const r = await tool.call("w1", { do: "click", at: [540, 600] });
      expect(r.text).toStartWith(
        "That point is read off the preview command's own still, so this went to `web`'s own screen (/input): tapped at 540, 600. The picture is its still (/still.png) after it, the program's screen without the page around it, 2400 by 1080 pixels, with the press at 1200, 270.",
      );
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

    test("a point off the still is the program's, whatever tab has opened since", async () => {
      const { tool, asks, posts, views } = setup({ tabs: [{ tab: "a" }], ...own });
      views.noteStill("w1", { width: 1080, height: 2400 });
      const r = await tool.call("w1", { do: "click", at: [108, 240] });
      expect(asks).toEqual([]);
      expect(posts[0]).toEqual({ t: "touch", phase: "start", id: 0, x: 0.1, y: 0.1 });
      expect(r.isError).toBeUndefined();
    });

    test("a drag between two points of the still is one finger carried across the program's screen", async () => {
      const { tool, asks, posts, views } = setup({ tabs: [{ tab: "a" }], ...own });
      // an end with no picture at all to read it off is refused as it is for a page
      expect((await tool.call("w1", { do: "drag", on: "#knob", to: [540, 1200] })).isError).toBe(true);
      views.noteStill("w1", { width: 1080, height: 2400 });
      const r = await tool.call("w1", { do: "drag", at: [108, 240], to: [540, 1200] });
      expect(r.text).toStartWith(
        "That point is read off the preview command's own still, so this went to `web`'s own screen (/input): dragged a finger from 108, 240 to 540, 1200.",
      );
      expect(asks).toEqual([]);
      expect(posts[0]).toEqual({ t: "touch", phase: "start", id: 0, x: 0.1, y: 0.1 });
      expect(posts.at(-1)).toEqual({ t: "touch", phase: "end", id: 0, x: 0.5, y: 0.5 });
      expect(posts).toHaveLength(10);
    });

    test("what a screen cannot take is refused with nothing sent, and the still stays the picture", async () => {
      const { tool, posts, views } = setup({ tabs: [], ...own });
      views.noteStill("w1", { width: 1080, height: 2400 });
      const r = await tool.call("w1", { do: "click", on: "#save" });
      expect(r.isError).toBe(true);
      expect(r.text).toStartWith(
        "Toyon is not open in any browser tab, so a press goes to `web`'s own screen (/input). `on` names an element of a page",
      );
      expect(posts).toEqual([]);
      expect(views.still("w1")).toEqual({ width: 1080, height: 2400 });
    });

    test("a press that went out and brought no still back leaves no picture to read a point off", async () => {
      const failed = "/still.png on `web` answered 503.";
      const { tool, posts, views } = setup({ tabs: [], ...own, read: { failed } });
      views.noteStill("w1", { width: 1080, height: 2400 });
      const r = await tool.call("w1", { do: "click", at: [540, 600] });
      expect(r).toEqual({
        text: `That point is read off the preview command's own still, so this went to \`web\`'s own screen (/input): tapped at 540, 600. No picture came after it: ${failed}`,
      });
      expect(posts).toHaveLength(2);
      expect(views.still("w1")).toBeUndefined();
      expect((await tool.call("w1", { do: "click", at: [540, 600] })).text).toStartWith(
        "A point is read off a picture",
      );
      expect(posts).toHaveLength(2);
    });

    test("when every tab sent its page nothing, the command is sent the press, and the answer says why", async () => {
      const a = { tab: "a" };
      const { tool, asks, posts } = setup({ tabs: [a], ...own });
      const call = tool.call("w1", { do: "type", text: "Ada" });
      const { ask } = await sent(asks);
      tool.failed(ask.ask, a, "none", "this tab holds no page for an agent");
      expect((await call).text).toStartWith(
        "No tab could press in this preview: this tab holds no page for an agent, so this went to `web`'s own screen (/input): sent 3 characters as text.",
      );
      expect(posts).toEqual([{ t: "text", text: "Ada" }]);
    });

    test("a press a tab may have made, or its page refused, is never sent to the command as well", async () => {
      const a = { tab: "a" };
      for (const why of ["refused", "unknown"] as const) {
        const { tool, asks, posts } = setup({ tabs: [a, { tab: "b" }], ...own });
        const call = tool.call("w1", { do: "key", key: "Enter" });
        const { ask } = await sent(asks);
        tool.failed(ask.ask, a, why, "no");
        expect((await call).isError).toBe(true);
        expect(posts).toEqual([]);
      }
      // a point off a tab's picture is a place on its page, which is not the program's screen
      const gone = setup({ tabs: [], ...own });
      gone.views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab: a });
      expect((await gone.tool.call("w1", { do: "click", at: [10, 10] })).text).toStartWith(
        "The preview is not as it was in your last picture",
      );
      expect(gone.posts).toEqual([]);
    });

    test("going to a page and hovering are a page's alone, and are never sent to the command", async () => {
      const { tool, posts } = setup({ tabs: [], ...own });
      expect((await tool.call("w1", { do: "go", path: "/settings" })).text).toStartWith(
        "Toyon is not open in any browser tab, so there is no page to press in",
      );
      expect((await tool.call("w1", { do: "hover", on: "#menu" })).text).toStartWith(
        "Toyon is not open in any browser tab, so there is no page to press in",
      );
      expect(posts).toEqual([]);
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
      const none = setup({ tabs: [], still: STILL_AT });
      expect((await none.tool.call("w1", { do: "key", key: "Enter" })).text).toStartWith(
        "Toyon is not open in any browser tab, so there is no page to press in",
      );
      none.views.noteStill("w1", { width: 1080, height: 2400 });
      expect(await none.tool.call("w1", { do: "click", at: [540, 600] })).toEqual({
        text: "That point is read off the preview command's own still, and the command names no `input` path to take a press on its screen. A press is otherwise made in the page, with Toyon open in a browser tab.",
        isError: true,
      });
      const down = setup({ tabs: [], still: "down", input: "down" });
      expect(await down.tool.call("w1", { do: "key", key: "Enter" })).toEqual({
        text: "Toyon is not open in any browser tab. Its preview command takes input for its own screen, and is not running to take any.",
        isError: true,
      });
      expect([...none.posts, ...down.posts]).toEqual([]);
    });

    test("a tab's picture takes the still's place as the last one, and the still takes a tab's", () => {
      const views = new Views();
      views.noteStill("w1", { width: 160, height: 144 });
      views.note("w1", { width: 1400, height: 900, seen: SEEN, page: "/", tab: {} });
      expect(views.still("w1")).toBeUndefined();
      views.noteStill("w1", { width: 160, height: 144 });
      expect(views.of("w1")).toBeUndefined();
      expect(views.still("w1")).toEqual({ width: 160, height: 144 });
    });
  });
});
