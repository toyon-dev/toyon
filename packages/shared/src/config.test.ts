import { describe, expect, test } from "bun:test";
import {
  keepsCopiesApart,
  previewProc,
  runFrom,
  runInput,
  runRemotes,
  runRerun,
  runSetup,
  runStill,
  runStopMs,
  runTeardown,
  runView,
} from "./config.ts";

describe("run entries", () => {
  test("the short form has no source, setup, teardown or remotes", () => {
    expect(runFrom("vite")).toBeUndefined();
    expect(runSetup("vite")).toEqual([]);
    expect(runTeardown("vite")).toEqual([]);
    expect(runRemotes("vite")).toEqual({});
  });

  test("the long form carries each as written", () => {
    const e = {
      cmd: "uvicorn app.main:app",
      from: "copy" as const,
      setup: ["uv sync"],
      teardown: ["dropdb x"],
      remotes: { stage: "https://api.stage.example.com" },
    };
    expect(runFrom(e)).toBe("copy");
    expect(runSetup(e)).toEqual(["uv sync"]);
    expect(runTeardown(e)).toEqual(["dropdb x"]);
    expect(runRemotes(e)).toEqual({ stage: "https://api.stage.example.com" });
  });

  test("a proc is a page unless the long form says a terminal", () => {
    expect(runView("vite")).toBe("page");
    expect(runView({ cmd: "vite" })).toBe("page");
    expect(runView({ cmd: "vite", view: "page" })).toBe("page");
    expect(runView({ cmd: "cargo run", view: "terminal" })).toBe("terminal");
  });

  test("only a terminal command is run again, unless it says it watches the files itself", () => {
    expect(runRerun("vite")).toBe(false);
    expect(runRerun({ cmd: "vite" })).toBe(false);
    expect(runRerun({ cmd: "cargo run", view: "terminal" })).toBe(true);
    expect(runRerun({ cmd: "cargo watch -x run", view: "terminal", rerun: false })).toBe(false);
  });

  test("a still is the path the long form names", () => {
    expect(runStill("vite")).toBeUndefined();
    expect(runStill({ cmd: "bun preview.ts" })).toBeUndefined();
    expect(runStill({ cmd: "bun preview.ts", still: "/still.png" })).toBe("/still.png");
  });

  test("an input is the path the long form names", () => {
    expect(runInput("vite")).toBeUndefined();
    expect(runInput({ cmd: "bun preview.ts", still: "/still.png" })).toBeUndefined();
    expect(runInput({ cmd: "bun preview.ts", still: "/still.png", input: "/input" })).toBe("/input");
  });

  test("a command's stop time is the one its long form wrote, in milliseconds", () => {
    expect(runStopMs("vite")).toBeUndefined();
    expect(runStopMs({ cmd: "vite" })).toBeUndefined();
    expect(runStopMs({ cmd: "./emulator.sh", stopTimeout: "15s" })).toBe(15_000);
    expect(runStopMs({ cmd: "./emulator.sh", stopTimeout: "0.5m" })).toBe(30_000);
  });

  test("the preview is the one named, else web, else the first", () => {
    expect(previewProc(["api", "web"], undefined)).toBe("web");
    expect(previewProc(["api", "web"], "api")).toBe("api");
    expect(previewProc(["api", "worker"], "nope")).toBe("api");
    expect(previewProc([], undefined)).toBeUndefined();
  });
});

describe("keepsCopiesApart", () => {
  test("reads the worktree variable off the top-level steps, every command, and a proc's own setup and teardown", () => {
    expect(keepsCopiesApart({ run: { web: "vite" } })).toBe(false);
    expect(keepsCopiesApart({ run: { web: "vite" }, setup: ['createdb "app_$TOYON_WORKTREE"'] })).toBe(true);
    expect(keepsCopiesApart({ run: { web: "DATABASE_URL=app_$TOYON_WORKTREE vite" } })).toBe(true);
    expect(keepsCopiesApart({ run: { api: { cmd: "a", setup: ['createdb "app_$TOYON_WORKTREE"'] } } })).toBe(true);
    expect(keepsCopiesApart({ run: { api: { cmd: "a", teardown: ['dropdb "app_$TOYON_WORKTREE"'] } } })).toBe(true);
  });
});
