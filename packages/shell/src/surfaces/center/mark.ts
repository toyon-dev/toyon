// The geometry of a mark made over the preview: a press that went nowhere points at one thing, a
// drag is a box around several. What the page is asked about, and what the picture shows of each.

import type { PickedElement } from "@toyon/shared";

/** a point in the frame's own viewport, in CSS pixels */
export type Point = readonly [x: number, y: number];
/** left, top, width and height in the frame's own viewport, in CSS pixels */
export type Box = readonly [x: number, y: number, w: number, h: number];

/** a finished mark: one thing pointed at, or a box drawn around an area */
export type Mark = { kind: "point"; at: Point } | { kind: "box"; box: Box };

/** a press that travels less than this is a point and not a box */
const DRAG_MIN = 6;
/** the ring a point is drawn as in its picture */
const RING = 14;
/** the ring's width in CSS pixels */
const STROKE = 3;

/** the box two corners span, whichever way the drag ran */
export function boxOf(a: Point, b: Point): Box {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
}

/** the mark a press from `start` to `end` stands for */
export function markOf(start: Point, end: Point): Mark {
  const box = boxOf(start, end);
  return Math.max(box[2], box[3]) < DRAG_MIN ? { kind: "point", at: start } : { kind: "box", box };
}

/** The box the page is asked about. A point asks about its ring, which no element lies whole
 * inside, so the page names the one under its middle. */
export function askedOf(mark: Mark): [number, number, number, number] {
  if (mark.kind === "box") return [...mark.box];
  return [mark.at[0] - RING, mark.at[1] - RING, 2 * RING, 2 * RING];
}

/** `box` as a rectangle of a picture that is `scale` picture pixels to a CSS pixel, kept inside
 * the picture; null when none of it is */
export function cropOf(
  box: Box,
  scale: number,
  width: number,
  height: number,
): [x: number, y: number, w: number, h: number] | null {
  const left = Math.max(0, Math.round(box[0] * scale));
  const top = Math.max(0, Math.round(box[1] * scale));
  const right = Math.min(width, Math.round((box[0] + box[2]) * scale));
  const bottom = Math.min(height, Math.round((box[1] + box[3]) * scale));
  return right > left && bottom > top ? [left, top, right - left, bottom - top] : null;
}

/** a ring around `at`, drawn into a picture of the frame */
export function drawRing(ctx: CanvasRenderingContext2D, at: Point, scale: number, color: string) {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.strokeStyle = color;
  ctx.lineWidth = STROKE;
  ctx.beginPath();
  ctx.arc(at[0], at[1], RING, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.restore();
}

/** Where the outline of `box` goes on a picture that is `scale` picture pixels to a CSS pixel,
 * `width` by `height`: the middle of a stroke that lies inside the box and inside the picture.
 * An element wider than the screen is still framed on the sides the picture has, where a stroke
 * around the box would fall off them. Null when none of the box is in the picture. */
export function outlineOf(
  box: Box,
  scale: number,
  width: number,
  height: number,
): [x: number, y: number, w: number, h: number] | null {
  const half = (STROKE * scale) / 2;
  const left = Math.max(0, box[0] * scale) + half;
  const top = Math.max(0, box[1] * scale) + half;
  const right = Math.min(width, (box[0] + box[2]) * scale) - half;
  const bottom = Math.min(height, (box[1] + box[3]) * scale) - half;
  return right > left && bottom > top ? [left, top, right - left, bottom - top] : null;
}

/** an outline round the element standing at `box`, drawn into a picture of the frame; false when
 * the element is not in the picture and nothing was drawn */
export function drawOutline(ctx: CanvasRenderingContext2D, box: Box, scale: number, color: string): boolean {
  const at = outlineOf(box, scale, ctx.canvas.width, ctx.canvas.height);
  if (!at) return false;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = STROKE * scale;
  ctx.strokeRect(...at);
  ctx.restore();
  return true;
}

/**
 * How a mark's picture joins the box: the elements it is the picture of, what was drawn on it,
 * and the chip it stands behind. `named` are the elements the mark took in and `added` those of
 * them that went into the box as chips of their own.
 *
 * The picture is tied only when every element it took in is new to the box. One already waiting
 * was picked at another time and may have a picture of its own: tying this one to it would put it
 * ahead of the first, taking its chip and its number, and on another page with the same layout the
 * selector is another element's altogether. Such a picture goes in as a plain one.
 */
export function markTie(
  mark: Mark,
  named: readonly { selector: string }[],
  added: readonly { selector: string; key: string }[],
): { shows?: string[]; drawn?: "ring"; after?: string } {
  const [first, ...rest] = added;
  const fresh = first !== undefined && added.length === named.length;
  return {
    ...(fresh ? { shows: added.map((a) => a.selector) } : {}),
    ...(mark.kind === "point" ? { drawn: "ring" as const } : {}),
    ...(fresh && !rest.length ? { after: first.key } : {}),
  };
}

/** whether the page names the same elements under a mark as it did before, in the same order: it
 * does not when the page has moved under the mark in between */
export function sameElements(a: readonly PickedElement[], b: readonly PickedElement[]): boolean {
  return a.length === b.length && a.every((el, i) => el.selector === b[i]?.selector);
}
