import { describe, expect, test } from "bun:test";
import type { AgentInfo } from "@toyon/shared";
import {
  agentModelKey,
  agentModelRows,
  choiceRows,
  modelWords,
  rememberedChoice,
  splitAgentModel,
} from "./choiceRows.ts";

const empty = { label: "default model", description: "whatever the agent runs" };
const claudeModels = [
  { id: "default", name: "Default (recommended)", description: "Opus (1M context)" },
  { id: "opus[1m]", name: "Opus (1M context)", description: "Opus 5 with 1M context · Best for everyday" },
  { id: "sonnet", name: "Sonnet", description: "Sonnet 5" },
];
const codexModels = [
  { id: "gpt-a", name: "gpt-a" },
  { id: "gpt-b", name: "gpt-b" },
];

describe("modelWords", () => {
  test("a name and version at the head of the description become the label and its suffix", () => {
    expect(modelWords({ id: "f", name: "Fable", description: "Fable 5.1 · Most capable" })).toEqual({
      label: "Fable",
      version: "5.1",
      description: "Most capable",
    });
  });
  test("the qualifier moves out of the name into the line under it", () => {
    expect(modelWords(claudeModels[1]!)).toEqual({
      label: "Opus",
      version: "5",
      description: "1M context · Best for everyday",
    });
    // a name's parentheses are kept when the description does not repeat them
    expect(modelWords({ id: "s", name: "Sonnet (1M context)", description: "Sonnet 5 · Efficient" })).toEqual({
      label: "Sonnet",
      version: "5",
      description: "1M context · Efficient",
    });
  });
  test("a version inside the name moves after it, and a codename leads", () => {
    const sol = { id: "gpt-5.6-sol", name: "GPT-5.6-Sol", description: "Latest frontier agentic coding model." };
    expect(modelWords(sol)).toEqual({ label: "Sol", version: "5.6", description: sol.description });
    expect(modelWords({ id: "gpt-6-astra", name: "GPT-6-Astra" })).toEqual({ label: "Astra", version: "6" });
    expect(modelWords({ id: "gpt-5.5", name: "GPT-5.5" })).toEqual({ label: "GPT", version: "5.5" });
  });
  test("a Claude model id listed as its own name reads as the model, the id under it", () => {
    const words = (name: string) => modelWords({ id: name, name });
    expect(words("us.anthropic.claude-opus-4-6-v1:0")).toEqual({
      label: "Opus",
      version: "4.6",
      description: "us.anthropic.claude-opus-4-6-v1:0",
    });
    expect(words("global.anthropic.claude-sonnet-4-5-20250929-v1:0")).toMatchObject({
      label: "Sonnet",
      version: "4.5",
    });
    expect(words("anthropic.claude-3-5-sonnet-20241022-v2:0")).toMatchObject({ label: "Sonnet", version: "3.5" });
    expect(
      words("arn:aws:bedrock:us-east-1:123456789012:inference-profile/eu.anthropic.claude-haiku-4-5-20251001-v1:0"),
    ).toMatchObject({ label: "Haiku", version: "4.5" });
    expect(words("claude-opus-4-6@20250805")).toMatchObject({ label: "Opus", version: "4.6" });
    // a date straight after a single-number version is not a minor version
    expect(words("claude-opus-5-20260101")).toMatchObject({ label: "Opus", version: "5" });
    expect(words("claude-opus-5[1m]")).toEqual({
      label: "Opus",
      version: "5",
      description: "1M context · claude-opus-5[1m]",
    });
    // an application inference profile names no model, so it stays as written
    expect(words("arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2c3")).toEqual({
      label: "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2c3",
    });
  });
  test("a Claude model listed by its product name drops the name the agent's row already says", () => {
    const opus = { id: "opus-55", name: "Claude Opus 5.5", description: "Bedrock · 1M context · $4/$20 per Mtok" };
    expect(modelWords(opus)).toEqual({ label: "Opus", version: "5.5", description: opus.description });
    expect(modelWords({ id: "o5", name: "Claude Opus 5" })).toEqual({ label: "Opus", version: "5" });
    expect(modelWords({ id: "s35", name: "Claude 3.5 Sonnet" })).toEqual({ label: "Sonnet", version: "3.5" });
    // a name with no version, or with more words than a family, is not a model's product name
    expect(modelWords({ id: "c", name: "Claude Code" })).toEqual({ label: "Claude Code" });
    expect(modelWords({ id: "d", name: "DBX Coding Auto" })).toEqual({ label: "DBX Coding Auto" });
    expect(modelWords({ id: "g", name: "Gpt 6.1 Sol" })).toEqual({ label: "Gpt 6.1 Sol" });
  });
  test("left alone when neither shape fits", () => {
    const effort = { id: "low", name: "Low", description: "Fast responses with lighter reasoning" };
    expect(modelWords(effort)).toEqual({ label: "Low", description: effort.description });
    expect(modelWords({ id: "x", name: "Fable", description: "Opus 5" })).toEqual({
      label: "Fable",
      description: "Opus 5",
    });
    expect(modelWords({ id: "g", name: "gemini-2.5-pro" })).toEqual({ label: "gemini-2.5-pro" });
    expect(modelWords({ id: "m", name: "GPT-5.1-Codex-Max" })).toEqual({ label: "GPT-5.1-Codex-Max" });
  });
});

