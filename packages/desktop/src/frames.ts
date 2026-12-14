// Which of the shell's frames went blank. A browser draws a page of its own in a frame whose
// page did not load; Electron draws nothing, so a preview sent to a sign-in page that refuses to
// be framed is a white box with nothing to press. The app tells the shell, which says so in the
// frame's place.

import type { AppPageNote } from "@toyon/shared";

/** Chromium's code for a page that answered and may not be shown where it was asked for: an
 * X-Frame-Options or frame-ancestors refusal */
const BLOCKED_BY_RESPONSE = -27;

const originOf = (url: string): string | null => {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
};

/** The frames directly under the shell, by the id Chromium keeps for a frame across the pages it
 * shows. The shell cannot be asked which frame is which, so each is known by the origin it was
 * first opened at: the shell opens a frame at a preview's address and nowhere else, and a
 * preview's origin is one worktree's. */
export class LostFrames {
  private readonly homes = new Map<number, string>();
  private readonly lost = new Set<number>();

  private home(node: number, url: string): string | null {
    const known = this.homes.get(node);
    if (known !== undefined) return known;
    const origin = originOf(url);
    if (origin !== null) this.homes.set(node, origin);
    return origin;
  }

  /** a frame showed a page: worth saying only for one that was blank */
  landed(node: number, url: string): AppPageNote | null {
    const home = this.home(node, url);
    if (home === null || !this.lost.delete(node)) return null;
    return { t: "found", home };
  }

  /** a frame's page did not load, and the frame is blank */
  failed(node: number, url: string, code: number): AppPageNote | null {
    const home = this.home(node, url);
    if (home === null) return null;
    this.lost.add(node);
    return { t: "lost", home, url, refused: code === BLOCKED_BY_RESPONSE };
  }

  /** the shell's own page loaded again: every frame it had is gone */
  reset(): void {
    this.homes.clear();
    this.lost.clear();
  }
}
