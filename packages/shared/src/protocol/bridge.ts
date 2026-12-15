// Shell ↔ preview-bridge postMessage protocol. Both directions carry `__toyon: true` on the
// wire as a marker; the shapes below are the payloads.
//
// ShellToBridgeMsg is a plain union: the bridge accepts commands only from the shell's origin.
// BridgeToShellMsg is a zod schema: the preview page is untrusted, so the shell validates before
// dispatching (and the schema strips the marker and anything else unexpected).

import { z } from "zod";
import { ATTACHMENT_LIMITS } from "../attachment.ts";
import {
  MEASURE_EDGE,
  MEASURE_MAX,
  MEASURE_NAME_MAX,
  PRESS_POINT_MAX,
  PRESS_SAID_MAX,
  type PressAct,
  type Seen,
} from "../press.ts";
import { elementTraitsSchema, pickMetaSchema } from "./pick.ts";

declare global {
  interface Window {
    /** the shell marks its own document. A shell framed as a preview (toyon inside toyon) has the
     * same chord table as the one framing it, so the injected bridge leaves the keyboard alone
     * instead of forwarding every chord out to the outer shell. */
    __toyonShell?: boolean;
  }
}

/** where a picker click sends the element: into the chat, or to the source file it was written in */
export type PickVerb = "chat" | "code";

export type ShellToBridgeMsg =
  | { type: "reload" }
  | { type: "navigate"; path: string }
  | { type: "back" }
  | { type: "forward" }
  /** `verb` is what a plain click does, ⌘E's chat or ⌘I's source; absent is the chat. Sent while
   * the picker is already armed, it only changes the verb. */
  | { type: "pick-start"; verb?: PickVerb }
  | { type: "pick-cancel" }
  /** the modifiers that steer the picker's click: alt swaps the verb for the other one, shift
   * swaps which source. Forwarded because the chord that arms the picker leaves focus in the
   * shell, where a keydown never reaches the frame at all. */
  | { type: "pick-mods"; alt: boolean; shift: boolean }
  /** what a mark drawn over the page took in. `box` is the mark's bounds in the frame's own
   * viewport, as left, top, width and height; the answer is a `marked` carrying the same `id`. */
  | { type: "mark"; id: number; box: [number, number, number, number] }
  /** A picture of the page, drawn by the page from its own DOM: what is on screen, or with `full`
   * the whole document. With `settle` the page is drawn once it has loaded and stopped changing,
   * for an ask that no hand timed. With `width` the shell has just set the frame that many CSS
   * pixels wide, and the page is drawn once it is that wide and has laid itself out for it. With
   * `outline`, a selector, the answer says where the one element it names stands in the picture.
   * `height` is `width`'s twin, for a frame the shell has just set that tall. With `measure`,
   * selectors, the answer says where the one element each names stands and how far it scrolls
   * (`Measured`). The answer is a `shot` carrying the same `id`. */
  | {
      type: "shot";
      id: number;
      full?: boolean;
      settle?: boolean;
      width?: number;
      height?: number;
      outline?: string;
      measure?: string[];
    }
  /** A press on the page, for its worktree's agent: the act, with any point in the frame's own
   * CSS pixels. With `seen`, the view the point was read off: the page presses only while it is
   * still that view. The answer is a `pressed` carrying the same `id`, and is the only one: a
   * press is never asked twice. With `real` the tab can put its real pointer on the page (the Mac
   * app can, a browser cannot): the page may ask for that once, with a `point`, before it presses. */
  | { type: "press"; id: number; act: PressAct; seen?: Seen; real?: true }
  /** The answer to a `point`, under the press's `id`: whether the real pointer is there now. It
   * goes by the name `press` so that the bridge hands it to the half that presses with no case of
   * its own, which the script every page carries has no bytes for. */
  | { type: "press"; id: number; pointed: boolean }
  /** The keyboard of a page a person types in, while an agent's own page is up in the same tab:
   * a press there takes the tab's one keyboard into that frame, and this page's field loses it.
   * `follow` has the page note which element has the keyboard and where its caret is, from now
   * on; `regain` has it give the keyboard back to that element. Under the name `press` for the
   * reason above. */
  | { type: "press"; id: number; keyboard: "follow" | "regain" }
  /** ranges: changed line spans (post-offset numbering); null/absent = whole file */
  | { type: "highlight-file"; path: string; ranges?: Array<[number, number]> | null }
  | { type: "highlight-selector"; selector: string; label?: string }
  /** A design token has no selector to look for, so it is found by what it computes to. `props` are
   * already in the browser's own serialisation, read off the sample the pane is rendering, so the
   * bridge compares strings and needs no colour parsing: it has 600 bytes of budget, not a parser.
   * `all` for a type token, where the face, the size and the leading only mean anything together;
   * `any` for a colour, which can land on a background, a border or the text itself. */
  | { type: "highlight-computed"; props: Array<[string, string]>; match: "all" | "any"; label?: string }
  | { type: "highlight-clear" }
  /** overlay colors follow the shell theme */
  | { type: "theme"; accent: string; accentFg: string }
  /** zen hands the keyboard to the app under test: while on, the bridge takes only the chord
   * that leaves zen and lets everything else (Escape included) reach the page */
  | { type: "zen"; on: boolean }
  /** the page's same-origin links, for an app whose routes no scan could read */
  | { type: "links" }
  /** report the finger (`touch` below): the shell on a phone slides between its screens under a
   * drag, and a drag on this frame is never seen by the shell. Off by default, so a desk's preview
   * streams nothing. */
  | { type: "touches"; on: boolean }
  /** For the page, and nothing the bridge acts on: whether its pane is on screen in Toyon. A
   * frame that is mounted and not displayed goes on being called visible by the browser, so a
   * page that works without drawing (a stream, a poll) has no other way to know. Sent each time
   * the answer changes and in answer to a page's own `visible`. The tab being hidden is still
   * the browser's to say. */
  | { type: "visible"; on: boolean };

