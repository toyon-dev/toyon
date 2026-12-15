// A press on a page of a preview, as the agent's `press` tool asks for one: the act, the view a
// point was read off, the words that say it on the call's row and on ask mode's card, and the
// line that says where it landed, which the row reads back to mark the picture. No zod here: the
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
  | ({ do: "scroll"; by: Pt } & PressTarget)
  /** pressed on the target, carried to the point `to` and let go there, taking `over` milliseconds */
  | ({ do: "drag"; to: Pt; over?: number } & PressTarget)
  | ({ do: "hover" } & PressTarget);

export const PRESS_ACTS = ["click", "type", "key", "scroll", "drag", "hover"] as const;

/** How a tab names the frame that holds an agent's own page: this, then the count of the mount.
 * The worktree's own frame goes by the worktree's id, which never holds a colon. The Mac app
 * reads the same name off the frame when its pointer is asked for. */
export const AGENT_FRAME = "agent:";

/** the most text one call types */
export const PRESS_TEXT_MAX = 2000;
/** the longest a key is held, in milliseconds */
export const PRESS_HOLD_MAX_MS = 2000;
/** the furthest one call scrolls on an axis, in CSS pixels */
export const PRESS_SCROLL_MAX = 10_000;
/** how long a drag takes from the press to the letting go where the call does not say, and the
 * longest it may say, in milliseconds */
export const PRESS_DRAG_MS = 300;
export const PRESS_DRAG_MAX_MS = 2000;
export const PRESS_SELECTOR_MAX = 500;
/** the furthest from a viewport's corner a point can be, in CSS pixels: past any screen */
export const PRESS_POINT_MAX = 100_000;
export const PRESS_KEY_MAX = 40;
/** the longest sentence a page says about a press. The shell's schema holds an answer to it, and
 * an answer over it is dropped whole, which would read as a page that never answered. */
export const PRESS_SAID_MAX = 300;

/** the most elements one picture measures */
export const MEASURE_MAX = 4;
/** the furthest any number a page reports of itself can stand from zero: past any document */
export const MEASURE_EDGE = 1e7;
/** the longest a measured element's name is: its tag with its id or first class, and a field's type */
export const MEASURE_NAME_MAX = 100;

/** What a page read of the one element a selector names, for a picture asked with `measure`. Its
 * name is its tag with its id or first class and none of its text: a measure tells sizes, and
 * what the page says is the picture's to show. `box` is left, top, width and height from the
 * viewport's corner; `over` is how far its content runs past its box across and down; `at` is how
 * far it is scrolled; `scrolls` is whether each axis scrolls, by the test a `press` scroll uses.
 * All in CSS pixels. `page` marks the document's own scroller, whose box is the viewport, and
 * `hidden` an element with no size. Or what was found in place of one element: `found` is how
 * many the selector names, none or several, and `unread` is a selector the page could not read. */
export type MeasuredOne =
  | {
      el: string;
      box: [left: number, top: number, width: number, height: number];
      over: [across: number, down: number];
      at: [across: number, down: number];
      scrolls: [across: boolean, down: boolean];
      page?: true;
      hidden?: true;
    }
  | { found: number }
  | { unread: true };

/** a picture's measures, in the order they were asked, and the viewport they were read in */
export interface Measured {
  view: [across: number, down: number];
  of: MeasuredOne[];
}

/** how a tab that did not press says which way: `none`, nothing was sent to the page, so another
 * tab may be asked; `refused`, the page said no before it did anything; `unknown`, the press was
 * sent and no answer came, so it may have landed */
export const PRESS_MISSES = ["none", "refused", "unknown"] as const;
export type PressMiss = (typeof PRESS_MISSES)[number];

/** why a point was not pressed, said by the page and by its tab in these words: the daemon tells
 * the agent to take a new picture where it reads either, and passes any other reason on */
export const PRESS_MOVED = "the page is not the view the point was read off";
export const PRESS_ELSEWHERE = "the page is at another address than the one in the picture";
/** Why a tab did not press: it holds no page of the agent's own for that worktree. Only a picture
 * puts one up, so a press never lands on a page the agent has not seen. */
export const PRESS_NO_PAGE = "this tab holds no page of the agent's own for that worktree";

const WORDS_TEXT = 40;
const WORDS_SELECTOR = 60;

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const pt = (v: unknown): string | null =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number") ? `${v[0]}, ${v[1]}` : null;

/** the modifiers held with a key, under the names a keyboard event gives them */
export type KeyMods = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
export const NO_MODS: KeyMods = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };

