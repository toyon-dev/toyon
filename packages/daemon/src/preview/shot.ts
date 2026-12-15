// The `screenshot` tool: the agent asks for a picture of its worktree's preview. The picture is
// the page's own (bridge/src/shot.ts), drawn in a browser that has Toyon open, so nothing here
// renders anything: a tab draws, uploads the picture the way a chip's image is uploaded and names
// the upload, and the tool's result carries the bytes.
//
// Of the agent's own page by default: a second page on the preview, which one tab keeps where
// nobody sees it (the shell's agentPage.ts). This tool is what puts that page up and what sends
// it to another page, and `press` acts on it. The person's own preview is never moved, made
// another size, measured or pressed for an agent: they are using it. So the ask goes to one tab at a time,
// the one that holds the page first, and to the next only when the last said it did nothing: a
// second tab asked beside the first would put up a second page.
//
// Of the person's own preview when the agent asks for `theirs`: the page as they have it, with
// what they typed and opened, for when what matters is on their screen. That ask goes to the
// tabs showing the row, one of which draws, and with none of those drawing to every other tab,
// which holds the page unseen behind what it shows and draws it there. Nothing in that picture
// can be pressed.
//
// A preview command that gives a still of its own screen (still.ts) is a program behind a page:
// an emulator, a game. A second page on it would be a second viewer of one program, and where a
// program has one screen to give that takes it from the person. So such a preview gets no page
// of the agent's: the agent's look is the command's still, with or without a tab.
//
// With no tab open there is no page to draw, and the tool says so. No card: a picture changes
// nothing the person has in front of them. The call's row in the chat is where the person sees
// that one was taken, with the picture under it. A picture comes with what the page in it has
// thrown since it last loaded: a page that looks right, or blank, does not show that it threw.

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  MEASURE_MAX,
  type Measured,
  PRESS_SELECTOR_MAX,
  PREVIEW_PATH,
  PREVIEW_PATH_MAX,
  type PressMiss,
  type Seen,
  SHOT_TOOL,
  type ShotAsk,
} from "@toyon/shared";
import type { McpTool, McpToolResult, ToolProvider } from "../agent/mcp.ts";
import type { UploadStore } from "../agent/uploads.ts";
import type { Hub, ShotAudience } from "../core/hub.ts";
import { log } from "../core/log.ts";
import { type PageErrorService, thrown } from "./errors.ts";
import { NO_TAB } from "./input.ts";
import { measuredLines } from "./measured.ts";
import { readStill, type StillAt } from "./still.ts";
import type { TabPick } from "./tabs.ts";
import type { Views } from "./views.ts";

export interface ShotDeps {
  /** `shotAsk` and `pageShotAsk` are heard by whoever holds the tabs, which sends the ask and
   * says who took it */
  hub: Pick<Hub, "emit">;
  /** whether the worktree is on the record */
  known: (worktreeId: string) => boolean;
  uploads: Pick<UploadStore, "path" | "imageType" | "hold" | "release">;
  /** where the preview command's own still is: null when it declares none, `down` when it
   * declares one and is not running */
  still: (worktreeId: string) => StillAt | Promise<StillAt>;
  /** what the pages threw, for the answer to say what it holds of the page in the picture */
  errors: Pick<PageErrorService, "recent">;
  /** what the agent has of the preview: the tab that holds its page, and its last picture */
  views: Views;
  /** Bring the worktree's commands up when they are asleep, and wait for the preview to answer:
   * null once it does or when there was nothing to bring up, else why it did not come up. An
   * agent at work on a row nobody is looking at has nothing else that would. Absent, nothing is
   * woken. */
  wake?: (worktreeId: string) => Promise<string | null>;
  /** the fetch of a still; the real one when absent */
  readStill?: typeof readStill;
  /** how long the tabs have to answer */
  waitMs?: number;
}

/** what a tab answered with: where its picture is, and what it says about it */
export interface ShotTaken {
  ask: string;
  upload: string;
  page: string;
  /** the picture is of the agent's own page, and not of the person's preview */
  agent: boolean;
  /** the tab put that page up for this ask: it is a page nobody has done anything on */
  opened?: true;
  width: number;
  height: number;
  /** how wide the page was laid out, in CSS pixels */
  across?: number;
  leftOut: string[];
  /** the view it showed, when it is of the part on screen of the agent's own page */
  seen?: Seen;
  /** what the page read of the elements a `measure` named */
  measured?: Measured;
}

