import { describe, expect, test } from "bun:test";
import { held, parsePlace, placeOf, placeText } from "./shotDisc.ts";

describe("the picture's disc over the phone's preview", () => {
  test("a drag keeps it inside the preview", () => {
    expect(held(100, 200, 390, 791)).toEqual([100, 200]);
    expect(held(-40, -40, 390, 791)).toEqual([12, 12]);
    expect(held(900, 900, 390, 791)).toEqual([334, 735]);
  });

  test("let go, it rests against the nearer side at the height it was left", () => {
    expect(placeOf(60, 12, 390, 791)).toEqual({ side: "left", at: 0 });
    expect(placeOf(250, 735, 390, 791)).toEqual({ side: "right", at: 1 });
    expect(placeOf(173, 373.5, 390, 791)).toEqual({ side: "right", at: 0.5 });
    // the middle goes right: its own middle is what is compared
    expect(placeOf(172, 373.5, 390, 791).side).toBe("left");
  });

  test("a preview too short to move in has one height", () => {
    expect(placeOf(10, 30, 390, 60)).toEqual({ side: "left", at: 0 });
  });

  test("a place is stored as one word, and what was stored is a place or nothing", () => {
    expect(placeText({ side: "left", at: 0.25 })).toBe("left:0.250");
    expect(parsePlace(placeText({ side: "right", at: 0.78 }))).toEqual({ side: "right", at: 0.78 });
    expect(parsePlace("left:7")).toEqual({ side: "left", at: 1 });
    expect(parsePlace("top:0.5")).toBeUndefined();
    expect(parsePlace("left")).toBeUndefined();
    expect(parsePlace("left:")).toBeUndefined();
    expect(parsePlace("[object Object]")).toBeUndefined();
    expect(parsePlace(null)).toBeUndefined();
  });
});
