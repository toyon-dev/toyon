import { describe, expect, test } from "bun:test";
import { GH_QUIET_ENV, noreplyEmail } from "./gh.ts";

describe("noreplyEmail", () => {
  test("the id leads the login, as GitHub writes it for every account made since 2017", () => {
    expect(noreplyEmail(583231, "octocat")).toBe("583231+octocat@users.noreply.github.com");
  });
});

describe("GH_QUIET_ENV", () => {
  test("turns gh's telemetry off, which gh reads as any falsey value", () => {
    expect(GH_QUIET_ENV.GH_TELEMETRY).toBe("0");
  });
});
