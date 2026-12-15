// What a page in the Mac app may do. Electron grants every permission a page asks for unless
// told otherwise, and a browser's own prompts are not there to ask the person, so the answer is
// decided here by whose page is asking: the shell, a preview it frames, or a page shown in a
// window of its own.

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

/** a page from somewhere else, shown whole in a window: what a browser tab does without asking */
const OUTSIDE = new Set(["clipboard-sanitized-write", "fullscreen"]);

/** Okta's own hosts, where a company's sign-in page is served unless it gave the page a name of
 * its own. That page signs a person in through Okta Verify, an app on this machine: it reads
 * whether it may reach this machine, and where the answer is no it stops there and tells the
 * person to change a browser setting the app does not have. Where the answer is yes it talks to
 * the app's server on loopback, and opens the app by the app's own link when nothing answers. */
const SIGN_IN_HOST = /^[a-z0-9-]+\.(okta|oktapreview|okta-emea)\.com$/;

/** the one address a sign-in page may hand to another app: Okta Verify's */
const SIGN_IN_APP = "com-okta-authenticator:";

export function isSignInPage(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && SIGN_IN_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

export function opensSignInApp(url: string): boolean {
  try {
    return new URL(url).protocol === SIGN_IN_APP;
  } catch {
    return false;
  }
}

/** What a page asked for beyond the permission's name: its own address, and for `openExternal`
 * the address it wants another app to open. */
export interface Ask {
  page: string;
  opens?: string;
}

/** what a sign-in page gets on top of an outside page's share: the way to its app, and nothing more */
function allowsSignIn(permission: string, ask: Ask): boolean {
  if (!isSignInPage(ask.page)) return false;
  if (NETWORK.includes(permission)) return true;
  return permission === "openExternal" && ask.opens !== undefined && opensSignInApp(ask.opens);
}

/** Whose page is asking, from where it sits. The top of the shell's window is the shell or it is
 * nothing. Every frame under it is a page the shell framed or one nested in such a page: a
 * preview, whatever its address, since a machine listed beside this one serves its previews from
 * its own name and not from this machine. A window that shows a page has no shell in it: a page
 * served from this machine is a preview there, framed or not, and any other is an outside page. */
export function asker(kind: PageKind, isMainFrame: boolean, inShellWindow: boolean): PageKind {
  if (!inShellWindow) return kind === "preview" ? "preview" : "external";
  if (!isMainFrame) return "preview";
  return kind === "shell" ? "shell" : "other";
}

export function allowsPermission(permission: string, asker: PageKind, ask?: Ask): boolean {
  if (asker === "shell") return SHELL.has(permission);
  if (asker === "preview") return PREVIEW.has(permission);
  if (asker === "external") return OUTSIDE.has(permission) || (ask !== undefined && allowsSignIn(permission, ask));
  return false;
}

/** where a navigation of the shell window's own page goes: it stays on the shell and nowhere else */
export function onNavigate(to: PageKind): "stay" | "browser" | "drop" {
  if (to === "shell") return "stay";
  // a preview opened whole belongs in the browser too: the window has no bar to come back with
  return to === "other" ? "drop" : "browser";
}

/** Where a navigation of a page's window goes. Anywhere a sign-in sends it, which ends on an
 * address nobody can list beforehand. Never the shell: that page reads its token from storage
 * and would be a second Toyon, in a window made for somebody else's page. */
export function onPageNavigate(to: PageKind): "stay" | "drop" {
  return to === "shell" ? "drop" : "stay";
}

/** Where a page asked for in a new window goes. A popup is a window of the app's: the page that
 * opened it waits to hear from it, and a sign-in done there is one the previews share, neither of
 * which the browser can give. A popup may start empty and be sent to its address after. Any other
 * web page is a link, and goes to the browser; a mail link goes to the mail app, and a sign-in
 * page's link to its app goes to that app. `opener` is the page at the top of the window asking. */
export function onOpen(
  url: string,
  kind: PageKind,
  disposition: string,
  opener: string,
): "window" | "browser" | "drop" {
  const popup = disposition === "new-window";
  if (kind === "preview" || kind === "external") return popup ? "window" : "browser";
  if (kind === "shell") return "browser";
  if (popup && url === "about:blank") return "window";
  if (opensSignInApp(url) && isSignInPage(opener)) return "browser";
  return url.startsWith("mailto:") ? "browser" : "drop";
}
