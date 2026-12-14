import { afterAll, describe, expect, test } from "bun:test";
import { type PressAct, pressedAt } from "@toyon/shared";
import { type InputMessage, type InputSource, planInput, postInput, pressScreen } from "./input.ts";
import type { Still, StillSource } from "./still.ts";

// A press with no tab: what a press becomes on the wire to the command, what is refused before
// anything is sent, how one message is posted, and what the agent is told with the still after.

const PHONE = { width: 1080, height: 2400 };
const messages = (act: PressAct, seen: typeof PHONE | null = PHONE): InputMessage[] => {
  const p = planInput(act, seen);
  if ("refused" in p) throw new Error(p.refused);
  return p.steps.filter((s): s is InputMessage => !("wait" in s));
};
const why = (act: PressAct, seen: typeof PHONE | null = PHONE) => {
  const p = planInput(act, seen);
  return "refused" in p ? p.refused : `went: ${p.did}`;
};

describe("planInput", () => {
  test("a click is one finger down and up, at the point as a fraction of the picture", () => {
    expect(messages({ do: "click", at: [540, 600] })).toEqual([
      { t: "touch", phase: "start", id: 0, x: 0.5, y: 0.25 },
      { t: "touch", phase: "end", id: 0, x: 0.5, y: 0.25 },
    ]);
    expect(messages({ do: "click", at: [540, 600], count: 2 }).map((m) => "phase" in m && m.phase)).toEqual([
      "start",
      "end",
      "start",
      "end",
    ]);
    expect(why({ do: "click", at: [540, 600] })).toBe("went: tapped at 540, 600");
    expect(why({ do: "click", at: [540, 600], count: 2 })).toBe("went: tapped 2 times at 540, 600");
  });

  test("the finger is held down between the two, and taps are apart", () => {
    const p = planInput({ do: "click", at: [1, 1], count: 2 }, PHONE);
    expect("steps" in p && p.steps.map((s) => ("wait" in s ? s.wait : s.t))).toEqual([
      "touch",
      60,
      "touch",
      80,
      "touch",
      60,
      "touch",
    ]);
  });

  test("text is one message, after a tap when a place is named", () => {
    expect(messages({ do: "type", text: "Ada" })).toEqual([{ t: "text", text: "Ada" }]);
    // no picture is needed for text that goes where the keyboard is
    expect(messages({ do: "type", text: "Ada" }, null)).toHaveLength(1);
    expect(messages({ do: "type", text: "é!", at: [108, 240] })).toEqual([
      { t: "touch", phase: "start", id: 0, x: 0.1, y: 0.1 },
      { t: "touch", phase: "end", id: 0, x: 0.1, y: 0.1 },
      { t: "text", text: "é!" },
    ]);
    expect(why({ do: "type", text: "é!", at: [108, 240] })).toBe(
      "went: tapped at 108, 240 and sent 2 characters as text",
    );
    expect(why({ do: "type", text: "x" })).toBe("went: sent 1 character as text");
  });

  test("a key goes down and up inside its modifiers, held as long as asked", () => {
    expect(messages({ do: "key", key: "Shift+Tab" })).toEqual([
      { t: "key", key: "Shift", code: "ShiftLeft", down: true, repeat: false },
      { t: "key", key: "Tab", code: "Tab", down: true, repeat: false },
      { t: "key", key: "Tab", code: "Tab", down: false, repeat: false },
      { t: "key", key: "Shift", code: "ShiftLeft", down: false, repeat: false },
    ]);
    const held = planInput({ do: "key", key: "ArrowRight", hold: 400 }, null);
    expect("steps" in held && held.steps[1]).toEqual({ wait: 400 });
    expect(why({ do: "key", key: "ArrowRight", hold: 400 }, null)).toBe("went: held ArrowRight for 400 ms");
    expect(why({ do: "key", key: "Enter" }, null)).toBe("went: pressed Enter");
    expect(why({ do: "key", key: "Hyper+k" })).toBe('"Hyper" is not a modifier: Shift, Control, Alt or Meta.');
    // a key is read as a page's press reads it, so a name written loosely is the same key
    expect(
      messages({ do: "key", key: "cmd+shift+k" }).map((m) => "key" in m && `${m.key} ${m.code} ${m.down}`),
    ).toEqual([
      "Shift ShiftLeft true",
      "Meta MetaLeft true",
      "K KeyK true",
      "K KeyK false",
      "Meta MetaLeft false",
      "Shift ShiftLeft false",
    ]);
    expect(messages({ do: "key", key: "esc" })[0]).toMatchObject({ key: "Escape", code: "Escape" });
    expect(messages({ do: "key", key: "Shift" })[0]).toMatchObject({ key: "Shift", code: "ShiftLeft" });
    // a character whose key depends on the layout goes without a code
    expect(messages({ do: "key", key: "é" })[0]).toEqual({ t: "key", key: "é", down: true, repeat: false });
  });

  test("a scroll is a finger dragged the other way, centred when no place is named", () => {
    const sent = messages({ do: "scroll", by: [0, 600] });
    expect(sent[0]).toEqual({ t: "touch", phase: "start", id: 0, x: 0.5, y: 0.625 });
    expect(sent.at(-1)).toEqual({ t: "touch", phase: "end", id: 0, x: 0.5, y: 0.375 });
    expect(sent.map((m) => "phase" in m && m.phase)).toEqual(["start", ...Array(8).fill("move"), "end"]);
    // the last move is where the finger lifts, so nothing is flung
    expect(sent.at(-2)).toMatchObject({ phase: "move", x: 0.5, y: 0.375 });
    expect(why({ do: "scroll", by: [0, 600] })).toBe("went: dragged a finger from 540, 1500 to 540, 900");
    expect(messages({ do: "scroll", by: [0, 300], at: [540, 2000] })[0]).toMatchObject({ x: 0.5, y: 0.83333 });
  });

  test("a drag is one finger carried from the point to the other, and lifted there", () => {
    const sent = messages({ do: "drag", at: [108, 240], to: [540, 1200] });
    expect(sent[0]).toEqual({ t: "touch", phase: "start", id: 0, x: 0.1, y: 0.1 });
    expect(sent.map((m) => "phase" in m && m.phase)).toEqual(["start", ...Array(8).fill("move"), "end"]);
    expect(sent.at(-2)).toEqual({ t: "touch", phase: "move", id: 0, x: 0.5, y: 0.5 });
    expect(sent.at(-1)).toEqual({ t: "touch", phase: "end", id: 0, x: 0.5, y: 0.5 });
    // the moves are spread over the time the drag was given, with no rest before the lift
    const waits = (over?: number) => {
      const p = planInput({ do: "drag", at: [108, 240], to: [540, 1200], ...(over ? { over } : {}) }, PHONE);
      return "steps" in p ? p.steps.flatMap((s) => ("wait" in s ? [s.wait] : [])) : [];
    };
    expect(waits()).toEqual(Array(8).fill(38));
    expect(waits(1600)).toEqual(Array(8).fill(200));
    expect(why({ do: "drag", at: [108, 240], to: [540, 1200] })).toBe(
      "went: dragged a finger from 108, 240 to 540, 1200",
    );
    expect(why({ do: "drag", at: [108, 240], to: [540, 2400] })).toBe(
      "540, 2400 is outside the picture, which is 1080 by 2400 pixels.",
    );
    expect(why({ do: "drag", on: "#knob", to: [540, 1200] })).toContain("`on` names an element of a page");
    expect(why({ do: "drag", to: [540, 1200] })).toContain("drag takes `at`");
  });

  test("a scroll longer than the screen goes as far as a finger can, and says so", () => {
    expect(why({ do: "scroll", by: [0, 5000] })).toBe(
      "went: dragged a finger from 540, 2352 to 540, 48, which scrolls by 0, 2304 of the 0, 5000 asked: a finger stays on the screen",
    );
    expect(why({ do: "scroll", by: [0, 300], at: [540, 10] })).toContain("starts at the edge of the screen");
  });

  test("what a screen cannot take is refused before anything is planned", () => {
    expect(why({ do: "click", on: "button.save" })).toContain("`on` names an element of a page");
    expect(why({ do: "click", at: [10, 10] }, null)).toBe(
      "A place on the program's screen is read off a picture of it. Take one with screenshot first.",
    );
    expect(why({ do: "scroll", by: [0, 300] }, null)).toContain("Take one with screenshot first");
    expect(why({ do: "click", at: [1080, 10] })).toBe("1080, 10 is outside the picture, which is 1080 by 2400 pixels.");
    expect(why({ do: "click", at: [-1, 10] })).toContain("is outside the picture");
    expect(why({ do: "click" })).toBe("click takes `at`, a point read off the still.");
    expect(why({ do: "click", at: [1, 1], button: "right" })).toContain("a press there is one finger");
    expect(why({ do: "type", text: "x", clear: true })).toContain("there is no field to empty");
    expect(why({ do: "type", text: "", clear: true })).toContain("there is no field to empty");
    // what only a page has: an address to go to, and a pointer that rests without pressing
    expect(why({ do: "go", path: "/settings" })).toContain("the program's own screen is no page");
    expect(why({ do: "hover", at: [10, 10] })).toContain("a finger there is down, or it is not there");
  });
});