/** A tab draws within ten seconds or gives up, after up to eight waiting on a page it had to put
 * up or send somewhere and four on that page settling, and the upload follows; past this nobody
 * is going to answer. */
const WAIT_MS = 30_000;
/** the sizes a picture can be asked at on either axis, in CSS pixels: a small phone to a wide
 * desk. A dense screen draws the top of that over what an image is sent at, and the tab scales
 * the picture down to fit. */
const WIDTH_MIN = 320;
const WIDTH_MAX = 1920;
const HEIGHT_MIN = 320;
const HEIGHT_MAX = 1920;

const SHAPE =
  "screenshot takes { full?: boolean, path?: string, width?: number, height?: number, measure?: string[], theirs?: boolean }.";
const MEASURE_SHAPE = 'measure is one to four CSS selectors, each naming one element: ["#save", ".sidebar"].';
const MEASURE_FULL = "measure reads where elements stand in the part on screen. Leave `full` out to measure.";
const NOT_OPEN = `${NO_TAB}, so there is no page to draw: a page is drawn in a browser that has Toyon open. Go on without it, and say so if the look mattered.`;
const NO_ANSWER = "The Toyon tab that was asked did not answer in time, so there is no picture.";
const THEIRS_ONLY =
  "The person's own preview is drawn as it stands: it is not sent to a page, made another size or measured for a picture. Leave `theirs` out to do any of those on your own page.";
const OPENED =
  " It was loaded new for this picture, so it has nothing the person typed, opened or scrolled to. For what is on their screen, ask with `theirs`.";
const OPENED_AGAIN =
  " Your page had come down and was loaded new, so what you typed or opened on it before is gone, and it has nothing of the person's either.";

const refused = (text: string): McpToolResult => ({ text, isError: true });

/** a picture a tab drew, with the socket of that tab as an identity; or why none came, and
 * whether the tab that said so did anything to a page (`PressMiss`) */
export type Drawn =
  { bytes: Buffer; mimeType: string; taken: ShotTaken; tab?: object } | { failed: string; why?: PressMiss };

interface Pending {
  /** the tabs still to answer; the ask fails once every one of them has said it drew nothing */
  left: number;
  /** the one tab it was asked of, when it was asked of one */
  tab?: object;
  late: ReturnType<typeof setTimeout>;
  settle: (drawn: Drawn) => void;
}

interface Asked {
  full?: boolean;
  path?: string;
  width?: number;
  height?: number;
  measure?: string[];
  theirs?: true;
}

export class ShotTool implements ToolProvider {
  private pending = new Map<string, Pending>();

  constructor(private d: ShotDeps) {}