describe("choiceRows", () => {
  test("a default that names a row is drawn once, as that row, marked default", () => {
    const { rows, shown } = choiceRows(claudeModels, "", undefined, empty);
    expect(rows).toEqual([
      { id: "opus[1m]", label: "Opus", suffix: "5", description: "default · 1M context · Best for everyday" },
      { id: "sonnet", label: "Sonnet", suffix: "5" },
    ]);
    expect(shown).toBe("opus[1m]");
  });
  test("what a fresh session ran is the row the default stands for, whatever its words say", () => {
    const { rows, shown, picked } = choiceRows(claudeModels, "", undefined, empty, "sonnet");
    expect(rows).toEqual([
      { id: "opus[1m]", label: "Opus", suffix: "5", description: "1M context · Best for everyday" },
      { id: "sonnet", label: "Sonnet", suffix: "5", description: "default" },
    ]);
    expect(shown).toBe("sonnet");
    expect(picked).toBe("sonnet");
    // the default's id, reported or asked for, reads as that row too
    expect(choiceRows(claudeModels, "default", "default", empty, "sonnet")).toMatchObject({
      shown: "sonnet",
      picked: "sonnet",
    });
    // an effort default with no description stands for what ran, and the mark sits there
    const efforts = [
      { id: "default", name: "Default" },
      { id: "high", name: "High" },
    ];
    expect(choiceRows(efforts, "", undefined, empty, "high")).toMatchObject({
      rows: [{ id: "high", label: "High", description: "default" }],
      shown: "high",
      picked: "high",
    });
  });
  test("two rows that would read the same keep the agent's own names", () => {
    const both = [
      { id: "opus", name: "Opus", description: "Opus 5 · Everyday" },
      { id: "opus[1m]", name: "Opus (1M context)", description: "Opus 5 with 1M context · Everyday" },
    ];
    expect(choiceRows(both, "", undefined, empty).rows.map((r) => [r.label, r.suffix])).toEqual([
      ["default model", undefined],
      ["Opus", undefined],
      ["Opus (1M context)", undefined],
    ]);
  });
  test("rows that share only a label keep the split, and their chip carries the version", () => {
    const gpts = [
      { id: "gpt-5.6-sol", name: "GPT-5.6-Sol" },
      { id: "gpt-5.5", name: "GPT-5.5" },
      { id: "gpt-5.2", name: "GPT-5.2" },
    ];
    expect(choiceRows(gpts, "", undefined, empty).rows.slice(1)).toEqual([
      { id: "gpt-5.6-sol", label: "Sol", suffix: "5.6" },
      { id: "gpt-5.5", label: "GPT", suffix: "5.5", chip: "GPT 5.5" },
      { id: "gpt-5.2", label: "GPT", suffix: "5.2", chip: "GPT 5.2" },
    ]);
  });
  test("the default's id, reported or asked for, reads as the row it names", () => {
    expect(choiceRows(claudeModels, "", "default", empty)).toMatchObject({ shown: "opus[1m]", picked: "opus[1m]" });
    expect(choiceRows(claudeModels, "default", undefined, empty)).toMatchObject({
      shown: "opus[1m]",
      picked: "opus[1m]",
    });
    expect(choiceRows(claudeModels, "sonnet", "default", empty)).toMatchObject({ shown: "sonnet", picked: "sonnet" });
  });
  test("nothing asked for: the chip reads what the session reported, the mark stays on the default row", () => {
    const efforts = [
      { id: "low", name: "Low", description: "Fast responses" },
      { id: "xhigh", name: "Xhigh", description: "Extra high reasoning depth" },
    ];
    const { rows, shown, picked } = choiceRows(efforts, "", "xhigh", {
      label: "default effort",
      description: "the level the agent runs at",
    });
    expect(shown).toBe("xhigh");
    expect(picked).toBe("");
    expect(rows[0]).toEqual({
      id: "",
      label: "default effort",
      description: "Xhigh now · the level the agent runs at",
    });
    expect(rows[2]).toEqual({ id: "xhigh", label: "Xhigh", description: "Extra high reasoning depth" });
    // asked for it: the two rows agree and the default row's line says nothing about it
    const pinned = choiceRows(efforts, "xhigh", "xhigh", empty);
    expect(pinned).toMatchObject({ shown: "xhigh", picked: "xhigh" });
    expect(pinned.rows[0]?.description).toBe(empty.description);
  });
  test("an agent's own default row, naming no other, carries the mark and what it runs now", () => {
    const efforts = [
      { id: "default", name: "Default" },
      { id: "high", name: "High" },
    ];
    const { rows, shown, picked } = choiceRows(efforts, "", "high", empty);
    expect(shown).toBe("high");
    expect(picked).toBe("default");
    expect(rows[0]).toEqual({ id: "default", label: "Default", description: "High now" });
  });
  test("a default that names no row keeps its row and no empty option is added", () => {
    const efforts = [
      { id: "default", name: "Default" },
      { id: "high", name: "High" },
    ];
    const { rows, shown } = choiceRows(efforts, "", undefined, empty);
    expect(rows.map((r) => r.id)).toEqual(["default", "high"]);
    expect(shown).toBe("default");
  });
  test("an agent with no default row gets the empty option first", () => {
    const { rows, shown } = choiceRows(codexModels, "", undefined, empty);
    expect(rows.map((r) => r.id)).toEqual(["", "gpt-a", "gpt-b"]);
    expect(shown).toBe("");
  });
  test("a reported value the list lacks is shown rather than hidden", () => {
    const { rows, shown, picked } = choiceRows(codexModels, "", "gpt-c", empty);
    expect(rows.at(-1)).toEqual({ id: "gpt-c", label: "gpt-c" });
    expect(rows[0]?.description).toBe(`gpt-c now · ${empty.description}`);
    expect(shown).toBe("gpt-c");
    expect(picked).toBe("");
  });
});

