import { APP_WINDOW_FEATURES, type MenuChecks } from "@toyon/shared";

/** Whether this page is the Mac app's own window (packages/desktop). The app marks its user agent,
 * and the inline script in index.html turns that into `data-mac-app` on the root element before
 * the first paint, so the stylesheets and this read agree from the first frame. A shell framed
 * inside a preview is not that window, whatever the user agent says, and is left unmarked there.
 * globalThis, so code under a test with no document reads as a browser tab. */
export function inMacApp(): boolean {
  return globalThis.document?.documentElement.dataset.macApp !== undefined;
}

/** Show a page whole in a window of the Mac app's. The window is in the session the previews are
 * in, which the person's browser is not: a sign-in done there is one the previews have. */
export function openInWindow(url: string): void {
  window.open(url, "_blank", APP_WINDOW_FEATURES);
}

declare global {
  interface Window {
    /** What the Mac app hands its own window's page and no frame inside it (desktop preload.ts):
     * its pointer put on a point of one preview's viewport, in that page's CSS pixels. `frame` is
     * the worktree, as the frame's `data-frame` names it. And the marks in its menu, which it
     * is told. */
    toyonApp?: {
      point?: (ask: { frame: string; at: [x: number, y: number] }) => Promise<boolean>;
      checks?: (on: MenuChecks) => void;
    };
  }
}

/** The app's real pointer, where this page has one: the Mac app's own window can move it inside a
 * preview, which is what makes CSS `:hover` hold there. A browser tab has none, and an app from
 * before it could says nothing here. Given a worktree and a point of its page's viewport, the
 * answer is whether the pointer is on the point now. */
export function appPointer(): ((id: string, at: [x: number, y: number]) => Promise<boolean>) | null {
  if (!inMacApp()) return null;
  const point = globalThis.window?.toyonApp?.point;
  return typeof point === "function" ? (id, at) => point({ frame: id, at }) : null;
}

/** The marks in the Mac app's menu, where this page has one: the menu shows which panels are open
 * and cannot see the shell, so it is told. A browser tab has no menu, and an app from before the
 * marks takes none. */
export function appMenuMarks(): ((on: MenuChecks) => void) | null {
  if (!inMacApp()) return null;
  const checks = globalThis.window?.toyonApp?.checks;
  return typeof checks === "function" ? checks : null;
}
