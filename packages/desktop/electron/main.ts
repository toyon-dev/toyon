// The Mac app's main process. It runs no Toyon itself: it finds or starts the daemon through the
// CLI, shows the daemon's shell in one window, and gives that window the things a browser tab
// cannot have, a menu and a place in the Dock.

import { spawn } from "node:child_process";
import { accessSync, appendFileSync, constants, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  APP_CHORD_EVENT,
  APP_MENU_EVENT,
  APP_PAGE_EVENT,
  type AppMenuAsk,
  type AppPageNote,
  type ChordMenuPress,
  DAEMON_FILES,
  HEALTH_FRESH_QUERY,
  MENU_TOGGLES,
  type MenuChecks,
} from "@toyon/shared";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  powerMonitor,
  session,
  shell,
  systemPreferences,
  type WebContents,
} from "electron";
import { CHECKS_CHANNEL, POINT_CHANNEL } from "../src/channels.ts";
import { linkDialog, linkOffered, linkOnce, readOutcome } from "../src/cliLink.ts";
import { cliEnv, type DaemonInfra, DaemonLink, daemonPlace } from "../src/daemon.ts";
import {
  daemonItems,
  type MenuAct,
  type MenuEntry,
  type MenuSection,
  menuTemplate,
  pageMenuTemplate,
  readChecks,
  SYSTEM_EDIT_ITEMS_OFF,
} from "../src/menu.ts";
import { classify } from "../src/origins.ts";
import { type DebuggerPort, Pointer, readPoint } from "../src/pointer.ts";
import { locateRuntime, readBuild } from "../src/runtime.ts";
import { AppUpdates, type Pending } from "../src/updates.ts";
import { appUserAgent } from "../src/userAgent.ts";
import { updaterPort } from "./updater.ts";
import { createWindow, guardSession, startingPage, tellPage } from "./window.ts";

/** how often the app asks whether the daemon is still there */
const WATCH_MS = 5000;
/** how often the app looks at whether there is an update to fetch or put in place */
const UPDATE_TICK_MS = 10_000;
/** how long the machine has to have gone untouched before the app may quit itself to update */
const UNATTENDED_S = 120;

const DOCS = "https://toyon.dev/docs/";
const REPO = "https://github.com/toyon-dev/toyon";
const NOTES = `${REPO}/blob/main/CHANGELOG.md`;

const build = readBuild(JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")));

// A debugging port on the app is a door into the shell for anything on the machine, token and
// all, and the daemon behind it stays up after the window goes. Only a build made for the smoke
// test opens one.
const DEBUG_SWITCH = /^--(remote-debugging-(port|pipe)|inspect)/;
if (!build.smoke && process.argv.some((arg) => DEBUG_SWITCH.test(arg))) app.exit(1);

const runtime = locateRuntime(process.resourcesPath, build);
const place = daemonPlace(build, process.env, homedir());

const infra: DaemonInfra = {
  health: async (base, fresh) => {
    try {
      const query = fresh ? `?${HEALTH_FRESH_QUERY}` : "";
      const r = await fetch(`${base}/health${query}`, { signal: AbortSignal.timeout(2000) });
      return r.ok ? ((await r.json()) as { ok: boolean }) : null;
    } catch {
      return null; // nothing is listening, which is the answer
    }
  },
  run: (file, args, env) =>
    new Promise((done) => {
      const child = spawn(file, args, { env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
      // decoded as streams: a character split across two reads is still one character
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (e) => done({ ok: false, stdout, stderr: `could not run ${file}: ${e.message}` }));
      child.on("close", (code) => done({ ok: code === 0, stdout, stderr }));
    }),
  read: (file) => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null; // not written yet, or removed on a clean exit
    }
  },
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
};

const env = cliEnv(process.env, runtime, place, build);
const link = new DaemonLink(runtime, place, env, infra);
/** a build pointed at a dev server shows that server and starts nothing */
const shells = build.dev?.url ? [new URL(build.dev.url).origin] : link.shells;

