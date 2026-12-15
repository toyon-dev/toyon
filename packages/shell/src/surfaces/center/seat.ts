// Where the keyboard goes back to when an agent's own page has it. A tab has one keyboard, and a
// press on a page takes it into that page's frame, the agent's too (the bridge focuses what it
// presses, as a hand's press would). Nobody can see or reach an agent's page, so the keyboard
// never stays there: it goes back to whoever had it.

/** `seat`: an element of the shell's own held it (the chat box, a file's name being typed).
 * `page`: a person had it in their own preview of that worktree, which no element here stands
 * for, so that page takes it back itself, onto the field it was in. `nobody`: neither, and the
 * frame only lets it go. */
export type KeyboardBack = { to: "seat" } | { to: "page"; id: string } | { to: "nobody" };

export function keyboardBack(o: {
  /** an element of the shell's holds the seat, and is still in the document */
  seat: boolean;
  /** the worktree whose own page a hand put the keyboard in last, while it is still there */
  hand: string | null;
  /** whether that worktree's own frame is still up */
  up: (id: string) => boolean;
}): KeyboardBack {
  if (o.seat) return { to: "seat" };
  if (o.hand !== null && o.up(o.hand)) return { to: "page", id: o.hand };
  return { to: "nobody" };
}
