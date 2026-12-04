// The geometry of a mark drawn over the preview: the stroke as the pointer left it, what the
// overlay and the picture both draw from it, and the box the page is asked about.

/** a point in the frame's own viewport, in CSS pixels */
export type Point = readonly [x: number, y: number];

/** a press that travels less than this is a point at one thing and not a loop around several */
const DRAG_MIN = 6;
/** the ring a point is drawn as */
const RING = 14;
/** the stroke's width in CSS pixels, on the page and in the picture */
export const STROKE = 3;

/** `points` with `p` added, unless the pointer has barely moved: a stroke is redrawn on every move,
 * and a still hand sends a move a frame */
export function extend(points: readonly Point[], p: Point): readonly Point[] {
  const last = points[points.length - 1];
  return last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 2 ? points : [...points, p];
}

/** left, top, width and height of what `points` span */
export function boundsOf(points: readonly Point[]): [number, number, number, number] {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return [left, top, Math.max(...xs) - left, Math.max(...ys) - top];
}

/** The mark a finished press stands for. A drag is the stroke as drawn; a press that went nowhere
 * is a ring around where it landed, so pointing at one thing needs no loop. */
export function markOf(points: readonly Point[]): readonly Point[] {
  const first = points[0];
  if (!first) return [];
  const [, , w, h] = boundsOf(points);
  if (Math.max(w, h) >= DRAG_MIN) return points;
  const ring: Point[] = [];
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * 2 * Math.PI;
    ring.push([first[0] + RING * Math.cos(a), first[1] + RING * Math.sin(a)]);
  }
  return ring;
}

const fixed = (n: number) => Math.round(n * 10) / 10;

/** the stroke as an SVG path */
export const pathOf = (points: readonly Point[]): string =>
  points.map(([x, y], i) => `${i ? "L" : "M"}${fixed(x)} ${fixed(y)}`).join(" ");

/** The stroke drawn into a picture of the frame, `scale` picture pixels to a CSS pixel. The
 * overlay's own stroke is in the capture already, a frame or two short of its end; this one is
 * drawn over it from the same path, so the picture always holds the whole mark. */
export function drawMark(ctx: CanvasRenderingContext2D, points: readonly Point[], scale: number, color: string) {
  if (points.length === 0) return;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.strokeStyle = color;
  ctx.lineWidth = STROKE;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D(pathOf(points)));
  ctx.restore();
}
