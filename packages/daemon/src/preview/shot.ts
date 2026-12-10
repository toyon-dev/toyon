// The `screenshot` tool: the agent asks for a picture of its worktree's preview. The picture is
// the page's own (bridge/src/shot.ts), drawn in the browser of whoever has the preview on screen,
// so nothing here renders anything: the ask goes to the tabs showing the row, one of them draws,
// uploads the picture the way a chip's image is uploaded and names the upload, and the tool's
// result carries the bytes. With no tab showing the row there is no page to draw, and the tool
// says so, unless the preview's command gives a still of its own screen (still.ts): then that is
// the picture, and the answer says which it is. No card: it reads what the person is already
// looking at. The call's row in the chat is where the person sees that a picture was taken, with
// the picture under it.

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PREVIEW_PATH, PREVIEW_PATH_MAX, SHOT_TOOL, type ShotAsk } from "@toyon/shared";
import type { McpTool, McpToolResult, ToolProvider } from "../agent/mcp.ts";
import type { UploadStore } from "../agent/uploads.ts";
import type { Hub } from "../core/hub.ts";
import { log } from "../core/log.ts";
import { readStill, type StillSource } from "./still.ts";

export interface ShotDeps {
  hub: Pick<Hub, "emit">;
  /** whether the worktree is on the record */
  known: (worktreeId: string) => boolean;
  /** how many tabs show this very row right now: the ones an ask goes to */
  viewers: (worktreeId: string) => number;
  uploads: Pick<UploadStore, "path" | "imageType" | "hold" | "release">;
  /** where the preview command's own still is: null when it names none, `down` when it names one
   * and is not running */
  still: (worktreeId: string) => StillSource | "down" | null;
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
  width: number;
  height: number;
  leftOut: string[];
}

/** A tab draws within ten seconds or gives up, after up to eight waiting on a page it was sent
 * to, and the upload follows; past this nobody is going to answer. */
const WAIT_MS = 30_000;
/** the widths a picture can be asked at, in CSS pixels: a small phone to a wide desk. Twice the
 * top is still within what an image is sent at. */
const WIDTH_MIN = 320;
const WIDTH_MAX = 1920;

const SHAPE = "screenshot takes { full?: boolean, path?: string, width?: number }.";
const NO_TAB = "No Toyon tab has this worktree on screen";
const NOT_SHOWN = `${NO_TAB}, so there is no page to draw: the picture is drawn in the person's browser, by the preview they have open. Go on without it, and say so if the look mattered.`;
const NO_ANSWER = "The tab showing this preview did not answer in time, so there is no picture.";

const refused = (text: string): McpToolResult => ({ text, isError: true });

type Drawn = { bytes: Buffer; mimeType: string; taken: ShotTaken } | { failed: string };

interface Pending {
  /** the tabs still to answer; the ask fails once every one of them has said it drew nothing */
  left: number;
  settle: (drawn: Drawn) => void;
}

export class ShotTool implements ToolProvider {
  private pending = new Map<string, Pending>();

  constructor(private d: ShotDeps) {}

  tool(worktreeId: string): McpTool {
    const still = this.d.still(worktreeId);
    const now =
      this.d.viewers(worktreeId) > 0
        ? "Right now a tab has this worktree on screen."
        : still && still !== "down"
          ? `Right now no tab has this worktree on screen; the picture would be \`${still.name}\`'s own still.`
          : "Right now no tab has this worktree on screen, so there is no picture to take.";
    return {
      name: SHOT_TOOL,
      description: `Take a picture of this worktree's preview, for when seeing the page would settle something. The page draws it in the person's browser, so it is the page as they have it: scrolled where they left it, with what they typed and opened. It needs this worktree on screen in a Toyon tab, unless its preview command gives a still of its own screen, which is then the picture; with neither the answer says so, and asking again changes nothing. What a page cannot draw of itself comes out blank (a WebGL canvas, a frame from another site), and the answer names what it knows it left out. ${now}`,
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
              "A page to open first, as a path on the preview: /settings, /orders?tab=open. The person's preview goes there too, so name one only when the page it is on is not the one to look at. The picture is taken once the page has stopped changing for half a second; if it shows a page still loading, ask again without a path.",
          },
          width: {
            type: "integer",
            minimum: WIDTH_MIN,
            maximum: WIDTH_MAX,
            description:
              "Draw the page as it lays itself out on a screen this many CSS pixels wide: 390 for a phone, 768 for a tablet, 1280 for a desk. The person's preview is that wide for the moment of the picture and then as it was. Leave it out for the width they have it at.",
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
    const viewers = this.d.viewers(worktreeId);
    if (viewers === 0) return this.orStill(worktreeId, asked, null);
    const ask: ShotAsk = { ask: randomBytes(9).toString("base64url"), ...asked };
    const drawn = await new Promise<Drawn>((resolve) => {
      const late = setTimeout(() => this.pending.get(ask.ask)?.settle({ failed: NO_ANSWER }), this.d.waitMs ?? WAIT_MS);
      this.pending.set(ask.ask, {
        left: viewers,
        settle: (d) => {
          clearTimeout(late);
          this.pending.delete(ask.ask);
          resolve(d);
        },
      });
      this.d.hub.emit("shotAsk", worktreeId, ask);
    });
    if ("failed" in drawn) return this.orStill(worktreeId, asked, drawn.failed);
    const { taken } = drawn;
    const what = `${asked.full ? "The whole page" : "The part on screen"}${asked.width ? `, laid out ${asked.width} wide,` : ""}`;
    const left = taken.leftOut.length
      ? ` Not in the picture: ${taken.leftOut.join(", ")}. That is what the page could not draw of itself, and no fault in the page.`
      : "";
    return {
      text: `${what} of the preview at ${taken.page}, ${taken.width} by ${taken.height} pixels.${left}`,
      images: [{ data: drawn.bytes.toString("base64"), mimeType: drawn.mimeType }],
    };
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
    if (src === null) return refused(tabs ?? NOT_SHOWN);
    const lead = tabs ?? `${NO_TAB}.`;
    if (src === "down") {
      return refused(`${lead} Its preview command gives a still of its own screen, and is not running to give one.`);
    }
    const still = await (this.d.readStill ?? readStill)(src);
    if ("failed" in still) return refused(`${lead} The command's own still did not come either: ${still.failed}`);
    const unused = (["path", "full", "width"] as const).filter((k) => asked[k] !== undefined);
    const said = unused.length
      ? ` ${unused.map((k) => `\`${k}\``).join(" and ")} ${unused.length > 1 ? "do" : "does"} not apply to a still.`
      : "";
    return {
      text: `${tabs === null ? "No tab has this preview on screen" : "No tab could draw this preview"}, so this is \`${src.name}\`'s own still (${src.path}), ${still.width} by ${still.height} pixels: the program's screen, without the page around it.${said}`,
      images: [{ data: still.bytes.toString("base64"), mimeType: still.mimeType }],
    };
  }

  /** A tab drew the picture and uploaded it. The first one in is the answer; a second tab's, or
   * one that comes after the wait ran out, is let go of. The upload was never a chip's: it is
   * held for the read and dropped with the release. */
  async taken(taken: ShotTaken): Promise<void> {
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
      waiting.settle({ bytes: await readFile(path), mimeType, taken });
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
