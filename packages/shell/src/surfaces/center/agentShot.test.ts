import { describe, expect, test } from "bun:test";
import type { ClientMsg } from "@toyon/shared";
import { answerShot, type ShotAskMsg, type ShotDeps } from "./agentShot.ts";

// One tab's answer to an agent's ask for a picture of the preview: what it draws, where it sends
// the page first, and the words it answers with when it draws nothing.

const png = () => new Blob(["png"], { type: "image/png" });

function tab(o: Partial<ShotDeps> & { on?: string | null; at?: string } = {}) {
  const sent: ClientMsg[] = [];
  const steps: string[] = [];
  const world = { on: o.on === undefined ? "w1" : o.on, at: o.at ?? "/" };
  const deps: ShotDeps = {
    shown: () => world.on,
    page: () => world.at,
    go: async (_id, path) => {
      steps.push(`go ${path}`);
      world.at = path;
    },
    shot: async (_id, how) => {
      steps.push(`shot ${JSON.stringify(how)}`);
      return { blob: png(), warnings: ["iframe-cross-origin", "raster-clamp"] };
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
        width: 1400,
        height: 900,
        leftOut: ["a frame from another site"],
      },
    ]);
  });

  test("a path opens that page first, and the answer names where the preview landed", async () => {
    const t = tab({ at: "/" });
    await answerShot(t.deps, ask({ path: "/settings", full: true }));
    expect(t.steps).toEqual(["go /settings", 'shot {"full":true,"settle":true}', "prepare preview.png image/png"]);
    expect(t.sent[0]).toMatchObject({ t: "shot-taken", page: "/settings" });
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
  });

  test("a tab without that preview on screen draws nothing and says so", async () => {
    for (const on of [null, "w2"]) {
      const t = tab({ on });
      await answerShot(t.deps, ask());
      expect(t.steps).toEqual([]);
      expect(t.sent).toEqual([
        {
          t: "shot-failed",
          ask: "k",
          reason:
            "The tab that has this worktree open does not have its preview on screen: something else is over the centre, or its page has not loaded. There is no picture.",
        },
      ]);
    }
  });

  test("a row chosen while the page was on its way ends the ask", async () => {
    const t = tab();
    t.deps.go = async () => {
      t.world.on = "w2";
    };
    await answerShot(t.deps, ask({ path: "/settings" }));
    expect(t.steps).toEqual([]);
    expect(t.sent[0]?.t).toBe("shot-failed");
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
      go: async () => {
        throw new Error("the preview did not open that page");
      },
    });
    await answerShot(opened.deps, ask({ path: "/nope" }));
    expect(opened.sent).toEqual([
      { t: "shot-failed", ask: "k", reason: "There is no picture: the preview did not open that page." },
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
