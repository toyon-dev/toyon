// The `press` tool: the agent acts on its own page of its worktree's preview (a click, typed
// text, a key, a scroll, a drag, a hover) and is told what was under the press, with a picture
// of the page after it. The page does the pressing, in a browser that has Toyon open
// (bridge/src/press.ts), so nothing here touches a page: the ask goes to the one tab that holds
// the agent's page, that tab's page presses, and the tool's result is what it answered.
//
// The agent's own page, and never the person's preview: they are using theirs, and a preview
// that moved or took a key under a hand is one nobody can use beside an agent. The `screenshot`
// tool is what puts that page up. A press never does: what an agent names in a press it read off
// the page it was last shown, so with no page up, or with the page somewhere else than it was,
// the press is refused and the agent is told to look first.
//
// It is the one tool of Toyon's that does to a page what a hand would, so it is gated where the
// others are not: refused in plan mode, refused in ask mode unless the person said yes to this
// very press on a card (the grant below, which holds whatever the agent or its settings do), and
// refused while the page is pointed at a backend other people share. In the other modes there is
// no card: the page already runs what the agent writes, with the same session, and the call's
// row says what was pressed, with the picture under it.
//
// A point is in the pixels of the last picture the agent was given of its page (views.ts), and
// is pressed only while the page is still the view the picture showed. The answer says where the
// press landed in the pixels of the picture that comes with it, in a line the call's row reads
// back to mark that picture (`pressedLine`). It ends with what the page threw since the press: a
// handler that fails a moment later leaves the picture as it was, and the agent has no other way
// to hear why.
//
// A preview command that gives a still of its own screen is a program behind a page (an
// emulator, a game), and has no page of the agent's: a second viewer of one program can take its
// screen from the person. A press there goes to the command's own input (input.ts), with or
// without a tab.

import { randomBytes } from "node:crypto";
import {
  type PermissionMode,
  PRESS_ACTS,
  PRESS_DRAG_MAX_MS,
  PRESS_DRAG_MS,
  PRESS_ELSEWHERE,
  PRESS_HOLD_MAX_MS,
  PRESS_KEY_MAX,
  PRESS_MOVED,
  PRESS_NO_PAGE,
  PRESS_SCROLL_MAX,
  PRESS_SELECTOR_MAX,
  PRESS_TEXT_MAX,
  PRESS_TOOL,
  type PressAct,
  type PressAsk,
  type PressMiss,
  type Pt,
  pressedLine,
  remoteOf,
  type Seen,
} from "@toyon/shared";
import type { McpTool, McpToolResult, ToolProvider } from "../agent/mcp.ts";
import type { Hub } from "../core/hub.ts";
import { type PageErrorService, thrown } from "./errors.ts";
import { type InputAt, pressScreen, type ScreenPressOptions } from "./input.ts";
import type { Drawn } from "./shot.ts";
import type { StillAt } from "./still.ts";
import type { TabPick } from "./tabs.ts";
import type { Views } from "./views.ts";

/** what the tool reads of a worktree: its mode, and any command its page points at a remote */
export interface PressStanding {
  mode: PermissionMode | undefined;
  /** the commands pointed at a remote: the name the settings give each, the remote's, its address */
  remotes: Array<{ name: string; remote: string; url: string }>;
}

export interface PressDeps {
  /** `pressAsk` is heard by whoever holds the tabs, which sends the ask to one and says which */
  hub: Pick<Hub, "emit">;
  /** the worktree as it stands, or null when it is not on the record */
  standing: (worktreeId: string) => PressStanding | null;
  /** whether the worktree's turn is still running: a press queued behind another is not made
   * for a turn the person has stopped */
  turning: (worktreeId: string) => boolean;
  /** the picture a tab sends after a press arrives the way an asked-for picture does */
  shots: { expect(ask: string, waitMs?: number): Promise<Drawn>; drop(ask: string): void };
  views: Views;
  /** what the agent's page threw, for the answer to say what it has thrown since the press */
  errors: Pick<PageErrorService, "now" | "since">;
  /** where the preview command takes input for its own program, and where its still is: null
   * when it declares no such path, `down` when it declares one and is not running */
  input: (worktreeId: string) => InputAt | Promise<InputAt>;
  still: (worktreeId: string) => StillAt | Promise<StillAt>;
  /** the post, the read and the wait of a press sent to the command; the real ones when absent */
  screen?: Pick<ScreenPressOptions, "post" | "readStill" | "sleep">;
  /** how long a tab has to say what became of a press */
  outcomeMs?: number;
  /** and how long the picture has to follow */
  pictureMs?: number;
}

