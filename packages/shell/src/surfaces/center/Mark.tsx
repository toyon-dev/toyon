import { type PointerEvent, useEffect, useRef, useState } from "react";
import { cx } from "../../ui/cx.ts";
import { extend, markOf, type Point, pathOf, STROKE } from "./mark.ts";

/**
 * The armed mark, over the preview: a sheet that takes the next press and draws it. A drag is a
 * loop around what is meant and a press alone is a ring where it landed. The sheet lies over the
 * frame so the page takes none of it, and holds the keyboard so Escape reaches the shell from a
 * mode armed while the page had focus.
 *
 * `ready` is false while the browser is still asking whether the tab may be captured: nothing
 * drawn then could be pictured. `onMark` gets the finished mark, in the frame's own viewport, and
 * the colour it was drawn in.
 */
export function Mark({ ready, onMark }: { ready: boolean; onMark: (mark: readonly Point[], color: string) => void }) {
  const [points, setPoints] = useState<readonly Point[]>([]);
  // read at the release, which can come before the render that follows the last move
  const drawn = useRef(points);
  const drawing = useRef(false);
  // one mark to a mode: the still is being taken under a second press
  const done = useRef(false);
  const sheet = useRef<HTMLDivElement>(null);
  const ink = useRef<SVGPathElement>(null);

  useEffect(() => sheet.current?.focus(), []);

  const set = (next: readonly Point[]) => {
    drawn.current = next;
    setPoints(next);
  };
  const at = (e: PointerEvent<HTMLDivElement>): Point => {
    const box = e.currentTarget.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  };

  return (
    <div
      ref={sheet}
      className={cx("center-mark", ready && "center-mark-ready")}
      tabIndex={-1}
      onPointerDown={(e) => {
        if (!ready || done.current || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drawing.current = true;
        set([at(e)]);
      }}
      onPointerMove={(e) => {
        if (drawing.current) set(extend(drawn.current, at(e)));
      }}
      onPointerUp={() => {
        if (!drawing.current) return;
        drawing.current = false;
        done.current = true;
        const mark = markOf(drawn.current);
        set(mark);
        onMark(mark, ink.current ? getComputedStyle(ink.current).stroke : "");
      }}
      onPointerCancel={() => {
        drawing.current = false;
        set([]);
      }}
    >
      <svg className="center-mark-ink" aria-hidden="true">
        <path ref={ink} d={pathOf(points)} strokeWidth={STROKE} />
      </svg>
    </div>
  );
}
