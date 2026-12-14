// The last picture an agent was given of each worktree's preview, kept for the `press` tool: a
// point the agent names is in that picture's pixels, and is good only for the view the picture
// showed, in the tab that drew it. Held in memory: a daemon that starts over has shown no agent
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

export class Views {
  private last = new Map<string, View>();

  /** The agent's latest picture of a worktree. Null for one no point can be read off: the whole
   * document, a page laid out at a width for the picture, the command's own still, or a press
   * that came back with no picture at all. */
  note(worktreeId: string, view: View | null): void {
    if (view) this.last.set(worktreeId, view);
    else this.last.delete(worktreeId);
  }

  of(worktreeId: string): View | undefined {
    return this.last.get(worktreeId);
  }
}
