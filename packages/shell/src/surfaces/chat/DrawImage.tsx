import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTouch } from "../../state/selectors.ts";
import { Button } from "../../ui/Button.tsx";
import { Float } from "../../ui/Float.tsx";
import { useOnChange } from "../../ui/hooks.ts";
import { useContextMenu } from "../../ui/menu.ts";
import { Spinner } from "../../ui/Spinner.tsx";
import {
  type DrawnType,
  drawnName,
  drawnType,
  PEN,
  paint,
  paintStroke,
  pieceAt,
  pointIn,
  type Stroke,
  scaleOf,
  tailOf,
} from "./draw.ts";
import "./draw.css";

const FIELD = "input, textarea, [contenteditable]";

const encode = (canvas: HTMLCanvasElement, type: DrawnType) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("could not save the picture"))), type, 0.9),
  );

/**
 * A picture waiting in a chat box, at the window's size, with a pen: the way a phone's own
 * screenshot is marked up before it is sent. One pen in the accent, undo, cancel and done.
 *
 * The canvas is the picture at its own size with the strokes drawn into it, shown scaled to fit,
 * so what `done` hands over is the canvas as it stands. `onDone` takes the file and settles once
 * it is in the box; what it refuses is said here, with the strokes still up.
 *
 * A press beside the picture does nothing: a stroke that starts a little off its edge would
 * otherwise throw the others away. Escape and the way back cancel, as the button does.
 */
