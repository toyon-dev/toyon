// A pen over a picture: where a press in the window lands in the picture, the line a run of such
// points makes, and the file the drawn picture becomes.

/** a point of the picture, in its own pixels */
export type Point = readonly [x: number, y: number];

/** one stroke of the pen, in the picture's pixels: where it went, and how wide it is there */
export type Stroke = { width: number; points: Point[] };

/** the pen's width on screen, in CSS pixels. The picture is shown smaller than it is, so a stroke
 * is as many picture pixels wide as this covers when it is drawn: the line in the file is the
 * line that was seen. */
export const PEN = 4;

/** the box a picture is shown in, in the window */
type Shown = { left: number; top: number; width: number; height: number };
type Size = { width: number; height: number };

/** how many picture pixels a CSS pixel covers, for a picture shown in `box` */
export const scaleOf = (picture: Size, box: Shown): number => (box.width > 0 ? picture.width / box.width : 1);

/** a point of the window as a point of the picture shown in `box` */
export function pointIn(x: number, y: number, box: Shown, picture: Size): Point {
  const sx = box.width > 0 ? picture.width / box.width : 1;
  const sy = box.height > 0 ? picture.height / box.height : 1;
  return [(x - box.left) * sx, (y - box.top) * sy];
}

const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

/** what one point adds to the line: a dot where the pen lands, then a run from the middle of one
 * segment to the middle of the next, bent through the point between them */
export type Piece =
  | { kind: "dot"; at: Point }
  | { kind: "line"; from: Point; to: Point }
  | { kind: "curve"; from: Point; by: Point; to: Point };

/**
 * The piece point `i` adds to its stroke as it arrives. A finger moving fast is sampled far apart,
 * and points joined straight show every sample as a corner; each piece instead stops halfway to
 * the newest point, so the next one can round the corner at it. Every piece depends only on the
 * points before it, so the line drawn as the pen moves is the line drawn again after an undo.
 */
export function pieceAt(points: readonly Point[], i: number): Piece | null {
  const p = points[i];
  if (!p) return null;
  const prev = points[i - 1];
  if (!prev) return { kind: "dot", at: p };
  const before = points[i - 2];
  if (!before) return { kind: "line", from: prev, to: mid(prev, p) };
  return { kind: "curve", from: mid(before, prev), by: prev, to: mid(prev, p) };
}

/** the piece that ends a stroke: from where the last one stopped to where the pen was lifted */
export function tailOf(points: readonly Point[]): Piece | null {
  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  return last && prev ? { kind: "line", from: mid(prev, last), to: last } : null;
}

/** the part of a canvas the pen uses */
export type Ink = Pick<
  CanvasRenderingContext2D,
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "quadraticCurveTo"
  | "arc"
  | "stroke"
  | "fill"
  | "lineWidth"
  | "lineCap"
  | "lineJoin"
  | "strokeStyle"
  | "fillStyle"
>;

/** one piece, drawn. Each is a path of its own with round ends, so the pieces of a stroke meet
 * without a seam and a stroke of one point is a dot the pen's width. */
export function paint(ctx: Ink, piece: Piece, width: number, color: string) {
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.beginPath();
  if (piece.kind === "dot") {
    ctx.arc(piece.at[0], piece.at[1], width / 2, 0, 2 * Math.PI);
    ctx.fill();
    return;
  }
  ctx.moveTo(piece.from[0], piece.from[1]);
  if (piece.kind === "line") ctx.lineTo(piece.to[0], piece.to[1]);
  else ctx.quadraticCurveTo(piece.by[0], piece.by[1], piece.to[0], piece.to[1]);
  ctx.stroke();
}

/** a whole stroke, as it was drawn point by point */
export function paintStroke(ctx: Ink, stroke: Stroke, color: string) {
  for (let i = 0; i < stroke.points.length; i++) {
    const piece = pieceAt(stroke.points, i);
    if (piece) paint(ctx, piece, stroke.width, color);
  }
  const tail = tailOf(stroke.points);
  if (tail) paint(ctx, tail, stroke.width, color);
}

/** the two formats a drawn picture is saved in */
export type DrawnType = "image/png" | "image/jpeg";

/** A photo stays a JPEG, since one saved as PNG is several times the size and is then scaled down
 * to fit; everything else is a PNG, which keeps a screenshot's edges and the pen's. */
export const drawnType = (source: string): DrawnType => (source === "image/jpeg" ? "image/jpeg" : "image/png");

const NAMED: Record<DrawnType, RegExp> = { "image/png": /\.png$/i, "image/jpeg": /\.jpe?g$/i };

/** the picture's name once drawn on: its own, with the ending of the format it is saved in */
export function drawnName(name: string, type: DrawnType): string {
  if (NAMED[type].test(name)) return name;
  return `${name.replace(/\.[a-z0-9]+$/i, "")}.${type === "image/jpeg" ? "jpg" : "png"}`;
}
