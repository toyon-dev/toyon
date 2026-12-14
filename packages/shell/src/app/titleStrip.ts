import { useSyncExternalStore } from "react";

/** Whether the top bar is this window's title bar: the Mac app's window, or a browser's installed
 * window with its controls laid over the page. The inline script in index.html sets
 * `data-title-strip` on the root element before the first paint and keeps it level with the
 * browser's display mode, and the stylesheets key the bar on it, so this reads the mark and
 * asks nothing itself. globalThis, so code under a test with no document reads as a tab. */
export function titleStrip(): boolean {
  return globalThis.document?.documentElement.dataset.titleStrip !== undefined;
}

function subscribe(changed: () => void): () => void {
  const seen = new MutationObserver(changed);
  seen.observe(document.documentElement, { attributes: true, attributeFilter: ["data-title-strip"] });
  return () => seen.disconnect();
}

/** the same, live: a browser lets a person put its own title bar back while the window is open */
export function useTitleStrip(): boolean {
  return useSyncExternalStore(subscribe, titleStrip);
}