const agent = (a: Partial<AgentInfo> & { id: string }): AgentInfo => ({
  name: a.id,
  available: true,
  sandboxed: true,
  ...a,
});

describe("agentModelRows", () => {
  test("keys survive model ids with brackets and dots", () => {
    expect(splitAgentModel(agentModelKey("claude", "opus[1m]"))).toEqual({ agent: "claude", model: "opus[1m]" });
    expect(splitAgentModel(agentModelKey("codex", ""))).toEqual({ agent: "codex", model: "" });
  });
  test("every agent's models, each row led by its agent's short name, the chosen one marked", () => {
    const agents = [
      agent({ id: "claude", name: "Claude Code", short: "Claude", models: claudeModels }),
      agent({ id: "codex", name: "Codex", models: codexModels }),
    ];
    const { rows, shown } = agentModelRows(agents, "codex", "gpt-b");
    expect(rows.map((r) => [r.prefix, r.label, r.suffix, r.id])).toEqual([
      ["Claude", "Opus", "5", "claude opus[1m]"],
      ["Claude", "Sonnet", "5", "claude sonnet"],
      [undefined, "Codex default", undefined, "codex "],
      ["Codex", "gpt-a", undefined, "codex gpt-a"],
      ["Codex", "gpt-b", undefined, "codex gpt-b"],
    ]);
    expect(shown).toBe("codex gpt-b");
  });
  test("a gateway's product names say the agent once, and the chip tells the versions apart", () => {
    const gateway = [
      { id: "auto", name: "DBX Coding Auto", description: "Routes each task by complexity" },
      { id: "opus-55", name: "Claude Opus 5.5", description: "Bedrock · 1M context" },
      { id: "opus-5", name: "Claude Opus 5", description: "Bedrock · 1M context" },
      { id: "sol", name: "Gpt 6.1 Sol", description: "OpenAI · 1M context" },
    ];
    const agents = [
      agent({ id: "claude", name: "Claude Code", short: "Claude", models: gateway }),
      agent({ id: "codex", name: "Codex", available: false, reason: "not installed" }),
    ];
    const { rows } = agentModelRows(agents, "claude", "opus-55");
    expect(rows.slice(1, 5).map((r) => [r.prefix, r.label, r.suffix, r.chip])).toEqual([
      ["Claude", "DBX Coding Auto", undefined, undefined],
      ["Claude", "Opus", "5.5", "Opus 5.5"],
      ["Claude", "Opus", "5", "Opus 5"],
      ["Claude", "Gpt 6.1 Sol", undefined, undefined],
    ]);
  });
  test("an agent with nothing to pick from is still one row, dimmed only where no download would bring it", () => {
    const agents = [
      agent({ id: "claude", models: claudeModels }),
      agent({
        id: "codex",
        name: "Codex",
        available: false,
        reason: "not installed",
        install: "missing",
        approxMb: 410,
      }),
      agent({ id: "open", name: "OpenCode", available: false, reason: "no build for linux riscv64" }),
      agent({ id: "mine", name: "Mine" }),
    ];
    const { rows } = agentModelRows(agents, "claude", "");
    expect(rows.slice(2)).toEqual([
      // picking it is what downloads it, so the row says what that costs and can be picked
      {
        id: "codex ",
        label: "Codex",
        description: "not installed; picking it downloads about 410 MB",
        disabled: false,
      },
      { id: "open ", label: "OpenCode", description: "no build for linux riscv64", disabled: true },
      {
        id: "mine ",
        label: "Mine",
        description: "its own default model; the rest are listed once it has run",
        disabled: false,
      },
    ]);
  });
  test("an agent whose check failed says why under its name, and is still a choice", () => {
    const agents = [
      agent({ id: "claude", models: claudeModels }),
      agent({ id: "codex", name: "Codex", checkFailed: "Codex is not logged in" }),
    ];
    const { rows } = agentModelRows(agents, "claude", "");
    expect(rows.at(-1)).toEqual({
      id: "codex ",
      label: "Codex",
      description: "Codex is not logged in",
      disabled: false,
    });
  });
  test("the chosen agent with no list shows its one row whatever model was remembered", () => {
    const agents = [agent({ id: "claude", models: claudeModels }), agent({ id: "codex" })];
    expect(agentModelRows(agents, "codex", "gpt-b").shown).toBe("codex ");
  });
  test("an agent's default row stands for the model its last fresh session ran", () => {
    const agents = [agent({ id: "claude", models: claudeModels, defaultModel: "sonnet" }), agent({ id: "codex" })];
    const { rows, shown } = agentModelRows(agents, "claude", "");
    expect(shown).toBe("claude sonnet");
    expect(rows.find((r) => r.id === "claude sonnet")?.description).toBe("default");
    expect(rows.find((r) => r.id === "claude opus[1m]")?.description).toBe("1M context · Best for everyday");
  });
  test("one agent: no row takes its name", () => {
    const { rows } = agentModelRows([agent({ id: "claude", short: "Claude", models: claudeModels })], "claude", "");
    expect(rows.every((r) => r.prefix === undefined)).toBe(true);
  });
});

