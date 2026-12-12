import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InstallMethod } from "@toyon/shared";
import { Hub } from "../core/hub.ts";
import { readVersion } from "./installed.ts";
import { UpdateService } from "./service.ts";

const MIN = 60_000;
const REGISTRY = "https://artifacts.example/api/npm/npm-packages/";

function make(
  start: {
    installed?: string | null;
    latest?: string | null;
    method?: InstallMethod;
    managedBy?: "policy" | "env" | null;
    installFails?: boolean;
    /** what the restarter answers a request with: a refusal, or null having restarted */
    refuse?: string | null;
    /** how many asks of npm for the registry's name throw before one answers */
    nameFails?: number;
    /** the install a bare `toyon` reaches */
    onPath?: InstallMethod;
    npxRegistry?: string | null;
    /** the global install was answered on an earlier run */
    globalAnswered?: boolean;
  } = {},
) {
  const hub = new Hub();
  const method = start.method ?? "npm";
  let installed = start.installed ?? null;
  let latest = start.latest ?? null;
  let clock = 0;
  let busy = false;
  let asked = false;
  let requests = 0;
  let registryAsks = 0;
  let nameAsks = 0;
  let onPath: InstallMethod = start.onPath ?? "none";
  const working: string[] = [];
  const installs: string[][] = [];
  const state = {
    updateFailed: undefined as { version: string; at: number } | undefined,
    setUpdateFailed(f: { version: string; at: number } | undefined) {
      state.updateFailed = f;
    },
    globalInstallAnswered: start.globalAnswered ?? false,
    answerGlobalInstall() {
      state.globalInstallAnswered = true;
    },
  };
  const update = new UpdateService({
    hub,
    state,
    running: "0.2.0",
    method,
    onPath: () => onPath,
    npxRegistry: start.npxRegistry ?? null,
    managedBy: start.managedBy ?? null,
    installed: async () => installed,
    // npm's shape: a global install fetches by command, npx is told the command, and the Mac
    // app is replaced from outside the daemon
    source: {
      name: async () => {
        nameAsks++;
        if (nameAsks <= (start.nameFails ?? 0)) throw new Error("npm: spawn failed");
        return REGISTRY;
      },
      latest: async () => {
        registryAsks++;
        return { version: latest, registry: REGISTRY };
      },
      blocked: (v) =>
        method === "npm" ? null : method === "app" ? "The Mac app installs it" : `Run npx toyon@${v} to use it`,
      command: (v) => (method === "npm" ? `npm install -g toyon@${v}` : null),
      install: async (v) => {
        installs.push(["npm", "install", "-g", `toyon@${v}`]);
        if (start.installFails) return { ok: false, line: "npm error code EACCES" };
        installed = v;
        return { ok: true, line: "added 4 packages" };
      },
      restart: method === "app" ? null : "toyon restart",
    },
    run: async (command) => {
      installs.push(command);
      if (start.installFails) return { ok: false, line: "npm error code EACCES" };
      return { ok: true, line: "added 4 packages" };
    },
    restarter: {
      working: () => working,
      waitingOn: () => (asked ? working : null),
      request: async () => {
        requests++;
        if (start.refuse) return start.refuse;
        asked = true;
        return null;
      },
    },
    busy: () => busy,
    now: () => clock,
    setInterval: () => {},
    setTimeout: () => {},
  });
  return {
    hub,
    update,
    state,
    working,
    installs,
    install: (v: string | null) => {
      installed = v;
    },
    putOnPath: (m: InstallMethod) => {
      onPath = m;
    },
    publish: (v: string | null) => {
      latest = v;
    },
    advance: (ms: number) => {
      clock += ms;
    },
    setBusy: (b: boolean) => {
      busy = b;
    },
    ask: () => {
      asked = true;
    },
    requests: () => requests,
    registryAsks: () => registryAsks,
    nameAsks: () => nameAsks,
  };
}

