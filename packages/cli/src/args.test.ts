import { describe, expect, test } from "bun:test";
import { parseArgs } from "./args.ts";

// The grammar a stranger types against: a bare path opens, a verb is a verb, and anything the
// CLI does not know is an error rather than a path it will try to register.

describe("parseArgs", () => {
  test("nothing opens the current directory", () => {
    expect(parseArgs([])).toEqual({ kind: "open", path: null });
  });
  test("a positional is the path to open", () => {
    expect(parseArgs(["~/projects/app"])).toMatchObject({ kind: "open", path: "~/projects/app" });
    expect(parseArgs(["."])).toMatchObject({ kind: "open", path: "." });
    // a URL is an open too: the command decides it is one to clone, not the grammar
    expect(parseArgs(["https://github.com/x/y"])).toMatchObject({ kind: "open", path: "https://github.com/x/y" });
  });
  test("the installed app is found on its own, so the old window flags are unknown options", () => {
    expect(parseArgs(["--app"])).toMatchObject({ kind: "error" });
    expect(parseArgs([".", "--pwa"])).toMatchObject({ kind: "error" });
  });
  test("start takes nothing; helper takes whatever the system handed it", () => {
    expect(parseArgs(["start"])).toEqual({ kind: "start", fromApp: false });
    expect(parseArgs(["start", "--from-app"])).toEqual({ kind: "start", fromApp: true });
    expect(parseArgs(["start", "."]).kind).toBe("error");
    expect(parseArgs(["helper", "toyon://start"])).toEqual({ kind: "helper", args: ["toyon://start"] });
    expect(parseArgs(["helper"])).toEqual({ kind: "helper", args: [] });
  });
  test("two paths or an unknown option are errors, not a guess", () => {
    expect(parseArgs(["a", "b"]).kind).toBe("error");
    expect(parseArgs(["--bogus"]).kind).toBe("error");
  });
  test("verbs", () => {
    expect(parseArgs(["stop"])).toEqual({ kind: "stop" });
    expect(parseArgs(["restart"])).toEqual({ kind: "restart" });
    expect(parseArgs(["update"])).toEqual({ kind: "update" });
    expect(parseArgs(["doctor"])).toEqual({ kind: "doctor" });
    expect(parseArgs(["version"])).toEqual({ kind: "version" });
    expect(parseArgs(["help"])).toEqual({ kind: "help" });
    expect(parseArgs(["pair"])).toEqual({ kind: "pair" });
    expect(parseArgs(["link"])).toEqual({ kind: "link" });
    expect(parseArgs(["link", "/usr/local/bin"]).kind).toBe("error");
    expect(parseArgs(["pair", "phone"]).kind).toBe("error");
    expect(parseArgs(["stop", "now"]).kind).toBe("error");
    expect(parseArgs(["restart", "now"]).kind).toBe("error");
  });
  test("--help and --version win from anywhere", () => {
    expect(parseArgs(["logs", "--help"])).toEqual({ kind: "help" });
    expect(parseArgs([".", "-v"])).toEqual({ kind: "version" });
  });
  test("logs takes follow and a line count", () => {
    expect(parseArgs(["logs"])).toEqual({ kind: "logs", follow: false, lines: 100 });
    expect(parseArgs(["logs", "-f", "-n", "20"])).toEqual({ kind: "logs", follow: true, lines: 20 });
    expect(parseArgs(["logs", "--lines", "x"]).kind).toBe("error");
    expect(parseArgs(["logs", "--lines"]).kind).toBe("error");
  });
  test("remote takes one host name or off, and prints the setting with neither", () => {
    expect(parseArgs(["remote"])).toEqual({ kind: "remote", to: null, ports: false, tailscale: false });
    expect(parseArgs(["remote", "off"])).toEqual({ kind: "remote", to: "off", ports: false, tailscale: false });
    expect(parseArgs(["remote", "toyon.example.com"])).toEqual({
      kind: "remote",
      to: "toyon.example.com",
      ports: false,
      tailscale: false,
    });
    for (const bad of ["https://toyon.example.com", "toyon.example.com:443", "box", "10.0.0.5", "toyon.localhost"]) {
      expect(parseArgs(["remote", bad]).kind).toBe("error");
    }
    expect(parseArgs(["remote", "a.example", "b.example"]).kind).toBe("error");
  });
  test("remote --ports goes with a name, on either side of it", () => {
    const want = { kind: "remote", to: "box.tail1234.ts.net", ports: true, tailscale: false } as const;
    expect(parseArgs(["remote", "box.tail1234.ts.net", "--ports"])).toEqual(want);
    expect(parseArgs(["remote", "--ports", "box.tail1234.ts.net"])).toEqual(want);
    expect(parseArgs(["remote", "--ports"]).kind).toBe("error");
    expect(parseArgs(["remote", "off", "--ports"]).kind).toBe("error");
    expect(parseArgs(["remote", "toyon.example.com", "--wild"]).kind).toBe("error");
  });
  test("remote --tailscale takes no name, since Tailscale supplies it", () => {
    expect(parseArgs(["remote", "--tailscale"])).toEqual({ kind: "remote", to: null, ports: false, tailscale: true });
    for (const bad of [
      ["remote", "--tailscale", "box.tail1234.ts.net"],
      ["remote", "--tailscale", "off"],
      ["remote", "--tailscale", "--ports"],
    ]) {
      expect(parseArgs(bad).kind).toBe("error");
    }
  });
  test("deploy fly takes an action and an app name, and each action only its own options", () => {
    expect(parseArgs(["deploy", "fly", "up", "my-toyon"])).toEqual({
      kind: "deploy",
      provider: "fly",
      action: "up",
      name: "my-toyon",
      region: null,
      repo: null,
      yes: false,
    });
    expect(
      parseArgs(["deploy", "fly", "up", "my-toyon", "--region", "fra", "--repo", "https://github.com/me/app.git"]),
    ).toMatchObject({ region: "fra", repo: "https://github.com/me/app.git" });
    expect(parseArgs(["deploy", "fly", "destroy", "my-toyon", "--yes"])).toMatchObject({
      action: "destroy",
      yes: true,
    });
    expect(parseArgs(["deploy", "fly", "url", "my-toyon"])).toMatchObject({ action: "url", name: "my-toyon" });
    for (const bad of [
      ["deploy"],
      ["deploy", "vercel", "up", "my-toyon"],
      ["deploy", "fly", "launch", "my-toyon"],
      ["deploy", "fly", "up"],
      ["deploy", "fly", "up", "My_Toyon"],
      ["deploy", "fly", "up", "my-toyon", "--region", "Frankfurt"],
      ["deploy", "fly", "up", "my-toyon", "--region"],
      ["deploy", "fly", "up", "my-toyon", "--repo", "git@github.com:me/app.git"],
      ["deploy", "fly", "url", "my-toyon", "--region", "fra"],
      ["deploy", "fly", "up", "my-toyon", "--yes"],
      ["deploy", "fly", "up", "my-toyon", "other"],
    ]) {
      expect(parseArgs(bad).kind).toBe("error");
    }
  });
  test("a directory that happens to be named like a verb still needs a path form", () => {
    expect(parseArgs(["./stop"])).toMatchObject({ kind: "open", path: "./stop" });
  });
});

