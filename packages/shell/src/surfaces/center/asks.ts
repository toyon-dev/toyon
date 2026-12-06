// What a preview's page is asked through its bridge and answers in its own time: the elements
// under a mark, and its picture. One set of asks per place that holds a frame (the desk's centre,
// the phone's preview), each posting to its own frames and hearing its own answers.

import type { BridgeToShellMsg, PickedElement, ShellToBridgeMsg } from "@toyon/shared";

/** how long a page has to draw its picture: the first one also fetches the renderer, and a
 * large page takes a while to walk */
const SHOT_WAIT_MS = 10_000;
/** how long a page has to say what is under a mark: it has only to look */
const MARK_WAIT_MS = 500;
/** said in the chat box when no picture came */
const NO_PICTURE = "the page did not draw its picture";
/** and when the page's own policy is why: the renderer draws through a data: or blob: image */
const POLICY_REFUSED = "this page's Content-Security-Policy does not let it draw its picture";
/** said when the page a picture would be of is not the thing on screen */
export const NOT_SHOWN = "the preview is not on screen, so there is no page to draw";
/** how long a picture at a width waits its turn before it is given up: each turn can take as long
 * as a picture does, and whoever asked for this one has a patience of its own */
const TURN_MAX_MS = 15_000;
/** said of a picture given up in the queue */
const BUSY = "the preview was busy with other pictures";

type ShotAnswer = Extract<BridgeToShellMsg, { type: "shot" }>;

/** how a picture is asked for. `outline` is the selector of an element to be found in it. */
export type Shot = { full?: boolean; settle?: boolean; width?: number; outline?: string };

/** A picture as the page drew it: the PNG and the renderer's codes for what it left out. Asked
 * with an `outline`, `box` is where that element stands (left, top, width, height in CSS pixels)
 * when the page found exactly one, and `across` is the picture's width in those pixels, which is
 * what scales a box or a point onto it. */
export type Drawn = {
  blob: Blob;
  warnings: string[];
  box?: [number, number, number, number];
  across?: number;
};

export interface Asks {
  /** the elements of a page inside `box` (left, top, width, height in the frame's own viewport):
   * none when the page does not answer */
  marked(id: string, box: [number, number, number, number]): Promise<PickedElement[]>;
  /** a picture of a page, drawn by the page; rejects with the reason when it draws none. With
   * `width` the page's frame is set that many CSS pixels wide for the picture and put back after:
   * the page lays itself out as it would on a screen that wide. */
  shot(id: string, how?: Shot): Promise<Drawn>;
  /** an answer from a page, given to the ask it belongs to; false for any other message */
  hear(msg: BridgeToShellMsg): boolean;
}

/** A frame held at `width` for as long as `draw` takes. Set on the element itself, over the
 * stylesheet's own width, and wider than the place it stands in when asked: what runs past is
 * clipped by that place, and the page inside is laid out at the full width all the same. Only the
 * width: the phone's frame takes its height from the column it flexes in, and keeps it. */
async function atWidth<T>(frame: HTMLElement, width: number, draw: () => Promise<T>): Promise<T> {
  const { width: was, maxWidth } = frame.style;
  frame.style.width = `${width}px`;
  frame.style.maxWidth = "none";
  try {
    return await draw();
  } finally {
    frame.style.width = was;
    frame.style.maxWidth = maxWidth;
  }
}

export function createAsks(
  post: (id: string, msg: ShellToBridgeMsg) => void,
  /** the frame a page is in, to hold at a width; none, and there is no page to draw at one */
  frameOf: (id: string) => HTMLElement | undefined = () => undefined,
): Asks {
  let seq = 0;
  // One frame is one width at a time, so everything asked of a page takes its turn behind a
  // picture at a width: a plain picture or a mark answered while the frame is held would be of a
  // layout nobody is looking at.
  let turn: Promise<unknown> = Promise.resolve();
  const marks = new Map<number, (elements: PickedElement[]) => void>();
  const shots = new Map<number, (shot: ShotAnswer | null) => void>();
  const draw = (id: string, how: Required<Pick<Shot, "full" | "settle">> & Pick<Shot, "width" | "outline">) =>
    new Promise<ShotAnswer & { blob: Blob }>((resolve, reject) => {
      const n = ++seq;
      // a page that never answers: one holding an older bridge, or whose renderer did not load
      const late = setTimeout(() => shots.get(n)?.(null), SHOT_WAIT_MS);
      shots.set(n, (shot) => {
        clearTimeout(late);
        shots.delete(n);
        if (shot?.blob) resolve({ ...shot, blob: shot.blob });
        else reject(new Error(shot?.error === "policy" ? POLICY_REFUSED : NO_PICTURE));
      });
      post(id, {
        type: "shot",
        id: n,
        full: how.full,
        settle: how.settle,
        ...(how.width ? { width: how.width } : {}),
        ...(how.outline ? { outline: how.outline } : {}),
      });
    });
  return {
    marked: (id, box) =>
      turn.then(
        () =>
          new Promise<PickedElement[]>((resolve) => {
            const ask = ++seq;
            const done = (elements: PickedElement[]) => {
              marks.delete(ask);
              resolve(elements);
            };
            marks.set(ask, done);
            // a page still holding an older bridge, or one with none, never answers: the picture
            // goes without its elements rather than not at all
            setTimeout(() => done([]), MARK_WAIT_MS);
            post(id, { type: "mark", id: ask, box });
          }),
      ),
    shot(id, { full = false, settle = false, width, outline } = {}) {
      const asked = Date.now();
      const run = turn.then(async () => {
        if (!width) return draw(id, { full, settle, outline });
        // whoever asked has stopped waiting by now, and the person's preview is not resized for
        // a picture nobody reads
        if (Date.now() - asked > TURN_MAX_MS) throw new Error(BUSY);
        // read at its turn: the frame it was asked of may have gone while it waited
        const frame = frameOf(id);
        if (!frame) throw new Error(NOT_SHOWN);
        return atWidth(frame, width, async () => {
          const shot = await draw(id, { full, settle, width });
          // an older bridge does not say; one that does is held to the width
          if (shot.wide !== undefined && shot.wide !== width)
            throw new Error(`the preview did not become ${width} wide`);
          return shot;
        });
      });
      turn = run.catch(() => {});
      // what a caller reads of the page's answer
      return run.then(({ blob, warnings, box, across }) => ({
        blob,
        warnings,
        ...(box ? { box } : {}),
        ...(across ? { across } : {}),
      }));
    },
    hear(msg) {
      if (msg.type === "marked") marks.get(msg.id)?.(msg.elements);
      else if (msg.type === "shot") shots.get(msg.id)?.(msg);
      else return false;
      return true;
    },
  };
}
