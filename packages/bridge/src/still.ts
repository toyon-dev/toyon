// A canvas as it stands in the frame being shown, for the picture of the page (shot.ts).
//
// A WebGL canvas holds what was drawn on it only until the browser has shown it: read after that
// it is empty, unless its context was made to keep its buffer, which a game engine's is not. The
// renderer reads a canvas whenever its walk of the page reaches it, so of a game that draws in
// every second frame it mostly reads nothing. A still is the canvas read at the one point it is
// sure to hold a frame it drew: after the page's frame callbacks, before the browser shows the
// result.

/** How long a canvas that reads empty has to be drawn on: long enough for one drawn ten times a
 * second. Every picture of a page with an empty canvas on screen waits this long, so it is no
 * longer than that. A canvas drawn only when something changes (a map at rest) is not drawn on in
 * that time and is left out, as is one that is truly empty: nothing tells the two apart without
 * making a context on the canvas, which would take it from the page. */
const STILL_MAX_MS = 100;
/** the side of the square a canvas is drawn down to, to see whether it holds anything */
const PROBE = 32;

/** Whether pixels read off a canvas are what one holds once its frame has been shown: one colour
 * throughout, and that colour black, clear or (from a context with no alpha) solid. A frame that
 * is really all black reads the same, and waiting for another one changes nothing in the picture. */
export function cleared(px: ArrayLike<number>): boolean {
  if (px[0] !== 0 || px[1] !== 0 || px[2] !== 0 || (px[3] !== 0 && px[3] !== 255)) return false;
  for (let i = 4; i < px.length; i += 4)
    if (px[i] !== 0 || px[i + 1] !== 0 || px[i + 2] !== 0 || px[i + 3] !== px[3]) return false;
  return true;
}

/** The end of the next frame: every frame callback of the page has run and the browser has not
 * yet shown what they drew. That is where a resize observer hears of an element it was given
 * earlier in the same frame, so one is given the root from a frame callback. Given it from here,
 * where the last one was heard, it would hear nothing until a frame later, and the browser tells
 * the page of that as an error. */
function frameEnd(): Promise<void> {
  return new Promise((resolve) => {
    const seen = new ResizeObserver(() => done());
    const done = () => {
      clearTimeout(late);
      seen.disconnect();
      resolve();
    };
    // a root that takes no room is never reported
    const late = setTimeout(done, 100);
    requestAnimationFrame(() => seen.observe(document.documentElement));
  });
}

/** whether a canvas is in the picture: it takes room, and unless the whole page is drawn, some of
 * that room is on screen */
function drawn(canvas: HTMLCanvasElement, full: boolean): boolean {
  if (!canvas.width || !canvas.height) return false;
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return false;
  const { clientWidth, clientHeight } = document.documentElement;
  return full || (r.right > 0 && r.bottom > 0 && r.left < clientWidth && r.top < clientHeight);
}

/**
 * A still of every canvas in the picture that holds something, as a PNG address, keyed by the
 * canvas. One that reads empty is read again at the end of each frame until it has been drawn on
 * or its time is up. A canvas with no still is the renderer's to read: one that stayed empty, and
 * one holding an image from another site, which the page may not read and the renderer says so.
 */
export async function stills(full: boolean): Promise<Map<Element, string>> {
  const out = new Map<Element, string>();
  let empty = [...document.querySelectorAll("canvas")].filter((canvas) => drawn(canvas, full));
  if (!empty.length) return out;
  const small = document.createElement("canvas");
  small.width = small.height = PROBE;
  const probe = small.getContext("2d", { willReadFrequently: true });
  if (!probe) return out;
  const copies = new Map<HTMLCanvasElement, HTMLCanvasElement>();
  const from = performance.now();
  for (;;) {
    // all of it in one go, with nothing awaited: the frame is shown when this returns
    empty = empty.filter((canvas) => {
      try {
        probe.clearRect(0, 0, PROBE, PROBE);
        probe.drawImage(canvas, 0, 0, PROBE, PROBE);
        if (cleared(probe.getImageData(0, 0, PROBE, PROBE).data)) return true;
        const copy = document.createElement("canvas");
        copy.width = canvas.width;
        copy.height = canvas.height;
        copy.getContext("2d")?.drawImage(canvas, 0, 0);
        copies.set(canvas, copy);
      } catch {
        // holds an image from another site: the renderer's to report
      }
      return false;
    });
    // a tab nobody is looking at is shown no frames, and its timers run a second apart
    if (!empty.length || document.visibilityState === "hidden" || performance.now() - from > STILL_MAX_MS) break;
    await frameEnd();
  }
  for (const [canvas, copy] of copies) out.set(canvas, copy.toDataURL("image/png"));
  return out;
}

/** A still as the element that stands for its canvas in the picture: an image of the canvas's own
 * pixels, in the box the canvas takes on the page. */
export function standIn(canvas: HTMLCanvasElement, still: string): HTMLImageElement {
  const img = document.createElement("img");
  img.src = still;
  img.width = canvas.width;
  img.height = canvas.height;
  img.style.width = `${canvas.offsetWidth}px`;
  img.style.height = `${canvas.offsetHeight}px`;
  img.style.boxSizing = "border-box";
  return img;
}
