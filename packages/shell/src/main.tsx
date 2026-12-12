import type { ServerMsg } from "@toyon/shared";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.tsx";
import { LetMeIn } from "./app/LetMeIn.tsx";
import { inMacApp } from "./app/macApp.ts";
import { framedNow, frameNow, installFrame, touchNow } from "./app/phone.ts";
import { installPhoneHistory } from "./app/phoneHistory.ts";
import { takeShared } from "./app/share.ts";
import { MachinesProvider } from "./state/context.tsx";
import { migrateStorage, STORAGE } from "./state/keys.ts";
import { createMachine } from "./state/machine.ts";
import { createMachines } from "./state/machines.ts";
import { idbStore } from "./state/snapshotStore.ts";
import { ErrorBoundary, markStaleBuild } from "./ui/ErrorBoundary.tsx";
import "./styles/tokens.css";
import "./styles/base.css";
import { applyTheme, cachedDaylight, cachedTheme, onPrefersDarkChange, prefersDark } from "./theme.ts";
import { hasToken, saveToken, servingToken } from "./ws.ts";

// tell an injected preview bridge that this document is a shell, so it leaves the chords to us
// (toyon inside toyon: without this the outer shell takes every keystroke meant for this one)
window.__toyonShell = true;
// a shell shown in another shell's preview: base.css lets its scrolls chain out to the window
const framed = framedNow();
if (framed) document.documentElement.dataset.framed = "";

migrateStorage(location.origin);

// paint the last-used theme before React mounts: the daemon's hello replaces it moments later
const cached = cachedTheme();
applyTheme(cached);

function read(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

/** per-tab id: a worktree created from this tab steals focus here and nowhere else */
function clientId(): string {
  const existing = read(sessionStorage, STORAGE.client);
  if (existing) return existing;
  const id = Math.random().toString(36).slice(2, 10);
  try {
    sessionStorage.setItem(STORAGE.client, id);
  } catch {}
  return id;
}

// The machines this page lists: the one that served it, from its own address and the token it
// gave this browser, and every other that machine's daemon lists (state/machines.ts). Each has a
// store, a socket and a slice of storage of its own; the browser's facts are read once here and
// shared.
const env = {
  cached,
  systemDark: prefersDark(),
  daylight: cachedDaylight(),
  clientId: clientId(),
  frame: frameNow(),
  touch: touchNow(),
  reload: () => window.location.reload(),
  // one connection to the browser's database, whichever machine is writing
  snapshots: idbStore(),
};
const machines = createMachines({
  serving: { origin: location.origin, token: servingToken() },
  build: (init) => createMachine(init, env),
});

// the window's facts reach every store: a machine not on screen still lays its state out for the
// frame it will be shown in, and follows the system's dark side
installFrame({ dispatch: (a) => machines.broadcast(a) });
onPrefersDarkChange((v) => machines.broadcast({ a: "system-dark", v }));
// the phone's way back is one history per machine on screen: a switch starts it over on the
// list of the machine switched to, which is where a switch lands. A framed shell lays none: its
// entries would be the outer tab's, stacked over the outer shell's, and its list re-laid over the
// floor on every back would take every swipe the outer shell spends on its preview and keep it.
const installHistory = (store: Parameters<typeof installPhoneHistory>[0]) =>
  framed ? () => {} : installPhoneHistory(store);
let uninstallHistory = installHistory(machines.active().store);
let shown = machines.active();
machines.subscribe(() => {
  const next = machines.active();
  if (next === shown) return;
  shown = next;
  uninstallHistory();
  if (next.store.getState().frame === "phone") next.store.dispatch({ a: "screen", to: "home" });
  uninstallHistory = installHistory(next.store);
});

// a rebuilt shell rotates every hashed chunk name, so a tab open across a rebuild imports a URL the
// daemon no longer has. Vite fires this before the rejection reaches render: flag it and let it
// throw, so the boundary can say a reload is the fix. preventDefault here would resolve the import
// to undefined and crash inside React.lazy anyway.
window.addEventListener("vite:preloadError", markStaleBuild);

// The hello the inline script in index.html asked for before this bundle loaded, from the machine
// that served the page. Applied through the same reducer as the socket's, so the first paint is
// the real project; a daemon that is down answers null and the page paints as it always has. The
// render waits for it rather than racing it: it is normally resolved long before this line runs,
// and a paint without it is the flash this exists to remove.
declare global {
  interface Window {
    toyonBoot?: Promise<unknown>;
  }
}
// The last-known machine is read back alongside: a page whose daemon does not answer opens on what
// it last knew (recall.ts), and a hello that arrives first wins.
const booted = Promise.all([
  (window.toyonBoot ?? Promise.resolve(null)).then((boot) => {
    const msg = boot as ServerMsg | null;
    machines.active().boot(msg && typeof msg === "object" && msg.t === "hello" ? msg : null);
  }),
  machines.active().recalled,
]).catch((e) => {
  // whatever went wrong before the first paint, the page paints: a blank window says nothing
  console.error("boot", e);
});

// A browser that opened this address with no token has nothing to show but the ask: it knocks,
// and the token a yes brings loads this page again as the shell.
function letIn(token: string) {
  saveToken(token);
  window.location.reload();
}
const root = createRoot(document.getElementById("root")!);
booted.then(() => {
  // rendered in one go, so the screen stands before the ground under it goes
  flushSync(() =>
    root.render(
      <React.StrictMode>
        <ErrorBoundary>
          {!hasToken() ? (
            <LetMeIn origin={location.origin} machine={location.host} onToken={letIn} />
          ) : (
            <MachinesProvider machines={machines}>
              <App />
            </MachinesProvider>
          )}
        </ErrorBoundary>
      </React.StrictMode>,
    ),
  );
  // the ground the page painted before this bundle ran (index.html) has done its job: from here
  // the stylesheet's ground is the one. The mark it drew for the wait is answered by the screen.
  document.documentElement.style.removeProperty("background");
  document.documentElement.style.removeProperty("--boot-ink");
  document.getElementById("boot")?.remove();
  // files a phone's share sheet sent in, which the worker put by for this page: they attach in
  // the composer the machine that served the page opens on
  if (hasToken()) void takeShared(machines.active().store);
});

// Not in the Mac app's window: on this machine the worker's one job is the not-running page, and
// there the app itself starts Toyon again. A worker would answer the failed load first, and the
// app would never hear that there was one.
if ("serviceWorker" in navigator && !inMacApp()) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
