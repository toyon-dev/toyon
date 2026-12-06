import { describe, expect, test } from "bun:test";
import type { ProcState } from "@toyon/shared";
import { terminalUp } from "./terminalView.ts";

const cli = (status: ProcState["status"], over: Partial<ProcState> = {}): ProcState => ({
  name: "cli",
  command: "cargo run",
  port: 1,
  status,
  view: "terminal",
  ...over,
});

describe("terminalUp", () => {
  test("there is a stream to read once the command has a place: being set up, running, or ended", () => {
    expect(terminalUp([cli("preparing")], "cli")).toBe(true);
    expect(terminalUp([cli("running")], "cli")).toBe(true);
    // a run that has ended is the content, whatever its code
    expect(terminalUp([cli("stopped", { exitCode: 0 })], "cli")).toBe(true);
    expect(terminalUp([cli("stopped", { exitCode: 1 })], "cli")).toBe(true);
  });

  test("before it exists and while it is asleep the boot pane speaks", () => {
    expect(terminalUp([], "cli")).toBe(false);
    expect(terminalUp([cli("asleep")], "cli")).toBe(false);
    // a start that failed printed nothing down the stream: the reason is in the log the pane shows
    expect(terminalUp([cli("crashed")], "cli")).toBe(false);
    // a sibling that is up does not stand in for it
    expect(terminalUp([{ name: "api", command: "x", port: 2, status: "running" }], "cli")).toBe(false);
  });
});
