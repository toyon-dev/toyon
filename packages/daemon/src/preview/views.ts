// What an agent has of its worktree's preview, kept for the `screenshot` and `press` tools: the
// tab that holds its own page and where that page was, and the last picture it was given. A point
// the agent names is in that picture's pixels, and is good only for the view the picture showed
// of its own page, or for the program's own screen when the picture was the preview command's
// still. Held in memory: a daemon that starts over has shown no agent anything it could still be
// reading a point off, and the tab that kept its page says so when asked.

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
  /** the tab that holds each worktree's agent page, and the page it was last said to be on */
  private homes = new Map<string, object>();
  private paths = new Map<string, string>();
  /** the worktrees whose agent has been given a page of its own before */
  private given = new Set<string>();
  /** the worktrees whose agent's latest picture is of the person's own preview */
  private theirs = new Set<string>();

  /** The agent's latest picture of its own page. Null for one no point can be read off: the
   * whole document, a page laid out at a width for the picture, or a press that came back with
   * no picture at all. */
  note(worktreeId: string, view: View | null): void {
    this.stills.delete(worktreeId);
    this.theirs.delete(worktreeId);
    if (view) this.last.set(worktreeId, view);
    else this.last.delete(worktreeId);
  }

  /** The agent's latest picture is of the person's own preview, where no press is made: a point
   * read off it is good for nothing. */
  noteTheirs(worktreeId: string): void {
    this.note(worktreeId, null);
    this.theirs.add(worktreeId);
  }

  /** The agent's latest picture is the command's own still. A point read off it is a place on
   * the program's screen, which no tab's page maps: it is good only for the command's own input. */
  noteStill(worktreeId: string, picture: Picture): void {
    this.note(worktreeId, null);
    this.stills.set(worktreeId, picture);
  }

  of(worktreeId: string): View | undefined {
    return this.last.get(worktreeId);
  }

  /** the still the agent last had, when that is its latest picture */
  still(worktreeId: string): Picture | undefined {
    return this.stills.get(worktreeId);
  }

  /** whether the agent's latest picture is of the person's own preview */
  wasTheirs(worktreeId: string): boolean {
    return this.theirs.has(worktreeId);
  }

  /** a tab answered for the agent's own page: it holds that page, on `page` */
  settle(worktreeId: string, tab: object, page: string): void {
    this.homes.set(worktreeId, tab);
    this.paths.set(worktreeId, page);
    this.given.add(worktreeId);
  }

  /** the tab that holds the agent's page, when one is known to */
  home(worktreeId: string): object | undefined {
    return this.homes.get(worktreeId);
  }

  /** where the agent's page last was: what a press is held to, and where a page that came down
   * goes back up */
  path(worktreeId: string): string | undefined {
    return this.paths.get(worktreeId);
  }

  /** whether the agent has had a page of its own before, which one put up now is not */
  had(worktreeId: string): boolean {
    return this.given.has(worktreeId);
  }

  /** The tab no longer holds the page: it came down there, or went somewhere nobody knows. No
   * press can be made until a picture puts one up, and no picture of it is still a view. Where
   * it was is kept, for the page to go back up at. */
  lost(worktreeId: string): void {
    this.homes.delete(worktreeId);
    this.last.delete(worktreeId);
  }

  /** a tab's socket closed: the pages it held went with it */
  left(tab: object): void {
    for (const [id, home] of this.homes) if (home === tab) this.lost(id);
  }
}
