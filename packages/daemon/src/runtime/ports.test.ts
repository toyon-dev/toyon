import { describe, expect, test } from "bun:test";
import { pickFrontPort, proxyPorts } from "./ports.ts";

const range = { from: 10001, to: 10008 };
const any = () => true;

describe("pickFrontPort", () => {
  test("with no fixed range there is none to take", () => {
    expect(pickFrontPort(null, null, new Set(), any)).toBeNull();
    expect(pickFrontPort(10004, null, new Set(), any)).toBeNull();
  });
  test("a copy keeps the port it held last while it is free", () => {
    expect(pickFrontPort(10004, range, new Set([10001]), any)).toBe(10004);
  });
  test("a copy that held none, or one outside the range, takes the first free", () => {
    expect(pickFrontPort(null, range, new Set(), any)).toBe(10001);
    expect(pickFrontPort(49948, range, new Set([10001, 10002]), any)).toBe(10003);
  });
  test("a port a running copy holds, or something else has bound, is passed over", () => {
    expect(pickFrontPort(10001, range, new Set([10001]), any)).toBe(10002);
    expect(pickFrontPort(10001, range, new Set(), (p) => p !== 10001 && p !== 10002)).toBe(10003);
  });
  test("null when running copies hold every port", () => {
    const all = new Set([10001, 10002, 10003, 10004, 10005, 10006, 10007, 10008]);
    expect(pickFrontPort(null, range, all, any)).toBeNull();
  });
});

describe("the range for a public name", () => {
  test("with no name there is no port to lease, and a worktree's own port is its record's", () => {
    expect(proxyPorts.ranged()).toBe(false);
    expect(proxyPorts.lease(null)).toBeNull();
    expect(proxyPorts.own(49948)).toBe(49948);
  });
  test("a name sets the range, its leases hold, and the name going clears the range and the leases", () => {
    // nothing pinned by the environment in tests, so this module's range is the name's to set
    proxyPorts.setRange({ from: 48801, to: 48808 });
    expect(proxyPorts.ranged()).toBe(true);
    expect(proxyPorts.label()).toBe("48801-48808");
    expect(proxyPorts.lease(null)).toBe(48801);
    expect(proxyPorts.lease(48801)).toBe(48802);
    proxyPorts.release(48802);
    expect(proxyPorts.lease(48802)).toBe(48802);
    proxyPorts.setRange(null);
    expect(proxyPorts.ranged()).toBe(false);
    // the lease is forgotten with the range, so a later name starts from a clean list
    proxyPorts.setRange({ from: 48801, to: 48808 });
    expect(proxyPorts.lease(48801)).toBe(48801);
    proxyPorts.setRange(null);
  });
  test("a record that names a port in the range gets one of its own, outside it", () => {
    proxyPorts.setRange({ from: 48801, to: 48808 });
    const own = proxyPorts.own(48803);
    expect(own < 48801 || own > 48808).toBe(true);
    expect(proxyPorts.own(49948)).toBe(49948);
    proxyPorts.setRange(null);
  });
});
