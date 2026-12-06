import type { ConnectFailure } from "@toyon/shared";
import { needsYou } from "./unseenJump.ts";

/** what a row about another machine reads from that machine's store */
export interface MachineGlance {
  /** that machine's owned rows: id, whether a turn there is unread, what its agent is doing */
  rows: readonly { id: string; unseen?: boolean; agent?: string }[];
  connected: boolean;
  connectFailure: ConnectFailure | null;
  /** its daemon speaks another protocol than this page */
  incompatible: boolean;
  /** of the two, its daemon is the newer */
  ahead?: boolean;
  /** an edge machine not being looked at holds no connection on purpose */
  suspended?: boolean;
}

/** a machine that is connected and owes the person nothing */
export const QUIET = "all quiet";

/** The line under another machine's name on the home screen: what it needs of you, or why it
 * cannot say. The tiers are the rail's (unseenJump.ts), read as a person would say them. */
export function machineLine(name: string, g: MachineGlance): string {
  if (g.incompatible) return g.ahead ? "newer than this app" : `update Toyon on ${name}`;
  if (g.suspended) return "sleeping";
  if (!g.connected) return g.connectFailure ? "not answering" : "connecting";
  const owed = needsYou(g.rows, null);
  if (!owed) return QUIET;
  return `${owed.n} ${owed.tier === "waiting" ? "waiting" : "unread"}`;
}

/** What the card over another machine's protocol says. Which side to update depends on which is
 * behind, and neither update may be at hand (a checkout runs ahead of every release), so the card
 * also names the way that needs none: the page that machine serves, which is level with its daemon.
 * `here` is the machine that served this page; `installed` is the app, where a link opens in the
 * browser. */
export function mismatchNotice(o: { name: string; here: string; ahead: boolean; installed: boolean }): {
  title: string;
  body: string;
} {
  const where = o.installed ? "in the browser" : "in a new tab";
  return {
    title: `Toyon on ${o.name} is ${o.ahead ? "newer" : "older"} than this app`,
    body: `Update Toyon on ${o.ahead ? o.here : o.name} to use ${o.ahead ? o.name : "it"} from here. Until then, open ${o.name} ${where}.`,
  };
}
