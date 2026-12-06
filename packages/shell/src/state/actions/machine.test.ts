import { describe, expect, test } from "bun:test";
import type { PairedMachine, RepoInfo } from "@toyon/shared";
import { isItem } from "../../ui/menu.ts";
import { createStore } from "../context.tsx";
import type { Machine, MachineInit } from "../machine.ts";
import { createMachines } from "../machines.ts";
import { initialState, localOf, NEW_PROJECT_BOX, newProjectState, type State } from "../store.ts";
import { cannotTake, carriedProject, machineChoices, moveDiskForm, moveNewProject } from "./machine.ts";

// Which machine a project is made or opened on: the list the control offers, what the
// new-project view keeps when it moves to another machine, and what each machine is left showing.

const home: PairedMachine = { origin: "https://home.tail1234.ts.net", token: "h" };
const work: PairedMachine = { origin: "https://work.tail1234.ts.net", token: "w" };
const edge: PairedMachine = { origin: "https://box.fly.dev", token: "e" };

const repo = (id: string, path: string) => ({ id, path, name: id }) as RepoInfo;

/** what each machine's store starts with, by the first label of its host */
const FACTS: Record<string, Partial<State>> = {
  home: { connected: true, home: "/Users/k", repos: [repo("a", "/Users/k/Projects/a")], activeRepoId: "a" },
  work: { connected: true, home: "/home/k", repos: [repo("w", "/home/k/src/w")], activeRepoId: "w" },
  box: {},
};

function fake(init: MachineInit, facts: Record<string, Partial<State>>): Machine {
  const name = new URL(init.origin).hostname.split(".")[0] ?? init.origin;
  const store = createStore({ ...initialState({ clientId: "me" }), ...facts[name] });
  return {
    ...init,
    name,
    store,
    sock: { suspend: () => {}, resume: () => {}, dispose: () => {} } as unknown as Machine["sock"],
    files: {} as Machine["files"],
    terminals: {} as Machine["terminals"],
    storage: { clear: () => {} } as unknown as Machine["storage"],
    heard: { version: null, protocol: null },
    recalled: Promise.resolve(),
    forget: () => {},
    boot: () => {},
    since: () => undefined,
    dispose: () => {},
  };
}

function setup(list: PairedMachine[] = [work], facts: Record<string, Partial<State>> = FACTS) {
  const machines = createMachines({ serving: home, build: (init) => fake(init, facts) });
  machines.serving().store.dispatch({ a: "server", msg: { t: "machines", machines: list } } as never);
  const at = (m: PairedMachine) => machines.get(m.origin) as Machine;
  return { machines, at };
}

const up = { connected: true, connectFailure: null, incompatible: false };

describe("whether a machine can take a project", () => {
  test("a connected machine can, whatever it owes", () => {
    expect(cannotTake("work", up)).toBeNull();
  });

  test("one that cannot says why in the switcher's own words", () => {
    expect(cannotTake("work", { ...up, connected: false })).toBe("connecting");
    expect(cannotTake("work", { ...up, connected: false, connectFailure: "down" })).toBe("not answering");
    expect(cannotTake("work", { ...up, connected: false, suspended: true })).toBe("sleeping");
    expect(cannotTake("work", { ...up, connected: false, incompatible: true })).toBe("update Toyon on work");
  });
});

describe("the machines a flow can be moved to", () => {
  test("every machine is listed, the one on screen checked", () => {
    const { machines } = setup();
    const items = machineChoices(machines, () => {}).filter(isItem);
    expect(items.map((i) => [i.label, i.checked ?? false, i.disabled])).toEqual([
      ["home", true, undefined],
      ["work", false, undefined],
    ]);
  });

  test("a sleeping edge machine and one on another protocol stay listed, with why", () => {
    const { machines } = setup([work, edge], {
      ...FACTS,
      work: { ...FACTS.work, connected: false, incompatible: true },
    });
    const items = machineChoices(machines, () => {}).filter(isItem);
    expect(items.map((i) => [i.label, i.disabled])).toEqual([
      ["home", undefined],
      ["work", "update Toyon on work"],
      ["box", "sleeping"],
    ]);
  });

  test("the machine on screen is never refused: it is where the flow already is", () => {
    const { machines } = setup([work], { ...FACTS, home: { ...FACTS.home, connected: false } });
    expect(machineChoices(machines, () => {}).filter(isItem)[0]?.disabled).toBeUndefined();
  });

  test("a press hands back the machine's origin", () => {
    const { machines } = setup();
    const picked: string[] = [];
    machineChoices(machines, (o) => picked.push(o))
      .filter(isItem)
      .find((i) => i.label === "work")
      ?.onClick();
    expect(picked).toEqual([work.origin]);
  });
});

