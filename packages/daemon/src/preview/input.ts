// Input a run command takes for its own program. A preview adapter's page sends the program what
// a hand does on it: a finger, typed text, a key. A press by the agent is dispatched into that
// page, in a Toyon tab. With no tab open there is no page, so an adapter that names an `input`
// path beside its `still` is sent the messages its page would have sent, by HTTP, one message a
// request: `touch`, `text` and `key`, a place being a fraction of the picture. The agent reads the
// point off the still and is answered with the still after it, so it sees where the press landed.
// A key is read as the page half of a press reads it (`parseKey`), so one name is one key either way.
// One finger is all that is sent: Toyon cannot tell a program with a mouse from one with a touch
// screen when no page is there to ask, and a finger down and up at a place is a click to either.
// Guarded as the still is: the command's own port, no redirect, a bounded wait, a bounded answer.

import { keyEventCode, PRESS_DRAG_MS, type PressAct, parseKey } from "@toyon/shared";
import type { McpToolResult } from "../agent/mcp.ts";
import { readStill, type Still, type StillSource } from "./still.ts";
import type { Picture } from "./views.ts";

/** where a command's input goes: the same four facts as where its still is read */
export type InputSource = StillSource;

/** One message, as the adapter's own page sends it on its socket. `x` and `y` are fractions of
 * the picture from 0 to 1, so they hold whatever size the still was drawn at. */
export type InputMessage =
  | { t: "touch"; phase: "start" | "move" | "end" | "cancel"; id: 0; x: number; y: number }
  | { t: "text"; text: string }
  | { t: "key"; key: string; code?: string; down: boolean; repeat: false };

type Step = InputMessage | { wait: number };

/** how long a command has to take one message: it hands it to a program that is already up */
const WAIT_MS = 5_000;
/** how long it has to let go of what a press cut short left down */
const RELEASE_WAIT_MS = 1_000;
/** the most of an answer that is read, and the most of it an agent is told */
const ANSWER_MAX_BYTES = 4096;
const SAID_MAX = 300;
/** a finger is down this long in a tap, and a key in a press with no hold: long enough that a
 * program polling its input at 30 frames a second sees it down */
const TAP_MS = 60;
/** between the taps of a double tap, and between a tap on a field and the text for it */
const BETWEEN_TAPS_MS = 80;
const FOCUS_MS = 150;
/** A finger is dragged in this many moves. For a scroll it is then held still before it lifts, so
 * a list stops where the finger left it and is not flung on. */
const DRAG_MOVES = 8;
const SCROLL_MS = 130;
const SCROLL_REST_MS = 150;
/** a finger stays this far inside the screen: at the very edge a phone reads a system gesture */
const EDGE = 0.02;
/** the screen is read this long after the last message, as a page's picture is taken half a
 * second after it last changed */
const SETTLE_MS = 500;

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is taken out
const UNPRINTED = /[\u0000-\u001f\u007f\ufffd]+/g;

export const NO_TAB = "Toyon is not open in any browser tab";
const NO_PICTURE = "A place on the program's screen is read off a picture of it. Take one with screenshot first.";

/** the modifiers as keys of their own, in the order they go down */
const MODIFIERS = [
  ["ctrlKey", "Control", "ControlLeft"],
  ["altKey", "Alt", "AltLeft"],
  ["shiftKey", "Shift", "ShiftLeft"],
  ["metaKey", "Meta", "MetaLeft"],
] as const;

const fraction = (px: number, size: number) => Math.round((px / size) * 1e5) / 1e5;
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

/** The messages a press is, in order, with the waits between them, what to say was done, and
 * where on the screen it landed (as fractions; for a drag, where it was let go) when it landed
 * at a point; or the words that refuse it. Nothing is sent for a press that is refused. `seen`
 * is the still the agent last had, null when it has none. */