describe("UpdateService: what is installed", () => {
  test("nothing to say while the installed version is the one running", async () => {
    const { update, hub } = make({ installed: "0.2.0" });
    let changes = 0;
    hub.on("updateChanged", () => changes++);
    await update.tick();
    expect(update.get()).toBeNull();
    expect(changes).toBe(0);
  });

  test("an install under the running daemon counts once it has read the same for a minute, and is announced once", async () => {
    const { update, hub, advance } = make({ installed: "0.3.0" });
    let changes = 0;
    hub.on("updateChanged", () => changes++);
    // npm writes package.json before the rest of the install: a version just read is not yet whole
    await update.refresh();
    expect(update.get()).toBeNull();
    advance(30_000);
    await update.refresh();
    expect(update.get()).toBeNull();
    advance(30_000);
    await update.refresh();
    await update.refresh();
    expect(update.get()).toMatchObject({ running: "0.2.0", installed: "0.3.0", latest: null, restarting: null });
    expect(changes).toBe(1);
  });

  test("a version that changes under the read starts the minute again", async () => {
    const { update, advance, install } = make({ installed: "0.3.0" });
    await update.refresh();
    advance(45_000);
    install("0.3.1");
    await update.refresh();
    advance(45_000);
    await update.refresh();
    expect(update.get()).toBeNull();
    advance(15_000);
    await update.refresh();
    expect(update.get()?.installed).toBe("0.3.1");
  });

  test("a package.json caught half-written is not the update going away", async () => {
    const { update, advance, install } = make({ installed: "0.3.0" });
    await update.refresh();
    advance(MIN);
    await update.refresh();
    install(null);
    await update.refresh();
    expect(update.get()?.installed).toBe("0.3.0");
  });

  test("a restart someone asked for is said with nothing installed", () => {
    const { update, working, ask } = make();
    working.push("fix login");
    ask();
    expect(update.get()).toMatchObject({ installed: null, restarting: ["fix login"] });
  });

  test("a hand install restarts onto itself once it and the machine have settled, with nothing to install", async () => {
    const { update, advance, installs, requests } = make({ installed: "0.3.0" });
    advance(3 * MIN);
    await update.tick();
    expect(requests()).toBe(0);
    advance(MIN);
    await update.tick();
    expect(installs).toEqual([]);
    expect(requests()).toBe(1);
  });

  test("a restart the daemon cannot make is said on the chip, with the command, and asked again next minute", async () => {
    const reason =
      "the bun Toyon runs on did not start (/x/bun.exe: exec format error); an install may still be writing it";
    const { update, advance, state, requests } = make({ installed: "0.3.0", refuse: reason });
    advance(3 * MIN);
    await update.tick();
    advance(MIN);
    await update.tick();
    expect(requests()).toBe(1);
    expect(update.get()).toMatchObject({ failed: { version: "0.3.0", line: reason, command: "toyon restart" } });
    // not an install that failed: nothing holds the version for a day, since the next read may
    // find the install whole
    expect(state.updateFailed).toBeUndefined();
    advance(MIN);
    await update.tick();
    expect(requests()).toBe(2);
  });
});

describe("UpdateService: what is out", () => {
  test("a newer version in the registry is known, and an equal one is not", async () => {
    const { update, publish } = make({ latest: "0.3.0" });
    await update.check();
    expect(update.get()).toMatchObject({ latest: "0.3.0", method: "npm" });
    publish("0.2.0");
    await update.check();
    expect(update.get()).toBeNull();
  });

  test("where this install cannot update, the registry is not asked", async () => {
    const { update, registryAsks } = make({ latest: "0.3.0", method: "none" });
    await update.check();
    expect(registryAsks()).toBe(0);
  });

  test("a registry without toyon is named for doctor, and an answer later clears it", async () => {
    const { update, publish } = make();
    expect(update.status()).toEqual({ managedBy: null, registry: null, unreachable: null, latest: null });
    await update.check();
    expect(update.get()).toBeNull();
    expect(update.status()).toEqual({ managedBy: null, registry: REGISTRY, unreachable: REGISTRY, latest: null });
    publish("0.3.0");
    await update.check();
    expect(update.status()).toEqual({ managedBy: null, registry: REGISTRY, unreachable: null, latest: "0.3.0" });
  });

  test("the registry's name is asked of npm once, at boot, and every hello shares that answer; nothing where nothing updates", async () => {
    const { update, registryAsks, nameAsks } = make();
    // the constructor asked; a tick later the answer is in
    await Promise.resolve();
    expect(nameAsks()).toBe(1);
    const [a, b] = await Promise.all([update.registry(), update.registry()]);
    expect(a).toBe(REGISTRY);
    expect(b).toBe(REGISTRY);
    expect(nameAsks()).toBe(1);
    expect(registryAsks()).toBe(0);
    const off = make({ method: "none" });
    expect(await off.update.registry()).toBeNull();
    expect(off.nameAsks()).toBe(0);
    expect(await make({ managedBy: "policy" }).update.registry()).toBeNull();
    expect(make({ managedBy: "env" }).update.status().registry).toBeNull();
  });

  test("an ask that fails is asked again by the next page, not inherited as the answer", async () => {
    const { update, nameAsks } = make({ nameFails: 1 });
    // the boot-time ask threw and was logged; nothing of it is kept
    await Promise.resolve();
    expect(nameAsks()).toBe(1);
    expect(await update.registry()).toBe(REGISTRY);
    expect(nameAsks()).toBe(2);
    expect(await update.registry()).toBe(REGISTRY);
    expect(nameAsks()).toBe(2);
  });
});

