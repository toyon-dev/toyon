// What a preview's page is asked through its bridge and answers in its own time: the elements
// under a mark, its picture, and a press for its agent. One set of asks per place that holds a
// frame (the desk's centre, the phone's preview), each posting to its own frames and hearing its
// own answers.

import type {
  BridgeToShellMsg,
  Measured,
  PickedElement,
  PressAct,
  PressMiss,
  Pt,
  Seen,
  ShellToBridgeMsg,
} from "@toyon/shared";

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
/** how long a picture at a size of its own waits its turn before it is given up: each turn can take as long
 * as a picture does, and whoever asked for this one has a patience of its own */
const TURN_MAX_MS = 15_000;
/** said of a picture given up in the queue */
const BUSY = "the preview was busy with other pictures";
/** said when a page that was sent a press said nothing back */
const NO_PRESS_ANSWER = "the page did not say what the press did";

/** how long a page has to say what a press did once it is posted: the first also fetches the
 * bundle that presses, and a key can be held two seconds */
const PRESS_WAIT_MS = 8_000;
/** how long a press waits its turn behind pictures before it is given up unsent: whoever asked
 * stops waiting, and a press that lands after that is one they will ask for again */
const PRESS_TURN_MAX_MS = 10_000;

type ShotAnswer = Extract<BridgeToShellMsg, { type: "shot" }>;
/** what a page said of a press: what it did, or why it did nothing */
export type Pressed = Omit<Extract<BridgeToShellMsg, { type: "pressed" }>, "type" | "id">;

/** A press with no answer from the page. `none`: it was never posted. `unknown`: it was, and the
 * page said nothing, so it may have landed. */
export class PressMissed extends Error {
  constructor(
    readonly why: Exclude<PressMiss, "refused">,
    message: string,
  ) {
    super(message);
  }
}

/** how a picture is asked for. `outline` is the selector of an element to be found in it, and
 * `measure` the selectors of elements whose place and size come back with it. */
export type Shot = {
  full?: boolean;
  settle?: boolean;
  width?: number;
  height?: number;
  outline?: string;
  measure?: string[];
};

/** A picture as the page drew it: the PNG and the renderer's codes for what it left out. Asked
 * with an `outline`, `box` is where that element stands (left, top, width, height in CSS pixels)
 * when the page found exactly one, and `across` is the picture's width in those pixels, which is
 * what scales a box or a point onto it. `seen` is the view a picture of the part on screen
 * showed, which a point read off it is good for. `measured` is what the page read of the elements
 * a `measure` named. */
export type Drawn = {
  blob: Blob;
  warnings: string[];
  box?: [number, number, number, number];
  across?: number;
  seen?: Seen;
  measured?: Measured;
};

export interface Asks {
  /** the elements of a page inside `box` (left, top, width, height in the frame's own viewport):
   * none when the page does not answer */
  marked(id: string, box: [number, number, number, number]): Promise<PickedElement[]>;
  /** a picture of a page, drawn by the page; rejects with the reason when it draws none. With
   * `width` or `height` the page's frame is set that many CSS pixels wide or tall for the picture
   * and put back after: the page lays itself out as it would in a window that size. */
  shot(id: string, how?: Shot): Promise<Drawn>;
  /** A press on a page, once, in its turn behind the pictures asked before it. Settles with what
   * the page said; rejects with a `PressMissed` when the page said nothing. With `seen`, the page
   * presses only while it is still that view. In a tab with a real pointer the page is told it
   * may ask for it, and `hear` answers the one `point` it sends. */
  press(id: string, act: PressAct, seen?: Seen): Promise<Pressed>;
  /** A frame's page said it loaded. A picture asked of the page that was there is asked of this
   * one, since the ask went with the old document; a press is not, since it may have landed
   * before the page left. */
  loaded(id: string): void;
  /** an answer from a page, given to the ask it belongs to; false for any other message. `from`
   * is the page that said it, where the caller knows: the pointer is moved only in the page that
   * asked for it. */
  hear(msg: BridgeToShellMsg, from?: string): boolean;
}

