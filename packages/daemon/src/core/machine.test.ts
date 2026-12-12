import { describe, expect, test } from "bun:test";
import { Machine, type MachineDeps } from "./machine.ts";

const BIN = "/Applications/Toyon.app/Contents/Resources/bin";

const PRINTS: Record<string, string> = {
  [`${BIN}/bun`]: "1.4.4\n",
  [`${BIN}/git`]: "git version 2.56.1\n",
  "/usr/bin/git": "git version 2.39.5 (Apple Git-154)\n",
  "/opt/homebrew/bin/node": "v22.1.0\n",
  "/opt/homebrew/bin/npm": "10.9.2\n",
  "/usr/bin/python3": "Python 3.9.6\n",
};

function make(on: Record<string, string>, over: Partial<MachineDeps> = {}) {
  let now = 0;
  const ran: string[] = [];
  const machine = new Machine({
    which: (name) => on[name] ?? null,
    version: async (file) => {
      ran.push(file);
      return PRINTS[file] ?? null;
    },
    stubbed: () => false,
    git: "git",
    now: () => now,
    ...over,
  });
  return { machine, ran, tick: (ms: number) => (now += ms) };
}

describe("Machine", () => {
  test("names each tool by its version, and a missing one by null", async () => {
    const { machine } = make({
      bun: `${BIN}/bun`,
      git: "/usr/bin/git",
      node: "/opt/homebrew/bin/node",
      npm: "/opt/homebrew/bin/npm",
    });
    expect(await machine.tools()).toEqual({
      bun: "1.4.4",
      git: "2.39.5",
      node: "22.1.0",
      npm: "10.9.2",
      python3: null,
    });
    expect(machine.has("node")).toBe(true);
    expect(machine.has("python3")).toBe(false);
  });

  test("a placeholder is absent and is never run", async () => {
    const { machine, ran } = make(
      { bun: `${BIN}/bun`, git: "/usr/bin/git", python3: "/usr/bin/python3" },
      { stubbed: () => true },
    );
    expect(await machine.tools()).toEqual({ bun: "1.4.4", git: null, node: null, npm: null, python3: null });
    expect(ran).toEqual([`${BIN}/bun`]);
    expect(machine.has("python3")).toBe(false);
    expect(machine.has("git")).toBe(false);
    expect(machine.stubbed()).toBe(true);
  });

  test("the same paths are tools once the machine has developer tools", async () => {
    const { machine } = make({ git: "/usr/bin/git", python3: "/usr/bin/python3" });
    expect(await machine.tools()).toMatchObject({ git: "2.39.5", python3: "3.9.6" });
  });

  test("git is the one the daemon runs, whatever PATH holds", async () => {
    const { machine, ran } = make({ git: "/usr/bin/git" }, { stubbed: () => true, git: `${BIN}/git` });
    expect((await machine.tools()).git).toBe("2.56.1");
    expect(machine.has("git")).toBe(true);
    expect(ran).toEqual([`${BIN}/git`]);
  });

  test("a tool that is here and will not say its version is still here", async () => {
    const { machine } = make({ node: "/opt/odd/node" });
    expect((await machine.tools()).node).toBe("");
    expect(machine.has("node")).toBe(true);
  });

  test("asked once a minute", async () => {
    const { machine, ran, tick } = make({ bun: `${BIN}/bun` });
    await machine.tools();
    tick(59_000);
    await machine.tools();
    expect(ran).toHaveLength(1);
    tick(1_000);
    await machine.tools();
    expect(ran).toHaveLength(2);
  });

  test("two asks at once share one read", async () => {
    const { machine, ran } = make({ bun: `${BIN}/bun` });
    await Promise.all([machine.tools(), machine.tools()]);
    expect(ran).toHaveLength(1);
  });
});
