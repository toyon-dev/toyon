// The `screenshot` tool: the agent asks for a picture of its worktree's preview. The picture is
// the page's own (bridge/src/shot.ts), drawn in a browser that has Toyon open, so nothing here
// renders anything: the ask goes to the tabs showing the row, one of them draws, uploads the
// picture the way a chip's image is uploaded and names the upload, and the tool's result carries
// the bytes. A person who sent a message and went on to another row is the usual case, so with no
// tab showing the row, or none of those drawing, every other tab is asked: one holds the page
// unseen behind what it shows and draws it there. A page the person's preview is not on is loaded
// for the picture in a frame of its own, in the same tab, and their preview stays where it is:
// the answer says which of the two the picture is of. With no tab open there is no page to draw, and
// the tool says so, unless the preview's command gives a still of its own screen (still.ts): then
// that is the picture, and the answer says which it is. No card: it reads what the person's own
// browser already holds. The call's row in the chat is where the person sees that a picture was
// taken, with the picture under it. A picture of the person's own page comes with what that page
// has thrown since it last loaded: a page that looks right, or blank, does not show that it
// threw. A page loaded in a frame of its own tells nobody what it threw, so its picture comes
// with nothing: what is held is of another page.

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PREVIEW_PATH, PREVIEW_PATH_MAX, type Seen, SHOT_TOOL, type ShotAsk } from "@toyon/shared";
import type { McpTool, McpToolResult, ToolProvider } from "../agent/mcp.ts";
import type { UploadStore } from "../agent/uploads.ts";
import type { Hub, ShotAudience } from "../core/hub.ts";
import { log } from "../core/log.ts";
import { type PageErrorService, thrown } from "./errors.ts";
import { readStill, type StillSource } from "./still.ts";
import type { Views } from "./views.ts";

export interface ShotDeps {
  /** `shotAsk` is heard by whoever holds the tabs, which sends the ask and says how many took it */
  hub: Pick<Hub, "emit">;
  /** whether the worktree is on the record */
  known: (worktreeId: string) => boolean;
  uploads: Pick<UploadStore, "path" | "imageType" | "hold" | "release">;
  /** where the preview command's own still is: null when it names none, `down` when it names one
   * and is not running */
  still: (worktreeId: string) => StillSource | "down" | null;
  /** what the page threw, for the answer to say what it holds of the page in the picture */
  errors: Pick<PageErrorService, "recent">;
  /** where the last picture given of each worktree is kept, for a press to read a point off */
  views?: Views;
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
  /** the page was loaded for the picture in a frame of its own, and is not the person's own */
  fresh: boolean;
  width: number;
  height: number;
  leftOut: string[];
  /** the view it showed, when it is of the part on screen as the person has it */
  seen?: Seen;
}

/** A tab draws within ten seconds or gives up, after up to eight waiting on a frame it had to
 * put up and eight more on a page it was sent to, and the upload follows; past this nobody is
 * going to answer. */
const WAIT_MS = 30_000;
/** the widths a picture can be asked at, in CSS pixels: a small phone to a wide desk. Twice the
 * top is still within what an image is sent at. */
const WIDTH_MIN = 320;
const WIDTH_MAX = 1920;

const SHAPE = "screenshot takes { full?: boolean, path?: string, width?: number }.";
const NO_TAB = "Toyon is not open in any browser tab";
const NOT_OPEN = `${NO_TAB}, so there is no page to draw: the picture is drawn in the person's browser. Go on without it, and say so if the look mattered.`;
const NO_ANSWER = "The Toyon tab that was asked did not answer in time, so there is no picture.";

const refused = (text: string): McpToolResult => ({ text, isError: true });

/** a picture a tab drew, with the socket of that tab as an identity; or why none came */
export type Drawn = { bytes: Buffer; mimeType: string; taken: ShotTaken; tab?: object } | { failed: string };

