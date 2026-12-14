import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { UserError } from "../core/errors.ts";
import {
  AgentRegistry,
  type AgentSpec,
  BUILTIN_AGENTS,
  explainInstallError,
  type Installer,
  installErrorLine,
  managedSpecs,
  mirrorWithout,
  parseAgentsFile,
} from "./registry.ts";
import type { Prepared } from "./sandbox.ts";

/** a company mirror that does not carry the adapter, the scope's slash encoded as bun prints it */
const MIRROR_404 =
  "GET https://artifacts.example.dev/artifactory/api/npm/npm-packages/@agentclientprotocol%2fclaude-agent-acp - 404";
const AGE_BLOCKED =
  'No version matching "0.117.1" found for specifier "@agentclientprotocol/claude-agent-acp" (blocked by minimum-release-age: 691200 seconds)';
const AGE_HELD = `${AGE_BLOCKED}. bun's minimumReleaseAge rule in ~/.bunfig.toml holds this version back: wait it out, or install anyway to set the rule aside for this download`;

const prepared: Prepared = {
  bounds: { root: "/w", allowWrite: ["/w"], denyWrite: [], denyRead: [], gitDir: null },
  env: { FROM_SETUP: "1" },
};

/** an installer that "downloads" by writing the package's bin into place; a rejected pkg fails */
function fakeInstaller(fail = new Set<string>()): { installer: Installer; calls: string[] } {
  const calls: string[] = [];
  const installer: Installer = async (dir, pkg, version) => {
    calls.push(`${pkg}@${version}`);
    if (fail.has(pkg)) return { ok: false, err: "registry unreachable" };
    const pkgDir = join(dir, "node_modules", pkg);
    // a native build: the binary at its bin path, no JS entry
    if (pkg.startsWith("opencode-")) {
      mkdirSync(join(pkgDir, "bin"), { recursive: true });
      writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ version }));
      writeFileSync(join(pkgDir, "bin", "opencode"), "");
      return { ok: true, err: "" };
    }
    mkdirSync(join(pkgDir, "dist"), { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({ version, bin: { [pkg.split("/")[1]!]: "dist/index.js" } }),
    );
    writeFileSync(join(pkgDir, "dist", "index.js"), "");
    return { ok: true, err: "" };
  };
  return { installer, calls };
}

describe("claude's terminal login", () => {
  test("replaces a method of the adapter version it was read from", () => {
    const claude = BUILTIN_AGENTS.find((a) => a.id === "claude")!;
    // claude-agent-acp names its no-browser login `claude-login` and takes `--cli auth login`: a new
    // adapter version is checked for both before this pin moves
    expect(claude.run).toMatchObject({ pkg: "@agentclientprotocol/claude-agent-acp", version: "0.117.1" });
    // `plan` marks it as the consumer sign-in a managed policy can withhold
    expect(claude.terminalLogins).toEqual({
      "claude-login": { args: ["--cli", "auth", "login", "--claudeai"], env: { NO_BROWSER: "1" }, plan: true },
    });
  });
});

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "toyon-registry-"));
  dirs.push(dir);
  return dir;
}

