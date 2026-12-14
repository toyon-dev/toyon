// An agent's word on the account's plan, as ACP carries it: `quota/status_update` pushes a
// snapshot of pools, each a list of meters, and `quota/status` answers the same snapshot when
// asked. Every snapshot is whole and replaces the one before it; one with no pools is the agent
// saying the account has no plan to meter (an API key, a gateway, a sign-out).
//
// A meter is read when it is a window with a level: a length (`PT5H`, `P7D`) and a percentage
// used. That is the plan's five-hour and weekly windows and each model's week on Claude, and the
// primary and secondary windows of each limit on Codex. A meter of money (a credit balance, a
// monthly spend cap) is neither and is left out, as is a pool with nothing metered in it.
//
// ACP says a client does not interpret a pool's id, and gives no field for which pool is the
// plan's own. Two things are read off the builtin adapters all the same, because the name of a
// row depends on them: Claude's pool `plan` and any pool with no label (Codex's own) are the plan
// itself, and Claude labels a model's pool with the window in it ("Fable weekly"), which the
// window's own length already says.

import type * as acp from "@agentclientprotocol/sdk/unstable";
import type { AgentLimits, LimitWindow } from "@toyon/shared";

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

const HOUR = 3_600_000;
/** an ISO 8601 duration of fixed length. A month or a year has none, and neither builtin puts one
 * on a metered window. */
const DURATION = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** a window's length in ms, or nothing for a length that cannot be read as one */
function span(v: unknown): number | undefined {
  const m = typeof v === "string" ? DURATION.exec(v) : null;
  if (!m) return undefined;
  const [weeks, days, hours, minutes, seconds] = m.slice(1).map((part) => Number(part ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = ((weeks * 7 + days) * 24 + hours) * HOUR + minutes * 60_000 + seconds * 1000;
  return ms > 0 ? ms : undefined;
}

/** what a pool narrows the plan to, as a word in front of its windows: a model's name */
function scope(pool: acp.QuotaPool): string | undefined {
  if (pool.poolId === "plan") return undefined;
  return str(pool.label)?.replace(/ weekly$/i, "");
}

/** the windows of a quota snapshot, in the agent's own order. A snapshot with nothing to draw
 * reads as no windows, which is how an account with no plan says so. */
export function readQuota(snapshot: acp.QuotaStatusUpdateNotification, now: number): AgentLimits {
  const windows: LimitWindow[] = [];
  for (const pool of snapshot.pools) {
    const of = scope(pool);
    const lengths = new Set<number>();
    for (const meter of pool.meters) {
      const length = span(meter.window);
      const percent = num(meter.usedPercent);
      if (length === undefined || percent === undefined) continue;
      const resetsAt = Date.parse(meter.resetsAt ?? "");
      // two windows of one length in a pool (Claude's week and its week with overage counted)
      // would read as the same row, so the second keeps the agent's own name for it
      const label = lengths.has(length) ? str(meter.label) : undefined;
      lengths.add(length);
      windows.push({
        id: `${pool.poolId}/${meter.meterId}`,
        span: length,
        ...(of ? { of } : {}),
        ...(label ? { label } : {}),
        used: Math.max(0, percent / 100),
        ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
        ...(meter.status === "exceeded" ? { out: true as const } : {}),
      });
    }
  }
  return { windows, at: now };
}
