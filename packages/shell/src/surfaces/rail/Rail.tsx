import {
  type ArchivedWorktree,
  baseIsRemote,
  baseOf,
  canGraft,
  DEFAULT_PERMISSION_MODE,
  isLead,
  isOwned,
  type OwnedWorktree,
  sentAt,
  type WorktreeStatus,
} from "@toyon/shared";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { archivedItems, archivedState } from "../../state/actions/archive.ts";
import { archiveWorktrees, discoveredItems, shipOp, worktreeItems } from "../../state/actions/worktree.ts";
import { useDispatch, useSock, useStore, useStoreInstance, useUrls } from "../../state/context.tsx";
import {
  useActiveId,
  useArchivedDrafts,
  useArchivedOpen,
  useArchivedPage,
  useDiscoveredOpen,
  useDraftsOpen,
  useOffline,
  useTouch,
  useTowardCentre,
  useVisibleArchived,
  useVisibleDiscovered,
  useVisibleWorktrees,
} from "../../state/selectors.ts";
import { asksSetup, backFace, bornFrom, guestOf, trunkOf } from "../../state/store.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useContextMenu, useMenu } from "../../ui/menu.ts";
import { tip } from "../../ui/Tooltip.tsx";
import { endCarry, startCarry, useCarries } from "../chat/carried.ts";
import { hasFiles } from "../chat/useIntake.ts";
import { hhmm } from "../chips/baseNote.ts";
import { ago, dotClass, procTrouble, rowLabel, shipShown, shownDot, shownLabel } from "../util.ts";
import "./rail.css";
import { cx } from "../../ui/cx.ts";
import { useOnChange } from "../../ui/hooks.ts";
import { rowState } from "../../ui/rowState.ts";
import { SETTLE_MS, useSlide } from "../../ui/slide.ts";
import { treeKey } from "../../ui/treeNav.ts";
import {
  archivedFigures,
  archivedLines,
  archivedSections,
  archivedWindow,
  bornLine,
  cardFigures,
  cardLines,
  type DraftNote,
  FOUND_LINE,
  guestLine,
  leadLines,
  OFFLINE_LINE,
  owedLine,
  rowLine,
  rowQuiet,
  rowStep,
} from "./rowLine.ts";
import { slideLadder } from "./slideLadder.ts";
import { createSpringLoad } from "./springLoad.ts";

/** a count in its 3ch column; past three digits the exact number stops meaning anything here */
const count = (n: number) => (n > 999 ? "1k+" : String(n));

/** Where the rail is standing.
 *
 * `strip` is the desk's: a 40px column of dots at the chat's side of the window, which peeks the
 * full panel toward the centre on hover and can be pinned open.
 *
 * `screen` is the phone's home. The same list and the same rows, because everything a row says is
 * already computed here rather than drawn (stateLabel, recapLine, the path, the counts, the dot),
 * and a second row written by hand would have to work all of it out again. It is the drawer kept
 * open, with no strip to peek from and no pin to press, and each row says under its name what its
 * tip would say on a desk. */
export type RailPlacement = "strip" | "screen";

/** the worktree rail, at the chat's side of the window: 40px dot strip, hover peeks the full panel
 * toward the centre; shift-click / "graft with…" enters a multi-select for grafting, bulk sync and
 * bulk remove. `width` is the panel's, dragged and held by the docks row like a dock's: the column
 * it is while kept open, and the width the peek opens to, so the rail has one size however it is
 * showing. On a phone it is the home screen instead, see RailPlacement, and the window's width is
 * its width. */