  /** Nothing here says what is open right now: an agent lists its tools once, when its session
   * starts, and reads these words for as long as the session lasts. */
  tool(_worktreeId: string): McpTool {
    return {
      name: SHOT_TOOL,
      description:
        "Take a picture of this worktree's preview, for when seeing the page would settle something. You have a page of your own there, which the person does not see. It is loaded new the first time you ask, so it has nothing they typed, opened or scrolled to, and it comes down a while after you stop. `press` acts on that page. Cookies and local storage are shared with the person's preview: signing out on your page signs them out. It needs Toyon open in a browser tab. A preview whose command gives a still of its own screen (an emulator, a game) has no page of yours: the picture is that still. What a page cannot draw of itself comes out blank (a WebGL canvas, a frame from another site), and the answer names what it knows it left out.",
      inputSchema: {
        type: "object",
        properties: {
          full: {
            type: "boolean",
            description:
              "The whole document from top to bottom, instead of the part on screen. A long page comes back small; leave it out to read detail. No point can be read off it for a press.",
          },
          path: {
            type: "string",
            description:
              "Load this page on your own page first, as a path on the preview: /settings, /orders?tab=open. It always loads, the page you are on too, so what you typed there is lost: use it to go somewhere, or to load a page again after a change the page did not pick up. Leave it out to draw your page as you left it. The picture is taken once the page has stopped changing for half a second, so a page that takes longer than that to bring its data is drawn without it.",
          },
          width: {
            type: "integer",
            minimum: WIDTH_MIN,
            maximum: WIDTH_MAX,
            description:
              "Draw your page as it lays itself out on a screen this many CSS pixels wide: 390 for a phone, 768 for a tablet, 1280 for a desk. For this picture only: afterwards your page is the width it was, a press is made at that width, and no point can be read off this picture.",
          },
          height: {
            type: "integer",
            minimum: HEIGHT_MIN,
            maximum: HEIGHT_MAX,
            description:
              "Draw your page as it lays itself out in a window this many CSS pixels tall: 667 for a phone, 800 for a laptop. For this picture only, as `width` is: afterwards your page is the height it was, a press is made at that height, and no point can be read off this picture. A page scrolled near its foot can be left scrolled somewhere else. Past the room your page has in Toyon's window the page is still laid out and drawn, but nothing there is on screen to the page, so content that loads only when it comes into view can be missing.",
          },
          measure: {
            type: "array",
            items: { type: "string", maxLength: PRESS_SELECTOR_MAX },
            minItems: 1,
            maxItems: MEASURE_MAX,
            description:
              "Up to four CSS selectors, each matching exactly one element of your page. The answer gives each one's place and size, how far its content runs past its box and whether it scrolls: for when a number settles it and a picture cannot be read that finely. The numbers are CSS pixels of the page from the top left of the part on screen, not pixels of the picture; to press a measured element, name it with `on`. Nothing on the page is changed. With `width` or `height` the page is measured laid out at that size. Not with `full` or `theirs`.",
          },
          theirs: {
            type: "boolean",
            description:
              "Draw the person's own preview as it stands, not your page: for what is on their screen now, such as something they opened or typed, or something they say looks wrong. Nothing in that picture can be pressed, and it takes no `path`, `width`, `height` or `measure`: their preview is never moved or resized for a picture, and only your own page is measured.",
          },
        },
        additionalProperties: false,
      },
    };
  }

  async call(worktreeId: string, args: unknown): Promise<McpToolResult> {
    const asked = parse(args);
    if (typeof asked === "string") return refused(asked);
    if (!this.d.known(worktreeId)) return refused("unknown worktree");
    const asleep = await this.d.wake?.(worktreeId);
    if (asleep) return refused(asleep);
    if (asked.theirs) return this.theirs(worktreeId, asked);
    // a program behind a page: its own still is the agent's look, whatever tabs are open
    if ((await this.d.still(worktreeId)) !== null) return this.orStill(worktreeId, asked, null, true);
    return this.own(worktreeId, asked);
  }

  /** The agent's own page: one tab at a time, the one that holds it first. A tab that did
   * nothing leaves the next free to be asked; one that has the page, or may have, ends it. */
  private async own(worktreeId: string, asked: Asked): Promise<McpToolResult> {
    const { views } = this.d;
    const pick: TabPick = { tried: new Set(), home: views.home(worktreeId) };
    const at = asked.path === undefined ? views.path(worktreeId) : undefined;
    // what the last tab that did nothing said
    let none: string | null = null;
    for (;;) {
      const ask: ShotAsk = {
        ask: randomBytes(9).toString("base64url"),
        ...(asked.full ? { full: true } : {}),
        ...(asked.path === undefined ? {} : { path: asked.path }),
        ...(asked.width === undefined ? {} : { width: asked.width }),
        ...(asked.height === undefined ? {} : { height: asked.height }),
        ...(asked.measure === undefined ? {} : { measure: asked.measure }),
        ...(at === undefined ? {} : { at }),
      };
      const drawn = await this.askOne(worktreeId, ask, pick);
      if (drawn === null) break;
      if ("failed" in drawn) {
        if (drawn.why === undefined || drawn.why === "none") {
          none = drawn.failed;
          continue;
        }
        // that tab has the page, as far as anyone knows, and drew nothing of it: whatever the
        // agent last saw of it is no longer known to be so
        if (drawn.why === "unknown") views.lost(worktreeId);
        else views.note(worktreeId, null);
        return refused(drawn.failed);
      }
      const { taken, tab } = drawn;
      const again = views.had(worktreeId);
      if (tab) views.settle(worktreeId, tab, taken.page);
      views.note(
        worktreeId,
        taken.seen && tab
          ? { width: taken.width, height: taken.height, seen: taken.seen, page: taken.page, tab }
          : null,
      );
      const opened = taken.opened ? (again ? OPENED_AGAIN : OPENED) : "";
      const sized =
        asked.width && asked.height ? "size is" : asked.width ? "width is" : asked.height ? "height is" : "";
      const once = sized ? ` That ${sized} for this picture only.` : "";
      // ahead of the throws, which end the answer as a list of their own
      const read = measuredLines(asked.measure, taken.measured);
      const threw = thrown("Your page has thrown since it last loaded", this.d.errors.recent(worktreeId, true));
      return {
        text: `${part(asked)} of your page at ${taken.page}, ${size(taken, asked.height)}.${once}${opened}${leftOut(taken)}${read}${threw}`,
        images: [{ data: drawn.bytes.toString("base64"), mimeType: drawn.mimeType }],
      };
    }
    return refused(none ?? NOT_OPEN);
  }

