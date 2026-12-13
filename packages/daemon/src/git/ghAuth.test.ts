import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { login, parseHosts, parseLogin, parseUser, whyFailed } from "./ghAuth.ts";

const GH = "github.com";
const WORK = "github.acme.com";
const CODE = "! First copy your one-time code: WDJB-MJHT";
const PAGE = "Open this URL to continue in your web browser: https://github.com/login/device";
const WORK_PAGE = `Open this URL to continue in your web browser: https://${WORK}/login/device`;
const WORK_WEB = `Open this URL to continue in your web browser: https://${WORK}/login/oauth/authorize?client_id=178c6fc778ccc68e1d6a&redirect_uri=http%3A%2F%2Flocalhost%3A49152%2F&scope=repo`;

describe("parseLogin", () => {
  test("the code and the page, from the two lines gh prints with no terminal", () => {
    expect(parseLogin(CODE, GH)).toEqual({ code: "WDJB-MJHT" });
    expect(parseLogin(PAGE, GH)).toEqual({ url: "https://github.com/login/device" });
  });

  test("the code as gh words it when it copied it to the clipboard", () => {
    expect(parseLogin("! One-time code (AB12-CD34) copied to clipboard", GH)).toEqual({ code: "AB12-CD34" });
  });

  test("colour codes around the code are not part of it", () => {
    expect(
      parseLogin("\u001b[0;33m!\u001b[0m First copy your one-time code: \u001b[0;1;39mWDJB-MJHT\u001b[0m", GH),
    ).toEqual({
      code: "WDJB-MJHT",
    });
  });

  test("a page on any other host, or off the device path, is not taken", () => {
    const line = (url: string) => `Open this URL to continue in your web browser: ${url}`;
    expect(parseLogin(line("https://github.com.evil.example/login/device"), GH)).toEqual({});
    expect(parseLogin(line("https://example.com/login/device"), GH)).toEqual({});
    expect(parseLogin(line("http://github.com/login/device"), GH)).toEqual({});
    expect(parseLogin(line("https://github.com/settings"), GH)).toEqual({});
    expect(parseLogin(line("https://github.com:8443/login/device"), GH)).toEqual({});
  });

  test("a company's GitHub: its own device page is taken, and only when it is the host asked", () => {
    expect(parseLogin(WORK_PAGE, WORK)).toEqual({ url: `https://${WORK}/login/device` });
    // a sign-in to one host never opens a page on another, github.com included
    expect(parseLogin(PAGE, WORK)).toEqual({});
    expect(parseLogin(WORK_PAGE, GH)).toEqual({});
  });

  test("gh falling back to the sign-in that needs a browser on this machine is told apart", () => {
    expect(parseLogin(WORK_WEB, WORK)).toEqual({ web: true });
    expect(parseLogin(WORK_WEB, GH)).toEqual({});
  });

  test("any other line says nothing", () => {
    expect(parseLogin("✓ Authentication complete.", GH)).toEqual({});
  });
});

describe("whyFailed", () => {
  test("a sign-in turned down on the host's page, which is named", () => {
    const denied = "failed to authenticate via web browser: The authorization request was denied. (access_denied)";
    expect(whyFailed(`${CODE}\n${PAGE}\n${denied}`, GH)).toBe("the sign-in was cancelled on GitHub");
    expect(whyFailed(`${CODE}\n${WORK_PAGE}\n${denied}`, WORK)).toBe(`the sign-in was cancelled on ${WORK}`);
  });

  test("a code nobody typed in time, in either of gh's wordings", () => {
    expect(whyFailed(`${CODE}\n${PAGE}\nfailed to authenticate via web browser: authentication timed out`, GH)).toBe(
      "the code ran out",
    );
    expect(
      whyFailed(
        `${CODE}\n${PAGE}\nfailed to authenticate via web browser: The device code has expired. (expired_token)`,
        GH,
      ),
    ).toBe("the code ran out");
  });

  test("anything else is gh's last line, less its lead", () => {
    const err = `${CODE}\n${PAGE}\nfailed to authenticate via web browser: Post "https://github.com/login/oauth/access_token": dial tcp: no route to host`;
    expect(whyFailed(err, GH)).toBe('Post "https://github.com/login/oauth/access_token": dial tcp: no route to host');
  });

  test("a run that printed only the code and the page never gives them as the reason", () => {
    expect(whyFailed(`${CODE}\n${PAGE}`, GH)).toBe("gh stopped without saying why");
    expect(whyFailed(`${CODE}\n${WORK_PAGE}`, WORK)).toBe("gh stopped without saying why");
    expect(whyFailed(WORK_WEB, WORK)).toBe("gh stopped without saying why");
  });

  test("a gh that never got as far as a code is its own last line", () => {
    expect(whyFailed(`error connecting to ${WORK}\ncheck your internet connection`, WORK)).toBe(
      "check your internet connection",
    );
  });

  test("a long line is cut", () => {
    expect(whyFailed("x".repeat(500), GH)).toHaveLength(200);
  });
});