/** A frame held at a size for as long as `draw` takes. Set on the element itself, over the
 * stylesheet's own size, and larger than the place it stands in when asked: what runs past is
 * clipped by that place, and the page inside is laid out at the full size all the same. Only the
 * axes asked are touched: a frame asked for a width alone keeps the height it takes from the
 * column it flexes in, as the phone's does. */
async function atSize<T>(
  frame: HTMLElement,
  { width, height }: { width?: number; height?: number },
  draw: () => Promise<T>,
): Promise<T> {
  const { style } = frame;
  const was = { width: style.width, maxWidth: style.maxWidth, height: style.height, maxHeight: style.maxHeight };
  if (width) {
    style.width = `${width}px`;
    style.maxWidth = "none";
  }
  if (height) {
    style.height = `${height}px`;
    style.maxHeight = "none";
  }
  try {
    return await draw();
  } finally {
    if (width) {
      style.width = was.width;
      style.maxWidth = was.maxWidth;
    }
    if (height) {
      style.height = was.height;
      style.maxHeight = was.maxHeight;
    }
  }
}

export function createAsks(
  post: (id: string, msg: ShellToBridgeMsg) => void,
  /** the frame a page is in, to hold at a width; none, and there is no page to draw at one */
  frameOf: (id: string) => HTMLElement | undefined = () => undefined,
  /** The tab's real pointer, put on a point of a page's viewport: whether it is there now. Only
   * the Mac app's window has one. With it a page is told so with each press and may ask for the
   * pointer where the press lands; without it no page is told and none is answered. */
  point?: (id: string, at: Pt) => Promise<boolean>,
): Asks {
  let seq = 0;
  // One frame is one size at a time, so everything asked of a page takes its turn behind a
  // picture at a size of its own: a plain picture or a mark answered while the frame is held would be of a
  // layout nobody is looking at. A turn of its own for each frame: a person's mark on their page
  // and an agent's press on its own wait on nothing of each other's.
  const turns = new Map<string, Promise<unknown>>();
  const inTurn = <T>(id: string, ask: () => T | Promise<T>): Promise<T> => {
    const run = (turns.get(id) ?? Promise.resolve()).then(ask);
    const tail = run.catch(() => {});
    turns.set(id, tail);
    void tail.then(() => {
      if (turns.get(id) === tail) turns.delete(id);
    });
    return run;
  };
  const marks = new Map<number, (elements: PickedElement[]) => void>();
  const shots = new Map<number, { id: string; ask: () => void; settle: (shot: ShotAnswer | null) => void }>();
  const presses = new Map<number, { id: string; pointed: boolean; settle: (pressed: Pressed | null) => void }>();
  const draw = (
    id: string,
    how: Required<Pick<Shot, "full" | "settle">> & Pick<Shot, "width" | "height" | "outline" | "measure">,
  ) =>
    new Promise<ShotAnswer & { blob: Blob }>((resolve, reject) => {
      const n = ++seq;
      let late: ReturnType<typeof setTimeout>;
      // sent again when the page loads again under it, with the wait started over
      const ask = () => {
        clearTimeout(late);
        // a page that never answers: one holding an older bridge, or whose renderer did not load
        late = setTimeout(() => shots.get(n)?.settle(null), SHOT_WAIT_MS);
        post(id, {
          type: "shot",
          id: n,
          full: how.full,
          settle: how.settle,
          ...(how.width ? { width: how.width } : {}),
          ...(how.height ? { height: how.height } : {}),
          ...(how.outline ? { outline: how.outline } : {}),
          ...(how.measure?.length ? { measure: how.measure } : {}),
        });
      };
      shots.set(n, {
        id,
        ask,
        settle: (shot) => {
          clearTimeout(late);
          shots.delete(n);
          if (shot?.blob) resolve({ ...shot, blob: shot.blob });
          else reject(new Error(shot?.error === "policy" ? POLICY_REFUSED : NO_PICTURE));
        },
      });
      ask();
    });
  return {
    // behind what holds the frame at a width, and holding up nothing itself: a mark only looks
    marked: (id, box) =>
      (turns.get(id) ?? Promise.resolve()).then(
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
    shot(id, { full = false, settle = false, width, height, outline, measure } = {}) {
      const asked = Date.now();
      const run = inTurn(id, async () => {
        if (!width && !height) return draw(id, { full, settle, outline, measure });
        // whoever asked has stopped waiting by now, and the person's preview is not resized for
        // a picture nobody reads
        if (Date.now() - asked > TURN_MAX_MS) throw new Error(BUSY);
        // read at its turn: the frame it was asked of may have gone while it waited
        const frame = frameOf(id);
        if (!frame) throw new Error(NOT_SHOWN);
        return atSize(frame, { width, height }, async () => {
          const shot = await draw(id, { full, settle, width, height, measure });
          // an older bridge does not say; one that does is held to the width
          if (width && shot.wide !== undefined && shot.wide !== width)
            throw new Error(`the preview did not become ${width} wide`);
          // A height is held to what the page says, and a page that does not say is refused: the
          // agent is told the height it asked for, and a page holding a bundle from before a
          // height could be asked draws at the size it had.
          if (height && shot.tall !== height) throw new Error(`the preview did not become ${height} tall`);
          return shot;
        });
      });
      // what a caller reads of the page's answer
      return run.then(({ blob, warnings, box, across, seen, measured }) => ({
        blob,
        warnings,
        ...(box ? { box } : {}),
        ...(across ? { across } : {}),
        // a frame held at a size for the picture is not the view the page has after it
        ...(seen && !width && !height ? { seen } : {}),
        ...(measured ? { measured } : {}),
      }));
    },
    press(id, act, seen) {
      const asked = Date.now();
      return inTurn(
        id,
        () =>
          new Promise<Pressed>((resolve, reject) => {
            if (Date.now() - asked > PRESS_TURN_MAX_MS) return reject(new PressMissed("none", BUSY));
            const n = ++seq;
            const late = setTimeout(() => presses.get(n)?.settle(null), PRESS_WAIT_MS);
            presses.set(n, {
              id,
              pointed: false,
              settle: (pressed) => {
                clearTimeout(late);
                presses.delete(n);
                if (pressed) resolve(pressed);
                else reject(new PressMissed("unknown", NO_PRESS_ANSWER));
              },
            });
            post(id, { type: "press", id: n, act, ...(seen ? { seen } : {}), ...(point ? { real: true } : {}) });
          }),
      );
    },
    loaded(id) {
      for (const p of [...presses.values()]) if (p.id === id) p.settle(null);
      for (const s of shots.values()) if (s.id === id) s.ask();
    },
    hear(msg, from) {
      if (msg.type === "marked") marks.get(msg.id)?.(msg.elements);
      else if (msg.type === "shot") shots.get(msg.id)?.settle(msg);
      else if (msg.type === "pressed") {
        const { type: _type, id: _id, ...pressed } = msg;
        presses.get(msg.id)?.settle(pressed);
      } else if (msg.type === "point") {
        // The pointer goes once, for a press this tab posted and is still waiting on: a page is
        // untrusted, and one that asked at will would have the pointer wherever it liked.
        const press = presses.get(msg.id);
        if (!point || !press || press.pointed || (from !== undefined && from !== press.id)) return true;
        press.pointed = true;
        const { id } = press;
        void point(id, msg.at)
          .catch(() => false)
          .then((arrived) => post(id, { type: "press", id: msg.id, pointed: arrived }));
      } else return false;
      return true;
    },
  };
}