  /** The person's own preview: the tabs showing the row, then every other, and the first picture
   * any of them drew. With none, the command's own still when it gives one. */
  private async theirs(worktreeId: string, asked: Asked): Promise<McpToolResult> {
    // what the tabs said, once any was asked
    let said: string | null = null;
    for (const to of ["showing", "others"] as const) {
      const drawn = await this.askAll(worktreeId, { theirs: true, ...(asked.full ? { full: true } : {}) }, to);
      if (drawn === null) continue;
      if ("failed" in drawn) {
        said = drawn.failed;
        continue;
      }
      const { taken } = drawn;
      this.d.views.noteTheirs(worktreeId);
      const threw = thrown("The person's preview has thrown since it last loaded", this.d.errors.recent(worktreeId));
      return {
        text: `${part(asked)} of the person's own preview at ${taken.page}, ${size(taken)}. It is their page as it stands: nothing in this picture can be pressed, and a press is made on your own page.${leftOut(taken)}${threw}`,
        images: [{ data: drawn.bytes.toString("base64"), mimeType: drawn.mimeType }],
      };
    }
    return this.orStill(worktreeId, asked, said, false);
  }

  /** the ask to one tab, picked as `pick` says, and what it drew; null when no tab is left */
  private askOne(worktreeId: string, ask: ShotAsk, pick: TabPick): Promise<Drawn | null> {
    return new Promise<Drawn | null>((resolve) => {
      let tab: object | null = null;
      this.d.hub.emit("pageShotAsk", worktreeId, ask, pick, (to) => {
        tab = to;
      });
      if (!tab) return resolve(null);
      this.wait(ask.ask, { left: 1, tab }, resolve);
    });
  }

  /** One round of the person's preview: the ask to one audience, and the first picture any of
   * it drew, or why the last of it drew none. Null when that audience is nobody. */
  private askAll(worktreeId: string, asked: Omit<ShotAsk, "ask">, to: ShotAudience): Promise<Drawn | null> {
    const ask: ShotAsk = { ask: randomBytes(9).toString("base64url"), ...asked };
    return new Promise<Drawn | null>((resolve) => {
      // counted below, once the ask is out: no answer can come before the send returns
      const waiting = this.wait(ask.ask, { left: 0 }, resolve);
      this.d.hub.emit("shotAsk", worktreeId, ask, to, (tabs) => {
        waiting.left += tabs;
      });
      if (waiting.left > 0) return;
      this.pending.delete(ask.ask);
      clearTimeout(waiting.late);
      resolve(null);
    });
  }

  private wait(
    ask: string,
    of: { left: number; tab?: object },
    resolve: (d: Drawn) => void,
    waitMs: number = this.d.waitMs ?? WAIT_MS,
  ): Pending {
    const late = setTimeout(() => this.pending.get(ask)?.settle({ failed: NO_ANSWER, why: "unknown" }), waitMs);
    const waiting: Pending = {
      ...of,
      late,
      settle: (d) => {
        clearTimeout(late);
        this.pending.delete(ask);
        resolve(d);
      },
    };
    this.pending.set(ask, waiting);
    return waiting;
  }

