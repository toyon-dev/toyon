import { describe, expect, test } from "bun:test";
import { type ClientMsg, PRESS_ELSEWHERE, PRESS_NO_PAGE, type Seen } from "@toyon/shared";
import { NoPage } from "./agentPage.ts";
import { answerPress, type PressAskMsg, type PressDeps } from "./agentPress.ts";
import { PressMissed } from "./asks.ts";

// One tab's answer to an agent's press on its own page. What matters most is which way a tab
// that did not press says so: one that sent the page nothing leaves the agent free to ask again,
// and one that sent the press cannot say it did not land.

const png = () => new Blob(["png"], { type: "image/png" });
const SEEN: Seen = [700, 450, 0, 120, 1765670000000];

function tab(o: Partial<PressDeps> & { own?: string | null } = {}) {
  const sent: ClientMsg[] = [];
  const steps: string[] = [];
  // where the agent's own page is; null when the tab has none up
  const world = { own: o.own === undefined ? "/form" : o.own };
  const deps: PressDeps = {
    on: async (_id, run) => {
      if (world.own === null) throw new NoPage();
      return run("agent:1");
    },
    at: () => world.own,
    press: async (key, act, seen) => {
      steps.push(`press ${key} ${JSON.stringify(act)}${seen ? " seen" : ""}`);
      return { did: 'clicked <button#save> "Save"', at: [51, 25] };
    },
    shot: async (key, how) => {
      steps.push(`shot ${key} ${JSON.stringify(how)}`);
      return { blob: png(), warnings: ["iframe-cross-origin"], across: 700, seen: SEEN };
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
  page: "/form",
  ...extra,
});

describe("a tab's answer to an agent's press", () => {
  test("the agent's page presses, the tab says what it said at once, and the picture of the page after follows", async () => {
    const t = tab();
    await answerPress(t.deps, ask());
    expect(t.steps).toEqual(['press agent:1 {"do":"click","on":"#save"}', 'shot agent:1 {"settle":true}']);
    expect(t.sent).toEqual([
      { t: "press-done", ask: "k", did: 'clicked <button#save> "Save"', at: [51, 25], page: "/form" },
      {
        t: "shot-taken",
        ask: "k",
        upload: "u1",
        page: "/form",
        agent: true,
        width: 1400,
        height: 900,
        across: 700,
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
      t.world.own = "/thanks";
      return { blob: png(), warnings: [] };
    };
    await answerPress(t.deps, ask());
    expect(order).toEqual(["press-done", "drawing", "shot-taken"]);
    expect(t.sent[0]).toMatchObject({ t: "press-done", page: "/form" });
    expect(t.sent[1]).toMatchObject({ t: "shot-taken", page: "/thanks" });
  });

  test("a point goes to the page with the view it was read off", async () => {
    const t = tab();
    await answerPress(t.deps, ask({ act: { do: "click", at: [412, 300] }, seen: SEEN }));
    expect(t.steps[0]).toBe('press agent:1 {"do":"click","at":[412,300]} seen');
  });

  test("a tab with no page of the agent's up presses nothing, and puts none up", async () => {
    const t = tab({ own: null });
    await answerPress(t.deps, ask());
    expect(t.sent).toEqual([{ t: "press-failed", ask: "k", why: "none", reason: PRESS_NO_PAGE }]);
    expect(t.steps).toEqual([]);
  });

  test("a press is not made on another page than the one the agent was shown", async () => {
    // the page went on by itself since the picture: a redirect, a timer
    const t = tab({ own: "/form/expired" });
    await answerPress(t.deps, ask());
    expect(t.sent).toEqual([{ t: "press-failed", ask: "k", why: "none", reason: PRESS_ELSEWHERE }]);
    expect(t.steps).toEqual([]);
  });

  test("a hover goes to the page like any press, whatever pointer the tab has", async () => {
    const t = tab();
    await answerPress(t.deps, ask({ act: { do: "hover", on: "#menu" } }));
    expect(t.steps).toEqual(['press agent:1 {"do":"hover","on":"#menu"}', 'shot agent:1 {"settle":true}']);
  });

  test("the page's no ends it: a refusal is final, and a view that moved has the agent look again", async () => {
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
      why: "refused",
      reason: "There is no picture: the page did not draw its picture.",
    });
    const lost = tab({ upload: async () => null });
    await answerPress(lost.deps, ask());
    expect(lost.sent[1]).toEqual({
      t: "shot-failed",
      ask: "k",
      why: "refused",
      reason: "The picture was drawn and did not reach Toyon.",
    });
  });
});
