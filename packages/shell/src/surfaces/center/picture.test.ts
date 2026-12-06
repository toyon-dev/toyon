import { describe, expect, test } from "bun:test";
import { leftOut } from "./picture.ts";

describe("what a picture of the preview left out", () => {
  test("nothing said for a picture that is the page", () => {
    expect(leftOut([])).toBeNull();
  });

  test("a hole is named for what should have been in it, each once", () => {
    expect(leftOut(["iframe-cross-origin", "image-fallback", "iframe-cross-origin"])).toBe(
      "not in the picture: a frame from another site, an image that could not be fetched",
    );
  });

  test("a code that changes nothing a person would see is not said", () => {
    expect(leftOut(["raster-clamp", "reconcile-risk"])).toBeNull();
    expect(leftOut(["shrink-failed", "canvas-tainted"])).toBe(
      "not in the picture: a canvas holding an image from another site",
    );
  });
});
