import { describe, expect, test } from "bun:test";
import { MANAGED_DEFAULTS, MANAGED_STRICTEST, type ManagedResolved } from "@toyon/shared";
import { agentLines, ghFile, githubLine, gitLine, policyLines } from "./doctor.ts";

// The policy line is what a reviewer reads to check the file took, so each state has to read as
// itself: nothing, applied, broken, and a daemon that has not caught up.

const none: ManagedResolved = { policy: MANAGED_DEFAULTS, sources: [], hash: null, source: null, problem: null };
const applied: ManagedResolved = {
  policy: { ...MANAGED_DEFAULTS, updates: false, remote: "tailscale" },
  sources: [{ path: "/etc/toyon/policy.json", kind: "json", state: "applied" }],
  hash: "0badf00d",
  source: "/etc/toyon/policy.json",
  problem: null,
};

describe("policyLines", () => {
  test("no file is one ok line saying so", () => {
    expect(policyLines(none, undefined)).toEqual([{ ok: true, label: "policy", detail: "none" }]);
  });
  test("an applied file names itself and what it turns off", () => {
    expect(policyLines(applied, { source: applied.source, hash: applied.hash })).toEqual([
      { ok: true, label: "policy", detail: "/etc/toyon/policy.json: updates off, remote tailscale" },
    ]);
  });
  test("a file that turns nothing off still counts as applied", () => {
    const empty = { ...applied, policy: MANAGED_DEFAULTS };
    expect(policyLines(empty, undefined)[0]?.detail).toBe("/etc/toyon/policy.json: nothing turned off");
  });
  test("a broken file fails, and the line says everything it governs is off", () => {
    const broken: ManagedResolved = {
      policy: MANAGED_STRICTEST,
      sources: [{ path: "/etc/toyon/policy.json", kind: "json", state: "invalid", problem: "not valid JSON" }],
      hash: null,
      source: "/etc/toyon/policy.json",
      problem: "/etc/toyon/policy.json: not valid JSON",
    };
    expect(policyLines(broken, undefined)).toEqual([
      { ok: false, label: "policy", detail: "/etc/toyon/policy.json: not valid JSON (everything it governs is off)" },
    ]);
  });
  test("a daemon that booted under another version of the file gets a failing second line", () => {
    const lines = policyLines(applied, { source: applied.source, hash: "older" });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({ ok: false, label: "daemon" });
    expect(lines[1]?.detail).toContain("toyon restart");
    // a daemon that predates the field cannot be compared, and is not blamed
    expect(policyLines(applied, undefined)).toHaveLength(1);
  });
});

describe("ghFile", () => {
  const fetched = "/Users/ada/.toyon/bin/gh";
  test("a gh on PATH is the one, whatever the daemon fetched", () => {
    expect(
      ghFile(
        () => "/opt/homebrew/bin/gh",
        "/Users/ada/.toyon",
        () => true,
      ),
    ).toBe("/opt/homebrew/bin/gh");
  });
  test("with none on PATH, the one the daemon fetched into its home", () => {
    expect(
      ghFile(
        () => null,
        "/Users/ada/.toyon",
        (path) => path === fetched,
      ),
    ).toBe(fetched);
  });
  test("none anywhere", () => {
    expect(
      ghFile(
        () => null,
        "/Users/ada/.toyon",
        () => false,
      ),
    ).toBeNull();
  });
});

// gh is optional, so no state fails the run; what the line owes the person is what the pull request
// route will do without it, and the command that changes that.
describe("githubLine", () => {
  test("missing gh is ok, says the route still pushes, and names the platform's install", () => {
    const mac = githubLine({ kind: "missing" }, "darwin");
    expect(mac.ok).toBe(true);
    expect(mac.label).toBe("github");
    expect(mac.detail).toContain("leaves the pull request to you");
    expect(mac.detail).toContain("connect GitHub from Toyon's command palette");
    expect(mac.detail).toContain("`brew install gh`");
    expect(mac.detail).toContain("`gh auth login`");
    expect(githubLine({ kind: "missing" }, "linux").detail).toContain("`sudo apt install gh`");
  });
  test("installed but signed out names the version and the login command, not the install", () => {
    const l = githubLine({ kind: "signedOut", version: "gh version 2.93.0 (2026-05-27)" }, "darwin");
    expect(l.ok).toBe(true);
    expect(l.detail).toStartWith("gh version 2.93.0");
    expect(l.detail).toContain("`gh auth login`");
    expect(l.detail).not.toContain("brew install");
  });
  test("signed in names the version and what the route can do", () => {
    const l = githubLine({ kind: "ready", version: "gh version 2.93.0 (2026-05-27)" }, "linux");
    expect(l).toEqual({
      ok: true,
      label: "github",
      detail: "gh version 2.93.0 (2026-05-27), signed in; the pull request land route can open and merge pull requests",
    });
  });
});

