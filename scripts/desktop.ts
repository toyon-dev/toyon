#!/usr/bin/env bun
// The Mac app (packages/desktop), built from this checkout:
//
//   bun scripts/desktop.ts main              the main process, bundled into dist/desktop/app
//   bun scripts/desktop.ts dev  [dev flags]  that, run under the installed Electron, unpackaged
//   bun scripts/desktop.ts resources         what a release carries beside Electron: the packed
//                                            Toyon, bun, git and the rest, in dist/desktop/resources
//   bun scripts/desktop.ts pack [flags]      all of it, packed into dist/desktop/out by electron-builder
//
// --dev      a build that runs this checkout's CLI under this bun, in place of a bundled Toyon,
//            under a bundle id of its own
// --home D   (dev) the daemon's home folder, in place of ~/.toyon
// --port N   (dev) the daemon's port, in place of 4141
//            (its agent adapters are linked from ~/.toyon/agents, as scripts/dev.sh does)
// --url U    (dev) a shell already being served, shown as it is with no daemon started for it
// --smoke    a build for the smoke test: a debugging port is allowed, and its window stays hidden
// --dir      pack the .app alone, with no disk image or archive
// --arch A   arm64 or x64; this machine's when not given
// --all      (resources, pack) both chips in one run, as a release is built
// --signed   sign with the Developer ID in CSC_LINK and CSC_KEY_PASSWORD and have Apple notarise
//            it (APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER); every other pack is ad hoc
// --no-pack  (resources, pack) use the Toyon already packed in packages/cli/dist, and build none
//
// Electron lives in packages/desktop/electron, a folder outside the workspace with its own
// lockfile, so an install of the repository never downloads it. Install it there first.

import { cpSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { APP_BUNDLE_ID, APP_DEV_BUNDLE_ID } from "../packages/shared/src/daemon.ts";
import cli from "../packages/cli/package.json" with { type: "json" };
import type { Build } from "../packages/desktop/src/runtime.ts";
import type { Arch } from "./desktop-pins.ts";
import { assemble } from "./desktop-resources.ts";

const root = resolve(import.meta.dir, "..");
const electronDir = join(root, "packages", "desktop", "electron");
const appDir = join(root, "dist", "desktop", "app");
const outDir = join(root, "dist", "desktop", "out");

const [verb, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(`--${name}`);
const value = (name: string): string | null => {
  const at = rest.indexOf(`--${name}`);
  return at === -1 ? null : (rest[at + 1] ?? null);
};

function fail(message: string): never {
  console.error(`desktop: ${message}`);
  process.exit(1);
}

function needElectron(): void {
  if (existsSync(join(electronDir, "node_modules", "electron", "package.json"))) return;
  fail("Electron is not installed. Run `bun install` in packages/desktop/electron first.");
}

/** the `toyon` block the app reads at start (packages/desktop/src/runtime.ts) */
function buildBlock(): Build {
  const port = value("port");
  // a port alone would be a second daemon over the person's own home: its state, its pid file
  if (port && !value("home")) fail("--port needs --home, so the daemon it starts has a home of its own");
  const agents = join(homedir(), ".toyon", "agents");
  return {
    signed: flag("signed"),
    smoke: flag("smoke"),
    dev:
      flag("dev") || verb === "dev"
        ? {
            // the bun running this script, by its real path: a Homebrew link moves on an upgrade
            bun: realpathSync(process.execPath),
            cli: join(root, "packages", "cli", "src", "cli.ts"),
            home: value("home") ? resolve(value("home") as string) : null,
            port: port ? Number(port) : null,
            url: value("url"),
            agentsFrom: value("home") && existsSync(agents) ? agents : null,
          }
        : null,
  };
}

/** the main process as one file, with the package.json Electron and electron-builder read */
async function main(): Promise<void> {
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });
  const built = await Bun.build({
    entrypoints: [join(electronDir, "main.ts")],
    outdir: appDir,
    naming: "main.js",
    target: "node",
    format: "cjs",
    // Electron supplies this module to the main process itself
    external: ["electron"],
  });
  if (!built.success) {
    for (const log of built.logs) console.error(log);
    fail("the main process did not bundle");
  }
  // the script the window's own page is loaded with: one file as well, since a sandboxed page
  // can load nothing beside it
  const preload = await Bun.build({
    entrypoints: [join(electronDir, "preload.ts")],
    outdir: appDir,
    naming: "preload.js",
    target: "node",
    format: "cjs",
    external: ["electron"],
  });
  if (!preload.success) {
    for (const log of preload.logs) console.error(log);
    fail("the preload script did not bundle");
  }
  cpSync(join(electronDir, "starting.html"), join(appDir, "starting.html"));
  const pkg = {
    name: "toyon",
    productName: "Toyon",
    version: cli.version,
    description: cli.description,
    main: "main.js",
    toyon: buildBlock(),
  };
  writeFileSync(join(appDir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
}

async function run(
  file: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
  quiet = false,
): Promise<number> {
  const proc = Bun.spawn([file, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdout: quiet ? "ignore" : "inherit",
    stderr: "inherit",
  });
  return proc.exited;
}

/** The app's icon, drawn from the public mark with the tools every Mac has. electron-builder
 * can make one from a PNG too, but only after downloading a converter of its own. */
async function icon(): Promise<string> {
  const mark = join(root, "packages", "shell", "public", "icon-512.png");
  const set = join(root, "dist", "desktop", "icon.iconset");
  const out = join(root, "dist", "desktop", "icon.icns");
  rmSync(set, { recursive: true, force: true });
  mkdirSync(set, { recursive: true });
  // the sizes an .icns holds, each at 1x and 2x; 512@2x is left out, since the mark is 512 wide
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const px = size * scale;
      if (px > 512) continue;
      const name = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
      const code = await run("/usr/bin/sips", ["-z", String(px), String(px), mark, "--out", join(set, name)], root, {}, true);
      if (code !== 0) fail(`sips could not draw ${name}`);
    }
  }
  if ((await run("/usr/bin/iconutil", ["-c", "icns", set, "-o", out], root)) !== 0) fail("iconutil could not make the icon");
  return out;
}

