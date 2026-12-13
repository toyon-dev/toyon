import { describe, expect, test } from "bun:test";
import type { AgentInfo } from "@toyon/shared";
import { adapterRow, agentItems, choosable, installMsg, installVerb, modelsKnown, pickLine } from "./agent.ts";

const agent = (over: Partial<AgentInfo> = {}): AgentInfo => ({
  id: "claude",
  name: "Claude Code",
  available: true,
  sandboxed: true,
  ...over,
});

const HELD = "blocked by minimum-release-age. Wait it out, or install anyway";
const behind = { runs: "0.99.1-toyon.1", pinned: "0.106.0-toyon.1" };

describe("the adapter's install", () => {
  test("an agent on its pinned adapter has no row and no verb", () => {
    expect(adapterRow(agent())).toBeNull();
    expect(installVerb(agent())).toBeNull();
    // nor one whose install would not help: the daemon sends no `install`
    expect(adapterRow(agent({ available: false, reason: "no build for linux riscv64" }))).toBeNull();
  });

  test("one never fetched, and one whose fetch failed with nothing on disk, name the state and the verb", () => {
    expect(adapterRow(agent({ available: false, install: "missing" }))).toEqual({
      text: "adapter is not installed",
      verb: "install",
    });
    expect(adapterRow(agent({ available: false, install: { failed: "registry unreachable" } }))).toEqual({
      text: "adapter did not install",
      verb: "install again",
      why: "registry unreachable",
    });
  });

  test("a held upgrade names both versions beside an agent that still runs, and the press goes past the rule", () => {
    const a = agent({ install: { failed: HELD, held: true, behind } });
    expect(adapterRow(a)).toEqual({
      text: "runs adapter 0.99.1-toyon.1; 0.106.0-toyon.1 is held back",
      verb: "install anyway",
      why: HELD,
    });
    expect(installMsg(a)).toEqual({ t: "install-agent", agent: "claude", anyway: true });
    // the same verb in the agent's menu: the settings chip and the picker row
    expect(agentItems(a, { sock: null, dispatch: () => {} }).map((i) => i.label)).toEqual(["install anyway"]);
  });

  test("a failed upgrade offers another plain fetch", () => {
    const a = agent({ install: { failed: "registry unreachable", behind } });
    expect(adapterRow(a)).toEqual({
      text: "runs adapter 0.99.1-toyon.1; 0.106.0-toyon.1 did not install",
      verb: "install again",
      why: "registry unreachable",
    });
    expect(installMsg(a)).toEqual({ t: "install-agent", agent: "claude" });
  });

  test("a download under way holds the row with nothing to press", () => {
    expect(adapterRow(agent({ installing: true }))).toEqual({ text: "adapter", verb: null, busy: true });
  });
});

describe("picking an agent that is not here", () => {
  const missing = agent({ available: false, reason: "not installed", install: "missing", approxMb: 410 });

  test("one a download would bring may be picked; one no download helps may not", () => {
    expect(choosable(agent())).toBe(true);
    expect(choosable(missing)).toBe(true);
    expect(choosable(agent({ available: false, reason: "installing", installing: true }))).toBe(true);
    expect(choosable(agent({ available: false, install: { failed: "registry unreachable" } }))).toBe(true);
    expect(choosable(agent({ available: false, reason: "no build for linux riscv64" }))).toBe(false);
    expect(choosable(agent({ available: false, reason: "its sandbox needs bubblewrap" }))).toBe(false);
  });

  test("its line says what the pick sets off, with the size where one is known", () => {
    expect(pickLine(missing)).toBe("not installed; picking it downloads about 410 MB");
    expect(pickLine({ ...missing, approxMb: undefined })).toBe("not installed; picking it downloads it");
    expect(pickLine(agent({ available: false, reason: "installing", installing: true, approxMb: 410 }))).toBe(
      "downloading, about 410 MB",
    );
    expect(pickLine(agent({ available: false, reason: "installing", installing: true }))).toBe("downloading");
    expect(pickLine(agent({ available: false, install: { failed: "registry unreachable" } }))).toBe(
      "did not install: registry unreachable; picking it tries again",
    );
    expect(pickLine(agent({ available: false, reason: "no build for linux riscv64" }))).toBe(
      "no build for linux riscv64",
    );
  });
});

describe("whether an agent has models to offer", () => {
  const models = [{ id: "a", name: "A" }];
  const account = { kind: "account" as const, label: "Claude plan" };

  test("only one that is installed and signed in does", () => {
    expect(modelsKnown(agent({ models, auth: account }))).toBe(true);
    // an agent of the person's own may say nothing of who it is signed in as
    expect(modelsKnown(agent({ models }))).toBe(true);
    expect(modelsKnown(undefined)).toBe(false);
    expect(modelsKnown(agent())).toBe(false);
    expect(modelsKnown(agent({ models, available: false, reason: "installing" }))).toBe(false);
  });

  test("a stand-in list from an agent that is not signed in is not one", () => {
    const standIn = [{ id: "default", name: "Default (recommended)" }];
    expect(modelsKnown(agent({ models: standIn, auth: { kind: "none", label: "" } }))).toBe(false);
    expect(modelsKnown(agent({ models: standIn, checkFailed: "Claude is not logged in" }))).toBe(false);
  });
});