/** a link a page offers: where it goes, as a path, and what it says */
export type PageLink = { path: string; text: string };

const range = z.tuple([z.number(), z.number()]);

/** a picked element as the bridge reports it: the PickMeta, the text and markup that travel with it
 * as a chat attachment, and what only the shell uses (its classes, the route, the traits a source
 * search looks for) */
/** a number a page reports of itself: finite, and within any document */
const measure = z.number().min(-MEASURE_EDGE).max(MEASURE_EDGE);

/** `Measured` as a page says it and as a tab passes it on. Bounded, since the page is untrusted
 * and the daemon puts these numbers in a sentence. */
export const measuredSchema = z.object({
  view: z.tuple([measure, measure]),
  of: z
    .array(
      z.union([
        z.object({
          el: z.string().min(1).max(MEASURE_NAME_MAX),
          box: z.tuple([measure, measure, measure, measure]),
          over: z.tuple([measure, measure]),
          at: z.tuple([measure, measure]),
          scrolls: z.tuple([z.boolean(), z.boolean()]),
          page: z.literal(true).optional(),
          hidden: z.literal(true).optional(),
        }),
        z.object({ found: z.number().int().min(0).max(MEASURE_EDGE) }),
        z.object({ unread: z.literal(true) }),
      ]),
    )
    .max(MEASURE_MAX),
});

export const pickedElementSchema = pickMetaSchema.extend({
  classes: z.string(),
  text: z.string(),
  html: z.string(),
  route: z.string(),
  /** what the source is searched for when the page recorded no file */
  element: elementTraitsSchema,
});
export type PickedElement = z.infer<typeof pickedElementSchema>;

