// Images on their way into a message: pulled out of a paste or drop, downscaled to the models'
// long-edge ceiling, and re-encoded when the original is a format or size the daemon refuses.

import { IMAGE_MAX_BYTES, IMAGE_MAX_EDGE, IMAGE_MIME_TYPES, type ImageMimeType } from "@toyon/shared";

const ACCEPTED = new Set<string>(IMAGE_MIME_TYPES);

/** the name a browser gives the pasteboard's picture when nothing copied had one: a screenshot, an
 * image copied off a page. Chromium and Gecko write image.png; WebKit writes one per encoding the
 * pasteboard holds. A file copied in Finder keeps its own name. */
const PLACEHOLDER_NAME = /^image\.[a-z0-9]+$/i;

const isPlaceholder = (f: File) => PLACEHOLDER_NAME.test(f.name);

/** whether two entries are one file listed twice: a browser that fills both `items` and `files`,
 * or lists a copied file under two flavours, hands the same file over under the same name */
const sameEntry = (a: File, b: File) =>
  a === b || (a.name === b.name && a.size === b.size && a.type === b.type && a.lastModified === b.lastModified);

/**
 * The image files in a paste, in the order the OS lists them, with each picture once. A pasteboard
 * holds one picture, and a browser can list it several times: WebKit offers a screenshot as
 * image.png and image.tiff, and a file copied in Finder arrives under its own name beside the
 * browser's own rendering of it, called image.png. The copied file is what was meant, and one
 * placeholder is the picture; the first in a format the daemon takes, so nothing is re-encoded
 * that need not be.
 */
export function imageFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const listed: File[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const f = item.getAsFile();
    if (f) listed.push(f);
  }
  // Safari fills files but not items for some drops
  if (listed.length === 0) for (const f of Array.from(dt.files ?? [])) if (f.type.startsWith("image/")) listed.push(f);
  const out: File[] = [];
  for (const f of listed) if (!out.some((seen) => sameEntry(seen, f))) out.push(f);
  const named = out.filter((f) => !isPlaceholder(f));
  if (named.length > 0) return named;
  const one = out.find((f) => ACCEPTED.has(f.type)) ?? out[0];
  return one ? [one] : [];
}

/** everything else the OS handed over: a file copied in Finder or dragged in arrives here, and is
 * attached as a file whatever it holds. The browser never exposes its path, so a file that happens
 * to live in the worktree still cannot become an @ reference; a copy of it travels instead. */
export function otherFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out: File[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== "file" || item.type.startsWith("image/")) continue;
    const f = item.getAsFile();
    if (f) out.push(f);
  }
  if (out.length === 0) for (const f of Array.from(dt.files ?? [])) if (!f.type.startsWith("image/")) out.push(f);
  return out;
}

/** a file's text, or null when it is not text at all, or is more than `max` bytes. Decoded
 * strictly, so a binary comes back null rather than as a screen of replacement characters. */
export async function readText(file: File, max: number): Promise<string | null> {
  if (file.size > max) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return null;
  }
}

const SVG_MIME = "image/svg+xml";
/** the long edge a small drawing is raised to: an icon drawn at its own 24px is a smudge to a
 * model, and a vector costs nothing to draw larger */
const SVG_MIN_EDGE = 512;
/** what a drawing with neither a size nor a viewBox is laid out in, as a browser does */
const SVG_DEFAULT = { width: 300, height: 150 };

/** CSS px to each unit that means a size off the page; em, ex and % mean nothing without one */
const PX_PER: Record<string, number> = {
  "": 1,
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
};

