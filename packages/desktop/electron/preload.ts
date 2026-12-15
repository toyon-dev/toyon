// What the Mac app hands the page at the top of its window, and no frame inside it: Electron runs
// this in the window's own page alone, so a preview never sees it. Two functions. The main process
// reads what comes through them as strictly as if a stranger had sent it, and hears only the
// shell (main.ts).

import { contextBridge, ipcRenderer } from "electron";
import { CHECKS_CHANNEL, POINT_CHANNEL } from "../src/channels.ts";

contextBridge.exposeInMainWorld("toyonApp", {
  /** the app's pointer on a point of one preview, for an agent's press: whether it is there now */
  point: (ask: unknown): Promise<boolean> => ipcRenderer.invoke(POINT_CHANNEL, ask),
  /** which of the menu's toggles are on, for the marks beside them */
  checks: (on: unknown): void => ipcRenderer.send(CHECKS_CHANNEL, on),
});
