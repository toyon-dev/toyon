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

type ShotAnswer = Extract<BridgeToShellMsg, { type: "shot" }>;

export interface Asks {
  /** the elements of a page inside `box` (left, top, width, height in the frame's own viewport):
   * none when the page does not answer */
  marked(id: string, box: [number, number, number, number]): Promise<PickedElement[]>;
  /** a picture of a page, drawn by the page; rejects with the reason when it draws none */
  shot(id: string, how?: { full?: boolean; settle?: boolean }): Promise<{ blob: Blob; warnings: string[] }>;
  /** an answer from a page, given to the ask it belongs to; false for any other message */
  hear(msg: BridgeToShellMsg): boolean;
}

export function createAsks(post: (id: string, msg: ShellToBridgeMsg) => void): Asks {
  let seq = 0;
  const marks = new Map<number, (elements: PickedElement[]) => void>();
  const shots = new Map<number, (shot: ShotAnswer | null) => void>();
  return {
    marked: (id, box) =>
      new Promise((resolve) => {
        const ask = ++seq;
        const done = (elements: PickedElement[]) => {
          marks.delete(ask);
          resolve(elements);
        };
        marks.set(ask, done);
        // a page still holding an older bridge, or one with none, never answers: the picture goes
        // without its elements rather than not at all
        setTimeout(() => done([]), MARK_WAIT_MS);
        post(id, { type: "mark", id: ask, box });
      }),
    shot: (id, { full = false, settle = false } = {}) =>
      new Promise((resolve, reject) => {
        const ask = ++seq;
        // a page that never answers: one holding an older bridge, or whose renderer did not load
        const late = setTimeout(() => shots.get(ask)?.(null), SHOT_WAIT_MS);
        shots.set(ask, (shot) => {
          clearTimeout(late);
          shots.delete(ask);
          if (shot?.blob) resolve({ blob: shot.blob, warnings: shot.warnings });
          else reject(new Error(shot?.error === "policy" ? POLICY_REFUSED : NO_PICTURE));
        });
        post(id, { type: "shot", id: ask, full, settle });
      }),
    hear(msg) {
      if (msg.type === "marked") marks.get(msg.id)?.(msg.elements);
      else if (msg.type === "shot") shots.get(msg.id)?.(msg);
      else return false;
      return true;
    },
  };
}
