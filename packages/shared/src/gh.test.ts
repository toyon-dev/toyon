import { describe, expect, test } from "bun:test";
import { GH_QUIET_ENV, isNoreplyEmail, noreplyEmail } from "./gh.ts";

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
