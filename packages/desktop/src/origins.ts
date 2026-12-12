// Whose page a URL is, as the Mac app's window sees it. The window shows the shell and nothing
// else at the top; the shell frames previews of the person's own apps, which are untrusted; and
// anything further out belongs in their browser.

import { isLoopbackHost } from "@toyon/shared";

export type PageKind = "shell" | "preview" | "external" | "other";

/** `shells` are the origins the window may show at the top: the daemon's, on this machine */
export function classify(url: string, shells: readonly string[]): PageKind {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "other";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "other";
  if (shells.includes(u.origin)) return "shell";
  // everything else served from this machine is something the person's project runs
  return isLoopbackHost(u.hostname) ? "preview" : "external";
}