async function dev(): Promise<void> {
  needElectron();
  const electron = join(electronDir, "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron");
  if (!existsSync(electron)) {
    fail("Electron's binary is missing. Run `node node_modules/electron/install.js` in packages/desktop/electron.");
  }
  await main();
  process.exitCode = await run(electron, [appDir], root);
}

const HOST: Arch = process.arch === "arm64" ? "arm64" : "x64";

/** the chips this run builds for: the one named, this machine's, or both for a release */
function archs(): Arch[] {
  if (flag("all")) return ["arm64", "x64"];
  const arch = value("arch") ?? HOST;
  if (arch !== "arm64" && arch !== "x64") fail(`--arch is arm64 or x64, not ${arch}`);
  return [arch];
}

/** the folder electron-builder copies into each bundle's Resources: one per chip, under its name */
async function resources(chips: Arch[]): Promise<string> {
  if (!flag("no-pack")) {
    // the packed Toyon is the npm package's own dist, built the way a publish builds it
    if ((await run(process.execPath, [join(root, "scripts", "pack.ts")], root)) !== 0) fail("the pack did not finish");
  }
  const all = join(root, "dist", "desktop", "resources");
  for (const arch of chips) await assemble({ root, out: join(all, arch) }, arch);
  return all;
}

async function pack(): Promise<void> {
  needElectron();
  const chips = archs();
  const signed = flag("signed");
  if (signed && flag("dev")) fail("a build from a checkout is never signed for release");
  if (signed && !process.env.CSC_LINK) fail("--signed needs the Developer ID in CSC_LINK and CSC_KEY_PASSWORD");
  // a build from a checkout runs the checkout, and carries none of what a release does
  const carried = flag("dev") ? null : await resources(chips);
  await main();
  const args = [
    "--config",
    "electron-builder.yml",
    "--mac",
    ...(flag("dir") ? ["dir"] : []),
    ...chips.map((arch) => `--${arch}`),
    // the release job uploads the files itself, in the order installed copies rely on
    "--publish",
    "never",
    `-c.appId=${flag("dev") ? APP_DEV_BUNDLE_ID : APP_BUNDLE_ID}`,
    `-c.mac.icon=${await icon()}`,
    // the ${arch} is electron-builder's own placeholder: it fills in each chip's name, which is
    // the name of that chip's folder
    ...(carried ? [`-c.extraResources.from=${join(carried, "${arch}")}`, "-c.extraResources.to=."] : []),
    // Without a certificate the build is signed ad hoc: Apple silicon runs nothing unsigned, and
    // the hardened runtime is on all the same, so it runs under the rules a signed one will.
    ...(signed ? ["-c.mac.notarize=true"] : ["-c.mac.identity=-", "-c.mac.notarize=false"]),
  ];
  // the Electron already installed here, when this machine's kind is all that is asked for:
  // nothing more to download
  const dist = join(electronDir, "node_modules", "electron", "dist");
  if (chips.length === 1 && chips[0] === HOST && existsSync(dist)) args.push(`-c.electronDist=${dist}`);
  const code = await run(
    join(electronDir, "node_modules", ".bin", "electron-builder"),
    args,
    electronDir,
    signed
      ? {}
      : {
          // no certificate is looked for in the keychain: this build is ad hoc on every machine
          CSC_IDENTITY_AUTO_DISCOVERY: "false",
          // read by hooks/sign.cjs: with no team to its name, Electron's own programs need one check off
          TOYON_SIGN_ADHOC: "1",
        },
  );
  if (code !== 0) fail("electron-builder did not finish");
  for (const arch of chips) console.log(`desktop: ${join(outDir, `mac${arch === "arm64" ? "-arm64" : ""}`, "Toyon.app")}`);
}

switch (verb) {
  case "main":
    await main();
    break;
  case "dev":
    await dev();
    break;
  case "resources":
    await resources(archs());
    break;
  case "pack":
    await pack();
    break;
  default:
    fail("usage: bun scripts/desktop.ts <main|dev|resources|pack> [--dev] [--smoke] [--dir] [--arch arm64|x64] [--all] [--signed]");
}