describe("UpdateService: on its own", () => {
  test("installs and restarts once nothing has been busy for a couple of minutes", async () => {
    const { update, advance, installs, requests } = make({ latest: "0.3.0" });
    // boot counts as busy: a check in a daemon's first minutes waits
    await update.check();
    expect(installs).toEqual([]);
    advance(3 * MIN);
    await update.tick();
    expect(installs).toEqual([["npm", "install", "-g", "toyon@0.3.0"]]);
    expect(requests()).toBe(1);
  });

  test("waits while anything is busy, and a little after", async () => {
    const { update, advance, setBusy, installs } = make({ latest: "0.3.0" });
    await update.check();
    advance(3 * MIN);
    setBusy(true);
    await update.tick();
    expect(installs).toEqual([]);
    setBusy(false);
    advance(1 * MIN);
    await update.tick();
    expect(installs).toEqual([]);
    advance(2 * MIN);
    await update.tick();
    expect(installs).toHaveLength(1);
  });

  test("a reply settling is activity: the gap before the next message is not idle", async () => {
    const { update, hub, advance, installs } = make({ latest: "0.3.0" });
    await update.check();
    advance(3 * MIN);
    hub.emit("agentStatus", "w1", "idle");
    await update.tick();
    expect(installs).toEqual([]);
    advance(3 * MIN);
    await update.tick();
    expect(installs).toHaveLength(1);
  });

  test("a failed install says why and what to run by hand, and that version is left alone for a day", async () => {
    const { update, advance, state, installs, requests } = make({ latest: "0.3.0", installFails: true });
    await update.check();
    advance(3 * MIN);
    await update.tick();
    expect(update.get()?.failed).toEqual({
      version: "0.3.0",
      line: "npm error code EACCES",
      command: "npm install -g toyon@0.3.0",
    });
    expect(state.updateFailed?.version).toBe("0.3.0");
    expect(requests()).toBe(0);
    advance(60 * MIN);
    await update.tick();
    expect(installs).toHaveLength(1);
    advance(24 * 60 * MIN);
    await update.tick();
    expect(installs).toHaveLength(2);
  });

  test("an npx copy never installs", async () => {
    const { update, advance, installs } = make({ latest: "0.3.0", method: "npx" });
    await update.check();
    advance(30 * MIN);
    await update.tick();
    expect(installs).toEqual([]);
  });
});

describe("UpdateService: a press on the failed chip", () => {
  test("tries again at once, without waiting for the machine to settle", async () => {
    const { update, installs, requests } = make({ latest: "0.3.0" });
    await update.check();
    await update.updateNow();
    expect(installs).toHaveLength(1);
    expect(requests()).toBe(1);
  });

  test("waits out a chat mid-reply before installing, and goes when it settles", async () => {
    const { update, hub, working, installs, requests } = make({ latest: "0.3.0" });
    await update.check();
    working.push("fix login");
    await update.updateNow();
    expect(installs).toEqual([]);
    expect(update.get()?.restarting).toEqual(["fix login"]);
    working.length = 0;
    hub.emit("agentStatus", "w1", "idle");
    await Bun.sleep(5);
    expect(installs).toHaveLength(1);
    expect(requests()).toBe(1);
  });

  test("with nothing to go to, says Toyon is up to date", async () => {
    const { update } = make();
    await expect(update.updateNow()).rejects.toThrow("Toyon is up to date");
  });

  test("an npx copy is told the command", async () => {
    const { update } = make({ latest: "0.3.0", method: "npx" });
    await update.check();
    await expect(update.updateNow()).rejects.toThrow("npx toyon@0.3.0");
  });
});