describe("parseUser", () => {
  test("the login, the id, and the name and public email when the account has them", () => {
    expect(parseUser('{"login":"octocat","id":583231,"name":"The Octocat","email":"octocat@github.com"}')).toEqual({
      kind: "in",
      login: "octocat",
      id: 583231,
      name: "The Octocat",
      email: "octocat@github.com",
    });
  });

  test("the address the account shows on its profile, when it shows one", () => {
    expect(
      parseUser('{"login":"octocat","id":583231,"name":"The Octocat","email":" octocat@github.com "}'),
    ).toMatchObject({ email: "octocat@github.com" });
    expect(parseUser('{"login":"new","id":7,"name":null,"email":7}')).toMatchObject({ email: null });
  });

  test("an account with no name and no public email, which is every new one", () => {
    expect(parseUser('{"login":"new","id":7,"name":null,"email":null}')).toMatchObject({ name: null, email: null });
    expect(parseUser('{"login":"new","id":7,"name":"  ","email":""}')).toMatchObject({ name: null, email: null });
    expect(parseUser('{"login":"new","id":7}')).toMatchObject({ name: null, email: null });
  });

  test("anything short of a login and an id is no answer", () => {
    expect(parseUser('{"message":"Bad credentials"}')).toBeNull();
    expect(parseUser("not json")).toBeNull();
    expect(parseUser('{"login":"","id":7}')).toBeNull();
  });
});

describe("parseHosts", () => {
  const entry = (host: string, login: string, more: Record<string, unknown> = {}) => ({
    state: "success",
    active: true,
    host,
    login,
    tokenSource: "keyring",
    gitProtocol: "https",
    ...more,
  });

  test("every host gh holds an account for, with the login that is active on it", () => {
    const json = JSON.stringify({
      hosts: { "github.com": [entry("github.com", "octocat")], [WORK]: [entry(WORK, "ada")] },
    });
    expect(parseHosts(json)).toEqual({
      kind: "list",
      hosts: [
        { host: "github.com", login: "octocat" },
        { host: WORK, login: "ada" },
      ],
    });
  });

  test("a host gh could not reach is still one it holds an account for", () => {
    const json = JSON.stringify({ hosts: { [WORK]: [entry(WORK, "ada", { state: "error", error: "dial tcp" })] } });
    expect(parseHosts(json)).toEqual({ kind: "list", hosts: [{ host: WORK, login: "ada" }] });
  });

  test("nobody signed in anywhere is an empty list, and a host with no login is not listed", () => {
    expect(parseHosts('{"hosts":{}}')).toEqual({ kind: "list", hosts: [] });
    expect(parseHosts(JSON.stringify({ hosts: { [WORK]: [] } }))).toEqual({ kind: "list", hosts: [] });
  });

  test("anything else is no answer", () => {
    expect(parseHosts("not json")).toBeNull();
    expect(parseHosts("{}")).toBeNull();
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
  const never = () => new AbortController().signal;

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
    const r = await login({
      host: GH,
      onCode: (code, url) => heard.push([code, url]),
      onWeb: () => {},
      signal: never(),
    });
    expect(r.ok).toBe(true);
    expect(heard).toEqual([["WDJB-MJHT", "https://github.com/login/device"]]);
    expect((await Bun.file(join(dir, "args")).text()).trim()).toBe(
      "auth login --hostname github.com --git-protocol https --web --scopes workflow",
    );
    expect((await Bun.file(join(dir, "env")).text()).trim()).toBe("0 1 1");
  });

  test("a company's GitHub is asked by its name, and its own page is the one heard", async () => {
    script([`echo "$@" > "${join(dir, "args")}"`, `echo "${CODE}" >&2`, `echo "${WORK_PAGE}" >&2`].join("\n"));
    const heard: Array<[string, string]> = [];
    await login({ host: WORK, onCode: (code, url) => heard.push([code, url]), onWeb: () => {}, signal: never() });
    expect(heard).toEqual([["WDJB-MJHT", `https://${WORK}/login/device`]]);
    expect((await Bun.file(join(dir, "args")).text()).trim()).toBe(
      `auth login --hostname ${WORK} --git-protocol https --web --scopes workflow`,
    );
  });

  test("a gh that waits is stopped by the signal", async () => {
    script(`echo "${CODE}" >&2\necho "${PAGE}" >&2\nexec sleep 30`);
    const stop = new AbortController();
    const r = await login({ host: GH, onCode: () => stop.abort(), onWeb: () => {}, signal: stop.signal });
    expect(r.ok).toBe(false);
  });

  test("a server with no code sign-in is heard as that, once, and no code is", async () => {
    script(`echo '${WORK_WEB}' >&2\nexec sleep 30`);
    const stop = new AbortController();
    let web = 0;
    let codes = 0;
    const r = await login({
      host: WORK,
      onCode: () => codes++,
      onWeb: () => {
        web++;
        stop.abort();
      },
      signal: stop.signal,
    });
    expect(r.ok).toBe(false);
    expect([web, codes]).toEqual([1, 0]);
  });

  test("a gh that refuses says why", async () => {
    script(
      `echo "${CODE}" >&2\necho "${PAGE}" >&2\necho "failed to authenticate via web browser: The authorization request was denied. (access_denied)" >&2\nexit 1`,
    );
    const r = await login({ host: GH, onCode: () => {}, onWeb: () => {}, signal: never() });
    expect(r.ok).toBe(false);
    expect(whyFailed(r.err, GH)).toBe("the sign-in was cancelled on GitHub");
  });
});
