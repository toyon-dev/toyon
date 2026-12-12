// What a release of the Mac app carries beside Electron: the packed Toyon in npm's layout, the
// bun it runs on, ripgrep and the terminal library it loads, a git for a Mac that has none, two
// small commands in front of them, and the licences of all of it. Assembled for one kind of chip
// into dist/desktop/resources/<arch>, which electron-builder copies into the bundle's Resources.
//
// Nothing here is compiled: every program is fetched built, for the chip asked for, and checked
// against a pin before it is used. So an Intel bundle is assembled on an Apple silicon machine
// the same way as its own.

import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import cli from "../packages/cli/package.json" with { type: "json" };
import { type Arch, GIT, gitUrl, MIN_MACOS } from "./desktop-pins.ts";
import { keepsGit } from "./desktop-trim.ts";

export interface ResourceRoots {
  /** the repository */
  root: string;
  /** the folder to fill: dist/desktop/resources/<arch> */
  out: string;
}

/** fetched files are kept here between runs, named by what they are checked against */
const CACHE = join(homedir(), ".cache", "toyon-app");

class ResourceError extends Error {}
const fail = (message: string): never => {
  throw new ResourceError(message);
};

const digest = (file: string, kind: "sha256" | "sha512", as: "hex" | "base64"): string =>
  createHash(kind).update(readFileSync(file)).digest(as);

/** A file from the network, kept in the cache once it has matched its pin. A cached copy that no
 * longer matches is fetched again; a fetched one that does not match stops the build. */
async function fetched(url: string, name: string, matches: (file: string) => boolean): Promise<string> {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, name);
  if (existsSync(file) && matches(file)) return file;
  console.log(`desktop: fetching ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) fail(`${url} answered ${res.status}`);
  const part = `${file}.part`;
  await Bun.write(part, res);
  if (!matches(part)) {
    rmSync(part, { force: true });
    fail(`${url} does not match its pinned checksum`);
  }
  renameSync(part, file);
  return file;
}

function sh(file: string, args: string[]): string {
  const r = Bun.spawnSync([file, ...args], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) fail(`${file} ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString();
}

/** an archive unpacked into a folder of its own, which the caller removes */
function unpacked(archive: string): string {
  const dir = mkdtempSync(join(tmpdir(), "toyon-desktop-"));
  sh("/usr/bin/tar", ["-xzf", archive, "-C", dir]);
  return dir;
}

/** An npm package's files for one platform, as the lockfile pins it: the registry's tarball,
 * checked against the integrity bun.lock records for that exact version. */
async function npmPackage(root: string, name: string): Promise<{ dir: string; version: string }> {
  const lock = readFileSync(join(root, "bun.lock"), "utf8");
  const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const m = new RegExp(`"${escaped}": \\["${escaped}@([^"]+)",.*"sha512-([^"]+)"\\]`).exec(lock);
  if (!m) return fail(`bun.lock has no ${name}`);
  const [, version, integrity] = m as unknown as [string, string, string];
  const base = name.split("/").at(-1);
  const archive = await fetched(
    `https://registry.npmjs.org/${name}/-/${base}-${version}.tgz`,
    `${name.replace("/", "+")}-${version}.tgz`,
    (file) => digest(file, "sha512", "base64") === integrity,
  );
  return { dir: join(unpacked(archive), "package"), version };
}