export function Rail({ width, placement = "strip" }: { width?: number; placement?: RailPlacement }) {
  const onScreen = placement === "screen";
  // no hover: the kebab that shows on it never shows, so the seat it shares with the time takes a
  // tap for the row's menu, and the strip takes a tap to open the drawer it would have peeked
  const touch = useTouch();
  const carries = useCarries();
  // a row's tip stands off the rail toward the centre, whichever edge the rail is at
  const tipSide = useTowardCentre("chat");
  const dispatch = useDispatch();
  const sock = useSock();
  const { host } = useUrls();
  const worktrees = useVisibleWorktrees();
  // the lead (the spare, or main without one) is above the tasks (railOrder.ts): the row new work
  // is typed in. It wears what main itself says, since main is not a row while the spare stands
  // in for it: how far it trails origin, what is uncommitted there.
  const lead = worktrees[0] && isLead(worktrees[0].worktree) ? worktrees[0] : null;
  const tasks = lead ? worktrees.slice(1) : worktrees;
  const trunk = useStore((s) => trunkOf(s, s.activeRepoId));
  /** a row's counts: the lead's are main's own */
  const countsOf = (w: WorktreeStatus): { behind?: number; dirty?: number; ahead?: number } =>
    lead && w.id === lead.id && trunk ? { behind: trunk.behind, dirty: trunk.dirty } : w;
  // the gutter's times read in minutes, and a quiet rail can go a long while without a frame
  const [, setMinute] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setMinute((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  const discovered = useVisibleDiscovered();
  const discOpen = useDiscoveredOpen();
  const archived = useVisibleArchived();
  const archOpen = useArchivedOpen();
  // the archive in two sections: the rows set aside with a draft in their box, then the rest. The
  // notes arrive as one string, so a keystroke in a live row's box re-renders nothing here.
  const draftsKey = useArchivedDrafts();
  const draftsOpen = useDraftsOpen();
  const notes = useMemo(() => new Map<string, DraftNote>(draftsKey ? JSON.parse(draftsKey) : []), [draftsKey]);
  const { drafts, rest } = useMemo(() => archivedSections(archived, notes), [archived, notes]);
  // ← closes a section's heading and → opens it, as they do a folder in the files tree
  const headKey = (
    e: React.KeyboardEvent,
    open: boolean,
    a: "toggle-discovered" | "toggle-drafts" | "toggle-archived",
  ) => {
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    if (treeKey([{ depth: 0, open }], 0, e.key)) dispatch({ a });
  };
  // an archived worktree's page is up: its row is the marked one, over the active row underneath;
  // the release notes mark none, since the pane beside the rail shows no worktree
  const archivedPage = useArchivedPage();
  const notesPage = useStore((s) => s.notesPage);
  const clientId = useStore((s) => s.clientId);
  const frame = useStore((s) => s.frame);
  const activeRepoId = useStore((s) => s.activeRepoId);
  const connected = useStore((s) => s.connected);
  // the section's count is on the rail before anyone opens it, so ask for the list on the way in;
  // the daemon pushes it again whenever a worktree is archived, restored or deleted. Every
  // project's is asked for: a chat names the worktree a piece came from or went to, which may be
  // archived in a project that is not the one on screen, and its mark opens that page.
  const repoIds = useStore((s) => s.repos.map((r) => r.id).join(" "));
  useEffect(() => {
    if (!sock || !connected || !repoIds) return;
    for (const repoId of repoIds.split(" ")) sock.send({ t: "list-archived", repoId });
  }, [sock, connected, repoIds]);
  const activeId = useActiveId();
  // offline the live dots empty to a ring in the fault colour and every tip names it; the bar says what the socket is doing
  const offline = useOffline();
  const layout = useStore((s) => s.layout);
  const railOpen = useStore((s) => s.railOpen);
  // the worktree walk holds the strip's peek open while its modifier is down (app/keys.ts)
  const railPeek = useStore((s) => s.railPeek);
  // That peek unfurls the panel over the dock beside it, under whatever the pointer is resting
  // on, and from then on the hover would keep the panel open after the key that opened it was
  // let go. So a peek that opened with no pointer on the strip goes quiet: the rail does not
  // answer the pointer (rail.css) until the pointer moves, since a hand that moves it is
  // reaching for the rail, and the hover is that hand's again.
  const railRef = useRef<HTMLDivElement>(null);
  const [quiet, setQuiet] = useState(false);
  useOnChange([railPeek], () => {
    if (railPeek && !onScreen && !touch && !railRef.current?.matches(":hover")) setQuiet(true);
  });
  useEffect(() => {
    if (!quiet) return;
    // the first move seen is the baseline, not a move: a layout change under a resting pointer
    // can be reported as one, and the panel opening is such a change
    let from: { x: number; y: number } | null = null;
    const onMove = (e: PointerEvent) => {
      if (!from) {
        from = { x: e.clientX, y: e.clientY };
        return;
      }
      if (Math.abs(e.clientX - from.x) + Math.abs(e.clientY - from.y) < 3) return;
      setQuiet(false);
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, [quiet]);
  // A file dragged over the strip holds the same peek, and a row it rests on comes up under it
  // (springLoad.ts): the browser delivers no keys during a drag, so this is the one way to reach
  // another worktree's chat with a file in hand. Not through the store's peek: that one goes
  // quiet under a resting pointer, and a rail that answers no pointer gets no dragover either.
  // The drag lands on a row the way a click does, graft aside, and offers no caret: the drop is
  // what the hand is doing.
  const [dragHold, setDragHold] = useState(false);
  const spring = useMemo(() => createSpringLoad(setDragHold), []);
  useEffect(() => () => spring.end(), [spring]);
  // the row the drag is over lights as the drop target it is (base, .drop-over) the moment the
  // drag reaches it, ahead of the spring: a drop there attaches in that worktree's box (useFileDrop)
  const dropWt = useStore((s) => (s.dragFiles?.at === "rail" ? s.dragFiles.worktreeId : null));
  // ⌘⇧K hands the keyboard to the row marked current so ↑↓ walk on from there; only a bump seen
  // after mount counts
  const focusReq = useStore((s) => s.focusRail);
  const answered = useRef(focusReq);
  const listRef = useRef<HTMLDivElement>(null);
  useOnChange([focusReq], () => {
    if (focusReq === answered.current) return;
    answered.current = focusReq;
    const f = requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>('[data-state~="current"]')?.focus(),
    );
    return () => cancelAnimationFrame(f);
  });
  // A chord lands on a row wherever the list is scrolled to (⌘1 with the list at its foot, a walk
  // past the last row in view, ⌘K for the lead), so the row marked current is brought into view
  // when the mark moves, and when a hand lands on the row that already has it. Keyed on the row
  // and the landing, not on the list: a row re-sorted under a resting scroll stays put.
  const showRow = useStore((s) => s.showRow);
  useOnChange([showRow, activeId, archivedPage?.id, notesPage], () => {
    listRef.current?.querySelector<HTMLElement>('[data-state~="current"]')?.scrollIntoView({ block: "nearest" });
  });
  // ↑↓ walk a section's rows while one has focus, the way the changes panel's files do: the next
  // row is picked and takes the focus, so the next press keeps walking. The ends stop the way a
  // list's do, and each section is its own list (rowStep). ⌥↑/↓ and ⌃Tab are the walk from
  // anywhere, and that one wraps (app/keys.ts). The row is found by `attr`, since the archive's
  // rows must not carry data-wt: that marks a row a file can be dropped on.
  const walkKey = (
    e: React.KeyboardEvent,
    ids: readonly string[],
    id: string,
    attr: "data-wt" | "data-arch",
    pick: (id: string) => void,
  ) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    // a modified arrow is the global walk's, which runs after this: stepping here too moved two rows
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const next = rowStep(ids, id, e.key === "ArrowDown");
    if (next === null) return;
    pick(next);
    listRef.current?.querySelector<HTMLElement>(`[${attr}="${next}"]`)?.focus();
  };
  const repos = useStore((s) => s.repos);
  const shipping = useStore((s) => s.shipping);
  const rows = useStore((s) => s.rows);
  const repoOf = (w: OwnedWorktree) => repos.find((r) => r.id === w.repoId) ?? null;
  /** the row a guest of this rail started from, when `w` is one: another project's worktree a
   * piece of a row here, listed on this rail while its origin is */
  const originOf = (w: OwnedWorktree) => (activeRepoId ? guestOf(w, activeRepoId, rows) : null);
  /** the row's project when it is not this rail's: a guest's, or that of a row owed from elsewhere
   * (waiting on you, or finished and unseen), listed here while it is */
  const otherRepoOf = (w: OwnedWorktree) => (activeRepoId && w.repoId !== activeRepoId ? repoOf(w) : null);
  const cm = useContextMenu("rail");
  const store = useStoreInstance();
  // the one menu, read here for two things: the peek stays open while the menu is the rail's, and
  // the row it is about stays lifted while the pointer is over the menu rather than the row
  const menu = useMenu();
  // the daemon sends absolute paths; ~ is how the person wrote it and how the picker shows it back
  const home = useStore((s) => s.home);
  const wtDirLabel = (d: WorktreeStatus) => {
    const p = d.worktree ? d.worktree.path : d.path;
    return home && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
  };
  // Every row's tip is one card: the state in words with its dot, then the lines under it
  // (cardLines), then the figures at the foot (cardFigures). No branch: it is the title's slug on
  // nearly every row, and a toyon worktree's directory is an id that says nothing; the path
  // itself is the menu's, where it can be copied.

  const [graftMode, setGraftMode] = useState(false);
  const [sel, setSel] = useState<string[]>([]);

  const toggleSel = (w: OwnedWorktree) => {
    // a guest or an owed row is another project's: the daemon refuses a graft across projects
    if (!canGraft(w.worktree) || otherRepoOf(w)) return;
    setGraftMode(true);
    setSel((s) => (s.includes(w.worktree.id) ? s.filter((x) => x !== w.worktree.id) : [...s, w.worktree.id]));
  };
  const cancelGraft = () => {
    setGraftMode(false);
    setSel([]);
  };
  useOnChange([graftMode], () => {
    const onEsc = (e: KeyboardEvent) => e.key === "Escape" && cancelGraft();
    if (graftMode) window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  });

  const deps = { sock, dispatch };
  const graftWith = (id: string) => {
    setGraftMode(true);
    // on the row you are on it means "graft others onto this": nothing to check yet
    setSel((s) => (id === activeId || s.includes(id) ? s : [...s, id]));
  };
  /** what a row can do: the long list for ours, the short one for a found worktree */
  const rowItems = (w: WorktreeStatus) =>
    isOwned(w)
      ? worktreeItems(w, repoOf(w), { layout, shipping, frame, repos }, deps, {
          // no graft line on a guest: nothing on this rail is of its project
          ...(otherRepoOf(w) ? {} : { graft: graftWith }),
          hostname: host,
        })
      : discoveredItems(w, { clientId, frame }, deps, host);

  // On a screen a row slides along under a thumb, uncovering its verbs one rung at a time
  // (ui/slide.ts): the rung the finger is on is state, since it names a word, and the offset is
  // written to the node. The ladder is read off the row's own menu (slideLadder), so the slide
  // offers what the menu does and only that: archive, then that menu itself, opened under the
  // row as it is let go.
  const [slide, setSlide] = useState<{ key: string; step: number } | null>(null);
  const ladderOf = (w: WorktreeStatus) => (isOwned(w) ? slideLadder(rowItems(w)) : []);
  // for a moment after the list arrived from a worktree, a leftward swipe is the way back there
  // (PhoneFrame) and no row's: a thumb's return stroke off the swipe back was archiving rows
  const left = useStore((s) => s.left);
  useSlide(listRef, {
    rowOf: (target) => {
      if (!onScreen || graftMode || backFace({ left }, Date.now())) return null;
      const el = target.closest<HTMLElement>(".slide");
      const key = el?.dataset.row;
      const w = key ? worktrees.find((x) => x.id === key) : undefined;
      return el && key && w ? { el, key, rungs: ladderOf(w).length } : null;
    },
    onSlide: setSlide,
    onPick: (key, step) => {
      const w = worktrees.find((x) => x.id === key);
      const rung = w ? ladderOf(w)[step - 1] : undefined;
      if (!w || !rung) return;
      if (rung.id === "more") {
        // under the wrapper, which stands where the row does while the row itself is still on
        // its way back; now rather than after it, since the menu is the thing let go for
        const at = listRef.current?.querySelector(`.slide[data-row="${key}"]`);
        if (at) cm.openUnder(at, () => rowItems(w), key);
      } else if (rung.item && !rung.item.disabled) {
        // a verb that asks (archive with work) would freeze the row mid-air under its question
        const run = rung.item.onClick;
        window.setTimeout(run, SETTLE_MS);
      }
    },
  });

  /* the archive keeps its own count column, reserved across both of its sections the way the
     worktrees' is list-wide, and not drawn at all when no archived row has a number to put in it */
  const arch = archivedWindow(rest, archivedPage?.id ?? null);
  const archCounts = drafts.some((a) => (a.dirty ?? 0) > 0) || arch.shown.some((a) => (a.dirty ?? 0) > 0);

  /** An archived worktree, kept with its chat. It runs nothing, so it reads a rung down like a found
   * row, and its dot's seat is blank rather than absent so its name starts where every other name
   * does. A click opens its page in the centre, and restore is there and in the menu, not on the
   * row: a row that restored on its own click was too easy to hit on the way past. One line on both
   * frames, since the archive only grows and the rest is on the page. `section` is the rows drawn
   * with it, the list its arrows walk. */
  const archivedRow = (a: ArchivedWorktree, section: readonly ArchivedWorktree[]) => (
    <button
      key={a.id}
      type="button"
      className={cx(
        "row row-edge row-quiet rail-disc-item rail-arch-item",
        menu?.owner === "rail" && menu.key === a.id && "menu-open",
      )}
      data-state={rowState({ current: !onScreen && archivedPage?.id === a.id })}
      data-arch={a.id}
      {...tip(archivedState(a), undefined, {
        placement: tipSide,
        card: true,
        detail: archivedLines(a, notes.get(a.id)),
        aside: archivedFigures(a),
      })}
      onClick={() => dispatch({ a: "open-archived", id: a.id })}
      // the walk opens each page as it lands, as a click does; the window's "more" row is not a
      // page and the walk stops short of it
      onKeyDown={(e) =>
        walkKey(
          e,
          section.map((x) => x.id),
          a.id,
          "data-arch",
          (to) => dispatch({ a: "open-archived", id: to }),
        )
      }
      {...cm.contextMenu(() => archivedItems(a, { clientId, frame }, deps), a.id)}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: on touch the whole seat opens the menu the kebab in it opens, since the kebab shows on a hover that never comes; the row menu carries the same actions for the keyboard */}
      <span
        className="rail-gut"
        onClick={
          touch
            ? (e) => {
                e.stopPropagation();
                cm.openUnder(e.currentTarget, () => archivedItems(a, { clientId, frame }, deps), a.id);
              }
            : undefined
        }
      >
        <span className="rail-at row-dim">{ago(a.archivedAt)}</span>
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: a control inside the row's button, which cannot nest one; the row menu carries the same actions for the keyboard */}
        <span
          className="rail-more"
          {...tip("Actions")}
          onClick={(e) => {
            e.stopPropagation();
            cm.openUnder(e.currentTarget, () => archivedItems(a, { clientId, frame }, deps), a.id);
          }}
        >
          <Icon name="more" />
        </span>
      </span>
      <span className="branch">{a.title}</span>
      {/* the work it was removed with, in the column the live rows count in, so a glance down the
          rail reads one kind of number. Quiet rather than the dirty colour: nothing here is yours
          to act on until the worktree is restored. */}
      {archCounts && (
        <span className="rail-counts">
          <span className="rail-count row-dim" data-tip={a.dirty ? `${a.dirty} uncommitted, kept` : undefined}>
            {a.dirty ? `~${count(a.dirty)}` : ""}
          </span>
        </span>
      )}
      {a.auto ? (
        // no tip of its own: the row's card says why it archived itself
        <span className="rail-glyph rail-auto row-dim">
          <Icon name="clock" className="icon-inline" />
        </span>
      ) : (
        <span className="dot" />
      )}
      {/* the time the control column carries on the desk, where a screen has no column for it */}
      {onScreen && <span className="rail-at rail-at-end row-dim">{ago(a.archivedAt)}</span>}
    </button>
  );

  /* The count columns are reserved list-wide, so every number sits under the one above it. A column
   * nobody uses is not drawn, and the name takes its width. */
  const all = [...worktrees, ...discovered].map(countsOf);
  const kinds = (["ahead", "dirty", "behind"] as const).filter((k) => all.some((w) => (w[k] ?? 0) > 0));
  /** The columns a row draws. The name is the one item that stretches, so what follows it is
   * anchored to the far edge: a trailing empty column is what keeps a row's number under the one
   * above, and an empty column between the name and the row's first number holds nothing in place.
   * That one is not drawn, so a long name runs on into it instead of stopping short of a blank. */
  const drawn = (counts: ReturnType<typeof countsOf>) => {
    const first = kinds.findIndex((k) => (counts[k] ?? 0) > 0);
    return new Set(first < 0 ? [] : kinds.slice(first));
  };

  /** One row for both sections. Ownership decides what the row can do, not what it looks like: a
   * found worktree wears the same counts, since they are as real as anyone's, and its menu is the
   * short one. The dot is hollow, which is the one place the row says whose it is.
   *
   * Nothing at the dot's end of the row does anything but switch: in the strip the pointer lands on
   * the dot and the panel unfurls under it, so a small drift while it opens must not land on a
   * control. The counts are read, and the kebab sits in the control column at the far edge. */
  const railRow = (w: WorktreeStatus) => {
    const owned = isOwned(w) ? w : null;
    const onLead = !!owned && isLead(owned.worktree);
    const counts = countsOf(w);
    // what the counts are against: main here, or origin's main where the route lands there, in
    // which case they are as true as the last fetch, and the tip says when that was
    const rowRepo = repos.find((r) => r.id === w.repoId) ?? null;
    const base = rowRepo ? baseOf(rowRepo) : "main";
    const asOf = rowRepo && baseIsRemote(rowRepo) && trunk?.fetchedAt ? ` as of ${hhmm(trunk.fetchedAt)}` : "";
    const cols = drawn(counts);
    // Ahead with nothing uncommitted takes the dirty column: the two are told apart by colour and
    // sign, not by place, so the number sits under the other coloured ones instead of a blank
    // column short of them. The empty dirty column is the one not drawn, so the name gains its width.
    const slid = !!counts.ahead && !counts.dirty;
    const id = w.id;
    const menuOpen = menu?.owner === "rail" && menu.key === id;
    // another project's row on this rail: the project it belongs to, and for a guest the row it
    // started from
    const origin = owned ? originOf(owned) : null;
    const otherRepo = owned ? otherRepoOf(owned) : null;
    // a row of this project made from a piece of another row here: the one it came from, while
    // that row is on the rail or in the archive
    const born = owned && !otherRepo ? bornFrom(owned, rows, archived) : null;
    const showCheck = owned && !otherRepo && graftMode && canGraft(owned.worktree) && id !== activeId;
    // what the row carries when dragged to the chat: itself, for a row the `@` menu lists, which
    // is a worktree of this project. Main and the spare have no chat of their own to point at, and
    // the composer resolves no other project's rows.
    const carried =
      owned && owned.worktree.kind === "worktree" && !otherRepo
        ? { title: owned.worktree.title, branch: owned.worktree.branch }
        : null;
    // a landing op out from this row takes the dot's slot, and with it the row's word: the tip
    // and the line under the name say what the op is doing, not the state it covers
    const op = shipShown(w, shipping[id]?.op);
    const row = (
      <button
        key={id}
        type="button"
        className={cx(
          "row row-edge",
          owned ? "rail-item" : "row-quiet rail-disc-item",
          // a screen's rows are the work, read at arm's length, and the ones with nothing
          // happening step down a rung so the ones that matter stand out (rowQuiet)
          onScreen && rowQuiet(w, op) && "row-quiet",
          menuOpen && "menu-open",
          dropWt === id && "drop-over",
        )}
        // an archived worktree's page marks its own row, and the row underneath does not read as picked.
        // A screen marks none: the mark says which worktree the pane beside the rail is showing, and
        // the home screen is reached by leaving that worktree, with nothing beside it.
        data-state={rowState({
          current: !onScreen && id === activeId && !archivedPage && !notesPage,
          checked: sel.includes(id),
        })}
        // one tip per row, on the row: the dot's state in words with the dot restated beside it,
        // since the real one is at the far end of the row from where the tip sits. A tip per
        // element would swap fifty times as the mouse crosses the panel. Badges and the crashed
        // dot keep their own, since those are what a hover over them is asking about. A found
        // row's state is that nothing of ours runs there, or who holds it, and its path is its
        // detail; an owned row's lines are where the work stands (cardLines). Offline, the state
        // is whatever the daemon last said, and a tip restating it as live sat over a row painted
        // in the fault colour, a green "Running" over an orange dot: the tip names the fault
        // instead, with no dot, since there is no live state for one to restate.
        {...(owned
          ? tip(offline ? OFFLINE_LINE : shownLabel(w, op, asksSetup(repoOf(owned))), undefined, {
              placement: tipSide,
              card: true,
              aside: cardFigures(w),
              // main has no turn to recap: its lines say whether it is fresh. Another project's
              // first line says whose it is and why it is here, since the row's mark says only
              // the project; a row made from a piece of one of this project's says which
              detail: isLead(owned.worktree)
                ? leadLines(worktrees, archived, trunk, base)
                : [
                    ...(otherRepo
                      ? [origin ? guestLine(otherRepo.name, origin.worktree.title) : owedLine(otherRepo.name)]
                      : born
                        ? [bornLine(born)]
                        : []),
                    ...cardLines(owned),
                  ],
              dot: offline ? undefined : shownDot(w, op),
            })
          : tip(
              offline ? OFFLINE_LINE : w.locked ? `Held by ${w.lockReason ?? "another tool"}` : FOUND_LINE,
              undefined,
              {
                placement: tipSide,
                card: true,
                detail: wtDirLabel(w),
                // the lock takes the dot's seat in the row, so the tip has no dot to restate
                dot: offline || w.locked ? undefined : "discovered",
              },
            ))}
        data-wt={id}
        // the row dragged to the chat names its worktree by title, as the `@` menu does (carried)
        draggable={carries && carried !== null}
        onDragStart={
          carried !== null ? (e) => startCarry(e, { kind: "worktree", worktreeId: id, ...carried }) : undefined
        }
        onDragEnd={() => endCarry(store)}
        // a found row walks the found list, an owned one the worktrees above it (walkKey)
        onKeyDown={(e) => {
          if (graftMode) return;
          const ids = (owned ? worktrees : discovered).map((w) => w.id);
          walkKey(e, ids, id, "data-wt", (to) => dispatch({ a: "activate", id: to }));
        }}
        onClick={(e) => {
          // in graft mode the row you are on is the stock the others go onto, marked by its edge,
          // and has nothing to check; every other graftable row is a source to check or uncheck.
          // A shift-click on it opens the mode with nothing checked yet.
          if (owned && !otherRepo && (graftMode || e.shiftKey)) {
            if (id === activeId) setGraftMode(true);
            else toggleSel(owned);
          }
          // the lead is where new work is written, so a click on it puts the caret in its box; the
          // arrows above only select it, so a walk down the list keeps the keyboard on the list.
          // On a screen it is a plain selection: the draft opens on its own whenever the lead is
          // the row (withLauncher), and open-draft would reveal the chat dock, which is a layout
          // this frame cannot see and the other one would inherit.
          else if (onLead && !onScreen) dispatch({ a: "open-draft" });
          else {
            dispatch({ a: "activate", id });
            // a click lands on a row to read and reply, like the walks in app/keys.ts, and the press
            // already took the keyboard from any editor or terminal onto this button, so the
            // composer is always offered the caret. Not on touch: the screen just switched to the
            // chat, and a focused box would raise the keyboard over it.
            if (owned && !touch) dispatch({ a: "walked" });
          }
        }}
        {...cm.contextMenu(() => rowItems(w), id)}
      >
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: on touch the whole seat opens the menu the kebab in it opens, since the kebab shows on a hover that never comes; the row menu and the palette carry the same actions for the keyboard */}
        <span
          className="rail-gut"
          onClick={
            touch && !graftMode
              ? (e) => {
                  e.stopPropagation();
                  cm.openUnder(e.currentTarget, () => rowItems(w), id);
                }
              : undefined
          }
        >
          {showCheck ? (
            <input type="checkbox" className="rail-graft-check" checked={sel.includes(id)} readOnly tabIndex={-1} />
          ) : (
            !graftMode && (
              <>
                {/* at rest the column says how long since anyone sent something here, the time the
                    rail is sorted by; the kebab takes its seat while the row is lifted (rail.css).
                    The lead is never sent to, and its label already says what its click does, so
                    its column holds nothing until the kebab comes */}
                {owned && !onLead && <span className="rail-at row-dim">{ago(sentAt(owned.worktree))}</span>}
                {/* not .row-dim: it is only there while the row is lifted, and its three dots are the
                    thinnest mark in the column, so it takes the row's own colour rather than a tier
                    under it. Full size for the same reason: at the inline size the dots go hairline. */}
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: a control inside the row's button, which cannot nest one; the row menu and the palette carry the same actions for the keyboard until the row is restructured */}
                <span
                  className="rail-more"
                  {...tip("Actions")}
                  onClick={(e) => {
                    e.stopPropagation();
                    cm.openUnder(e.currentTarget, () => rowItems(w), id);
                  }}
                >
                  <Icon name="more" />
                </span>
              </>
            )
          )}
        </span>
        {onLead ? (
          // the row says what its click does, not which directory it is: the lead is never worked
          // in from here, so its name would be the one label on the list that is not the answer to
          // "what happens if I press this". The branch is the tip's lead.
          <span className="branch rail-main-label">
            <Icon name="plus" className="icon-inline" />
            new worktree
          </span>
        ) : (
          <span className={cx("branch", owned?.worktree.unnamed && "row-dim")}>
            {rowLabel(w, owned ? repoOf(owned) : null)}
          </span>
        )}
        {owned?.worktree.mode &&
          owned.worktree.mode !== DEFAULT_PERMISSION_MODE &&
          // the default says nothing; the others change what happens when you look away. ask and
          // plan wait for a person and take the held colour. auto waits for nothing, so it is the
          // word alone, a tier below the name.
          (owned.worktree.mode === "auto" ? (
            <span className="rail-badge row-dim" data-tip="auto mode: commands can leave the sandbox without asking">
              auto
            </span>
          ) : (
            <span className="rail-badge badge-mode" data-tip={`${owned.worktree.mode} mode: the agent waits for you`}>
              {owned.worktree.mode}
            </span>
          ))}
        {/* another project's name, in the dim tier before the counts: the one place the row says it
            is not this project's. No glyph; the name is the mark. */}
        {otherRepo && <span className="rail-guest row-dim">{otherRepo.name}</span>}
        {/* Ordered by how often a column is filled, rarest nearest the name: a leading empty column
            is not drawn and the name runs into its space, so the count few rows have is the one that
            costs the least. Ahead and dirty in colour, side by side: they are the two you act on.
            Behind is nearly always there and nearly always in the hundreds, so as a number it only
            says "stale", and it says that from the quiet tier, at the edge beside the equally quiet
            time. The columns say which count is which, so no glyph does. */}
        <span className="rail-counts">
          {cols.has("ahead") && (
            <span
              className="rail-count badge-ahead"
              data-tip={counts.ahead ? `${counts.ahead} ahead of ${base}` : undefined}
            >
              {counts.ahead ? `+${count(counts.ahead)}` : ""}
            </span>
          )}
          {cols.has("dirty") && !slid && (
            <span
              className="rail-count badge-dirty"
              data-tip={counts.dirty ? `${counts.dirty} uncommitted${onLead ? " on main" : ""}` : undefined}
            >
              {counts.dirty ? `~${count(counts.dirty)}` : ""}
            </span>
          )}
          {cols.has("behind") && (
            <span
              className="rail-count rail-behind row-dim"
              data-tip={
                counts.behind ? `${counts.behind} behind ${onLead ? "origin" : base}${onLead ? "" : asOf}` : undefined
              }
            >
              {counts.behind ? count(counts.behind) : ""}
            </span>
          )}
          {/* On a screen the time stands past the counts, the control column's seat on a desk, so it
              ends where an archived row's does and the times read down one edge. The lead is never
              sent to and keeps the seat empty, which holds its counts in their own columns. */}
          {onScreen && owned && <span className="rail-at row-dim">{onLead ? "" : ago(sentAt(owned.worktree))}</span>}
        </span>
        {(() => {
          // the background dot: a git op is work going on under the row that is not a turn, the
          // same thing that dot says of a command the agent sent to the background, and it finishes
          // on its own the same way. A mark of its own in the seat read as the agent at work; the
          // tip and the line under the name say which it is.
          if (op) return <span className="dot background" />;
          // held by another tool: that is its status, so the lock takes the dot's slot rather
          // than adding a column, and the hover on the row says who holds it
          if (w.locked)
            return (
              <span className="rail-glyph rail-lock row-dim">
                <Icon name="lock" className="icon-inline" />
              </span>
            );
          // hollow: git knows about it, toyon does not run it, so there is no activity to colour
          if (!owned) return <span className="dot discovered" />;
          // a red dot means a proc died, and the only thing anyone wants next is its log. The
          // dot is the click target because in the collapsed strip it is the whole row you
          // can see; offline the colour is the socket's, not the proc's, so it stays inert.
          const trouble = graftMode || offline ? null : procTrouble(w.procs);
          // the ring is a modifier, not a state: it rides on whatever the dot already says
          const unseen = w.unseen ? " unseen" : "";
          const state = dotClass(w);
          // The lead's seat in the strip is a plus: new work starts here, and the strip has no
          // other place to say so. The dot takes the seat back whenever it has something to say
          // (its server down, the daemon gone), and it is drawn underneath either way, since the
          // peek shows the dot, with the plus in the row's own label.
          if (onLead && !trouble && state !== "crashed" && !offline) {
            return (
              <>
                <span className={`dot ${state} rail-main-dot`} />
                <span className="rail-glyph rail-main-strip">
                  <Icon name="plus" />
                </span>
              </>
            );
          }
          if (!trouble || state !== "crashed") return <span className={`dot ${state}${unseen}`} />;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: a control inside the row's button, which cannot nest one; the row menu and the palette carry the same actions for the keyboard until the row is restructured
            <span
              className={`dot crashed clickable${unseen}`}
              {...tip(trouble.tip)}
              onClick={(e) => {
                e.stopPropagation();
                dispatch({ a: "activate", id });
                dispatch({ a: "term-stream", id, stream: trouble.stream });
              }}
            />
          );
        })()}
        {/* last in the row so it wraps onto a line of its own (rail.css); a tier below the name,
            and the row's seat lifts it with everything else standing there */}
        {onScreen && (
          <span className="rail-say row-dim">
            {rowLine(w, {
              needsSetup: asksSetup(owned ? repoOf(owned) : null),
              path: wtDirLabel(w),
              op,
            })}
          </span>
        )}
      </button>
    );
    if (!onScreen || !owned) return row;
    // the row's ground while it slides: the cell it uncovers at its end, with the rung's word in
    // it. Below the first rung the word is the first rung's, a tier down on the list's own ground,
    // so the hand sees what a longer drag would do; on a rung the cell takes the rung's colour and
    // the word is live, or stays dim while the verb is off (busy). Read, not pressed: letting go
    // is what does it (ui/slide.ts). The row menu carries the same verbs for a tap on the seat
    // and for the keyboard.
    const at = slide?.key === id ? slide.step : null;
    const rung = at === null ? null : ladderOf(w)[Math.max(0, at - 1)];
    const live = !!rung && at !== null && at > 0 && (rung.id === "more" || (!!rung.item && !rung.item.disabled));
    return (
      <div key={id} className="slide" data-row={id}>
        {row}
        {rung && (
          <span className="slide-verb" data-rung={live ? rung.id : undefined} aria-hidden="true">
            <span className="slide-word">{rung.label}</span>
            <Icon name={rung.icon} />
          </span>
        )}
      </div>
    );
  };

  // On touch the strip cannot peek, since nothing hovers it, so a tap on it is the pin: the drawer
  // opens into the layout and its own pin button closes it. A tap that lands on a row or a seat is
  // theirs and does not count; the ground between and under the rows is the strip's.
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard's way to open the rail is its chord, and the rows inside are buttons of their own
    <div
      ref={railRef}
      className={cx(
        "rail",
        // a screen is a drawer kept open: rail.css lists it beside hover, hold and the pin wherever
        // it draws one, so the sections and main's dot are the open drawer's here too
        onScreen && "rail-screen",
        // the peek is the strip's alone; a screen has no edge to unfurl from
        !onScreen && (graftMode || menu?.owner === "rail" || railPeek || dragHold) && "hold",
        quiet && "quiet",
        // a screen is pinned as well as being a screen: the peek's panel lifts over the docks
        // beside it, and on a screen that lift would put the list over the palette and every
        // picker, which open inside the same column
        (onScreen || railOpen) && "pinned",
        offline && "offline",
      )}
      // the docks row's width for the drawer; a screen's width is the window's (rail.css), and an
      // inline value here would outrank it
      style={width !== undefined && !onScreen ? ({ "--rail-width": `${width}px` } as CSSProperties) : undefined}
      onClick={
        touch && !onScreen && !railOpen
          ? (e) => {
              if (e.target instanceof Element && e.target.closest("button, .rail-gut")) return;
              dispatch({ a: "toggle-rail" });
            }
          : undefined
      }
      // a file in flight over the rail (springLoad.ts). Only a file: a files-tab row carries a
      // path of the worktree it was dragged from, which means nothing in another one. The drop
      // itself is the window's (useFileDrop): on a row it attaches there, elsewhere it goes on
      // to the chat the spring brought up.
      onDragOver={(e) => {
        if (!hasFiles(e.dataTransfer)) return;
        const id = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-wt]")?.dataset.wt : undefined;
        const w = id ? [...worktrees, ...discovered].find((x) => x.id === id) : undefined;
        if (!w || graftMode || w.id === activeId) return spring.over(null);
        const onLead = !onScreen && isOwned(w) && isLead(w.worktree);
        spring.over({ id: w.id, land: () => dispatch(onLead ? { a: "open-draft" } : { a: "activate", id: w.id }) });
      }}
      onDragLeave={spring.leave}
      onDrop={spring.end}
    >
      {/* the dots carry the socket's state, and every row's tip names it; the panel's own tip covers
          the ground between and under the rows, where the tooltip walks up to the nearest one */}
      <div className="rail-panel" data-tip={offline ? OFFLINE_LINE : undefined} data-tip-placement="follow">
        <div className="rail-list" ref={listRef}>
          {/* the lead is first on a desk, where its box is where new work is written. On a screen
              the bar's plus is that box, and the lead is not listed: a row that only says "new
              worktree" under a plus that does the same is one control twice */}
          {lead && !onScreen && railRow(lead)}
          {tasks.map(railRow)}
          {graftMode && (
            <div className="rail-graft">
              {(() => {
                // the row you are on takes the others: it keeps its agent, procs and port, and
                // the checked ones are merged into it and removed. Never a guest: it is another
                // project's, and the daemon refuses a graft across projects
                const target = worktrees.find(
                  (w) => w.worktree.id === activeId && canGraft(w.worktree) && !otherRepoOf(w),
                );
                const sources = sel.filter((id) => id !== target?.worktree.id);
                const names = sources
                  .map((id) => worktrees.find((w) => w.worktree.id === id)?.worktree.title ?? id)
                  .join(", ");
                // the count alone, no icon: the stock is the row marked current, and its name or a glyph
                // on the button pushed sync, remove and cancel off the rail's width
                return (
                  <Button
                    size="md"
                    tone="primary"
                    disabled={!target || sources.length === 0}
                    data-tip={
                      target
                        ? `Merge the checked worktrees into ${target.worktree.title} and remove them`
                        : "Select a worktree to graft onto"
                    }
                    onClick={() => {
                      if (!target) return;
                      if (
                        window.confirm(
                          `Graft ${names} onto ${target.worktree.title}?\n\nTheir branches are merged in, then their directories and branches are removed.`,
                        )
                      ) {
                        sock?.send({ t: "graft", targetId: target.worktree.id, sourceIds: sources });
                        cancelGraft();
                      }
                    }}
                  >
                    graft {sources.length}
                  </Button>
                );
              })()}
              <Button
                size="md"
                disabled={!sel.some((id) => (worktrees.find((w) => w.worktree.id === id)?.behind ?? 0) > 0)}
                data-tip="Pull main into every selected worktree that's behind"
                onClick={() => {
                  // the lead is never among them: it cannot be checked (canGraft)
                  for (const id of sel) {
                    const w = worktrees.find((x) => x.worktree.id === id);
                    if ((w?.behind ?? 0) > 0) shipOp(sock, dispatch, { t: "sync-main", worktreeId: id });
                  }
                  cancelGraft();
                }}
              >
                <Icon name="pull" className="icon-inline" /> sync
              </Button>
              <Button
                size="md"
                tone="danger"
                disabled={sel.length === 0}
                data-tip="Archive all selected worktrees; their chats and work are kept"
                onClick={() => {
                  if (
                    window.confirm(
                      `Archive ${sel.length} worktree(s)?\n\nTheir directories and branches go. The chats, commits and any uncommitted changes are kept, and each can be restored.`,
                    )
                  ) {
                    archiveWorktrees(sock, dispatch, sel);
                    cancelGraft();
                  }
                }}
              >
                archive…
              </Button>
              <IconButton icon="close" label="Cancel" hint="esc" onClick={cancelGraft} />
            </div>
          )}
          {/* Below every worktree row: the folded sections are hidden in the strip (see rail.css), so
              what appears when the panel opens pushes nothing anyone is aiming at. They read down
              the way a worktree of Toyon's ages, set aside with a draft and then archived. The
              archived rows whose box holds a draft come first, under their own heading: a note is
              why someone set the row aside, so it is listed whole, with no window. */}
          {!graftMode && drafts.length > 0 && (
            <>
              <button
                type="button"
                className="section-title section-row section-fold rail-disc-head"
                aria-expanded={draftsOpen}
                {...tip(
                  drafts.length === 1
                    ? "1 archived worktree with a draft in its box"
                    : `${drafts.length} archived worktrees with a draft in their boxes`,
                  undefined,
                  { placement: tipSide },
                )}
                onClick={() => dispatch({ a: "toggle-drafts" })}
                onKeyDown={(e) => headKey(e, draftsOpen, "toggle-drafts")}
              >
                <span className="rail-gut">
                  <Icon name="caret" className={cx("icon-inline disc-caret", !draftsOpen && "shut")} />
                </span>
                <span className="rail-label">drafts</span>
              </button>
              {draftsOpen && drafts.map((a) => archivedRow(a, drafts))}
            </>
          )}
          {!graftMode && rest.length > 0 && (
            <>
              <button
                type="button"
                className="section-title section-row section-fold rail-disc-head"
                aria-expanded={archOpen}
                {...tip(
                  `${rest.length} archived worktree${rest.length === 1 ? "" : "s"}, kept with ${rest.length === 1 ? "its chat" : "their chats"}`,
                  undefined,
                  { placement: tipSide },
                )}
                onClick={() => dispatch({ a: "toggle-archived" })}
                onKeyDown={(e) => headKey(e, archOpen, "toggle-archived")}
              >
                <span className="rail-gut">
                  <Icon name="caret" className={cx("icon-inline disc-caret", !archOpen && "shut")} />
                </span>
                <span className="rail-label">archived</span>
              </button>
              {archOpen && arch.shown.map((a) => archivedRow(a, arch.shown))}
              {/* the rest of the archive, in the palette that finds one by name: an archived row's
                  box with its seats blank, so the count starts where the names above it do */}
              {archOpen && arch.rest > 0 && activeRepoId && (
                <button
                  type="button"
                  className="row row-quiet rail-disc-item rail-arch-item"
                  {...tip("Find an older one by its name, branch or first message", undefined, {
                    placement: tipSide,
                  })}
                  onClick={() => dispatch({ a: "open", overlay: { kind: "chats", names: true } })}
                >
                  <span className="rail-gut" />
                  <span className="branch row-dim">{arch.rest} more</span>
                  <span className="dot" />
                </button>
              )}
            </>
          )}
          {/* Last, under everything Toyon made: these worktrees are someone else's. The rows are
              divs, not .rail-item buttons, so a shift-click never drags one into the graft
              selection. */}
          {!graftMode && discovered.length > 0 && (
            <>
              <button
                className="section-title section-row section-fold rail-disc-head"
                aria-expanded={discOpen}
                {...tip(
                  `${discovered.length} worktree${discovered.length === 1 ? "" : "s"} here that Toyon did not make`,
                  undefined,
                  { placement: tipSide },
                )}
                onClick={() => dispatch({ a: "toggle-discovered" })}
                onKeyDown={(e) => headKey(e, discOpen, "toggle-discovered")}
              >
                <span className="rail-gut">
                  <Icon name="caret" className={cx("icon-inline disc-caret", !discOpen && "shut")} />
                </span>
                <span className="rail-label">discovered</span>
              </button>
              {discOpen && discovered.map(railRow)}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
