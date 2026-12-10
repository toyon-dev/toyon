import type { LogLine, OwnedWorktree, ProcState, SparePhase } from "@toyon/shared";
import { useDispatch, useSock, useStore } from "../../state/context.tsx";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { useSecondsSince } from "../../ui/hooks.ts";
import { View } from "../../ui/View.tsx";
import { RUN_STATUS_TIP, runLine, runOf, runStopTip, runTicking } from "../runs.ts";
import { runWord } from "../util.ts";

/** the line before any proc exists. A spare says how far along it is, since the plus is looked at
 * while it is made and "starting dev servers" would be a lie for a row still copying deps. A
 * worktree whose centre is a command in a terminal names the command: it has no dev server. */
function startingText(phase: SparePhase | undefined, terminal: string | null): string {
  if (phase === "reserved") return "checking out a fresh worktree";
  if (phase === "warming") return "copying dependencies and running setup";
  return terminal === null ? "starting dev servers" : `starting ${terminal}`;
}

/** the line on a worktree back from the archive or taken over, whose procs wait to be asked for */
function parkedText(terminal: string | null): string {
  return `${terminal === null ? "preview" : terminal} off; it starts when the agent writes a file`;
}

/** a proc that is up and broken, or never came up: what the pane offers a restart for */
const down = (p: ProcState) => p.status === "crashed" || p.status === "unreachable";

/** how much of the tail the pane shows: enough to read a stack trace, not a scrollback */
const TAIL = 30;

/** What stands in for the preview until a dev server answers: each proc with its state and, when
 * the supervisor has worked out what is wrong, the reason and a restart, over the output tail. The
 * proxy's own placeholder could not tell compiling from crashed from listening somewhere else, and
 * that was the difference between "it is coming" and "nothing will ever come". */
export function Boot({
  worktree,
  log,
  terminal,
}: {
  worktree: OwnedWorktree;
  log: LogLine[];
  /** the command the centre shows in a terminal, when it is one and not a page */
  terminal: string | null;
}) {
  const sock = useSock();
  const dispatch = useDispatch();
  const procs = worktree.procs;
  const restart = (p: ProcState) => sock?.send({ t: "term-restart", worktreeId: worktree.id, stream: p.name });
  // what the agent is asked to fix is a server that owes a port: a terminal command owes none
  const bad = procs.some((p) => down(p) && p.view !== "terminal");
  const clientId = useStore((s) => s.clientId);
  // the setup command going now, as the wait on it: which one of the list, how long against its
  // ceiling, and whether the daemon is still watching it. A terminated one has said what it gave
  // up after in the tail below, and the line goes back to what comes next.
  const setup = runOf(worktree, "setup");
  const setupRun = setup && setup.status !== "terminated" ? setup : null;
  const setupSecs = useSecondsSince(runTicking(setupRun ?? undefined) ? setupRun?.since : undefined);
  // back from the archive or taken over, and nothing asked for its preview yet: the pane says so and offers it,
  // where every other row with no procs is on its way to having some
  const parked = !!worktree.worktree.parked && procs.length === 0;
  const startPreview = () => sock?.send({ t: "preview-start", worktreeId: worktree.id });
  const setupStoppable = setupRun && (setupRun.status === "running" || setupRun.status === "detached");
  // the diagnosis is specific enough to hand over: the daemon writes the agent the command, the
  // tail and the rule, and restarts the proc when the turn ends
  const askAgent = () => sock?.send({ t: "fix-preview", worktreeId: worktree.id, clientId });
  return (
    <View wide>
      {procs.length === 0 ? (
        <div className="status-line">
          {setupRun ? (
            <span className="live-text" data-tip={RUN_STATUS_TIP[setupRun.status]}>
              {runLine("setup", setupRun, setupSecs)}
            </span>
          ) : parked ? (
            parkedText(terminal)
          ) : (
            <span className="live-text">{startingText(worktree.worktree.phase, terminal)}</span>
          )}
        </div>
      ) : (
        <ul className="boot-procs">
          {procs.map((p) => (
            <li key={p.name} className={cx("boot-proc", down(p) && "boot-bad")}>
              <span className="boot-name">{p.name}</span>
              <span className="boot-status">{statusText(p)}</span>
              {down(p) && (
                <Button variant="outline" onClick={() => restart(p)}>
                  restart
                </Button>
              )}
              {p.detail && p.status !== "asleep" && <div className="boot-detail">{p.detail}</div>}
            </li>
          ))}
        </ul>
      )}
      {parked && (
        <div className="status-actions">
          <Button variant="outline" size="lg" onClick={startPreview}>
            {terminal === null ? "start preview" : `start ${terminal}`}
          </Button>
        </div>
      )}
      {setupStoppable && (
        <div className="status-actions">
          <Button
            variant="outline"
            data-tip={runStopTip("setup")}
            onClick={() => sock?.send({ t: "run-stop", worktreeId: worktree.id, kind: "setup" })}
          >
            stop setup
          </Button>
        </div>
      )}
      {bad && (
        <div className="status-actions">
          {worktree.agent === "idle" && (
            <Button variant="outline" size="lg" onClick={askAgent}>
              ask the agent to fix it
            </Button>
          )}
          {/* the way back to the command, for the person who can see what is wrong with it: the
              same page the palette's "set up" opens, which nobody reading a crash log knows about */}
          <Button onClick={() => dispatch({ a: "open", overlay: { kind: "setup", repoId: worktree.repoId } })}>
            edit setup
          </Button>
        </div>
      )}
      {log.length > 0 && (
        <pre className="status-tail">
          {log
            .slice(-TAIL)
            .map((l) => `[${l.proc}] ${l.line}`)
            .join("\n")}
        </pre>
      )}
    </View>
  );
}

function statusText(p: ProcState): string {
  // a terminal command has no port to name; asleep reads the same for both
  if (p.view === "terminal" && p.status !== "asleep") return runWord(p);
  switch (p.status) {
    // the step it is on is the detail line under this
    case "preparing":
      return `setting up for :${p.port}`;
    case "starting":
      return `starting on :${p.port}`;
    // how long it has is the detail line under this
    case "stopping":
      return "stopping";
    case "running":
      return `running on :${p.boundPort ?? p.port}`;
    case "unreachable":
      return "never answered";
    case "crashed":
      return p.exitCode != null ? `crashed (exit ${p.exitCode})` : "crashed";
    case "stopped":
      return "stopped";
    // the reason is the line itself: "asleep: nobody looked for 2 h", never a bare "asleep"
    case "asleep":
      return `asleep${p.detail ? `: ${p.detail}` : ""}; opens when you look`;
  }
}
