// The preview's picture, once the page has drawn it (bridge/src/shot.ts): onto a canvas to be
// ringed or cut, back to a file for the chat box, and what the renderer said it left out.

/** a picture as a canvas, to draw on or cut from */
export async function canvasOf(blob: Blob): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    return canvas;
  } finally {
    bitmap.close();
  }
}

/** the rectangle `rect` of a picture as a picture of its own, or the whole of it when there is none */
export function cut(canvas: HTMLCanvasElement, rect: [x: number, y: number, w: number, h: number] | null) {
  if (!rect) return canvas;
  const [x, y, w, h] = rect;
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  out.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, w, h);
  return out;
}

/** a picture as the file the composer takes */
export const pngOf = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("could not encode the picture"))), "image/png"),
  );

/** what each of the renderer's codes means for someone looking at the picture; a code with no
 * line here changed nothing a person would see */
const LEFT_OUT: Readonly<Record<string, string>> = {
  "iframe-cross-origin": "a frame from another site",
  "iframe-failed": "a frame",
  "image-fallback": "an image that could not be fetched",
  "canvas-tainted": "a canvas holding an image from another site",
  "backdrop-filter-failed": "a backdrop blur",
  "pseudo-failed": "some generated content",
  "svg-defs-failed": "part of an svg",
};

/** what a picture leaves out of the page as it stands on screen, each thing once, in words */
export function leftOutParts(warnings: readonly string[]): string[] {
  return [...new Set(warnings.map((w) => LEFT_OUT[w]).filter((p): p is string => !!p))];
}

/** The line said with a picture that is not the page as it stands on screen, or null when it is.
 * The page drew the picture from its own markup, and what it could not read it left a hole for:
 * said, so nobody reads the hole as a bug in the page. */
export function leftOut(warnings: readonly string[]): string | null {
  const parts = leftOutParts(warnings);
  return parts.length ? `not in the picture: ${parts.join(", ")}` : null;
}
