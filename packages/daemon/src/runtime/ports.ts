// Port allocation: bind port 0 to get a free port from the OS, close, hand it out.
// The small TOCTOU race is acceptable; allocations are tracked to avoid handing
// the same port out twice within one daemon lifetime.
//
// A front that addresses previews by port (TOYON_PROXY_PORTS=a-b, or a public name with port
// previews) forwards a fixed few, each declared to it as its own TLS port, and a machine keeps
// more copies than that. So a worktree's proxy listens on an ephemeral loopback port of its own
// whatever the front, which is what its commands and the shell on this machine need, and a range
// port is a second listener in front of the same proxy, leased only while the copy is up: the
// view from another device is all that waits for one.

import { cloud } from "../core/cloud.ts";

type Range = { from: number; to: number };
const allocated = new Set<number>();
let range = cloud.proxyPorts;

function tryBind(port: number, hostname: string): number | null {
  try {
    const srv = Bun.serve({ port, hostname, fetch: () => new Response("") });
    const got = srv.port;
    srv.stop(true);
    return got ?? null;
  } catch {
    return null;
  }
}

function freshPort(): number {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = tryBind(0, "127.0.0.1");
    if (port && !allocated.has(port)) {
      allocated.add(port);
      return port;
    }
  }
  throw new Error("could not allocate a free port");
}

/** ephemeral loopback port for dev-server $PORT contracts */
export async function allocatePort(): Promise<number> {
  return freshPort();
}

/** port for a new worktree's preview proxy: ephemeral, its own, and held for good */
export async function allocateProxyPort(): Promise<number> {
  return freshPort();
}

const inRange = (port: number, r: Range | null) => r !== null && port >= r.from && port <= r.to;

/** The range port a listener starting now takes: the one the copy held last when that is still
 * free, so its page keeps its origin on another device while it can, and otherwise the first free
 * one. Null with no range, and when listeners hold every port in it. */
export function pickFrontPort(
  last: number | null,
  r: Range | null,
  held: ReadonlySet<number>,
  canBind: (port: number) => boolean,
): number | null {
  if (r === null) return null;
  const free = (p: number) => inRange(p, r) && !held.has(p) && canBind(p);
  if (last !== null && free(last)) return last;
  for (let p = r.from; p <= r.to; p++) if (free(p)) return p;
  return null;
}

/** the few ports a front forwards, leased and returned; the registry takes one so tests can hand
 * it a small fixed range without pinning this module's */
export interface PortLease {
  /** hold a range port for a listener about to start, `last` when it is free; null with no range,
   * and when listeners hold every port in it */
  lease(last: number | null): number | null;
  release(port: number): void;
  /** whether a front forwards a fixed few ports, each worth keeping free */
  ranged(): boolean;
  label(): string;
  /** The port a worktree's own proxy listens on: the one on its record, or a fresh one when the
   * range covers that, as it does on a record written when a copy's one port was its range port. */
  own(current: number): number;
  /** The fixed range a public name's front forwards, or null for none. The environment's range,
   * when it set one, is not a name's to change. Leases in a range that goes are forgotten:
   * nothing forwards those ports any more. */
  setRange(r: Range | null): void;
}

export const proxyPorts: PortLease = {
  lease(last) {
    const port = pickFrontPort(last, range, allocated, (p) => tryBind(p, cloud.bindHost) === p);
    if (port !== null) allocated.add(port);
    return port;
  },
  release(port) {
    if (inRange(port, range)) allocated.delete(port);
  },
  ranged: () => range !== null,
  label: () => (range ? `${range.from}-${range.to}` : ""),
  own: (current) => (inRange(current, range) ? freshPort() : current),
  setRange(r) {
    if (cloud.proxyPorts !== null) return;
    if (range !== null && r === null) for (const p of allocated) if (inRange(p, range)) allocated.delete(p);
    range = r;
  },
};

/** mark a persisted port as taken (worktrees restored at boot keep their port); a range port is
 * taken only by a running listener, and a record that names one gets a port of its own when its
 * proxy starts */
export function reservePort(port: number) {
  if (!inRange(port, range)) allocated.add(port);
}

/** A range port is left alone: a record that still names one may name a port a running copy has
 * since leased, and only that copy's stop returns it. */
export function releasePort(port: number) {
  if (!inRange(port, range)) allocated.delete(port);
}