describe("the new-project view as another machine opens it", () => {
  const there = { repos: [repo("w", "/home/k/src/w")], activeRepoId: "w", home: "/home/k" };

  test("the name goes along; the location is wherever that machine keeps projects", () => {
    const page = newProjectState({ mode: "create", name: "app", parent: "~/Projects" });
    expect(carriedProject(page, there)).toEqual(newProjectState({ mode: "create", name: "app", parent: "~/src" }));
  });

  test("a clone keeps its source and its branch", () => {
    const page = newProjectState({ mode: "clone", name: "app", parent: "~/Projects", url: "https://x/y", branch: "b" });
    expect(carriedProject(page, there)).toMatchObject({
      mode: "clone",
      url: "https://x/y",
      branch: "b",
      parent: "~/src",
    });
  });

  test("a folder picked to become the project is this machine's, so it and its name are let go", () => {
    const page = newProjectState({ mode: "init", name: "old stuff", parent: "~/Documents" });
    expect(carriedProject(page, there)).toMatchObject({ mode: "create", name: "", parent: "~/src" });
  });

  test("a machine with no project yet is offered ~/Projects", () => {
    const page = newProjectState({ mode: "create", name: "app", parent: "~/code" });
    expect(carriedProject(page, { repos: [], activeRepoId: null, home: "/home/k" }).parent).toBe("~/Projects");
  });

  test("a refusal read on this machine does not follow", () => {
    const page = { ...newProjectState({ mode: "create", name: "app", parent: "~/Projects" }), error: "no" };
    expect(carriedProject(page, there).error).toBeUndefined();
  });
});

describe("moving the new-project view", () => {
  const open = (m: Machine, name = "app") =>
    m.store.dispatch({ a: "new-project", v: newProjectState({ mode: "create", name, parent: "~/Projects" }) });

  test("the other machine comes on screen with the view open, and this one is left without it", () => {
    const { machines, at } = setup();
    open(at(home));
    moveNewProject(machines, work.origin);
    expect(machines.active().origin).toBe(work.origin);
    expect(at(work).store.getState().newProject).toMatchObject({ name: "app", parent: "~/src", phase: "editing" });
    expect(at(home).store.getState().newProject).toBeNull();
  });

  test("what was typed in the box goes along", () => {
    const { machines, at } = setup();
    open(at(home));
    at(home).store.dispatch({ a: "set-draft", id: NEW_PROJECT_BOX, text: "a todo list" });
    moveNewProject(machines, work.origin);
    expect(localOf(at(work).store.getState(), NEW_PROJECT_BOX).draft).toBe("a todo list");
    expect(localOf(at(home).store.getState(), NEW_PROJECT_BOX).draft).toBe("");
  });

  test("an empty box here leaves what that machine's box already held", () => {
    const { machines, at } = setup();
    open(at(home));
    at(work).store.dispatch({ a: "set-draft", id: NEW_PROJECT_BOX, text: "kept" });
    moveNewProject(machines, work.origin);
    expect(localOf(at(work).store.getState(), NEW_PROJECT_BOX).draft).toBe("kept");
  });

  test("a machine that cannot take it is not moved to", () => {
    const { machines, at } = setup([work, edge]);
    open(at(home));
    moveNewProject(machines, edge.origin);
    expect(machines.active().origin).toBe(home.origin);
    expect(at(home).store.getState().newProject?.name).toBe("app");
    expect(at(edge).store.getState().newProject).toBeNull();
  });

  test("a project that machine is already making keeps its view", () => {
    const { machines, at } = setup();
    open(at(home));
    open(at(work), "theirs");
    at(work).store.dispatch({ a: "new-project-set", v: { phase: "creating" } });
    moveNewProject(machines, work.origin);
    expect(machines.active().origin).toBe(work.origin);
    expect(at(work).store.getState().newProject).toMatchObject({ name: "theirs", phase: "creating" });
  });

  test("a view already making its project stays where it is", () => {
    const { machines, at } = setup();
    open(at(home));
    at(home).store.dispatch({ a: "new-project-set", v: { phase: "creating" } });
    moveNewProject(machines, work.origin);
    expect(machines.active().origin).toBe(home.origin);
    expect(at(work).store.getState().newProject).toBeNull();
  });
});

describe("moving the disk form", () => {
  const disk = { kind: "projects", form: "disk" } as const;

  test("the other machine comes on screen with the form open, and it closes here", () => {
    const { machines, at } = setup();
    at(home).store.dispatch({ a: "open", overlay: disk });
    moveDiskForm(machines, work.origin);
    expect(machines.active().origin).toBe(work.origin);
    expect(at(work).store.getState().overlay).toEqual(disk);
    expect(at(home).store.getState().overlay).toBeNull();
  });

  test("a machine that cannot take it is not moved to", () => {
    const { machines, at } = setup([work, edge]);
    at(home).store.dispatch({ a: "open", overlay: disk });
    moveDiskForm(machines, edge.origin);
    expect(machines.active().origin).toBe(home.origin);
    expect(at(home).store.getState().overlay).toEqual(disk);
    expect(at(edge).store.getState().overlay).toBeNull();
  });
});