// The memory for a new worktree holds the adapter's id, and the adapter renames them between
// its versions: the chip reads the row the list carries for it now, never the stale id raw.
describe("rememberedChoice", () => {
  const now = [
    { id: "default", name: "Default (recommended)", description: "Opus 5.5" },
    { id: "opus", name: "Opus 5.5" },
    { id: "fable", name: "Fable 5.1" },
  ];
  test("a listed id, and the default, are kept", () => {
    expect(rememberedChoice("fable", now)).toBe("fable");
    expect(rememberedChoice("", now)).toBe("");
  });
  test("an earlier spelling reads as the row the list carries for it, else as the default", () => {
    expect(rememberedChoice("claude-fable-5-1[1m]", now)).toBe("fable");
    expect(rememberedChoice("haiku", now)).toBe("");
    const agents = [agent({ id: "claude", models: now, defaultModel: "default" }), agent({ id: "codex" })];
    const { rows, shown } = agentModelRows(agents, "claude", rememberedChoice("claude-fable-5-1[1m]", now));
    expect(rows.find((r) => r.id === shown)?.label).toBe("Fable 5.1");
  });
  test("a record's own request reads the same way on the chip", () => {
    expect(choiceRows(now, "claude-fable-5-1[1m]", undefined, empty)).toMatchObject({
      shown: "fable",
      picked: "fable",
    });
    // a model the list lacks: the session will not send it, so the chip reads what answers
    expect(choiceRows(now, "haiku", "opus", empty)).toMatchObject({ shown: "opus", picked: "opus" });
    expect(choiceRows(now, "haiku", undefined, empty)).toMatchObject({ shown: "opus", picked: "opus" });
  });
  test("left as remembered while the agent has listed nothing", () => {
    expect(rememberedChoice("fable", [])).toBe("fable");
  });
});
