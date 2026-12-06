import { defaultParent } from "@toyon/shared";
import { type MachineGlance, machineLine, QUIET } from "../../app/machineLine.ts";
import { grouped, type MenuEntry, type MenuItem } from "../../ui/menu.ts";
import type { Machine } from "../machine.ts";
import { edgeByOrigin, type Machines } from "../machines.ts";
import { localOf, NEW_PROJECT_BOX, type NewProjectState, newProjectState, type State } from "../store.ts";

/** what a row about another machine offers: looking at it, and forgetting it. The machine that
 * served this page has no row of its own and cannot be forgotten from itself. */
export function machineItems(machines: Machines, origin: string): MenuEntry[] {
  const m = machines.get(origin);
  if (!m || m.serving) return [];
  const name = machines.displayName(origin);
  const go: MenuItem[] = [];
  if (machines.active().origin !== origin) {
    go.push({ id: `machine:${origin}`, label: `switch to ${name}`, onClick: () => machines.activate(origin) });
  }
  const manage: MenuItem[] = [
    {
      id: `forget-machine:${origin}`,
      label: `forget ${name}…`,
      danger: true,
      onClick: () => {
        if (
          window.confirm(
            `Forget ${name}?\n\nIt leaves your list, here and in every browser Toyon on this machine serves, and this browser forgets what it had selected there. Toyon on that machine is not touched; pair again to list it.`,
          )
        ) {
          // the daemon that served this page keeps the list; its next frame drops the row here
          machines.serving().sock.send({ t: "forget-machine", origin });
        }
      },
    },
  ];
  return grouped([go, manage]);
}

/** Why a machine cannot be handed a project to make or open right now, in the words its row in
 * the switcher uses, or null when it can. A machine that owes the person something can still
 * take one, so its rows are left out of the reading. */
export function cannotTake(name: string, g: Omit<MachineGlance, "rows">): string | null {
  const line = machineLine(name, { ...g, rows: [] });
  return line === QUIET ? null : line;
}

/** how a machine stands, read off its store as it is now */
function standing(m: Machine): Omit<MachineGlance, "rows"> {
  const s = m.store.getState();
  return {
    connected: s.connected,
    connectFailure: s.connectFailure,
    incompatible: s.incompatible,
    // an edge machine not on screen holds no connection on purpose
    suspended: (s.remote?.front === "edge" || edgeByOrigin(m.origin)) && !s.connected,
  };
}

/** The machines a project can be made or opened on, for the control that says which: the one on
 * screen checked, and one that cannot take it listed with why rather than left out, so the list
 * is the same list every time. Built when the menu opens, so it reads each machine as it stands. */
export function machineChoices(machines: Machines, go: (origin: string) => void): MenuEntry[] {
  const here = machines.active().origin;
  return machines.list().map((m): MenuItem => {
    const name = machines.displayName(m.origin);
    const why = m.origin === here ? null : cannotTake(name, standing(m));
    return {
      id: `on-machine:${m.origin}`,
      label: name,
      ...(m.origin === here ? { checked: true } : {}),
      ...(why ? { disabled: why } : {}),
      onClick: () => go(m.origin),
    };
  });
}

/** The new-project view as another machine opens it. What names the project goes with it (the
 * name, a clone's source); where it goes does not, since a folder is one machine's: the location
 * is wherever that machine keeps projects, and a folder picked to become the project is let go. */
export function carriedProject(
  page: NewProjectState,
  there: Pick<State, "repos" | "activeRepoId" | "home">,
): NewProjectState {
  const clone = page.mode === "clone";
  return newProjectState({
    mode: clone ? "clone" : "create",
    // a folder made the project where it stands gave the view its name; with the folder goes the name
    name: page.mode === "init" ? "" : page.name,
    parent: defaultParent(there.repos, there.activeRepoId, there.home),
    ...(clone && page.url ? { url: page.url, ...(page.branch ? { branch: page.branch } : {}) } : {}),
  });
}

/** the other machine a flow is being moved to, when it can take it */
function target(machines: Machines, origin: string): Machine | null {
  const to = machines.get(origin);
  if (!to || to === machines.active()) return null;
  return cannotTake(machines.displayName(origin), standing(to)) ? null : to;
}

/** The new-project view, moved to another machine: that machine comes on screen with the view
 * open on what was named here, and this machine is left as it was before the view opened. What
 * was typed in the box goes along; what was attached stays, since an upload is held by the
 * daemon it was sent to. */
export function moveNewProject(machines: Machines, origin: string): void {
  const from = machines.active();
  const to = target(machines, origin);
  const was = from.store.getState();
  const page = was.newProject;
  if (!to || page?.phase !== "editing") return;
  const there = to.store.getState();
  // a project that machine is already making keeps its view
  if (!there.newProject || there.newProject.phase === "editing") {
    to.store.dispatch({ a: "new-project", v: carriedProject(page, there) });
    const draft = localOf(was, NEW_PROJECT_BOX).draft;
    if (draft.trim()) {
      to.store.dispatch({ a: "set-draft", id: NEW_PROJECT_BOX, text: draft });
      from.store.dispatch({ a: "set-draft", id: NEW_PROJECT_BOX, text: "" });
    }
  }
  from.store.dispatch({ a: "close-new-project" });
  machines.activate(origin);
}

/** The disk form, moved to another machine: that machine comes on screen with the form open,
 * and the walk starts again from its home, since the path typed here is this machine's. */
export function moveDiskForm(machines: Machines, origin: string): void {
  const from = machines.active();
  const to = target(machines, origin);
  if (!to) return;
  to.store.dispatch({ a: "open", overlay: { kind: "projects", form: "disk" } });
  from.store.dispatch({ a: "close" });
  machines.activate(origin);
}
