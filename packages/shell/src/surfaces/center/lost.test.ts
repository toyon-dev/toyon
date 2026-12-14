import { describe, expect, test } from "bun:test";
import type { AppPageNote } from "@toyon/shared";
import { type LostFrames, lostAfter, lostPicture, lostText, without } from "./lost.ts";

const HOME = "http://w3.toyon.localhost:10001";
const SIGN_IN = "https://accounts.example.com/authorize?client=1";
const frameOf = (home: string) => (home === HOME ? "a" : null);
const refused: AppPageNote = { t: "lost", home: HOME, url: SIGN_IN, refused: true };

describe("lostAfter", () => {
  test("a frame that went to a page that refused is kept with where it went", () => {
    expect(lostAfter({}, refused, frameOf)).toEqual({ a: { url: SIGN_IN, refused: true } });
  });

  test("a note about a frame this tab does not have changes nothing", () => {
    const lost: LostFrames = {};
    expect(lostAfter(lost, { ...refused, home: "http://w9.toyon.localhost:10009" }, frameOf)).toBe(lost);
  });

  test("the preview's own server not answering is the boot pane's to say", () => {
    const lost: LostFrames = {};
    expect(lostAfter(lost, { t: "lost", home: HOME, url: `${HOME}/`, refused: false }, frameOf)).toBe(lost);
  });

  test("a frame with a page on it again is let go", () => {
    const lost = lostAfter({}, refused, frameOf);
    expect(lostAfter(lost, { t: "found", home: HOME }, frameOf)).toEqual({});
  });

  test("a note that changes nothing gives the same object back", () => {
    const lost: LostFrames = {};
    expect(lostAfter(lost, { t: "found", home: HOME }, frameOf)).toBe(lost);
    expect(lostAfter(lost, { t: "window-closed" }, frameOf)).toBe(lost);
    expect(without(lost, "a")).toBe(lost);
  });
});

describe("what is said of a lost preview", () => {
  test("a page that refused: its host, and the window as the way on", () => {
    const text = lostText({ url: SIGN_IN, refused: true });
    expect(text).toStartWith("accounts.example.com cannot be shown inside the preview.");
    expect(text).toContain("open it in a window");
  });

  test("a page that did not load is not said to have refused", () => {
    expect(lostText({ url: "https://gone.example.com/x", refused: false })).toBe(
      "the preview went to gone.example.com, which did not load",
    );
  });

  test("the agent is told where the preview went, in words that end its sentence", () => {
    const why = `There is no picture: ${lostPicture({ url: SIGN_IN, refused: true })}.`;
    expect(why).toContain("accounts.example.com, which cannot be shown in a frame");
    expect(why.length).toBeLessThan(200);
    expect(lostPicture({ url: "https://gone.example.com/x", refused: false })).toBe(
      "the preview went to gone.example.com, which did not load",
    );
  });
});