/** A tab gives a press ten seconds to reach its turn and the page eight to answer; past this
 * nobody is going to say. */
const OUTCOME_MS = 22_000;
/** the page settles for up to four seconds and draws within ten, and the upload follows */
const PICTURE_MS = 30_000;
/** grants nobody used are not kept without end */
const GRANTS_MAX = 8;

const SHAPE =
  'press takes { do: "click" | "type" | "key" | "scroll" | "drag" | "hover", on?: string, at?: [x, y], text?: string, clear?: boolean, key?: string, hold?: number, by?: [dx, dy], to?: [x, y], over?: number, count?: 2, button?: "right" }.';
const NO_PAGE =
  "You have no page up, so nothing was pressed: a press is made on the page you were last shown. Take a picture with screenshot first.";
const NO_PAGE_AGAIN =
  "Your page has come down, so nothing was pressed, and what you typed or opened on it is gone. Take a picture with screenshot to load it again, then press.";
const PROGRAM = "This preview is a program behind a page, which has no page of yours";
const NO_INPUT = `${PROGRAM}, and its command declares no \`input\` path to take a press on its screen. Say what you would press.`;
const STALE =
  "Your page is not as it was in your last picture: it scrolled, changed size, reloaded or went to another page. Take a new picture and read the press off that.";
const TAKE_ONE =
  "A point is read off a picture of the part on screen of your page. Take one with screenshot, without full, width or height, or name the element with on.";
const TAKE_ONE_TO =
  "A drag ends at a point read off a picture of the part on screen of your page. Take one with screenshot, without full, width or height.";
const THEIRS =
  "Your last picture was of the person's own preview, where no press is made. Take a picture of your own page with screenshot, and read the point off that.";
const UNKNOWN =
  "The tab that holds your page did not answer, so the press may or may not have landed. Take a picture to see.";
const IN_PLAN = "This worktree is in plan mode, where nothing is changed. Say in the plan what you would press.";
const NOT_ASKED =
  "This worktree is in ask mode, and nobody was asked about this press. It needs the person's yes on a card.";
const STOPPED = "The turn this press was part of was stopped before its turn came, so nothing was pressed.";

