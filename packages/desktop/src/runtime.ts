// What the Mac app was built as, and where the Toyon it starts lives. A release carries its own
// bun and the packed CLI inside the bundle. A build made from a checkout carries neither: it is
// told, at build time, which bun and which checkout to run, and may be pointed at a daemon of its
// own so it never touches the one the person works in.

import { join } from "node:path";

/** a build from a checkout: what it runs in place of the bundled Toyon */
export interface DevRuntime {
  bun: string;
  /** the checkout's CLI entry, run under that bun */
  cli: string;
  /** a home and a port of its own for the daemon; null for the person's own */
  home: string | null;
  port: number | null;
  /** a shell to load as it is, with no daemon started for it: a dev server already up */
  url: string | null;
  /** where a daemon with a home of its own links its agent adapters from, so it does not download
   * every one again before its first message */
  agentsFrom: string | null;
}

/** the `toyon` block of the package.json inside the app's archive, written when it is built */
export interface Build {
  /** signed with a Developer ID, so the update tooling will accept a newer copy */
  signed: boolean;
  /** made for the smoke test: a debugging port is allowed and no dialog waits on a person */
  smoke: boolean;
  dev: DevRuntime | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** The build block as written, or the safest reading of one that is missing or malformed: an
 * unsigned release, which starts the bundled Toyon and never updates itself. */
export function readBuild(pkg: unknown): Build {
  const b = ((pkg as { toyon?: unknown } | null)?.toyon ?? {}) as Record<string, unknown>;
  const d = (b.dev ?? null) as Record<string, unknown> | null;
  const bun = str(d?.bun);
  const cli = str(d?.cli);
  return {
    signed: b.signed === true,
    smoke: b.smoke === true,
    dev:
      bun && cli
        ? {
            bun,
            cli,
            home: str(d?.home),
            port: typeof d?.port === "number" ? d.port : null,
            url: str(d?.url),
            agentsFrom: str(d?.agentsFrom),
          }
        : null,
  };
}

export interface Runtime {
  bun: string;
  cli: string;
  /** the bundle's own tools (bun, git, the toyon command), which the daemon falls back on; null
   * for a build from a checkout, which has none */
  bundleBin: string | null;
}

/** `resources` is the app's Contents/Resources */
export function locateRuntime(resources: string, build: Build): Runtime {
  if (build.dev) return { bun: build.dev.bun, cli: build.dev.cli, bundleBin: null };
  const bin = join(resources, "bin");
  return { bun: join(bin, "bun"), cli: join(resources, "toyon", "dist", "cli.js"), bundleBin: bin };
}
