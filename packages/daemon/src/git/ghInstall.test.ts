import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserError } from "../core/errors.ts";
import { assetMb, fetchGh, GH_PIN, type GhAsset, ghAsset, ghUrl, ownedGhVersion } from "./ghInstall.ts";

let dir: string;
let binDir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "toyon-gh-"));
  binDir = join(dir, "bin");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** a release as GitHub lays one out: one folder named for itself, the program at bin/gh in it.
 * The program is a script that answers `--version`, so what was unpacked can be run. */
function release(version: string): { bytes: Uint8Array; asset: GhAsset } {
  const src = join(dir, `src-${version}`);
  const top = `gh_${version}_test`;
  mkdirSync(join(src, top, "bin"), { recursive: true });
  writeFileSync(join(src, top, "bin", "gh"), `#!/bin/sh\necho "gh version ${version} (2026-01-01)"\n`);
  writeFileSync(join(src, top, "LICENSE"), "MIT\n");
  const archive = join(dir, `gh-${version}.tar.gz`);
  const r = Bun.spawnSync(["tar", "-czf", archive, "-C", src, top]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  const bytes = new Uint8Array(readFileSync(archive));
  return {
    bytes,
    asset: {
      name: `gh-${version}.tar.gz`,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
    },
  };
}

const serving = (bytes: Uint8Array, status = 200) =>
  (async () => new Response(bytes.buffer as ArrayBuffer, { status })) as unknown as typeof fetch;

describe("ghAsset", () => {
  test("one file for each kind of machine Toyon runs on, and none for the rest", () => {
    expect(ghAsset("darwin", "arm64")?.name).toBe(`gh_${GH_PIN.version}_macOS_arm64.zip`);
    expect(ghAsset("darwin", "x64")?.name).toBe(`gh_${GH_PIN.version}_macOS_amd64.zip`);
    expect(ghAsset("linux", "arm64")?.name).toBe(`gh_${GH_PIN.version}_linux_arm64.tar.gz`);
    expect(ghAsset("linux", "x64")?.name).toBe(`gh_${GH_PIN.version}_linux_amd64.tar.gz`);
    expect(ghAsset("win32", "x64")).toBeNull();
    expect(ghAsset("linux", "riscv64")).toBeNull();
  });

  test("every pin is a whole sha256, a size, and a file of its own release", () => {
    for (const asset of Object.values(GH_PIN.assets)) {
      expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(assetMb(asset)).toBeGreaterThan(5);
      expect(ghUrl(asset)).toBe(`https://github.com/cli/cli/releases/download/v${GH_PIN.version}/${asset.name}`);
    }
  });
});

describe("fetchGh", () => {
  test("a download that matches its checksum leaves a gh that runs, and nothing else", async () => {
    const { bytes, asset } = release("9.9.9");
    const file = await fetchGh({ binDir, asset, fetch: serving(bytes) });
    expect(file).toBe(join(binDir, "gh"));
    expect(statSync(file).mode & 0o111).not.toBe(0);
    expect(await ownedGhVersion(binDir)).toBe("9.9.9");
    expect(readdirSync(binDir)).toEqual(["gh"]);
  });

  test("a download that does not match is refused, and no gh is left", async () => {
    const { bytes, asset } = release("9.9.9");
    const wrong = { ...asset, sha256: "0".repeat(64) };
    const refused = fetchGh({ binDir, asset: wrong, fetch: serving(bytes) });
    await expect(refused).rejects.toThrow(new UserError("the download did not match its checksum"));
    expect(readdirSync(binDir)).toEqual([]);
  });

  test("a gh that is there is kept when its replacement is refused, and replaced when it is not", async () => {
    const old = release("1.0.0");
    await fetchGh({ binDir, asset: old.asset, fetch: serving(old.bytes) });
    const next = release("2.0.0");
    await expect(
      fetchGh({ binDir, asset: { ...next.asset, sha256: "0".repeat(64) }, fetch: serving(next.bytes) }),
    ).rejects.toThrow("checksum");
    expect(await ownedGhVersion(binDir)).toBe("1.0.0");
    await fetchGh({ binDir, asset: next.asset, fetch: serving(next.bytes) });
    expect(await ownedGhVersion(binDir)).toBe("2.0.0");
    expect(readdirSync(binDir)).toEqual(["gh"]);
  });

  test("a refusal from the server is said with its status", async () => {
    const { asset } = release("9.9.9");
    const refused = fetchGh({ binDir, asset, fetch: serving(new Uint8Array(), 404) });
    await expect(refused).rejects.toThrow(new UserError("the download failed (404)"));
    expect(existsSync(join(binDir, "gh"))).toBe(false);
  });

  test("a network that is not there is said in its own words", async () => {
    const { asset } = release("9.9.9");
    const down = (async () => {
      throw new Error("unable to connect");
    }) as unknown as typeof fetch;
    await expect(fetchGh({ binDir, asset, fetch: down })).rejects.toThrow(
      new UserError("the download failed (unable to connect)"),
    );
  });

  test("a machine GitHub builds nothing for is told to install gh", async () => {
    await expect(fetchGh({ binDir, asset: null })).rejects.toThrow(
      new UserError("Toyon has no GitHub CLI for this kind of machine. Install gh, then try again."),
    );
  });
});

describe("ownedGhVersion", () => {
  test("null where Toyon fetched none", async () => {
    expect(await ownedGhVersion(binDir)).toBeNull();
  });
});