describe("UpdateService: a press on the version chip", () => {
  test("asks the registry now, and a newer version installs at once, without waiting to settle", async () => {
    const { update, registryAsks, installs, requests } = make({ latest: "0.3.0" });
    expect(await update.checkNow()).toEqual({ registry: REGISTRY, latest: "0.3.0" });
    expect(registryAsks()).toBe(1);
    await Bun.sleep(5);
    expect(installs).toEqual([["npm", "install", "-g", "toyon@0.3.0"]]);
    expect(requests()).toBe(1);
  });

  test("a newer version found while a chat is replying waits for it, and an npx copy only says so", async () => {
    const { update, working, installs } = make({ latest: "0.3.0" });
    working.push("fix login");
    await update.checkNow();
    await Bun.sleep(5);
    expect(installs).toEqual([]);
    expect(update.get()?.restarting).toEqual(["fix login"]);
    const npx = make({ latest: "0.3.0", method: "npx" });
    await npx.update.checkNow();
    await Bun.sleep(5);
    expect(npx.requests()).toBe(0);
    expect(npx.update.get()).toMatchObject({ latest: "0.3.0", restarting: null });
  });

  test("a check that finds nothing still answers and names the registry, since a mirror can lag", async () => {
    const { update } = make({ latest: "0.2.0" });
    expect(await update.checkNow()).toEqual({ registry: REGISTRY, latest: "0.2.0" });
    expect(update.get()).toBeNull();
    const { update: off } = make();
    expect(await off.checkNow()).toEqual({ registry: REGISTRY, latest: null });
  });

  test("a checkout is answered on a press, and what is out never becomes an update for it", async () => {
    const { update, registryAsks } = make({ latest: "0.3.0", method: "none" });
    await update.check();
    expect(registryAsks()).toBe(0);
    expect(await update.checkNow()).toEqual({ registry: REGISTRY, latest: "0.3.0" });
    expect(registryAsks()).toBe(1);
    expect(update.get()).toBeNull();
    expect(update.status().unreachable).toBeNull();
    expect(update.install()).toBe("none");
  });
});

describe("UpdateService: updates off for the machine", () => {
  test("TOYON_UPDATES=off: the registry is never asked, nothing installs, a press is refused, and doctor can say so", async () => {
    const { update, advance, installs, registryAsks } = make({ latest: "0.3.0", managedBy: "env" });
    await update.check();
    advance(30 * MIN);
    await update.tick();
    expect(registryAsks()).toBe(0);
    expect(installs).toEqual([]);
    expect(update.status().managedBy).toBe("env");
    await expect(update.updateNow()).rejects.toThrow("turned off for this machine (TOYON_UPDATES=off)");
  });
  test("the managed policy: the same silence, and the refusal names the policy", async () => {
    const { update, advance, installs, registryAsks } = make({ latest: "0.3.0", managedBy: "policy" });
    await update.check();
    advance(30 * MIN);
    await update.tick();
    expect(registryAsks()).toBe(0);
    expect(installs).toEqual([]);
    expect(update.status().managedBy).toBe("policy");
    await expect(update.updateNow()).rejects.toThrow("turned off by your organization's policy");
    await expect(update.checkNow()).rejects.toThrow("turned off by your organization's policy");
  });
});

