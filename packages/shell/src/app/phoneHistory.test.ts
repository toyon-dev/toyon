import { describe, expect, test } from "bun:test";
import type { WorktreeStatus } from "@toyon/shared";
import type { Store } from "../state/context.tsx";
import { type Action, initialState, newProjectState, reducer, type State } from "../state/store.ts";
import type { Entry } from "../ui/floats.ts";
import { depthOf, type FrameWalk, type FrameWalks, type HistoryHost, installPhoneHistory } from "./phoneHistory.ts";

const row = (id: string): WorktreeStatus =>
  ({
    id,
    repoId: "r",
    path: `/w/${id}`,
    name: id,
    branch: `toyon/${id}`,
    worktree: {
      id,
      repoId: "r",
      path: `/w/${id}`,
      branch: `toyon/${id}`,
      kind: "worktree",
      proxyPort: 1,
      title: id,
      createdAt: 0,
    },
    procs: [],
    agent: "idle",
    login: false,
  }) as unknown as WorktreeStatus;

const phone = (patch: Partial<State> = {}): State => ({
  ...initialState({ clientId: "t", frame: "phone" }),
  heard: true,
  rows: [row("a")],
  activeRepoId: "r",
  activeId: "a",
  ...patch,
});

function storeOf(initial: State) {
  let state = initial;
  const listeners = new Set<() => void>();
  const set = (next: State) => {
    if (next === state) return;
    state = next;
    for (const l of listeners) l();
  };
  const store: Store = {
    getState: () => state,
    dispatch: (a: Action) => set(reducer(state, a)),
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return { store, set };
}

/** a step the preview's frame laid in the tab's history: the shell's entry under it is unchanged */
const FRAME = { app: true };

/** a tab's history with the browser's shape: a list and an index, pushes cut what is ahead, and a
 * go lands later (here, when `settle` runs). A step that changes the shell's entry comes back as a
 * popstate carrying that entry's state; one that only moves the frame comes back as the frame's
 * report, with the direction unless the tab is `blind`, as a page the step loaded fresh is */
function tab(entries: unknown[] = [null], { blind = false } = {}) {
  let index = entries.length - 1;
  const queued: number[] = [];
  let pop: ((e: PopStateEvent) => void) | null = null;
  const watchers = new Set<(walk: FrameWalk) => void>();
  /** the index of the shell's entry at a step: the nearest below that is not the frame's */
  const shellAt = (i: number) => {
    for (let j = i; j >= 0; j--) if (entries[j] !== FRAME) return j;
    return -1;
  };
  const host: HistoryHost = {
    history: {
      get state() {
        return entries[shellAt(index)] ?? null;
      },
      pushState(data: unknown) {
        entries.splice(index + 1, entries.length, data);
        index++;
      },
      replaceState(data: unknown) {
        entries[shellAt(index)] = data;
      },
      go(delta = 0) {
        queued.push(delta);
      },
    } as HistoryHost["history"],
    addEventListener: (_t, fn) => {
      pop = fn;
    },
    removeEventListener: () => {
      pop = null;
    },
  };
  const frames: FrameWalks = {
    watch(fn) {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
  };
  const move = (delta: number) => {
    const to = index + delta;
    if (to < 0 || to >= entries.length) return;
    const was = shellAt(index);
    index = to;
    if (shellAt(index) !== was) pop?.({ state: entries[shellAt(index)] ?? null } as PopStateEvent);
    else for (const fn of watchers) fn({ dir: blind ? null : delta < 0 ? "back" : "forward" });
  };
  const settle = () => {
    while (queued.length) move(queued.shift() ?? 0);
  };
  /** the app in the frame pushed a route of its own */
  const appPush = () => {
    entries.splice(index + 1, entries.length, FRAME);
    index++;
  };
  const depths = () =>
    entries.map((e) => (e === FRAME ? "app" : ((e as { toyonDepth?: number } | null)?.toyonDepth ?? null)));
  return { host, frames, back: () => move(-1), forward: () => move(1), settle, appPush, depths, index: () => index };
}

/** the float stack as the history reads it: a box opens and closes, and a swipe shuts one, which
 * goes when its close has rendered (here, when the test says) */
function stack() {
  let entries: Entry[] = [];
  const watchers = new Set<() => void>();
  const tell = () => {
    for (const fn of watchers) fn();
  };
  const shut: Entry[] = [];
  return {
    boxes: {
      open: () => entries,
      watch: (fn: () => void) => {
        watchers.add(fn);
        return () => watchers.delete(fn);
      },
      shut: (e: Entry) => {
        shut.push(e);
      },
    },
    shut,
    open(dismissable = true): Entry {
      const e = { box: {}, trigger: null, parent: null, dismiss: dismissable ? () => {} : undefined } as Entry;
      entries = [...entries, e];
      tell();
      return e;
    },
    close(e: Entry) {
      entries = entries.filter((x) => x !== e);
      tell();
    },
  };
}

/** the count of open boxes is read a microtask after the stack changes */
const commit = () => Promise.resolve();

describe("phone history", () => {
  test("a page standing on the last-known machine has its depths before any hello", () => {
    expect(depthOf(phone({ heard: false, recalledAt: 1, screen: "chat" }))).toBe(1);
    expect(depthOf(phone({ heard: false, recalledAt: 1, screen: "home" }))).toBe(0);
    expect(depthOf(phone({ heard: false }))).toBeNull();
  });
  test("opening a worktree stands it on an entry over the list, and back returns to the list", () => {
    const { store } = storeOf(phone());
    const t = tab();
    installPhoneHistory(store, t.host);
    expect(t.depths()).toEqual([-1, 0]);
    store.dispatch({ a: "screen", to: "chat" });
    expect(t.depths()).toEqual([-1, 0, 1]);
    t.back();
    expect(store.getState().screen).toBe("home");
    expect(t.index()).toBe(1);
  });

  test("the new-project view over a project is a level, and back closes it onto what it opened over", () => {
    const repos = [{ id: "r", name: "r", path: "/r" }] as unknown as State["repos"];
    const view = newProjectState({ mode: "create", name: "", parent: "~/Projects" });
    const { store } = storeOf(phone({ repos, screen: "chat" }));
    const t = tab();
    installPhoneHistory(store, t.host);
    expect(t.depths()).toEqual([-1, 0, 1]);
    // the view takes the worktree's level rather than standing on one more
    store.dispatch({ a: "new-project", v: view });
    expect(depthOf(store.getState())).toBe(1);
    expect(t.depths()).toEqual([-1, 0, 1]);
    t.back();
    expect(store.getState().newProject).toBeNull();
    // the chat it opened over is the screen again, on an entry of its own
    expect(store.getState().screen).toBe("chat");
    expect(t.depths()).toEqual([-1, 0, 1]);
    expect(t.index()).toBe(2);
  });

  test("a view with nothing under it is the list's own level, and back leaves it standing", () => {
    const view = newProjectState({ mode: "create", name: "", parent: "~/Projects" });
    // no project yet: the view is all there is
    const { store } = storeOf(phone({ rows: [], activeId: null, activeRepoId: null, newProject: view }));
    const t = tab();
    installPhoneHistory(store, t.host);
    expect(t.depths()).toEqual([-1, 0]);
    t.back();
    expect(store.getState().newProject).toEqual(view);
    expect(t.index()).toBe(1);
    // and one waiting on its answer has no way back either
    const repos = [{ id: "r", name: "r", path: "/r" }] as unknown as State["repos"];
    expect(depthOf(phone({ repos, newProject: { ...view, phase: "creating" } }))).toBe(0);
  });

  test("back from the list stays on the list", () => {
    const { store } = storeOf(phone());
    const t = tab();
    installPhoneHistory(store, t.host);
    expect(t.depths()).toEqual([-1, 0]);
    t.back();
    expect(store.getState().screen).toBe("home");
    expect(t.depths()).toEqual([-1, 0]);
    expect(t.index()).toBe(1);
  });

  test("a page reloaded on its chat keeps the floor under its list", () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab([{ toyonDepth: -1 }, { toyonDepth: 0 }, { toyonDepth: 1 }]);
    installPhoneHistory(store, t.host);
    expect(t.depths()).toEqual([-1, 0, 1]);
    t.back();
    expect(store.getState().screen).toBe("home");
    t.back();
    expect(store.getState().screen).toBe("home");
    expect(t.index()).toBe(1);
  });

  test("a row toyon does not own has a screen of its own over the list", () => {
    const found = { ...row("f"), worktree: undefined } as unknown as WorktreeStatus;
    const { store } = storeOf(phone({ rows: [found], activeId: "f" }));
    const t = tab();
    installPhoneHistory(store, t.host);
    store.dispatch({ a: "screen", to: "chat" });
    expect(t.depths()).toEqual([-1, 0, 1]);
    t.back();
    expect(store.getState().screen).toBe("home");
  });

  test("a page that opens on a remembered worktree puts the list under it", () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab();
    installPhoneHistory(store, t.host);
    expect(t.depths()).toEqual([-1, 0, 1]);
    t.back();
    expect(store.getState().screen).toBe("home");
  });

  test("back from any face leaves the worktree for the list", () => {
    const { store } = storeOf(phone());
    const t = tab();
    installPhoneHistory(store, t.host);
    store.dispatch({ a: "screen", to: "chat" });
    store.dispatch({ a: "screen", to: "changes" });
    expect(t.depths()).toEqual([-1, 0, 1]);
    t.back();
    expect(store.getState().screen).toBe("home");
  });

  test("the faces share the worktree's one entry", () => {
    const { store } = storeOf(phone());
    const t = tab();
    installPhoneHistory(store, t.host);
    store.dispatch({ a: "screen", to: "changes" });
    store.dispatch({ a: "screen", to: "preview" });
    store.dispatch({ a: "screen", to: "chat" });
    t.settle();
    expect(t.depths()).toEqual([-1, 0, 1]);
    expect(t.index()).toBe(2);
    expect(store.getState().screen).toBe("chat");
    t.back();
    expect(store.getState().screen).toBe("home");
  });

  test("the bar's back from another tab goes to the list", () => {
    const { store } = storeOf(phone());
    const t = tab();
    installPhoneHistory(store, t.host);
    store.dispatch({ a: "screen", to: "changes" });
    store.dispatch({ a: "screen", to: "home" });
    t.settle();
    expect(t.index()).toBe(1);
    expect(store.getState().screen).toBe("home");
  });

  test("a preview the row has none of is its chat", () => {
    const { store } = storeOf(
      phone({ archivedPage: "x", archived: { r: [{ id: "x" }] } as unknown as State["archived"] }),
    );
    const t = tab();
    installPhoneHistory(store, t.host);
    store.dispatch({ a: "screen", to: "preview" });
    expect(t.depths()).toEqual([-1, 0, 1]);
  });

  test("back from a diff shuts it onto the face it came from", () => {
    const { store, set } = storeOf(phone({ screen: "changes" }));
    const t = tab();
    installPhoneHistory(store, t.host);
    set({ ...store.getState(), editor: {} as State["editor"] });
    expect(t.depths()).toEqual([-1, 0, 1, 2]);
    t.back();
    expect(store.getState().editor).toBeNull();
    expect(store.getState().screen).toBe("changes");
    t.back();
    expect(store.getState().screen).toBe("home");
  });

  test("the bar's own back walks the history down, so the next swipe is not a dead one", () => {
    const { store } = storeOf(phone());
    const t = tab([null, null]);
    installPhoneHistory(store, t.host);
    store.dispatch({ a: "screen", to: "chat" });
    store.dispatch({ a: "screen", to: "home" });
    t.settle();
    expect(t.index()).toBe(2);
    expect(store.getState().screen).toBe("home");
    store.dispatch({ a: "screen", to: "chat" });
    expect(t.depths()).toEqual([null, -1, 0, 1]);
  });

  test("forward from the list opens the worktree it came back from", () => {
    const { store } = storeOf(phone());
    const t = tab();
    installPhoneHistory(store, t.host);
    store.dispatch({ a: "screen", to: "chat" });
    t.back();
    t.forward();
    expect(store.getState().screen).toBe("chat");
  });

  test("the desk writes no entries", () => {
    const { store } = storeOf(phone({ frame: "desk" }));
    const t = tab();
    installPhoneHistory(store, t.host);
    store.dispatch({ a: "screen", to: "chat" });
    expect(t.depths()).toEqual([null]);
  });

  test("back with a box open closes the box and stays on the screen", async () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab();
    const f = stack();
    installPhoneHistory(store, t.host, f.boxes);
    const box = f.open();
    await commit();
    expect(t.depths()).toEqual([-1, 0, 1, 2]);
    t.back();
    expect(f.shut).toEqual([box]);
    expect(store.getState().screen).toBe("chat");
    f.close(box);
    await commit();
    t.settle();
    expect(t.index()).toBe(2);
    t.back();
    expect(store.getState().screen).toBe("home");
  });

  test("a box closed by hand walks its entry down", async () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab();
    const f = stack();
    installPhoneHistory(store, t.host, f.boxes);
    const box = f.open();
    await commit();
    f.close(box);
    await commit();
    t.settle();
    expect(t.index()).toBe(2);
    expect(f.shut).toEqual([]);
    expect(store.getState().screen).toBe("chat");
  });

  test("boxes close one swipe at a time, topmost first", async () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab();
    const f = stack();
    installPhoneHistory(store, t.host, f.boxes);
    const picker = f.open();
    const menu = f.open();
    await commit();
    expect(t.depths()).toEqual([-1, 0, 1, 2]);
    t.back();
    expect(f.shut).toEqual([menu]);
    f.close(menu);
    await commit();
    expect(t.index()).toBe(3);
    t.back();
    expect(f.shut).toEqual([menu, picker]);
    expect(store.getState().screen).toBe("chat");
  });

  test("one box opening as another closes keeps the entry", async () => {
    const { store } = storeOf(phone());
    const t = tab();
    const f = stack();
    installPhoneHistory(store, t.host, f.boxes);
    const menu = f.open();
    await commit();
    f.close(menu);
    f.open();
    await commit();
    t.settle();
    expect(t.depths()).toEqual([-1, 0, 1]);
    expect(t.index()).toBe(2);
  });

  test("a box nothing dismisses takes no entry", async () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab();
    const f = stack();
    installPhoneHistory(store, t.host, f.boxes);
    f.open(false);
    await commit();
    expect(t.depths()).toEqual([-1, 0, 1]);
    t.back();
    expect(store.getState().screen).toBe("home");
  });

  test("forward into a closed box's entry opens nothing", async () => {
    const { store } = storeOf(phone());
    const t = tab();
    const f = stack();
    installPhoneHistory(store, t.host, f.boxes);
    const box = f.open();
    await commit();
    t.back();
    f.close(box);
    await commit();
    t.forward();
    expect(store.getState().screen).toBe("home");
    t.settle();
    expect(t.index()).toBe(1);
  });

  test("a box closing as its screen drops a level never shows the screen again", async () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab();
    const f = stack();
    installPhoneHistory(store, t.host, f.boxes);
    const box = f.open();
    await commit();
    const seen: string[] = [];
    store.subscribe(() => seen.push(store.getState().screen));
    store.dispatch({ a: "screen", to: "home" });
    f.close(box);
    await commit();
    t.settle();
    expect(seen).toEqual(["home"]);
    expect(t.index()).toBe(1);
  });

  test("a swipe spent on the hidden app's entry is read as a back", () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab();
    installPhoneHistory(store, t.host, undefined, t.frames);
    t.appPush();
    expect(t.depths()).toEqual([-1, 0, 1, "app"]);
    t.back();
    expect(store.getState().screen).toBe("home");
    t.settle();
    expect(t.index()).toBe(1);
  });

  test("a page the swipe loaded fresh says no direction, and is a back all the same", () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab([null], { blind: true });
    installPhoneHistory(store, t.host, undefined, t.frames);
    t.appPush();
    t.back();
    expect(store.getState().screen).toBe("home");
    t.settle();
    expect(t.index()).toBe(1);
  });

  test("on the app's face a swipe walks the app back first", () => {
    const { store } = storeOf(phone({ screen: "preview" }));
    const t = tab();
    installPhoneHistory(store, t.host, undefined, t.frames);
    t.appPush();
    expect(t.depths()).toEqual([-1, 0, 1, "app"]);
    t.back();
    expect(store.getState().screen).toBe("preview");
    t.back();
    expect(store.getState().screen).toBe("home");
  });

  test("the chat picked over an app that navigated leaves its entries, and the next swipe walks them all", () => {
    const { store } = storeOf(phone({ screen: "preview" }));
    const t = tab();
    installPhoneHistory(store, t.host, undefined, t.frames);
    t.appPush();
    t.appPush();
    store.dispatch({ a: "screen", to: "chat" });
    t.settle();
    expect(t.index()).toBe(4);
    expect(store.getState().screen).toBe("chat");
    t.back();
    expect(store.getState().screen).toBe("home");
    t.settle();
    expect(t.index()).toBe(1);
  });

  test("forward into the hidden app's entry moves nothing", () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab();
    installPhoneHistory(store, t.host, undefined, t.frames);
    t.appPush();
    t.back();
    t.settle();
    expect(store.getState().screen).toBe("home");
    t.forward();
    expect(store.getState().screen).toBe("chat");
    t.forward();
    expect(store.getState().screen).toBe("chat");
    expect(t.index()).toBe(3);
  });

  test("a swipe spent on the app with a box up closes the box", async () => {
    const { store } = storeOf(phone({ screen: "chat" }));
    const t = tab();
    const f = stack();
    installPhoneHistory(store, t.host, f.boxes, t.frames);
    const box = f.open();
    await commit();
    t.appPush();
    t.back();
    expect(f.shut).toEqual([box]);
    expect(store.getState().screen).toBe("chat");
    f.close(box);
    await commit();
    t.settle();
    expect(t.index()).toBe(2);
    expect(store.getState().screen).toBe("chat");
  });

  test("nothing is laid while a step down waits on its answer", () => {
    const { store, set } = storeOf(phone({ screen: "changes", editor: {} as State["editor"] }));
    const t = tab();
    installPhoneHistory(store, t.host, undefined, t.frames);
    t.appPush();
    set({ ...store.getState(), editor: null });
    set({ ...store.getState(), editor: {} as State["editor"] });
    expect(t.depths()).toEqual([-1, 0, 1, 2, "app"]);
    t.settle();
    expect(t.index()).toBe(3);
    expect(store.getState().editor).not.toBeNull();
  });
});
