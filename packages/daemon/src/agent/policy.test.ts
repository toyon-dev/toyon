import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PermissionOption, RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import { decide, decideUnattended, pickOption, requestedCommand, requestedPaths, type Verdict } from "./policy.ts";
import type { Bounds } from "./sandbox.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "toyon-policy-")));
const wt = join(root, "wt");
mkdirSync(join(wt, "src"), { recursive: true });
mkdirSync(join(root, "outside"));
symlinkSync(join(root, "outside"), join(wt, "escape"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const secret = join(root, "home", "token");
const bounds: Bounds = {
  root: wt,
  // a scratch dir stands in for /tmp: on Linux tmpdir() is /tmp itself, so allowing /tmp would allow
  // the "outside" these tests need refused
  allowWrite: [wt, join(root, "scratch")],
  denyWrite: [join(wt, ".claude/settings.json"), join(wt, ".claude/hooks"), secret],
  denyRead: [secret],
  gitDir: null,
};

const req = (toolCall: Omit<RequestPermissionRequest["toolCall"], "toolCallId">): RequestPermissionRequest => ({
  sessionId: "s",
  toolCall: { toolCallId: "t1", ...toolCall },
  options: [],
});

const claudeOptions: PermissionOption[] = [
  { optionId: "allow-once", name: "Allow", kind: "allow_once" },
  { optionId: "allow-with-updates", name: "Always", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];
const codexOptions: PermissionOption[] = [
  { optionId: "allow_once", name: "Allow", kind: "allow_once" },
  { optionId: "allow_session", name: "Session", kind: "allow_always" },
  { optionId: "cancel", name: "Cancel", kind: "reject_once" },
];

describe("policy.decide", () => {
  test("edit inside the worktree via ACP locations (codex shape) is allowed", () => {
    const v = decide(
      req({ kind: "edit", title: "Edit files", locations: [{ path: join(wt, "src/a.ts") }] }),
      bounds,
      wt,
    );
    expect(v.kind).toBe("allow");
  });

  test("edit inside via rawInput.file_path (claude shape) is allowed; relative paths resolve against cwd", () => {
    expect(decide(req({ kind: "edit", name: "Edit", rawInput: { file_path: join(wt, "x") } }), bounds, wt).kind).toBe(
      "allow",
    );
    expect(decide(req({ kind: "edit", name: "Write", rawInput: { file_path: "src/new.ts" } }), bounds, wt).kind).toBe(
      "allow",
    );
  });

  test("OpenCode's rawInput.filepath is a path like any other: inside allowed, outside refused", () => {
    expect(decide(req({ kind: "edit", title: "a.txt", rawInput: { filepath: "a.txt" } }), bounds, wt).kind).toBe(
      "allow",
    );
    const outside = req({ kind: "edit", title: "z", rawInput: { filepath: join(root, "outside/z") } });
    expect(decide(outside, bounds, wt).kind).toBe("reject");
  });

  test("outside the worktree is rejected with a reason naming Toyon, not the person", () => {
    const v = decide(
      req({ kind: "edit", name: "Write", rawInput: { file_path: join(root, "outside/z") } }),
      bounds,
      wt,
    );
    expect(v.kind).toBe("reject");
    if (v.kind === "reject") {
      expect(v.tool).toBe("Write");
      expect(v.reason).toContain("outside this worktree");
      expect(v.reason).toContain("Toyon");
    }
  });

  test("a symlink inside pointing out is caught", () => {
    const v = decide(req({ kind: "edit", name: "Edit", rawInput: { file_path: join(wt, "escape/z") } }), bounds, wt);
    expect(v.kind).toBe("reject");
  });

  test("an agent's settings and hooks are denied even though they are inside; its skills are an ordinary edit", () => {
    const v = decide(
      req({ kind: "edit", name: "Write", locations: [{ path: join(wt, ".claude/settings.json") }] }),
      bounds,
      wt,
    );
    expect(v.kind).toBe("reject");
    if (v.kind === "reject") expect(v.reason).toContain("never the agent's");
    const hook = req({ kind: "edit", name: "Write", rawInput: { file_path: join(wt, ".claude/hooks/pre.sh") } });
    expect(decide(hook, bounds, wt).kind).toBe("reject");
    const skill = req({
      kind: "edit",
      name: "Edit",
      rawInput: { file_path: join(wt, ".claude/skills/aws/export.py") },
    });
    expect(decide(skill, bounds, wt).kind).toBe("allow");
  });

  test("execute / read / search with no paths are allowed; an edit with no path is not", () => {
    expect(
      decide(req({ kind: "execute", title: "bun test", rawInput: { command: "bun test" } }), bounds, wt).kind,
    ).toBe("allow");
    expect(decide(req({ kind: "read", title: "Read" }), bounds, wt).kind).toBe("allow");
    expect(decide(req({ kind: "edit", title: "Edit files" }), bounds, wt).kind).toBe("reject");
  });

  test("ask mode turns inside writes and commands into a card; reads stay free and outside stays refused", () => {
    const edit = req({ kind: "edit", title: "Edit", locations: [{ path: join(wt, "src", "a.ts") }] });
    expect(decide(edit, bounds, wt, "ask").kind).toBe("prompt");
    expect(decide(edit, bounds, wt, "plan").kind).toBe("prompt");
    expect(decide(edit, bounds, wt, "sandbox").kind).toBe("allow");
    const run = req({ kind: "execute", title: "bun test", rawInput: { command: "bun test" } });
    expect(decide(run, bounds, wt, "ask").kind).toBe("prompt");
    expect(
      decide(req({ kind: "read", title: "Read", locations: [{ path: join(wt, "a.ts") }] }), bounds, wt, "ask").kind,
    ).toBe("allow");
    expect(decide(req({ kind: "search", title: "Grep" }), bounds, wt, "ask").kind).toBe("allow");
    const outside = req({ kind: "edit", title: "Edit", locations: [{ path: "/etc/hosts" }] });
    expect(decide(outside, bounds, wt, "ask").kind).toBe("reject");
    for (const mode of ["sandbox", "auto"] as const) {
      expect(decide(req({ kind: "switch_mode", title: "Approve Plan" }), bounds, wt, mode).kind).toBe("prompt");
    }
  });

  test("toyon's secrets are refused to every tool, a read included, with a reason that says why", () => {
    for (const kind of ["read", "edit"] as const) {
      const v = decide(req({ kind, name: "Read", locations: [{ path: secret }] }), bounds, wt);
      expect(v.kind).toBe("reject");
      if (v.kind === "reject") expect(v.reason).toContain("credentials");
    }
  });

  test("a read or a command naming a path outside the worktree is not refused; an edit there still is", () => {
    const outside = join(root, "outside", "theme.ts");
    const read = req({ kind: "read", name: "Read", rawInput: { file_path: outside } });
    expect(decide(read, bounds, wt).kind).toBe("allow");
    expect(decide(read, bounds, wt, "ask").kind).toBe("allow");
    expect(decide(req({ kind: "search", title: "Grep", rawInput: { path: outside } }), bounds, wt).kind).toBe("allow");
    const run = req({ kind: "execute", name: "Bash", locations: [{ path: outside }], rawInput: { command: "ls" } });
    expect(decide(run, bounds, wt).kind).toBe("allow");
    expect(decide(run, bounds, wt, "ask").kind).toBe("prompt");
    expect(decide(req({ kind: "edit", name: "Edit", rawInput: { file_path: outside } }), bounds, wt).kind).toBe(
      "reject",
    );
  });

  test("an agent with no OS sandbox has each command put to a person in every mode; its edits are unchanged", () => {
    const run = req({ kind: "execute", title: "bun test", rawInput: { command: "bun test" } });
    for (const mode of ["sandbox", "auto", "ask", "plan"] as const) {
      expect(decide(run, bounds, wt, mode, "none")).toEqual({ kind: "prompt" });
    }
    expect(decide(run, bounds, wt, "sandbox", "claude-settings").kind).toBe("allow");
    expect(decide(run, bounds, wt, "sandbox", "toyon-sandbox").kind).toBe("allow");
    const edit = req({ kind: "edit", title: "Edit", locations: [{ path: join(wt, "src", "a.ts") }] });
    expect(decide(edit, bounds, wt, "sandbox", "none").kind).toBe("allow");
  });

  test("an agent with its own sandbox asks only about a command that would leave it: a card in every mode but auto", () => {
    // Codex's escalation as it arrives: the command and where it runs, no path to hold to the bounds
    const run = req({ kind: "execute", title: "touch ~/x.txt", rawInput: { command: "touch ~/x.txt", cwd: wt } });
    for (const mode of ["sandbox", "ask", "plan"] as const) {
      expect(decide(run, bounds, wt, mode, "adapter-sandbox")).toEqual({ kind: "prompt", escapes: true });
    }
    // nobody reads a side session's card, so there the answer is no
    expect(decideUnattended({ ...run, options: codexOptions }, bounds, wt, "adapter-sandbox")).toEqual({
      outcome: { outcome: "selected", optionId: "cancel" },
    });
    // its edits are the bounds' and the mode's, as any agent's
    const edit = req({ kind: "edit", title: "Edit files", locations: [{ path: join(wt, "src", "a.ts") }] });
    expect(decide(edit, bounds, wt, "sandbox", "adapter-sandbox").kind).toBe("allow");
    expect(decide(edit, bounds, wt, "ask", "adapter-sandbox")).toEqual({ kind: "prompt" });
    const out = req({ kind: "edit", title: "Edit files", locations: [{ path: join(root, "outside", "x") }] });
    expect(decide(out, bounds, wt, "sandbox", "adapter-sandbox").kind).toBe("reject");
    expect(decide(req({ kind: "read", title: "Read file" }), bounds, wt, "sandbox", "adapter-sandbox").kind).toBe(
      "allow",
    );
  });

  test("a request to widen that sandbox is a card as well, once the paths it names pass the bounds", () => {
    const widen = (permissions: unknown, paths: string[] = []) =>
      req({
        kind: "other",
        title: "Additional sandbox permissions",
        rawInput: { permissions, cwd: wt },
        locations: paths.map((path) => ({ path })),
      });
    const network = widen({ network: { enabled: true } });
    for (const mode of ["sandbox", "auto", "ask", "plan"] as const) {
      expect(decide(network, bounds, wt, mode, "adapter-sandbox")).toEqual({ kind: "prompt", escapes: true });
    }
    const inside = join(wt, "src");
    expect(
      decide(widen({ fileSystem: { write: [inside] } }, [inside]), bounds, wt, "sandbox", "adapter-sandbox"),
    ).toEqual({
      kind: "prompt",
      escapes: true,
    });
    const outside = join(root, "outside");
    expect(
      decide(widen({ fileSystem: { write: [outside] } }, [outside]), bounds, wt, "sandbox", "adapter-sandbox").kind,
    ).toBe("reject");
    expect(
      decide(widen({ fileSystem: { read: [secret] } }, [secret]), bounds, wt, "sandbox", "adapter-sandbox").kind,
    ).toBe("reject");
    // a command that asks for more than the sandbox gives carries the profile beside the command
    const run = req({
      kind: "execute",
      title: "curl example.com",
      rawInput: { command: "curl example.com", additionalPermissions: { network: { enabled: true } } },
    });
    expect(decide(run, bounds, wt, "sandbox", "adapter-sandbox")).toEqual({ kind: "prompt", escapes: true });
    // the same input from an agent whose sandbox is not its own is another server's tool
    expect(decide(network, bounds, wt, "sandbox", "claude-settings").kind).toBe("allow");
  });

  test("a command Claude marks to run without its sandbox is a card in every mode but auto", () => {
    // the request as claude-agent-acp sends it: the command as the title, the flag in the input
    const marked = (flag: unknown, command = "touch ~/x.txt") =>
      req({
        kind: "execute",
        name: "Bash",
        title: command,
        rawInput: { command, description: "Create a file", dangerouslyDisableSandbox: flag },
      });
    const run = marked(true);
    for (const mode of ["ask", "plan"] as const) {
      expect(decide(run, bounds, wt, mode)).toEqual({ kind: "prompt", escapes: true });
    }
    // in sandbox the card may be answered by a reviewer in the person's place
    expect(decide(run, bounds, wt, "sandbox")).toEqual({ kind: "prompt", escapes: true, review: true });
    // nobody reads a side session's card, so there the answer is no
    expect(decideUnattended({ ...run, options: claudeOptions }, bounds, wt)).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    // a string the tool may take for the boolean is read as the flag
    expect(decide(marked("true"), bounds, wt, "sandbox")).toEqual({ kind: "prompt", escapes: true, review: true });
    // the flag off is a command the sandbox holds: the mode's to answer, and its card says nothing of the sandbox
    for (const off of [false, undefined, null, "false"]) {
      expect(decide(marked(off), bounds, wt, "sandbox")).toEqual({ kind: "allow" });
      expect(decide(marked(off), bounds, wt, "ask")).toEqual({ kind: "prompt" });
    }
    // the secrets are refused before any card offers them
    const reads = req({
      kind: "execute",
      name: "Bash",
      locations: [{ path: secret }],
      rawInput: { command: "cat token", dangerouslyDisableSandbox: true },
    });
    expect(decide(reads, bounds, wt, "sandbox").kind).toBe("reject");
    // the flag is Claude Code's: an agent inside Toyon's sandbox cannot leave it by saying so
    expect(decide(run, bounds, wt, "sandbox", "toyon-sandbox")).toEqual({ kind: "allow" });
    expect(decide(run, bounds, wt, "sandbox", "none")).toEqual({ kind: "prompt" });
  });

  test("a reviewer may answer only Claude's marked command, in sandbox, when it is one command read once", () => {
    const marked = (input: Record<string, unknown>, kind: "execute" | "other" = "execute") =>
      req({ kind, name: "Bash", title: "bun test", rawInput: { dangerouslyDisableSandbox: true, ...input } });
    const reviewed: Verdict = { kind: "prompt", escapes: true, review: true };
    const card: Verdict = { kind: "prompt", escapes: true };
    expect(decide(marked({ command: "bun test" }), bounds, wt, "sandbox")).toEqual(reviewed);
    // a command left running outlasts the reading of it
    for (const flag of [true, "true"]) {
      expect(decide(marked({ command: "bun dev", run_in_background: flag }), bounds, wt, "sandbox")).toEqual(card);
    }
    expect(decide(marked({ command: "bun test", run_in_background: false }), bounds, wt, "sandbox")).toEqual(reviewed);
    // nothing to read
    for (const command of [undefined, "", "  ", ["bun", "test"]]) {
      expect(decide(marked({ command }), bounds, wt, "sandbox")).toEqual(card);
    }
    // the flag on a tool that is no command
    expect(decide(marked({ command: "bun test" }, "other"), bounds, wt, "sandbox")).toEqual(card);
    // Codex's request can name a folder and a host its command text does not
    const codex = req({ kind: "execute", title: "bun test", rawInput: { command: "bun test", cwd: wt } });
    expect(decide(codex, bounds, wt, "sandbox", "adapter-sandbox")).toEqual(card);
    expect(requestedCommand(marked({ command: "bun test" }))).toBe("bun test");
    expect(requestedCommand(marked({ command: 3 }))).toBeNull();
  });

  test("requestedPaths merges locations and raw input keys without duplicates", () => {
    const r = req({ locations: [{ path: "/a" }], rawInput: { file_path: "/a", path: "/b", paths: ["/c", 1] } });
    expect(requestedPaths(r)).toEqual(["/a", "/b", "/c"]);
  });
});

// `auto` is `sandbox` with one answer changed: the command that leaves the agent's sandbox.
describe("policy.decide, auto", () => {
  const command = "touch ~/x.txt";
  const escalation = req({ kind: "execute", title: command, rawInput: { command, cwd: wt } });
  const marked = req({
    kind: "execute",
    name: "Bash",
    title: command,
    rawInput: { command, dangerouslyDisableSandbox: true },
  });

  test("a command leaving Claude's sandbox or Codex's runs with nobody asked", () => {
    expect(decide(marked, bounds, wt, "auto", "claude-settings")).toEqual({ kind: "allow" });
    expect(decide(escalation, bounds, wt, "auto", "adapter-sandbox")).toEqual({ kind: "allow" });
  });

  test("a request to widen Codex's sandbox is still a card, alone or beside a command", () => {
    const profile = { network: { enabled: true } };
    const widen = req({ kind: "other", title: "Additional sandbox permissions", rawInput: { permissions: profile } });
    const beside = req({ kind: "execute", title: command, rawInput: { command, additionalPermissions: profile } });
    for (const request of [widen, beside]) {
      expect(decide(request, bounds, wt, "auto", "adapter-sandbox")).toEqual({ kind: "prompt", escapes: true });
    }
  });

  test("an agent in Toyon's sandbox, or in none, is answered as in sandbox", () => {
    for (const request of [marked, escalation]) {
      expect(decide(request, bounds, wt, "auto", "toyon-sandbox")).toEqual({ kind: "allow" });
      expect(decide(request, bounds, wt, "auto", "none")).toEqual({ kind: "prompt" });
    }
  });

  test("the bounds hold: a secret an escaping command names, and a file tool's write outside the worktree", () => {
    for (const confinement of ["claude-settings", "adapter-sandbox"] as const) {
      const reads = req({
        kind: "execute",
        name: "Bash",
        locations: [{ path: secret }],
        rawInput: { command: "cat token", dangerouslyDisableSandbox: true },
      });
      expect(decide(reads, bounds, wt, "auto", confinement).kind).toBe("reject");
      const settings = req({ kind: "edit", title: "Edit", locations: [{ path: join(wt, ".claude/settings.json") }] });
      expect(decide(settings, bounds, wt, "auto", confinement).kind).toBe("reject");
      const outside = req({ kind: "edit", title: "Edit", locations: [{ path: join(root, "outside", "x") }] });
      expect(decide(outside, bounds, wt, "auto", confinement).kind).toBe("reject");
      const inside = req({ kind: "edit", title: "Edit", locations: [{ path: join(wt, "src", "a.ts") }] });
      expect(decide(inside, bounds, wt, "auto", confinement)).toEqual({ kind: "allow" });
    }
  });

  test("a plan is a card, and a side session is refused whatever the chat's mode", () => {
    expect(decide(req({ kind: "switch_mode", title: "Approve Plan" }), bounds, wt, "auto")).toEqual({ kind: "prompt" });
    // a side session takes no mode: it is decided as `plan`, so the escape is a no
    expect(decideUnattended({ ...marked, options: claudeOptions }, bounds, wt, "claude-settings")).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(decideUnattended({ ...escalation, options: codexOptions }, bounds, wt, "adapter-sandbox")).toEqual({
      outcome: { outcome: "selected", optionId: "cancel" },
    });
  });
});

describe("policy.decide, Toyon's own tool", () => {
  test("a pathless call to the handoff tool is allowed in every mode: its card is the gate", () => {
    const call = req({ kind: "other", name: "mcp__toyon__handoff", rawInput: { pieces: [] } });
    for (const mode of ["sandbox", "auto", "ask", "plan"] as const) {
      expect(decide(call, bounds, wt, mode).kind).toBe("allow");
      expect(decide(call, bounds, wt, mode, "none").kind).toBe("allow");
      expect(decide(call, bounds, wt, mode, "adapter-sandbox").kind).toBe("allow");
    }
  });

  test("a press is a card in ask mode and allowed in the others, where the tool itself decides", () => {
    const call = req({ kind: "other", name: "mcp__toyon__press", rawInput: { do: "click", on: "#save" } });
    expect(decide(call, bounds, wt, "ask").kind).toBe("prompt");
    expect(decide(call, bounds, wt, "ask", "adapter-sandbox").kind).toBe("prompt");
    // plan mode's refusal is the tool's own, in words the agent reads; a card would offer a yes
    for (const mode of ["sandbox", "auto", "plan"] as const) expect(decide(call, bounds, wt, mode).kind).toBe("allow");
    // the picture beside it reads and does nothing: never a card
    const look = req({ kind: "other", name: "mcp__toyon__screenshot", rawInput: {} });
    expect(decide(look, bounds, wt, "ask").kind).toBe("allow");
  });

  test("the tool is known under every spelling an adapter gives it", () => {
    const input = { pieces: [] };
    expect(decide(req({ kind: "other", name: "toyon/handoff", rawInput: input }), bounds, wt).kind).toBe("allow");
    // the bare name with the server in the meta, as some adapters spell it
    const meta = req({
      kind: "other",
      name: "handoff",
      rawInput: input,
      _meta: { claudeCode: { toolName: "mcp__toyon__handoff" } },
    });
    expect(decide(meta, bounds, wt).kind).toBe("allow");
  });

  test("another server's tool with a `path` is still held to the bounds", () => {
    const call = req({ kind: "other", name: "mcp__other__split", rawInput: { path: "/" } });
    expect(decide(call, bounds, wt).kind).toBe("reject");
  });
});

describe("policy.pickOption", () => {
  test("allow picks allow_once, never allow_always", () => {
    expect(pickOption(claudeOptions, { kind: "allow" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow-once" },
    });
    expect(pickOption(codexOptions, { kind: "allow" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
  });

  test("reject prefers a reject that is not a cancel, falls back to cancel, then to cancelled", () => {
    const reject = { kind: "reject" as const, tool: "t", path: "p", reason: "r" };
    expect(pickOption(claudeOptions, reject)).toEqual({ outcome: { outcome: "selected", optionId: "reject" } });
    expect(pickOption(codexOptions, reject)).toEqual({ outcome: { outcome: "selected", optionId: "cancel" } });
    expect(pickOption([claudeOptions[0]!], reject)).toEqual({ outcome: { outcome: "cancelled" } });
  });
});
