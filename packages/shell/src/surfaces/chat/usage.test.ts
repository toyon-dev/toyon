import { describe, expect, test } from "bun:test";
import type { AgentLimits } from "@toyon/shared";
import {
  accountLine,
  compactAdvice,
  compactNudge,
  dollars,
  limitLevel,
  limitRows,
  limitSummary,
  resetWord,
  tokens,
} from "./usage.ts";

describe("tokens", () => {
  test("reads like speech", () => {
    expect(tokens(812)).toBe("812");
    expect(tokens(9_540)).toBe("9.5k");
    expect(tokens(10_000)).toBe("10k");
    expect(tokens(42_300)).toBe("42k");
    expect(tokens(200_000)).toBe("200k");
  });
});

describe("dollars", () => {
  test("to the cent, and never a zero for something that cost", () => {
    expect(dollars(0)).toBe("$0.00");
    expect(dollars(0.004)).toBe("<$0.01");
    expect(dollars(0.12)).toBe("$0.12");
    expect(dollars(1.036)).toBe("$1.04");
  });
});

describe("compactAdvice", () => {
  test("argues against while there is room, and for once there is not", () => {
    expect(compactAdvice(0.12)).toBe("12% full: plenty of room, no need yet");
    expect(compactAdvice(0.64)).toBe("64% full: worth doing between tasks");
    expect(compactAdvice(0.91)).toBe("91% full: do it before the next task");
  });
});

describe("compactNudge", () => {
  test("says nothing while there is room", () => {
    expect(compactNudge(0.12)).toBeUndefined();
    expect(compactNudge(0.64)).toBe("worth compacting between tasks");
    expect(compactNudge(0.91)).toBe("compact before the next task");
  });
});

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const five = { id: "plan/five_hour", span: 5 * HOUR, used: 0.75, resetsAt: NOW + HOUR };
const week = { id: "plan/seven_day", span: 7 * DAY, used: 0.09, resetsAt: NOW + 5 * DAY };
const both: AgentLimits = { windows: [five, week], at: NOW };
const clock = (ms: number) => `t+${(ms - NOW) / HOUR}h`;

describe("accountLine", () => {
  test("the email and the plan for an account; nothing for a key, a gateway or silence", () => {
    expect(
      accountLine({ kind: "account", label: "Claude Max", account: { email: "k@example.com", plan: "max" } }),
    ).toBe("k@example.com · Claude Max");
    expect(accountLine({ kind: "account", label: "Claude Pro" })).toBe("Claude Pro");
    expect(accountLine({ kind: "api_key", label: "Anthropic API key", detail: "env" })).toBeUndefined();
    expect(accountLine({ kind: "none", label: "not logged in" })).toBeUndefined();
    expect(accountLine(undefined)).toBeUndefined();
  });
});

describe("limitLevel", () => {
  test("draws the window nearest its cap, and nothing once every window has reset", () => {
    expect(limitLevel(both, NOW)).toBe(0.75);
    expect(limitLevel(both, NOW + 2 * HOUR)).toBe(0.09);
    expect(limitLevel(both, NOW + 6 * DAY)).toBe(0);
  });

  test("an overrun window is full, not more than full", () => {
    expect(limitLevel({ ...both, windows: [{ ...five, used: 1.2 }] }, NOW)).toBe(1);
  });

  test("a window with no reset time is running as far as anyone knows", () => {
    expect(limitLevel({ windows: [{ id: "codex/primary", span: 5 * HOUR, used: 0.4 }], at: NOW }, NOW + DAY)).toBe(0.4);
  });
});

describe("limitSummary", () => {
  test("every running window in one glance, and a word for none", () => {
    expect(limitSummary(both, NOW)).toBe("75% of the 5-hour window, 9% of the week");
    expect(limitSummary(both, NOW + 2 * HOUR)).toBe("9% of the week");
    expect(limitSummary(both, NOW + 6 * DAY)).toBe("plan windows reset");
  });

  test("a window is worded from its length, whatever the agent calls it", () => {
    const window = (span: number, of?: string) => ({ id: `${of}/${span}`, span, used: 0.24, ...(of ? { of } : {}) });
    const limits: AgentLimits = {
      windows: [
        window(30 * DAY),
        window(90 * 60_000),
        window(DAY),
        window(5 * HOUR, "Spark"),
        window(7 * DAY, "Spark"),
      ],
      at: NOW,
    };
    expect(limitSummary(limits, NOW)).toBe(
      "24% of the 30-day window, 24% of the 90-minute window, 24% of the 1-day window, " +
        "24% of the Spark 5-hour window, 24% of the Spark week",
    );
    expect(limitRows(limits, NOW, clock).map((r) => r.name)).toEqual([
      "30-day",
      "90-minute",
      "1-day",
      "Spark 5-hour",
      "Spark week",
    ]);
  });
});