describe("UpdateService: an npx start offered the global install", () => {
  test("offered to npx alone, and never beside a global install, with updates off, or once answered", () => {
    expect(make({ method: "npx" }).update.globalInstall()).toEqual({ state: "offered" });
    expect(make({ method: "npm" }).update.globalInstall()).toBeNull();
    expect(make({ method: "npx", onPath: "npm" }).update.globalInstall()).toBeNull();
    expect(make({ method: "npx", managedBy: "env" }).update.globalInstall()).toBeNull();
    expect(make({ method: "npx", managedBy: "policy" }).update.globalInstall()).toBeNull();
    expect(make({ method: "npx", globalAnswered: true }).update.globalInstall()).toBeNull();
  });

  test("a press installs the version running with npm, says so, and is answered for good", async () => {
    const { hub, update, installs, state } = make({ method: "npx" });
    let told = 0;
    hub.on("globalInstallChanged", () => told++);
    await update.installGlobal();
    expect(installs).toEqual([["npm", "install", "-g", "toyon@0.2.0"]]);
    expect(update.globalInstall()).toEqual({ state: "installed" });
    expect(state.globalInstallAnswered).toBe(true);
    expect(told).toBe(2);
    update.dismissGlobal();
    expect(update.globalInstall()).toBeNull();
  });

  test("a failed install keeps the offer with npm's line and the command, and is not answered", async () => {
    const { update, state } = make({ method: "npx", installFails: true });
    await update.installGlobal();
    expect(update.globalInstall()).toEqual({
      state: "failed",
      line: "npm error code EACCES",
      command: "npm install -g toyon@0.2.0",
    });
    expect(state.globalInstallAnswered).toBe(false);
  });

  test("turned down: gone, and remembered", () => {
    const { update, state } = make({ method: "npx" });
    update.dismissGlobal();
    expect(update.globalInstall()).toBeNull();
    expect(state.globalInstallAnswered).toBe(true);
  });

  test("a dismiss where nothing was offered remembers nothing", () => {
    const { update, state } = make({ method: "npm" });
    update.dismissGlobal();
    expect(state.globalInstallAnswered).toBe(false);
  });

  test("the registry npx was given rides on the install", async () => {
    const { update, installs } = make({ method: "npx", npxRegistry: "https://mirror.example/npm/" });
    await update.installGlobal();
    expect(installs[0]?.at(-1)).toBe("--registry=https://mirror.example/npm/");
  });

  test("an install done by hand in a terminal answers the offer on the next tick", async () => {
    const { update, state, putOnPath, installs } = make({ method: "npx", installFails: true });
    await update.installGlobal();
    expect(update.globalInstall()?.state).toBe("failed");
    putOnPath("npm");
    await update.tick();
    expect(update.globalInstall()).toEqual({ state: "installed" });
    expect(state.globalInstallAnswered).toBe(true);
    expect(installs).toHaveLength(1);
  });
});

describe("readVersion", () => {
  test("names the version, and null for a file that is missing or not JSON yet", async () => {
    const dir = mkdtempSync(join(tmpdir(), "toyon-version-"));
    try {
      const file = join(dir, "package.json");
      expect(await readVersion(file)).toBeNull();
      writeFileSync(file, '{"name":"toyon","ver');
      expect(await readVersion(file)).toBeNull();
      writeFileSync(file, JSON.stringify({ name: "toyon", version: "1.2.3" }));
      expect(await readVersion(file)).toBe("1.2.3");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("UpdateService: the Mac app, which is replaced from outside the daemon", () => {
  test("a newer release is said with what installs it, and nothing is installed from here", async () => {
    const { update, advance, installs, requests } = make({ latest: "0.3.0", method: "app" });
    await update.check();
    expect(update.get()).toMatchObject({ latest: "0.3.0", blocked: "The Mac app installs it", installing: false });
    advance(10 * MIN);
    await update.tick();
    expect(installs).toEqual([]);
    expect(requests()).toBe(0);
    await expect(update.updateNow()).rejects.toThrow("The Mac app installs it");
  });

  test("once the app has put a version in place, the daemon restarts onto it when nothing is busy", async () => {
    const { update, advance, install, installs, requests } = make({ method: "app" });
    install("0.3.0");
    await update.tick();
    advance(2 * MIN);
    await update.tick();
    expect(installs).toEqual([]);
    expect(requests()).toBe(1);
  });

  test("it restarts onto what is on disk while a later release is already listed", async () => {
    // the app installed 0.3.0 and 0.4.0 came out since: waiting for 0.4.0 would leave old code
    // running over new files until the app fetched it
    const { update, advance, install, requests } = make({ latest: "0.4.0", method: "app" });
    await update.check();
    install("0.3.0");
    await update.tick();
    advance(2 * MIN);
    await update.tick();
    expect(requests()).toBe(1);
  });

  test("a restart that is refused has no command to offer", async () => {
    const { update, advance, install } = make({ method: "app", refuse: "the bun Toyon runs on did not start" });
    install("0.3.0");
    await update.tick();
    advance(2 * MIN);
    await update.tick();
    expect(update.get()).toMatchObject({ failed: { version: "0.3.0", command: null } });
  });
});
