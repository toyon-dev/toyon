// Whether the Mac app is installed on this machine. A page cannot see what is installed and the
// daemon can, so a browser tab asks through it: a tab on a Mac with no app is offered the app.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { APP_BUNDLE_ID } from "@toyon/shared";

const readOrNull = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null; // no such app
  }
};

/** The two folders macOS installs apps into: everyone's, and this account's. The bundle has to
 * name the app's own id, so a build made from a checkout, or something else called Toyon, does
 * not count. Read each time it is asked: two small files, and right the moment the app is
 * installed or put in the Trash. */
export function macAppInstalled(home = homedir(), read: (file: string) => string | null = readOrNull): boolean {
  for (const folder of ["/Applications", join(home, "Applications")]) {
    const plist = read(join(folder, "Toyon.app", "Contents", "Info.plist"));
    if (plist?.includes(`<string>${APP_BUNDLE_ID}</string>`)) return true;
  }
  return false;
}