describe("agent registry", () => {
  test("builtins start uninstalled; boot fetches the agent new work starts on and no other", async () => {
    const { installer, calls } = fakeInstaller();
    const reg = new AgentRegistry(BUILTIN_AGENTS, tmp(), installer);
    const changes: string[][] = [];
    reg.onChange = () =>
      changes.push(reg.infos().map((i) => `${i.id}:${i.installing ? "installing" : i.available ? "ok" : i.reason}`));
    expect(reg.infos().map((i) => [i.id, i.available, i.reason])).toEqual([
      ["claude", false, "not installed"],
      ["codex", false, "not installed"],
      ["opencode", false, "not installed"],
    ]);
    expect(() => reg.require("claude")).toThrow(/not ready/);
    await reg.installMissing();
    // each is hundreds of megabytes, and the first message waits on whatever boot downloads
    expect(calls).toEqual(["@agentclientprotocol/claude-agent-acp@0.117.1"]);
    expect(changes[0]).toEqual(["claude:installing", "codex:not installed", "opencode:not installed"]);
    expect(changes.at(-1)).toEqual(["claude:ok", "codex:not installed", "opencode:not installed"]);
    expect(reg.infos()[1]).toMatchObject({ id: "codex", install: "missing" });
    const l = reg.launch(reg.require("claude"), prepared);
    expect(l.command).toBe(process.execPath);
    expect(l.env).toEqual({ FROM_SETUP: "1" });
    expect(l.args[0]).toMatch(/claude-agent-acp\/dist\/index\.js$/);
    expect(JSON.parse(readFileSync(join(l.args[0]!, "../../package.json"), "utf8")).version).toBe("0.117.1");
    // already at the pinned version: nothing to do
    await reg.installMissing();
    expect(calls).toHaveLength(1);
  });

  test("boot fetches whichever agent was chosen, on demand or not, and leaves the default it replaced", async () => {
    const codex = fakeInstaller();
    await new AgentRegistry(BUILTIN_AGENTS, tmp(), codex.installer).installMissing("codex");
    expect(codex.calls).toEqual(["@agentclientprotocol/codex-acp@2.15.0"]);
    const open = fakeInstaller();
    const host = { platform: "linux" as const, arch: "x64", musl: false, avx2: true };
    await new AgentRegistry(BUILTIN_AGENTS, tmp(), open.installer, host).installMissing("opencode");
    expect(open.calls).toEqual(["opencode-linux-x64@1.19.6"]);
  });

  test("an adapter someone picked earlier is brought to its pin at boot, though it is not the default", async () => {
    const dir = tmp();
    const old = BUILTIN_AGENTS.map((a) => (a.id === "codex" ? { ...a, run: { ...a.run, version: "2.0.0" } } : a));
    const first = new AgentRegistry(old as AgentSpec[], dir, fakeInstaller().installer);
    await first.install("codex");
    const { installer, calls } = fakeInstaller();
    const reg = new AgentRegistry(BUILTIN_AGENTS, dir, installer);
    await reg.installMissing();
    expect(calls).toEqual(["@agentclientprotocol/claude-agent-acp@0.117.1", "@agentclientprotocol/codex-acp@2.15.0"]);
  });

  test("an agent that is not on disk may be chosen, and one nothing here can make run may not", async () => {
    const { installer } = fakeInstaller();
    const reg = new AgentRegistry(BUILTIN_AGENTS, tmp(), installer);
    // only the default is fetched at boot, so choosing is how any other agent gets asked for
    expect(() => reg.require("codex")).toThrow("Codex is not ready: not installed");
    expect(reg.choosable("codex").id).toBe("codex");
    const fetching = reg.install("codex");
    expect(reg.infos()[1]).toMatchObject({ id: "codex", installing: true });
    expect(reg.choosable("codex").id).toBe("codex");
    await fetching;
    expect(reg.choosable("codex").id).toBe("codex");
    expect(() => reg.choosable("nope")).toThrow('unknown agent "nope"');
    const boxed = new AgentRegistry(BUILTIN_AGENTS, tmp(), installer, undefined, {
      problem: () => "its sandbox needs bubblewrap",
    });
    expect(() => boxed.choosable("codex")).toThrow("Codex is not ready: its sandbox needs bubblewrap");
    const noBuild = { platform: "freebsd" as NodeJS.Platform, arch: "x64", musl: false, avx2: true };
    expect(() => new AgentRegistry(BUILTIN_AGENTS, tmp(), installer, noBuild as never).choosable("opencode")).toThrow(
      /no build for/,
    );
  });

  test("a builtin says whose agent it is and what its download takes; an agent of the person's own says neither", () => {
    const mine = parseAgentsFile(JSON.stringify({ echo: { name: "Echo", command: "echo" } }), BUILTIN_AGENTS);
    const infos = new AgentRegistry(mine, tmp(), fakeInstaller().installer).infos();
    expect(infos.find((i) => i.id === "claude")).toMatchObject({
      about: "Anthropic's coding agent. Runs on your Claude account.",
      approxMb: 380,
    });
    expect(infos.find((i) => i.id === "codex")?.about).toBe("OpenAI's coding agent. Runs on your ChatGPT account.");
    expect(infos.find((i) => i.id === "opencode")?.about).toBe(
      "An open source coding agent. Runs on the provider you sign in to.",
    );
    const echo = infos.find((i) => i.id === "echo")!;
    expect(echo).not.toHaveProperty("about");
    expect(echo).not.toHaveProperty("approxMb");
  });

  test("OpenCode waits to be asked for, then installs as this machine's native build and runs as that binary", async () => {
    const { installer, calls } = fakeInstaller();
    const host = { platform: "linux" as const, arch: "x64", musl: true, avx2: false };
    const reg = new AgentRegistry(BUILTIN_AGENTS, tmp(), installer, host);
    await reg.installMissing();
    expect(calls.some((c) => c.startsWith("opencode"))).toBe(false);
    expect(reg.infos().find((i) => i.id === "opencode")).toMatchObject({
      available: false,
      reason: "not installed",
      onDemand: true,
      sandboxed: true,
    });
    await reg.install("opencode");
    expect(calls.at(-1)).toBe("opencode-linux-x64-baseline-musl@1.19.6");
    const spec = reg.require("opencode");
    expect(reg.command(spec)).toEqual({
      command: expect.stringMatching(/opencode-linux-x64-baseline-musl\/bin\/opencode$/),
      args: ["acp"],
    });
    // already at the pinned version: asking again installs nothing
    await reg.install("opencode");
    expect(calls.filter((c) => c.startsWith("opencode"))).toHaveLength(1);
  });

  test("a native agent with no build for this machine says so instead of offering an install", () => {
    const reg = new AgentRegistry(BUILTIN_AGENTS, tmp(), fakeInstaller().installer, {
      platform: "freebsd",
      arch: "x64",
      musl: false,
      avx2: true,
    });
    expect(reg.infos().find((i) => i.id === "opencode")?.reason).toBe("no build for freebsd x64");
  });

  test("a failed install is remembered as the reason and can be retried; concurrent installs share one run", async () => {
    const fail = new Set(["@agentclientprotocol/codex-acp"]);
    const { installer, calls } = fakeInstaller(fail);
    const reg = new AgentRegistry(BUILTIN_AGENTS, tmp(), installer);
    await Promise.all([reg.install("codex"), reg.install("codex")]);
    expect(calls).toHaveLength(1);
    expect(reg.infos()[1]).toMatchObject({
      id: "codex",
      available: false,
      reason: "install failed: registry unreachable",
      install: { failed: "registry unreachable" },
    });
    // one never tried is missing, and offers the first fetch rather than another
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: false, install: "missing" });
    fail.clear();
    await reg.install("codex");
    expect(reg.infos()[1]).toMatchObject({ id: "codex", available: true });
    expect(reg.infos()[1]).not.toHaveProperty("install");
  });

  test("a failed upgrade keeps the older adapter launchable, and adapters() says which version runs and why", async () => {
    const dir = tmp();
    const old = BUILTIN_AGENTS.map((a) => (a.id === "claude" ? { ...a, run: { ...a.run, version: "0.75.1" } } : a));
    await new AgentRegistry(old as AgentSpec[], dir, fakeInstaller().installer).installMissing();
    const reg = new AgentRegistry(
      BUILTIN_AGENTS,
      dir,
      fakeInstaller(new Set(["@agentclientprotocol/claude-agent-acp"])).installer,
    );
    await reg.installMissing();
    // the agent still runs, and the fetch it is owed is offered beside it with both versions
    expect(reg.infos()[0]).toMatchObject({
      id: "claude",
      available: true,
      install: { failed: "registry unreachable", behind: { runs: "0.75.1", pinned: "0.117.1" } },
    });
    expect(reg.infos()[0]).not.toHaveProperty("reason");
    // nobody asked for Codex or OpenCode, so neither is listed: not being installed is how they rest
    expect(reg.adapters()).toEqual([
      { id: "claude", installed: "0.75.1", pinned: "0.117.1", error: "install failed: registry unreachable" },
    ]);
    // one that was asked for is, and so is the default before boot has reached it
    await reg.install("codex");
    expect(reg.adapters()[1]).toEqual({ id: "codex", installed: "2.15.0", pinned: "2.15.0" });
    const fresh = new AgentRegistry(BUILTIN_AGENTS, tmp(), fakeInstaller().installer);
    expect(fresh.adapters("codex")).toEqual([{ id: "codex", installed: null, pinned: "2.15.0" }]);
  });

  test("an upgrade the machine's release age holds offers install anyway beside the older adapter, and the press lands it", async () => {
    const dir = tmp();
    const { installer } = fakeInstaller();
    const old = BUILTIN_AGENTS.map((a) => (a.id === "claude" ? { ...a, run: { ...a.run, version: "0.75.1" } } : a));
    await new AgentRegistry(old as AgentSpec[], dir, installer).installMissing();
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const held: Installer = async (d, pkg, version, opts) => {
      if (pkg !== "@agentclientprotocol/claude-agent-acp") return installer(d, pkg, version, opts);
      if (!opts?.pastAge) return { ok: false, err: AGE_BLOCKED };
      await gate;
      return installer(d, pkg, version, opts);
    };
    const reg = new AgentRegistry(BUILTIN_AGENTS, dir, held);
    await reg.installMissing();
    expect(reg.infos()[0]).toMatchObject({
      id: "claude",
      available: true,
      install: { failed: AGE_HELD, held: true, behind: { runs: "0.75.1", pinned: "0.117.1" } },
    });
    expect(reg.require("claude").id).toBe("claude");
    // the press is under way: the older adapter still answers, and the offer is not made twice
    const pressed = reg.install("claude", { anyway: true });
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: true, installing: true });
    expect(reg.infos()[0]).not.toHaveProperty("install");
    release();
    await pressed;
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: true });
    expect(reg.infos()[0]).not.toHaveProperty("install");
    expect(reg.adapters()[0]).toEqual({ id: "claude", installed: "0.117.1", pinned: "0.117.1" });
  });

  test("unknown ids and uninstalled custom commands are UserErrors with a reason", () => {
    const reg = new AgentRegistry(
      [
        ...BUILTIN_AGENTS,
        {
          id: "ghost",
          name: "Ghost",
          builtin: false,
          run: { kind: "command", command: "definitely-not-a-binary-xyz" },
          confinement: "none",
          systemPrompt: "prompt-prefix",
          loginHint: "",
        },
      ],
      tmp(),
    );
    expect(() => reg.require("nope")).toThrow(UserError);
    expect(() => reg.require("ghost")).toThrow(/not found on PATH/);
    const ghost = reg.infos().find((i) => i.id === "ghost")!;
    expect(ghost).toMatchObject({ available: false, sandboxed: false });
  });

  test("custom agents: valid entries are kept, invalid ones skipped, builtins can be shadowed", () => {
    const specs = parseAgentsFile(
      JSON.stringify({
        gemini: {
          name: "Gemini CLI",
          command: "gemini",
          args: ["--experimental-acp"],
          env: { A: "1" },
          meta: { gemini: { tools: [] } },
          quickModel: "gemini-flash",
        },
        "Bad Id": { command: "x" },
        nocmd: { name: "no command" },
        badargs: { command: "x", args: "nope" },
        badmeta: { command: "x", meta: ["nope"] },
        badconf: { command: "x", confinement: "claude-settings" },
        unknownconf: { command: "x", confinement: "jail" },
        boxed: { command: "x", confinement: "toyon-sandbox" },
        claude: { command: "my-claude-acp", confinement: "adapter-sandbox", mode: "agent" },
      }),
      BUILTIN_AGENTS,
    );
    // a shadow takes the builtin's place, so the order the rail lists agents in does not move
    expect(specs.map((s) => s.id)).toEqual(["claude", "codex", "opencode", "gemini", "boxed"]);
    expect(specs[0]).toMatchObject({ builtin: false, confinement: "adapter-sandbox", mode: "agent" });
    expect(specs[3]).toMatchObject({
      name: "Gemini CLI",
      run: { kind: "command", command: "gemini", args: ["--experimental-acp"] },
      env: { A: "1" },
      meta: { gemini: { tools: [] } },
      confinement: "none",
      systemPrompt: "prompt-prefix",
      quickModel: "gemini-flash",
    });
    expect(specs[4]).toMatchObject({ confinement: "toyon-sandbox" });
    const reg = new AgentRegistry(specs, tmp());
    expect(reg.get("claude")?.builtin).toBe(false);
    expect(parseAgentsFile("not json", BUILTIN_AGENTS)).toEqual(BUILTIN_AGENTS);
    expect(parseAgentsFile("[]", BUILTIN_AGENTS)).toEqual(BUILTIN_AGENTS);
  });

  test("an entry under a builtin's id with no command tunes it: env over its own, meta on its sessions", () => {
    const specs = parseAgentsFile(
      JSON.stringify({
        claude: {
          env: { CLAUDE_CONFIG_DIR: "/home/me/.claude-work" },
          meta: { claudeCode: { options: { plugins: [{ type: "local", path: "/home/me/mods/sprint" }] } } },
        },
        codex: { env: { OPENAI_BASE_URL: "http://proxy" } },
        opencode: { meta: "nope" },
        gemini: { env: { A: "1" } },
      }),
      BUILTIN_AGENTS,
    );
    expect(specs.map((s) => s.id)).toEqual(["claude", "codex", "opencode"]);
    const claude = specs[0]!;
    expect(claude.builtin).toBe(true);
    expect(claude.run).toEqual(BUILTIN_AGENTS[0]!.run);
    expect(claude.env).toEqual({ ...BUILTIN_AGENTS[0]!.env, CLAUDE_CONFIG_DIR: "/home/me/.claude-work" });
    expect(claude.meta).toEqual({
      claudeCode: { options: { plugins: [{ type: "local", path: "/home/me/mods/sprint" }] } },
    });
    expect(claude.sideMeta).toEqual(BUILTIN_AGENTS[0]!.sideMeta);
    // the builtin's own env stays under the tuning
    expect(specs[1]!.env).toEqual({ ...BUILTIN_AGENTS[1]!.env, OPENAI_BASE_URL: "http://proxy" });
    expect(specs[2]).toBe(BUILTIN_AGENTS[2]);
    // the builtins themselves are left as they were
    expect(BUILTIN_AGENTS[0]!.meta).toBeUndefined();
    expect(BUILTIN_AGENTS[1]!.env).not.toHaveProperty("OPENAI_BASE_URL");
  });

  test("the managed policy: an allowlist drops a builtin, and custom agents off drops the file's entries, a shadowing one included", () => {
    const all = parseAgentsFile(
      JSON.stringify({ gemini: { command: "gemini" }, claude: { command: "my-claude" } }),
      BUILTIN_AGENTS,
    );
    const ids = (specs: AgentSpec[]) => specs.map((s) => s.id);
    expect(ids(managedSpecs(all, { agents: null, customAgents: true }))).toEqual(ids(all));
    expect(ids(managedSpecs(all, { agents: ["claude", "codex"], customAgents: true }))).toEqual(["claude", "codex"]);
    // an id nothing answers to is ignored rather than refused
    expect(ids(managedSpecs(all, { agents: ["codex", "nope"], customAgents: true }))).toEqual(["codex"]);
    const builtinsOnly = managedSpecs(all, { agents: null, customAgents: false });
    expect(builtinsOnly.every((s) => s.builtin)).toBe(true);
    expect(ids(builtinsOnly)).not.toContain("gemini");
    // the default follows what is left: the persisted choice while it exists, else claude, else the first
    const reg = new AgentRegistry(managedSpecs(all, { agents: ["codex", "opencode"], customAgents: false }), tmp());
    expect(reg.defaultId("codex")).toBe("codex");
    expect(reg.defaultId("claude")).toBe("codex");
    expect(reg.defaultId(undefined)).toBe("codex");
    // custom agents off: the file is never read, so the builtin stands where its shadow would have
    expect(
      new AgentRegistry(managedSpecs(BUILTIN_AGENTS, { agents: null, customAgents: false }), tmp()).defaultId("gemini"),
    ).toBe("claude");
  });

  test("the default does not move with install state: a failed claude is still the default, and the composer says why", async () => {
    const reg = new AgentRegistry(
      BUILTIN_AGENTS,
      tmp(),
      fakeInstaller(new Set(["@agentclientprotocol/claude-agent-acp"])).installer,
    );
    await reg.installMissing();
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: false });
    expect(reg.defaultId(undefined)).toBe("claude");
  });

  test("an install that throws is a recorded failure, and the retry loop reaches the agents after it", async () => {
    let now = 1_000_000;
    const { installer, calls } = fakeInstaller(new Set(["@agentclientprotocol/codex-acp"]));
    const throwing: Installer = (dir, pkg, version) => {
      if (pkg.includes("claude")) throw new Error("EACCES: permission denied");
      return installer(dir, pkg, version);
    };
    const reg = new AgentRegistry(BUILTIN_AGENTS, tmp(), throwing, undefined, undefined, () => now);
    await reg.installMissing();
    await reg.install("codex");
    expect(reg.infos()[0]).toMatchObject({
      id: "claude",
      reason: "install failed: EACCES: permission denied",
      install: { failed: "EACCES: permission denied" },
    });
    now += 31_000;
    await reg.retryFailed();
    // claude threw again, and codex was still tried after it
    expect(calls.filter((c) => c.includes("codex"))).toHaveLength(2);
  });

  test("a sandbox that cannot start is the reason, on disk or not, and no fetch is offered for it", async () => {
    const reg = new AgentRegistry(BUILTIN_AGENTS, tmp(), fakeInstaller().installer, undefined, {
      problem: () => "its sandbox needs bubblewrap",
    });
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: false, reason: "its sandbox needs bubblewrap" });
    expect(reg.infos()[0]).not.toHaveProperty("install");
    await reg.installMissing();
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: false, reason: "its sandbox needs bubblewrap" });
  });

  test("a shell arriving retries a failed install once the failure is old enough, and only the failed ones", async () => {
    let now = 1_000_000;
    const fail = new Set(["@agentclientprotocol/claude-agent-acp"]);
    const { installer, calls } = fakeInstaller(fail);
    const reg = new AgentRegistry(BUILTIN_AGENTS, tmp(), installer, undefined, undefined, () => now);
    await reg.installMissing();
    await reg.install("codex");
    expect(calls).toEqual(["@agentclientprotocol/claude-agent-acp@0.117.1", "@agentclientprotocol/codex-acp@2.15.0"]);
    // a tab reloaded right after: too soon to download again
    await reg.retryFailed();
    expect(calls).toHaveLength(2);
    now += 31_000;
    await reg.retryFailed();
    expect(calls).toEqual([...calls.slice(0, 2), "@agentclientprotocol/claude-agent-acp@0.117.1"]);
    // failed again, so the window starts over, and doubles: a failure that will not change is
    // not downloaded on every reconnect
    await reg.retryFailed();
    expect(calls).toHaveLength(3);
    // the install button is not an automatic try: pressing it while still offline does not push
    // the next one out
    await reg.install("claude");
    await reg.install("claude");
    expect(calls).toHaveLength(5);
    fail.clear();
    now += 31_000;
    await reg.retryFailed();
    expect(calls).toHaveLength(5);
    now += 30_000;
    await reg.retryFailed();
    expect(calls).toHaveLength(6);
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: true });
    // landed: nothing left to try
    now += 31_000;
    await reg.retryFailed();
    expect(calls).toHaveLength(6);
  });

  test("a retry waits while a download is already running, so two installs never share the line", async () => {
    let now = 1_000_000;
    const { installer, calls } = fakeInstaller(new Set(["@agentclientprotocol/claude-agent-acp"]));
    let release: () => void = () => {};
    const slow: Installer = async (dir, pkg, version) => {
      // codex downloads until the test lets it finish
      if (pkg.includes("codex")) await new Promise<void>((r) => (release = r));
      return installer(dir, pkg, version);
    };
    const reg = new AgentRegistry(BUILTIN_AGENTS, tmp(), slow, undefined, undefined, () => now);
    const boot = reg.installMissing().then(() => reg.install("codex"));
    await Bun.sleep(0);
    // claude failed; codex, picked since, is mid-download
    expect(calls).toHaveLength(1);
    expect(reg.infos()[1]).toMatchObject({ id: "codex", installing: true });
    now += 31_000;
    await reg.retryFailed();
    expect(calls).toHaveLength(1);
    release();
    await boot;
    expect(calls).toHaveLength(2);
    await reg.retryFailed();
    expect(calls).toHaveLength(3);
  });

  test("an adapter that landed by another route clears the failure remembered for it", async () => {
    const dir = tmp();
    const fail = new Set(["@agentclientprotocol/claude-agent-acp"]);
    const { installer } = fakeInstaller(fail);
    const reg = new AgentRegistry(BUILTIN_AGENTS, dir, installer);
    await reg.installMissing();
    expect(reg.adapters()[0]).toMatchObject({ id: "claude", error: "install failed: registry unreachable" });
    // the files arrive without this registry's install having put them there
    fail.clear();
    await installer(join(dir, "claude"), "@agentclientprotocol/claude-agent-acp", "0.117.1");
    await reg.install("claude");
    expect(reg.adapters()[0]).toEqual({ id: "claude", installed: "0.117.1", pinned: "0.117.1" });
  });

  test("a directory another Toyon resolved for a different package is fetched again, never run as it stands", async () => {
    const dir = tmp();
    const PINNED = "@agentclientprotocol/claude-agent-acp";
    const OTHER = "@toyon-dev/claude-agent-acp";
    const manifest = () => JSON.parse(readFileSync(join(dir, "claude", "package.json"), "utf8")).dependencies;
    // a Toyon that pins another build of the adapter: same agent id, another package
    const other = () =>
      new AgentRegistry(
        BUILTIN_AGENTS.map((a) =>
          a.id === "claude" ? { ...a, run: { ...a.run, pkg: OTHER, version: "0.114.0-toyon.1" } } : a,
        ) as AgentSpec[],
        dir,
        fakeInstaller().installer,
      ).install("claude");
    await new AgentRegistry(BUILTIN_AGENTS, dir, fakeInstaller().installer).install("claude");
    await other();
    // the pinned package's folder is still there at the pinned version, over the other's dependencies
    expect(existsSync(join(dir, "claude", "node_modules", PINNED, "dist", "index.js"))).toBe(true);
    expect(manifest()).toEqual({ [OTHER]: "0.114.0-toyon.1" });

    const { installer, calls } = fakeInstaller();
    const reg = new AgentRegistry(BUILTIN_AGENTS, dir, installer);
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: false, reason: "not installed" });
    expect(() => reg.require("claude")).toThrow(/not ready/);
    await reg.install("claude");
    expect(calls).toEqual([`${PINNED}@0.117.1`]);
    expect(manifest()).toEqual({ [PINNED]: "0.117.1" });
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: true });

    // a fetch that fails leaves the directory saying whose tree it holds, so the next daemon
    // does not launch the pinned package over it either
    await other();
    const offline = () => new AgentRegistry(BUILTIN_AGENTS, dir, fakeInstaller(new Set([PINNED])).installer);
    const failed = offline();
    await failed.install("claude");
    expect(failed.infos()[0]).toMatchObject({ available: false, reason: "install failed: registry unreachable" });
    expect(manifest()).toEqual({ [OTHER]: "0.114.0-toyon.1" });
    expect(offline().infos()[0]).toMatchObject({ available: false, reason: "not installed" });
  });

  describe("borrowing another daemon's adapters", () => {
    const CLAUDE = "@agentclientprotocol/claude-agent-acp";
    const PIN = "0.117.1";
    const withPin = (version: string) =>
      BUILTIN_AGENTS.map((a) => (a.id === "claude" ? { ...a, run: { ...a.run, version } } : a)) as AgentSpec[];
    const borrowing = (dir: string, from: string, installer: Installer, specs = BUILTIN_AGENTS) =>
      new AgentRegistry(specs, dir, installer, undefined, undefined, undefined, from);
    /** the other daemon's dir with claude at `version`: put there by its own fetch, not the one under test */
    const seeded = async (version: string) => {
      const from = tmp();
      await fakeInstaller().installer(join(from, "claude"), CLAUDE, version);
      return from;
    };

    test("an adapter at the pinned version in the other dir is linked, not fetched, and runs from there", async () => {
      const from = await seeded(PIN);
      const dir = tmp();
      const { installer, calls } = fakeInstaller();
      const reg = borrowing(dir, from, installer);
      await reg.installMissing();
      // codex was not there to borrow and nobody picked it, so nothing was fetched
      expect(calls).toEqual([]);
      expect(lstatSync(join(dir, "claude")).isSymbolicLink()).toBe(true);
      expect(existsSync(join(dir, "codex"))).toBe(false);
      expect(reg.adapters()[0]).toEqual({ id: "claude", installed: PIN, pinned: PIN });
      expect(realpathSync(reg.launch(reg.require("claude"), prepared).args[0]!)).toBe(
        realpathSync(join(from, "claude", "node_modules", CLAUDE, "dist", "index.js")),
      );
    });

    test("an adapter nobody picked is still linked at boot when the other dir has it: a link costs nothing", async () => {
      const from = await seeded(PIN);
      await fakeInstaller().installer(join(from, "codex"), "@agentclientprotocol/codex-acp", "2.15.0");
      const dir = tmp();
      const { installer, calls } = fakeInstaller();
      const reg = borrowing(dir, from, installer);
      await reg.installMissing();
      expect(calls).toEqual([]);
      expect(lstatSync(join(dir, "codex")).isSymbolicLink()).toBe(true);
      expect(reg.infos()[1]).toMatchObject({ id: "codex", available: true });
    });

    test("a copy at another version, or one short of its bin, is left alone and the adapter is fetched", async () => {
      const { installer, calls } = fakeInstaller();
      const older = await seeded("0.75.1");
      await borrowing(tmp(), older, installer).install("claude");
      expect(calls).toEqual([`${CLAUDE}@${PIN}`]);
      const broken = await seeded(PIN);
      rmSync(join(broken, "claude", "node_modules", CLAUDE, "dist"), { recursive: true });
      await borrowing(tmp(), broken, installer).install("claude");
      expect(calls).toEqual([`${CLAUDE}@${PIN}`, `${CLAUDE}@${PIN}`]);
    });

    test("a link takes the place of an older fetch of its own", async () => {
      const from = await seeded(PIN);
      const dir = tmp();
      const { installer } = fakeInstaller();
      await new AgentRegistry(withPin("0.75.1"), dir, installer).install("claude");
      expect(lstatSync(join(dir, "claude")).isDirectory()).toBe(true);
      const reg = borrowing(dir, from, installer);
      await reg.install("claude");
      expect(lstatSync(join(dir, "claude")).isSymbolicLink()).toBe(true);
      expect(reg.adapters()[0]).toEqual({ id: "claude", installed: PIN, pinned: PIN });
    });

    test("a pin moved after a borrow fetches into this dir's own folder and leaves the other dir as it was", async () => {
      const from = await seeded("0.75.1");
      const dir = tmp();
      const { installer, calls } = fakeInstaller();
      await borrowing(dir, from, installer, withPin("0.75.1")).install("claude");
      expect(lstatSync(join(dir, "claude")).isSymbolicLink()).toBe(true);
      expect(calls).toEqual([]);
      const reg = borrowing(dir, from, installer);
      await reg.install("claude");
      expect(calls).toEqual([`${CLAUDE}@${PIN}`]);
      expect(lstatSync(join(dir, "claude")).isDirectory()).toBe(true);
      expect(reg.adapters()[0]).toEqual({ id: "claude", installed: PIN, pinned: PIN });
      // the other daemon's copy: still its version, and never given this install's manifest
      expect(
        JSON.parse(readFileSync(join(from, "claude", "node_modules", CLAUDE, "package.json"), "utf8")).version,
      ).toBe("0.75.1");
      expect(existsSync(join(from, "claude", "package.json"))).toBe(false);
    });
  });

  test("bun's output becomes its first error line; the explanation adds the way out for a certificate it will not trust, and holds a version its release age refuses", () => {
    expect(
      installErrorLine(
        "Resolving dependencies\nResolved, downloaded and extracted [1]\nerror: GET https://registry.npmjs.org/x - 404\nerror: x@1.0.0 failed to resolve\n",
      ),
    ).toBe("GET https://registry.npmjs.org/x - 404");
    expect(installErrorLine("something odd\n")).toBe("something odd");
    expect(installErrorLine("")).toBe("no output");
    expect(explainInstallError("UNKNOWN_CERTIFICATE_VERIFICATION_ERROR downloading package manifest x")).toEqual({
      text: "UNKNOWN_CERTIFICATE_VERIFICATION_ERROR downloading package manifest x. A certificate bun does not trust, usually a proxy's: set NODE_EXTRA_CA_CERTS to its file and restart Toyon",
    });
    // an expired or mismatched certificate is the registry's, and no CA file would help
    expect(explainInstallError("CERT_HAS_EXPIRED downloading package manifest x")).toEqual({
      text: "CERT_HAS_EXPIRED downloading package manifest x",
    });
    expect(explainInstallError(AGE_BLOCKED)).toEqual({ text: AGE_HELD, held: true });
    // a 404 from a company mirror, the scope's slash encoded; npm's own 404 is not one
    expect(mirrorWithout(MIRROR_404)).toBe("artifacts.example.dev");
    expect(mirrorWithout("GET https://registry.npmjs.org/@agentclientprotocol%2fclaude-agent-acp - 404")).toBeNull();
    expect(mirrorWithout("ConnectionRefused downloading package manifest x")).toBeNull();
  });

  test("a registry that does not carry the adapter is retried through the public one, with an .npmrc in the install directory and nothing of the person's touched", async () => {
    const dir = tmp();
    const { installer, calls } = fakeInstaller();
    const mirrored: Installer = (d, pkg, version, opts) => {
      if (!existsSync(join(d, ".npmrc"))) return Promise.resolve({ ok: false, err: MIRROR_404 });
      return installer(d, pkg, version, opts);
    };
    const reg = new AgentRegistry(BUILTIN_AGENTS, dir, mirrored);
    await reg.install("claude");
    expect(calls).toEqual(["@agentclientprotocol/claude-agent-acp@0.117.1"]);
    expect(readFileSync(join(dir, "claude", ".npmrc"), "utf8")).toBe(
      "registry=https://registry.npmjs.org/\n@agentclientprotocol:registry=https://registry.npmjs.org/\n",
    );
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: true });
    // an unscoped package gets the default registry alone
    await reg.install("opencode");
    expect(readFileSync(join(dir, "opencode", ".npmrc"), "utf8")).toBe("registry=https://registry.npmjs.org/\n");
    expect(reg.infos()[2]).toMatchObject({ id: "opencode", available: true });
  });

  test("when the public registry fails too the line says both and the .npmrc goes; a release-age hold is set aside only by the install anyway press", async () => {
    const dir = tmp();
    const { installer } = fakeInstaller();
    const pastAge: boolean[] = [];
    const blocked: Installer = (d, pkg, version, opts) => {
      if (!existsSync(join(d, ".npmrc"))) return Promise.resolve({ ok: false, err: MIRROR_404 });
      pastAge.push(opts?.pastAge === true);
      if (!opts?.pastAge) return Promise.resolve({ ok: false, err: AGE_BLOCKED });
      return installer(d, pkg, version, opts);
    };
    const reg = new AgentRegistry(BUILTIN_AGENTS, dir, blocked);
    await reg.install("claude");
    expect(existsSync(join(dir, "claude", ".npmrc"))).toBe(false);
    expect(reg.infos()[0]).toMatchObject({
      id: "claude",
      available: false,
      install: {
        failed: `artifacts.example.dev does not carry the package, and from the public registry: ${AGE_HELD}`,
        held: true,
      },
    });
    expect(reg.adapters()[0]).toMatchObject({ id: "claude", held: true });
    // a plain retry (a shell arriving, the button on another failure) keeps the rule
    await reg.install("claude");
    expect(pastAge).toEqual([false, false]);
    // the press while that plain fetch is still running is not absorbed into it
    const plain = reg.install("claude");
    const pressed = reg.install("claude", { anyway: true });
    await plain;
    expect(pastAge).toEqual([false, false, false]);
    await pressed;
    expect(pastAge).toEqual([false, false, false, true]);
    expect(reg.infos()[0]).toMatchObject({ id: "claude", available: true });
    expect(reg.infos()[0]).not.toHaveProperty("install");
    expect(reg.adapters()[0]).not.toHaveProperty("held");
  });

  test("an agent in toyon's sandbox launches inside it; its own command line stays unwrapped for a login", () => {
    const boxed: AgentSpec = {
      id: "boxed",
      name: "Boxed",
      builtin: false,
      run: { kind: "command", command: "sh", args: ["-c", "true"] },
      confinement: "toyon-sandbox",
      stateDirs: [".local/share/boxed"],
      systemPrompt: "prompt-prefix",
      loginHint: "",
    };
    const reg = new AgentRegistry([boxed], tmp());
    expect(reg.command(boxed)).toEqual({ command: "sh", args: ["-c", "true"] });
    const launch = () => reg.launch(boxed, prepared);
    if (process.platform === "linux" && !Bun.which("bwrap")) {
      expect(launch).toThrow(UserError);
      return;
    }
    const l = launch();
    expect(l.command).not.toBe("sh");
    expect(l.args.slice(-3)).toEqual(["sh", "-c", "true"]);
    expect(l.env).toEqual({ FROM_SETUP: "1" });
    if (process.platform === "darwin") expect(l.args[1]).toContain(join(homedir(), ".local/share/boxed"));
  });
});
