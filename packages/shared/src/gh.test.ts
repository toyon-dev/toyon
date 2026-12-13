import { describe, expect, test } from "bun:test";
import { GH_QUIET_ENV, githubHost, githubName, isNoreplyEmail, noreplyEmail } from "./gh.ts";

describe("noreplyEmail", () => {
  test("the id leads the login, as GitHub writes it for every account made since 2017", () => {
    expect(noreplyEmail(583231, "octocat")).toBe("583231+octocat@users.noreply.github.com");
  });
});

describe("isNoreplyEmail", () => {
  test("an address GitHub made, with the id or in the older form without it", () => {
    expect(isNoreplyEmail(noreplyEmail(583231, "octocat"))).toBe(true);
    expect(isNoreplyEmail("octocat@users.noreply.github.com")).toBe(true);
  });

  test("an address of the person's own, on github.com or anywhere else", () => {
    expect(isNoreplyEmail("octocat@github.com")).toBe(false);
    expect(isNoreplyEmail("ada@example.com")).toBe(false);
    expect(isNoreplyEmail("")).toBe(false);
  });
});

describe("GH_QUIET_ENV", () => {
  test("turns gh's telemetry off, which gh reads as any falsey value", () => {
    expect(GH_QUIET_ENV.GH_TELEMETRY).toBe("0");
  });
});

describe("githubHost", () => {
  test("a host's name, lowercased", () => {
    expect(githubHost("github.acme.com")).toBe("github.acme.com");
    expect(githubHost("  GitHub.Acme.COM ")).toBe("github.acme.com");
    expect(githubHost("acme.ghe.com")).toBe("acme.ghe.com");
    expect(githubHost("github.com")).toBe("github.com");
  });

  test("a pasted address gives its host", () => {
    expect(githubHost("https://github.acme.com/org/repo")).toBe("github.acme.com");
    expect(githubHost("https://github.acme.com/org/repo?tab=readme#top")).toBe("github.acme.com");
    expect(githubHost("git@github.acme.com:org/repo.git")).toBe("github.acme.com");
    expect(githubHost("ssh://git@github.acme.com/org/repo.git")).toBe("github.acme.com");
  });

  test("a port is refused, since gh takes none", () => {
    expect(githubHost("github.acme.com:8443")).toBeNull();
    expect(githubHost("http://github.acme.com:80/x")).toBeNull();
  });

  test("anything that is not a host name is refused", () => {
    for (const text of ["", "acme", "git hub.com", "a_b.com", "-x.y", "x-.y", "a..b", "a.b;rm", "--hostname.x"]) {
      expect(githubHost(text)).toBeNull();
    }
  });

  test("the names gh folds are folded the same way, since gh prints the folded one back", () => {
    expect(githubHost("gist.github.com")).toBe("github.com");
    expect(githubHost("https://api.github.com/user")).toBe("github.com");
    expect(githubHost("api.acme.ghe.com")).toBe("acme.ghe.com");
  });

  test("what it answers is what it would answer for itself, which is what the daemon checks", () => {
    for (const text of ["github.acme.com", "https://GitHub.Acme.com/x", "gist.github.com", "api.acme.ghe.com"]) {
      const host = githubHost(text);
      expect(host).not.toBeNull();
      expect(githubHost(host ?? "")).toBe(host);
    }
  });
});

describe("githubName", () => {
  test("github.com is GitHub, and any other host is its own address", () => {
    expect(githubName("github.com")).toBe("GitHub");
    expect(githubName("github.acme.com")).toBe("github.acme.com");
  });
});
