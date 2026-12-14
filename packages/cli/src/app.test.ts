import { describe, expect, spyOn, test } from "bun:test";
import { APP_BUNDLE_ID, DAEMON_DEFAULT_PORT } from "@toyon/shared";
import { appReachable, openApp, openShell, type Where } from "./app.ts";

const mac: Where = { platform: "darwin", port: DAEMON_DEFAULT_PORT, home: undefined };

/** an `open` that exits with `status`, and what it was run with */
function opener(status: number | null) {
  const ran: string[][] = [];
  return {
    ran,
    exec: (cmd: string[]) => {
      ran.push(cmd);
      return status;
    },
  };
}

describe("the Mac app", () => {
  test("is asked for by its bundle id, and an exit of 0 is the app on screen", () => {
    const o = opener(0);
    expect(openApp(mac, o.exec)).toBe(true);
    expect(o.ran).toEqual([["open", "-b", APP_BUNDLE_ID]]);
  });

  test("a machine without it says so: open exits 1, and an open that cannot run is the same", () => {
    expect(openApp(mac, opener(1).exec)).toBe(false);
    expect(openApp(mac, opener(null).exec)).toBe(false);
  });

  test("is never tried off the default port or home, or off a Mac: it would show another daemon", () => {
    for (const where of [
      { ...mac, port: DAEMON_DEFAULT_PORT + 1 },
      { ...mac, home: "/tmp/other-home" },
      { ...mac, platform: "linux" },
    ]) {
      const o = opener(0);
      expect(appReachable(where)).toBe(false);
      expect(openApp(where, o.exec)).toBe(false);
      expect(o.ran).toEqual([]);
    }
  });
});

describe("opening the shell", () => {
  const daemon = { token: "abc123", url: "http://toyon.localhost/#token=abc123", remote: null };

  function open(app: boolean): string[] {
    const tabs: string[] = [];
    const said = spyOn(console, "log").mockImplementation(() => {});
    try {
      openShell(
        daemon,
        () => app,
        (url) => tabs.push(url),
      );
      expect(said).toHaveBeenCalledTimes(1);
    } finally {
      said.mockRestore();
    }
    return tabs;
  }

  test("with the Mac app, no tab opens", () => {
    expect(open(true)).toEqual([]);
  });

  test("without it, a tab opens at the signed-in address", () => {
    expect(open(false)).toEqual([daemon.url]);
  });
});