describe("limitRows", () => {
  test("a row per window, in the agent's own order", () => {
    expect(limitRows(both, NOW, clock)).toEqual([
      { key: "plan/five_hour", name: "5-hour", used: 0.75, sub: "resets t+1h" },
      { key: "plan/seven_day", name: "this week", used: 0.09, sub: "resets t+120h" },
    ]);
  });

  test("a model's own week is a row under its name, draws the ring when it is the fullest, and takes the warning", () => {
    const fable: AgentLimits = {
      windows: [
        { ...five, used: 0.13 },
        { ...week, used: 0.02 },
        { id: "seven_day_fable/seven_day", span: 7 * DAY, of: "Fable", used: 1, resetsAt: NOW + 5 * DAY, out: true },
      ],
      at: NOW,
    };
    expect(limitLevel(fable, NOW)).toBe(1);
    expect(limitSummary(fable, NOW)).toBe("13% of the 5-hour window, 2% of the week, 100% of the Fable week");
    expect(limitRows(fable, NOW, clock)).toEqual([
      { key: "plan/five_hour", name: "5-hour", used: 0.13, sub: "resets t+1h" },
      { key: "plan/seven_day", name: "this week", used: 0.02, sub: "resets t+120h" },
      { key: "seven_day_fable/seven_day", name: "Fable week", used: 1, sub: "resets t+120h, out until then" },
    ]);
  });

  test("the agent's refusal lands on each window it refuses on", () => {
    expect(limitRows({ windows: [{ ...five, out: true }, week], at: NOW }, NOW, clock).map((r) => r.sub)).toEqual([
      "resets t+1h, out until then",
      "resets t+120h",
    ]);
  });

  test("a second window of one length reads by the agent's own name for it", () => {
    const named = { ...week, id: "plan/seven_day_overage_included", label: "Weekly limit (overage included)" };
    const limits: AgentLimits = { windows: [week, named], at: NOW };
    expect(limitRows(limits, NOW, clock).map((r) => r.name)).toEqual(["this week", "Weekly limit (overage included)"]);
    expect(limitSummary(limits, NOW)).toBe("9% of the week, 9% of Weekly limit (overage included)");
  });

  test("a window past its reset says so rather than showing a figure nobody has read since", () => {
    expect(limitRows(both, NOW + 2 * HOUR, clock)[0]).toEqual({
      key: "plan/five_hour",
      name: "5-hour",
      used: 0,
      sub: "reset t+1h, read again on the next reply",
    });
    expect(limitRows({ ...both, windows: [week] }, NOW, clock)).toHaveLength(1);
  });

  test("a window with no reset time has no line under its bar, unless the agent refuses on it", () => {
    const open = { id: "codex/primary", span: 5 * HOUR, used: 0.4 };
    expect(limitRows({ windows: [open], at: NOW }, NOW, clock)).toEqual([
      { key: "codex/primary", name: "5-hour", used: 0.4 },
    ]);
    expect(limitRows({ windows: [{ ...open, used: 1, out: true }], at: NOW }, NOW, clock)[0]?.sub).toBe(
      "out, no reset time given",
    );
  });
});

describe("resetWord", () => {
  test("the clock alone for today, the date as well for another day", () => {
    const noon = new Date(2026, 9, 6, 12, 0).getTime();
    expect(resetWord(new Date(2026, 9, 6, 19, 9).getTime(), noon, "en-US")).toBe("7:09 PM");
    // the joiner between date and clock is ICU's and has changed across versions
    expect(resetWord(new Date(2026, 9, 11, 8, 59).getTime(), noon, "en-US")).toMatch(/^Oct 11(,| at) 8:59 AM$/);
  });
});
