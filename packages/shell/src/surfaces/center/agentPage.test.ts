import { describe, expect, test } from "bun:test";
import { PRESS_NO_PAGE } from "@toyon/shared";
import { createAgentPages, isAgentPage, NoPage, PageLost } from "./agentPage.ts";
import { NOT_LOADED, NOT_RUNNING } from "./hold.ts";

// An agent's own page: when the tab puts one up, how long it keeps it, and what an ask is told
// when there is none.

function tab(o: { refuse?: () => string | null; waitMs?: number; idleMs?: number; max?: number } = {}) {
  // the frames the centre was to keep mounted, each time the set changed
  const put: string[][] = [];
  const went: string[] = [];
  const pages = createAgentPages({
    refuse: o.refuse ?? (() => null),
    put: (frames) => put.push(frames.map((f) => `${f.id} ${f.key} at ${f.path}`)),
    go: (key, path) => went.push(path === null ? `${key} again` : `${key} to ${path}`),
    waitMs: o.waitMs,
    idleMs: o.idleMs,
    max: o.max,
  });
  return { pages, put, went };
}

/** let the turn an ask waits on come round */
const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** a page put up and loaded, with nothing left asked of it */
async function up(t: ReturnType<typeof tab>, id: string, path = "/") {
  const opened = t.pages.open(
    id,
    path,
    () => "/",
    async (key) => key,
  );
  await tick();
  const key = t.put
    .at(-1)
    ?.find((f) => f.startsWith(`${id} `))
    ?.split(" ")[1] as string;
  t.pages.arrived(key, path);
  return opened;
}

