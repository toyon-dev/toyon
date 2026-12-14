import { blackGroundOf } from "@toyon/shared";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useDispatch, useMachine, useSock, useStore } from "../state/context.tsx";
import { STORAGE } from "../state/keys.ts";
import { useActive, useActiveId, useActiveRow, useArchivedPage, useRows, useTheme } from "../state/selectors.ts";
import { activeWorktreeRepoId } from "../state/store.ts";
import { useFileDrop } from "../surfaces/chat/useIntake.ts";
import { PhoneFrame } from "../surfaces/phone/PhoneFrame.tsx";
import { applyTheme, bridgeThemeMsg, rememberDaylight } from "../theme.ts";
import { floats } from "../ui/floats.ts";
import { openOut } from "../ui/links.ts";
import { DeskFrame } from "./DeskFrame.tsx";
import { useChords } from "./keys.ts";
import { previewBus } from "./previewBus.ts";
import "./app.css";

const MRU_SUBSCRIPTIONS = 3;
/** how long a worktree stays on screen, with the window focused, before its unseen ring clears */
const SEEN_AFTER_MS = 2000;
/** how long the active worktree stays put before the daemon is told this tab is looking at it:
 * the same idea as `SEEN_AFTER_MS`, shorter because it only has to skip the rows a keyboard walk
 * passes through, each of which would otherwise boot a dev server */
const VIEW_AFTER_MS = 200;
/** the least time between recounts on coming back to the window */
const RECOUNT_AFTER_MS = 5000;

/** the app-wide effects, and which frame draws the window; every surface reads its own state
 * through selectors, and each frame the layout state only it uses */
