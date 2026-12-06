import { useCallback } from "react";
import { previewBus } from "../../app/previewBus.ts";
import { attachMark, noticeIn, pickKey } from "../../state/attach.ts";
import { useDispatch, useStore, useStoreInstance } from "../../state/context.tsx";
import type { MarkMode } from "../../state/store.ts";
import { useOnChange } from "../../ui/hooks.ts";
import { attachShot } from "../chat/useIntake.ts";
import { askedOf, cropOf, drawRing, type Mark } from "./mark.ts";
import { canvasOf, cut, leftOut, pngOf } from "./picture.ts";

/**
 * The mark over the frame on screen: null while it is not up, else its mode and what to do with a
 * press and with a finished mark.
 *
 * The picture is the page's own (bridge/src/shot.ts): asked for at the release, drawn inside the
 * frame, and so of the page alone, with nothing of the shell's over it and nothing asked of the
 * browser. A point is ringed on it and a box is cut from it here.
 */
export function useMark(
  frameId: string | null,
  frames: { readonly current: ReadonlyMap<string, HTMLIFrameElement> },
  /** the mark is in its chat's box: where the box is not beside the page, the way to it */
  attached?: () => void,
): { mode: MarkMode; press: () => void; lapse: () => void; finish: (mark: Mark, color: string) => void } | null {
  const store = useStoreInstance();
  const dispatch = useDispatch();
  const marking = useStore((s) => s.marking);
  const off = useCallback(() => dispatch({ a: "set-marking", v: false }), [dispatch]);

  // the mark is over one page: another frame on screen, or none, and it is over nothing
  useOnChange([frameId], () => {
    if (store.getState().marking) off();
  });

  // a press under the key: the mark is being made, and the key's release no longer ends it
  const press = useCallback(() => {
    if (store.getState().marking === "held") dispatch({ a: "set-marking", v: "taking" });
  }, [store, dispatch]);

  const finish = useCallback(
    (mark: Mark, color: string) => {
      const frame = frameId ? frames.current.get(frameId) : undefined;
      if (!frameId || !frame) return off();
      // a page that draws no picture still says what is under the mark: the elements go to the
      // box either way, with the reason beside them
      const picture = previewBus.shot(frameId).then(async (shot) => {
        const canvas = await canvasOf(shot.blob);
        // by the picture's own width where the page says it: the frame's counts a scrollbar the
        // picture leaves out, and a mark near the far edge would land short of where it was made
        const scale = canvas.width / (shot.across ?? frame.getBoundingClientRect().width);
        if (mark.kind === "point") drawRing(canvas.getContext("2d")!, mark.at, scale, color);
        const cropped =
          mark.kind === "box" ? cut(canvas, cropOf(mark.box, scale, canvas.width, canvas.height)) : canvas;
        return { blob: await pngOf(cropped), said: leftOut(shot.warnings) };
      });
      Promise.all([previewBus.marked(frameId, askedOf(mark)), picture.catch((e: Error) => e)]).then(
        async ([elements, made]) => {
          // Escape while the page was drawing
          if (!store.getState().marking) return;
          // a mark over bare page names the page itself, which says nothing the picture does not
          const named = elements.filter((el) => el.tag !== "html" && el.tag !== "body");
          const boxId = attachMark(store, frameId, named);
          if (!boxId) return;
          attached?.();
          if (made instanceof Error) return noticeIn(store, boxId, made.message);
          // the picture names the elements it was taken with, and stands behind the one it is
          // the picture of, so the two read as one thing in the box and to the agent
          const [only, ...more] = named;
          await attachShot(store, boxId, made.blob, "preview.png", {
            ...(only ? { shows: named.map((el) => el.selector) } : {}),
            ...(mark.kind === "point" ? { drawn: "ring" as const } : {}),
            after: only && !more.length ? pickKey(store.getState(), boxId, only.selector) : undefined,
          });
          // said once the chip is in: attaching clears what the box said
          if (made.said) noticeIn(store, boxId, made.said);
        },
      );
    },
    [frameId, frames, store, off, attached],
  );

  return marking ? { mode: marking, press, lapse: off, finish } : null;
}
