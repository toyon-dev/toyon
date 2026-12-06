// Where the picture's disc rests over the phone's preview. It lies over someone else's app, so it
// can be moved off whatever it covers: dragged anywhere, let go, and it comes to rest against the
// nearer side edge at the height it was left.

/** the disc's rest: which edge it is against, and how far down the room it has, from 0 to 1 */
export type Place = { side: "left" | "right"; at: number };

/** the disc's width and height: a finger's target */
export const DISC = 44;
/** the gap it keeps from the preview's edges */
export const GAP = 12;
/** how far a press travels before it is a drag and no longer a tap */
export const DRAG_MIN = 6;

/** low on the right, over the thumb, clear of most apps' own bottom bars */
export const DEFAULT_PLACE: Place = { side: "right", at: 0.78 };

const within = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max));

/** the disc's corner kept inside a preview `w` by `h` while it is dragged */
export function held(x: number, y: number, w: number, h: number): [number, number] {
  return [within(x, GAP, w - DISC - GAP), within(y, GAP, h - DISC - GAP)];
}

/** where a disc let go with its corner at `x`, `y` comes to rest */
export function placeOf(x: number, y: number, w: number, h: number): Place {
  const room = h - DISC - 2 * GAP;
  return {
    side: x + DISC / 2 < w / 2 ? "left" : "right",
    at: room > 0 ? within((y - GAP) / room, 0, 1) : 0,
  };
}

/** a place as it is stored: the side and the share, as one word */
export const placeText = (p: Place): string => `${p.side}:${p.at.toFixed(3)}`;

/** what was stored, if it is a place */
export function parsePlace(raw: string | null): Place | undefined {
  const [side, share] = (raw ?? "").split(":");
  const at = Number(share);
  if ((side !== "left" && side !== "right") || share === undefined || share === "" || !Number.isFinite(at))
    return undefined;
  return { side, at: within(at, 0, 1) };
}