export function planInput(
  act: PressAct,
  seen: Picture | null,
): { steps: Step[]; did: string; at?: [number, number] } | { refused: string } {
  const refused = (text: string) => ({ refused: text });
  if (act.do === "go") return refused("`go` sends a page to another address, and the program's own screen is no page.");
  if (act.do === "hover") {
    return refused("`hover` does not apply to the program's own screen: a finger there is down, or it is not there.");
  }
  if ("on" in act && act.on !== undefined) {
    return refused(
      "`on` names an element of a page, and the program's own screen has none. Read a point off the still and give it as `at`.",
    );
  }
  let at: { px: [number, number]; x: number; y: number } | null = null;
  if ("at" in act && act.at !== undefined) {
    if (!seen) return refused(NO_PICTURE);
    const [x, y] = act.at;
    if (!(x >= 0 && y >= 0 && x < seen.width && y < seen.height)) {
      return refused(`${x}, ${y} is outside the picture, which is ${seen.width} by ${seen.height} pixels.`);
    }
    at = { px: [x, y], x: fraction(x, seen.width), y: fraction(y, seen.height) };
  }
  const finger = (phase: "start" | "move" | "end", x: number, y: number): InputMessage => ({
    t: "touch",
    phase,
    id: 0,
    x,
    y,
  });
  const tap = (p: { x: number; y: number }): Step[] => [
    finger("start", p.x, p.y),
    { wait: TAP_MS },
    finger("end", p.x, p.y),
  ];

  if (act.do === "click") {
    if (!at) return refused("click takes `at`, a point read off the still.");
    if (act.button !== undefined) {
      return refused("`button` does not apply to the program's own screen: a press there is one finger.");
    }
    const taps = act.count ?? 1;
    const steps: Step[] = [];
    for (let i = 0; i < taps; i++) steps.push(...(i ? [{ wait: BETWEEN_TAPS_MS }] : []), ...tap(at));
    return { steps, did: `tapped ${taps > 1 ? `${taps} times ` : ""}at ${at.px.join(", ")}`, at: [at.x, at.y] };
  }

  if (act.do === "type") {
    if (act.clear) {
      return refused(
        "`clear` does not apply to the program's own screen: there is no field to empty. Leave it out, and delete with key Backspace.",
      );
    }
    const text: InputMessage = { t: "text", text: act.text };
    const count = [...act.text].length;
    const sent = `sent ${count} character${count === 1 ? "" : "s"} as text`;
    if (!at) return { steps: [text], did: sent };
    return {
      steps: [...tap(at), { wait: FOCUS_MS }, text],
      did: `tapped at ${at.px.join(", ")} and ${sent}`,
      at: [at.x, at.y],
    };
  }

  if (act.do === "key") {
    const parsed = parseKey(act.key);
    if (typeof parsed === "string") return refused(parsed);
    const press = (key: string, code: string, down: boolean): InputMessage => ({
      t: "key",
      key,
      ...(code ? { code } : {}),
      down,
      repeat: false,
    });
    const mods = MODIFIERS.filter(([flag]) => parsed.mods[flag]);
    // a modifier pressed by itself has a side, which the key alone does not say
    const code = MODIFIERS.find(([, name]) => name === parsed.key)?.[2] ?? keyEventCode(parsed.key);
    return {
      steps: [
        ...mods.map(([, name, side]) => press(name, side, true)),
        press(parsed.key, code, true),
        { wait: act.hold ?? TAP_MS },
        press(parsed.key, code, false),
        ...mods.toReversed().map(([, name, side]) => press(name, side, false)),
      ],
      did: act.hold === undefined ? `pressed ${act.key}` : `held ${act.key} for ${act.hold} ms`,
    };
  }

  if (!seen) return refused(NO_PICTURE);
  const { width: w, height: h } = seen;
  /** one finger down at a place, carried to another over `ms`, held there for `rest` and lifted */
  const carry = (from: [number, number], to: [number, number], ms: number, rest: number): Step[] => {
    const steps: Step[] = [finger("start", fraction(from[0], w), fraction(from[1], h))];
    for (let i = 1; i <= DRAG_MOVES; i++) {
      const part = i / DRAG_MOVES;
      steps.push(
        { wait: Math.round(ms / DRAG_MOVES) },
        finger(
          "move",
          fraction(from[0] + (to[0] - from[0]) * part, w),
          fraction(from[1] + (to[1] - from[1]) * part, h),
        ),
      );
    }
    return [...steps, ...(rest ? [{ wait: rest }] : []), finger("end", fraction(to[0], w), fraction(to[1], h))];
  };

  if (act.do === "drag") {
    if (!at) return refused("drag takes `at`, the point it starts from, read off the still.");
    const [x, y] = act.to;
    if (!(x >= 0 && y >= 0 && x < w && y < h)) {
      return refused(`${x}, ${y} is outside the picture, which is ${w} by ${h} pixels.`);
    }
    return {
      steps: carry(at.px, [x, y], act.over ?? PRESS_DRAG_MS, 0),
      did: `dragged a finger from ${at.px.join(", ")} to ${x}, ${y}`,
      at: [fraction(x, w), fraction(y, h)],
    };
  }

  // a scroll: the screen has no wheel, so a finger drags what is under it the other way
  const [dx, dy] = act.by;
  const inside = (x: number, y: number): [number, number] => [
    Math.round(clamp(x, EDGE * w, (1 - EDGE) * w)),
    Math.round(clamp(y, EDGE * h, (1 - EDGE) * h)),
  ];
  // with no place named, the drag is centred on the middle, which leaves it the most room
  const from = at ? inside(...at.px) : inside(w / 2 + dx / 2, h / 2 + dy / 2);
  const to = inside(from[0] - dx, from[1] - dy);
  const went: [number, number] = [from[0] - to[0], from[1] - to[1]];
  if (!went[0] && !went[1]) {
    return refused(
      "That scroll starts at the edge of the screen and drags a finger off it. Start further in, or leave `at` out.",
    );
  }
  const short = Math.abs(went[0] - dx) > 1 || Math.abs(went[1] - dy) > 1;
  return {
    steps: carry(from, to, SCROLL_MS, SCROLL_REST_MS),
    did: `dragged a finger from ${from.join(", ")} to ${to.join(", ")}${
      short ? `, which scrolls by ${went.join(", ")} of the ${dx}, ${dy} asked: a finger stays on the screen` : ""
    }`,
  };
}

