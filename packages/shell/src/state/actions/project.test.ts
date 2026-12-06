import { describe, expect, test } from "bun:test";
import type { RepoInfo, WorktreeStatus } from "@toyon/shared";
import { isItem } from "../../ui/menu.ts";
import type { Deps } from "./deps.ts";
import { forgetQuestion, projectItems } from "./project.ts";

describe("forget project", () => {
  test("with nothing to archive the question says only what the forget itself does", () => {
    expect(forgetQuestion("r", 0)).toStartWith("Forget r?\n\nIts procs stop,");
  });

  test("names the worktrees it archives on the way", () => {
    expect(forgetQuestion("r", 1)).toContain("Its worktree is archived first");
    expect(forgetQuestion("r", 3)).toContain("Its 3 worktrees are archived first");
  });
});

describe("where a project is on disk", () => {
  const repo = { id: "r", path: "/code/r", name: "r", configFile: ".toyon/settings.json" } as RepoInfo;
  const row = (id: string, repoId: string, kind: string) => ({ worktree: { id, repoId, kind } }) as WorktreeStatus;
  const rows = [row("other", "x", "main"), row("task", "r", "worktree"), row("main", "r", "main")];
  const menu = (host: string, phone = false, sent: unknown[] = []) => {
    const sock = { send: (m: unknown) => sent.push(m), urls: { host } } as unknown as Deps["sock"];
    return projectItems(repo, "r", { sock, dispatch: () => {} }, rows, phone).filter(isItem);
  };
  const labels = (host: string, phone = false) => menu(host, phone).map((i) => i.label);

  test("the reveal asks for the project's own main row, and only on the daemon's machine", () => {
    const sent: unknown[] = [];
    menu("localhost", false, sent)
      .find((i) => i.label === "reveal in Finder")
      ?.onClick();
    expect(sent).toEqual([{ t: "reveal", worktreeId: "main" }]);
    expect(labels("toyon.example.com")).not.toContain("reveal in Finder");
  });

  test("the path is offered wherever there is somewhere to paste it", () => {
    expect(labels("toyon.example.com")).toContain("copy path");
    expect(labels("localhost", true)).not.toContain("copy path");
  });

  test("both sit between the ways to it and the ways to change it", () => {
    expect(labels("localhost")).toEqual(["reveal in Finder", "copy path", "project settings…", "forget project…"]);
  });
});
