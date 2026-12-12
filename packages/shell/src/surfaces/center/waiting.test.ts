import { describe, expect, test } from "bun:test";
import { connectionText, type Waiting, waitingText } from "./waiting.ts";

/**
 * These sentences are the only interface the shell has while the daemon is down, which is exactly
 * why they went untested for so long: a working dev loop never shows them to anyone. They lived as
 * a five-deep ternary inside the markup until the centre's views were given a dress.
 */

const w = (over: Partial<Waiting> = {}): Waiting => ({
  connected: true,
  heard: true,
  standing: false,
  connectFailure: null,
  hasToken: true,
  projectChord: "⌘O",
  title: "my-app",
  needsSetup: false,
  busy: false,
  treeEmpty: false,
  landsFrom: null,
  ...over,
});

const text = (over: Partial<Waiting> = {}) => waitingText(w(over))?.text;

describe("what the centre says while it waits", () => {
  test("a live socket over a running project says nothing: a view stands here instead", () => {
    expect(waitingText(w())).toBeNull();
  });

  test("the socket wins over everything, because nothing further is known yet", () => {
    expect(text({ connected: false, heard: false })).toContain("connecting");
    expect(text({ connected: false, connectFailure: "down" })).toContain("the daemon is not running");
    expect(text({ connected: false, connectFailure: "unauthorized" })).toContain("token is not the running");
    // a project mid-build does not get to speak while the socket is the real problem
    expect(text({ connected: false, connectFailure: "down", needsSetup: true, busy: true })).toContain(
      "daemon is not running",
    );
  });

  test("still connecting is a wait and wears the mark; a named failure holds still", () => {
    expect(waitingText(w({ connected: false, heard: false }))?.live).toBe(true);
    expect(waitingText(w({ connected: false, heard: false, machine: "studio" }))?.live).toBe(true);
    expect(waitingText(w({ connected: false, connectFailure: "down" }))?.live).toBe(false);
    expect(waitingText(w({ connected: false, connectFailure: "down", machine: "studio" }))?.live).toBe(false);
    expect(waitingText(w({ connected: false, heard: false, hasToken: false }))?.live).toBe(false);
  });

  test("heard over the bootstrap fetch means the socket is a moment away, so it does not say down", () => {
    expect(waitingText(w({ connected: false, heard: true, connectFailure: null }))).toBeNull();
  });

  // the phone has no preview to wait on, so it asks only this half and must get the same sentences
  test("the connection's half stands on its own, and says nothing once a project is there", () => {
    for (const over of [
      { connected: false, heard: false },
      { connected: false, connectFailure: "down" as const },
      { connected: false, heard: false, hasToken: false },
      { title: null },
      { title: null, heard: false },
    ]) {
      expect(connectionText(w(over))).toEqual(waitingText(w(over)));
    }
    expect(connectionText(w())).toBeNull();
    expect(connectionText(w({ needsSetup: true, busy: true }))).toBeNull();
  });

  test("no token is its own sentence, since no failure explains it", () => {
    expect(text({ connected: false, heard: false, hasToken: false })).toContain("no access token");
  });

  test("nothing open names the chord that opens one, and stays blank before hello", () => {
    expect(text({ title: null })).toContain("⌘O");
    expect(text({ title: null, heard: false })).toBe("");
  });

  test("a project still arriving says which of the two things it is", () => {
    expect(waitingText(w({ needsSetup: true, busy: true }))).toEqual({
      text: "building in my-app; the preview appears once it starts",
      live: true,
    });
    expect(waitingText(w({ needsSetup: true, treeEmpty: true }))).toEqual({
      text: "my-app is empty so far; say what to build",
      live: false,
    });
    // building wins: an empty tree that is already being built is not waiting to be told anything
    expect(text({ needsSetup: true, busy: true, treeEmpty: true })).toContain("building in");
  });

  test("a set-up project that is merely idle says nothing; boot has more to tell than a sentence", () => {
    expect(waitingText(w({ needsSetup: false, treeEmpty: true }))).toBeNull();
  });

  test("an empty main of a project started in a worktree names the worktree it is waiting on", () => {
    // main's row carries the project's name, so the sentence names the branch itself
    expect(text({ treeEmpty: true, landsFrom: "hello-page" })).toBe("nothing runs on main until hello-page lands");
    // main with code of its own boots like any worktree, whatever else is open
    expect(waitingText(w({ landsFrom: "hello-page" }))).toBeNull();
  });

  test("what stands on the screen outranks the sentence, unless the token is the trouble", () => {
    expect(connectionText(w({ connected: false, connectFailure: "down", standing: true }))).toBeNull();
    expect(connectionText(w({ connected: false, connectFailure: "blocked", standing: true }))).toBeNull();
    expect(connectionText(w({ connected: false, connectFailure: null, standing: true }))).toBeNull();
    expect(
      connectionText(w({ connected: false, connectFailure: null, standing: true, title: null, heard: false })),
    ).toBeNull();
    expect(connectionText(w({ connected: false, connectFailure: "unauthorized", standing: true }))?.text).toContain(
      "token",
    );
    expect(connectionText(w({ connected: false, connectFailure: "down", standing: false }))?.text).toContain(
      "not running",
    );
  });
});

describe("the Mac app", () => {
  const down = { connected: false, heard: false, connectFailure: "down" as const };

  test("its own window names what to press, and no terminal", () => {
    expect(text({ ...down, macApp: true, appDaemon: true })).toBe(
      "Toyon is not running.\nchoose Start Toyon in the Toyon menu",
    );
    expect(text({ ...down, connectFailure: "unauthorized", macApp: true })).toBe(
      "this window is not signed in to the Toyon that is running.\nquit Toyon and open it again",
    );
    // a window with no token at all is the same trouble, said the same way
    expect(text({ ...down, connectFailure: null, hasToken: false, macApp: true })).toContain(
      "quit Toyon and open it again",
    );
  });

  test("a browser tab on the app's Toyon is told to open the app", () => {
    expect(text({ ...down, appDaemon: true })).toBe("Toyon is not running.\nopen Toyon to start it");
  });

  test("a Toyon from npm keeps the command", () => {
    expect(text(down)).toContain("run `toyon`");
  });
});
