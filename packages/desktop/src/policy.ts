// What the Mac app's window lets a page do. Electron grants every permission a page asks for
// unless told otherwise, and a browser's own prompts are not there to ask the person, so the
// answer is decided here by whose page is asking: the shell, or a preview it frames.

import type { PageKind } from "./origins.ts";

/** Reaching this machine and its network. The shell and every preview are served from this
 * machine, and a project's own server may be anywhere on the person's network, so the browser's
 * guard for a public page reaching inward has nothing to guard here. */
const NETWORK = ["local-network", "loopback-network", "local-network-access"];

/** Electron's names for what a page can ask for */
const SHELL = new Set([
  ...NETWORK,
  "clipboard-read",
  "clipboard-sanitized-write",
  "notifications",
  "fullscreen",
  // saving a file dropped onto the window back to where it came from
  "fileSystem",
]);

/** what the shell's frame already hands a preview in a browser tab, less the four that open a
 * dialog of the browser's own (share, screen capture, passkeys, payment): there is no such dialog
 * here, so those stay refused */
const PREVIEW = new Set([
  ...NETWORK,
  "screen-wake-lock",
  "fullscreen",
  "pointerLock",
  "keyboardLock",
  "clipboard-sanitized-write",
  "mediaKeySystem",
  "sensors",
]);

/** Whose page is asking, from where it sits in the window. The top of the window is the shell or
 * it is nothing. Every frame under it is a page the shell framed or one nested in such a page: a
 * preview, whatever its address, since a machine listed beside this one serves its previews from
 * its own name and not from this machine. */
export function asker(kind: PageKind, isMainFrame: boolean): PageKind {
  if (!isMainFrame) return "preview";
  return kind === "shell" ? "shell" : "other";
}

export function allowsPermission(permission: string, asker: PageKind): boolean {
  if (asker === "shell") return SHELL.has(permission);
  if (asker === "preview") return PREVIEW.has(permission);
  return false;
}

/** where a navigation of the window's own page goes: it stays on the shell and nowhere else */
export function onNavigate(to: PageKind): "stay" | "browser" | "drop" {
  if (to === "shell") return "stay";
  // a preview opened whole belongs in the browser too: the window has no bar to come back with
  return to === "other" ? "drop" : "browser";
}

/** a new window is never the app's: a web page goes to the browser, a mail link to the mail app */
export function onOpen(url: string, kind: PageKind): "browser" | "drop" {
  if (kind !== "other") return "browser";
  return url.startsWith("mailto:") ? "browser" : "drop";
}
