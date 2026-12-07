// The image add-on measures in CSS pixels: its canvas, the cells a picture covers and the bitmap
// it keeps are all sized that way, so on a dense screen a picture is drawn at a fraction of the
// device's pixels and stretched to fit, and a screenshot's text is unreadable. The add-on has no
// option for it. Every size it uses is read off one getter on its renderer, so that getter is
// answered in device pixels here, and the same arithmetic then gives a canvas, cells and bitmaps
// at the screen's own resolution. The stylesheet lays the larger canvas out at the screen's size.
//
// What a program sees stays in CSS pixels, the unit of the terminal's other size reports: a size
// asked for in a picture's header, the canvas size the add-on reports, and a sixel's own pixels.
//
// This reaches into the add-on's private parts, so its version is pinned in package.json. Against
// a build shaped otherwise nothing is touched, and pictures are drawn as the add-on draws them.

import type { ImageAddon } from "@xterm/addon-image";

interface Size {
  width: number;
  height: number;
}

/** the part of xterm's render dimensions the add-on reads */
export interface Dims {
  css: { canvas: Size; cell: Size };
  device: { canvas: Size; cell: Size };
}

type Picture = HTMLCanvasElement | ImageBitmap;

/** the add-on's own parts this reaches for; none is in its typings */
interface Inner {
  _renderer?: object;
  _storage?: { addImage(img: Picture): void };
  _handlers?: Map<string, { _resize?(w: number, h: number): [number, number] }>;
  _xtermGraphicsAttributes?(params: (number | number[])[]): boolean;
}

/** `d` as the add-on is handed it: the device's sizes under the name it reads */
export function inDevicePixels<D extends Dims>(d: D): D {
  return { ...d, css: { ...d.css, canvas: d.device.canvas, cell: d.device.cell } };
}

/** Device pixels per CSS pixel, across and down. Read off the cells and not the window: the
 * renderer rounds a cell to whole device pixels, and a picture has to cover whole cells. */
export function density(d: Dims | undefined): [number, number] {
  if (!d || !(d.css.cell.width > 0) || !(d.css.cell.height > 0)) return [1, 1];
  return [d.device.cell.width / d.css.cell.width, d.device.cell.height / d.css.cell.height];
}

/** a sixel's canvas at the device's density, its pixels kept square-edged as a sixel's are */
function grown(img: HTMLCanvasElement, [x, y]: [number, number]): HTMLCanvasElement {
  if (x === 1 && y === 1) return img;
  const out = img.ownerDocument.createElement("canvas");
  out.width = Math.round(img.width * x);
  out.height = Math.round(img.height * y);
  const ctx = out.getContext("2d");
  if (!ctx) return img;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, out.width, out.height);
  return out;
}

/** Makes a loaded add-on draw at the device's resolution. False when the add-on is not built the
 * way this expects, and nothing was changed. */
export function sharpPictures(addon: ImageAddon, grow: typeof grown = grown): boolean {
  const inner = addon as unknown as Inner;
  const { _renderer: renderer, _storage: storage } = inner;
  const iip = inner._handlers?.get("iip");
  const read = renderer && Object.getOwnPropertyDescriptor(Object.getPrototypeOf(renderer), "dimensions")?.get;
  const resize = iip?._resize;
  const report = inner._xtermGraphicsAttributes;
  if (!renderer || !storage || !iip || !read || !resize || !report) return false;

  const real = (): Dims | undefined => read.call(renderer);
  // up for the length of a call whose answer is in CSS pixels
  let plain = false;
  const inCss = <T>(f: () => T): T => {
    plain = true;
    try {
      return f();
    } finally {
      plain = false;
    }
  };
  Object.defineProperty(renderer, "dimensions", {
    configurable: true,
    get: () => {
      const d = real();
      return d && !plain ? inDevicePixels(d) : d;
    },
  });
  // the canvas size a program asks for before it draws a sixel
  inner._xtermGraphicsAttributes = (params) => inCss(() => report.call(addon, params));
  // an inline image is fitted as its header asks, in cells and CSS pixels, and kept that many
  // times denser
  iip._resize = (w, h) => {
    const [rw, rh] = inCss(() => resize.call(iip, w, h));
    const [x, y] = density(real());
    return [rw * x, rh * y];
  };
  // a sixel arrives as a canvas of its own pixels, an inline image as a bitmap already fitted
  const add = storage.addImage.bind(storage);
  storage.addImage = (img) => add("getContext" in img ? grow(img, density(real())) : img);
  return true;
}
