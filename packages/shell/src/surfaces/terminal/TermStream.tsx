import { lazy, type ReactNode, Suspense } from "react";
import { useSock, useStore } from "../../state/context.tsx";
import { useTheme } from "../../state/selectors.ts";
import { ErrorBoundary } from "../../ui/ErrorBoundary.tsx";
import "./terminal.css";

const XTerm = lazy(() => import("./XTerm.tsx"));

/** One of a worktree's streams as a terminal: the body the pane shows under its tabs and the
 * centre shows for a command with no page. `children` are drawn in the body ahead of the
 * terminal (the pane's cards for a proc that runs elsewhere). `gen` remounts the terminal on the
 * same stream, for a shell that was killed and reopened. Everything else is the terminal's own. */
export function TermStream({
  worktreeId,
  stream,
  gen = 0,
  children,
  ...term
}: {
  worktreeId: string;
  stream: string;
  gen?: number;
  children?: ReactNode;
  focusOnMount: boolean;
  focusReq?: number;
  onAlive?: (alive: boolean, exitCode?: number) => void;
  run?: string | null;
  onRan?: () => void;
  onEscape?: () => void;
  clearKey?: boolean;
}) {
  const sock = useSock();
  const theme = useTheme();
  const connected = useStore((s) => s.connected);
  return (
    <div className="term-body">
      {children}
      <ErrorBoundary pane>
        <Suspense
          fallback={
            <div className="empty">
              <span className="live-text">loading terminal</span>
            </div>
          }
        >
          <XTerm
            key={`${stream}:${gen}`}
            worktreeId={worktreeId}
            stream={stream}
            theme={theme}
            sock={sock}
            connected={connected}
            {...term}
          />
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}