describe("an agent's own page", () => {
  test("a picture puts it up where the person's preview is, and the ask waits for its page", async () => {
    const t = tab();
    const steps: string[] = [];
    const drawn = t.pages.open(
      "w1",
      null,
      () => "/orders",
      async (key, opened) => {
        steps.push(`drawn in ${key}${opened ? ", put up for it" : ""}`);
        return "picture";
      },
    );
    await tick();
    expect(t.put).toEqual([["w1 agent:1 at /orders"]]);
    expect(steps).toEqual([]);
    expect(t.pages.at("w1")).toBeNull();
    t.pages.arrived("agent:1", "/orders");
    expect(await drawn).toBe("picture");
    expect(steps).toEqual(["drawn in agent:1, put up for it"]);
    expect(t.pages.at("w1")).toEqual({ key: "agent:1", path: "/orders" });
    expect(isAgentPage("agent:1")).toBe(true);
    expect(isAgentPage("w1")).toBe(false);
  });

  test("the page that is up is the one asked again, with what was done on it", async () => {
    const t = tab();
    await up(t, "w1", "/form");
    const again = await t.pages.open(
      "w1",
      null,
      () => "/elsewhere",
      async (key, opened) => `${key} ${opened}`,
    );
    expect(again).toBe("agent:1 false");
    expect(t.put).toHaveLength(1);
    expect(t.went).toEqual([]);
  });

  test("a path asked for is loaded, and the one the page is on loads again", async () => {
    const t = tab();
    await up(t, "w1", "/form");
    const moved = t.pages.open(
      "w1",
      "/settings",
      () => "/",
      async (key) => key,
    );
    await tick();
    expect(t.went).toEqual(["agent:1 to /settings"]);
    t.pages.arrived("agent:1", "/settings");
    expect(await moved).toBe("agent:1");
    expect(t.pages.at("w1")?.path).toBe("/settings");
    const same = t.pages.open(
      "w1",
      "/settings",
      () => "/",
      async (key) => key,
    );
    await tick();
    expect(t.went).toEqual(["agent:1 to /settings", "agent:1 again"]);
    t.pages.arrived("agent:1", "/settings");
    await same;
    // one frame through all of it
    expect(t.put).toHaveLength(1);
  });

  test("a page that goes to another of its own pages is where the next ask finds it", async () => {
    const t = tab();
    await up(t, "w1", "/form");
    t.pages.arrived("agent:1", "/form/done");
    expect(t.pages.at("w1")?.path).toBe("/form/done");
  });

  test("a press needs a page that is up: none is put up for it", async () => {
    const t = tab();
    await expect(t.pages.on("w1", async () => "pressed")).rejects.toBeInstanceOf(NoPage);
    await expect(t.pages.on("w1", async () => "pressed")).rejects.toThrow(PRESS_NO_PAGE);
    expect(t.put).toEqual([]);
    await up(t, "w1");
    expect(await t.pages.on("w1", async (key) => `pressed in ${key}`)).toBe("pressed in agent:1");
  });

  test("a tab with no page of the worktree puts none up and gives the reason", async () => {
    const t = tab({ refuse: () => NOT_RUNNING });
    await expect(
      t.pages.open(
        "w1",
        null,
        () => "/",
        async () => "picture",
      ),
    ).rejects.toThrow(NOT_RUNNING);
    expect(t.put).toEqual([]);
  });

  test("a page that never loads is taken down, and the next picture puts up a new one", async () => {
    const t = tab({ waitMs: 5 });
    await expect(
      t.pages.open(
        "w1",
        null,
        () => "/",
        async () => "picture",
      ),
    ).rejects.toThrow(NOT_LOADED);
    expect(t.put).toEqual([["w1 agent:1 at /"], []]);
    const next = t.pages.open(
      "w1",
      null,
      () => "/",
      async (key, opened) => `${key} ${opened}`,
    );
    await tick();
    t.pages.arrived("agent:2", "/");
    expect(await next).toBe("agent:2 true");
  });

  test("a page sent somewhere that never says it arrived is lost, and is put up again", async () => {
    const t = tab({ waitMs: 5 });
    await up(t, "w1", "/form");
    await expect(
      t.pages.open(
        "w1",
        "/slow",
        () => "/",
        async () => "picture",
      ),
    ).rejects.toBeInstanceOf(PageLost);
    expect(t.pages.at("w1")).toBeNull();
    await expect(t.pages.on("w1", async () => "pressed")).rejects.toBeInstanceOf(NoPage);
    const next = t.pages.open(
      "w1",
      null,
      () => "/form",
      async (key, opened) => `${key} ${opened}`,
    );
    await tick();
    t.pages.arrived("agent:2", "/form");
    expect(await next).toBe("agent:2 true");
  });

  test("a frame with nothing of Toyon's on it answers no press, and is put up again for a picture", async () => {
    const t = tab();
    await up(t, "w1");
    t.pages.dead("agent:1");
    expect(t.pages.at("w1")).toBeNull();
    await expect(t.pages.on("w1", async () => "pressed")).rejects.toBeInstanceOf(NoPage);
    const next = t.pages.open(
      "w1",
      null,
      () => "/",
      async (key, opened) => `${key} ${opened}`,
    );
    await tick();
    expect(t.put.at(-1)).toEqual(["w1 agent:2 at /"]);
    t.pages.arrived("agent:2", "/");
    expect(await next).toBe("agent:2 true");
  });

  test("one ask of a page at a time, each worktree on its own", async () => {
    const t = tab();
    await up(t, "w1");
    await up(t, "w2");
    const order: string[] = [];
    let release: () => void = () => {};
    const first = t.pages.on("w1", () => new Promise<void>((r) => (release = r)).then(() => void order.push("first")));
    const second = t.pages.on("w1", async () => void order.push("second"));
    const other = t.pages.on("w2", async () => void order.push("other"));
    await other;
    expect(order).toEqual(["other"]);
    release();
    await first;
    await second;
    expect(order).toEqual(["other", "first", "second"]);
  });

  test("it stays up while the turn runs, and comes down a while after the turn and its last ask", async () => {
    const t = tab({ idleMs: 20 });
    t.pages.turn("w1", true);
    await up(t, "w1");
    await wait(40);
    expect(t.pages.at("w1")).not.toBeNull();
    t.pages.turn("w1", false);
    await wait(10);
    // an ask starts the wait over
    await t.pages.on("w1", async () => "pressed");
    await wait(12);
    expect(t.pages.at("w1")).not.toBeNull();
    await wait(30);
    expect(t.pages.at("w1")).toBeNull();
    expect(t.put.at(-1)).toEqual([]);
  });

  test("a page asked of with no turn running comes down on the same clock", async () => {
    const t = tab({ idleMs: 15 });
    await up(t, "w1");
    await wait(40);
    expect(t.pages.at("w1")).toBeNull();
  });

  test("a worktree that sleeps or starts over loses its page at once", async () => {
    const t = tab();
    t.pages.turn("w1", true);
    await up(t, "w1");
    t.pages.drop("w1");
    expect(t.pages.at("w1")).toBeNull();
    expect(t.put.at(-1)).toEqual([]);
    // nothing to take down is nothing said
    t.pages.drop("w1");
    expect(t.put).toHaveLength(2);
  });

  test("past the count, the page asked of longest ago comes down for the new one", async () => {
    const t = tab({ max: 2 });
    for (const id of ["w1", "w2"]) t.pages.turn(id, true);
    await up(t, "w1");
    await up(t, "w2");
    await t.pages.on("w1", async () => "pressed");
    await up(t, "w3");
    expect(t.pages.at("w2")).toBeNull();
    expect(t.pages.at("w1")).not.toBeNull();
    expect(t.put.at(-1)).toEqual(["w1 agent:1 at /", "w3 agent:3 at /"]);
  });

  test("a page with an ask under way is never the one that comes down", async () => {
    const t = tab({ max: 1 });
    await up(t, "w1");
    let release: () => void = () => {};
    const busy = t.pages.on("w1", () => new Promise<void>((r) => (release = r)));
    await tick();
    await up(t, "w2");
    expect(t.pages.at("w1")).not.toBeNull();
    release();
    await busy;
  });
});