interface Pending {
  /** the tabs still to answer; the ask fails once every one of them has said it drew nothing */
  left: number;
  settle: (drawn: Drawn) => void;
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
        "Take a picture of this worktree's preview, for when seeing the page would settle something. The page draws it in the person's browser, so it is the page as they have it: scrolled where they left it, with what they typed and opened. It needs Toyon open in a browser tab. That tab can be on another worktree: it then draws this page unseen, at the size of its own preview. With no tab open the picture is the preview command's still of its own screen when it gives one, and with neither the answer says so. What a page cannot draw of itself comes out blank (a WebGL canvas, a frame from another site), and the answer names what it knows it left out.",
      inputSchema: {
        type: "object",
        properties: {
          full: {
            type: "boolean",
            description:
              "The whole document from top to bottom, instead of the part on screen. A long page comes back small; leave it out to read detail.",
          },
          path: {
            type: "string",
            description:
              "The page to draw when it is not the one the person's preview is on, as a path on the preview: /settings, /orders?tab=open. It is loaded for the picture in a frame the person does not see, and their preview stays on its page, so nothing they typed or opened is in the picture and nothing in it can be pressed: a press is made in their own preview, which press sends to a page with do: go. Leave it out to see the page as they have it; a path that names the page they are on draws that one as it stands. The picture is taken once the page has stopped changing for half a second, so a page that takes longer than that to bring its data is drawn without it.",
          },
          width: {
            type: "integer",
            minimum: WIDTH_MIN,
            maximum: WIDTH_MAX,
            description:
              "Draw the page as it lays itself out on a screen this many CSS pixels wide: 390 for a phone, 768 for a tablet, 1280 for a desk. With no path the person's preview is that wide for the moment of the picture and then as it was; with one, only the frame they do not see is. Leave it out for the width they have it at.",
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
    // what the tabs said, once any was asked
    let said: string | null = null;
    for (const to of ["showing", "others"] as const) {
      const drawn = await this.ask(worktreeId, asked, to);
      if (drawn === null) continue;
      if ("failed" in drawn) {
        said = drawn.failed;
        continue;
      }
      const { taken } = drawn;
      this.note(worktreeId, drawn);
      // a frame of its own is on no screen: what it shows is the page as it opens
      const part = asked.full ? "The whole page" : taken.fresh ? "The first screen" : "The part on screen";
      const what = `${part}${asked.width ? `, laid out ${asked.width} wide,` : ""}`;
      const apart = taken.fresh
        ? " It was loaded for this picture in a frame the person does not see: their own preview has not moved, and nothing they typed or opened is in the picture. A press is made in their preview, so nothing in this picture can be pressed until press sends it there with do: go."
        : "";
      const left = taken.leftOut.length
        ? ` Not in the picture: ${taken.leftOut.join(", ")}. That is what the page could not draw of itself, and no fault in the page.`
        : "";
      // what is held is what the person's own page threw, which a frame of its own is not
      const threw = taken.fresh
        ? ""
        : thrown("The preview has thrown since it last loaded", this.d.errors.recent(worktreeId));
      return {
        text: `${what} of the preview at ${taken.page}, ${taken.width} by ${taken.height} pixels.${apart}${left}${threw}`,
        images: [{ data: drawn.bytes.toString("base64"), mimeType: drawn.mimeType }],
      };
    }
    return this.orStill(worktreeId, asked, said);
  }

  /** One round: the ask to one audience, and the first picture any of it drew, or why the last
   * of it drew none. Null when that audience is nobody. */
  private ask(
    worktreeId: string,
    asked: { full?: boolean; path?: string; width?: number },
    to: ShotAudience,
  ): Promise<Drawn | null> {
    const ask: ShotAsk = { ask: randomBytes(9).toString("base64url"), ...asked };
    return new Promise<Drawn | null>((resolve) => {
      const late = setTimeout(() => this.pending.get(ask.ask)?.settle({ failed: NO_ANSWER }), this.d.waitMs ?? WAIT_MS);
      const waiting: Pending = {
        // counted below, once the ask is out: no answer can come before the send returns
        left: 0,
        settle: (d) => {
          clearTimeout(late);
          this.pending.delete(ask.ask);
          resolve(d);
        },
      };
      this.pending.set(ask.ask, waiting);
      this.d.hub.emit("shotAsk", worktreeId, ask, to, (tabs) => {
        waiting.left += tabs;
      });
      if (waiting.left > 0) return;
      clearTimeout(late);
      this.pending.delete(ask.ask);
      resolve(null);
    });
  }

  /** No tab drew the preview: the command's own still when it gives one, else the refusal.
   * `tabs` is what the tabs said, or null when there was none to ask. A still is the program's
   * screen and not the page, so the answer says so, and says what of the ask it could not honour:
   * there is no page to send somewhere, lay out at a width or draw to its foot. */
  private async orStill(
    worktreeId: string,
    asked: { full?: boolean; path?: string; width?: number },
    tabs: string | null,
  ): Promise<McpToolResult> {
    const src = this.d.still(worktreeId);
    if (src === null) return refused(tabs ?? NOT_OPEN);
    const lead = tabs ?? `${NO_TAB}.`;
    if (src === "down") {
      return refused(`${lead} Its preview command gives a still of its own screen, and is not running to give one.`);
    }
    const still = await (this.d.readStill ?? readStill)(src);
    if ("failed" in still) return refused(`${lead} The command's own still did not come either: ${still.failed}`);
    // the agent's latest picture is the program's screen now, which no page's point maps onto
    this.d.views?.noteStill(worktreeId, { width: still.width, height: still.height });
    const unused = (["path", "full", "width"] as const).filter((k) => asked[k] !== undefined);
    const said = unused.length
      ? ` ${unused.map((k) => `\`${k}\``).join(" and ")} ${unused.length > 1 ? "do" : "does"} not apply to a still.`
      : "";
    const note = still.said ? ` \`${src.name}\` says of it: "${still.said}".` : "";
    return {
      text: `${tabs === null ? NO_TAB : "No tab could draw this preview"}, so this is \`${src.name}\`'s own still (${src.path}), ${still.width} by ${still.height} pixels: the program's screen, without the page around it.${said}${note}`,
      images: [{ data: still.bytes.toString("base64"), mimeType: still.mimeType }],
    };
  }

