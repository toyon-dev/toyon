import { describe, expect, test } from "bun:test";
import { SHOW_TOOL } from "@toyon/shared";
import { ShowTool } from "./show.ts";

// The offer of a page: what the tool takes, and that it does nothing but say so.

const tool = new ShowTool({ known: (id) => id === "w1" });

describe("the show tool", () => {
  test("an offer is answered at once, and says the preview has not moved", () => {
    const answer = tool.call("w1", { path: "/orders?tab=open" });
    expect(answer.isError).toBeUndefined();
    expect(answer.text).toContain("opens /orders?tab=open in their preview");
    expect(answer.text).toContain("has not moved");
    expect(tool.tool().name).toBe(SHOW_TOOL);
  });

  test("anything that is not a page of the preview is refused in words", () => {
    for (const args of [undefined, null, {}, { path: 7 }, { path: "orders" }, { path: "//evil.example/x" }, []]) {
      const answer = tool.call("w1", args);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain("show takes { path: string }");
    }
    expect(tool.call("w1", { path: `/${"x".repeat(3000)}` }).isError).toBe(true);
  });

  test("a worktree that is not on the record is offered nothing", () => {
    expect(tool.call("gone", { path: "/" })).toEqual({ text: "unknown worktree", isError: true });
  });
});
