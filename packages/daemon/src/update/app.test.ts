import { describe, expect, test } from "bun:test";
import { appSource, manifestVersion } from "./app.ts";

const MANIFEST = `version: 0.31.0
files:
  - url: Toyon-arm64.zip
    sha512: abc==
    size: 123
path: Toyon-arm64.zip
sha512: abc==
releaseDate: '2026-12-20T10:00:00.000Z'
`;

describe("manifestVersion", () => {
  test("reads the release's version, quoted or not", () => {
    expect(manifestVersion(MANIFEST)).toBe("0.31.0");
    expect(manifestVersion("version: '0.31.0-rc.1'\npath: x\n")).toBe("0.31.0-rc.1");
  });

  test("a file that is not a manifest names no version", () => {
    expect(manifestVersion("<html>Not Found</html>")).toBeNull();
    expect(manifestVersion("releaseVersion: 9.9.9\n")).toBeNull();
  });
});

describe("appSource", () => {
  test("the newest release is what its manifest says", async () => {
    const source = appSource("0.30.0", true, async () => ({ text: MANIFEST }));
    expect((await source.latest()).version).toBe("0.31.0");
    expect(await source.name()).toBe("https://github.com/toyon-dev/toyon/releases");
  });

  test("a release with no manifest yet is nothing newer, and is not a failure to reach the host", async () => {
    const source = appSource("0.30.0", true, async () => "missing");
    expect((await source.latest()).version).toBe("0.30.0");
  });

  test("a host that does not answer is no answer", async () => {
    const source = appSource("0.30.0", true, async () => null);
    expect((await source.latest()).version).toBeNull();
  });

  test("nothing is installed from here, and a build with no signature says it stays as it is", async () => {
    const signed = appSource("0.30.0", true, async () => null);
    expect(signed.blocked("0.31.0")).toContain("The Mac app installs it");
    expect(signed.command("0.31.0")).toBeNull();
    expect(signed.restart).toBeNull();
    expect(appSource("0.30.0", false, async () => null).blocked("0.31.0")).toBe(
      "This build is not signed, so it does not update itself.",
    );
  });
});
