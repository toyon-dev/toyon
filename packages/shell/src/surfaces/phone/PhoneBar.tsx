import { isLead, sentAt } from "@toyon/shared";
import type { ReactNode } from "react";
import { needsYouAcross, owedJumpAcross } from "../../app/unseenJump.ts";
import { archivedHint } from "../../state/actions/archive.ts";
import {
  useDispatch,
  useMachine,
  useMachineList,
  useMachines,
  useOtherMachinesRows,
  useStore,
  useStoreInstance,
} from "../../state/context.tsx";
import {
  useActive,
  useActiveId,
  useActiveRepo,
  useActiveWorktreeRepo,
  useArchivedPage,
  useFoundPage,
  useOffline,
  useVisibleWorktrees,
} from "../../state/selectors.ts";
import { asksSetup, firstRunBack, firstRunView } from "../../state/store.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { useSecondsSince } from "../../ui/hooks.ts";
import { Icon } from "../../ui/Icon.tsx";
import { CommandPalette } from "../overlays/CommandPalette.tsx";
import { ProjectPicker } from "../overlays/ProjectPicker.tsx";
import { LEAD_LINE, rowLine, staleLine } from "../rail/rowLine.ts";
import { ago, dotClass, shipLabel, shipShown } from "../util.ts";

/** the bar's name for a project not made yet, as the desk's pill says it */
const NEW_PROJECT_LINE = "new project";

/**
 * The strip at the top of the phone. The list and a worktree are a master and its detail, so the
 * way between them is back, not tabs; a worktree's chat, app and changes are tabs within the
 * detail, in this bar's row. The plus stands in for the lead's row, which the screen does not list.
 *
 * The row holds what is pressed, and never changes shape for a scroll or a tab: back, the three
 * faces, the menu. What is read, the worktree's name and its state, stands in a strip under the
 * row over the chat, and goes while the transcript is scrolled away from its end; the app and the
 * code want the screen and say whose they are through the open tab, so they have no strip. The
 * list has no tabs, and there the name takes the row.
 *
 * The line under a worktree's title is the row's line from the list (rowLine), in the same words,
 * so the screen reads as the row opened. The lead is the exception, as it is on the list: its name
 * is a directory nobody chose and a send replaces, so the title says what the page is for and the
 * line says which project the worktree will be made in. The count at the strip's end (or before
 * the menu, on the list) says what needs you, on this machine and on every other one the page
 * lists, since a phone is opened to find out exactly that and the other machines' lists are not on
 * screen; a tap goes there, switching machine when the row is elsewhere. The rows themselves never
 * reorder for it, since the rail's order is a send's. The menu is the palette: with no chords,
 * every verb without a visible control is reachable only through it.
 *
 * A first-run view stands under the list's bar (PhoneFrame), and the bar says what it is: a
 * project being made is "new project", a clone is its name and how it is going, and an empty
 * project keeps its own name. Where something is under the view, back leads there, which is the
 * key Escape is on the desk; the plus goes, since there is no worktree to start until the project
 * has its first message.
 */