const refused = (text: string): McpToolResult => ({ text, isError: true });
/** a sentence of the page's, which starts small, as the start of the tool's own */
const sentence = (s: string) => {
  const t = s.trim().replace(/[.\s]+$/, "");
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}.`;
};

type Outcome =
  { kind: "nobody" } | { kind: "done"; did: string; at?: Pt; page: string } | { kind: PressMiss; reason: string };

interface Pending {
  tab: object;
  settle: (outcome: Outcome) => void;
}

export class PressTool implements ToolProvider {
  private pending = new Map<string, Pending>();
  /** the presses of each worktree, one behind the other */
  private queue = new Map<string, Promise<unknown>>();
  /** the presses a person said yes to in ask mode and no call has used yet, by worktree: each
   * the act, and the page the agent's own was on when they said it */
  private grants = new Map<string, string[]>();

  constructor(private d: PressDeps) {}

  tool(): McpTool {
    return {
      name: PRESS_TOOL,
      description:
        "Press something on your own page of this worktree's preview: click, type, press a key, scroll, drag or hover, and get a picture of the page after it. Your page is the one screenshot draws: take a picture first, since a press is made on the page you were last shown and is refused when you have none up. The person's own preview is never pressed. What a press does is real: a form it submits is submitted, and cookies and local storage are shared with the person's preview, so signing out on your page signs them out. Name the target with `on`, a CSS selector that matches one element, or with `at`, a point read off your last picture of your page, in that picture's pixels. A press is refused when your page has scrolled, changed size, reloaded or gone to another page since that picture; take a new one. The answer says what was under the press, and where it landed in the picture that comes with it. The browser treats a press as script, so nothing follows that needs a person's own press: a file chooser, a new tab, fullscreen, pointer lock. A native select is chosen with type, and a drag is pointer and mouse events: it selects no text and moves nothing the browser itself drags. A preview whose command gives a still of its own screen (an emulator, a game) has no page of yours: the press goes to that program, a point read off its still is one finger on its screen, `on`, `clear`, hover and the right button do not apply, and the answer is the still after it.",
      inputSchema: {
        type: "object",
        properties: {
          do: {
            type: "string",
            enum: [...PRESS_ACTS],
            description:
              "click: press the target. type: put `text` into the target, or where the keyboard is when none is named. key: press `key` where the keyboard is. scroll: scroll the target, or the page, `by` an amount. drag: press on the target, carry the pointer `to` a point and let go there. hover: move the pointer onto the target and leave it there. In the Mac app the pointer is real and CSS :hover holds under it; in a browser tab the hover events are sent, which opens a menu a script opens and not one a stylesheet opens, and the answer says which it was.",
          },
          on: {
            type: "string",
            description:
              "The target as a CSS selector that matches exactly one element. An element off screen is scrolled to first.",
          },
          at: {
            type: "array",
            items: { type: "number" },
            minItems: 2,
            maxItems: 2,
            description: "The target as a point [x, y] in the pixels of the last picture you were given of your page.",
          },
          text: {
            type: "string",
            description: `For type: the text, ${PRESS_TEXT_MAX} characters at most. It goes in at the end of the field. On a select it is the option's label; on a date, time, colour or range field it is the value in that field's own format (2026-12-14, 14:30, #ff8800, 70).`,
          },
          clear: { type: "boolean", description: "For type: empty the field first." },
          key: {
            type: "string",
            description:
              "For key: one key, with modifiers joined by +: Enter, Escape, Tab, Backspace, ArrowLeft, a, Shift+Tab, Control+k. Enter, Space, Tab, Escape and Backspace also do what the browser would; any other key reaches only the page's own handlers.",
          },
          hold: {
            type: "integer",
            minimum: 0,
            maximum: PRESS_HOLD_MAX_MS,
            description: "For key: how long it is held before it is let go, in milliseconds. A game reads a held key.",
          },
          by: {
            type: "array",
            items: { type: "number" },
            minItems: 2,
            maxItems: 2,
            description: "For scroll: how far, as [right, down] in CSS pixels; negative for left and up.",
          },
          to: {
            type: "array",
            items: { type: "number" },
            minItems: 2,
            maxItems: 2,
            description:
              "For drag: where the pointer is let go, as a point [x, y] in the pixels of the last picture you were given of your page. The page must be as it was in that picture, as for `at`.",
          },
          over: {
            type: "integer",
            minimum: 0,
            maximum: PRESS_DRAG_MAX_MS,
            description: `For drag: how long it takes from the press to the letting go, in milliseconds. ${PRESS_DRAG_MS} when left out.`,
          },
          count: { type: "integer", enum: [2], description: "For click: 2 for a double click." },
          button: {
            type: "string",
            enum: ["right"],
            description: "For click: the right button, for a page's own menu.",
          },
        },
        required: ["do"],
        additionalProperties: false,
      },
    };
  }

  call(worktreeId: string, args: unknown): Promise<McpToolResult> | McpToolResult {
    const act = parse(args);
    if (typeof act === "string") return refused(act);
    const wt = this.d.standing(worktreeId);
    if (!wt) return refused("unknown worktree");
    if (wt.mode === "plan") return refused(IN_PLAN);
    const far = wt.remotes[0];
    if (far) {
      return refused(
        `The page here points ${far.name} at ${far.remote} (${far.url}), a backend other people share, so a press there is the person's to make. Say what you would press.`,
      );
    }
    if (wt.mode === "ask" && !this.spend(worktreeId, act)) return refused(NOT_ASKED);
    const run = (this.queue.get(worktreeId) ?? Promise.resolve()).then(() => this.press(worktreeId, act));
    const tail = run.catch(() => {});
    this.queue.set(worktreeId, tail);
    void tail.then(() => {
      if (this.queue.get(worktreeId) === tail) this.queue.delete(worktreeId);
    });
    return run;
  }

  /** The person said yes, on a card, to a press with this input. It is good for one call with
   * the same act, which is the call the card was in front of, and only while the agent's page is
   * where the card said it was: a yes to a button on one page is no yes to it on another. */
  grant(worktreeId: string, input: unknown): void {
    const act = parse(input);
    if (typeof act === "string") return;
    const held = this.grants.get(worktreeId) ?? [];
    held.push(this.granted(worktreeId, act));
    this.grants.set(worktreeId, held.slice(-GRANTS_MAX));
  }

  private granted(worktreeId: string, act: PressAct): string {
    return JSON.stringify([act, this.d.views.path(worktreeId) ?? null]);
  }

  private spend(worktreeId: string, act: PressAct): boolean {
    const held = this.grants.get(worktreeId);
    const at = held?.indexOf(this.granted(worktreeId, act)) ?? -1;
    if (!held || at < 0) return false;
    held.splice(at, 1);
    return true;
  }

  private async press(worktreeId: string, act: PressAct): Promise<McpToolResult> {
    if (!this.d.turning(worktreeId)) return refused(STOPPED);
    const { views } = this.d;
    // a program behind a page takes the press itself: there is no page of the agent's to press on
    const still = await this.d.still(worktreeId);
    if (still !== null) return (await this.toScreen(worktreeId, act, still, PROGRAM)) ?? refused(NO_INPUT);
    const home = views.home(worktreeId);
    const page = views.path(worktreeId);
    if (!home || page === undefined) return refused(views.had(worktreeId) ? NO_PAGE_AGAIN : NO_PAGE);
    const view = views.of(worktreeId);
    const from = this.d.errors.now();
    const at = "at" in act ? act.at : undefined;
    const to = act.do === "drag" ? act.to : undefined;
    // a drag is held to the picture whatever names its start: its end is a point
    const pointed = at !== undefined || to !== undefined;
    let sent: PressAct = act;
    if (pointed) {
      if (!view) return refused(views.wasTheirs(worktreeId) ? THEIRS : at ? TAKE_ONE : TAKE_ONE_TO);
      for (const [x, y] of [at, to].filter((p) => p !== undefined)) {
        if (x < 0 || y < 0 || x >= view.width || y >= view.height) {
          const which = to && at ? `${x}, ${y}` : "That point";
          return refused(`${which} is outside your last picture, which is ${view.width} by ${view.height} pixels.`);
        }
      }
      // the picture's pixels to the page's: the picture is `seen[0]` CSS pixels across
      const k = view.seen[0] / view.width;
      const scaled = ([x, y]: Pt): Pt => [Math.round(x * k * 10) / 10, Math.round(y * k * 10) / 10];
      sent = { ...act, ...(at ? { at: scaled(at) } : {}), ...(to ? { to: scaled(to) } : {}) } as PressAct;
    }
    const ask: PressAsk = {
      ask: randomBytes(9).toString("base64url"),
      act: sent,
      page,
      ...(pointed && view ? { seen: view.seen } : {}),
    };
    // waited for from before the ask goes out: the picture is the tab's to send, unasked
    const picture = this.d.shots.expect(ask.ask, (this.d.outcomeMs ?? OUTCOME_MS) + (this.d.pictureMs ?? PICTURE_MS));
    // the one tab that holds the page: a press is made there or nowhere
    const outcome = await this.ask(worktreeId, ask, { tried: new Set(), only: home });
    if ("did" in outcome) return this.told(worktreeId, home, outcome, await picture, from);
    this.d.shots.drop(ask.ask);
    if (outcome.kind === "refused") return refused(sentence(outcome.reason));
    if (outcome.kind === "unknown") {
      // whatever the page is now, it is not known to be what the last picture showed
      views.note(worktreeId, null);
      return refused(UNKNOWN);
    }
    // the tab is gone, or says it holds no page of the agent's: either way there is none to press
    if (outcome.kind === "nobody" || outcome.reason === PRESS_NO_PAGE) {
      views.lost(worktreeId);
      return refused(NO_PAGE_AGAIN);
    }
    // the page moved on under the picture: what the agent read off it is out of date
    if (outcome.reason === PRESS_MOVED || outcome.reason === PRESS_ELSEWHERE) {
      views.note(worktreeId, null);
      return refused(STALE);
    }
    return refused(`Nothing was pressed: ${sentence(outcome.reason)}`);
  }

  /** The press, sent to the preview command's own program; null when the command takes none.
   * `from` is where its still is read, and `lead` says why no page took the press. The still
   * after it is the agent's picture from here on, and a press that went out and brought none back
   * leaves no picture to read a point off. */
  private async toScreen(
    worktreeId: string,
    act: PressAct,
    from: StillAt,
    lead: string,
  ): Promise<McpToolResult | null> {
    const input = await this.d.input(worktreeId);
    if (input === null) return null;
    const seen = this.d.views.still(worktreeId) ?? null;
    const { result, sent, still } = await pressScreen(input, from, act, seen, {
      ...this.d.screen,
      lead,
    });
    if (still) this.d.views.noteStill(worktreeId, { width: still.width, height: still.height });
    else if (sent) this.d.views.note(worktreeId, null);
    return result;
  }

  /** The answer for a press that landed: what the page said, the picture after it, and what the
   * page has thrown since `from`, when the press began. A press that reloaded the page or left it
   * wiped what the old page threw, so that is what the new one threw since it loaded. Read once
   * the picture is in: the page settles before it draws, and a throw reaches here on a socket the
   * moment it happens, so what the press set off has been heard by then. Where the page is now
   * is what the next press is held to: the picture's word for it, since a press that follows a
   * link is told before the page has left. */
  private told(
    worktreeId: string,
    home: object,
    done: Extract<Outcome, { kind: "done" }>,
    drawn: Drawn,
    from: number,
  ): McpToolResult {
    const { views } = this.d;
    const did = sentence(done.did);
    const threw = thrown("Your page has thrown since the press", this.d.errors.since(worktreeId, from, true));
    if ("failed" in drawn) {
      views.settle(worktreeId, home, done.page);
      views.note(worktreeId, null);
      return { text: `${did} No picture came after it: ${drawn.failed} Call screenshot to see the page.${threw}` };
    }
    const { taken } = drawn;
    views.settle(worktreeId, home, taken.page);
    views.note(
      worktreeId,
      taken.seen ? { width: taken.width, height: taken.height, seen: taken.seen, page: taken.page, tab: home } : null,
    );
    // each on lines of its own: the row reads the point off the end of the first
    const left = taken.leftOut.length ? `\nNot in the picture: ${taken.leftOut.join(", ")}.` : "";
    return {
      text: `${pressedLine(did, taken, landed(done.at, taken))}${left}${threw}`,
      images: [{ data: drawn.bytes.toString("base64"), mimeType: drawn.mimeType }],
    };
  }

  /** one tab asked, and what became of the press there; `nobody` when no tab is left to ask */
  private ask(worktreeId: string, ask: PressAsk, pick: TabPick): Promise<Outcome> {
    return new Promise<Outcome>((resolve) => {
      let tab: object | null = null;
      this.d.hub.emit("pressAsk", worktreeId, ask, pick, (to) => {
        tab = to;
      });
      if (!tab) return resolve({ kind: "nobody" });
      const late = setTimeout(
        () => this.pending.get(ask.ask)?.settle({ kind: "unknown", reason: UNKNOWN }),
        this.d.outcomeMs ?? OUTCOME_MS,
      );
      this.pending.set(ask.ask, {
        tab,
        settle: (outcome) => {
          clearTimeout(late);
          this.pending.delete(ask.ask);
          resolve(outcome);
        },
      });
    });
  }

  /** the tab that was asked says its page pressed, and what the page said of it */
  done(ask: string, tab: object, said: { did: string; at?: Pt; page: string }): void {
    const waiting = this.pending.get(ask);
    if (waiting?.tab === tab) waiting.settle({ kind: "done", ...said });
  }

  /** the tab that was asked did not press, or cannot say that it did */
  failed(ask: string, tab: object, why: PressMiss, reason: string): void {
    const waiting = this.pending.get(ask);
    if (waiting?.tab === tab) waiting.settle({ kind: why, reason });
  }

  /** a tab's socket closed: a press it was asked for and has not answered may have landed */
  gone(tab: object): void {
    for (const waiting of [...this.pending.values()]) {
      if (waiting.tab === tab) waiting.settle({ kind: "unknown", reason: UNKNOWN });
    }
  }
}