export function App() {
  const dispatch = useDispatch();
  const sock = useSock();
  // what this machine remembers of itself: the selection, the sections; the layout and the rail
  // are the window's, whichever machine it shows
  const machine = useMachine();
  const { storage } = machine;
  const activeId = useActiveId();
  const activeRepoId = useStore((s) => s.activeRepoId);
  const active = useActive();
  const activeRow = useActiveRow();
  const connected = useStore((s) => s.connected);
  const daylight = useStore((s) => s.daylight);
  const daylightUntil = useStore((s) => s.daylight?.until ?? 0);
  const archivedPage = useArchivedPage();
  const notesPage = useStore((s) => s.notesPage);
  const version = useStore((s) => s.version);
  const railOpen = useStore((s) => s.railOpen);
  const chatSide = useStore((s) => s.chatSide);
  const layouts = useStore((s) => s.layouts);
  const lastActive = useStore((s) => s.lastActive);
  const discoveredOpen = useStore((s) => s.discoveredOpen);
  const archivedOpen = useStore((s) => s.archivedOpen);
  const draftsOpen = useStore((s) => s.draftsOpen);
  const committedShut = useStore((s) => s.committedShut);
  const turnOpen = useStore((s) => s.turnOpen);
  const treeOpen = useStore((s) => s.treeOpen);
  const theme = useTheme();
  const previewing = useStore((s) => s.previewTheme !== null);
  const openUrl = useStore((s) => s.openUrl);
  const rows = useRows();

  // the stack every float registers in: it decides which float a press or a key belongs to, and
  // closes the ones it does not
  useEffect(() => floats.install(window), []);

  // the daemon streams only subscribed worktrees. Keep the last few visited subscribed so their
  // previews still reload after an agent turn while hidden and switching back is instant; drop
  // the oldest beyond that. A reconnect re-subscribes the whole set.
  const subsRef = useRef<string[]>([]);
  // a subscribe says how much of the chat this page holds, so the backfill is the rest alone
  const subscribeTo = useCallback(
    (id: string) => sock?.send({ t: "subscribe", worktreeId: id, since: machine.since(id) }),
    [sock, machine],
  );
  useEffect(() => {
    // any row, owned or found: a found worktree streams nothing but its git status, and that is
    // what its badges and the changes panel read
    if (!sock || !connected || !activeId) return;
    const mru = [activeId, ...subsRef.current.filter((id) => id !== activeId)];
    for (const gone of mru.splice(MRU_SUBSCRIPTIONS)) sock.send({ t: "unsubscribe", worktreeId: gone });
    // only the newcomer needs a subscribe (and its backfill); the others have been streaming all along
    if (!subsRef.current.includes(activeId)) subscribeTo(activeId);
    subsRef.current = mru;
  }, [activeId, connected, sock, subscribeTo]);
  // a reconnect is a new socket: it knows nothing, so re-assert the whole set
  useEffect(() => {
    if (!sock || !connected) return;
    for (const id of subsRef.current) subscribeTo(id);
  }, [connected, sock, subscribeTo]);
  // Looking is what keeps a worktree's dev servers running, and what wakes them: the daemon hears
  // which worktree this tab shows, and none while the tab is hidden. A subscription is not a look
  // (the last few rows stay subscribed so their streams are warm), and a look at a new row waits a
  // moment, so a walk through the rail does not boot a server per row passed. A hidden tab, and a
  // new socket, say so at once. Hidden worktrees still reload after a turn: the turn's hold keeps
  // an awake one up, and an asleep one has no frame to reload.
  const viewedRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!sock || !connected) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tell = () => {
      const id = document.visibilityState === "visible" ? activeId : null;
      sock.send({ t: "view", worktreeId: id });
      viewedRef.current = id;
    };
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(tell, VIEW_AFTER_MS);
    };
    if (viewedRef.current === undefined || viewedRef.current === activeId || document.visibilityState !== "visible") {
      tell();
    } else {
      settle();
    }
    const onVisibility = () => (document.visibilityState === "visible" ? settle() : tell());
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activeId, connected, sock]);
  // Worktrees that disappeared drop out of the set, and the daemon hears it: its set is per socket
  // and outlives the worktree, so an archived one this tab had looked at would still count as
  // subscribed there, and the subscribe its archived page sends under the same id would be taken
  // for a repeat and get no backfill, leaving the page's chat empty until it was left and reopened.
  // Ahead of the page's effect, so a page already up when its row goes subscribes after this lets go.
  useEffect(() => {
    const alive = new Set(rows.map((w) => w.id));
    const gone = subsRef.current.filter((id) => !alive.has(id));
    if (gone.length === 0) return;
    subsRef.current = subsRef.current.filter((id) => alive.has(id));
    if (!sock || !connected) return;
    for (const id of gone) sock.send({ t: "unsubscribe", worktreeId: id });
  }, [rows, connected, sock]);
  // An archived worktree's page reads its chat over the same stream, under the id the worktree
  // comes back with. The subscription goes with the page: the page closes as the restored row is
  // listed, so the row's own subscribe above is a new one and gets the live backfill. Left in the
  // set, a restore would find itself already subscribed and get nothing.
  const archivedId = archivedPage?.id ?? null;
  // The page of a row this tab is still archiving is up over a worktree the daemon still lists.
  // One the set holds is streaming already, the agent's last words included, and that subscription
  // is the row's: taken here, a refused archive would hand back a row that hears nothing. The
  // row leaving runs this again, and that subscribe is answered from the archive, with what git
  // kept for the changes panel.
  const archivedGoing = useStore((s) => archivedId !== null && s.archiving.includes(archivedId));
  useEffect(() => {
    if (!sock || !connected || !archivedId) return;
    if (archivedGoing && subsRef.current.includes(archivedId)) return;
    subscribeTo(archivedId);
    return () => sock.send({ t: "unsubscribe", worktreeId: archivedId });
  }, [archivedId, archivedGoing, connected, sock, subscribeTo]);

  const pageName = notesPage ? "Release notes" : (archivedPage?.title ?? activeRow?.name ?? null);
  useEffect(() => {
    document.title = pageName ? `${pageName} · Toyon` : "Toyon";
  }, [pageName]);

  // Looking at a worktree clears the rail's unseen ring: whichever way you got here (a rail click,
  // ⌘1-9, the palette), you are looking at it now. Looking takes a moment, not an instant, so a
  // walk with ⌥↓ that passes through a row leaves its ring for later. Focus is the other condition,
  // and it is what makes the ring worth having: a turn ending while the tab sits in the background
  // must still be there when you come back, even on the worktree you happened to leave selected.
  // A row marked unread while on screen is held (`unreadHold`), or the moment would undo the mark.
  const unseen = !!active?.unseen;
  const held = useStore((s) => s.unreadHold !== null && s.unreadHold === s.activeId);
  useEffect(() => {
    if (!sock || !activeId || !unseen || held) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const looking = () => document.visibilityState === "visible" && document.hasFocus();
    const arm = () => {
      clearTimeout(timer);
      if (!looking()) return;
      timer = setTimeout(() => {
        if (looking()) sock.send({ t: "seen", worktreeId: activeId });
      }, SEEN_AFTER_MS);
    };
    const disarm = () => clearTimeout(timer);
    arm();
    window.addEventListener("focus", arm);
    window.addEventListener("blur", disarm);
    return () => {
      disarm();
      window.removeEventListener("focus", arm);
      window.removeEventListener("blur", disarm);
    };
  }, [sock, activeId, unseen, held]);

  // Files edited in another app while this window was behind it are news the rail cannot hear on
  // its own: its counts move on toyon's events. Coming back recounts the project's rows and re-reads
  // its open changes lists, at most once every few seconds, since a focus bounce through a dialog is
  // not a trip away.
  const recountedAt = useRef(0);
  // the row on screen is another project's when it is a guest of this rail: its counts are recounted too
  const rowRepoId = useStore((s) => activeWorktreeRepoId(s));
  useEffect(() => {
    if (!sock || !connected || !activeRepoId) return;
    const onFocus = () => {
      if (Date.now() - recountedAt.current < RECOUNT_AFTER_MS) return;
      recountedAt.current = Date.now();
      sock.send({ t: "refresh-git", repoId: activeRepoId });
      if (rowRepoId && rowRepoId !== activeRepoId) sock.send({ t: "refresh-git", repoId: rowRepoId });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [sock, connected, activeRepoId, rowRepoId]);

  // the token the screen is painted in: the canvas and a phone's status bar stand on it (theme.ts),
  // and it is kept for this tab alone, so a reload comes up in the colour of the screen it returns
  // to, since the page paints it before this bundle runs (index.html). A fresh tab has none and
  // opens the list, whose colour the page knows by itself.
  const ground = useStore((s) => (s.frame === "phone" && s.screen === "home" ? "surface1" : "surface0"));
  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE.ground, ground);
    } catch {}
  }, [ground]);
  // what this window paints: the selected theme (or the picker's live preview), stood on black on a
  // phone that asked for it. The switch is this browser's, so the desk never sees it, and the
  // theme itself, shared with every window the daemon serves, is left as chosen
  const phone = useStore((s) => s.frame === "phone");
  const black = useStore((s) => s.blackGround);
  const painted = useMemo(() => (phone && black ? blackGroundOf(theme) : theme), [phone, black, theme]);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE.blackGround, black ? "1" : "0");
    } catch {}
  }, [black]);
  // previews get the accent for their overlays
  useEffect(() => {
    // a picker preview paints but is not remembered: a crash mid-browse must not adopt it
    // painted is the theme itself unless black changed it: a light theme stays as it is
    applyTheme(painted, { remember: !previewing, ground, black: painted !== theme });
    previewBus.broadcast(bridgeThemeMsg(painted));
  }, [painted, theme, previewing, ground]);

  // Where the sun is has no media query behind it: the zone table lives in the daemon, so the shell
  // asks. It asks for every mode, not only the one that follows daylight, because the picker's row
  // says which way it is leaning before you choose it.
  const askZone = useCallback(() => {
    sock?.send({ t: "zone", tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
  }, [sock]);
  useEffect(() => {
    if (!connected) return;
    askZone();
    // a laptop shut at midnight fires its timeout whenever it wakes, which is the wrong minute and
    // possibly the wrong day; coming back to the tab is the signal that can be trusted
    const wake = () => {
      if (document.visibilityState === "visible") askZone();
    };
    document.addEventListener("visibilitychange", wake);
    return () => document.removeEventListener("visibilitychange", wake);
  }, [connected, askZone]);
  useEffect(() => {
    if (!connected || daylightUntil <= Date.now()) return;
    // a second past it, so the daemon is answering about the side we have crossed onto
    const timer = setTimeout(askZone, daylightUntil - Date.now() + 1000);
    return () => clearTimeout(timer);
  }, [connected, daylightUntil, askZone]);
  // carried forward so tomorrow's first paint knows which side of the boundary it is on
  useEffect(() => {
    if (daylight && daylight.until > 0) rememberDaylight(daylight);
  }, [daylight]);

  useEffect(() => {
    if (activeId) storage.set(STORAGE.active, activeId);
  }, [activeId, storage]);
  // the version this page ran, for the page after the next update to say what changed. Once per
  // load in practice: a later hello naming another version reloads the serving machine's page
  // (machine.ts), and the reload reads this back as `ranBefore`.
  useEffect(() => {
    if (version) storage.set(STORAGE.version, version);
  }, [version, storage]);
  // kept for this tab alone, so a reload comes back to the row it was reading and a fresh launch
  // opens the list. The desk moves `screen` without drawing it, so only the phone writes.
  const phoneRow = useStore((s) => (s.frame === "phone" ? s.screen !== "home" : null));
  useEffect(() => {
    if (phoneRow !== null) storage.session.set(STORAGE.phoneRow, phoneRow ? "1" : "0");
  }, [phoneRow, storage]);
  useEffect(() => {
    if (activeRepoId) storage.set(STORAGE.repo, activeRepoId);
  }, [activeRepoId, storage]);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE.rail, railOpen ? "1" : "0");
    } catch {}
  }, [railOpen]);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE.chatSide, chatSide);
    } catch {}
  }, [chatSide]);
  // the panel layout is per project: a reload comes back to the one this project was left in
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE.layouts, JSON.stringify(layouts));
    } catch {}
  }, [layouts]);
  // and so is the selected worktree: switching projects after a reload lands where you left that
  // one, not on its main
  useEffect(() => {
    storage.set(STORAGE.lastActive, JSON.stringify(lastActive));
  }, [lastActive, storage]);
  // so is an opened discovered section: it is collapsed by default, and re-collapsing it on every
  // reload would make the one repo where you are watching stray worktrees the most annoying one
  useEffect(() => {
    storage.set(STORAGE.discoveredOpen, JSON.stringify(discoveredOpen));
  }, [discoveredOpen, storage]);
  // and so is the archived section, for the same reason
  useEffect(() => {
    storage.set(STORAGE.archivedOpen, JSON.stringify(archivedOpen));
  }, [archivedOpen, storage]);
  useEffect(() => {
    storage.set(STORAGE.draftsOpen, JSON.stringify(draftsOpen));
  }, [draftsOpen, storage]);
  // and a folded committed section, which would otherwise unfold over the work on every reload
  useEffect(() => {
    storage.set(STORAGE.committedShut, JSON.stringify(committedShut));
  }, [committedShut, storage]);
  // and an opened last turn section, for whoever reads the turn and not the pile
  useEffect(() => {
    storage.set(STORAGE.turnOpen, JSON.stringify(turnOpen));
  }, [turnOpen, storage]);
  // the folders opened by hand in each files tab: a reload comes back to the tree as it was left
  useEffect(() => {
    storage.set(STORAGE.treeOpen, JSON.stringify(treeOpen));
  }, [treeOpen, storage]);

  useChords();
  // only the chat panel attaches a dropped file, but the drag is intercepted app-wide: the
  // browser's own answer to a stray file drop is to navigate the tab to it, session and all
  useFileDrop();

  // the page a land left for the person to finish on (the compare page, where no `gh` could open
  // the PR), once: the ref keeps a re-run of the effect from opening it twice
  const openedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!openUrl || openedRef.current === openUrl) return;
    openedRef.current = openUrl;
    openOut(openUrl);
    dispatch({ a: "opened-url" });
  }, [openUrl, dispatch]);

  // The frame, decided in app/phone.ts and read here. Two of them, because the phone's is not the
  // desk's with rules turned off: the docks measure siblings, the rail's peek is an overlay sized
  // to the row it covers, and the centre holds a live iframe per worktree visited. None of that
  // reflows into one column. Each frame keeps the state only it uses, so neither pays for the other.
  const frame = useStore((s) => s.frame);
  return frame === "phone" ? <PhoneFrame /> : <DeskFrame />;
}