export const bridgeToShellSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("loaded"), url: z.string(), title: z.string() }),
  /** `title` is the document's as the navigation lands; optional, so a page still holding an older
   * bridge keeps parsing */
  z.object({ type: z.literal("navigated"), url: z.string(), title: z.string().optional() }),
  /** a history traversal moved this frame: a swipe or `history.back()` within the page, or the
   * page being reached by one (it loads fresh and says so). A frame's entries are the tab's, so the
   * shell on a phone has to know when a back was spent on the frame and not on its own screens.
   * `dir` only where the frame's Navigation API can tell; a page loaded by a traversal cannot */
  z.object({ type: z.literal("traversed"), dir: z.enum(["back", "forward"]).optional() }),
  /** the document's title changed after the page loaded or navigated: an app names its page a tick
   * or a fetch after it gets there */
  z.object({ type: z.literal("title"), title: z.string() }),
  /** the page's same-origin links, the answer to `links`; bounded, since the page is untrusted */
  z.object({
    type: z.literal("links"),
    links: z.array(z.object({ path: z.string().max(2048), text: z.string().max(120) })).max(200),
  }),
  z.object({ type: z.literal("hmr") }),
  /** a page asking whether its pane is on screen; the answer is the shell's `visible`. A page's
   * listener is not there before its script runs, so the ask is how a page that loads hidden
   * finds out. */
  z.object({ type: z.literal("visible") }),
  /** one finger on the page, while asked for (`touches`): where it is in the frame's own
   * coordinates, at each phase of a drag the page leaves alone. The bridge reports only a drag
   * that starts on nothing that scrolls sideways or claims the sideways gesture through
   * touch-action, and stops at the first move a handler of the page cancels. */
  z.object({
    type: z.literal("touch"),
    phase: z.enum(["start", "move", "end", "cancel"]),
    x: z.number(),
    y: z.number(),
  }),
  z.object({
    type: z.literal("page-error"),
    message: z.string(),
    source: z.string().optional(),
    line: z.number().optional(),
  }),
  /** `verb` is where the click sends it: the chat, or a source file. `site` is which source, and
   * the bridge has already resolved the fallback: it names one the message actually carries.
   * Defaulted rather than required, so a page still holding an older bridge keeps working. */
  pickedElementSchema.extend({
    type: z.literal("picked"),
    verb: z.enum(["chat", "code"]).default("chat"),
    site: z.enum(["call", "source"]).default("source"),
  }),
  z.object({ type: z.literal("pick-cancel") }),
  /** the answer to `mark`: the elements the mark took in, each as a pick would report it. Bounded
   * by what one message holds of them, since the page is untrusted. */
  z.object({
    type: z.literal("marked"),
    id: z.number(),
    elements: z.array(pickedElementSchema).max(ATTACHMENT_LIMITS.pick),
  }),
  /** the answer to `shot`: the picture as a PNG, and what the renderer could not draw as it stands
   * on screen, by its own codes (a frame from another site, an image it could not read). With
   * `error`, there is no picture. Bounded, since the page is untrusted. */
  z.object({
    type: z.literal("shot"),
    id: z.number(),
    blob: z.instanceof(Blob).optional(),
    /** how wide the page was when it drew, in CSS pixels: an ask at a width is held to it */
    wide: z.number().optional(),
    /** and how tall, which an ask at a height is held to */
    tall: z.number().optional(),
    /** how many CSS pixels wide the picture is: what a point or a box of the page is scaled by to
     * land on it. Not `wide`, which counts a scrollbar the picture leaves out. */
    across: z.number().optional(),
    /** where the element an `outline` named stands in the picture, as left, top, width and height
     * in CSS pixels. Absent when the selector named no element, or more than one, or one that is
     * not in the picture. */
    box: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    /** the view the picture shows (`Seen`), which a point read off the picture is good for.
     * Absent from a picture of the whole document, which shows no view. */
    seen: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]).optional(),
    /** what a `measure` read. One the page shaped wrongly is left out and the picture kept: the
     * numbers are an extra, and whoever asked is told there were none. */
    measured: measuredSchema.optional().catch(undefined),
    warnings: z.array(z.string().max(60)).max(24),
    error: z.string().max(200).optional(),
  }),
  /** The answer to `press`. `did` says what was pressed and what was under it. `refused` says why
   * nothing was, decided before any event went to the page; with `moved` the reason is that the
   * page is no longer the view the point was read off. `at` is where it landed in the frame's
   * viewport, which for a drag is where it was let go. Bounded, since the page is untrusted. */
  z.object({
    type: z.literal("pressed"),
    id: z.number(),
    did: z.string().max(PRESS_SAID_MAX).optional(),
    refused: z.string().max(PRESS_SAID_MAX).optional(),
    moved: z.boolean().optional(),
    at: z.tuple([z.number(), z.number()]).optional(),
  }),
  /** The page is laid out in a frame the tab put up to draw or to press in. A frame that is not
   * displayed measures nothing, and being displayed again reaches the page's process after the
   * ask does. Said once the page has a size, ahead of a `shot` that waits for the page to stop
   * changing and ahead of a `press`: the shell's cue to tell a page it had told was off screen
   * that it is on, with a box for the page to draw in by then. */
  z.object({ type: z.literal("laid") }),
  /** The page asks for the tab's real pointer at a point of its viewport, in CSS pixels, ahead of
   * the press with this `id`. Only a press told `real` asks, and only once. Bounded, since the
   * page is untrusted and the point goes on to the app's main process. */
  z.object({
    type: z.literal("point"),
    id: z.number(),
    at: z.tuple([z.number().min(0).max(PRESS_POINT_MAX), z.number().min(0).max(PRESS_POINT_MAX)]),
  }),
  z.object({
    type: z.literal("highlight-miss"),
    path: z.string(),
    fileMatched: z.number(),
    withSource: z.number(),
    ranges: z.array(range).nullable(),
  }),
  /** a file drag is over the preview (`over`), or just left it: the shell's window sees no
   * dragover or dragleave while the pointer is inside a frame, and would otherwise still believe
   * the drag is wherever it saw it last. Defaulted so a page still holding an older bridge, which
   * only ever said it was over, keeps lighting the centre. */
  z.object({ type: z.literal("drag-files"), over: z.boolean().default(true) }),
  /** a file dropped on the preview that the page itself did not take. The bridge swallowed it:
   * left alone the frame navigates to the file and the running app is gone. The files ride along
   * by structured clone, so the shell opens them as a drop on the centre */
  z.object({ type: z.literal("drop-files"), files: z.array(z.instanceof(File)) }),
  /** the page took the keyboard: a hand clicked or typed in it (`gesture`), or it focused something
   * on its own, the way a field focused on load or an app reloading under someone typing in the
   * terminal does. The shell's window gets no event when focus enters a frame */
  z.object({ type: z.literal("focus"), gesture: z.boolean() }),
  /** a Toyon chord pressed while the preview had focus; the shell replays it as a keydown. With
   * `up`, the release of the modifier that chord rode, replayed as a keyup: the worktree walk's
   * peek lasts while its modifier is down, and the bridge is the only one to see it let go */
  z.object({
    type: z.literal("key"),
    key: z.string(),
    /** the physical key, for a lettered ⌥ chord whose `key` macOS reports as "Dead" */
    code: z.string().optional(),
    meta: z.boolean(),
    ctrl: z.boolean().optional(),
    shift: z.boolean().optional(),
    alt: z.boolean().optional(),
    up: z.boolean().optional(),
  }),
]);
export type BridgeToShellMsg = z.infer<typeof bridgeToShellSchema>;

export function parseBridgeMsg(raw: unknown): BridgeToShellMsg | null {
  const r = bridgeToShellSchema.safeParse(raw);
  return r.success ? r.data : null;
}
