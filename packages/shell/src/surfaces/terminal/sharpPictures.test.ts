import { describe, expect, test } from "bun:test";
import { ImageAddon } from "@xterm/addon-image";
import { type Dims, density, inDevicePixels, sharpPictures } from "./sharpPictures.ts";

const DIMS: Dims = {
  css: { canvas: { width: 800, height: 600 }, cell: { width: 8, height: 15 } },
  device: { canvas: { width: 1600, height: 1200 }, cell: { width: 16, height: 30 } },
};

/** an add-on shaped like the real one where this reaches into it, on a screen twice as dense */
function fake(measured = true) {
  const dims = measured ? DIMS : undefined;
  class Renderer {
    get dimensions() {
      return dims;
    }
    get cellSize() {
      return this.dimensions?.css.cell;
    }
  }
  const renderer = new Renderer();
  const added: unknown[] = [];
  const iip = {
    // fits to 40 cells across, as a header's `width=40` does
    _resize(w: number, h: number): [number, number] {
      const rw = 40 * (renderer.dimensions?.css.cell.width ?? 0);
      return [rw, (h * rw) / w];
    },
  };
  const addon = {
    _renderer: renderer,
    _storage: { addImage: (img: unknown) => void added.push(img) },
    _handlers: new Map([["iip", iip]]),
    reported: 0,
    _xtermGraphicsAttributes() {
      this.reported = renderer.dimensions?.css.canvas.width ?? 0;
      return true;
    },
  };
  return { addon, renderer, iip, added };
}

const load = (addon: object, grow?: Parameters<typeof sharpPictures>[1]) =>
  sharpPictures(addon as unknown as ImageAddon, grow);

describe("pictures at the device's resolution", () => {
  test("the add-on is handed the device's sizes under the name it reads", () => {
    expect(inDevicePixels(DIMS).css).toEqual(DIMS.device);
    expect(inDevicePixels(DIMS).device).toEqual(DIMS.device);
    expect(density(DIMS)).toEqual([2, 2]);
    expect(density(undefined)).toEqual([1, 1]);
  });

  test("the renderer measures in device pixels, cell size included", () => {
    const { addon, renderer } = fake();
    expect(load(addon)).toBe(true);
    expect(renderer.dimensions?.css.canvas).toEqual({ width: 1600, height: 1200 });
    expect(renderer.cellSize).toEqual({ width: 16, height: 30 });
  });

  test("an inline image is fitted in CSS pixels and kept twice as dense", () => {
    const { addon, iip } = fake();
    load(addon);
    // 40 cells of 8 CSS pixels, so 320 across on the page and 640 in the bitmap
    expect(iip._resize(786, 1704)).toEqual([640, (1704 * 320 * 2) / 786]);
  });

  test("the canvas size a program is told stays in CSS pixels", () => {
    const { addon } = fake();
    load(addon);
    addon._xtermGraphicsAttributes();
    expect(addon.reported).toBe(800);
  });

  test("a sixel's canvas is grown to the density; a fitted bitmap passes as it is", () => {
    const { addon, added } = fake();
    const grows: unknown[] = [];
    load(addon, (img, by) => {
      grows.push(by);
      return img;
    });
    const sixel = { getContext() {} };
    const bitmap = { width: 640, height: 1387 };
    addon._storage.addImage(sixel);
    addon._storage.addImage(bitmap);
    expect(grows).toEqual([[2, 2]]);
    expect(added).toEqual([sixel, bitmap]);
  });

  test("before the terminal has measured itself there is nothing to scale by", () => {
    const { addon, renderer, iip } = fake(false);
    load(addon);
    expect(renderer.dimensions).toBeUndefined();
    expect(iip._resize(100, 50)).toEqual([0, 0]);
  });

  test("an add-on built another way is left alone", () => {
    const { addon, renderer } = fake();
    addon._handlers.clear();
    expect(load(addon)).toBe(false);
    expect(renderer.dimensions?.css.canvas.width).toBe(800);
  });

  test("the add-on Toyon ships is built the way this expects", () => {
    // what the shim finds before a terminal is opened: the storage and renderer come with one
    const addon = new ImageAddon() as unknown as { _handlers?: Map<string, unknown> };
    expect(addon._handlers instanceof Map).toBe(true);
    expect(typeof (ImageAddon.prototype as unknown as Record<string, unknown>)._xtermGraphicsAttributes).toBe(
      "function",
    );
  });
});