/** what the app did about updates, beside the daemon's own log */
function appLog(line: string): void {
  try {
    appendFileSync(join(place.home, "app.log"), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // no home folder yet, or a full disk: an update still goes ahead unlogged
  }
}

const pendingFile = (): string => join(app.getPath("userData"), "pending-update.json");

const updates = new AppUpdates({
  version: app.getVersion(),
  // A build with no Developer ID stays as it is, and so does one run from a checkout or made for
  // the smoke test: the tooling takes a newer copy only from the developer who signed this one.
  updater: build.signed && app.isPackaged && !build.dev && !build.smoke ? updaterPort(appLog) : null,
  daemon: async () => {
    const h = await link.health();
    if (!h) return null;
    return {
      busy: h.busy === true,
      version: h.version ?? null,
      own: h.install === "app",
      managed: (h.updates?.managedBy ?? null) !== null,
      latest: h.updates?.latest ?? null,
    };
  },
  // Somebody at the window, or at the machine a moment ago: quitting now would take the window
  // from under them.
  attended: () => BrowserWindow.getFocusedWindow() !== null || powerMonitor.getSystemIdleTime() < UNATTENDED_S,
  restartDaemon: async () => {
    const token = infra.read(join(place.home, DAEMON_FILES.token))?.trim();
    if (!token) return;
    await fetch(`${link.base}/restart?token=${token}`, { method: "POST", signal: AbortSignal.timeout(5000) }).catch(
      () => {
        // the daemon notices the new files by itself within a few minutes
      },
    );
  },
  pending: {
    read: () => {
      try {
        return JSON.parse(readFileSync(pendingFile(), "utf8")) as Pending;
      } catch {
        return null; // no install was started, which is nearly always
      }
    },
    write: (p) => {
      if (p === null) rmSync(pendingFile(), { force: true });
      else writeFileSync(pendingFile(), JSON.stringify(p));
    },
  },
  now: Date.now,
  log: appLog,
  // the menu offers the restart only while there is something it would install
  changed: () => {
    for (const menu of menus ? [menus.shell, menus.page] : []) {
      const item = menu.getMenuItemById("restart-update");
      if (item) item.visible = updates.ready() !== null;
    }
  },
});

let win: BrowserWindow | null = null;
/** the window's real pointer, for an agent's press in a preview (src/pointer.ts) */
let pointer: Pointer | null = null;

/** The window's own debugger, as the pointer uses it. It is in this process and opens no port:
 * nothing outside the app can reach it. */
function debuggerOf(contents: WebContents): DebuggerPort {
  const d = contents.debugger;
  return {
    attach: () => d.attach("1.3"),
    detach: () => d.detach(),
    send: (method, params, session) => d.sendCommand(method, params, session),
    onMessage: (hear) => d.on("message", (_event, method, params) => hear(method, params ?? {})),
    onDetach: (hear) => d.on("detach", () => hear()),
  };
}

/** once per launch: the first load of the shell is when the daemon is known to be up */
let settled = false;
/** the person said yes to a Toyon this app did not start; not asked again while the app is open */
let otherAccepted = false;
/** files and folders handed over by Finder or the Dock before there was a Toyon to give them to */
const handed: string[] = [];

/** Give the daemon a file or a folder to open, as `toyon <path>` does: it decides what a path
 * is, and the shell that is up shows it. Tried a few times, since the first request an app makes
 * can be held while macOS asks the person about the local network. */
async function deliver(path: string): Promise<void> {
  const token = infra.read(join(place.home, DAEMON_FILES.token))?.trim();
  if (!token) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(`${link.base}/open`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ path }),
        signal: AbortSignal.timeout(3000),
      });
      if (r.ok) return;
    } catch {
      // held or refused: the next attempt asks again
    }
    await new Promise((done) => setTimeout(done, 1000));
  }
}

