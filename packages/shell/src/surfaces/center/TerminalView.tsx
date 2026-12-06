import { TermStream } from "../terminal/TermStream.tsx";

/** The centre for a worktree whose command is a program in a terminal and no page: the command's
 * own stream, live, at the centre's full size. It is not a view of Toyon's own, so it sits
 * outside `View` as a page's frame does. It takes no focus when its row opens, as a frame does
 * not: a click gives it the keyboard. Escape is always the program's, and ⌘K stays the shell's,
 * since nobody asked for this terminal the way they ask for the pane. The top bar says how the
 * run stands and offers the rerun. */
export function TerminalView({ worktreeId, stream }: { worktreeId: string; stream: string }) {
  return (
    <div className="center-term">
      <TermStream worktreeId={worktreeId} stream={stream} focusOnMount={false} />
    </div>
  );
}
