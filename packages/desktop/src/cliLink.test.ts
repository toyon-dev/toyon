import { describe, expect, test } from "bun:test";
import { linkDialog, linkOffered, linkOnce, readOutcome } from "./cliLink.ts";
import type { Build } from "./runtime.ts";

const release: Build = { signed: true, smoke: false, dev: null };

describe("linkOffered", () => {
  test("a release in an Applications folder offers the item", () => {
    expect(linkOffered(release, true, true)).toBe(true);
  });

  test("a copy run from its disk image does not: the link would die with that path", () => {
    expect(linkOffered(release, true, false)).toBe(false);
  });

  test("a build from a checkout and a smoke build do not", () => {
    const dev = { bun: "/b", cli: "/c", home: null, port: null, url: null, agentsFrom: null };
    expect(linkOffered({ ...release, dev }, true, true)).toBe(false);
    expect(linkOffered({ ...release, smoke: true }, true, true)).toBe(false);
    expect(linkOffered(release, false, true)).toBe(false);
  });
});

describe("linkOnce", () => {
  const run = async (offered: boolean, triedBefore: boolean) => {
    const did: string[] = [];
    let tried = triedBefore;
    await linkOnce({
      offered,
      tried: () => tried,
      mark: () => {
        tried = true;
        did.push("mark");
      },
      make: async () => {
        did.push("make");
        return { kind: "made", path: "/opt/homebrew/bin/toyon" };
      },
      log: (line) => did.push(line),
    });
    return did;
  };

  test("the first start makes the link, marked as tried before it is made", async () => {
    expect(await run(true, false)).toEqual(["mark", "make", "toyon command: made at /opt/homebrew/bin/toyon"]);
  });

  test("a later start leaves things as the person has them", async () => {
    expect(await run(true, true)).toEqual([]);
  });

  test("a copy the item is not offered from never makes one, and is not marked", async () => {
    expect(await run(false, false)).toEqual([]);
  });
});

describe("readOutcome", () => {
  test("the result is the last line the command printed", () => {
    expect(readOutcome('a profile said hello\n{"kind":"made","path":"/opt/homebrew/bin/toyon"}\n')).toEqual({
      kind: "made",
      path: "/opt/homebrew/bin/toyon",
    });
  });

  test("nothing printed, an error line or an unknown result is no result", () => {
    expect(readOutcome("")).toBeNull();
    expect(readOutcome("toyon: could not make the link")).toBeNull();
    expect(readOutcome('{"kind":"removed"}')).toBeNull();
  });
});

describe("linkDialog", () => {
  test("a new link says where it is and that a new Terminal window sees it", () => {
    const d = linkDialog({ kind: "made", path: "/opt/homebrew/bin/toyon" });
    expect(d.detail).toContain("/opt/homebrew/bin/toyon");
    expect(d.detail).toContain("new Terminal window");
    expect(d.copy).toBeNull();
  });

  test("another install is named with the command that removes it", () => {
    const at = "/opt/homebrew/bin/toyon";
    expect(linkDialog({ kind: "foreign", path: at, from: "npm" }).detail).toContain("npm uninstall -g toyon");
    expect(linkDialog({ kind: "foreign", path: at, from: "bun" }).detail).toContain("bun remove -g toyon");
    expect(linkDialog({ kind: "foreign", path: at, from: "other" }).detail).toContain("Remove or rename it");
  });

  test("only the line to paste is given to copy", () => {
    const line = 'sudo ln -sf "/Applications/Toyon.app/Contents/Resources/bin/toyon" "/usr/local/bin/toyon"';
    const d = linkDialog({ kind: "manual", line });
    expect(d.copy).toBe(line);
    expect(d.detail.endsWith(line)).toBe(true);
  });
});
