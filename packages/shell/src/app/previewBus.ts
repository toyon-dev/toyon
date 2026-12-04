import type { PickedElement, PickVerb, ShellToBridgeMsg } from "@toyon/shared";
import type { Action } from "../state/store.ts";

/** Posts typed commands into preview iframes. Center registers the implementations once it owns
 * the frames (each post goes to that frame's known proxy origin); before that, posts are dropped. */
export const previewBus = {
  post: (_id: string, _msg: ShellToBridgeMsg) => {},
  broadcast: (_msg: ShellToBridgeMsg) => {},
  /** the elements of a preview's page inside `box` (left, top, width, height in the frame's own
   * viewport): none when the page does not answer */
  marked: (_id: string, _box: [number, number, number, number]): Promise<PickedElement[]> => Promise.resolve([]),
};

/** arm the element picker in a preview with a verb, or disarm it, and mirror it in the store. The
 * verb already armed disarms; the other one swaps in place, so ⌘E and ⌘I never stack. */
export function togglePick(
  worktreeId: string,
  picking: PickVerb | false,
  dispatch: (a: Action) => void,
  verb: PickVerb,
) {
  const off = picking === verb;
  previewBus.post(worktreeId, off ? { type: "pick-cancel" } : { type: "pick-start", verb });
  dispatch({ a: "set-picking", v: off ? false : verb });
}

/** arm the mark over a preview, or disarm it. An armed picker gives way: both take the next press
 * on the page. */
export function toggleMark(
  worktreeId: string,
  picking: PickVerb | false,
  marking: boolean,
  dispatch: (a: Action) => void,
) {
  if (picking) previewBus.post(worktreeId, { type: "pick-cancel" });
  dispatch({ a: "set-marking", v: !marking });
}
