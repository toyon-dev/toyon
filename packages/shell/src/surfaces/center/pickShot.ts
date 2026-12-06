// The picture that goes with a picked element: the preview as it stood at the click, with the
// element outlined where the page can find it again. The element's chip is in the box at once and
// the picture joins it when the page has drawn it.

import { type PickedElement, roomFor } from "@toyon/shared";
import { attachPick, noticeIn } from "../../state/attach.ts";
import type { Store } from "../../state/context.tsx";
import type { attachShot } from "../chat/useIntake.ts";
import type { Asks, Drawn } from "./asks.ts";
import { drawOutline } from "./mark.ts";
import { canvasOf, leftOut, pngOf } from "./picture.ts";

/** what taking the picture reaches for, so the walk through it runs with none of it real */
export interface PickShotDeps {
  shot: Asks["shot"];
  /** the picture with the element at `box` outlined, and whether an outline went on */
  outlined: (shot: Drawn, color: string) => Promise<{ blob: Blob; stroked: boolean }>;
  attach: typeof attachShot;
  /** the colour of the outline: the one the page's own hover box is drawn in */
  accent: string;
}

/** A picture as it goes into the box. With no box to draw, or one that is not in the picture, it
 * is the page's own bytes untouched. */
export async function outlined(shot: Drawn, color: string): Promise<{ blob: Blob; stroked: boolean }> {
  if (!shot.box || !shot.across) return { blob: shot.blob, stroked: false };
  const canvas = await canvasOf(shot.blob);
  const stroked = drawOutline(canvas.getContext("2d")!, shot.box, canvas.width / shot.across, color);
  return stroked ? { blob: await pngOf(canvas), stroked } : { blob: shot.blob, stroked };
}

/**
 * ⌘E's click in a preview: the element into the box written in for that frame, then its picture
 * behind it. An element already waiting takes no second picture, and neither does a box with no
 * room for one: the element is what was asked for, and it goes alone.
 *
 * The picture is wanted only for as long as its element is in that box. A message sent, or the
 * chip taken off, while the page was drawing leaves nothing for it to belong to, and nothing is
 * said of it either: what there is to say would be under a box that has moved on.
 */
export async function shootPick(store: Store, frameId: string, picked: PickedElement, deps: PickShotDeps) {
  const at = attachPick(store, frameId, picked);
  if (!at) return;
  const waiting = () => store.getState().local[at.boxId]?.attachments ?? [];
  const still = () => waiting().some((a) => a.key === at.key);
  if (roomFor(waiting(), "image") === 0) return;
  try {
    const shot = await deps.shot(frameId, { outline: picked.selector });
    const { blob, stroked } = await deps.outlined(shot, deps.accent);
    if (!still()) return;
    await deps.attach(store, at.boxId, blob, "preview.png", {
      shows: [picked.selector],
      ...(stroked ? { drawn: "outline" as const } : {}),
      after: at.key,
      still,
    });
    // said once the chip is in: attaching clears what the box said
    const said = leftOut(shot.warnings);
    if (said && still()) noticeIn(store, at.boxId, said);
  } catch (e) {
    if (still()) noticeIn(store, at.boxId, (e as Error).message);
  }
}
