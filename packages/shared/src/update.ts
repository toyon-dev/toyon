// How an installed Toyon updates, read the same way by the daemon (the chip, the automatic path)
// and the CLI (`toyon update`). Pure: where a package sits and what a version string says.

import type { InstallMethod } from "./model.ts";

/** Inside the Mac app's bundle: its packed Toyon, or the `toyon` command beside its tools. Tested
 * first, since the packed Toyon keeps npm's layout and so has a node_modules of its own. */
const APP_BUNDLE = /\.app\/Contents\/Resources\/(toyon|bin)\//;

/** the Mac app's bundle a path sits in, or null for a path outside one */
export function appBundleOf(path: string): string | null {
  const at = path.replaceAll("\\", "/").search(/\.app\/Contents\/Resources\//);
  return at === -1 ? null : path.slice(0, at + ".app".length);
}

/** Read from where the installed package.json sits. npm keeps global packages under a
 * node_modules in its prefix, bun under .bun/install/global, and npx runs a copy out of its own
 * cache, which a newer version never replaces. */
export function installMethod(packageJson: string | null): InstallMethod {
  if (!packageJson) return "none";
  const p = packageJson.replaceAll("\\", "/");
  if (APP_BUNDLE.test(p)) return "app";
  if (p.includes("/_npx/")) return "npx";
  if (p.includes("/.bun/install/global/")) return "bun";
  if (p.includes("/node_modules/toyon/")) return "npm";
  return "none";
}

/** The command that installs `version`, which is also what a person runs when an install from the
 * app fails. Null where nothing installs: npx runs whatever version it is asked for. */
export function installCommand(method: InstallMethod, version: string): string[] | null {
  if (method === "npm") return ["npm", "install", "-g", `toyon@${version}`];
  if (method === "bun") return ["bun", "add", "-g", `toyon@${version}`];
  return null;
}

/** The command an npx start runs to install itself globally: npm, since npx is npm's, from the
 * registry npx was given when it was given one, as the machine's own may not list the version. */
export function globalInstallCommand(version: string, registry: string | null = null): string[] {
  const command = ["npm", "install", "-g", `toyon@${version}`];
  if (registry) command.push(`--registry=${registry}`);
  return command;
}

/** What a person types to restart the daemon onto `version`. A bare `toyon` is whatever is on
 * PATH, which under npx is an older global install or nothing at all. Beside a global install
 * (`onPath`) the command moves that install first, from the registry npx was given, since the
 * machine's own may not list the version yet; a daemon started out of npx's cache would be put
 * back by the next bare `toyon restart`. With none, the command names the copy that is running. */
export function restartCommand(
  method: InstallMethod,
  version: string,
  onPath: InstallMethod = "none",
  registry: string | null = null,
  bundle: string | null = null,
): string {
  // the Mac app puts no `toyon` on PATH: the command is the one inside its bundle
  if (method === "app") return `${bundle ?? "/Applications/Toyon.app"}/Contents/Resources/bin/toyon restart`;
  if (method !== "npx") return "toyon restart";
  const install = installCommand(onPath, version);
  if (!install) return `npx toyon@${version} restart`;
  if (registry) install.push(`--registry=${registry}`);
  return `${install.join(" ")} && toyon restart`;
}

/** What stands in for a registry in a sentence: its host, since the path npm's config carries
 * (`/artifactory/api/npm/npm-packages/`) says nothing a person needs; the words as given when it
 * is not a URL; "the npm registry" when nothing has asked yet. */
export function registryHost(registry: string | null): string {
  if (registry === null || registry === "") return "the npm registry";
  try {
    return new URL(registry).host;
  } catch {
    return registry;
  }
}

/** Whether version `a` is newer than `b`, for the `major.minor.patch` and `-pre` versions npm
 * publishes. A prerelease is older than its release; two prereleases of one release compare by
 * their tag's text. Anything that is not a version is never newer. */
export function newer(a: string, b: string): boolean {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < 3; i++) {
    const x = pa.nums[i] ?? 0;
    const y = pb.nums[i] ?? 0;
    if (x !== y) return x > y;
  }
  if (pa.pre === pb.pre) return false;
  if (pa.pre === null) return true;
  if (pb.pre === null) return false;
  return pa.pre > pb.pre;
}

function parseVersion(v: string): { nums: number[]; pre: string | null } | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null };
}
