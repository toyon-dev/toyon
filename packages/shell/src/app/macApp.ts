import { APP_WINDOW_FEATURES } from "@toyon/shared";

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
