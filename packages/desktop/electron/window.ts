// The Mac app's windows, and what a page in one may do. The shell's window shows the shell at the
// top and nothing else; the shell frames previews of the person's own apps, which are untrusted.
// A popup, from a preview or from the shell, is a window that shows one page and has no shell.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_PAGE_EVENT, type AppPageNote } from "@toyon/shared";
import {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  Menu,
  type Session,
  shell,
  type WebContents,
  type WebFrameMain,
  webFrameMain,
} from "electron";
import { freeName } from "../src/downloads.ts";
import { LostFrames } from "../src/frames.ts";
import { classify } from "../src/origins.ts";
import { failedTitle, pageTitle } from "../src/pageWindow.ts";
import {
  type Ask,
  allowsPermission,
  allowsRequest,
  asker,
  onNavigate,
  onOpen,
  onPageNavigate,
  reaches,
  sender,
} from "../src/policy.ts";

export interface WindowSpec {
  /** the origins the shell's window may show at the top */
  shells: readonly string[];
  /** a window made for the smoke test is never put on screen */
  hidden: boolean;
  /** a window that showed a page was closed */
  pageClosed: () => void;
}

/** Chromium's code for a load this process, or the page, cut short to start another */
const ABORTED = -3;

/** what no page in any window is given: Node, a webview, or a way past the browser's own rules */
const WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webviewTag: false,
  webSecurity: true,
};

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
    // One function for the shell's page (preload.ts), which runs in this window's top frame only.
    // A window made for another site's page (below) is given none.
    webPreferences: { ...WEB_PREFERENCES, preload: join(app.getAppPath(), "preload.js") },
  });
  if (!spec.hidden) win.once("ready-to-show", () => win.show());
  guard(win.webContents, spec, "shell");
  watchFrames(win.webContents);
  return win;
}

/** Dispatch one of the app's events in a window's page, which does the rest. A window between
 * pages has nothing to hear it. */
export function tellPage(contents: WebContents, event: string, detail: unknown): void {
  const script = `window.dispatchEvent(new CustomEvent(${JSON.stringify(event)}, { detail: ${JSON.stringify(detail)} }))`;
  contents.executeJavaScript(script).catch(() => {});
}

/** Tell the shell which of its frames went blank, and when one has a page again (src/frames.ts). */
function watchFrames(contents: WebContents): void {
  const frames = new LostFrames();
  // only a frame the shell itself made: one nested in a preview is that page's own to deal with
  const node = (processId: number, routingId: number): number | null => {
    const frame = webFrameMain.fromId(processId, routingId);
    return frame && frame.parent === contents.mainFrame ? frame.frameTreeNodeId : null;
  };
  const tell = (note: AppPageNote | null) => {
    if (note) tellPage(contents, APP_PAGE_EVENT, note);
  };
  contents.on("did-frame-navigate", (_event, url, _code, _text, isMainFrame, processId, routingId) => {
    if (isMainFrame) return frames.reset();
    const id = node(processId, routingId);
    if (id !== null) tell(frames.landed(id, url));
  });
  contents.on("did-fail-load", (_event, code, _text, url, isMainFrame, processId, routingId) => {
    if (isMainFrame) return;
    const id = node(processId, routingId);
    if (id !== null) tell(frames.failed(id, url, code));
  });
}

/** The window a popup gets. Its size is the one the page asked for, which Electron reads off the
 * request itself. The title bar is the system's, since the title is the only place the window
 * says whose page it shows. */
function pageWindowOptions(spec: WindowSpec): BrowserWindowConstructorOptions {
  return {
    show: !spec.hidden,
    minWidth: 320,
    minHeight: 240,
    titleBarStyle: "default",
    webPreferences: WEB_PREFERENCES,
  };
}

/** Take on a window Electron made for a popup. */
function adopt(win: BrowserWindow, url: string, spec: WindowSpec): void {
  const contents = win.webContents;
  guard(contents, spec, "page");
  win.setTitle(pageTitle(url, ""));
  win.on("page-title-updated", (event, title) => {
    event.preventDefault();
    win.setTitle(pageTitle(contents.getURL(), title));
  });
  contents.on("did-fail-load", (_event, code, _text, failed, isMainFrame) => {
    if (isMainFrame && code !== ABORTED) win.setTitle(failedTitle(failed));
  });
  win.on("closed", spec.pageClosed);
}

