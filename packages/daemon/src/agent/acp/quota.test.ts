import { describe, expect, test } from "bun:test";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { readQuota } from "./quota.ts";

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("readQuota", () => {
  test("what the Claude adapter sends: the plan's windows bare, a model's week under its name", () => {
    const snapshot: acp.QuotaStatusUpdateNotification = {
      pools: [
        {
          poolId: "plan",
          label: "Plan usage",
          state: "available",
          meters: [
            {
              meterId: "five_hour",
              label: "5-hour limit",
              usedPercent: 13,
              window: "PT5H",
              resetsAt: "2026-12-15T14:00:00.000Z",
              status: "ok",
            },
            {
              meterId: "seven_day",
              label: "Weekly limit",
              usedPercent: 25.1,
              window: "P7D",
              resetsAt: "2026-12-17T01:00:00.000Z",
            },
          ],
        },
        {
          poolId: "seven_day_fable",
          label: "Fable weekly",
          state: "available",
          meters: [
            {
              meterId: "seven_day",
              label: "Weekly limit",
              usedPercent: 45.8,
              window: "P7D",
              resetsAt: "2026-12-17T01:00:00.000Z",
            },
          ],
        },
        { poolId: "extra_usage", label: "Extra usage", state: "unavailable", meters: [] },
      ],
    };
    expect(readQuota(snapshot, NOW)).toEqual({
      windows: [
        { id: "plan/five_hour", span: 5 * HOUR, used: 0.13, resetsAt: Date.parse("2026-12-15T14:00:00.000Z") },
        { id: "plan/seven_day", span: 7 * DAY, used: 0.251, resetsAt: Date.parse("2026-12-17T01:00:00.000Z") },
        {
          id: "seven_day_fable/seven_day",
          span: 7 * DAY,
          of: "Fable",
          used: 45.8 / 100,
          resetsAt: Date.parse("2026-12-17T01:00:00.000Z"),
        },
      ],
      at: NOW,
    });
  });

  test("what the Codex adapter sends: its own pool has no label, and a window is as long as it says", () => {
    const snapshot: acp.QuotaStatusUpdateNotification = {
      pools: [
        {
          poolId: "codex",
          state: "available",
          meters: [
            {
              meterId: "primary",
              label: "30d limit",
              usedPercent: 24,
              window: "P30D",
              resetsAt: "2027-01-01T20:57:50.000Z",
            },
          ],
        },
        { poolId: "credits", label: "Credits", state: "exhausted", meters: [] },
      ],
    };
    expect(readQuota(snapshot, NOW).windows).toEqual([
      { id: "codex/primary", span: 30 * DAY, used: 0.24, resetsAt: Date.parse("2027-01-01T20:57:50.000Z") },
    ]);
  });

  test("a limit of Codex's with a name of its own carries it on both its windows", () => {
    const windows = readQuota(
      {
        pools: [
          {
            poolId: "codex_other",
            label: "GPT-Spark",
            meters: [
              { meterId: "primary", usedPercent: 100, window: "PT5H", status: "exceeded" },
              { meterId: "secondary", usedPercent: 40, window: "P7D" },
            ],
          },
        ],
      },
      NOW,
    ).windows;
    expect(windows).toEqual([
      { id: "codex_other/primary", span: 5 * HOUR, of: "GPT-Spark", used: 1, out: true },
      { id: "codex_other/secondary", span: 7 * DAY, of: "GPT-Spark", used: 0.4 },
    ]);
  });

  test("a second window of the same length in a pool keeps the agent's name for it", () => {
    const windows = readQuota(
      {
        pools: [
          {
            poolId: "plan",
            label: "Plan usage",
            meters: [
              { meterId: "seven_day", label: "Weekly limit", usedPercent: 2, window: "P7D" },
              {
                meterId: "seven_day_overage_included",
                label: "Weekly limit (overage included)",
                usedPercent: 100,
                window: "P7D",
                status: "exceeded",
              },
            ],
          },
        ],
      },
      NOW,
    ).windows;
    expect(windows.map((w) => w.label)).toEqual([undefined, "Weekly limit (overage included)"]);
    expect(windows.map((w) => w.out)).toEqual([undefined, true]);
  });

  test("an overrun stays past full, a negative figure cannot be a level, and a warning is not a refusal", () => {
    const windows = readQuota(
      {
        pools: [
          {
            poolId: "plan",
            meters: [
              { meterId: "a", usedPercent: 120, window: "PT5H", status: "warning" },
              { meterId: "b", usedPercent: -1, window: "P1W" },
              { meterId: "c", usedPercent: 5, window: "P1DT12H30M", resetsAt: "whenever" },
            ],
          },
        ],
      },
      NOW,
    ).windows;
    expect(windows).toEqual([
      { id: "plan/a", span: 5 * HOUR, used: 1.2 },
      { id: "plan/b", span: 7 * DAY, used: 0 },
      { id: "plan/c", span: 36 * HOUR + 30 * 60_000, used: 0.05 },
    ]);
  });

  test("nothing to draw: money, a meter with no length or no level, a calendar length, no pools at all", () => {
    expect(readQuota({ pools: [] }, NOW)).toEqual({ windows: [], at: NOW });
    expect(
      readQuota(
        {
          pools: [
            {
              poolId: "credits",
              label: "Credits",
              meters: [
                { meterId: "balance", unit: "credits", remaining: 12 },
                { meterId: "spend_cap", label: "Monthly spend limit", window: "P1M", used: 3, limit: 20, unit: "USD" },
                { meterId: "monthly_cap", label: "Monthly spend limit", usedPercent: 40 },
                { meterId: "odd", usedPercent: 40, window: "P1M" },
                { meterId: "empty", usedPercent: 40, window: "PT0S" },
                { meterId: "silent", window: "PT5H", usedPercent: null },
              ],
            },
          ],
        },
        NOW,
      ).windows,
    ).toEqual([]);
  });
});
