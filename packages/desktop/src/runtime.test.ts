import { describe, expect, test } from "bun:test";
import { locateRuntime, readBuild } from "./runtime.ts";

describe("readBuild", () => {
  test("a package with no block is an unsigned release", () => {
    expect(readBuild({ name: "toyon" })).toEqual({ signed: false, smoke: false, dev: null });
    expect(readBuild(null)).toEqual({ signed: false, smoke: false, dev: null });
  });

  test("reads the flags and a checkout's runtime", () => {
    const build = readBuild({
      toyon: { signed: true, smoke: true, dev: { bun: "/b/bun", cli: "/c/cli.ts", port: 4190, home: "/h", url: "" } },
    });
    expect(build).toEqual({
      signed: true,
      smoke: true,
      dev: { bun: "/b/bun", cli: "/c/cli.ts", home: "/h", port: 4190, url: null, agentsFrom: null },
    });
  });

  test("a dev block that names no bun or no CLI is not one", () => {
    expect(readBuild({ toyon: { dev: { bun: "/b/bun" } } }).dev).toBeNull();
  });
});

describe("locateRuntime", () => {
  const res = "/Applications/Toyon.app/Contents/Resources";

  test("a release runs the bun and the CLI inside the bundle", () => {
    expect(locateRuntime(res, readBuild({}))).toEqual({
      bun: `${res}/bin/bun`,
      cli: `${res}/toyon/dist/cli.js`,
      bundleBin: `${res}/bin`,
    });
  });

  test("a build from a checkout runs what it was told to, and offers no tools", () => {
    const build = readBuild({ toyon: { dev: { bun: "/b/bun", cli: "/c/cli.ts" } } });
    expect(locateRuntime(res, build)).toEqual({ bun: "/b/bun", cli: "/c/cli.ts", bundleBin: null });
  });
});
