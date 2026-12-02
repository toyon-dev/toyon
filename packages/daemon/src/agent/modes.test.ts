import { describe, expect, test } from "bun:test";
import { agentModeFor, clearsContext, modeAfterPlan, orderPlanOptions } from "./modes.ts";
import type { AgentSpec } from "./registry.ts";

const base: AgentSpec = {
  id: "x",
  name: "X",
  builtin: false,
  run: { kind: "command", command: "x" },
  confinement: "none",
  systemPrompt: "prompt-prefix",
  loginHint: "",
};

describe("agentModeFor", () => {
  test("a spec that names its modes uses them, when the agent advertises them", () => {
    const spec = { ...base, modes: { plan: "plan", build: "default" } };
    expect(agentModeFor(spec, "plan", ["default", "plan", "auto"])).toBe("plan");
    expect(agentModeFor(spec, "auto", ["default", "plan", "auto"])).toBe("default");
    expect(agentModeFor(spec, "sandbox", ["default", "plan", "auto"])).toBe("default");
    expect(agentModeFor(spec, "ask", ["default", "plan", "auto"])).toBe("default");
    // the agent stopped advertising it: no guess, the caller says so
    expect(agentModeFor(spec, "plan", ["default"])).toBeNull();
  });
  test("plan falls back to a read-only id the agent advertises; build falls back to spec.mode", () => {
    const spec = { ...base, mode: "agent" };
    expect(agentModeFor(spec, "plan", ["read-only", "agent"])).toBe("read-only");
    expect(agentModeFor(spec, "auto", ["read-only", "agent"])).toBe("agent");
    expect(agentModeFor(spec, "plan", ["agent"])).toBeNull();
    expect(agentModeFor(base, "auto")).toBeNull();
  });
  test("without an advertised list the spec's ids are taken on faith", () => {
    expect(agentModeFor({ ...base, modes: { plan: "p", build: "b" } }, "plan")).toBe("p");
  });
});

describe("modeAfterPlan", () => {
  test("manual approval means ask; anything else means auto", () => {
    expect(modeAfterPlan("Yes, manually approve edits")).toBe("ask");
    expect(modeAfterPlan("Yes, and auto-accept edits")).toBe("auto");
    expect(modeAfterPlan("Yes")).toBe("auto");
  });
});

describe("orderPlanOptions", () => {
  test("the adapter's sorted plan card comes back with auto first and clear-context third", () => {
    const sent = ["exit-plan-default", "exit-plan-clear-auto", "exit-plan-auto", "reject"];
    expect(orderPlanOptions(sent.map((optionId) => ({ optionId }))).map((o) => o.optionId)).toEqual([
      "exit-plan-auto",
      "exit-plan-default",
      "exit-plan-clear-auto",
      "reject",
    ]);
  });
  test("the fallback elevated options rank like auto", () => {
    const sent = ["exit-plan-default", "exit-plan-accept-edits", "reject"];
    expect(orderPlanOptions(sent.map((optionId) => ({ optionId }))).map((o) => o.optionId)).toEqual([
      "exit-plan-accept-edits",
      "exit-plan-default",
      "reject",
    ]);
  });
  test("another agent's ids keep the order they came in", () => {
    const sent = [{ optionId: "yes" }, { optionId: "no" }];
    expect(orderPlanOptions(sent)).toEqual(sent);
  });
});

describe("clearsContext", () => {
  test("only the adapter's clear-context yes drops the conversation the plan was written in", () => {
    expect(clearsContext("exit-plan-clear-auto")).toBe(true);
    expect(clearsContext("exit-plan-clear-default")).toBe(true);
    expect(clearsContext("exit-plan-auto")).toBe(false);
    expect(clearsContext("exit-plan-default")).toBe(false);
    expect(clearsContext("yes")).toBe(false);
  });
});
