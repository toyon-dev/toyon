// Which tab an ask about an agent's own page goes to. That page lives in one tab (the shell's
// agentPage.ts), so an ask goes to one tab and never to several: each tab asked for a picture
// would put a page up, and each asked for a press would press.

/** `home` is the tab that holds the page, asked first; `only` binds the ask to one tab, which a
 * press is, since it is made on the page the agent was shown; `tried` are the tabs that already
 * said they did nothing for this ask */
export interface TabPick {
  tried: Set<object>;
  home?: object;
  only?: object;
}

/** a tab that is open, by its socket, and whether it has the worktree's row on screen */
export interface OpenTab {
  tab: object;
  showing: boolean;
}

/** The tab to ask next, or null when none is left: the one the ask is bound to, else the one that
 * holds the page, then one with the row on screen, whose size and browser are the ones the person
 * is looking at, then any other. */
export function pickTab(open: readonly OpenTab[], pick: TabPick): object | null {
  const left = open.filter((t) => !pick.tried.has(t.tab));
  if (pick.only) return left.find((t) => t.tab === pick.only)?.tab ?? null;
  const rank = (t: OpenTab) => (t.tab === pick.home ? 0 : t.showing ? 1 : 2);
  return [...left].sort((a, b) => rank(a) - rank(b))[0]?.tab ?? null;
}