  /** The picture is the command's own still: for a program behind a page (`program`), whose
   * agent has no page of its own, or because no tab drew the person's preview. `tabs` is what
   * the tabs said then, or null when there was none to ask. A still is the program's screen and
   * not the page, so the answer says so, and says what of the ask it could not honour: there is
   * no page to send somewhere, lay out at a size, measure or draw to its foot. */
  private async orStill(
    worktreeId: string,
    asked: Asked,
    tabs: string | null,
    program: boolean,
  ): Promise<McpToolResult> {
    const src = await this.d.still(worktreeId);
    if (src === null) return refused(tabs ?? NOT_OPEN);
    const lead = program ? "This preview is a program behind a page." : (tabs ?? `${NO_TAB}.`);
    if (src === "down") {
      return refused(`${lead} Its preview command gives a still of its own screen, and is not running to give one.`);
    }
    const still = await (this.d.readStill ?? readStill)(src);
    if ("failed" in still) {
      return refused(`${lead} The command's own still did not come${program ? "" : " either"}: ${still.failed}`);
    }
    // the agent's latest picture is the program's screen now, which no page's point maps onto
    this.d.views.noteStill(worktreeId, { width: still.width, height: still.height });
    const unused = (["path", "full", "width", "height", "measure", "theirs"] as const).filter(
      (k) => asked[k] !== undefined,
    );
    const said = unused.length
      ? ` ${unused.map((k) => `\`${k}\``).join(" and ")} ${unused.length > 1 ? "do" : "does"} not apply to a still.`
      : "";
    const note = still.said ? ` \`${src.name}\` says of it: "${still.said}".` : "";
    const why = program
      ? "This preview is a program behind a page, which has no page of yours"
      : tabs === null
        ? NO_TAB
        : "No tab could draw this preview";
    return {
      text: `${why}, so this is \`${src.name}\`'s own still (${src.path}), ${still.width} by ${still.height} pixels: the program's screen, without the page around it.${said}${note}`,
      images: [{ data: still.bytes.toString("base64"), mimeType: still.mimeType }],
    };
  }

  /** A picture that will come under `ask` with nobody here having asked for it: a tab sends one
   * after a press, the way it answers a `shot-ask`. Settles with it, or with why none came. */
  expect(ask: string, waitMs: number = this.d.waitMs ?? WAIT_MS): Promise<Drawn> {
    return new Promise<Drawn>((resolve) => {
      this.wait(ask, { left: 1 }, resolve, waitMs);
    });
  }

  /** nobody is waiting on that ask's picture any more; one that still comes is let go of */
  drop(ask: string): void {
    this.pending.get(ask)?.settle({ failed: NO_ANSWER });
  }

  /** A tab drew the picture and uploaded it. The first one in is the answer; a second tab's, or
   * one that comes after the wait ran out, is let go of. The upload was never a chip's: it is
   * held for the read and dropped with the release. `tab` is the socket it came in on. */
  async taken(taken: ShotTaken, tab?: object): Promise<void> {
    const waiting = this.pending.get(taken.ask);
    // this answer is the one from here on: another tab saying it drew nothing must not end the
    // ask while the bytes are read
    this.pending.delete(taken.ask);
    try {
      this.d.uploads.hold([taken.upload]);
    } catch {
      // the upload is not on disk: the answer names nothing
      waiting?.settle({ failed: "The picture was drawn and did not reach Toyon.", why: "refused" });
      return;
    }
    try {
      if (!waiting) return;
      const path = this.d.uploads.path(taken.upload);
      const mimeType = this.d.uploads.imageType(taken.upload);
      if (!path || !mimeType) {
        return waiting.settle({ failed: "The picture was drawn and did not reach Toyon.", why: "refused" });
      }
      waiting.settle({ bytes: await readFile(path), mimeType, taken, ...(tab ? { tab } : {}) });
    } catch (e) {
      log.warn("shot", "could not read a picture's upload", e);
      waiting?.settle({ failed: "The picture was drawn and could not be read.", why: "refused" });
    } finally {
      this.d.uploads.release([taken.upload]);
    }
  }

  /** A tab drew nothing, and why: the ask's answer once no other tab is left to draw one. `why`
   * is whether it did anything to a page (`PressMiss`). An ask made of one tab hears only that
   * tab. */
  failed(ask: string, why: PressMiss, reason: string, tab?: object): void {
    const waiting = this.pending.get(ask);
    if (!waiting) return;
    if (waiting.tab && tab && waiting.tab !== tab) return;
    waiting.left -= 1;
    if (waiting.left <= 0) waiting.settle({ failed: reason, why });
  }

  /** a tab's socket closed: a picture asked of that tab alone is not coming, and the page it
   * kept went with it */
  gone(tab: object): void {
    this.d.views.left(tab);
    for (const waiting of [...this.pending.values()]) {
      if (waiting.tab === tab) waiting.settle({ failed: NO_ANSWER, why: "unknown" });
    }
  }
}

