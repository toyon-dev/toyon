import { useCallback, useState } from "react";
import { previewBus } from "../../app/previewBus.ts";
import { attachMark, noticeAtFrame } from "../../state/attach.ts";
import { useDispatch, useStore, useStoreInstance } from "../../state/context.tsx";
import { useOnChange } from "../../ui/hooks.ts";
import { attachShot } from "../chat/useIntake.ts";
import { type Capture, pngOf, startCapture } from "./capture.ts";
import { boundsOf, drawMark, type Point } from "./mark.ts";

/**
 * The mark mode over the frame on screen: null while it is not armed, else whether the capture is
 * up and what to do with a finished mark.
 *
 * The capture is asked for as the mode arms and at no other time. The browser grants one only to a
 * press or a key, and asks the person each time, so it is started once and held for the mode: the
 * still is then taken at the release, with no dialog between the mark and its picture.
 */
export function useMark(
  frameId: string | null,
  frames: { readonly current: ReadonlyMap<string, HTMLIFrameElement> },
): { ready: boolean; finish: (mark: readonly Point[], color: string) => void } | null {
  const store = useStoreInstance();
  const dispatch = useDispatch();
  const marking = useStore((s) => s.marking);
  const [capture, setCapture] = useState<Capture | null>(null);
  const off = useCallback(() => dispatch({ a: "set-marking", v: false }), [dispatch]);

  useOnChange([marking], () => {
    if (!marking) return;
    const frame = frameId ? frames.current.get(frameId) : undefined;
    if (!frameId || !frame) return off();
    let gone = false;
    let live: Capture | null = null;
    startCapture(frame, off).then(
      (c) => {
        if (gone) return c.stop();
        live = c;
        setCapture(c);
      },
      (e: Error) => {
        if (gone) return;
        // a no at the browser's dialog is an answer, not a failure
        if (e.name !== "NotAllowedError") noticeAtFrame(store, frameId, e.message);
        off();
      },
    );
    return () => {
      gone = true;
      live?.stop();
      setCapture(null);
    };
  });

  // the mark is over one page: another frame on screen, or none, and it is over nothing
  useOnChange([frameId], () => {
    if (store.getState().marking) off();
  });

  const finish = useCallback(
    (mark: readonly Point[], color: string) => {
      const frame = frameId ? frames.current.get(frameId) : undefined;
      if (!capture || !frameId || !frame || mark.length === 0) return off();
      Promise.all([capture.still(), previewBus.marked(frameId, boundsOf(mark))])
        .then(async ([canvas, elements]) => {
          drawMark(canvas.getContext("2d")!, mark, canvas.width / frame.getBoundingClientRect().width, color);
          const blob = await pngOf(canvas);
          attachMark(store, frameId, elements, (boxId) => attachShot(store, boxId, blob));
        })
        .catch((e: Error) => {
          noticeAtFrame(store, frameId, e.message);
          off();
        });
    },
    [capture, frameId, frames, store, off],
  );

  return marking ? { ready: capture !== null, finish } : null;
}
