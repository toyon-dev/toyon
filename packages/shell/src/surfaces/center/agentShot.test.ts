import { describe, expect, test } from "bun:test";
import type { ClientMsg } from "@toyon/shared";
import { answerShot, type ShotAskMsg, type ShotDeps } from "./agentShot.ts";

// One tab's answer to an agent's ask for a picture of the preview: what it draws, which frame it
// draws it in, and the words it answers with when it draws nothing.

const png = () => new Blob(["png"], { type: "image/png" });

function tab(o: Partial<ShotDeps> & { at?: string } = {}) {
  const sent: ClientMsg[] = [];
  const steps: string[] = [];
  const world = { at: o.at ?? "/", held: null as string | null };
  const deps: ShotDeps = {
    hold: async (id, run) => {
      world.held = id;
      try {
        return await run();
      } finally {
        world.held = null;
      }
    },
    page: () => world.at,
    shot: async (id, how) => {
      // drawn while its frame is held, whatever the tab has on screen
      expect(world.held).toBe(id);
      steps.push(`shot ${JSON.stringify(how)}`);
      return { blob: png(), warnings: ["iframe-cross-origin", "raster-clamp"] };
    },
    fresh: async (_id, how) => {
      // a frame of its own: the worktree's is not held, and stays on its page
      expect(world.held).toBeNull();
      steps.push(`fresh ${JSON.stringify(how)}`);
      return { blob: png(), warnings: [], page: how.path };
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
  test("the page on screen is drawn once it has settled, uploaded, and named with what it left out", async () => {
    const t = tab({ at: "/orders?tab=open" });
    await answerShot(t.deps, ask());
    expect(t.steps).toEqual(['shot {"settle":true}', "prepare preview.png image/png"]);
    expect(t.sent).toEqual([
      {
        t: "shot-taken",
        ask: "k",
        upload: "u1",
        page: "/orders?tab=open",
        fresh: false,
        width: 1400,
        height: 900,
        leftOut: ["a frame from another site"],
      },
    ]);
  });

  test("another page is drawn in a frame of its own, and the preview stays where it is", async () => {
    const t = tab({ at: "/" });
    await answerShot(t.deps, ask({ path: "/settings", full: true, width: 390 }));
    expect(t.steps).toEqual(['fresh {"path":"/settings","full":true,"width":390}', "prepare preview.png image/png"]);
    expect(t.sent[0]).toMatchObject({ t: "shot-taken", page: "/settings", fresh: true });
    expect(t.world.at).toBe("/");
  });

  test("a picture from a frame of its own names no view for a press to read a point off", async () => {
    const seen = [0, 0, 1400, 900, 1];
    const t = tab({ at: "/", fresh: async (_id, how) => ({ blob: png(), warnings: [], page: how.path, seen }) });
    await answerShot(t.deps, ask({ path: "/settings" }));
    expect(t.sent[0]).toMatchObject({ t: "shot-taken", fresh: true });
    expect(t.sent[0]).not.toHaveProperty("seen");
  });

  test("the answer names the page that frame ended on, which a redirect makes another", async () => {
    const t = tab({ at: "/", fresh: async () => ({ blob: png(), warnings: [], page: "/login?next=%2Fsettings" }) });
    await answerShot(t.deps, ask({ path: "/settings" }));
    expect(t.sent[0]).toMatchObject({ t: "shot-taken", page: "/login?next=%2Fsettings", fresh: true });
  });

  test("a width asked for is the width the page is drawn at", async () => {
    const t = tab({ at: "/" });
    await answerShot(t.deps, ask({ width: 390 }));
    expect(t.steps[0]).toBe('shot {"settle":true,"width":390}');
  });

  test("the page it is already on is left as it stands", async () => {
    const t = tab({ at: "/settings" });
    await answerShot(t.deps, ask({ path: "/settings" }));
    expect(t.steps[0]).toBe('shot {"settle":true}');
    expect(t.sent[0]).toMatchObject({ t: "shot-taken", page: "/settings", fresh: false });
  });

  test("a tab with no page of that worktree to hold draws nothing and says why", async () => {
    const t = tab({
      hold: async () => {
        throw new Error("this worktree's preview is not running");
      },
    });
    await answerShot(t.deps, ask());
    expect(t.steps).toEqual([]);
    expect(t.sent).toEqual([
      { t: "shot-failed", ask: "k", reason: "There is no picture: this worktree's preview is not running." },
    ]);
  });

  test("the frame is let go once the page is drawn, before the picture goes up", async () => {
    const t = tab();
    t.deps.prepare = async (file) => {
      expect(t.world.held).toBeNull();
      return { blob: file, name: file.name, mimeType: "image/png", width: 1400, height: 900 };
    };
    await answerShot(t.deps, ask());
    expect(t.sent[0]?.t).toBe("shot-taken");
  });

  test("a page that draws nothing, or will not open, is the reason", async () => {
    const drew = tab({
      shot: async () => {
        throw new Error("the page did not draw its picture");
      },
    });
    await answerShot(drew.deps, ask());
    expect(drew.sent).toEqual([
      { t: "shot-failed", ask: "k", reason: "There is no picture: the page did not draw its picture." },
    ]);
    const opened = tab({
      fresh: async () => {
        throw new Error("the page did not load in the tab");
      },
    });
    await answerShot(opened.deps, ask({ path: "/nope" }));
    expect(opened.sent).toEqual([
      { t: "shot-failed", ask: "k", reason: "There is no picture: the page did not load in the tab." },
    ]);
  });

  test("an upload the daemon did not take is said, in its words when it gave any", async () => {
    const down = tab({ upload: async () => null });
    await answerShot(down.deps, ask());
    expect(down.sent).toEqual([
      { t: "shot-failed", ask: "k", reason: "The picture was drawn and did not reach Toyon." },
    ]);
    const refused = tab({ upload: async () => "larger than 5 MB" });
    await answerShot(refused.deps, ask());
    expect(refused.sent).toEqual([
      { t: "shot-failed", ask: "k", reason: "The picture was drawn and Toyon refused it: larger than 5 MB." },
    ]);
  });
});
