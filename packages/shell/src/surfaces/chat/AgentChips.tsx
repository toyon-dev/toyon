import type { AgentInfo } from "@toyon/shared";
import { choosable, pickLine } from "../../state/actions/agent.ts";
import { Button } from "../../ui/Button.tsx";
import { tip } from "../../ui/Tooltip.tsx";

/**
 * The agents themselves, one chip each, where a new chat would offer a model and an effort: an
 * agent that is not installed or not signed in has no models to offer yet, and "Default" twice
 * over says nothing to someone who has not chosen an agent. The lit one is the agent the message
 * goes to. Pressing another picks it, which is also what downloads it.
 *
 * Each says whose agent it is on hover, since the names alone mean little to someone new to all
 * three, and what picking it would download while it is not here.
 */
export function AgentChips({
  agents,
  agent,
  onPick,
}: {
  agents: AgentInfo[];
  agent: string;
  onPick: (id: string) => void;
}) {
  return (
    <>
      {agents.map((a) => (
        <Button
          key={a.id}
          tone="chrome"
          mono
          on={a.id === agent}
          className="agent-chip"
          disabled={!choosable(a)}
          {...tip(a.about ?? a.name, undefined, a.available ? {} : { detail: pickLine(a) })}
          // the tooltip is about the agent; the control is still named for it
          aria-label={a.about ? `${a.name}. ${a.about}` : a.name}
          onClick={() => onPick(a.id)}
        >
          {a.name}
        </Button>
      ))}
    </>
  );
}
