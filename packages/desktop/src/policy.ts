// What a page in the Mac app may do. Electron grants every permission a page asks for unless
// told otherwise, and a browser's own prompts are not there to ask the person, so the answer is
// decided here by whose page is asking: the shell, a preview it frames, or a page shown in a
// window of its own. A request a page sends to this machine or its network is answered from the
// same table, since in Electron a refused permission stops nothing by itself.

import { isLoopbackHost } from "@toyon/shared";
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

/** the two networks a browser keeps a public page out of, by the permission that opens each */
export type Network = "loopback-network" | "local-network";

function ipv4Network(a: number, b: number): Network | null {
  // 0.0.0.0 reaches this machine's own listeners
  if (a === 127 || a === 0) return "loopback-network";
  const local =
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    // addresses a machine gives itself, and the range a carrier or a tailnet hands out
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127);
  return local ? "local-network" : null;
}

/** an IPv6 address as a URL's host carries it, less the brackets: lowercase, zeros run together */
function ipv6Network(address: string): Network | null {
  if (address === "::1" || address === "::") return "loopback-network";
  // an IPv4 address written as an IPv6 one, which a URL's host carries in hex
  const mapped = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(address);
  if (mapped?.[1]) {
    const high = Number.parseInt(mapped[1], 16);
    return ipv4Network(high >> 8, high & 0xff);
  }
  const first = address.startsWith("::") ? 0 : Number.parseInt(address, 16);
  // unique local addresses (fc00::/7) and link-local ones (fe80::/10)
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 ? "local-network" : null;
}

/** Which network a host is on, told from the host alone: this machine, the network around it, or
 * null for anywhere else. `host` is a URL's hostname, which has an IPv4 address in its plain
 * dotted form however the page wrote it. A name says nothing about where it leads unless it can
 * lead to one place only: `localhost`, and `.local`, which the machines on the same network
 * answer. */
function networkOf(host: string): Network | null {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (isLoopbackHost(name)) return "loopback-network";
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(name);
  if (v4) return ipv4Network(Number(v4[1]), Number(v4[2]));
  if (name.startsWith("[")) return ipv6Network(name.slice(1, -1));
  return name.endsWith(".local") ? "local-network" : null;
}

/** Where an address leads, read off the address: the network its host is on, or null for anywhere
 * else and for an address that names no machine (a blob, a data: page). A name that some server
 * far away resolves to this machine reads as anywhere else. That is the one request a server here
 * can turn away itself, by the name it was asked for, and a request by address is the one it
 * cannot tell from the person's own. */
export function reaches(url: string): Network | null {
  try {
    return networkOf(new URL(url).hostname);
  } catch {
    return null;
  }
}

const WEB_PAGE = /^https?:/;

/** The page a request is judged as: the origin that issued it, which a frame keeps through every
 * redirect and a worker has with no page behind it. A page with no origin of its own (a sandboxed
 * frame, a data: page) is the nearest page around it that has one: `around` is its frame's address
 * and each parent's, innermost first. `"null"` when nothing around it has one either, and null
 * for a request no page issued: the app's own. */
export function sender(origin: string | undefined, around: readonly string[]): string | null {
  if (origin !== undefined && origin !== "null") return origin;
  return around.find((url) => WEB_PAGE.test(url)) ?? origin ?? null;
}

/** Whether a request may be sent. `network` is where it leads (`reaches`) and `type` is Electron's
 * word for what it is for. A page going somewhere is not a page reaching for something: a sign-in
 * ends on an address nobody can list beforehand, this machine included, so the top of a window
 * goes where it is sent (`onPageNavigate`). Anything else a page loads, frames or connects to on
 * this machine or its network needs the permission that names that network. A page that is on
 * the network itself, by its own address, reaches its neighbours as it would in a browser, and
 * still not this machine. */
export function allowsRequest(network: Network | null, type: string, asker: PageKind, ask: Ask): boolean {
  if (network === null || type === "mainFrame") return true;
  if (network === "local-network" && reaches(ask.page) !== null) return true;
  return allowsPermission(network, asker, ask);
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