export function PhoneBar({
  screen,
  tabs,
  fold,
  beside = false,
  away = false,
}: {
  screen: "home" | "chat";
  tabs?: ReactNode;
  /** the bar of a screen mounted beside the one on screen for a drag (PhoneFrame): the same row,
   * but the floats that hang from it (the switcher, the palette) open from the screen's own bar
   * alone, or an open one would stand twice */
  beside?: boolean;
  /** the strip slides out of its seat for now: the faces are sliding under this bar, and the strip
   * is the chat's, not the bar's, so it goes before the face beside the chat arrives under it */
  away?: boolean;
  /** The bar is its one row, with no strip under it: for the app and the code, and for a diff
   * over any tab. A transcript folds the strip itself, while it is scrolled away from its end;
   * the strip hangs over the top of the log instead of standing on it, so the fold moves no text
   * under the thumb. */
  fold?: boolean;
}) {
  const dispatch = useDispatch();
  const store = useStoreInstance();
  const machines = useMachines();
  const here = useMachine();
  const reading = useStore((s) => s.reading);
  // the strip goes for the room while the reader is up the log, and while the keyboard is up
  const typing = useStore((s) => s.typing);
  const repo = useActiveRepo();
  // the row's own project, for what is said of the row: a guest's setup is its project's to ask
  const rowRepo = useActiveWorktreeRepo();
  const repos = useStore((s) => s.repos);
  const active = useActive();
  const activeId = useActiveId();
  const archivedPage = useArchivedPage();
  const foundPage = useFoundPage();
  const visible = useVisibleWorktrees();
  const offline = useOffline();
  // what the bar says while the socket is down: the one place on the screen that says it, and
  // how old what is on screen is, from a snapshot's time or the last hello's
  const failure = useStore((s) => s.connectFailure);
  const heardAt = useStore((s) => s.recalledAt ?? s.heardAt);
  // ticking while down, so "20m ago" moves on while the store stands still
  useSecondsSince(offline && heardAt !== null ? heardAt : undefined);
  const stale = staleLine(failure, heardAt);
  const elsewhere = useOtherMachinesRows();
  const owed = needsYouAcross(visible, activeId, elsewhere);
  const lead = visible.find((w) => isLead(w.worktree));
  const home = screen === "home";
  // the first-run view under this bar, which only the list's bar ever stands over
  const first = useStore((s) => (screen === "home" ? firstRunView(s) : null));
  const firstBack = useStore((s) => screen === "home" && firstRunBack(s) !== null);
  const importing = useStore((s) => s.pending.find((p) => p.id === s.activeImportId) ?? null);
  const onLead = !home && !archivedPage && !!active && isLead(active.worktree);
  const leadOp = useStore((s) => (onLead && active ? shipShown(active, s.shipping[active.id]?.op) : null));
  // the switcher lists the other machines' projects too, so one project here is still a choice
  const machineCount = useMachineList().length;
  const hereName = machines.displayName(here.origin);
  // a machine with no project open yet (just added, or speaking another protocol) is named by
  // the machine, so the list says where it is standing
  const title = home
    ? first === "new-project"
      ? NEW_PROJECT_LINE
      : first === "import" && importing
        ? importing.name
        : (repo?.name ?? hereName)
    : onLead
      ? LEAD_LINE
      : (archivedPage?.title ?? active?.worktree.title ?? foundPage?.name ?? null);
  const tasks = visible.filter((w) => !isLead(w.worktree)).length;
  const count = tasks === 0 ? "no worktrees yet" : `${tasks} ${tasks === 1 ? "worktree" : "worktrees"}`;
  // files shared into the app wait on the list for the chat they go to: the line says so, in
  // place of the count, until a row is tapped (app/share.ts)
  const sharing = useStore((s) => s.sharing);
  const line = home
    ? offline
      ? stale
      : first === "new-project"
        ? null
        : first === "import" && importing
          ? importing.error
            ? "import failed"
            : "importing"
          : sharing
            ? sharing
            : // with more than one machine listed, where the project is comes before how much is in it:
              // a machine is the bigger box, and the list under the bar is this machine's alone
              repo && machineCount > 1
              ? `${hereName} · ${count}`
              : count
    : archivedPage
      ? archivedHint(archivedPage)
      : offline
        ? stale
        : onLead
          ? leadOp
            ? shipLabel(leadOp)
            : (repo?.name ?? null)
          : active
            ? rowLine(active, {
                needsSetup: asksSetup(rowRepo),
                path: active.worktree.path,
                at: ago(sentAt(active.worktree)),
              })
            : foundPage
              ? rowLine(foundPage, { needsSetup: false, path: foundPage.path })
              : null;
  const asks = !home && !archivedPage && !!active && dotClass(active) === "waiting";
  const switching = useStore((s) => s.overlay?.kind === "projects" && s.overlay.form === "pill") && !beside;
  const commands = useStore((s) => s.overlay?.kind === "commands") && !beside;
  // the two lines: what you are looking at, and its state. In the row where there are no tabs
  // (the list, or a worktree while the socket is down), in the strip under the row where there are
  const titleBlock = (
    <div className="phone-title">
      {home && (repos.length > 1 || machineCount > 1) ? (
        // the desk pill's form: the switcher opens over the name that was tapped, not in the
        // middle of a screen the thumb is nowhere near
        <span className="phone-drop phone-switch">
          {/* the name inside keeps the name's face, as the desk pill's does, so this row and a
              worktree's strip read as one name: the control's own box at the compact size adds a
              pixel to the title, where the thumb size stood the name four lower and the row taller */}
          <Button
            tone="chrome"
            on={switching}
            onClick={() => dispatch({ a: "toggle", overlay: { kind: "projects", form: "pill" } })}
          >
            <span className="phone-name">{title}</span>
            <Icon name="caret" className="icon-inline" />
          </Button>
          {/* the panel takes the window's width (phone.css), so it keeps the bar's inset less the
              strip's on both sides, as the menu's panel does: the chip then starts a few pixels
              right of the name it covers, where landing it exactly pinned the panel to the
              window's left edge with all of the slack on its right */}
          {switching && <ProjectPicker form="pill" anchored={{ margin: 6 }} />}
        </span>
      ) : (
        <span className="phone-name">{title}</span>
      )}
      {line && <span className={cx("phone-sub", asks && "phone-sub-asks")}>{line}</span>}
    </div>
  );
  // beside the name, wherever the name is: in the row the tabs would squeeze it out of their
  // seat, and over the app and the code nothing says it, as nothing names the worktree there
  const owedButton = owed && (
    <Button
      size="md"
      tone="primary"
      onClick={() => {
        const to = owedJumpAcross(visible, activeId, elsewhere);
        if (!to) return;
        if (to.origin === null) return dispatch({ a: "activate", id: to.activate });
        // a row on another machine: that machine's store opens the row (its own screen follows),
        // then the page looks at that machine
        const m = machines.get(to.origin);
        if (!m) return;
        m.store.dispatch({ a: "activate", id: to.activate });
        machines.activate(to.origin);
      }}
    >
      {owed.n} {owed.tier}
    </Button>
  );
  return (
    <div className="phone-bar">
      <div className="phone-bar-row">
        {!home && (
          <IconButton
            icon="back"
            label="Worktrees"
            tone="chrome"
            onClick={() => dispatch({ a: "screen", to: "home" })}
          />
        )}
        {firstBack && (
          <IconButton
            icon="back"
            label="Back"
            tone="chrome"
            onClick={() => {
              // read at the press: the way back is an action, and a selector hands out no objects
              const back = firstRunBack(store.getState());
              if (back) dispatch(back);
            }}
          />
        )}
        {tabs ? <div className="phone-tabs">{tabs}</div> : titleBlock}
        {!tabs && owedButton}
        {home && lead && !first && (
          <IconButton
            icon="plus"
            label="New worktree"
            tone="chrome"
            onClick={() => dispatch({ a: "activate", id: lead.id })}
          />
        )}
        {/* the palette hangs from this button on a phone, from either end of the window it turns
            to fit; Overlays leaves it out of the frame's centre */}
        <span className="phone-drop">
          <IconButton
            icon="more"
            label="Menu"
            tone="chrome"
            on={commands}
            onClick={() => dispatch({ a: "toggle", overlay: { kind: "commands" } })}
          />
          {commands && (
            <CommandPalette
              // the bar's inset less the strip's, so the close can land on the menu button exactly
              anchored={{ flip: "align", margin: 6 }}
              // the panel covers the button that opened it, so its close takes that button's place:
              // the same spot, the one a thumb just used
              trailing={
                <IconButton icon="close" label="Close" tone="chrome" onClick={() => dispatch({ a: "close" })} />
              }
            />
          )}
        </span>
      </div>
      {/* the name and its state, under the row over the chat: the one part of the bar that is only
          read, so the one part that may go while the reader is up in the log, and by then it has
          been read */}
      {tabs && !fold && (
        <div className="phone-title-seat" data-away={reading || typing || away || undefined}>
          <div className="phone-title-strip">
            {titleBlock}
            {owedButton}
          </div>
        </div>
      )}
    </div>
  );
}
