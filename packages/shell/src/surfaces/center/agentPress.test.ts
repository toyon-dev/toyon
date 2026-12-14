import { describe, expect, test } from "bun:test";
import { type ClientMsg, PRESS_ELSEWHERE, PRESS_NO_POINTER, type Seen } from "@toyon/shared";
import { answerPress, PICKING, type PressAskMsg, type PressDeps } from "./agentPress.ts";
import { PressMissed } from "./asks.ts";

// One tab's answer to an agent's press in the preview. What matters most is which way a tab that
// did not press says so: only one that sent the page nothing leaves another tab free to be asked.

const png = () => new Blob(["png"], { type: "image/png" });
const SEEN: Seen = [700, 450, 0, 120, 1765670000000];

function tab(o: Partial<PressDeps> & { at?: string } = {}) {
  const sent: ClientMsg[] = [];
  const steps: string[] = [];
  const world = { at: o.at ?? "/form", held: null as string | null };
  const deps: PressDeps = {
    hold: async (id, run) => {
      world.held = id;
      try {
        return await run();
      } finally {
        world.held = null;
      }
    },
    page: () => world.at,
    picking: () => false,
    real: false,
    go: async (id, path) => {
      expect(world.held).toBe(id);
      steps.push(`go ${path}`);
      world.at = path;
    },
    press: async (id, act, seen) => {
      // pressed while its frame is held, whatever the tab has on screen
      expect(world.held).toBe(id);
      steps.push(`press ${JSON.stringify(act)}${seen ? " seen" : ""}`);
      return { did: 'clicked <button#save> "Save"', at: [51, 25] };
    },
    shot: async (id, how) => {
      expect(world.held).toBe(id);
      steps.push(`shot ${JSON.stringify(how)}`);
      return { blob: png(), warnings: ["iframe-cross-origin"], seen: SEEN };
    },
    prepare: async (file) => ({ blob: file, name: file.name, mimeType: "image/png", width: 1400, height: 900 }),
    upload: async () => ({ upload: "u1", bytes: 3, text: false }),
    send: (msg) => sent.push(msg),
    ...o,
  };
  return { deps, sent, steps, world };
}

const ask = (extra: Partial<PressAskMsg> = {}): PressAskMsg => ({
  t: "press-ask",
  worktreeId: "w1",
  ask: "k",
  act: { do: "click", on: "#save" },
  ...extra,
});

