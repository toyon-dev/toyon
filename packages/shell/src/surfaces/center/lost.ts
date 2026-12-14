// A preview whose frame went to a page that did not load. A browser draws a page of its own in
// such a frame. The Mac app's window draws nothing, so the app says which frame it was
// (shared/appPage.ts) and the centre puts a line and a way on where the blank frame would be. The
// usual case is an app that sends a signed-out person to a sign-in page, which refuses to be
// framed and which the app's window has no other place to show.

import type { AppPageNote } from "@toyon/shared";

export interface Lost {
  url: string;
  /** the page answered and does not let another page frame it */
  refused: boolean;
}

export type LostFrames = Readonly<Record<string, Lost>>;

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function without(lost: LostFrames, id: string): LostFrames {
  if (!(id in lost)) return lost;
  const { [id]: _gone, ...rest } = lost;
  return rest;
}

/** The blank frames after a note from the app. `frameOf` names the frame opened at an origin.
 * The same object comes back when nothing changed. */
export function lostAfter(lost: LostFrames, note: AppPageNote, frameOf: (home: string) => string | null): LostFrames {
  if (note.t === "window-closed") return lost;
  const id = frameOf(note.home);
  if (id === null) return lost;
  if (note.t === "found") return without(lost, id);
  // The preview's own server did not answer. The centre already opens that frame again when the
  // server is back, and the boot pane is what says a server is down.
  if (originOf(note.url) === note.home) return lost;
  return { ...lost, [id]: { url: note.url, refused: note.refused } };
}

/** what stands where the frame would be: what happened, then what to do about it */
export function lostText(l: Lost): string {
  const host = hostOf(l.url);
  return l.refused
    ? `${host} cannot be shown inside the preview.\nopen it in a window; a sign-in there carries over, and the preview reloads when you close the window`
    : `the preview went to ${host}, which did not load`;
}

/** why there is no picture of such a preview, in words that end the sentence "There is no
 * picture: " for the agent that asked */
export function lostPicture(l: Lost): string {
  const host = hostOf(l.url);
  return l.refused
    ? `the preview went to ${host}, which cannot be shown in a frame. The person can open it in a window from the preview`
    : `the preview went to ${host}, which did not load`;
}
