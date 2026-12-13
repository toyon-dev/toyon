import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { login, parseLogin, parseUser, whyFailed } from "./ghAuth.ts";

const CODE = "! First copy your one-time code: WDJB-MJHT";
const PAGE = "Open this URL to continue in your web browser: https://github.com/login/device";

describe("parseLogin", () => {
  test("the code and the page, from the two lines gh prints with no terminal", () => {
    expect(parseLogin(CODE)).toEqual({ code: "WDJB-MJHT" });
    expect(parseLogin(PAGE)).toEqual({ url: "https://github.com/login/device" });
  });

  test("the code as gh words it when it copied it to the clipboard", () => {
    expect(parseLogin("! One-time code (AB12-CD34) copied to clipboard")).toEqual({ code: "AB12-CD34" });
  });

  test("colour codes around the code are not part of it", () => {
    expect(
      parseLogin("\u001b[0;33m!\u001b[0m First copy your one-time code: \u001b[0;1;39mWDJB-MJHT\u001b[0m"),
    ).toEqual({
      code: "WDJB-MJHT",
    });
  });

  test("a page on any other host, or off the device path, is not taken", () => {
    expect(
      parseLogin("Open this URL to continue in your web browser: https://github.com.evil.example/login/device"),
    ).toEqual({});
    expect(parseLogin("Open this URL to continue in your web browser: https://example.com/login/device")).toEqual({});
    expect(parseLogin("Open this URL to continue in your web browser: http://github.com/login/device")).toEqual({});
    expect(parseLogin("Open this URL to continue in your web browser: https://github.com/settings")).toEqual({});
  });

  test("any other line says nothing", () => {
    expect(parseLogin("✓ Authentication complete.")).toEqual({});
  });
});

describe("whyFailed", () => {
  test("a sign-in turned down on GitHub's page", () => {
    const err = `${CODE}\n${PAGE}\nfailed to authenticate via web browser: The authorization request was denied. (access_denied)`;
    expect(whyFailed(err)).toBe("the sign-in was cancelled on GitHub");
  });

  test("a code nobody typed in time, in either of gh's wordings", () => {
    expect(whyFailed(`${CODE}\n${PAGE}\nfailed to authenticate via web browser: authentication timed out`)).toBe(
      "the code ran out",
    );
    expect(
      whyFailed(
        `${CODE}\n${PAGE}\nfailed to authenticate via web browser: The device code has expired. (expired_token)`,
      ),
    ).toBe("the code ran out");
  });

  test("anything else is gh's last line, less its lead", () => {
    const err = `${CODE}\n${PAGE}\nfailed to authenticate via web browser: Post "https://github.com/login/oauth/access_token": dial tcp: no route to host`;
    expect(whyFailed(err)).toBe('Post "https://github.com/login/oauth/access_token": dial tcp: no route to host');
  });

  test("a run that printed only the code and the page never gives them as the reason", () => {
    expect(whyFailed(`${CODE}\n${PAGE}`)).toBe("gh stopped without saying why");
  });

  test("a gh that never got as far as a code is its own last line", () => {
    expect(whyFailed("error connecting to github.com\ncheck your internet connection")).toBe(
      "check your internet connection",
    );
  });

  test("a long line is cut", () => {
    expect(whyFailed("x".repeat(500))).toHaveLength(200);
  });
});

describe("parseUser", () => {
  test("the login, the id, and the name when the account has one", () => {
    expect(parseUser('{"login":"octocat","id":583231,"name":"The Octocat","email":null}')).toEqual({
      kind: "in",
      login: "octocat",
      id: 583231,
      name: "The Octocat",
      email: null,
    });
  });

  test("the address the account shows on its profile, when it shows one", () => {
    expect(
      parseUser('{"login":"octocat","id":583231,"name":"The Octocat","email":" octocat@github.com "}'),
    ).toMatchObject({ email: "octocat@github.com" });
  });

  test("an account that shows no address, which is every new one", () => {
    expect(parseUser('{"login":"new","id":7,"name":null,"email":null}')).toMatchObject({ email: null });
    expect(parseUser('{"login":"new","id":7,"name":null,"email":""}')).toMatchObject({ email: null });
    expect(parseUser('{"login":"new","id":7,"name":null}')).toMatchObject({ email: null });
    expect(parseUser('{"login":"new","id":7,"name":null,"email":7}')).toMatchObject({ email: null });
  });

  test("an account with no name, which is every new one", () => {
    expect(parseUser('{"login":"new","id":7,"name":null}')).toMatchObject({ name: null });
    expect(parseUser('{"login":"new","id":7,"name":"  "}')).toMatchObject({ name: null });
  });

  test("anything short of a login and an id is no answer", () => {
    expect(parseUser('{"message":"Bad credentials"}')).toBeNull();
    expect(parseUser("not json")).toBeNull();
    expect(parseUser('{"login":"","id":7}')).toBeNull();
  });
});

describe("login, against a script named gh", () => {
  let dir: string;
  let path: string | undefined;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "toyon-ghauth-"));
    mkdirSync(join(dir, "bin"));
    path = process.env.PATH;
    process.env.PATH = `${join(dir, "bin")}:${path}`;
  });
  afterEach(() => {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  });
  const script = (body: string) => writeFileSync(join(dir, "bin", "gh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

  test("the code and the page are heard once, and the run ends when gh does", async () => {
    // what it was asked and under which switches, kept for the assertions below
    script(
      [
        `echo "$@" > "${join(dir, "args")}"`,
        `echo "$GH_TELEMETRY $GH_PROMPT_DISABLED $NO_COLOR" > "${join(dir, "env")}"`,
        `echo "${CODE}" >&2`,
        `echo "${PAGE}" >&2`,
        `echo "${CODE}" >&2`,
        `echo "✓ Authentication complete." >&2`,
      ].join("\n"),
    );
    const heard: Array<[string, string]> = [];
    const r = await login({ onCode: (code, url) => heard.push([code, url]), signal: new AbortController().signal });
    expect(r.ok).toBe(true);
    expect(heard).toEqual([["WDJB-MJHT", "https://github.com/login/device"]]);
    expect((await Bun.file(join(dir, "args")).text()).trim()).toBe(
      "auth login --hostname github.com --git-protocol https --web --scopes workflow",
    );
    expect((await Bun.file(join(dir, "env")).text()).trim()).toBe("0 1 1");
  });

  test("a gh that waits is stopped by the signal", async () => {
    script(`echo "${CODE}" >&2\necho "${PAGE}" >&2\nexec sleep 30`);
    const stop = new AbortController();
    const r = await login({ onCode: () => stop.abort(), signal: stop.signal });
    expect(r.ok).toBe(false);
  });

  test("a gh that refuses says why", async () => {
    script(
      `echo "${CODE}" >&2\necho "${PAGE}" >&2\necho "failed to authenticate via web browser: The authorization request was denied. (access_denied)" >&2\nexit 1`,
    );
    const r = await login({ onCode: () => {}, signal: new AbortController().signal });
    expect(r.ok).toBe(false);
    expect(whyFailed(r.err)).toBe("the sign-in was cancelled on GitHub");
  });
});
