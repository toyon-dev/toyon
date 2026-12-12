// The Mac app's main process. It runs no Toyon itself: it finds or starts the daemon through the
// CLI, shows the daemon's shell in one window, and gives that window the things a browser tab
// cannot have, a menu and a place in the Dock.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { APP_CHORD_EVENT, type ChordMenuPress, DAEMON_FILES } from "@toyon/shared";
import { app, type BrowserWindow, dialog, Menu, type MenuItemConstructorOptions, session, shell } from "electron";
import { cliEnv, type DaemonInfra, DaemonLink, daemonPlace } from "../src/daemon.ts";
import { type MenuAct, type MenuEntry, menuTemplate } from "../src/menu.ts";
import { locateRuntime, readBuild } from "../src/runtime.ts";
import { appUserAgent } from "../src/userAgent.ts";
import { createWindow, guardSession, startingPage } from "./window.ts";

/** how often a window that is open asks whether the daemon is still there */
const WATCH_MS = 5000;

const DOCS = "https://toyon.dev/docs/";
const NOTES = "https://github.com/toyon-dev/toyon/blob/main/CHANGELOG.md";

const build = readBuild(JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")));

// A debugging port on the app is a door into the shell for anything on the machine, token and
// all, and the daemon behind it stays up after the window goes. Only a build made for the smoke
// test opens one.
const DEBUG_SWITCH = /^--(remote-debugging-(port|pipe)|inspect)/;
if (!build.smoke && process.argv.some((arg) => DEBUG_SWITCH.test(arg))) app.exit(1);

const runtime = locateRuntime(process.resourcesPath, build);
const place = daemonPlace(build, homedir());

const infra: DaemonInfra = {
  health: async (base) => {
    try {
      const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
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

let win: BrowserWindow | null = null;
/** one start at a time: a second ask while the CLI is still waiting would start a second CLI */
let connecting: Promise<void> | null = null;

function connect(): Promise<void> {
  connecting ??= (async () => {
    try {
      if (build.dev?.url) {
        await win?.loadURL(build.dev.url);
        return;
      }
      const started = await link.ensure();
      if (!win) return;
      if (started.ok) {
        await win.loadURL(started.url);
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
  win = createWindow({ shells, hidden: build.smoke });
  win.on("closed", () => {
    win = null;
  });
  // A load that failed outright: the daemon is gone and the page that was showing is too. -3 is
  // a load this process cut short itself, to start another.
  win.webContents.on("did-fail-load", (_event, code, _text, _url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !win) return;
    void win.loadFile(startingPage()).then(connect, () => {});
  });
  void win.loadFile(startingPage()).then(connect, () => {});
}

/** tell the shell a menu item naming one of its chords was pressed; the page does the rest */
function pressChord(press: ChordMenuPress): void {
  const script = `window.dispatchEvent(new CustomEvent(${JSON.stringify(APP_CHORD_EVENT)}, { detail: ${JSON.stringify(press)} }))`;
  // a window between pages has nothing to press
  win?.webContents.executeJavaScript(script).catch(() => {});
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
    case "reload-shell":
      win?.webContents.reloadIgnoringCache();
      break;
    case "devtools":
      win?.webContents.openDevTools({ mode: "detach" });
      break;
    case "help":
      await shell.openExternal(DOCS);
      break;
    case "notes":
      await shell.openExternal(NOTES);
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
    case "chord":
      return {
        label: entry.label,
        accelerator: entry.accelerator,
        click: (_item, _window, event) => pressChord({ id: entry.id, byKey: event.triggeredByAccelerator === true }),
      };
    case "act":
      return {
        label: entry.label,
        ...(entry.accelerator ? { accelerator: entry.accelerator } : {}),
        click: () => void act(entry.act).catch(() => {}),
      };
  }
}

function installMenu(): void {
  const template = menuTemplate().map((section): MenuItemConstructorOptions => {
    const items = section.items.map(menuItem);
    // the window menu is the system's whole; the others carry their own items under its role
    if (section.role === "windowMenu") return { role: "windowMenu" };
    return { label: section.label, ...(section.role ? { role: section.role } : {}), submenu: items };
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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
  app.on("second-instance", open);
  // the app stays in the Dock with its window closed, as a Mac app does
  app.on("window-all-closed", () => {});
  app.on("activate", open);
  void app.whenReady().then(() => {
    guardSession(session.defaultSession, shells);
    installMenu();
    open();
    // A daemon that crashed is started again; one that was stopped, or is restarting itself, is
    // left alone, and the shell says it is not running.
    setInterval(() => {
      if (!win || connecting || build.dev?.url) return;
      void link.health().then((up) => {
        if (!up && link.crashed()) void connect();
      });
    }, WATCH_MS);
  });
}