describe("postInput", () => {
  const got: Array<{ method: string; type: string | null; host: string | null; body: unknown }> = [];
  const hung: Array<() => void> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req): Promise<Response> {
      const { pathname: path } = new URL(req.url);
      const text = (body: string, status = 200) =>
        new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
      if (path === "/input") {
        got.push({
          method: req.method,
          type: req.headers.get("content-type"),
          host: req.headers.get("host"),
          body: await req.json(),
        });
        return new Response(null, { status: 204 });
      }
      if (path === "/says") return text("saving the device;\n it stops for a few seconds\x07");
      if (path === "/json") return Response.json({ ok: true });
      if (path === "/long") return text("x".repeat(100_000));
      if (path === "/moved") return Response.redirect("http://127.0.0.1:1/input", 307);
      if (path === "/starting") return text("the emulator is starting", 503);
      if (path === "/never") {
        await new Promise<void>((r) => hung.push(r));
        return new Response("late");
      }
      return new Response("<h1>not found</h1>", { status: 404, headers: { "content-type": "text/html" } });
    },
  });
  afterAll(() => {
    for (const free of hung) free();
    void server.stop(true);
  });
  const at = (path: string): InputSource => ({
    name: "web",
    path,
    url: `http://127.0.0.1:${server.port}${path}`,
    port: server.port ?? 0,
  });
  const TAP: InputMessage = { t: "touch", phase: "start", id: 0, x: 0.5, y: 0.25 };

  test("one message is one POST of JSON, under the host name the proxy asks under", async () => {
    expect(await postInput(at("/input"), TAP)).toEqual({ said: "" });
    expect(got).toEqual([{ method: "POST", type: "application/json", host: `localhost:${server.port}`, body: TAP }]);
  });

  test("what the command writes back in plain text is one bounded line, and anything else is nothing", async () => {
    expect(await postInput(at("/says"), TAP)).toEqual({ said: "saving the device; it stops for a few seconds" });
    expect(await postInput(at("/json"), TAP)).toEqual({ said: "" });
    const long = await postInput(at("/long"), TAP);
    expect("said" in long && long.said).toBe("x".repeat(300));
  });

  test("a redirect is refused and not followed", async () => {
    expect(await postInput(at("/moved"), TAP)).toEqual({
      failed: "/moved on `web` answered with a redirect (307). Input goes to the command itself.",
    });
  });

  test("a status that is not a yes is the reason, with what the command said", async () => {
    expect(await postInput(at("/starting"), TAP)).toEqual({
      failed: '/starting on `web` answered 503 and said: "the emulator is starting".',
    });
    expect(await postInput(at("/missing"), TAP)).toEqual({ failed: "/missing on `web` answered 404." });
  });

  test("a command that does not answer is waited out, and one that is not there is said so", async () => {
    expect(await postInput(at("/never"), TAP, 150)).toEqual({
      failed: "/never on `web` did not answer within 0.15 seconds.",
    });
    const gone: InputSource = { name: "web", path: "/input", url: "http://127.0.0.1:1/input", port: 1 };
    expect(await postInput(gone, TAP)).toEqual({ failed: "/input on `web` could not be reached." });
  });
});