async function flush(): Promise<void> {
  for (const path of handed.splice(0)) await deliver(path);
}

/** a file or folder from Finder's Open With, or dropped on the Dock icon */
function take(path: string): void {
  handed.push(path);
  if (!app.isReady()) return;
  open();
  // with Toyon up the path goes now; otherwise the load that is under way hands it over
  if (!connecting) void flush();
}

/** Whether this copy of the app may start. A release runs from the Applications folder, on the
 * chip it was built for: macOS runs an app opened straight from its disk image from a hidden
 * folder that goes away, where it could neither update itself nor be found again, and an Intel
 * build on Apple silicon would run every agent and dev server under translation. */
function placed(): boolean {
  if (!app.isPackaged || build.dev || build.smoke) return true;
  if (app.runningUnderARM64Translation) {
    const choice = dialog.showMessageBoxSync({
      type: "error",
      message: "This is Toyon for Intel Macs",
      detail: "This Mac has Apple silicon. Download Toyon for Apple silicon from toyon.dev.",
      buttons: ["Open toyon.dev", "Quit"],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 0) void shell.openExternal("https://toyon.dev/#install");
    return false;
  }
  if (app.isInApplicationsFolder()) return true;
  // where it is now, it cannot stay: a hidden folder macOS made for this launch, or a disk image
  const bundle = join(process.resourcesPath, "..", "..");
  let stuck = bundle.includes("/AppTranslocation/");
  try {
    accessSync(bundle, constants.W_OK);
  } catch {
    stuck = true;
  }
  const choice = dialog.showMessageBoxSync({
    type: "question",
    message: "Move Toyon to your Applications folder?",
    detail: "Toyon updates itself from there.",
    buttons: ["Move to Applications", stuck ? "Quit" : "Not Now"],
    defaultId: 0,
    cancelId: 1,
  });
  if (choice === 0) {
    try {
      // quits this copy and opens the moved one
      if (app.moveToApplicationsFolder()) return false;
    } catch (e) {
      dialog.showErrorBox("Toyon could not be moved", e instanceof Error ? e.message : String(e));
    }
  }
  return !stuck;
}
/** one start at a time: a second ask while the CLI is still waiting would start a second CLI */
let connecting: Promise<void> | null = null;

function connect(): Promise<void> {
  connecting ??= (async () => {
    try {
      if (build.dev?.url) {
        await win?.loadURL(build.dev.url);
        return;
      }
      let started = await link.ensure();
      if (!win) return;
      // A Toyon from somewhere else is already up, on the port and the home this app would use.
      // It is used only with a yes, and never stopped without one. One whose login session has
      // ended never gets here: it cannot be used and is stopping on its own, so `ensure` has
      // already replaced it.
      if (started.ok && started.other !== null && !build.dev && !build.smoke && !otherAccepted) {
        const { response } = await dialog.showMessageBox(win, {
          type: "question",
          message: "Another Toyon is already running",
          detail: `It is version ${started.other}, started outside this app, with the same projects. This app is version ${app.getVersion()}. Stopping it stops its chats and the apps it is running.`,
          buttons: ["Use It", "Stop It and Start This One"],
          defaultId: 0,
          cancelId: 0,
        });
        if (response === 1) {
          await infra.run(runtime.bun, [runtime.cli, "stop"], env);
          started = await link.ensure();
          if (!win) return;
        } else {
          otherAccepted = true;
        }
      }
      daemonIs(started.ok);
      if (started.ok) {
        await win.loadURL(started.url);
        await flush();
        if (!settled) {
          settled = true;
          await updates.started();
          const tried = join(app.getPath("userData"), "command-line-tool");
          void linkOnce({
            offered: linkable(),
            tried: () => infra.read(tried) !== null,
            mark: () => writeFileSync(tried, new Date().toISOString()),
            make: async () => (await makeLink()).outcome,
            log: appLog,
          }).catch(() => {});
        }
        return;
      }
      // a smoke run has nobody to press a button: it ends, saying why
      if (build.smoke) {
        console.error(`Toyon did not start: ${started.why}`);
        app.exit(1);
        return;
      }
      // asked again after the log is shown: reading it is not an answer, and the window would
      // otherwise sit on its starting page with nothing starting
      for (;;) {
        const { response } = await dialog.showMessageBox(win, {
          type: "error",
          message: "Toyon did not start",
          detail: started.why,
          buttons: ["Try Again", "Show Log", "Quit"],
          defaultId: 0,
          cancelId: 2,
        });
        if (response === 1) {
          shell.showItemInFolder(join(place.home, DAEMON_FILES.log));
          continue;
        }
        if (response === 2) app.quit();
        else setImmediate(() => void connect());
        break;
      }
    } catch {
      // the load was cut short by another one, or the window closed under it
    } finally {
      connecting = null;
    }
  })();
  return connecting;
}

function open(): void {
  if (win) {
    // a smoke build's window is never put on screen, whatever asks for it
    if (!build.smoke) win.show();
    return;
  }
  win = createWindow({ shells, hidden: build.smoke, pageClosed });
  pointer = new Pointer(debuggerOf(win.webContents));
  win.on("closed", () => {
    win = null;
    pointer = null;
    // no window, so no panel is open in one
    mark(null);
  });
  // A load that failed outright: the daemon is gone and the page that was showing is too. -3 is
  // a load this process cut short itself, to start another.
  win.webContents.on("did-fail-load", (_event, code, _text, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !win) return;
    // The starting page itself did not load. Asking for it again would fail the same way, without
    // end; Toyon is started all the same, behind a bare window.
    if (url.startsWith("data:")) {
      void connect();
      return;
    }
    void win.loadURL(startingPage()).then(connect, () => {});
  });
  void win.loadURL(startingPage()).then(connect, () => {});
}

