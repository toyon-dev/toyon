// A press in a preview, as the agent's `press` tool asks for one: the act, the view a point was
// read off, and the words that say it on the call's row and on ask mode's card. No zod here: the
// bridge's lazy half imports the bounds, and a schema would ride into every page with them.

/** a point: in a picture's pixels as the agent names it, in the frame's CSS pixels once the daemon
 * has scaled it for the page */
export type Pt = [x: number, y: number];

/** The view a picture showed, which a point read off it is only good for: the viewport's width
 * and height and how far the page was scrolled, in CSS pixels, and when the document was born
 * (`performance.timeOrigin`). The last is what tells a page that loaded again from the one in the
 * picture: a reload lands on the same size, scroll and address with another DOM under the point. */
export type Seen = [across: number, down: number, x: number, y: number, born: number];

/** what a press lands on: a point, or the one element a selector names; neither is wherever the
 * keyboard is */
export interface PressTarget {
  at?: Pt;
  on?: string;
}

export type PressAct =
  | ({ do: "click"; count?: 2; button?: "right" } & PressTarget)
  | ({ do: "type"; text: string; clear?: boolean } & PressTarget)
  | { do: "key"; key: string; hold?: number }
  | ({ do: "scroll"; by: Pt } & PressTarget);

export const PRESS_ACTS = ["click", "type", "key", "scroll"] as const;

/** the most text one call types */
export const PRESS_TEXT_MAX = 2000;
/** the longest a key is held, in milliseconds */
export const PRESS_HOLD_MAX_MS = 2000;
/** the furthest one call scrolls on an axis, in CSS pixels */
export const PRESS_SCROLL_MAX = 10_000;
export const PRESS_SELECTOR_MAX = 500;
export const PRESS_KEY_MAX = 40;
/** the longest sentence a page says about a press. The shell's schema holds an answer to it, and
 * an answer over it is dropped whole, which would read as a page that never answered. */
export const PRESS_SAID_MAX = 300;

/** how a tab that did not press says which way: `none`, nothing was sent to the page, so another
 * tab may be asked; `refused`, the page said no before it did anything; `unknown`, the press was
 * sent and no answer came, so it may have landed */
export const PRESS_MISSES = ["none", "refused", "unknown"] as const;
export type PressMiss = (typeof PRESS_MISSES)[number];

/** why a point was not pressed, said by the page and by its tab in these words: the daemon tells
 * the agent to take a new picture where it reads either, and passes any other reason on */
export const PRESS_MOVED = "the page is not the view the point was read off";
export const PRESS_ELSEWHERE = "the preview is on another page than the one in the picture";

const WORDS_TEXT = 40;
const WORDS_SELECTOR = 60;

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const pt = (v: unknown): string | null =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number") ? `${v[0]}, ${v[1]}` : null;

/** A press as one line, read off the call's own input: the row's words in the chat and the title
 * of the card ask mode puts in front of it. The input is the agent's and may be any shape. */
export function pressWords(input: unknown): string {
  const a = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const on = typeof a.on === "string" && a.on.trim() ? cut(a.on.trim(), WORDS_SELECTOR) : null;
  const at = pt(a.at);
  // where it lands, as the object of a verb: the selector itself, or the point
  const where = on ?? (at ? `at ${at}` : null);
  switch (a.do) {
    case "click": {
      const how = a.button === "right" ? " with the right button" : a.count === 2 ? " twice" : "";
      return `press ${where ?? "the preview"}${how}`;
    }
    case "type": {
      const text = typeof a.text === "string" ? JSON.stringify(cut(a.text, WORDS_TEXT)) : "text";
      return `type ${text}${on ? ` into ${on}` : at ? ` at ${at}` : ""}`;
    }
    case "key": {
      const key = typeof a.key === "string" && a.key ? cut(a.key, PRESS_KEY_MAX) : "a key";
      return typeof a.hold === "number" && a.hold > 0 ? `hold ${key} for ${a.hold} ms` : `press ${key}`;
    }
    case "scroll": {
      const by = pt(a.by);
      return `scroll ${where ? `${where} ` : ""}${by ? `by ${by}` : ""}`.trim();
    }
    default:
      return "press something in the preview";
  }
}
