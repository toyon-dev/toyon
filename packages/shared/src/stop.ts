// Whether a chat ends on a turn that was stopped or that failed, with nothing done since: the
// reading behind the press that sends the agent on. The shell makes it to offer the press and the
// daemon makes it to answer one, so both go through `stopStep`, one event at a time. Two readings
// kept apart drift: the offer is made on a chat the daemon then refuses to go on from.

import type { AgentEvent, TranscriptEntry } from "./protocol/events.ts";

/** How the last turn ended, for the press that sends the agent on: stopped, or failed on an
 * error, with the error's words */
export type Stop = { kind: "stopped" } | { kind: "failed"; error: string };

/** What one event says about how the chat ends. A `Stop`: the chat ends here, on a stop or an
 * error. `past`: the event is read past, and what stood before it still stands. Null: the chat
 * has moved on, and there is nothing to go on from.
 *
 * Read past is what closes or counts something that was already on the chat and adds no word of
 * its own: the figures a turn leaves, a failure's record, the end of a turn that failed, was
 * refused a login or was lost with its daemon (the row before it says why), a card closing, a
 * call's output and end (a command left running in the background outlives the stop, and is ended
 * for it when the daemon restarts), and a pieces list Toyon closed itself, which carries a
 * reason. A list the person turned down carries none, and is their answer. */
export function stopStep(e: AgentEvent): Stop | "past" | null {
  switch (e.type) {
    case "turn-end":
      if (e.stopReason === "interrupted") return { kind: "stopped" };
      return e.stopReason === "failed" || e.stopReason === "auth" || e.stopReason === "lost" ? "past" : null;
    case "agent-error":
      return { kind: "failed", error: e.message };
    case "usage":
    case "session-info":
    case "failure":
    case "agent-ask-end":
    case "tool-update":
    case "tool-delta":
    case "tool-end":
      return "past";
    case "handoff-declined":
      return e.reason ? "past" : null;
    default:
      return null;
  }
}

/** a stop and where it is on the transcript: the seq of the event the chat ends on */
export type StopAt = Stop & { seq: number };

/** how a whole transcript ends, read from its end */
export function lastStop(entries: readonly TranscriptEntry[]): StopAt | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const step = stopStep(entries[i]!.event);
    if (step === "past") continue;
    return step ? { ...step, seq: entries[i]!.seq } : null;
  }
  return null;
}

/** the same reading kept as events arrive: `was` is how the chat ended before this entry */
export function stopAfter(was: StopAt | null, entry: TranscriptEntry): StopAt | null {
  const step = stopStep(entry.event);
  if (step === "past") return was;
  return step ? { ...step, seq: entry.seq } : null;
}