function lengthPx(value: string | null): number | null {
  const m = /^\s*\+?(\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(value ?? "");
  const px = m ? Number(m[1]) * (PX_PER[m[2]!.toLowerCase()] ?? 0) : 0;
  return px > 0 && Number.isFinite(px) ? px : null;
}

/**
 * The pixels an svg is drawn into, and the viewBox that fills them, from what its root says.
 * A drawing with only a viewBox has no size of its own, which is where the decoders stop: one
 * refuses it and another draws nothing. Its viewBox is its size here, a missing side follows the
 * viewBox's shape, and the long edge lands between SVG_MIN_EDGE and the models' ceiling.
 */
export function svgRaster(root: { width: string | null; height: string | null; viewBox: string | null }): {
  width: number;
  height: number;
  viewBox: string;
} {
  const box = (root.viewBox ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const boxed = box.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0;
  const shape = boxed ? box[3]! / box[2]! : null;
  let width = lengthPx(root.width);
  let height = lengthPx(root.height);
  if (shape) {
    if (!width && !height) width = box[2]!;
    width ??= height! / shape;
    height ??= width * shape;
  }
  width ??= SVG_DEFAULT.width;
  height ??= SVG_DEFAULT.height;
  const edge = Math.max(width, height);
  const scale = Math.min(Math.max(edge, SVG_MIN_EDGE), IMAGE_MAX_EDGE) / edge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    // without one, a new size would crop or pad the drawing instead of scaling it
    viewBox: boxed ? box.join(" ") : `0 0 ${width} ${height}`,
  };
}

/** An svg as pixels. No decoder takes the file itself in every browser, so its root is given the
 * size it is wanted at and the drawing goes through an image element. */
async function drawSvg(file: File): Promise<ImageBitmap> {
  const root = new DOMParser().parseFromString(await file.text(), SVG_MIME).documentElement;
  if (root.localName !== "svg") throw new Error("not an svg");
  const size = svgRaster({
    width: root.getAttribute("width"),
    height: root.getAttribute("height"),
    viewBox: root.getAttribute("viewBox"),
  });
  root.setAttribute("width", String(size.width));
  root.setAttribute("height", String(size.height));
  root.setAttribute("viewBox", size.viewBox);
  const img = new Image();
  // a data URL and not a blob's: WebKit taints a canvas drawn from a blob svg holding a foreignObject
  img.src = `data:${SVG_MIME};charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.getContext("2d")!.drawImage(img, 0, 0, size.width, size.height);
  return createImageBitmap(canvas);
}

async function decode(file: File): Promise<ImageBitmap> {
  try {
    return await (file.type === SVG_MIME ? drawSvg(file) : createImageBitmap(file));
  } catch {
    throw new Error(`${file.name || "image"}: not a readable image`);
  }
}

function encode(bitmap: ImageBitmap, scale: number, mime: ImageMimeType): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("could not encode image"))), mime, 0.9),
  );
}

/** an image ready to upload: the bytes the daemon takes, and what its chip and its ref say */
export interface PreparedImage {
  blob: Blob;
  name: string;
  mimeType: ImageMimeType;
  width: number;
  height: number;
}

/** a file as the daemon wants it: within IMAGE_MAX_EDGE and IMAGE_MAX_BYTES, in a format the
 * models accept. Originals that already qualify go through untouched (a re-encode of a
 * screenshot only loses quality); the rest are drawn down and saved as PNG, or JPEG when the
 * source was one, since a photo re-encoded as PNG balloons. */
export async function prepareImage(file: File): Promise<PreparedImage> {
  const bitmap = await decode(file);
  try {
    const edge = Math.max(bitmap.width, bitmap.height);
    let blob: Blob = file;
    let mimeType = file.type;
    let width = bitmap.width;
    let height = bitmap.height;
    if (!ACCEPTED.has(mimeType) || edge > IMAGE_MAX_EDGE || file.size > IMAGE_MAX_BYTES) {
      const target: ImageMimeType = mimeType === "image/jpeg" ? "image/jpeg" : "image/png";
      let scale = Math.min(1, IMAGE_MAX_EDGE / edge);
      blob = await encode(bitmap, scale, target);
      // a huge PNG can still be over the byte cap at the edge ceiling; step down until it fits
      while (blob.size > IMAGE_MAX_BYTES && scale > 0.1) {
        scale *= 0.7;
        blob = await encode(bitmap, scale, target);
      }
      if (blob.size > IMAGE_MAX_BYTES) throw new Error(`${file.name || "image"}: too large even after downscaling`);
      mimeType = target;
      width = Math.max(1, Math.round(bitmap.width * scale));
      height = Math.max(1, Math.round(bitmap.height * scale));
    }
    return {
      blob,
      name: file.name || `pasted.${mimeType === "image/jpeg" ? "jpg" : "png"}`,
      mimeType: mimeType as ImageMimeType,
      width,
      height,
    };
  } finally {
    bitmap.close();
  }
}