// A failed adapter upgrade leaves the old adapter running, so this line is the one place a person
// sees it short of reading the log.
describe("agentLines", () => {
  test("adapters on the pinned version share one ok line", () => {
    expect(
      agentLines([
        { id: "claude", installed: "0.84.0", pinned: "0.84.0" },
        { id: "codex", installed: "2.0.1", pinned: "2.0.1" },
      ]),
    ).toEqual([{ ok: true, label: "agents", detail: "claude 0.84.0, codex 2.0.1" }]);
  });
  test("an adapter left on an older version fails with both versions and the installer's reason", () => {
    const lines = agentLines([
      { id: "claude", installed: "0.75.1", pinned: "0.84.0", error: "install failed: blocked by minimum-release-age" },
      { id: "codex", installed: "2.0.1", pinned: "2.0.1" },
    ]);
    expect(lines).toEqual([
      { ok: true, label: "agents", detail: "codex 2.0.1" },
      {
        ok: false,
        label: "agents",
        detail:
          "claude runs 0.75.1, not the pinned 0.84.0: install failed: blocked by minimum-release-age. The agent's install button in Settings or `toyon restart` tries again",
      },
    ]);
    // a fetch the machine's rule held fails the same on a restart, so only the press is named
    expect(
      agentLines([
        {
          id: "claude",
          installed: null,
          pinned: "0.84.0",
          error: "install failed: blocked by minimum-release-age",
          held: true,
        },
      ]),
    ).toEqual([
      {
        ok: false,
        label: "agents",
        detail:
          "claude 0.84.0 is not installed: install failed: blocked by minimum-release-age. The agent's install anyway button in Settings runs it past the rule",
      },
    ]);
  });
  test("an upgrade the machine's rule held names both versions and the press, while the older adapter runs", () => {
    expect(
      agentLines([
        {
          id: "claude",
          installed: "0.75.1",
          pinned: "0.84.0",
          error: "install failed: blocked by minimum-release-age",
          held: true,
        },
      ]),
    ).toEqual([
      {
        ok: false,
        label: "agents",
        detail:
          "claude runs 0.75.1, not the pinned 0.84.0: install failed: blocked by minimum-release-age. The agent's install anyway button in Settings runs it past the rule",
      },
    ]);
  });
  test("an adapter off the pin with no failure recorded is still installing, which is not a fault", () => {
    expect(agentLines([{ id: "claude", installed: null, pinned: "0.84.0" }])).toEqual([
      { ok: true, label: "agents", detail: "claude 0.84.0 is not installed; it may still be installing" },
    ]);
    expect(agentLines([{ id: "claude", installed: "0.75.1", pinned: "0.84.0" }])).toEqual([
      { ok: true, label: "agents", detail: "claude runs 0.75.1, not the pinned 0.84.0; it may still be installing" },
    ]);
  });
});

describe("gitLine", () => {
  const never = async (): Promise<string | null> => {
    throw new Error("the placeholder was run");
  };
  const BIN = "/Applications/Toyon.app/Contents/Resources/bin";

  test("a real git says its version", async () => {
    const asked: string[] = [];
    const version = async (cmd: string) => {
      asked.push(cmd);
      return "git version 2.50.1";
    };
    expect(await gitLine("/opt/homebrew/bin/git", false, version)).toEqual({
      ok: true,
      label: "git",
      detail: "git version 2.50.1",
    });
    expect(asked).toEqual(["/opt/homebrew/bin/git"]);
  });

  test("Apple's placeholder fails by name and is never run", async () => {
    const detail =
      "not installed: /usr/bin/git is Apple's placeholder for the command line tools. Run xcode-select --install";
    expect(await gitLine("git", true, never)).toEqual({ ok: false, label: "git", detail });
    expect(await gitLine("/usr/bin/git", true, never)).toEqual({ ok: false, label: "git", detail });
  });

  test("the git the Mac app carries is run where the machine has none", async () => {
    expect((await gitLine(`${BIN}/git`, true, async () => "git version 2.56.1")).detail).toBe("git version 2.56.1");
  });

  test("no git at all, off a Mac or with the shim working", async () => {
    expect(await gitLine("git", false, async () => null)).toEqual({
      ok: false,
      label: "git",
      detail: "not found on PATH; Toyon needs git 2.x",
    });
  });
});
