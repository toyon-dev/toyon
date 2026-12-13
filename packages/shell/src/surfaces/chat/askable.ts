import type { AgentInfo } from "@toyon/shared";
import { useEffect, useState } from "react";
import { agentAnswered } from "../../state/firstWait.ts";

/** How long a send left for an agent waits on the daemon's look at it, once the agent is up. The
 * look says whether the agent is signed in, and a message sent before it answers opens the chat
 * and then meets a login there; past this the message goes anyway, since a look that never
 * answers must not hold it for good. */
export const CHECK_WAIT_MS = 8000;

/**
 * Whether a send that is waiting for `agent` may go: the agent runs, and the daemon has said
 * what it found of it, or has had long enough to. `holding` is whether anything waits, so the
 * clock only runs for a send that is.
 */
export function useAskable(agent: AgentInfo | undefined, holding: boolean): boolean {
  const up = !!agent?.available;
  const answered = !!agent && agentAnswered(agent);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!holding || !up || answered) return setWaited(false);
    const timer = setTimeout(() => setWaited(true), CHECK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [holding, up, answered]);
  return up && (answered || waited);
}
