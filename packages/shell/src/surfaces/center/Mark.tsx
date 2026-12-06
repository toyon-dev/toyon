import { type PointerEvent, useEffect, useRef, useState } from "react";
import { useTouch } from "../../state/selectors.ts";
import type { MarkMode } from "../../state/store.ts";
import { type Box, boxOf, type Mark as Made, markOf, type Point } from "./mark.ts";

/** how far outside the box its outline is drawn, so it frames what the picture will hold */
const CLEAR = 1.5;

/**
 * The mark's sheet over the preview: it takes the next press, so the page takes none of it. A
 * press that goes nowhere points at one thing and a drag draws a box around an area.
 *
 * Armed by its button or its verb the sheet holds the keyboard, so Escape reaches the shell from a mode armed
 * while the page had focus. Up under Option it takes nothing but the press: the key is still down,
 * and whatever had the keyboard keeps it.
 *
 * `onPress` says a mark has begun, and `onLapse` that the key the sheet is up under is no longer
 * down: it was let go in another window, where this one never saw it. `onMark` gets the mark
 * finished, in the frame's own viewport, and the colour the sheet draws in.
 */
export function Mark({
  mode,
  onPress,
  onLapse,
  onMark,
}: {
  mode: MarkMode;
  onPress: () => void;
  onLapse: () => void;
  onMark: (mark: Made, color: string) => void;
}) {
  const [box, setBox] = useState<Box | null>(null);
  // a pointer shows the sheet is up by turning into a crosshair; a finger has nothing to turn
  const touch = useTouch();
  const start = useRef<Point | null>(null);
  // one mark to a sheet: the picture is being taken under a second press
  const done = useRef(false);
  const sheet = useRef<HTMLDivElement>(null);
  const ink = useRef<SVGRectElement>(null);

  // on arming alone: a sheet that came up under the key never takes the keyboard, and one that
  // began there is `taking` by now
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once, as the sheet comes up
  useEffect(() => {
    if (mode === "armed") sheet.current?.focus();
  }, []);

  const lapsed = (e: PointerEvent<HTMLDivElement>) => mode === "held" && !e.altKey;
  const at = (e: PointerEvent<HTMLDivElement>): Point => {
    const frame = e.currentTarget.getBoundingClientRect();
    return [e.clientX - frame.left, e.clientY - frame.top];
  };

  return (
    <div
      ref={sheet}
      className="center-mark"
      tabIndex={-1}
      onPointerDown={(e) => {
        if (lapsed(e)) return onLapse();
        if (done.current || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = at(e);
        onPress();
      }}
      onPointerMove={(e) => {
        if (start.current) setBox(boxOf(start.current, at(e)));
        else if (lapsed(e)) onLapse();
      }}
      onPointerUp={(e) => {
        if (!start.current) return;
        const made = markOf(start.current, at(e));
        start.current = null;
        done.current = true;
        setBox(null);
        onMark(made, ink.current ? getComputedStyle(ink.current).stroke : "");
      }}
      onPointerCancel={() => {
        start.current = null;
        setBox(null);
      }}
    >
      {touch && !box && <p className="center-mark-hint">tap a thing, or drag a box</p>}
      <svg className="center-mark-ink" aria-hidden="true">
        {/* kept in the tree with no box to draw: the colour is read off it */}
        <rect
          ref={ink}
          x={(box?.[0] ?? 0) - CLEAR}
          y={(box?.[1] ?? 0) - CLEAR}
          width={box ? box[2] + 2 * CLEAR : 0}
          height={box ? box[3] + 2 * CLEAR : 0}
        />
      </svg>
    </div>
  );
}
