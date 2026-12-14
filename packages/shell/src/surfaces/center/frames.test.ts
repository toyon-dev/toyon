import { describe, expect, test } from "bun:test";
import { carriedFrame, FRAME_ALLOW, mayFrame, mountPath, seenFrame, shownFrame } from "./frames.ts";

// the rows these cases stand on: two worktrees of one project, and one of another
const REPO: Record<string, string> = { main: "r", task: "r", elsewhere: "other" };
const repoOf = (id: string) => REPO[id] ?? null;

describe("the frame a switch carries", () => {
  const sent = { leaving: "main", arriving: "task", carryTo: "task", repoOf };

  test("the one leaving, while the one a send moved onto is of the same project", () => {
    expect(carriedFrame(sent)).toBe("main");
  });

  test("nothing for a row chosen by hand: the person asked for it and sees it at once", () => {
    expect(carriedFrame({ ...sent, carryTo: null })).toBeNull();
    expect(carriedFrame({ ...sent, carryTo: "main" })).toBeNull();
  });

  test("nothing when the projects differ: another project's app stands in for nothing", () => {
    expect(carriedFrame({ ...sent, arriving: "elsewhere", carryTo: "elsewhere" })).toBeNull();
  });

  test("nothing when there is no frame on either side, or it is the same frame", () => {
    expect(carriedFrame({ ...sent, leaving: null })).toBeNull();
    expect(carriedFrame({ ...sent, arriving: null, carryTo: null })).toBeNull();
    expect(carriedFrame({ ...sent, leaving: "task" })).toBeNull();
  });
});

describe("the rows that may have a frame", () => {
  const procs = (...statuses: string[]) => statuses.map((status) => ({ status }));

  test("one whose commands are up, answering or not: the proxy at its port is its own", () => {
    expect(mayFrame(procs("running"))).toBe(true);
    expect(mayFrame(procs("starting", "preparing"))).toBe(true);
    // a server that fell over is still behind this row's proxy, and its frame waits for it
    expect(mayFrame(procs("crashed", "stopped"))).toBe(true);
  });

  test("none with nothing running: stopped, or back from the archive, its port may be another row's", () => {
    expect(mayFrame([])).toBe(false);
  });

  test("none asleep: it gave its port up, and its page would wake it", () => {
    expect(mayFrame(procs("asleep", "asleep"))).toBe(false);
    expect(mayFrame(procs("running", "asleep"))).toBe(false);
  });
});

describe("the frame on screen", () => {
  const mounted = ["main", "task"];
  const on = { previewId: "task", ready: true, carry: "main", mounted };

  test("the selected one, once it has drawn a page", () => {
    expect(shownFrame({ ...on, painted: true })).toBe("task");
  });

  test("the carried one until then", () => {
    expect(shownFrame({ ...on, painted: false })).toBe("main");
  });

  test("nothing while the selected worktree's server is still cold: the boot pane says so", () => {
    expect(shownFrame({ ...on, painted: false, ready: false })).toBeNull();
  });

  test("the frame itself once the carry is over, or when there was never one to carry", () => {
    expect(shownFrame({ ...on, painted: false, carry: null })).toBe("task");
    expect(shownFrame({ ...on, painted: false, mounted: ["task"] })).toBe("task");
  });

  test("nothing where there is no preview at all, whatever was carried", () => {
    expect(shownFrame({ ...on, previewId: null, painted: true })).toBeNull();
  });
});

describe("the route a frame opens at", () => {
  test("the page the worktree was last on, with its query and hash, and without its origin", () => {
    expect(mountPath("http://127.0.0.1:52922/settings")).toBe("/settings");
    expect(mountPath("http://127.0.0.1:52922/items?page=2#top")).toBe("/items?page=2#top");
    expect(mountPath("https://w1.toyon.example:4100/#/settings")).toBe("/#/settings");
  });

  test("the root when nothing was remembered or what was does not parse", () => {
    expect(mountPath(undefined)).toBe("/");
    expect(mountPath("")).toBe("/");
    expect(mountPath("not a url")).toBe("/");
  });
});

describe("what the frame passes on to a preview's page", () => {
  const passed = FRAME_ALLOW.split("; ");

  test("nothing the browser asks about once and remembers: the answer is the shell's, so it would hold for every preview", () => {
    const remembered = ["camera", "microphone", "geolocation", "clipboard-read", "midi"];
    const devices = ["usb", "serial", "hid", "bluetooth"];
    const machine = ["local-fonts", "window-management", "idle-detection"];
    for (const word of [...remembered, ...devices, ...machine]) expect(passed).not.toContain(word);
  });

  test("no sound before a press: a tab of its own refuses that, and the preview is where the page is tried", () => {
    expect(passed).not.toContain("autoplay");
  });

  test("a copy button, a game and a sign-in with a passkey get what a tab of their own has", () => {
    for (const word of ["clipboard-write", "fullscreen", "gamepad", "publickey-credentials-get"])
      expect(passed).toContain(word);
  });
});

describe("the frame whose page can be seen", () => {
  const up = { shownId: "task", frameShown: true, areaHidden: false };

  test("the one painted", () => {
    expect(seenFrame(up)).toBe("task");
  });

  test("none under a view of Toyon's own", () => {
    expect(seenFrame({ ...up, frameShown: false })).toBeNull();
  });

  test("none while a pane at full height has the centre", () => {
    expect(seenFrame({ ...up, areaHidden: true })).toBeNull();
  });

  test("none with no frame painted", () => {
    expect(seenFrame({ ...up, shownId: null })).toBeNull();
  });
});