/** send a page to the person's browser, or a link that is some app's own to that app */
function toBrowser(url: string): void {
  // the address is one a page asked for, so a failure to open it is the page's loss alone
  shell.openExternal(url).catch(() => {});
}

function guard(contents: WebContents, spec: WindowSpec, shows: "shell" | "page"): void {
  const { shells } = spec;
  contents.on("will-navigate", (event, url) => {
    const to = classify(url, shells);
    if (shows === "page") {
      if (onPageNavigate(to) === "drop") event.preventDefault();
      return;
    }
    // the shell window's own page stays on the shell; a frame inside it goes where it likes
    const where = onNavigate(to);
    if (where === "stay") return;
    event.preventDefault();
    if (where === "browser") toBrowser(url);
  });
  // an address that answers with another one is a navigation the page never asked for by name
  if (shows === "page") {
    contents.on("will-redirect", (event, url, _inPlace, isMainFrame) => {
      if (isMainFrame && onPageNavigate(classify(url, shells)) === "drop") event.preventDefault();
    });
  }
  // a popup is a window of the app's; anything else a page opens is the browser's
  contents.setWindowOpenHandler(({ url, disposition }) => {
    const where = onOpen(url, classify(url, shells), disposition, contents.getURL());
    if (where === "window") return { action: "allow", overrideBrowserWindowOptions: pageWindowOptions(spec) };
    if (where === "browser") toBrowser(url);
    return { action: "deny" };
  });
  contents.on("did-create-window", (win, { url }) => adopt(win, url, spec));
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

/** the address of the frame a request came from and of each frame around it, innermost first */
function around(frame: WebFrameMain | null | undefined): string[] {
  const urls: string[] = [];
  try {
    for (let at = frame; at; at = at.parent) urls.push(at.url);
  } catch {
    // a frame gone between the request and this read has no address left to give
  }
  return urls;
}

/** Electron grants a page every permission it asks for unless told otherwise, so both of its
 * hooks answer from the one table (src/policy.ts), by whose page is asking. `inShell`: the page is
 * in the shell's window, at its top or in a frame. */
export function guardSession(
  session: Session,
  shells: readonly string[],
  inShell: (contents: WebContents) => boolean,
): void {
  // A check with no page behind it comes from a worker. One from this machine is the shell's or a
  // preview's; one from anywhere else gets what an outside page gets, whoever framed its page.
  const where = (contents: WebContents | null, url: string) => {
    if (contents) return inShell(contents);
    const kind = classify(url, shells);
    return kind === "shell" || kind === "preview";
  };
  const allows = (contents: WebContents | null, permission: string, isMainFrame: boolean, ask: Ask) =>
    allowsPermission(permission, asker(classify(ask.page, shells), isMainFrame, where(contents, ask.page)), ask);
  session.setPermissionCheckHandler((contents, permission, origin, details) =>
    allows(contents, permission, details.isMainFrame, { page: origin }),
  );
  // A page that goes to an address no browser shows is asking for `openExternal`, with the address
  // beside it: Electron hands it to macOS itself on a yes.
  session.setPermissionRequestHandler((contents, permission, done, details) =>
    done(
      allows(contents, permission, details.isMainFrame, {
        page: details.requestingUrl,
        opens: "externalURL" in details ? details.externalURL : undefined,
      }),
    ),
  );
  // Chromium has a guard of its own for a public page reaching this machine, and Electron leaves
  // it off: a refused permission changes what the page reads back, and the request is sent all the
  // same. So every request is asked about here, before it is sent and again at each redirect.
  session.webRequest.onBeforeRequest((details, done) => {
    const network = reaches(details.url);
    // most requests lead somewhere else, whoever sent them
    if (network === null) return done({});
    const frames = around(details.frame);
    const page = sender(details.initiatorOrigin, frames);
    if (page === null) return done({});
    const kind = classify(page, shells);
    // a worker has no frame: the shell's is the shell, any other is as a frame would be
    const top = frames.length > 0 ? frames.length === 1 : kind === "shell";
    const who = asker(kind, top, where(details.webContents ?? null, page));
    done({ cancel: !allowsRequest(network, details.resourceType, who, { page }) });
  });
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
