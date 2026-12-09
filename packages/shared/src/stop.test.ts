import { describe, expect, test } from "bun:test";
import type { AgentEvent, TranscriptEntry } from "./protocol/events.ts";
import { lastStop, type StopAt, stopAfter, stopStep } from "./stop.ts";

const entries = (events: AgentEvent[]): TranscriptEntry[] => events.map((event, seq) => ({ seq, event }));
/** the reading as the shell keeps it, an event at a time */
const folded = (events: AgentEvent[]) => entries(events).reduce<StopAt | null>(stopAfter, null);

const stopped: AgentEvent = { type: "turn-end", stopReason: "interrupted", ts: 1 };
const failed: AgentEvent = { type: "agent-error", message: "API Error: 529 overloaded", ts: 1 };
const ended = (stopReason: string): AgentEvent => ({ type: "turn-end", stopReason, ts: 1 });
const usage: AgentEvent = { type: "usage", used: 1, size: 2, ts: 1 };
const expired: AgentEvent = { type: "agent-ask-end", id: "ask1", outcome: "expired", ts: 2 };
const listClosed: AgentEvent = {
  type: "handoff-declined",
  id: "l1",
  reason: "the plan card closed before it was answered",
  ts: 2,
};

describe("how a chat ends", () => {
  test("on a stop or an error, with where it is", () => {
    expect(lastStop(entries([{ type: "turn-start", ts: 0 }, stopped]))).toEqual({ kind: "stopped", seq: 1 });
    expect(lastStop(entries([failed, ended("failed"), usage]))).toEqual({
      kind: "failed",
      error: "API Error: 529 overloaded",
      seq: 0,
    });
    expect(lastStop([])).toBeNull();
    expect(lastStop(entries([ended("end_turn")]))).toBeNull();
  });

  test("a daemon stopped under an open plan card: the list Toyon closed after the stop is read past", () => {
    // as one session leaves it, and as two sessions over the one file once left it
    expect(lastStop(entries([expired, listClosed, stopped]))).toMatchObject({ kind: "stopped" });
    const twice = [expired, expired, listClosed, ended("lost"), stopped, listClosed];
    expect(lastStop(entries(twice))).toEqual({ kind: "stopped", seq: 4 });
    expect(folded(twice)).toEqual({ kind: "stopped", seq: 4 });
  });

  test("what closes something already on the chat is read past; anything new is not", () => {
    // a command left running in the background is ended for the stop when the daemon restarts
    const end: AgentEvent = { type: "tool-end", toolId: "bg", output: "ended with the daemon", isError: true };
    expect(lastStop(entries([stopped, end, usage]))).toMatchObject({ kind: "stopped" });
    expect(lastStop(entries([stopped, { type: "session-info", sessionId: "s" }]))).toMatchObject({ kind: "stopped" });
    // a list the person turned down is their answer, and a message is the chat moving on
    expect(lastStop(entries([stopped, { type: "handoff-declined", id: "l1", ts: 3 }]))).toBeNull();
    expect(lastStop(entries([stopped, { type: "user-message", text: "never mind", ts: 3 }]))).toBeNull();
    expect(lastStop(entries([stopped, { type: "fix-asked", kind: "stopped", why: "w", text: "t", ts: 3 }]))).toBeNull();
    // a command of the person's own after the stop: its row is new, whatever its end is
    const start: AgentEvent = { type: "tool-start", toolId: "sh", name: "shell", input: { command: "ls" } };
    expect(lastStop(entries([stopped, start, { ...end, toolId: "sh" }]))).toBeNull();
    // a turn lost with its daemon offers nothing of its own: the row before its end decides
    expect(lastStop(entries([start, ended("lost")]))).toBeNull();
    expect(lastStop(entries([failed, ended("lost")]))).toMatchObject({ kind: "failed" });
  });

  test("the reading kept an event at a time is the reading of the whole", () => {
    const start: AgentEvent = { type: "tool-start", toolId: "sh", name: "shell", input: {} };
    const words: AgentEvent[] = [
      { type: "turn-start", ts: 0 },
      { type: "user-message", text: "go", ts: 0 },
      start,
      { type: "tool-end", toolId: "sh", output: "" },
      expired,
      listClosed,
      { type: "handoff-declined", id: "l1", ts: 3 },
      failed,
      ended("failed"),
      ended("lost"),
      ended("auth"),
      ended("end_turn"),
      stopped,
      usage,
    ];
    // every chat of up to three of these, in every order
    let chats: AgentEvent[][] = [[]];
    for (let n = 0; n < 3; n++) chats = chats.flatMap((c) => [c, ...words.map((e) => [...c, e])]);
    for (const chat of chats) expect(folded(chat)).toEqual(lastStop(entries(chat)));
    expect(stopStep(usage)).toBe("past");
  });
});