/** every file under a folder, as paths relative to it; a symlink is one entry and is not followed */
function walk(dir: string, at = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
    const rel = at === "" ? entry.name : `${at}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(dir, rel));
    else out.push(rel);
  }
  return out;
}

/** a program the Mac runs directly: a Mach-O file, one chip's or several in one */
function isProgram(file: string): boolean {
  if (lstatSync(file).isSymbolicLink()) return false;
  const head = Buffer.alloc(4);
  const fd = openSync(file, "r");
  const read = readSync(fd, head, 0, 4, 0);
  closeSync(fd);
  if (read < 4) return false;
  // one chip's program as it sits on disk, or several chips' in one file
  const magic = head.toString("hex");
  return magic === "cffaedfe" || magic === "cafebabe";
}

const CHIP: Record<Arch, string> = { arm64: "arm64", x64: "x86_64" };

/** Every program in the folder is for the chip asked for, and runs on the oldest macOS the app
 * claims. A stray one would pass every other check here and fail on the first Mac of the other
 * kind, or on an older system, where nobody building it would see. */
function checkPrograms(dir: string, arch: Arch): string[] {
  const programs = walk(dir).filter((rel) => isProgram(join(dir, rel)));
  const [major = 0, minor = 0] = MIN_MACOS.split(".").map(Number);
  for (const rel of programs) {
    const file = join(dir, rel);
    const chips = sh("/usr/bin/lipo", ["-archs", file]).trim();
    if (chips !== CHIP[arch]) fail(`${rel} is for ${chips}, and this bundle is for ${CHIP[arch]}`);
    const build = Bun.spawnSync(["/usr/bin/vtool", "-show-build", file], { stdout: "pipe", stderr: "ignore" });
    // no vtool on this machine: the chip is still checked, and the release job has Xcode's tools
    if (build.exitCode !== 0) continue;
    const m = /minos (\d+)\.(\d+)/.exec(build.stdout.toString());
    if (m && (Number(m[1]) > major || (Number(m[1]) === major && Number(m[2]) > minor))) {
      fail(`${rel} needs macOS ${m[1]}.${m[2]}, and the app says it runs on ${MIN_MACOS}`);
    }
  }
  return programs;
}

/** the packed Toyon, laid out as the npm package is so the daemon and the CLI find their
 * neighbours the way they do there (daemon core/assets.ts, cli layout.ts) */
function layToyon(r: ResourceRoots): void {
  const dist = join(r.root, "packages", "cli", "dist");
  if (!existsSync(join(dist, "daemon.js"))) fail("nothing is packed: run `bun scripts/pack.ts` first");
  const toyon = join(r.out, "toyon");
  cpSync(dist, join(toyon, "dist"), {
    recursive: true,
    // the hidden helper's executable is the npm package's; the app is its own executable
    filter: (src) => !src.endsWith("/helper-stub"),
  });
  const manifest = { name: "toyon", version: cli.version, private: true, type: "module" };
  writeFileSync(join(toyon, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** where a package this checkout installed lives, through bun's links */
const installed = (root: string, name: string): string =>
  realpathSync(join(root, "packages", "cli", "node_modules", name));

/** the two packages the daemon's bundle leaves outside itself, since each finds a file beside
 * its own source at run time: the terminal library its compiled half, ripgrep its program */
async function layModules(r: ResourceRoots, arch: Arch, notices: Notice[]): Promise<void> {
  const modules = join(r.out, "toyon", "node_modules");
  const pty = installed(r.root, "bun-pty");
  const ptyOut = join(modules, "bun-pty");
  for (const part of ["package.json", "src", "LICENSE"]) cpSync(join(pty, part), join(ptyOut, part), { recursive: true });
  // it ships every platform's compiled half in one package: this bundle takes its chip's alone
  const half = arch === "arm64" ? "librust_pty_arm64.dylib" : "librust_pty.dylib";
  const release = join("rust-pty", "target", "release");
  mkdirSync(join(ptyOut, release), { recursive: true });
  cpSync(join(pty, release, half), join(ptyOut, release, half));
  notices.push({ name: "bun-pty", version: cli.dependencies["bun-pty"], licence: "MIT", from: join(pty, "LICENSE") });

  const rg = installed(r.root, "@vscode/ripgrep");
  const rgOut = join(modules, "@vscode", "ripgrep");
  for (const part of ["package.json", "lib", "LICENSE"]) cpSync(join(rg, part), join(rgOut, part), { recursive: true });
  const platform = `@vscode/ripgrep-darwin-${arch}`;
  const program = await npmPackage(r.root, platform);
  cpSync(program.dir, join(modules, platform), { recursive: true });
  chmodSync(join(modules, platform, "bin", "rg"), 0o755);
  rmSync(dirname(program.dir), { recursive: true, force: true });
  notices.push({ name: "ripgrep", version: `as @vscode/ripgrep ${program.version}`, licence: "MIT", from: join(rg, "LICENSE") });
}

/** bun for the chip, and the two commands in front of the bundle's tools */
async function layBin(r: ResourceRoots, arch: Arch, notices: Notice[]): Promise<void> {
  const bin = join(r.out, "bin");
  mkdirSync(bin, { recursive: true });
  const bun = await npmPackage(r.root, `@oven/bun-darwin-${arch === "arm64" ? "aarch64" : "x64"}`);
  if (bun.version !== cli.dependencies.bun) fail(`bun.lock pins bun ${bun.version}, and the CLI asks for ${cli.dependencies.bun}`);
  cpSync(join(bun.dir, "bin", "bun"), join(bin, "bun"));
  chmodSync(join(bin, "bun"), 0o755);
  rmSync(dirname(bun.dir), { recursive: true, force: true });
  const ours = join(r.root, "packages", "desktop", "electron", "resources");
  for (const command of ["toyon", "git"]) {
    cpSync(join(ours, "bin", command), join(bin, command));
    chmodSync(join(bin, command), 0o755);
  }
  notices.push({ name: "Bun", version: bun.version, licence: "MIT, with parts under LGPL-2 and others", from: join(ours, "licenses", "bun-LICENSE.txt") });
}

/** git, from GitHub's portable build, less everything that is not git (desktop-trim.ts) */
async function layGit(r: ResourceRoots, arch: Arch, notices: Notice[]): Promise<void> {
  const asset = GIT.assets[arch];
  const archive = await fetched(gitUrl(arch), asset.name, (file) => digest(file, "sha256", "hex") === asset.sha256);
  const all = unpacked(archive);
  const git = join(r.out, "git");
  for (const rel of walk(all)) {
    const from = join(all, rel);
    const link = lstatSync(from).isSymbolicLink() ? readlinkSync(from) : null;
    if (!keepsGit(rel, link)) continue;
    const to = join(git, rel);
    mkdirSync(dirname(to), { recursive: true });
    if (link !== null) symlinkSync(link, to);
    else cpSync(from, to);
  }
  rmSync(all, { recursive: true, force: true });
  // A new repository's first branch is main, as the shell says it is. git's own default is still
  // master, and a Mac with no git has no settings of its own to say otherwise.
  const config = join(git, "etc", "gitconfig");
  writeFileSync(config, `${readFileSync(config, "utf8").trimEnd()}\n\n[init]\n  defaultBranch = main\n`);
  const ours = join(r.root, "packages", "desktop", "electron", "resources", "licenses", "git-COPYING");
  notices.push({
    name: "Git",
    version: `${GIT.version} (dugite-native ${GIT.build})`,
    licence: "GPL-2.0",
    from: ours,
    source: `${GIT.source}, built by the recipe at ${GIT.recipe}`,
  });
}

interface Notice {
  name: string;
  version: string;
  licence: string;
  /** the licence's text */
  from: string;
  /** where the exact source is, for a licence that asks for it */
  source?: string;
}

/** each licence's text beside the programs it covers, and one file that says which is which */
function layNotices(r: ResourceRoots, notices: Notice[]): void {
  const licenses = join(r.out, "licenses");
  mkdirSync(licenses, { recursive: true });
  const lines = [
    "Toyon for Mac includes these programs, each under its own licence. The licence texts are in",
    "the licenses folder beside this file. Electron's own, and Chromium's, are at the top of the",
    "app's Resources folder.",
    "",
  ];
  for (const n of notices) {
    const file = `${n.name.toLowerCase()}.txt`;
    cpSync(n.from, join(licenses, file));
    lines.push(`${n.name} ${n.version}`, `  Licence: ${n.licence} (licenses/${file})`);
    if (n.source) lines.push(`  Source: ${n.source}`);
    lines.push("");
  }
  writeFileSync(join(r.out, "THIRD-PARTY-NOTICES.txt"), lines.join("\n"));
}

/** Fill `out` for one chip. Answers the programs in it, as paths under `out`, which is what has
 * to be signed. */
export async function assemble(r: ResourceRoots, arch: Arch): Promise<string[]> {
  try {
    rmSync(r.out, { recursive: true, force: true });
    mkdirSync(r.out, { recursive: true });
    const notices: Notice[] = [];
    layToyon(r);
    await layModules(r, arch, notices);
    await layBin(r, arch, notices);
    await layGit(r, arch, notices);
    layNotices(r, notices);
    const programs = checkPrograms(r.out, arch);
    console.log(`desktop: ${relative(r.root, r.out)} holds ${programs.length} programs for ${CHIP[arch]}`);
    return programs;
  } catch (e) {
    if (e instanceof ResourceError) {
      console.error(`desktop: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}