describe("parseArgs send", () => {
  test("takes the message as one text, from a file, or from stdin when neither is given", () => {
    expect(parseArgs(["send", "fix the flaky test"])).toEqual({
      kind: "send",
      text: "fix the flaky test",
      file: null,
      carry: false,
    });
    expect(parseArgs(["send", "--file", "brief.md"])).toEqual({
      kind: "send",
      text: null,
      file: "brief.md",
      carry: false,
    });
    expect(parseArgs(["send", "-f", "brief.md", "--carry"])).toMatchObject({ file: "brief.md", carry: true });
    expect(parseArgs(["send"])).toEqual({ kind: "send", text: null, file: null, carry: false });
  });
  test("two texts, a text with a file, a file with no path, or an unknown option are errors", () => {
    expect(parseArgs(["send", "one", "two"]).kind).toBe("error");
    expect(parseArgs(["send", "one", "--file", "b.md"]).kind).toBe("error");
    expect(parseArgs(["send", "--file"]).kind).toBe("error");
    expect(parseArgs(["send", "--now", "x"]).kind).toBe("error");
  });
});

describe("parseArgs uninstall", () => {
  test("asks unless told yes, and takes nothing else", () => {
    expect(parseArgs(["uninstall"])).toEqual({ kind: "uninstall", yes: false });
    expect(parseArgs(["uninstall", "--yes"])).toEqual({ kind: "uninstall", yes: true });
    expect(parseArgs(["uninstall", "-y"])).toEqual({ kind: "uninstall", yes: true });
    expect(parseArgs(["uninstall", "now"]).kind).toBe("error");
  });
});
