import { describe, expect, test } from "bun:test";
import type { ClientMsg } from "@toyon/shared";
import { PageLost } from "./agentPage.ts";
import { answerShot, type ShotAskMsg, type ShotDeps } from "./agentShot.ts";

// One tab's answer to an agent's ask for a picture: which page it draws, what it does to that
// page first, and the words it answers with when it draws nothing.

const png = () => new Blob(["png"], { type: "image/png" });

function tab(o: Partial<ShotDeps> & { theirs?: string; own?: string | null } = {}) {
  const sent: ClientMsg[] = [];
  const steps: string[] = [];
  // where the person's preview is, where the agent's own page is (null: none up), which frame
  // of the person's is held
  const world = { theirs: o.theirs ?? "/", own: o.own === undefined ? null : o.own, held: null as string | null };
  const deps: ShotDeps = {
    hold: async (id, run) => {
      world.held = id;
      try {
        return await run();
      } finally {
        world.held = null;
      }
    },
    page: () => world.theirs,
    open: async (_id, path, fallback, run) => {
      const opened = world.own === null;
      if (opened) world.own = path ?? fallback();
      else if (path !== null) world.own = path;
      steps.push(opened ? `put up at ${world.own}` : path !== null ? `sent to ${path}` : "kept");
      return run("agent:1", opened);
    },
    at: () => world.own,
    shot: async (frame, how) => {
      // the person's page is drawn while its frame is held, the agent's with theirs let be
      expect(world.held).toBe(frame === "agent:1" ? null : frame);
      steps.push(`shot ${frame} ${JSON.stringify(how)}`);
      return { blob: png(), warnings: ["iframe-cross-origin"], across: 1280, seen: [1280, 800, 0, 0, 7] };
    },
    prepare: async (file) => {
      steps.push(`prepare ${file.name} ${file.type}`);
      return { blob: file, name: file.name, mimeType: "image/png", width: 1400, height: 900 };
    },
    upload: async () => ({ upload: "u1", bytes: 3, text: false }),
    send: (msg) => sent.push(msg),
    ...o,
  };
  return { deps, sent, steps, world };
}

const ask = (extra: Partial<ShotAskMsg> = {}): ShotAskMsg => ({ t: "shot-ask", worktreeId: "w1", ask: "k", ...extra });

