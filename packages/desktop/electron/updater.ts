// The release tooling behind the app's updates (src/updates.ts decides when; this is how).
// electron-updater reads the newest release's manifest from GitHub and fetches its archive, and
// Electron's own updater puts it in place: macOS's Squirrel, which accepts an archive only when
// it is signed by the developer who signed the app that is running.

import { autoUpdater } from "electron-updater";
import type { UpdaterPort } from "../src/updates.ts";

export function updaterPort(log: (line: string) => void): UpdaterPort {
  // Nothing is fetched, and nothing is replaced, until the app asks: a download waits for a
  // check, and the install for a moment that interrupts nobody. Left to itself the tooling
  // would replace the app at any quit, under a daemon that may be in the middle of a reply.
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  const say = (message: unknown) => log(String(message));
  autoUpdater.logger = { info: say, warn: say, error: say };
  return {
    check: async () => {
      const result = await autoUpdater.checkForUpdates();
      return result?.isUpdateAvailable ? result.updateInfo.version : null;
    },
    download: async () => {
      await autoUpdater.downloadUpdate();
    },
    install: () => autoUpdater.quitAndInstall(),
  };
}