/** Where a press landed, from the page's pixels to those of the picture taken after it, which is
 * `seen[0]` of the page's across. None for a picture that does not say what view it is of, and
 * none for a point the picture does not hold: the page changed size under the press. A point on
 * the view's last pixel can round to the picture's edge, and is held inside it. */
function landed(at: Pt | undefined, taken: { width: number; height: number; seen?: Seen }): Pt | undefined {
  if (!at || !taken.seen) return undefined;
  const k = taken.width / taken.seen[0];
  const [x, y] = [Math.round(at[0] * k), Math.round(at[1] * k)];
  if (x < 0 || y < 0 || x > taken.width || y > taken.height) return undefined;
  return [Math.min(x, taken.width - 1), Math.min(y, taken.height - 1)];
}

/** the commands of a worktree that its page points at a remote, as the tool names them */
export function pointedAt(
  pointed: Readonly<Record<string, string>>,
  sources: Readonly<Record<string, { at?: Parameters<typeof remoteOf>[0] } | undefined>> | undefined,
): PressStanding["remotes"] {
  return Object.entries(pointed).map(([name, url]) => ({
    name,
    remote: remoteOf(sources?.[name]?.at) ?? "a remote",
    url,
  }));
}

const point = (v: unknown): Pt | null =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n))
    ? [v[0] as number, v[1] as number]
    : null;

