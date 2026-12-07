/**
 * Which preview frame the centre paints.
 *
 * Not always the selected worktree's. A frame mounts blank: the iframe is created when the
 * worktree's server answers, and the page inside it arrives some time after that, so painting it
 * straight away puts a white frame where an app was on screen a moment earlier. A switch a send
 * makes keeps the frame it is leaving until the one arriving has drawn a page. A switch a hand
 * makes does not: the person asked for that row and is waiting to see it, and the app they left
 * still on screen reads as the switch not having happened. The rules are here rather than in the
 * component because each is a judgement: what may stand in for what.
 */

/** What a preview's page may ask the browser for that a frame from another origin is refused
 * unless the frame says otherwise. The page is the person's own app and the preview is where it
 * is tried: a game asks for the whole screen and reads a gamepad as it would in a tab of its own.
 * Chromium hands a gamepad to any frame; Firefox and Safari wait for this. */
export const FRAME_ALLOW = "fullscreen; gamepad";

/** the frame a switch keeps on screen while the one coming in is still blank: the one leaving, if
 * the one coming in is the row a send moved the selection onto (`carryTo`) and both belong to the
 * same project. Another project's app is not a stand-in for this one, however briefly. */
export function carriedFrame(o: {
  leaving: string | null;
  arriving: string | null;
  /** the row a send moved the selection onto, as the store names it; a hand's choice names none */
  carryTo: string | null;
  repoOf: (id: string) => string | null;
}): string | null {
  const { leaving, arriving } = o;
  if (!leaving || !arriving || leaving === arriving || arriving !== o.carryTo) return null;
  return o.repoOf(leaving) === o.repoOf(arriving) ? leaving : null;
}

/** The route a frame opens at: the page its worktree was last on, as the store remembers it, or
 * the root with nothing remembered. A frame comes down while hidden a while, asleep, or dead under
 * a proxy restart, and the store's page outlives it, so the one that goes back up returns to that
 * page rather than the app's front door. The path, query and hash are kept (a hash router's route
 * is its hash); the origin is dropped, since the address is composed against the preview's own
 * base and a page remembered under another host or port is still the same route. */
export function mountPath(pageUrl: string | undefined): string {
  if (!pageUrl) return "/";
  try {
    const u = new URL(pageUrl);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return "/";
  }
}

/** what is painted: the selected worktree's frame once it has drawn a page, else the frame being
 * carried while it is still mounted (it comes down on its own timer), else nothing */
export function shownFrame(o: {
  previewId: string | null;
  painted: boolean;
  /** the selected worktree's own server answers, so its frame is up or on its way */
  ready: boolean;
  carry: string | null;
  mounted: readonly string[];
}): string | null {
  // nothing selected is nothing to show: the centre has its own view there (a chat, an archived
  // page), and a carried app under it would be another worktree's
  if (o.previewId === null) return null;
  if (o.painted) return o.previewId;
  // no frame is coming yet, so the boot pane has the honest answer: a stale app left up for seconds
  // is something to click on by mistake. The carry covers only the gap between a frame existing
  // and its app drawing.
  if (!o.ready) return null;
  if (o.carry && o.mounted.includes(o.carry)) return o.carry;
  // nothing to carry: the frame itself, blank or on the proxy's waiting page, which beats an empty centre
  return o.previewId;
}