  /** The picture a worktree's agent now has, kept for a press: with the view it showed when it
   * is of the part on screen, and as none when it is not. One of a frame of its own is none
   * whatever it says: that frame is gone, and a press is made in the person's own. */
  note(worktreeId: string, drawn: Extract<Drawn, { taken: ShotTaken }>): void {
    const { taken, tab } = drawn;
    this.d.views?.note(
      worktreeId,
      taken.seen && !taken.fresh && tab
        ? { width: taken.width, height: taken.height, seen: taken.seen, page: taken.page, tab }
        : null,
    );
  }

  /** A picture that will come under `ask` with nobody here having asked for it: a tab sends one
   * after a press, the way it answers a `shot-ask`. Settles with it, or with why none came. */
  expect(ask: string, waitMs: number = this.d.waitMs ?? WAIT_MS): Promise<Drawn> {
    return new Promise<Drawn>((resolve) => {
      const late = setTimeout(() => this.pending.get(ask)?.settle({ failed: NO_ANSWER }), waitMs);
      this.pending.set(ask, {
        left: 1,
        settle: (d) => {
          clearTimeout(late);
          this.pending.delete(ask);
          resolve(d);
        },
      });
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
      waiting?.settle({ failed: "The picture was drawn and did not reach Toyon." });
      return;
    }
    try {
      if (!waiting) return;
      const path = this.d.uploads.path(taken.upload);
      const mimeType = this.d.uploads.imageType(taken.upload);
      if (!path || !mimeType) return waiting.settle({ failed: "The picture was drawn and did not reach Toyon." });
      waiting.settle({ bytes: await readFile(path), mimeType, taken, ...(tab ? { tab } : {}) });
    } catch (e) {
      log.warn("shot", "could not read a picture's upload", e);
      waiting?.settle({ failed: "The picture was drawn and could not be read." });
    } finally {
      this.d.uploads.release([taken.upload]);
    }
  }

  /** a tab drew nothing, and why: the ask's answer once no other tab is left to draw one */
  failed(ask: string, reason: string): void {
    const waiting = this.pending.get(ask);
    if (!waiting) return;
    waiting.left -= 1;
    if (waiting.left <= 0) waiting.settle({ failed: reason });
  }
}

/** what was asked for, or the words that refuse it */
function parse(args: unknown): { full?: boolean; path?: string; width?: number } | string {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) return SHAPE;
  const { full, path, width } = args as { full?: unknown; path?: unknown; width?: unknown };
  if (full !== undefined && typeof full !== "boolean") return SHAPE;
  if (path !== undefined && typeof path !== "string") return SHAPE;
  if (width !== undefined && (typeof width !== "number" || !Number.isInteger(width))) return SHAPE;
  if (width !== undefined && (width < WIDTH_MIN || width > WIDTH_MAX)) {
    return `width is the screen's width in CSS pixels, from ${WIDTH_MIN} to ${WIDTH_MAX}: 390 for a phone, 768 for a tablet, 1280 for a desk.`;
  }
  if (path !== undefined && (path.length > PREVIEW_PATH_MAX || !PREVIEW_PATH.test(path))) {
    return "path is a page of the preview, starting with one slash: /settings, /orders?tab=open.";
  }
  return {
    ...(full ? { full: true } : {}),
    ...(path === undefined ? {} : { path }),
    ...(width === undefined ? {} : { width }),
  };
}