const KEY_NAMES: Readonly<Record<string, string>> = {
  enter: "Enter",
  return: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  space: " ",
  backspace: "Backspace",
  delete: "Delete",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
};
const MOD_NAMES: Readonly<Record<string, keyof KeyMods>> = {
  shift: "shiftKey",
  control: "ctrlKey",
  ctrl: "ctrlKey",
  alt: "altKey",
  option: "altKey",
  meta: "metaKey",
  cmd: "metaKey",
  command: "metaKey",
};
/** A key as the agent wrote it (`Enter`, `a`, `Shift+Tab`, `Control+k`), as the event's own `key`
 * and modifiers; or the sentence that refuses it. */
export function parseKey(written: string): { key: string; mods: KeyMods } | string {
  // the key itself may be a plus: `+`, `Shift++`
  const plus = written.endsWith("+");
  const head = plus ? written.slice(0, -1).replace(/\+$/, "") : written;
  const parts = head ? head.split("+") : [];
  const name = plus ? "+" : (parts.pop() ?? "");
  const mods = { ...NO_MODS };
  for (const p of parts) {
    const mod = MOD_NAMES[p.trim().toLowerCase()];
    if (!mod) return `${JSON.stringify(cut(p, 20))} is not a modifier: Shift, Control, Alt or Meta.`;
    mods[mod] = true;
  }
  const known = KEY_NAMES[name.trim().toLowerCase()];
  if (known) return { key: known, mods };
  // one character, counted as the person sees it
  if ([...name].length === 1) return { key: mods.shiftKey ? name.toUpperCase() : name, mods };
  // a name the event spec spells this way (F5, MediaPlayPause): passed through as written
  if (/^[A-Z][A-Za-z0-9]{1,24}$/.test(name)) return { key: name, mods };
  return `${JSON.stringify(cut(name, 20))} is not a key: use one character, or a name such as Enter, Escape, Tab or ArrowLeft.`;
}

/** the `code` a keyboard event carries for a key, where one follows from the key alone; empty for
 * a character whose place on the keyboard depends on the layout */
export function keyEventCode(key: string): string {
  if (key.length !== 1) return key;
  if (/[a-z]/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/\d/.test(key)) return `Digit${key}`;
  return key === " " ? "Space" : "";
}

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
      return `press ${where ?? "the page"}${how}`;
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
    case "drag": {
      const to = pt(a.to);
      return `drag ${on ?? at ?? "something"}${to ? ` to ${to}` : ""}`;
    }
    case "hover":
      return on ? `hover over ${on}` : at ? `hover at ${at}` : "hover over the page";
    default:
      return "press something on the page";
  }
}

/** the end of an answer's first line when the press landed at a point: written after everything
 * the page had a say in, and read only at the line's end, so nothing a page says of itself (an
 * element's text, an address) is taken for it */
const LANDED = /, (\d+) by (\d+) pixels, with the press at (\d+), (\d+)\.$/;

/** The first line of the answer to a press that landed and was drawn: what the page said it did,
 * the picture that follows, and where in that picture's pixels the press landed, when it landed
 * at a point. For a drag that is where it was let go. One line whatever the page said, since the
 * row reads the point back off its end (`pressedAt`). */
export function pressedLine(did: string, picture: { page: string; width: number; height: number }, at?: Pt): string {
  const said = did.replace(/\s+/g, " ").trim();
  return `${said} The picture is of your page at ${picture.page} after it${landedEnd(picture, at)}`;
}

/** The end of that line, for whoever writes the start of it in other words (a still of a
 * program's own screen names no page): the picture's size, and the point when there is one. */
export function landedEnd(picture: { width: number; height: number }, at?: Pt): string {
  const where = at ? `, with the press at ${at[0]}, ${at[1]}` : "";
  return `, ${picture.width} by ${picture.height} pixels${where}.`;
}

/** Where a press landed in the picture its answer came with, read off the line `pressedLine`
 * wrote: the share of the picture across and down, each from 0 up to 1, which is where a mark on
 * the picture goes at whatever size it is shown. Null for an answer that names no point. */
export function pressedAt(answer: string): Pt | null {
  const m = LANDED.exec(answer.split("\n", 1)[0]?.trimEnd() ?? "");
  if (!m) return null;
  const [width, height, x, y] = m.slice(1).map(Number) as [number, number, number, number];
  return x < width && y < height ? [x / width, y / height] : null;
}
