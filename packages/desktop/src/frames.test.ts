import { describe, expect, test } from "bun:test";
import { LostFrames } from "./frames.ts";

const HOME = "http://w3.toyon.localhost:10001";
const SIGN_IN = "https://accounts.example.com/authorize?client=1";

describe("LostFrames", () => {
  test("a frame is known by the origin it was first opened at, wherever it goes after", () => {
    const frames = new LostFrames();
    expect(frames.landed(2, `${HOME}/`)).toBeNull();
    expect(frames.failed(2, SIGN_IN, -27)).toEqual({ t: "lost", home: HOME, url: SIGN_IN, refused: true });
  });

  test("a page that refused to be framed is told from one that did not answer", () => {
    const frames = new LostFrames();
    frames.landed(2, `${HOME}/`);
    expect(frames.failed(2, "https://gone.example.com/", -105)).toMatchObject({ refused: false });
    expect(frames.failed(2, SIGN_IN, -27)).toMatchObject({ refused: true });
  });

  test("a blank frame that shows a page again is said once", () => {
    const frames = new LostFrames();
    frames.landed(2, `${HOME}/`);
    frames.failed(2, SIGN_IN, -27);
    expect(frames.landed(2, `${HOME}/dashboard`)).toEqual({ t: "found", home: HOME });
    expect(frames.landed(2, `${HOME}/settings`)).toBeNull();
  });

  test("a frame whose first page failed is known by the address it was opened at", () => {
    const frames = new LostFrames();
    expect(frames.failed(4, `${HOME}/`, -102)).toEqual({ t: "lost", home: HOME, url: `${HOME}/`, refused: false });
    expect(frames.landed(4, `${HOME}/`)).toEqual({ t: "found", home: HOME });
  });

  test("each frame keeps its own origin", () => {
    const frames = new LostFrames();
    frames.landed(2, `${HOME}/`);
    frames.landed(3, "http://w4.toyon.localhost:10002/");
    expect(frames.failed(3, SIGN_IN, -27)).toMatchObject({ home: "http://w4.toyon.localhost:10002" });
  });

  test("a frame with no web address yet is not one to speak of", () => {
    const frames = new LostFrames();
    expect(frames.landed(2, "about:blank")).toBeNull();
    expect(frames.failed(2, "about:blank", -27)).toBeNull();
    expect(frames.failed(2, SIGN_IN, -27)).toMatchObject({ home: "https://accounts.example.com" });
  });

  test("the shell loading again forgets every frame it had", () => {
    const frames = new LostFrames();
    frames.landed(2, `${HOME}/`);
    frames.failed(2, SIGN_IN, -27);
    frames.reset();
    expect(frames.landed(2, "http://w9.toyon.localhost:10009/")).toBeNull();
    expect(frames.failed(2, SIGN_IN, -27)).toMatchObject({ home: "http://w9.toyon.localhost:10009" });
  });
});