describe("a tab's answer to an agent's press", () => {
  test("the page presses, the tab says what it said at once, and the picture of the page after follows", async () => {
    const t = tab();
    await answerPress(t.deps, ask());
    expect(t.steps).toEqual(['press {"do":"click","on":"#save"}', 'shot {"settle":true}']);
    expect(t.sent).toEqual([
      { t: "press-done", ask: "k", did: 'clicked <button#save> "Save"', at: [51, 25], page: "/form" },
      {
        t: "shot-taken",
        ask: "k",
        upload: "u1",
        page: "/form",
        fresh: false,
        width: 1400,
        height: 900,
        leftOut: ["a frame from another site"],
        seen: SEEN,
      },
    ]);
  });

  test("the press is told before the picture is drawn, and the picture is of the page the press left it on", async () => {
    const t = tab();
    const order: string[] = [];
    t.deps.send = (msg) => {
      order.push(msg.t);
      t.sent.push(msg);
    };
    t.deps.shot = async () => {
      order.push("drawing");
      // the press followed a link
      t.world.at = "/thanks";
      return { blob: png(), warnings: [] };
    };
    await answerPress(t.deps, ask());
    expect(order).toEqual(["press-done", "drawing", "shot-taken"]);
    expect(t.sent[0]).toMatchObject({ t: "press-done", page: "/form" });
    expect(t.sent[1]).toMatchObject({ t: "shot-taken", page: "/thanks" });
  });

  test("a point goes to the page with the view it was read off", async () => {
    const t = tab();
    await answerPress(t.deps, ask({ act: { do: "click", at: [412, 300] }, seen: SEEN, page: "/form" }));
    expect(t.steps[0]).toBe('press {"do":"click","at":[412,300]} seen');
  });

  test("a tab with no page of the worktree sent it nothing", async () => {
    const t = tab({ hold: async () => Promise.reject(new Error("this tab cannot draw that preview")) });
    await answerPress(t.deps, ask());
    expect(t.sent).toEqual([{ t: "press-failed", ask: "k", why: "none", reason: "this tab cannot draw that preview" }]);
    expect(t.steps).toEqual([]);
  });

  test("a press is not made over an armed picker, or on another page than the point's", async () => {
    const picking = tab({ picking: () => true });
    await answerPress(picking.deps, ask());
    expect(picking.sent).toEqual([{ t: "press-failed", ask: "k", why: "none", reason: PICKING }]);
    const moved = tab({ at: "/other" });
    await answerPress(moved.deps, ask({ act: { do: "click", at: [1, 2] }, seen: SEEN, page: "/form" }));
    expect(moved.sent).toEqual([{ t: "press-failed", ask: "k", why: "none", reason: PRESS_ELSEWHERE }]);
    expect([...picking.steps, ...moved.steps]).toEqual([]);
  });

  test("a hover is left to a tab with a real pointer: one without sends its page nothing", async () => {
    const browser = tab();
    await answerPress(browser.deps, ask({ act: { do: "hover", on: "#menu" } }));
    expect(browser.sent).toEqual([{ t: "press-failed", ask: "k", why: "none", reason: PRESS_NO_POINTER }]);
    expect(browser.steps).toEqual([]);
    const app = tab({ real: true });
    await answerPress(app.deps, ask({ act: { do: "hover", on: "#menu" } }));
    expect(app.steps).toEqual(['press {"do":"hover","on":"#menu"}', 'shot {"settle":true}']);
  });

  test("a go sends the preview to the path, says where it went, and the picture is of that page", async () => {
    const t = tab({ at: "/" });
    await answerPress(t.deps, ask({ act: { do: "go", path: "/settings" } }));
    // the page is asked nothing: the one that would be asked is the one being left
    expect(t.steps).toEqual(["go /settings", 'shot {"settle":true}']);
    expect(t.sent[0]).toEqual({ t: "press-done", ask: "k", did: "went to /settings", page: "/settings" });
    expect(t.sent[1]).toMatchObject({ t: "shot-taken", page: "/settings", fresh: false, seen: SEEN });
  });

  test("a go that a redirect takes elsewhere says where the preview landed", async () => {
    const t = tab({ at: "/" });
    t.deps.go = async () => {
      t.world.at = "/login?next=%2Fsettings";
    };
    await answerPress(t.deps, ask({ act: { do: "go", path: "/settings" } }));
    expect(t.sent[0]).toMatchObject({
      t: "press-done",
      did: "went to /settings and landed on /login?next=%2Fsettings",
      page: "/login?next=%2Fsettings",
    });
  });

  test("a go to the page the preview is on leaves it as it stands", async () => {
    const t = tab({ at: "/settings" });
    await answerPress(t.deps, ask({ act: { do: "go", path: "/settings" } }));
    expect(t.steps).toEqual(['shot {"settle":true}']);
    expect(t.sent[0]).toMatchObject({ t: "press-done", did: "the preview is already on /settings" });
  });

  test("a go whose page never says it arrived may have landed, and is not asked of another tab", async () => {
    const t = tab({
      at: "/",
      go: async () => {
        throw new Error("the preview did not open that page");
      },
    });
    await answerPress(t.deps, ask({ act: { do: "go", path: "/nope" } }));
    expect(t.sent).toEqual([
      { t: "press-failed", ask: "k", why: "unknown", reason: "the preview did not open that page" },
    ]);
  });

  test("the page's no ends it: a refusal is final, and a view that moved lets another tab be asked", async () => {
    const no = tab({ press: async () => ({ refused: '<button#send> "Send" is disabled.' }) });
    await answerPress(no.deps, ask());
    expect(no.sent).toEqual([
      { t: "press-failed", ask: "k", why: "refused", reason: '<button#send> "Send" is disabled.' },
    ]);
    const moved = tab({
      press: async () => ({ refused: "the page is not the view the point was read off", moved: true }),
    });
    await answerPress(moved.deps, ask());
    expect(moved.sent).toEqual([
      { t: "press-failed", ask: "k", why: "none", reason: "the page is not the view the point was read off" },
    ]);
    // no picture is taken of a page nothing was done to
    expect([...no.steps, ...moved.steps]).toEqual([]);
  });

  test("a press that was posted and never answered may have landed, and one given up unsent did not", async () => {
    const silent = tab({
      press: async () => Promise.reject(new PressMissed("unknown", "the page did not say what the press did")),
    });
    await answerPress(silent.deps, ask());
    expect(silent.sent).toEqual([
      { t: "press-failed", ask: "k", why: "unknown", reason: "the page did not say what the press did" },
    ]);
    const queued = tab({
      press: async () => Promise.reject(new PressMissed("none", "the preview was busy with other pictures")),
    });
    await answerPress(queued.deps, ask());
    expect(queued.sent).toEqual([
      { t: "press-failed", ask: "k", why: "none", reason: "the preview was busy with other pictures" },
    ]);
    // anything else that fails once the press is on its way is not known to have missed
    const broke = tab({ press: async () => Promise.reject(new Error("the frame went away")) });
    await answerPress(broke.deps, ask());
    expect(broke.sent).toEqual([{ t: "press-failed", ask: "k", why: "unknown", reason: "the frame went away" }]);
  });

  test("a picture that does not come is said as that, after the press is told", async () => {
    const undrawn = tab({ shot: async () => Promise.reject(new Error("the page did not draw its picture")) });
    await answerPress(undrawn.deps, ask());
    expect(undrawn.sent.map((m) => m.t)).toEqual(["press-done", "shot-failed"]);
    expect(undrawn.sent[1]).toEqual({
      t: "shot-failed",
      ask: "k",
      reason: "There is no picture: the page did not draw its picture.",
    });
    const lost = tab({ upload: async () => null });
    await answerPress(lost.deps, ask());
    expect(lost.sent[1]).toEqual({
      t: "shot-failed",
      ask: "k",
      reason: "The picture was drawn and did not reach Toyon.",
    });
  });
});
