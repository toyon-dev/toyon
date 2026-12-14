// The last picture an agent was given of each worktree's preview, kept for the `press` tool: a
// point the agent names is in that picture's pixels, and is good only for the view the picture
// showed, in the tab that drew it, or for the program's own screen when the picture was the
// preview command's still. Held in memory: a daemon that starts over has shown no agent
// anything it could still be reading a point off.

import type { Seen } from "@toyon/shared";

export interface View {
  /** the picture's size in its own pixels */
  width: number;
  height: number;
  /** the view it showed, which scales a point onto the page and says when the page has moved */
  seen: Seen;
  /** the page it was of: path, query and hash */
  page: string;
  /** the socket of the tab that drew it, as an identity */
  tab: object;
}

/** the size of a picture that is the preview command's own still, in its own pixels */
export interface Picture {
  width: number;
  height: number;
}

export class Views {
  private last = new Map<string, View>();
  private stills = new Map<string, Picture>();

  /** The agent's latest picture of a worktree, drawn by a tab. Null for one no point can be read
   * off: the whole document, a page laid out at a width for the picture, or a press that came
   * back with no picture at all. */
  note(worktreeId: string, view: View | null): void {
    this.stills.delete(worktreeId);
    if (view) this.last.set(worktreeId, view);
    else this.last.delete(worktreeId);
  }

  /** The agent's latest picture is the command's own still. A point read off it is a place on
   * the program's screen, which no tab's page maps: it is good only for the command's own input. */
  noteStill(worktreeId: string, picture: Picture): void {
    this.last.delete(worktreeId);
    this.stills.set(worktreeId, picture);
  }

  of(worktreeId: string): View | undefined {
    return this.last.get(worktreeId);
  }

  /** the still the agent last had, when that is its latest picture */
  still(worktreeId: string): Picture | undefined {
    return this.stills.get(worktreeId);
  }
}
