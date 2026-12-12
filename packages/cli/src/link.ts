// `toyon link`: put a `toyon` on the person's PATH that is the Mac app's own command. The app's
// Install Command Line Tool runs this and reads the one line of JSON it prints. It is done here and
// not in the app because the folders that count are the ones on the person's login PATH, and an
// app opened from the Dock has only the system's.

import { homedir } from "node:os";
import { appBundleOf } from "@toyon/shared";
import { bundleCommand, installLink, pathDirs } from "@toyon/shared/cli-link";
import { here } from "./layout.ts";
import { launcherEnv } from "./loginEnv.ts";

export async function link(): Promise<number> {
  const bundle = appBundleOf(here);
  if (bundle === null) {
    console.error("toyon: this command is for the Mac app. This Toyon was not installed from it.");
    return 1;
  }
  // a shell that cannot be asked leaves the system's PATH and the usual tool folders, which is
  // still the right place to look; the line it would say belongs to a daemon's log, not here
  const env = await launcherEnv(process.env, undefined, () => {});
  try {
    console.log(JSON.stringify(installLink(pathDirs(env.PATH ?? ""), bundleCommand(bundle), homedir())));
    return 0;
  } catch (e) {
    console.error(`toyon: could not make the link: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
