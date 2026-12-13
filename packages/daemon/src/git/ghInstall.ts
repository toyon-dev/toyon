// The GitHub CLI for a machine that has none: GitHub's own release, fetched when someone asks to
// sign in and kept at `<home>/bin/gh`. That folder is last on the PATH the daemon hands its
// children (core/bin.ts), so a `gh` the person installed is the one that runs wherever there is
// one, and without one the daemon, its agents and the terminal pane all find this.
//
// gh is not on npm, so it is pinned here by the checksum its release publishes beside each file,
// as the Mac app's git is. GitHub signs and notarizes the Mac builds; nothing is re-signed.

import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { UserError } from "../core/errors.ts";
import { run } from "./exec.ts";
import { GH_ENV } from "./gh.ts";

export interface GhAsset {
  name: string;
  sha256: string;
  /** the download's size, for saying how big it is before it arrives */
  bytes: number;
}

/** the release, and its file for each machine Toyon runs on; the checksums are the ones in the
 * release's own `gh_<version>_checksums.txt` */
export const GH_PIN = {
  version: "2.107.0",
  assets: {
    "darwin-arm64": {
      name: "gh_2.107.0_macOS_arm64.zip",
      sha256: "91e143fc21df77ec3130b7e68711f71075dd6aae330296f25fc8819a2f574fbe",
      bytes: 14_294_049,
    },
    "darwin-x64": {
      name: "gh_2.107.0_macOS_amd64.zip",
      sha256: "fdaeb8bc75e2af94ef5beb57723c9d7521e546070479dffa370f98de95f006be",
      bytes: 15_907_589,
    },
    "linux-arm64": {
      name: "gh_2.107.0_linux_arm64.tar.gz",
      sha256: "2aa49071b5cc4665ae6f3af7d513f874fa9a648daf0aa4107f0630444ffbca1f",
      bytes: 13_842_874,
    },
    "linux-x64": {
      name: "gh_2.107.0_linux_amd64.tar.gz",
      sha256: "3ff57ee1d323cf8ccb836f8fa4e59b9490aec0ebf596478e90f2ddd796bbb270",
      bytes: 15_217_140,
    },
  } as Record<string, GhAsset>,
} as const;

/** the release's file for this kind of machine, or null where GitHub builds none Toyon pins */
export function ghAsset(platform: string = process.platform, arch: string = process.arch): GhAsset | null {
  return GH_PIN.assets[`${platform}-${arch}`] ?? null;
}

export const ghUrl = (asset: GhAsset): string =>
  `https://github.com/cli/cli/releases/download/v${GH_PIN.version}/${asset.name}`;

/** the size to say, in whole megabytes */
export const assetMb = (asset: GhAsset): number => Math.round(asset.bytes / 1_000_000);

/** a release this size arrives in seconds; ten minutes covers a line slow enough to still finish */
const FETCH_MS = 10 * 60_000;

/** macOS's own tar reads a zip as well as a tarball. A GNU tar that someone put ahead of it on
 * PATH does not, so the Mac's is named; elsewhere every release is a tarball and any tar will do. */
const TAR = process.platform === "darwin" ? "/usr/bin/tar" : "tar";

export interface FetchGh {
  /** where `gh` goes: the daemon's own bin folder */
  binDir: string;
  /** this machine's file; null says GitHub builds none for it */
  asset?: GhAsset | null;
  url?: string;
  fetch?: typeof fetch;
  /** the sign-in was taken back while this ran */
  signal?: AbortSignal;
}

/** Fetch the pinned gh into `<binDir>/gh` and answer that path. The download, the folder it is
 * unpacked into and the program all stay in `binDir`: the last step is then a rename inside one
 * folder, so a gh that is running is replaced whole or not at all, and nothing sits in the cache
 * folder, which is swept at every start. Whatever went wrong is said in words for the person. */
export async function fetchGh(o: FetchGh): Promise<string> {
  const asset = o.asset === undefined ? ghAsset() : o.asset;
  if (!asset) throw new UserError("Toyon has no GitHub CLI for this kind of machine. Install gh, then try again.");
  const part = join(o.binDir, `.gh-${GH_PIN.version}.part`);
  const unpack = join(o.binDir, ".gh-unpack");
  const signal = o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(FETCH_MS)]) : AbortSignal.timeout(FETCH_MS);
  try {
    await mkdir(o.binDir, { recursive: true });
    await rm(unpack, { recursive: true, force: true });
    let res: Response;
    try {
      res = await (o.fetch ?? fetch)(o.url ?? ghUrl(asset), { redirect: "follow", signal });
    } catch (e) {
      throw new UserError(`the download failed (${e instanceof Error ? e.message : String(e)})`);
    }
    if (!res.ok) throw new UserError(`the download failed (${res.status})`);
    try {
      await Bun.write(part, res);
    } catch (e) {
      throw new UserError(`the download failed (${e instanceof Error ? e.message : String(e)})`);
    }
    const sum = createHash("sha256")
      .update(await readFile(part))
      .digest("hex");
    if (sum !== asset.sha256) throw new UserError("the download did not match its checksum");
    await mkdir(unpack);
    const r = await run(TAR, ["-xf", part, "-C", unpack], o.binDir, undefined, { timeoutMs: 60_000 });
    if (!r.ok) throw new UserError(`the download failed (${r.err.split("\n")[0] || "it would not unpack"})`);
    // every release is one folder named for itself, with the program at bin/gh inside it
    const [top] = await readdir(unpack);
    const program = join(unpack, top ?? "", "bin", "gh");
    await chmod(program, 0o755).catch(() => {
      throw new UserError("the download failed (it holds no gh)");
    });
    const file = join(o.binDir, "gh");
    await rename(program, file);
    return file;
  } finally {
    await rm(part, { force: true });
    await rm(unpack, { recursive: true, force: true });
  }
}

/** the version of the gh Toyon fetched into `binDir`, or null when it holds none that answers */
export async function ownedGhVersion(binDir: string): Promise<string | null> {
  const r = await run(join(binDir, "gh"), ["--version"], homedir(), GH_ENV, { timeoutMs: 5000 });
  return r.ok ? (/gh version (\S+)/.exec(r.out)?.[1] ?? null) : null;
}