describe("a tab's answer to an agent's picture", () => {
  test("the agent's own page is put up where the person's preview is, drawn, uploaded, and named", async () => {
    const { deps, sent, steps, world } = tab({ theirs: "/orders" });
    await answerShot(deps, ask());
    expect(steps).toEqual(["put up at /orders", 'shot agent:1 {"settle":true}', "prepare preview.png image/png"]);
    expect(sent).toEqual([
      {
        t: "shot-taken",
        ask: "k",
        upload: "u1",
        page: "/orders",
        agent: true,
        opened: true,
        width: 1400,
        height: 900,
        across: 1280,
        leftOut: ["a frame from another site"],
        seen: [1280, 800, 0, 0, 7],
      },
    ]);
    // the person's preview was never held, moved or drawn
    expect(world.theirs).toBe("/orders");
  });

  test("a page that is up is the one drawn, as the agent left it", async () => {
    const { deps, sent, steps } = tab({ own: "/form?step=2", theirs: "/" });
    await answerShot(deps, ask());
    expect(steps[0]).toBe("kept");
    expect(sent[0]).toMatchObject({ t: "shot-taken", page: "/form?step=2", agent: true });
    expect(sent[0]).not.toHaveProperty("opened");
  });

  test("with no page up it goes back up where the daemon says it last was", async () => {
    const { deps, sent } = tab({ theirs: "/" });
    await answerShot(deps, ask({ at: "/form" }));
    expect(sent[0]).toMatchObject({ t: "shot-taken", page: "/form", opened: true });
  });

  test("a path sends the agent's page there, and the person's preview stays where it is", async () => {
    const { deps, sent, steps, world } = tab({ own: "/", theirs: "/orders" });
    await answerShot(deps, ask({ path: "/settings", full: true, width: 390 }));
    expect(steps.slice(0, 2)).toEqual(["sent to /settings", 'shot agent:1 {"full":true,"settle":true,"width":390}']);
    expect(sent[0]).toMatchObject({ t: "shot-taken", page: "/settings", agent: true });
    expect(world.theirs).toBe("/orders");
  });

  test("a height and a measure go to the page with the ask, and what it read goes back with the picture", async () => {
    const { deps, sent, steps } = tab({ own: "/" });
    const measured = { view: [1280, 700] as [number, number], of: [{ found: 0 }] };
    const draw = deps.shot;
    deps.shot = async (frame, how) => ({ ...(await draw(frame, how)), seen: undefined, measured });
    await answerShot(deps, ask({ height: 700, measure: ["#save"] }));
    expect(steps[1]).toBe('shot agent:1 {"settle":true,"height":700,"measure":["#save"]}');
    expect(sent[0]).toMatchObject({ t: "shot-taken", agent: true, measured });
    expect(sent[0]).not.toHaveProperty("seen");
  });

  test("the answer names the page it ended on, which a redirect makes another", async () => {
    const { deps, sent, world } = tab({ own: "/" });
    deps.shot = async () => {
      world.own = "/login?next=%2Fsettings";
      return { blob: png(), warnings: [] };
    };
    await answerShot(deps, ask({ path: "/settings" }));
    expect(sent[0]).toMatchObject({ t: "shot-taken", page: "/login?next=%2Fsettings" });
  });

  test("the person's preview is drawn as it stands when asked for, and names no view to press in", async () => {
    const { deps, sent, steps, world } = tab({ theirs: "/orders", own: "/form" });
    await answerShot(deps, ask({ theirs: true, full: true }));
    expect(steps[0]).toBe('shot w1 {"full":true,"settle":true}');
    expect(sent[0]).toMatchObject({ t: "shot-taken", page: "/orders", agent: false, across: 1280 });
    expect(sent[0]).not.toHaveProperty("seen");
    expect(sent[0]).not.toHaveProperty("opened");
    // and the agent's own page is where it was
    expect(world.own).toBe("/form");
  });

  test("a tab that can hold no page of the worktree did nothing, and another may be asked", async () => {
    const none = tab({
      open: async () => {
        throw new Error("this worktree's preview is not running");
      },
    });
    await answerShot(none.deps, ask());
    expect(none.sent).toEqual([
      {
        t: "shot-failed",
        ask: "k",
        why: "none",
        reason: "There is no picture: this worktree's preview is not running.",
      },
    ]);
    const theirs = tab({
      hold: async () => {
        throw new Error("this tab cannot draw that preview");
      },
    });
    await answerShot(theirs.deps, ask({ theirs: true }));
    expect(theirs.sent[0]).toMatchObject({ t: "shot-failed", why: "none" });
  });

  test("a tab that holds the page and draws nothing keeps the ask: another would put up a second page", async () => {
    const { deps, sent } = tab({
      shot: async () => {
        throw new Error("the page did not draw its picture");
      },
    });
    await answerShot(deps, ask());
    expect(sent).toEqual([
      { t: "shot-failed", ask: "k", why: "refused", reason: "There is no picture: the page did not draw its picture." },
    ]);
  });

  test("a page sent somewhere that never arrived is not known to be anywhere", async () => {
    const { deps, sent } = tab({
      open: async () => {
        throw new PageLost("the page did not load in the tab");
      },
    });
    await answerShot(deps, ask({ path: "/slow" }));
    expect(sent[0]).toMatchObject({ t: "shot-failed", why: "unknown" });
  });

  test("an upload the daemon did not take is said, in its words when it gave any", async () => {
    const lost = tab({ upload: async () => null });
    await answerShot(lost.deps, ask());
    expect(lost.sent).toEqual([
      { t: "shot-failed", ask: "k", why: "refused", reason: "The picture was drawn and did not reach Toyon." },
    ]);
    const refused = tab({ upload: async () => "too large" });
    await answerShot(refused.deps, ask({ theirs: true }));
    expect(refused.sent).toEqual([
      {
        t: "shot-failed",
        ask: "k",
        why: "none",
        reason: "The picture was drawn and Toyon refused it: too large.",
      },
    ]);
  });
});
