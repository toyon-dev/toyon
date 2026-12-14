import type { PageAct, PickedElement, PickVerb, Seen, ShellToBridgeMsg } from "@toyon/shared";
import type { Store } from "../state/context.tsx";
import type { Action, MarkMode } from "../state/store.ts";
import { type Drawn, type FreshShot, type Pressed, PressMissed, type Shot } from "../surfaces/center/asks.ts";
import { NO_FRAMES } from "../surfaces/center/hold.ts";

/** Posts typed commands into preview iframes. Center registers the implementations once it owns
 * the frames (each post goes to that frame's known proxy origin); before that, posts are dropped. */
export const previewBus = {
  post: (_id: string, _msg: ShellToBridgeMsg) => {},
  broadcast: (_msg: ShellToBridgeMsg) => {},
  /** the elements of a preview's page inside `box` (left, top, width, height in the frame's own
   * viewport): none when the page does not answer */
  marked: (_id: string, _box: [number, number, number, number]): Promise<PickedElement[]> => Promise.resolve([]),
  /** a picture of a preview's page, drawn by the page: what is on screen, or with `full` the whole
   * document, with `settle` once the page has loaded and stopped changing, and with `width` as it
   * lays itself out on a screen that many CSS pixels wide. `warnings` are the renderer's codes for
   * what it could not draw as it stands. With `outline`, a selector, the answer says where that
   * element stands in the picture when the page finds exactly one. Rejects when the page draws
   * none. */
  shot: (_id: string, _how?: Shot): Promise<Drawn> => Promise.reject(new Error("no preview on screen")),
  /** a press on a preview's page for its agent, once: what the page said it did or why it did
   * nothing. With `seen`, only while the page is still the view a point was read off. Rejects
   * with a `PressMissed` when the page said nothing. */
  press: (_id: string, _act: PageAct, _seen?: Seen): Promise<Pressed> =>
    Promise.reject(new PressMissed("none", NO_FRAMES)),
  /** the worktree whose page is on screen in the centre of the machine holding `store`, or null:
   * nothing of Toyon's own stands over it and its frame has painted */
  shown: (_store: Store): string | null => null,
  /** Keep a preview's page drawable for as long as `run` takes, on the machine holding `store`:
   * the frame on screen as it stands, any other put up if it is down and laid out unseen at the
   * centre's size. Rejects with the reason when this tab has no page of it to hold. */
  hold: <T>(_store: Store, _id: string, _run: () => Promise<T>): Promise<T> => Promise.reject(new Error(NO_FRAMES)),
  /** A picture of a page of a preview the person's own frame is not on, on the machine holding
   * `store`: the page is loaded in a frame of its own, laid out unseen at the centre's size or at
   * `width`, drawn once it has settled, and the frame is gone. `page` is where it ended (path,
   * query and hash), which a redirect makes another than the one asked for. Rejects with the
   * reason when this tab has no page of that worktree to draw. */
  fresh: (_store: Store, _id: string, _how: FreshShot): Promise<Drawn & { page: string }> =>
    Promise.reject(new Error(NO_FRAMES)),
  /** Send a preview's own frame to a path, for its agent's `go`, and settle once its page says it
   * arrived; rejects when none does. The person's preview moves, which a picture never does. */
  go: (_id: string, _path: string): Promise<void> => Promise.reject(new Error("no preview on screen")),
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

/** arm the mark over a preview from its button, or take it down however it came up. An armed
 * picker gives way: both take the next press on the page. */
export function toggleMark(
  worktreeId: string,
  picking: PickVerb | false,
  marking: MarkMode | false,
  dispatch: (a: Action) => void,
) {
  if (picking) previewBus.post(worktreeId, { type: "pick-cancel" });
  dispatch({ a: "set-marking", v: marking ? false : "armed" });
}
