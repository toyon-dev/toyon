// What a turn cost and how full the context is, in a form that reads at a glance. The agent
// reports cumulative figures (the session's spend so far, the context as of the last reply), so
// the per-turn number is a difference the store already took; this only formats.

import type { AgentLimits, AuthStatus, LimitWindow } from "@toyon/shared";

/** who the plan windows belong to, as the agent reported it: the email, then the plan's name
 * ("claude@example.com · Claude Max"). Nothing for a key or a gateway, which have no plan window,
 * and nothing while the agent has not said. */
export function accountLine(auth: AuthStatus | undefined): string | undefined {
  if (auth?.kind !== "account") return undefined;
  return [auth.account?.email, auth.label].filter(Boolean).join(" · ");
}

/** tokens as people say them: 812, 9.5k, 42k, 200k */
export function tokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  const k = n / 1000;
  return `${k < 10 ? k.toFixed(1).replace(/\.0$/, "") : Math.round(k)}k`;
}

/** dollars to the cent, and "<$0.01" rather than "$0.00" for a turn that cost something */
export function dollars(amount: number): string {
  if (amount > 0 && amount < 0.005) return "<$0.01";
  return `$${amount.toFixed(2)}`;
}

/** whether compacting is worth it at this fill: a summary drops detail the agent may still need,
 * so it is advice against while there is room, and for a pause between tasks once there is not */
export function compactAdvice(fraction: number): string {
  const full = `${Math.round(100 * fraction)}% full`;
  if (fraction < 0.5) return `${full}: plenty of room, no need yet`;
  if (fraction < 0.8) return `${full}: worth doing between tasks`;
  return `${full}: do it before the next task`;
}

/** the same advice for the ring's tooltip, which already gives the fill: only once there is
 * something to do, since "no need yet" answers a question a hover has not asked */
export function compactNudge(fraction: number): string | undefined {
  if (fraction < 0.5) return undefined;
  return fraction < 0.8 ? "worth compacting between tasks" : "compact before the next task";
}

// ---- the plan's windows, the account's rather than this worktree's ----

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/** a window's length as a word: "5-hour", "30-day" */
function spanWord(ms: number): string {
  if (ms % DAY === 0) return `${ms / DAY}-day`;
  if (ms % HOUR === 0) return `${ms / HOUR}-hour`;
  return `${Math.round(ms / 60_000)}-minute`;
}

/** the window at the head of its panel row, worded from its length: "5-hour", "this week",
 * "30-day", and under a model's name when it is that model's alone ("Fable week"). The agent's own
 * name for it only where the length would not tell it from another. */
function windowName(w: LimitWindow): string {
  if (w.label) return w.label;
  if (w.span === WEEK) return w.of ? `${w.of} week` : "this week";
  return w.of ? `${w.of} ${spanWord(w.span)}` : spanWord(w.span);
}

/** the window in a phrase: "43% of the 5-hour window", "19% of the week" */
function windowPhrase(w: LimitWindow): string {
  if (w.label) return w.label;
  const of = w.of ? `${w.of} ` : "";
  return w.span === WEEK ? `the ${of}week` : `the ${of}${spanWord(w.span)} window`;
}

/** a window still running: one past its reset has emptied, and nothing has read it since. One the
 * agent gave no reset for is running as far as anyone knows. */
function running(limits: AgentLimits, now: number): LimitWindow[] {
  return limits.windows.filter((w) => w.resetsAt === undefined || w.resetsAt > now);
}

/** the window nearest its cap, as the fraction the ring's level draws: empty once every window
 * has reset, until the agent reads them again */
export function limitLevel(limits: AgentLimits, now: number): number {
  return Math.min(1, Math.max(0, ...running(limits, now).map((w) => w.used)));
}

const pct = (used: number) => `${Math.round(100 * used)}%`;

/** the windows in one glance, for the hover: "43% of the 5-hour window, 19% of the week" */
export function limitSummary(limits: AgentLimits, now: number): string {
  const parts = running(limits, now).map((w) => `${pct(w.used)} of ${windowPhrase(w)}`);
  return parts.length ? parts.join(", ") : "plan windows reset";
}

/** when a window empties, for its line: the clock when that is today, the date and clock when not */
export function resetWord(resetsAt: number, now: number, locale?: string): string {
  const then = new Date(resetsAt);
  const today = new Date(now);
  const sameDay = then.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat(locale, {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(then);
}

export interface LimitRow {
  key: string;
  name: string;
  /** the fraction spent, as reported: past 1 when the window is overrun */
  used: number;
  /** the line under the bar: when it resets, and that it is out until then when the agent
   * refuses on this window; or that it has reset and nothing has read it since. None for a
   * window the agent gave no reset for, unless it is out. */
  sub?: string;
}

/** a row per window for the panel, in the agent's own order. `when` words a reset time; the
 * default reads the clock in the person's locale. */
export function limitRows(limits: AgentLimits, now: number, when = (ms: number) => resetWord(ms, now)): LimitRow[] {
  return limits.windows.map((w) => {
    const row = { key: w.id, name: windowName(w) };
    if (w.resetsAt === undefined)
      return { ...row, used: w.used, ...(w.out ? { sub: "out, no reset time given" } : {}) };
    if (w.resetsAt <= now) return { ...row, used: 0, sub: `reset ${when(w.resetsAt)}, read again on the next reply` };
    return { ...row, used: w.used, sub: `resets ${when(w.resetsAt)}${w.out ? ", out until then" : ""}` };
  });
}
