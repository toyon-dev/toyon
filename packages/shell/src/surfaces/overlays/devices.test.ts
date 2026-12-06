import { describe, expect, test } from "bun:test";
import { machineAddress, PHONE_NEEDS_TAILNET, type TailscaleReadiness } from "@toyon/shared";
import {
  addressState,
  DEVICES,
  hostOf,
  knockFailureLine,
  machineRank,
  machineState,
  otherFront,
  type PublicName,
  selfState,
} from "./devices.ts";

/** a name `tailscale serve` on this machine holds */
const MAC: PublicName = { host: "mac.tail1234.ts.net", front: "local" };
/** a container whose name a Tailscale beside it serves, and a Fly machine: neither runs the front */
const VAULT: PublicName = { host: "vault.tail1234.ts.net", front: "edge" };
const FLY: PublicName = { host: "toyon-box.fly.dev", front: "edge" };
/** a name of the person's own, behind a front they run on this machine (Caddy) */
const OWN: PublicName = { host: "toyon.example", front: "local" };
const NOT_INSTALLED: TailscaleReadiness = { state: "not-installed", name: null, line: "the daemon's line" };
const PHONE = { name: "pixel", host: "", kind: "phone" as const, reached: true, toyon: null };

describe("the add-machine lines", () => {
  test("each failure says what to do next, naming the machine where that helps", () => {
    expect(knockFailureLine("refused", "https://work.tail1234.ts.net", "this page")).toBe(
      "work.tail1234.ts.net did not let this page in.",
    );
    expect(knockFailureLine("gone", "https://work.tail1234.ts.net", "this page")).toBe(
      "work.tail1234.ts.net stopped waiting. Ask again, and answer there within five minutes.",
    );
    expect(knockFailureLine("full", "https://work.tail1234.ts.net", "this page")).toBe(
      "work.tail1234.ts.net has too many devices waiting already. Answer or turn those away there first.",
    );
    expect(knockFailureLine("not-toyon", "https://work.tail1234.ts.net", "this page")).toBe(
      "work.tail1234.ts.net is not a Toyon machine, or has no remote name set up.",
    );
    expect(knockFailureLine("unreachable", "https://work.tail1234.ts.net", "this page")).toBe(
      "work.tail1234.ts.net did not answer. Is Tailscale on here, and is Toyon running there?",
    );
  });
  test("the same failure on the machine's own address speaks of this device", () => {
    expect(knockFailureLine("refused", "https://mac.tail1234.ts.net", "this device")).toBe(
      "mac.tail1234.ts.net did not let this device in.",
    );
  });
  test("the waiting line names the words the other screen shows", () => {
    expect(DEVICES.waiting("https://work.tail1234.ts.net", "amber fox")).toBe(
      "Toyon on work.tail1234.ts.net is asking whether to let amber fox in.",
    );
  });
  test("a row offers the request only for a Toyon answering now, and says why not otherwise", () => {
    const work = {
      name: "work",
      host: "work.tail1234.ts.net",
      kind: "machine" as const,
      reached: true,
      toyon: { machine: "work", answering: true },
    };
    const quiet = { ...work, toyon: { machine: "work", answering: false } };
    const bare = { ...work, toyon: null };
    const off = { ...bare, reached: false };
    expect(machineState(work, false)).toBeNull();
    expect(machineState(work, true)).toBe("listed");
    // listed or not, a machine that does not answer is offline: the dot asks that first
    expect(machineState(off, true)).toBe("offline");
    expect(machineState(quiet, true)).toBe("not answering right now");
    expect(machineState(quiet, false)).toBe("not answering right now");
    expect(machineState(bare, false)).toBe("no Toyon");
    expect(machineState(off, false)).toBe("offline");
    expect([off, bare, quiet, work].map(machineRank)).toEqual([3, 2, 1, 0]);
  });
  test("this machine's row says which way Tailscale here is off, and offers the way back where the CLI can", () => {
    const at = (state: TailscaleReadiness["state"]) =>
      selfState(null, { state, name: null, line: "the daemon's line" }, MAC);
    expect(at("not-running")).toEqual({
      word: "Tailscale not running",
      note: "Tailscale is not running on this machine, so nothing on your tailnet can reach it.",
      offer: null,
    });
    expect(at("not-installed")).toMatchObject({ word: "no Tailscale", offer: null });
    expect(at("disconnected")).toMatchObject({ word: null, offer: "connect" });
    expect(at("signed-out")).toMatchObject({ word: null, offer: "sign-in" });
    expect(at("signed-out").note).toContain("signed out");
    expect(at("needs-approval")).toEqual({ word: "not approved", note: "the daemon's line", offer: null });
    // a daemon that answered nothing, or readiness not yet read: no blame, just the fact
    expect(at("ready").word).toBe("not asked");
    expect(selfState(null, null, null).word).toBe("not asked");
  });
  test("readiness is read before the view: a switched-off Tailscale still lists the tailnet, and is not 'not connected'", () => {
    const off = { state: "disconnected" as const, name: null, line: "" };
    expect(selfState({ here: false, devices: [] }, off, MAC)).toMatchObject({
      offer: "connect",
    });
  });
  test("a link that is down is said so; on the tailnet with nothing in the way is no word at all", () => {
    const ready = { state: "ready" as const, name: "mac.tail1234.ts.net", line: "" };
    expect(selfState({ here: false, devices: [] }, ready, MAC)).toEqual({
      word: "not connected",
      note: DEVICES.hereOff,
      offer: null,
    });
    expect(selfState({ here: true, devices: [] }, ready, MAC)).toEqual({
      word: null,
      note: null,
      offer: null,
    });
    expect(selfState({ here: true, devices: [] }, ready, null)).toMatchObject({ word: null, note: null });
    // with no name, what keeps the switch from being offered
    const dns = { state: "magicdns-off" as const, name: null, line: "MagicDNS is off for this tailnet" };
    expect(selfState({ here: true, devices: [] }, dns, null)).toMatchObject({
      word: "MagicDNS off",
      note: dns.line,
    });
    expect(selfState({ here: true, devices: [] }, dns, MAC)).toMatchObject({
      word: null,
      note: null,
    });
  });
  test("behind an edge the row blames no Tailscale: the name answers without one on this machine", () => {
    const nothing = { word: null, note: null, offer: null };
    // the container and the Fly machine as they boot: no CLI, so no readiness and no view
    expect(selfState(null, NOT_INSTALLED, VAULT)).toEqual(nothing);
    expect(selfState(null, NOT_INSTALLED, FLY)).toEqual(nothing);
    expect(selfState(undefined, NOT_INSTALLED, FLY)).toEqual(nothing);
    // a Tailscale that is installed there and off says nothing about the name either
    for (const state of ["not-running", "disconnected", "signed-out", "needs-approval"] as const) {
      expect(selfState({ here: false, devices: [] }, { state, name: null, line: "" }, FLY)).toEqual(nothing);
    }
    // the same readings on a name Tailscale here serves still say what is off
    expect(selfState(null, NOT_INSTALLED, MAC).word).toBe("no Tailscale");
  });
  test("the code for a phone shows behind an edge with no Tailscale, and on a tailnet only while connected", () => {
    // no name, no code
    expect(addressState(undefined, null, null)).toEqual({ live: false, note: null });
    // a public name opens on any phone
    expect(addressState(null, NOT_INSTALLED, FLY)).toEqual({ live: true, note: null });
    // a tailnet name opens on a phone on that tailnet, said from the first paint, before the view
    expect(addressState(undefined, NOT_INSTALLED, VAULT)).toEqual({ live: true, note: PHONE_NEEDS_TAILNET });
    expect(addressState(null, NOT_INSTALLED, VAULT)).toEqual({ live: true, note: PHONE_NEEDS_TAILNET });
    // with a Tailscale there to ask, the list says whether a phone has joined
    const ready = { state: "ready" as const, name: VAULT.host, line: "" };
    expect(addressState({ here: true, devices: [] }, ready, VAULT)).toEqual({ live: true, note: DEVICES.noPhone });
    expect(addressState({ here: true, devices: [PHONE] }, ready, VAULT)).toEqual({ live: true, note: null });
    expect(addressState({ here: true, devices: [] }, ready, FLY)).toEqual({ live: true, note: null });

    // a name Tailscale here serves: live before the answer and while connected, gone otherwise
    expect(addressState(undefined, ready, MAC)).toEqual({ live: true, note: null });
    expect(addressState({ here: true, devices: [] }, ready, MAC)).toEqual({ live: true, note: DEVICES.noPhone });
    expect(addressState({ here: true, devices: [PHONE] }, ready, MAC)).toEqual({ live: true, note: null });
    expect(addressState({ here: false, devices: [] }, ready, MAC)).toEqual({ live: false, note: null });
    expect(addressState(null, NOT_INSTALLED, MAC)).toEqual({ live: false, note: null });
  });
  test("a name of the person's own reads no Tailscale: their front answers for it, whatever Tailscale here does", () => {
    expect(otherFront(OWN)).toBe(true);
    expect(otherFront(FLY)).toBe(true);
    expect(otherFront(VAULT)).toBe(true);
    // the two cases the switch and the readiness lines are for: a name Tailscale here serves, and none yet
    expect(otherFront(MAC)).toBe(false);
    expect(otherFront(null)).toBe(false);

    const nothing = { word: null, note: null, offer: null };
    expect(selfState(null, NOT_INSTALLED, OWN)).toEqual(nothing);
    expect(selfState(undefined, NOT_INSTALLED, OWN)).toEqual(nothing);
    for (const state of ["not-running", "disconnected", "signed-out", "needs-approval"] as const) {
      expect(selfState({ here: false, devices: [] }, { state, name: null, line: "" }, OWN)).toEqual(nothing);
    }
    expect(selfState(null, { state: "ready", name: null, line: "" }, OWN)).toEqual(nothing);
    expect(selfState({ here: false, devices: [] }, { state: "ready", name: null, line: "" }, OWN)).toEqual(nothing);
  });
  test("the code for a name of the person's own shows whatever Tailscale here does, with no word on a tailnet", () => {
    const shown = { live: true, note: null };
    expect(addressState(undefined, null, OWN)).toEqual(shown);
    expect(addressState(null, NOT_INSTALLED, OWN)).toEqual(shown);
    expect(addressState({ here: false, devices: [] }, { state: "disconnected", name: null, line: "" }, OWN)).toEqual(
      shown,
    );
    // Tailscale up beside it, and no phone on that tailnet: the name is not the tailnet's to gate
    const ready = { state: "ready" as const, name: "mac.tail1234.ts.net", line: "" };
    expect(addressState({ here: true, devices: [] }, ready, OWN)).toEqual(shown);
    expect(addressState({ here: true, devices: [PHONE] }, ready, OWN)).toEqual(shown);
  });
  test("hostOf keeps a port and survives something that is not an origin", () => {
    expect(hostOf("http://127.0.0.1:4242")).toBe("127.0.0.1:4242");
    expect(hostOf("nonsense")).toBe("nonsense");
  });
});

describe("machineAddress", () => {
  test("an address, with or without https, a path or a fragment, is the machine's origin", () => {
    expect(machineAddress("https://work.tail1234.ts.net/")).toBe("https://work.tail1234.ts.net");
    expect(machineAddress(" work.tail1234.ts.net ")).toBe("https://work.tail1234.ts.net");
    expect(machineAddress("https://work.tail1234.ts.net/#token=0123abcd")).toBe("https://work.tail1234.ts.net");
    expect(machineAddress("http://127.0.0.1:4242/#token=0123abcd")).toBe("http://127.0.0.1:4242");
  });
  test("plain http to a name off this machine, or nothing at all, is nothing", () => {
    expect(machineAddress("http://work.tail1234.ts.net/")).toBeNull();
    expect(machineAddress("")).toBeNull();
    expect(machineAddress("not a name at all")).toBeNull();
  });
});
