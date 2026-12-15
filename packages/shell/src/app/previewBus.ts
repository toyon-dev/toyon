import type { PickedElement, PickVerb, PressAct, Seen, ShellToBridgeMsg } from "@toyon/shared";
import type { Store } from "../state/context.tsx";
import type { Action, MarkMode } from "../state/store.ts";
import { type Drawn, type Pressed, PressMissed, type Shot } from "../surfaces/center/asks.ts";
import { NO_FRAMES } from "../surfaces/center/hold.ts";

/** Posts typed commands into preview iframes. Center registers the implementations once it owns
 * the frames (each post goes to that frame's known proxy origin); before that, posts are dropped. */
export const previewBus = {
  post: (_id: string, _msg: ShellToBridgeMsg) => {},
  broadcast: (_msg: ShellToBridgeMsg) => {},
  /** the elements of a preview's page inside `box` (left, top, width, height in the frame's own
   * viewport): none when the page does not answer */
  marked: (_id: string, _box: [number, number, number, number]): Promise<PickedElement[]> => Promise.resolve([]),
  /** a picture of a page, drawn by the page: what is on screen, or with `full` the whole
   * document, with `settle` once the page has loaded and stopped changing, and with `width` as it
   * lays itself out on a screen that many CSS pixels wide. `id` is the frame: a worktree for the
   * person's own, a key for an agent's page. `warnings` are the renderer's codes for what it could
   * not draw as it stands. With `outline`, a selector, the answer says where that element stands
   * in the picture when the page finds exactly one. Rejects when the page draws none. */
  shot: (_id: string, _how?: Shot): Promise<Drawn> => Promise.reject(new Error("no preview on screen")),
  /** a press on a page for its worktree's agent, once: what the page said it did or why it did
   * nothing. With `seen`, only while the page is still the view a point was read off. Rejects
   * with a `PressMissed` when the page said nothing. */
  press: (_id: string, _act: PressAct, _seen?: Seen): Promise<Pressed> =>
    Promise.reject(new PressMissed("none", NO_FRAMES)),
  /** the worktree whose page is on screen in the centre of the machine holding `store`, or null:
   * nothing of Toyon's own stands over it and its frame has painted */
  shown: (_store: Store): string | null => null,
  /** Keep a preview's page drawable for as long as `run` takes, on the machine holding `store`:
   * the frame on screen as it stands, any other put up if it is down and laid out unseen at the
   * centre's size. Rejects with the reason when this tab has no page of it to hold. */
  hold: <T>(_store: Store, _id: string, _run: () => Promise<T>): Promise<T> => Promise.reject(new Error(NO_FRAMES)),
  /** The agent's own page of a worktree's preview, on the machine holding `store`, kept for as
   * long as `run` takes (agentPage.ts): put up when there is none, at `path` or else where
   * `fallback` says, and sent to `path` when it is up and one is given. `run` is given the key
   * its frame is asked under, and whether it was put up for this. Rejects with the reason when
   * this tab can hold no such page. */
  agentOpen: <T>(
    _store: Store,
    _id: string,
    _path: string | null,
    _fallback: () => string,
    _run: (key: string, opened: boolean) => Promise<T>,
  ): Promise<T> => Promise.reject(new Error(NO_FRAMES)),
  /** the same for a page that must already be up: rejects with a `NoPage` when none is */
  agentOn: <T>(_store: Store, _id: string, _run: (key: string) => Promise<T>): Promise<T> =>
    Promise.reject(new Error(NO_FRAMES)),
  /** the frame an agent's page is in and the page it is on (path, query and hash), or null */
  agentAt: (_store: Store, _id: string): { key: string; path: string } | null => null,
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