/** What a command wrote back, as one line an agent can be told: plain text only, read to a bound
 * and cut to a sentence's length. A command that answers with a page or with JSON said nothing. */
async function sentence(res: Response): Promise<string> {
  if (!res.body || !(res.headers.get("content-type") ?? "").toLowerCase().startsWith("text/plain")) {
    await res.body?.cancel();
    return "";
  }
  const chunks: Uint8Array[] = [];
  const reader = res.body.getReader();
  for (let size = 0; size < ANSWER_MAX_BYTES; ) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    chunks.push(value);
  }
  await reader.cancel();
  const text = Buffer.concat(chunks).subarray(0, ANSWER_MAX_BYTES).toString("utf8");
  // one line, with nothing in it that is not print
  return [...text.replace(UNPRINTED, " ").replace(/\s+/g, " ").trim()].slice(0, SAID_MAX).join("");
}

/** Hand the command one message. Any 2xx is the command saying its program has it, with what it
 * wrote back; anything else is the sentence that says why not. A redirect is refused and not
 * followed, as a still's is: the input is for this command, and following one would have the
 * daemon post to whatever address a page chose. */
export async function postInput(
  src: InputSource,
  message: InputMessage,
  waitMs = WAIT_MS,
): Promise<{ said: string } | { failed: string }> {
  const where = `${src.path} on \`${src.name}\``;
  const signal = AbortSignal.timeout(waitMs);
  try {
    const res = await fetch(src.url, {
      method: "POST",
      redirect: "manual",
      signal,
      // a dev server that checks its host is answered as the proxy answers it
      headers: { host: `localhost:${src.port}`, "content-type": "application/json", accept: "text/plain" },
      body: JSON.stringify(message),
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      return { failed: `${where} answered with a redirect (${res.status}). Input goes to the command itself.` };
    }
    const said = await sentence(res);
    if (!res.ok) return { failed: `${where} answered ${res.status}${said ? ` and said: "${said}"` : ""}.` };
    return { said };
  } catch {
    // a refused connection, a reset, or the wait running out: the message was not taken either way
    return {
      failed: signal.aborted
        ? `${where} did not answer within ${waitMs / 1000} seconds.`
        : `${where} could not be reached.`,
    };
  }
}

export interface ScreenPressOptions {
  /** why no tab made the press, as the start of a sentence; that none is open, when absent */
  lead?: string;
  /** the post, the read of a still and the wait; the real ones when absent */
  post?: typeof postInput;
  readStill?: typeof readStill;
  sleep?: (ms: number) => Promise<void>;
}

export interface ScreenPress {
  result: McpToolResult;
  /** whether anything reached the program: false for a press refused before it was sent */
  sent: boolean;
  /** the still that came after the press: the picture the next point is read off */
  still?: Still;
}

/** A press no tab can make, sent to the preview command's own program: refused before anything
 * is sent when the screen cannot take it, else sent a message at a time and answered with the
 * still after it. `input` is `down` when the command names a path and is not running; `seen` is
 * the still the agent last had. A press cut short part way lets go of what it left down. */
export async function pressScreen(
  input: InputSource | "down",
  still: StillSource | "down" | null,
  act: PressAct,
  seen: Picture | null,
  o: ScreenPressOptions = {},
): Promise<ScreenPress> {
  const lead = o.lead ?? NO_TAB;
  const refused = (text: string, sent = false): ScreenPress => ({ result: { text, isError: true }, sent });
  if (input === "down") {
    return refused(`${lead}. Its preview command takes input for its own screen, and is not running to take any.`);
  }
  const screen = `\`${input.name}\`'s own screen (${input.path})`;
  const planned = planInput(act, seen);
  if ("refused" in planned) return refused(`${lead}, so a press goes to ${screen}. ${planned.refused}`);

  const post = o.post ?? postInput;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const messages = planned.steps.filter((s): s is InputMessage => !("wait" in s));
  // what the program has been told is down, to be let go of if a later message is not taken
  let finger: { x: number; y: number } | null = null;
  const keys: Array<Extract<InputMessage, { t: "key" }>> = [];
  let sent = 0;
  let said = "";
  for (const step of planned.steps) {
    if ("wait" in step) {
      await sleep(step.wait);
      continue;
    }
    const answer = await post(input, step);
    if ("failed" in answer) {
      if (sent === 0) {
        return refused(`${lead}, so the press went to ${screen}, which did not take it: ${answer.failed}`);
      }
      const release: InputMessage[] = [
        ...(finger ? [{ t: "touch", phase: "cancel", id: 0, ...finger } as const] : []),
        ...keys.reverse().map((k) => ({ ...k, down: false })),
      ];
      let released = true;
      for (const m of release) released = !("failed" in (await post(input, m, RELEASE_WAIT_MS))) && released;
      return refused(
        `${lead}, so the press went to ${screen}, and stopped after ${sent} of its ${messages.length} messages: ${answer.failed} ${
          release.length === 0
            ? "Nothing was left held down."
            : released
              ? "What it left held down was let go."
              : "A finger or a key may still be down there."
        } Take a picture to see the screen.`,
        true,
      );
    }
    sent += 1;
    if (answer.said) said = answer.said;
    if (step.t === "touch") finger = step.phase === "start" || step.phase === "move" ? { x: step.x, y: step.y } : null;
    else if (step.t === "key") {
      if (step.down) keys.push(step);
      else {
        const held = keys.findLastIndex((k) => k.key === step.key);
        if (held >= 0) keys.splice(held, 1);
      }
    }
  }

  const done = `${lead}, so this went to ${screen}: ${planned.did}.${said ? ` It answered: "${said}".` : ""}`;
  if (still === null || still === "down") {
    return { result: { text: `${done} No picture came after it: \`${input.name}\` gives no still now.` }, sent: true };
  }
  await sleep(SETTLE_MS);
  const after = await (o.readStill ?? readStill)(still);
  if ("failed" in after) return { result: { text: `${done} No picture came after it: ${after.failed}` }, sent: true };
  // the end of the line is what the call's row reads the press's place off, to mark the picture
  // (`pressedAt`): the place as a pixel of this still, whatever size the last one was
  const landed = planned.at
    ? `, with the press at ${Math.min(after.width - 1, Math.round(planned.at[0] * after.width))}, ${Math.min(after.height - 1, Math.round(planned.at[1] * after.height))}`
    : "";
  return {
    result: {
      text: `${done} The picture is its still (${still.path}) after it, the program's screen without the page around it, ${after.width} by ${after.height} pixels${landed}.`,
      images: [{ data: after.bytes.toString("base64"), mimeType: after.mimeType }],
    },
    sent: true,
    still: after,
  };
}
