import { describe, expect, test } from "bun:test";
import { units } from "./tied.ts";

const pick = (selector: string, key = selector) => ({ kind: "pick" as const, selector, key });
const image = (key: string, shows?: string[]) => ({ kind: "image" as const, key, ...(shows ? { shows } : {}) });
const paste = (key: string) => ({ kind: "paste" as const, key });
type Item = ReturnType<typeof pick> | ReturnType<typeof image> | ReturnType<typeof paste>;

/** the chips by their keys: an element with its picture as `element+picture` */
const drawn = (list: Item[]) =>
  units(list).map((u) => (u.kind === "shot" ? `${u.pick.key}+${u.image.key}` : u.item.key));

describe("the chips a message's attachments are drawn as", () => {
  test("an element and the picture taken with it are one chip, where the element stands", () => {
    expect(drawn([paste("p"), pick("#buy"), image("i1", ["#buy"]), paste("q")])).toEqual(["p", "#buy+i1", "q"]);
    // wherever the picture is in the list
    expect(drawn([pick("#buy"), paste("p"), image("i1", ["#buy"])])).toEqual(["#buy+i1", "p"]);
    expect(drawn([image("i1", ["#buy"]), pick("#buy")])).toEqual(["#buy+i1"]);
  });

  test("a picture taken with several elements is nobody's picture: each stays a chip of its own", () => {
    expect(drawn([pick("#a"), pick("#b"), image("i1", ["#a", "#b"])])).toEqual(["#a", "#b", "i1"]);
  });

  test("a picture whose element is gone, or that was taken with none, is a plain picture", () => {
    expect(drawn([image("i1", ["#buy"]), paste("p")])).toEqual(["i1", "p"]);
    expect(drawn([pick("#buy"), image("i1"), image("i2", [])])).toEqual(["#buy", "i1", "i2"]);
  });

  test("one picture to an element and one element to a picture, the first of each that fits", () => {
    // a second picture of the same element
    expect(drawn([pick("#buy"), image("i1", ["#buy"]), image("i2", ["#buy"])])).toEqual(["#buy+i1", "i2"]);
    // a box given back twice holds two elements under one selector
    expect(drawn([pick("#buy", "k1"), pick("#buy", "k2"), image("i1", ["#buy"])])).toEqual(["k1+i1", "k2"]);
    expect(drawn([pick("#buy", "k1"), image("i1", ["#buy"]), pick("#buy", "k2"), image("i2", ["#buy"])])).toEqual([
      "k1+i1",
      "k2+i2",
    ]);
  });

  test("a list with no pictures of the preview is drawn as it is", () => {
    expect(drawn([pick("#a"), paste("p"), image("i1")])).toEqual(["#a", "p", "i1"]);
    expect(drawn([])).toEqual([]);
  });
});