describe("pressScreen", () => {
  const INPUT: InputSource = { name: "web", path: "/input", url: "http://127.0.0.1:4100/input", port: 4100 };
  const STILL_AT: StillSource = { name: "web", path: "/still.png", url: "http://127.0.0.1:4100/still.png", port: 4100 };
  const STILL: Still = { bytes: Buffer.from("a picture"), mimeType: "image/png", width: 1080, height: 2400 };

  /** a command that takes input, or stops taking it at the nth message (from 1) */
  function world(o: { failAt?: number; failRelease?: boolean; say?: string; read?: Still | { failed: string } } = {}) {
    /** each message as it was taken, each wait, and the read of the still; a release carries its own wait */
    const log: unknown[] = [];
    let posts = 0;
    const press = (
      act: PressAct,
      seen: typeof PHONE | null = PHONE,
      input: InputSource | "down" = INPUT,
      lead?: string,
    ) =>
      pressScreen(input, STILL_AT, act, seen, {
        lead,
        post: async (_src, m, waitMs) => {
          posts += 1;
          if (posts === o.failAt) return { failed: "/input on `web` answered 500." };
          if (o.failAt !== undefined && posts > o.failAt && o.failRelease) return { failed: "gone" };
          log.push(waitMs === undefined ? m : { ...m, released: waitMs });
          return { said: o.say ?? "" };
        },
        readStill: async () => {
          log.push("still");
          return o.read ?? STILL;
        },
        sleep: async (ms) => {
          log.push(ms);
        },
      });
    return { press, log };
  }

  test("the press is sent in order, the screen is given half a second, and the still after it is the answer", async () => {
    const { press, log } = world();
    const r = await press({ do: "click", at: [540, 600] });
    expect(log).toEqual([
      { t: "touch", phase: "start", id: 0, x: 0.5, y: 0.25 },
      60,
      { t: "touch", phase: "end", id: 0, x: 0.5, y: 0.25 },
      500,
      "still",
    ]);
    expect(r.result).toEqual({
      text: "Toyon is not open in any browser tab, so this went to `web`'s own screen (/input): tapped at 540, 600. The picture is its still (/still.png) after it, the program's screen without the page around it, 1080 by 2400 pixels, with the press at 540, 600.",
      images: [{ data: STILL.bytes.toString("base64"), mimeType: "image/png" }],
    });
    // the row marks the picture where the tap landed
    expect(pressedAt(r.result.text)).toEqual([0.5, 0.25]);
    // the next point is read off this one
    expect(r.still).toBe(STILL);
    expect(r.sent).toBe(true);
  });

  test("what the command said of the input is passed on, and the caller's own reason leads", async () => {
    const { press } = world({ say: "saved the device" });
    const r = await press({ do: "key", key: "Enter" }, null, INPUT, "No tab had this preview to press in");
    expect(r.result.text).toStartWith(
      'No tab had this preview to press in, so this went to `web`\'s own screen (/input): pressed Enter. It answered: "saved the device". The picture is',
    );
  });

  test("what the command says of the still after it is passed on, ahead of the place the row reads", async () => {
    const { press } = world({ read: { ...STILL, said: "Drawn from a cold start." } });
    const r = await press({ do: "click", at: [540, 600] });
    expect(r.result.text).toBe(
      "Toyon is not open in any browser tab, so this went to `web`'s own screen (/input): tapped at 540, 600. `web` says of the still: \"Drawn from a cold start.\". The picture is its still (/still.png) after it, the program's screen without the page around it, 1080 by 2400 pixels, with the press at 540, 600.",
    );
    expect(pressedAt(r.result.text)).toEqual([0.5, 0.25]);
  });

  test("the place of a press is said in the pixels of the still that came after it; a key has none", async () => {
    // the screen was drawn at half the size after the press
    const half = world({ read: { ...STILL, width: 540, height: 1200 } });
    const drag = await half.press({ do: "drag", at: [108, 240], to: [540, 1200] });
    expect(drag.result.text).toEndWith(", 540 by 1200 pixels, with the press at 270, 600.");
    expect(pressedAt(drag.result.text)).toEqual([0.5, 0.5]);
    // what the command says of the input is never read as the place
    const said = world({ say: "ok, 10 by 10 pixels, with the press at 5, 5." });
    const key = await said.press({ do: "key", key: "Enter" });
    expect(key.result.text).toEndWith("without the page around it, 1080 by 2400 pixels.");
    expect(pressedAt(key.result.text)).toBeNull();
    expect(pressedAt((await said.press({ do: "scroll", by: [0, 300] })).result.text)).toBeNull();
  });

  test("a refusal sends nothing and reads nothing", async () => {
    const { press, log } = world();
    const r = await press({ do: "click", on: "#save" });
    expect(r.result.isError).toBe(true);
    expect(r.result.text).toStartWith(
      "Toyon is not open in any browser tab, so a press goes to `web`'s own screen (/input). `on` names an element",
    );
    expect(r.still).toBeUndefined();
    expect(r.sent).toBe(false);
    expect(log).toEqual([]);
    const down = await press({ do: "click", at: [1, 1] }, PHONE, "down");
    expect(down).toEqual({
      result: {
        text: "Toyon is not open in any browser tab. Its preview command takes input for its own screen, and is not running to take any.",
        isError: true,
      },
      sent: false,
    });
    expect(log).toEqual([]);
  });

  test("a command that does not take the first message was not pressed", async () => {
    const { press, log } = world({ failAt: 1 });
    const r = await press({ do: "click", at: [540, 600] });
    expect(r).toEqual({
      result: {
        text: "Toyon is not open in any browser tab, so the press went to `web`'s own screen (/input), which did not take it: /input on `web` answered 500.",
        isError: true,
      },
      sent: false,
    });
    expect(log).toEqual([]);
  });

  test("a press cut short lets go of the finger it left down, and reads no still", async () => {
    const { press, log } = world({ failAt: 2 });
    const r = await press({ do: "click", at: [540, 600] });
    expect(log.at(-1)).toMatchObject({ t: "touch", phase: "cancel", id: 0, x: 0.5, y: 0.25, released: 1000 });
    expect(log).not.toContain("still");
    expect(r.result).toEqual({
      text: "Toyon is not open in any browser tab, so the press went to `web`'s own screen (/input), and stopped after 1 of its 2 messages: /input on `web` answered 500. What it left held down was let go. Take a picture to see the screen.",
      isError: true,
    });
    // something reached the program, so its screen is no longer the one in the last still
    expect(r.sent).toBe(true);
  });

  test("keys left down are let go of in turn, and a release that fails is said", async () => {
    const cut = world({ failAt: 3 });
    await cut.press({ do: "key", key: "Control+Shift+k" });
    expect(cut.log.slice(-2)).toMatchObject([
      { t: "key", key: "Shift", down: false, released: 1000 },
      { t: "key", key: "Control", down: false, released: 1000 },
    ]);
    const stuck = world({ failAt: 2, failRelease: true });
    const r = await stuck.press({ do: "click", at: [540, 600] });
    expect(r.result.text).toContain("A finger or a key may still be down there.");
    // text held nothing down
    const typed = world({ failAt: 3 });
    const t = await typed.press({ do: "type", text: "Ada", at: [540, 600] });
    expect(t.result.text).toContain("stopped after 2 of its 3 messages");
    expect(t.result.text).toContain("Nothing was left held down.");
  });

  test("a press with no picture after it still happened, and the answer says both", async () => {
    const { press } = world({ read: { failed: "/still.png on `web` answered 503." } });
    const r = await press({ do: "click", at: [540, 600] });
    expect(r.result).toEqual({
      text: "Toyon is not open in any browser tab, so this went to `web`'s own screen (/input): tapped at 540, 600. No picture came after it: /still.png on `web` answered 503.",
    });
    expect(r.still).toBeUndefined();
    expect(r.sent).toBe(true);
  });
});
