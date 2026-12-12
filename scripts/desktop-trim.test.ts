import { describe, expect, test } from "bun:test";
import { keepsGit } from "./desktop-trim.ts";

describe("keepsGit", () => {
  test("git itself, its helpers for https, and the subcommands that are scripts", () => {
    for (const path of [
      "bin/git",
      "libexec/git-core/git",
      "libexec/git-core/git-remote-http",
      "libexec/git-core/git-sh-setup",
      "libexec/git-core/git-submodule",
      "libexec/git-core/mergetools/vimdiff",
      "share/git-core/templates/hooks/pre-commit.sample",
      "etc/gitconfig",
    ]) {
      expect(keepsGit(path, null)).toBe(true);
    }
  });

  test("a subcommand that is a link to git comes with it, as the archive spells it", () => {
    expect(keepsGit("./libexec/git-core/git-fetch", "git")).toBe(true);
    expect(keepsGit("libexec/git-core/git-remote-https", "git-remote-http")).toBe(true);
  });

  test("the credential manager and its runtime, lfs, scalar and the server commands stay out", () => {
    for (const path of [
      "libexec/git-core/git-credential-manager",
      "libexec/git-core/libcoreclr.dylib",
      "libexec/git-core/Avalonia.Base.dll",
      "libexec/git-core/git-credential-manager.deps.json",
      "libexec/git-core/createdump",
      "libexec/git-core/uninstall.sh",
      "libexec/git-core/NOTICE",
      "libexec/git-core/git-lfs",
      "libexec/git-core/scalar",
      "bin/scalar",
      "libexec/git-core/git-daemon",
      "libexec/git-core/git-http-backend",
      "libexec/git-core/git-http-push",
      "libexec/git-core/git-imap-send",
      "libexec/git-core/git-shell",
      "libexec/git-core/git-send-email",
      "libexec/git-core/git-cvsimport",
      "share/bash-completion/completions/git",
    ]) {
      expect(keepsGit(path, null)).toBe(false);
    }
  });

  test("a link to something left out is left out, and so is a file a later build adds", () => {
    expect(keepsGit("libexec/git-core/git-lfs-alias", "git-lfs")).toBe(false);
    expect(keepsGit("libexec/git-core/git-new-thing", null)).toBe(false);
  });
});
