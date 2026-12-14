import { describe, expect, test } from "bun:test";
import { fenceFor, formatOutput, unformatOutput } from "./output.ts";

const ticks = (n: number) => "`".repeat(n);

describe("formatOutput", () => {
  test("the text in a triple fence, the notes under it, and no fence for a command that printed nothing", () => {
    expect(formatOutput("one\ntwo\n\n", 0, false)).toBe(`${ticks(3)}\none\ntwo\n${ticks(3)}`);
    expect(formatOutput("boom\n", 1, true)).toBe(`${ticks(3)}\nboom\n${ticks(3)}\noutput cut at 200 KB\nexit 1`);
    expect(formatOutput("half", "SIGTERM", false)).toBe(`${ticks(3)}\nhalf\n${ticks(3)}\nkilled (SIGTERM)`);
    expect(formatOutput("\n", 2, false)).toBe("exit 2");
    expect(formatOutput("", 0, false)).toBe("");
  });

  test("a triple fence opening a line: the row's fence is one longer, at both ends", () => {
    const readme = `# readme\n${ticks(3)}sh\nbun install\n${ticks(3)}\nthen run it`;
    expect(formatOutput(`${readme}\n`, 0, false)).toBe(`${ticks(4)}\n${readme}\n${ticks(4)}`);
    expect(formatOutput(`${readme}\n`, 1, false)).toBe(`${ticks(4)}\n${readme}\n${ticks(4)}\nexit 1`);
  });

  test("a fence indented by up to three spaces counts, as markdown closes on one; by four it is code", () => {
    for (const indent of [" ", "  ", "   "]) {
      const list = `- step\n${indent}${ticks(3)}\n${indent}ls\n${indent}${ticks(3)}`;
      expect(formatOutput(list, 0, false)).toBe(`${ticks(4)}\n${list}\n${ticks(4)}`);
    }
    const code = `- step\n    ${ticks(3)}\n    ls`;
    expect(formatOutput(code, 0, false)).toBe(`${ticks(3)}\n${code}\n${ticks(3)}`);
    // backticks inside a line open nothing
    const inline = `run ${ticks(3)}ls${ticks(3)} here`;
    expect(formatOutput(inline, 0, false)).toBe(`${ticks(3)}\n${inline}\n${ticks(3)}`);
  });

  test("a longer fence: the row's is longer than the longest", () => {
    const nested = `${ticks(5)}md\n${ticks(3)}sh\nls\n${ticks(3)}\n${ticks(5)}`;
    expect(formatOutput(nested, 0, false)).toBe(`${ticks(6)}\n${nested}\n${ticks(6)}`);
    expect(fenceFor(nested)).toBe(ticks(6));
  });
});

describe("unformatOutput", () => {
  /** what a row stores for the text, and what reads back out of it */
  const back = (text: string, exit: number | string = 1, truncated = false) =>
    unformatOutput(formatOutput(text, exit, truncated));

  test("the text comes back without the fence or the notes under it", () => {
    expect(back("one\ntwo\n")).toBe("one\ntwo");
    expect(back("one\ntwo\n", 0)).toBe("one\ntwo");
    expect(back("half", "timeout", true)).toBe("half");
    // a row with no block printed nothing
    expect(back("\n")).toBe("");
    expect(unformatOutput("")).toBe("");
    expect(unformatOutput("exit 1")).toBe("");
  });

  test("text holding a triple fence at a line start comes back whole", () => {
    const readme = `# readme\n${ticks(3)}sh\nbun install\n${ticks(3)}\nthen run it`;
    expect(back(`${readme}\n`)).toBe(readme);
    // the text's last line is a fence of its own, right over the row's
    const ends = `see\n${ticks(3)}\nls\n${ticks(3)}`;
    expect(back(ends)).toBe(ends);
    expect(back(ends, 0)).toBe(ends);
  });

  test("text holding a fence indented by up to three spaces comes back whole", () => {
    for (const indent of [" ", "  ", "   ", "    "]) {
      const list = `- step\n${indent}${ticks(3)}\n${indent}ls\n${indent}${ticks(3)}`;
      expect(back(list)).toBe(list);
    }
  });

  test("text holding a longer fence comes back whole", () => {
    const nested = `${ticks(5)}md\n${ticks(3)}sh\nls\n${ticks(3)}\n${ticks(5)}`;
    expect(back(nested)).toBe(nested);
    expect(back(nested, "SIGKILL", true)).toBe(nested);
  });

  test("a row stored in a fixed triple fence reads back, its own triple lines included", () => {
    expect(unformatOutput(`${ticks(3)}\nlint: 1 error\n${ticks(3)}\nexit 1`)).toBe("lint: 1 error");
    const readme = `# readme\n${ticks(3)}sh\nbun install\n${ticks(3)}\nthen run it`;
    expect(unformatOutput(`${ticks(3)}\n${readme}\n${ticks(3)}\nexit 1`)).toBe(readme);
    expect(unformatOutput(`${ticks(3)}\n${readme}\n${ticks(3)}`)).toBe(readme);
    // the text ends on a fence that names a language: the close is the line that is the run alone
    const open = `1 fail\n${ticks(3)}\nnot the end\n${ticks(3)}sh`;
    expect(unformatOutput(`${ticks(3)}\n${open}\n${ticks(3)}\nexit 1`)).toBe(open);
    // and a longer run in the text is not the close of a triple fence
    const longer = `a\n${ticks(4)}\nb`;
    expect(unformatOutput(`${ticks(3)}\n${longer}\n${ticks(3)}\nexit 1`)).toBe(longer);
  });

  test("output that is not a block of its own reads as nothing", () => {
    expect(unformatOutput(`${ticks(3)}console\nls\n${ticks(3)}`)).toBe("");
    expect(unformatOutput(`${ticks(4)}\nnever closed\n${ticks(3)}`)).toBe("");
    expect(unformatOutput(`${ticks(3)}\n${ticks(3)}`)).toBe("");
  });
});
