import { expect, test } from "bun:test";
import { cleared } from "./still.ts";

const px = (...colours: [number, number, number, number][]) => colours.flat();

test("a canvas whose frame has been shown reads as one clear or solid black", () => {
  expect(cleared(px([0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]))).toBe(true);
  // a context made without alpha is cleared to black it cannot see through
  expect(cleared(px([0, 0, 0, 255], [0, 0, 0, 255]))).toBe(true);
});

test("a canvas holding a frame does not", () => {
  // a game clears to a colour of its own before it draws anything
  expect(cleared(px([18, 20, 28, 255], [18, 20, 28, 255]))).toBe(false);
  expect(cleared(px([0, 0, 0, 0], [0, 0, 0, 0], [242, 140, 51, 255]))).toBe(false);
  // black ink on a clear ground: the colour is the same throughout and the alpha is not
  expect(cleared(px([0, 0, 0, 0], [0, 0, 0, 255], [0, 0, 0, 0]))).toBe(false);
  expect(cleared(px([0, 0, 0, 128], [0, 0, 0, 128]))).toBe(false);
});
