import { afterEach, beforeEach, expect, test } from "bun:test";
import type { RepoInfo } from "@toyon/shared";
import { sh, tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { GIT } from "../git/exec.ts";
import { readOrigin } from "./registry.ts";

// What a repo's record says of its origin: read from git, so a remote that was added, moved or
// taken away while the daemon was down is what the next read finds.

let t: ReturnType<typeof tmpRepo>;
beforeEach(() => {
  t = tmpRepo();
});
afterEach(() => t.cleanup());

const record = () => ({ path: t.repo }) as RepoInfo;

test("a repo with no origin has nowhere to push and no page", async () => {
  const repo = record();
  await readOrigin(repo);
  expect(repo.remote).toBe(false);
  expect(repo.github).toBeUndefined();
});

test("an origin on GitHub gives the repo its page, in either form git writes the URL", async () => {
  const repo = record();
  sh(t.repo, GIT, "remote", "add", "origin", "git@github.com:toyon-dev/toyon.git");
  await readOrigin(repo);
  expect(repo.remote).toBe(true);
  expect(repo.github).toBe("https://github.com/toyon-dev/toyon");

  sh(t.repo, GIT, "remote", "set-url", "origin", "https://github.com/toyon-dev/toyon");
  await readOrigin(repo);
  expect(repo.github).toBe("https://github.com/toyon-dev/toyon");
});

test("an origin that left GitHub takes the page with it", async () => {
  const repo = record();
  sh(t.repo, GIT, "remote", "add", "origin", "git@github.com:toyon-dev/toyon.git");
  await readOrigin(repo);
  sh(t.repo, GIT, "remote", "set-url", "origin", "https://gitlab.com/toyon-dev/toyon.git");
  await readOrigin(repo);
  expect(repo.remote).toBe(true);
  expect(repo.github).toBeUndefined();
});