/** The act that was asked for, with nothing in it the act does not take, so the same press reads
 * the same whoever wrote it down; or the words that refuse it. */
export function parse(args: unknown): PressAct | string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return SHAPE;
  const a = args as Record<string, unknown>;
  if (typeof a.do !== "string" || !(PRESS_ACTS as readonly string[]).includes(a.do)) return SHAPE;
  if (a.on !== undefined && (typeof a.on !== "string" || !a.on.trim())) return SHAPE;
  if (typeof a.on === "string" && a.on.length > PRESS_SELECTOR_MAX) {
    return `on is a selector of at most ${PRESS_SELECTOR_MAX} characters.`;
  }
  const at = a.at === undefined ? undefined : point(a.at);
  if (at === null) return "at is a point, [x, y], in the pixels of your last picture.";
  if (a.on !== undefined && at !== undefined) return "Name the target one way: on, or at.";
  const target = { ...(typeof a.on === "string" ? { on: a.on.trim() } : {}), ...(at ? { at } : {}) };
  const aimed = a.on !== undefined || at !== undefined;
  switch (a.do) {
    case "click": {
      if (!aimed) return "A click needs a target: on, a selector, or at, a point in your last picture.";
      if (a.count !== undefined && a.count !== 2) return "count is 2, for a double click, or left out.";
      if (a.button !== undefined && a.button !== "right") return 'button is "right", or left out.';
      if (a.count === 2 && a.button === "right")
        return "A click is double or with the right button. Leave one of the two out.";
      return {
        do: "click",
        ...target,
        ...(a.count === 2 ? { count: 2 } : {}),
        ...(a.button ? { button: "right" } : {}),
      };
    }
    case "type": {
      if (typeof a.text !== "string") return "type needs text.";
      if (a.clear !== undefined && typeof a.clear !== "boolean") return SHAPE;
      if (!a.text && !a.clear) return "type needs text, or clear to empty the field.";
      if (a.text.length > PRESS_TEXT_MAX) return `text is at most ${PRESS_TEXT_MAX} characters in one call.`;
      return { do: "type", ...target, text: a.text, ...(a.clear ? { clear: true } : {}) };
    }
    case "key": {
      if (typeof a.key !== "string" || !a.key) return "key needs a key: Enter, Escape, a, Shift+Tab.";
      if (a.key.length > PRESS_KEY_MAX) return "key is one key, with its modifiers joined by +.";
      if (aimed) return "A key goes where the keyboard is. Press the element first to give it the keyboard.";
      const hold = a.hold;
      if (
        hold !== undefined &&
        (typeof hold !== "number" || !Number.isInteger(hold) || hold < 0 || hold > PRESS_HOLD_MAX_MS)
      ) {
        return `hold is how long the key is held, in milliseconds, up to ${PRESS_HOLD_MAX_MS}.`;
      }
      return { do: "key", key: a.key, ...(hold ? { hold } : {}) };
    }
    case "drag": {
      if (!aimed) return "A drag needs where it starts: on, a selector, or at, a point in your last picture.";
      const to = point(a.to);
      if (!to) return "drag needs to: the point [x, y] in your last picture where it is let go.";
      const over = a.over;
      if (
        over !== undefined &&
        (typeof over !== "number" || !Number.isInteger(over) || over < 0 || over > PRESS_DRAG_MAX_MS)
      ) {
        return `over is how long the drag takes, in milliseconds, up to ${PRESS_DRAG_MAX_MS}.`;
      }
      return { do: "drag", ...target, to, ...(over !== undefined ? { over } : {}) };
    }
    case "hover": {
      if (!aimed) return "A hover needs a target: on, a selector, or at, a point in your last picture.";
      return { do: "hover", ...target };
    }
    default: {
      const by = point(a.by);
      if (!by || (by[0] === 0 && by[1] === 0)) return "scroll needs by: [right, down] in CSS pixels, such as [0, 400].";
      if (Math.abs(by[0]) > PRESS_SCROLL_MAX || Math.abs(by[1]) > PRESS_SCROLL_MAX) {
        return `by is at most ${PRESS_SCROLL_MAX} pixels either way in one call.`;
      }
      return { do: "scroll", ...target, by };
    }
  }
}
