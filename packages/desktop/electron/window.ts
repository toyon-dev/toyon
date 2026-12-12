// The Mac app's one window, and what a page in it may do. The window shows the shell at the top
// and nothing else; the shell frames previews of the person's own apps, which are untrusted.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, Menu, type Session, shell, type WebContents } from "electron";
import { freeName } from "../src/downloads.ts";
import { classify } from "../src/origins.ts";
import { allowsPermission, asker, onNavigate, onOpen } from "../src/policy.ts";

export interface WindowSpec {
  /** the origins the window may show at the top */
  shells: readonly string[];
  /** a window made for the smoke test is never put on screen */
  hidden: boolean;
}

/** the dark theme's ground, the literal the shell's own first paint uses (shell/index.html) */
const GROUND = "#32302d";

/** the bar the shell draws as the title bar is this tall (shell topbar.css) */
const BAR_HEIGHT = 38;

/** The page shown while Toyon starts, as an address that carries the page whole. The file sits
 * beside the main process inside the app's archive. A window cannot load a file from in there: the
 * app gives file: pages nothing beyond what a browser does (grantFileProtocolExtraPrivileges in
 * electron-builder.yml), and reading inside the archive is one of the things that takes away. The
 * main process can read it, so the window is handed the text. */
let starting: string | null = null;
export function startingPage(): string {
  starting ??= `data:text/html;charset=utf-8,${encodeURIComponent(
    readFileSync(join(app.getAppPath(), "starting.html"), "utf8"),
  )}`;
  return starting;
}

export function createWindow(spec: WindowSpec): BrowserWindow {
  const win = new BrowserWindow({
    // named, so the size, the place and full screen are kept across launches
    name: "main",
    windowStatePersistence: true,
    width: 1280,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    // no title bar of the system's: the traffic lights float over the page, and the overlay gives
    // the page the titlebar-area values its bar is laid out against
    titleBarStyle: "hidden",
    titleBarOverlay: { height: BAR_HEIGHT },
    // the lights' own box is 12px tall; this centres it in the bar
    trafficLightPosition: { x: 14, y: (BAR_HEIGHT - 12) / 2 },
    backgroundColor: GROUND,
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
    },
  });
  if (!spec.hidden) win.once("ready-to-show", () => win.show());
  guard(win.webContents, spec.shells);
  return win;
}

/** send a page to the person's browser, or a mail link to their mail app */
function toBrowser(url: string): void {
  // the address is one a page asked for, so a failure to open it is the page's loss alone
  shell.openExternal(url).catch(() => {});
}

function guard(contents: WebContents, shells: readonly string[]): void {
  // the window's own page stays on the shell; a frame inside it goes where it likes
  contents.on("will-navigate", (event, url) => {
    const to = onNavigate(classify(url, shells));
    if (to === "stay") return;
    event.preventDefault();
    if (to === "browser") toBrowser(url);
  });
  // the app has one window: whatever a page opens is the browser's
  contents.setWindowOpenHandler(({ url }) => {
    if (onOpen(url, classify(url, shells)) === "browser") toBrowser(url);
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  // Electron draws no menu on a right click; this is the least a text field needs
  contents.on("context-menu", (_event, params) => {
    const edit = params.editFlags;
    const items = [
      ...(params.isEditable ? [{ role: "cut" as const, enabled: edit.canCut }] : []),
      ...(params.isEditable || params.selectionText ? [{ role: "copy" as const, enabled: edit.canCopy }] : []),
      ...(params.isEditable ? [{ role: "paste" as const, enabled: edit.canPaste }] : []),
    ];
    if (items.length > 0) Menu.buildFromTemplate(items).popup();
  });
}

/** Electron grants a page every permission it asks for unless told otherwise, so both of its
 * hooks answer from the one table (src/policy.ts), by whose page is asking. */
export function guardSession(session: Session, shells: readonly string[]): void {
  session.setPermissionCheckHandler((_contents, permission, origin, details) =>
    allowsPermission(permission, asker(classify(origin, shells), details.isMainFrame)),
  );
  session.setPermissionRequestHandler((_contents, permission, done, details) =>
    done(allowsPermission(permission, asker(classify(details.requestingUrl, shells), details.isMainFrame))),
  );
  // A download goes to the Downloads folder under a name no file there has, as a browser's does,
  // and the Dock says when it is there. Left alone, Electron would stop and ask where to put it.
  session.on("will-download", (_event, item) => {
    const folder = app.getPath("downloads");
    const file = join(
      folder,
      freeName(item.getFilename(), (name) => existsSync(join(folder, name))),
    );
    item.setSavePath(file);
    item.once("done", (_done, state) => {
      if (state === "completed") app.dock?.downloadFinished(file);
    });
  });
}