/** Whether this copy of the app is one a `toyon` on the PATH can point at (cliLink.ts). */
const linkable = (): boolean => linkOffered(build, app.isPackaged, app.isInApplicationsFolder());

/** Have the CLI put `toyon` on the person's PATH. It is the CLI's to do: it can ask the login
 * shell which folders are on that PATH, and an app opened from the Dock has only the system's. */
async function makeLink(): Promise<{ outcome: ReturnType<typeof readOutcome>; why: string }> {
  const ran = await infra.run(runtime.bun, [runtime.cli, "link"], env);
  return { outcome: readOutcome(ran.stdout), why: ran.stderr.trim().split("\n").pop() ?? "" };
}

/** tell the shell a menu item naming one of its chords was pressed; the page does the rest */
function pressChord(press: ChordMenuPress): void {
  if (win) tellPage(win.webContents, APP_CHORD_EVENT, press);
}

/** A window that showed a page was closed. The shell is told: what was done in that window, a
 * sign-in most of all, is what a preview that went blank was waiting for. */
function pageClosed(): void {
  const note: AppPageNote = { t: "window-closed" };
  if (win) tellPage(win.webContents, APP_PAGE_EVENT, note);
  showMenu(BrowserWindow.getFocusedWindow());
}

async function act(what: MenuAct): Promise<void> {
  switch (what) {
    case "start":
      open();
      await connect();
      break;
    case "stop-quit": {
      const { response } = await dialog.showMessageBox({
        type: "question",
        message: "Stop Toyon and quit?",
        detail: "Chats that are replying stop, and so do the apps Toyon is running.",
        buttons: ["Stop and Quit", "Cancel"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) break;
      await infra.run(runtime.bun, [runtime.cli, "stop"], env);
      app.quit();
      break;
    }
    case "check-updates":
      await dialog.showMessageBox({ type: "info", message: await updates.checkNow() });
      break;
    case "restart-update": {
      const waits = await updates.installNow();
      if (waits !== null) await dialog.showMessageBox({ type: "info", message: waits });
      break;
    }
    case "install-cli": {
      const { outcome, why } = await makeLink();
      if (outcome === null) {
        await dialog.showMessageBox({ type: "error", message: "The toyon command was not installed", detail: why });
        break;
      }
      const said = linkDialog(outcome);
      if (said.copy === null) {
        await dialog.showMessageBox({ type: "info", message: said.message, detail: said.detail });
        break;
      }
      const { response } = await dialog.showMessageBox({
        type: "info",
        message: said.message,
        detail: said.detail,
        buttons: ["Copy Line", "Cancel"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) clipboard.writeText(said.copy);
      break;
    }
    case "reload-shell":
      win?.webContents.reloadIgnoringCache();
      break;
    case "devtools":
      win?.webContents.openDevTools({ mode: "detach" });
      break;
    case "fullscreen": {
      const front = BrowserWindow.getFocusedWindow();
      front?.setFullScreen(!front.isFullScreen());
      break;
    }
    case "emoji":
      app.showEmojiPanel();
      break;
    case "help":
      await shell.openExternal(DOCS);
      break;
    case "notes":
      // The shell reads the notes of the version that is running, from the daemon. With no shell
      // in the window to ask, the browser shows the newest ones.
      if (win && classify(win.webContents.getURL(), shells) === "shell") {
        open();
        tellPage(win.webContents, APP_MENU_EVENT, "release-notes" satisfies AppMenuAsk);
      } else {
        await shell.openExternal(NOTES);
      }
      break;
    case "repo":
      await shell.openExternal(REPO);
      break;
    case "report":
      await shell.openExternal(`${REPO}/issues/new`);
      break;
    case "logs":
      shell.showItemInFolder(join(place.home, DAEMON_FILES.log));
      break;
  }
}

function menuItem(entry: MenuEntry): MenuItemConstructorOptions {
  switch (entry.kind) {
    case "separator":
      return { type: "separator" };
    case "role":
      return { role: entry.role as MenuItemConstructorOptions["role"] };
    case "chord": {
      const toggle = entry.check ? MENU_TOGGLES.find((id) => id === entry.id) : undefined;
      return {
        label: entry.label,
        accelerator: entry.accelerator,
        ...(toggle ? { id: toggle, type: "checkbox" as const, checked: checks?.[toggle] ?? false } : {}),
        click: (item, _window, event) => {
          // A checkbox marks itself on a press. The mark is the shell's to give: the press may
          // do nothing where the keyboard is, and the shell says so once the panel has moved.
          if (toggle) item.checked = checks?.[toggle] ?? false;
          pressChord({ id: entry.id, byKey: event.triggeredByAccelerator === true });
        },
      };
    }
    case "act":
      return {
        id: entry.act,
        label: entry.label,
        ...(entry.hidden ? { visible: false } : {}),
        ...(entry.accelerator ? { accelerator: entry.accelerator } : {}),
        click: () => void act(entry.act).catch(() => {}),
      };
  }
}

/** the shell window's menus, and the ones a window that shows a page has while it is in front */
let menus: { shell: Menu; page: Menu } | null = null;

function installMenu(): void {
  const made = (sections: MenuSection[]): Menu =>
    Menu.buildFromTemplate(
      sections.map((section): MenuItemConstructorOptions => {
        const items = section.items.map(menuItem);
        // the window menu is the system's whole; the others carry their own items under its role
        if (section.role === "windowMenu") return { role: "windowMenu" };
        return { label: section.label, ...(section.role ? { role: section.role } : {}), submenu: items };
      }),
    );
  const opts = { commandLine: linkable() };
  menus = { shell: made(menuTemplate(opts)), page: made(pageMenuTemplate(opts)) };
  Menu.setApplicationMenu(menus.shell);
}

/** which of the menu's toggles the shell last said are on; null with no shell to say */
let checks: MenuChecks | null = null;

/** Mark the panels that are open and the preview that fills the window, as the shell tells it. */
function mark(on: MenuChecks | null): void {
  checks = on;
  for (const id of MENU_TOGGLES) {
    const item = menus?.shell.getMenuItemById(id);
    if (item) item.checked = on?.[id] ?? false;
  }
}

/** The Toyon menu offers Start while Toyon is not running and Stop while it is, as the app last
 * heard: from its own start, and from the watch below for a Toyon stopped from a terminal. */
function daemonIs(up: boolean): void {
  for (const menu of menus ? [menus.shell, menus.page] : []) {
    for (const [id, shown] of Object.entries(daemonItems(up))) {
      const item = menu.getMenuItemById(id);
      if (item) item.visible = shown;
    }
  }
}

/** The menu bar follows the window in front. A menu's keys go to the app whichever window has the
 * keyboard, and the shell's chords pressed over a page's window would act on the shell behind it. */
function showMenu(front: BrowserWindow | null): void {
  if (menus) Menu.setApplicationMenu(front !== null && front !== win ? menus.page : menus.shell);
}

// A build from a checkout keeps its lock, its window's place and its pages' storage apart from the
// installed app's: all three live in this folder, and with one folder the second of the two to
// start would find the lock taken and quit.
if (build.dev && !app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", join(app.getPath("appData"), "Toyon Dev"));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.userAgentFallback = appUserAgent(app.userAgentFallback, app.getName(), app.getVersion());
  // read by macOS once, before the app is ready
  systemPreferences.registerDefaults(SYSTEM_EDIT_ITEMS_OFF);
  // The shell asks for the pointer on a point of a preview. Heard only from the page at the top
  // of the window while that page is the shell: a frame has no way to send this, and a page the
  // window should never be on gets no answer but no.
  ipcMain.handle(POINT_CHANNEL, (event, raw: unknown) => {
    const from = event.senderFrame;
    if (!win || !pointer || !from || from !== win.webContents.mainFrame) return false;
    if (classify(from.url, shells) !== "shell") return false;
    const ask = readPoint(raw);
    return ask ? pointer.move(ask) : false;
  });
  // The shell says which panels are open. Heard from the shell at the top of the window alone, as
  // the pointer is asked for above.
  ipcMain.on(CHECKS_CHANNEL, (event, raw: unknown) => {
    const from = event.senderFrame;
    if (!win || !from || from !== win.webContents.mainFrame) return;
    if (classify(from.url, shells) !== "shell") return;
    const on = readChecks(raw);
    if (on) mark(on);
  });
  app.on("second-instance", open);
  // both can arrive before the app is ready, as the reason it was started
  app.on("open-file", (event, path) => {
    event.preventDefault();
    take(path);
  });
  // a toyon: link asks for Toyon and names nothing to open: the window is the answer
  app.on("open-url", (event) => {
    event.preventDefault();
    if (app.isReady()) open();
  });
  // the app stays in the Dock with its window closed, as a Mac app does
  app.on("window-all-closed", () => {});
  app.on("activate", open);
  app.on("browser-window-focus", (_event, front) => showMenu(front));
  void app.whenReady().then(() => {
    if (!placed()) {
      app.quit();
      return;
    }
    guardSession(session.defaultSession, shells, (contents) => contents === win?.webContents);
    installMenu();
    open();
    // A daemon that crashed is started again; one that was stopped, or is restarting itself, is
    // left alone, and the shell says it is not running.
    setInterval(() => void updates.tick().catch(() => {}), UPDATE_TICK_MS);
    setInterval(() => {
      if (connecting || build.dev?.url) return;
      void link.health().then((up) => {
        daemonIs(up !== null);
        if (!up && win && link.crashed()) void connect();
      });
    }, WATCH_MS);
  });
}