export function DrawImage({
  src,
  name,
  onClose,
  onDone,
}: {
  src: string;
  name: string;
  onClose: () => void;
  onDone: (drawn: File) => Promise<void>;
}) {
  const touch = useTouch();
  const cm = useContextMenu("chat");
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [picture, setPicture] = useState<{ bitmap: ImageBitmap; type: DrawnType } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** how many strokes are down, which is all the buttons read of them */
  const [count, setCount] = useState(0);
  const strokes = useRef<Stroke[]>([]);
  /** the stroke under the pen, and the pointer drawing it: a second finger draws nothing */
  const live = useRef<{ pointer: number; stroke: Stroke } | null>(null);
  const ink = useRef("");

  // Read once, as the view opens: the chip's address changes when its upload lands, and the
  // picture at the new one is the same picture. The old address dies in that moment, though (it
  // was this tab's own copy of the bytes), so a read that fails is tried again at the new one.
  const address = useRef(src);
  address.current = src;
  useOnChange([], () => {
    let gone = false;
    let held: ImageBitmap | null = null;
    const read = async (from: string): Promise<{ bitmap: ImageBitmap; type: DrawnType }> => {
      try {
        const blob = await (await fetch(from)).blob();
        return { bitmap: await createImageBitmap(blob), type: drawnType(blob.type) };
      } catch (err) {
        if (gone || address.current === from) throw err;
        return read(address.current);
      }
    };
    read(src).then(
      (got) => {
        if (gone) return got.bitmap.close();
        held = got.bitmap;
        setPicture(got);
      },
      () => {
        if (!gone) setSaid("could not read the picture");
      },
    );
    return () => {
      gone = true;
      held?.close();
    };
  });

  // The keyboard comes to the view: a key typed here would otherwise land in the chat box behind
  // it, and on a phone the keyboard that box had up would cover half the picture. It goes back
  // when the view does, except to a field under a finger, where it would raise the keyboard again.
  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus({ preventScroll: true });
    return () => {
      if (!(before instanceof HTMLElement) || !before.isConnected) return;
      if (touch && before.matches(FIELD)) return;
      before.focus({ preventScroll: true });
    };
  }, [touch]);

  const redraw = () => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx || !picture) return;
    // the pen's colour is the canvas's own text colour, which the stylesheet sets to the accent
    ink.current = getComputedStyle(c).color;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(picture.bitmap, 0, 0);
    for (const s of strokes.current) paintStroke(ctx, s, ink.current);
  };
  // when the picture arrives; from there a stroke paints itself as it is drawn
  useLayoutEffect(redraw, [picture]);

  const undo = () => {
    if (busy || live.current || strokes.current.length === 0) return;
    strokes.current.pop();
    setCount(strokes.current.length);
    redraw();
  };

  const done = async () => {
    const c = canvas.current;
    if (!c || !picture || busy) return;
    // nothing drawn is nothing to replace: the chip keeps the bytes it has
    if (strokes.current.length === 0) return onClose();
    setBusy(true);
    setSaid(null);
    try {
      const blob = await encode(c, picture.type);
      await onDone(new File([blob], drawnName(name, picture.type), { type: picture.type }));
    } catch (err) {
      setSaid(err instanceof Error ? err.message : "could not save the picture");
      setBusy(false);
      return;
    }
    onClose();
  };

  /** the point under a pointer, added to the stroke and drawn */
  const extend = (c: HTMLCanvasElement, shown: DOMRect, stroke: Stroke, e: { clientX: number; clientY: number }) => {
    const p = pointIn(e.clientX, e.clientY, shown, c);
    const last = stroke.points[stroke.points.length - 1];
    if (last && last[0] === p[0] && last[1] === p[1]) return;
    stroke.points.push(p);
    const ctx = c.getContext("2d");
    const piece = pieceAt(stroke.points, stroke.points.length - 1);
    if (ctx && piece) paint(ctx, piece, stroke.width, ink.current);
  };
  const mine = (e: PointerEvent<HTMLCanvasElement>) =>
    live.current?.pointer === e.pointerId ? live.current.stroke : null;

  return (
    <Float
      className="draw scrim"
      boxRef={box}
      tabIndex={-1}
      onKey={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        } else if (e.key.toLowerCase() === "z" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
          // the view's own: the chat box behind it would undo its typing on the same key
          e.preventDefault();
          e.stopPropagation();
          undo();
        }
      }}
      onBack={onClose}
      // the float is drawn inside the chip's row, whose menu a right-click or a finger held still
      // here would otherwise open over the picture
      {...cm.contextMenu(() => null)}
    >
      <div className="draw-stage">
        {picture ? (
          <canvas
            ref={canvas}
            className="draw-canvas"
            width={picture.bitmap.width}
            height={picture.bitmap.height}
            onPointerDown={(e) => {
              if (busy || live.current || e.button !== 0) return;
              const c = e.currentTarget;
              c.setPointerCapture(e.pointerId);
              const shown = c.getBoundingClientRect();
              const stroke: Stroke = { width: PEN * scaleOf(c, shown), points: [] };
              live.current = { pointer: e.pointerId, stroke };
              extend(c, shown, stroke, e);
            }}
            onPointerMove={(e) => {
              const stroke = mine(e);
              if (!stroke) return;
              const c = e.currentTarget;
              const shown = c.getBoundingClientRect();
              // every sample the browser folded into this frame: a fast pen is otherwise a few
              // long chords
              const folded = e.nativeEvent.getCoalescedEvents?.() ?? [];
              for (const each of folded.length ? folded : [e]) extend(c, shown, stroke, each);
            }}
            onPointerUp={(e) => {
              const stroke = mine(e);
              if (!stroke) return;
              const c = e.currentTarget;
              extend(c, c.getBoundingClientRect(), stroke, e);
              const ctx = c.getContext("2d");
              const tail = tailOf(stroke.points);
              if (ctx && tail) paint(ctx, tail, stroke.width, ink.current);
              live.current = null;
              strokes.current.push(stroke);
              setCount(strokes.current.length);
            }}
            onPointerCancel={(e) => {
              if (!mine(e)) return;
              // the browser took the gesture back: what it drew so far was never a stroke
              live.current = null;
              redraw();
            }}
          />
        ) : (
          !said && <Spinner />
        )}
      </div>
      {said && <p className="draw-said">{said}</p>}
      <div className="draw-bar">
        <Button size="md" tone="quiet" disabled={count === 0 || busy} onClick={undo}>
          undo
        </Button>
        <Button size="md" tone="quiet" disabled={busy} onClick={onClose}>
          cancel
        </Button>
        {picture && (
          <Button size="md" tone="primary" busy={busy} onClick={() => void done()}>
            done
          </Button>
        )}
      </div>
    </Float>
  );
}
