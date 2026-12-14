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
 * is tried, so it gets what it would have in a tab of its own wherever the browser has nothing to
 * ask the person, or asks them at every use.
 *
 * Left out is everything the browser asks about once and then remembers: the camera, the
 * microphone, the location, a read of the clipboard, MIDI, the installed fonts, the other screens,
 * idle detection. The browser files that answer under the top page, which is the shell, so one
 * yes given for one app holds for every preview of every project and every script those pages
 * load, and nobody is asked again. The shell's own clipboard offer asks for the clipboard grant,
 * so that one is already held where the offer is on. USB, serial, HID and Bluetooth devices stay
 * out with them: a device once picked stays picked. A page that needs one of these is opened in
 * a tab of its own, where the question is about that page alone.
 *
 * `autoplay` is out for the opposite reason: with it a frame plays sound before it has been
 * pressed, which a tab of its own refuses, so the preview would pass where the real page fails.
 * `picture-in-picture` needs no word here: a frame has it without one. */
export const FRAME_ALLOW = [
  // a game: the whole screen, a pad, the key names of this keyboard's layout, a screen that stays
  // awake, the motion sensors, a headset. Chromium hands a gamepad to any frame; Firefox and
  // Safari wait for the word. Firefox waits for the wake lock too, and has no keyboard map, sensor
  // classes or WebXR to hand out.
  "fullscreen",
  "gamepad",
  "keyboard-map",
  "screen-wake-lock",
  "accelerometer",
  "gyroscope",
  "magnetometer",
  "xr-spatial-tracking",
  // a copy button. Chromium refuses the write without this; Firefox knows no such word and lets
  // any frame write inside a press.
  "clipboard-write",
  // protected video, which Firefox plays in any frame
  "encrypted-media",
  // each of these opens the browser's own sheet at every use, and the person picks there or
  // turns it down: a share, a capture of a screen or a tab, a passkey, a payment
  "web-share",
  "display-capture",
  "publickey-credentials-get",
  "publickey-credentials-create",
  "payment",
].join("; ");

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

/** What the centre says where a frame would be, on a device the row's preview has no port to
 * reach: the front forwards a few previews at a time, and one that is on screen takes the port of
 * one that is not, so every one of them is on screen somewhere when this stands. */
export const NO_PORT_TEXT =
  "no port is free to show this preview on this device.\nToyon forwards a few previews to other devices at a time, and each of them is on screen in a tab. this one is running, and shows here when one of those tabs closes or opens another chat";

/** Whether a row may have a frame at all: its commands are up, in whatever state, so its proxy
 * listens at the port it names. A row with none (never started, stopped, back from the archive)
 * has no proxy, and nothing says the port on its record is still its own: a record from when a
 * copy's one port was one of the few a front forwards names that port until its proxy next
 * starts, and another row's preview may answer there. A frame left on it shows that row's app,
 * another project's as readily as this one's. A page left up over a sleeping row would keep
 * asking the proxy for things, and a request is what wakes a worktree. */
export function mayFrame(procs: ReadonlyArray<{ status: string }>): boolean {
  return procs.length > 0 && !procs.some((p) => p.status === "asleep");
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

/** the frame whose page a person can see: the one painted, unless a view of Toyon's own or a pane
 * at full height has the centre. Every other frame is mounted and not displayed, and its page is
 * told so, since the browser goes on calling it visible. A frame carried over a switch is the one
 * painted, so it is seen and the one arriving under it is not. */
export function seenFrame(o: { shownId: string | null; frameShown: boolean; areaHidden: boolean }): string | null {
  return o.frameShown && !o.areaHidden ? o.shownId : null;
}