const part = (asked: Asked) => (asked.full ? "The whole" : "The part on screen");

/** A picture's size in its own pixels, and how wide the page in it was laid out; how tall too,
 * when a height was asked: the tab draws no picture of a page that did not become that tall. */
function size(taken: ShotTaken, tall?: number): string {
  const laid = [taken.across ? `${taken.across} wide` : "", tall ? `${tall} tall` : ""].filter(Boolean);
  return `${taken.width} by ${taken.height} pixels${laid.length ? `, the page laid out ${laid.join(" and ")}` : ""}`;
}

const leftOut = (taken: ShotTaken) =>
  taken.leftOut.length
    ? ` Not in the picture: ${taken.leftOut.join(", ")}. That is what the page could not draw of itself, and no fault in the page.`
    : "";

/** what was asked for, or the words that refuse it */
function parse(args: unknown): Asked | string {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) return SHAPE;
  const { full, path, width, height, measure, theirs } = args as Record<string, unknown>;
  if (full !== undefined && typeof full !== "boolean") return SHAPE;
  if (theirs !== undefined && typeof theirs !== "boolean") return SHAPE;
  if (path !== undefined && typeof path !== "string") return SHAPE;
  if (width !== undefined && (typeof width !== "number" || !Number.isInteger(width))) return SHAPE;
  if (height !== undefined && (typeof height !== "number" || !Number.isInteger(height))) return SHAPE;
  if (measure !== undefined && !Array.isArray(measure)) return MEASURE_SHAPE;
  if (theirs && (path !== undefined || width !== undefined || height !== undefined || measure !== undefined)) {
    return THEIRS_ONLY;
  }
  if (width !== undefined && (width < WIDTH_MIN || width > WIDTH_MAX)) {
    return `width is the screen's width in CSS pixels, from ${WIDTH_MIN} to ${WIDTH_MAX}: 390 for a phone, 768 for a tablet, 1280 for a desk.`;
  }
  if (height !== undefined && (height < HEIGHT_MIN || height > HEIGHT_MAX)) {
    return `height is the window's height in CSS pixels, from ${HEIGHT_MIN} to ${HEIGHT_MAX}: 667 for a phone, 800 for a laptop.`;
  }
  if (path !== undefined && (path.length > PREVIEW_PATH_MAX || !PREVIEW_PATH.test(path))) {
    return "path is a page of the preview, starting with one slash: /settings, /orders?tab=open.";
  }
  const selectors = measure === undefined ? undefined : selectorsOf(measure);
  if (selectors === null) return MEASURE_SHAPE;
  if (selectors && full) return MEASURE_FULL;
  return {
    ...(full ? { full: true } : {}),
    ...(path === undefined ? {} : { path }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(selectors ? { measure: selectors } : {}),
    ...(theirs ? { theirs: true } : {}),
  };
}

/** the selectors of a `measure`, each trimmed; null when it is not one to four of them */
function selectorsOf(measure: unknown[]): string[] | null {
  if (measure.length < 1 || measure.length > MEASURE_MAX) return null;
  const selectors: string[] = [];
  for (const one of measure) {
    const selector = typeof one === "string" ? one.trim() : "";
    if (!selector || selector.length > PRESS_SELECTOR_MAX) return null;
    selectors.push(selector);
  }
  return selectors;
}
