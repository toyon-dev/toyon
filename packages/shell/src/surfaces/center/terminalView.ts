// When the centre's terminal has something to show. Pure, so the branch is tested without the
// centre around it.

import type { ProcState } from "@toyon/shared";

/** Whether the command the centre shows has a stream to open: it is being set up, running, or
 * has run. A finished run is as much on screen as a live one, since its output is the content.
 * Before it exists (the worktree still being made, or parked) and while it is asleep there is
 * nothing to read, and the boot pane says why. A command that could not be started has no
 * stream either: why is a line of the log, which the boot pane shows and a terminal would not. */
export function terminalUp(procs: ProcState[], stream: string): boolean {
  const proc = procs.find((p) => p.name === stream);
  return proc !== undefined && proc.status !== "asleep" && proc.status !== "crashed";
}
