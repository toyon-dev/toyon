// A page shown in a window of its own: a popup a preview opened, or a page the shell was asked to
// show whole. It is in the session the previews are in, so a sign-in done there is theirs too.

/** The window's title. The window has no address bar, and a person about to type a password has
 * to see whose page it is, so the title starts with the host and the page's own title follows. */
export function pageTitle(url: string, title: string): string {
  let host = "";
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:") host = u.host;
  } catch {
    // no address yet: a popup that starts empty
  }
  const own = title.trim();
  if (host === "") return own;
  // a page with no title of its own is given its address as one, which the host already says
  return own === "" || url.includes(own) ? host : `${host}: ${own}`;
}

/** the title of a window whose page did not load: Electron draws nothing in its place */
export function failedTitle(url: string): string {
  const at = pageTitle(url, "");
  return at === "" ? "The page did not load" : `${at}: the page did not load`;
}
