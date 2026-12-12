// Updates for the Mac app. The app replaces its own bundle (packages/desktop), so the daemon
// fetches and installs nothing: it reads which version is out, so the version row can say so, and
// restarts onto the new files once the app has put them in place.

import type { UpdateSource } from "./service.ts";

/** the file every release of the app carries, uploaded last: its presence says the release is
 * whole. It is the same file the app's own updater reads. */
export const APP_MANIFEST = "https://github.com/toyon-dev/toyon/releases/latest/download/latest-mac.yml";
/** what the version row calls where the app's updates come from */
const RELEASES = "https://github.com/toyon-dev/toyon/releases";

/** how long the release host may take before the check is given up on until the next one */
const ASK_MS = 30_000;

/** the manifest's text, or null when the host did not answer with it; `missing` is a release
 * published before its files, or no release yet, which is an answer and not a failure */
export type FetchManifest = () => Promise<{ text: string } | "missing" | null>;

const fetchManifest: FetchManifest = async () => {
  try {
    const r = await fetch(APP_MANIFEST, { redirect: "follow", signal: AbortSignal.timeout(ASK_MS) });
    if (r.status === 404) return "missing";
    return r.ok ? { text: await r.text() } : null;
  } catch {
    return null; // offline, or the host did not answer in time: the next check asks again
  }
};

/** the `version:` line of the manifest, which is the first thing electron-builder writes in it */
export function manifestVersion(text: string): string | null {
  const m = /^version:\s*['"]?([0-9A-Za-z.+-]+)['"]?\s*$/m.exec(text);
  return m?.[1] ?? null;
}

/** `running`: the version this daemon started as, which is what "nothing newer" answers with.
 * `signed`: false for a build with no Developer ID, which the app's updater will not replace. */
export function appSource(running: string, signed: boolean, get: FetchManifest = fetchManifest): UpdateSource {
  return {
    name: async () => RELEASES,
    latest: async () => {
      const got = await get();
      if (got === null) return { version: null, registry: RELEASES };
      // no manifest is no newer release: say what is running, so the check reads as answered
      const version = got === "missing" ? running : manifestVersion(got.text);
      return { version, registry: RELEASES };
    },
    blocked: () =>
      signed
        ? "The Mac app installs it when nothing is busy. To install it now, choose Restart to Update in the Toyon menu."
        : "This build is not signed, so it does not update itself.",
    command: () => null,
    install: async () => ({ ok: false, line: "the Mac app installs its own updates" }),
    restart: null,
  };
}
