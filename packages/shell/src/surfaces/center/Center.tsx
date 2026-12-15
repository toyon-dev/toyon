import { APP_PAGE_EVENT, type AppPageNote, accentOf, isBusy, isLead, isOwned, parseBridgeMsg } from "@toyon/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { previewBus } from "../../app/previewBus.ts";
import { nextSeq } from "../../state/actions/file.ts";
import {
  useDispatch,
  useMachine,
  useMachines,
  useSock,
  useStore,
  useStoreInstance,
  useUrls,
} from "../../state/context.tsx";
import { STORAGE } from "../../state/keys.ts";
import { openSource } from "../../state/openSource.ts";
import {
  useActive,
  useActiveId,
  useActiveRepoNeedingSetup,
  useActiveRow,
  useArchivedPage,
  useBare,
  useCentreStream,
  useChatCentred,
  useFirstWait,
  useFirstWaitSent,
  useGreenfield,
  useHasPage,
  useLocalField,
  useNewProject,
  usePreviewId,
  useRows,
  useTheme,
} from "../../state/selectors.ts";
import { rowById, rowHasPage, worktreeById, zenShowsFile } from "../../state/store.ts";
import { bridgeThemeMsg } from "../../theme.ts";
import { cx } from "../../ui/cx.ts";
import { useDragResize, usePersisted } from "../../ui/hooks.ts";
import { hasToken } from "../../ws.ts";
import { type AgentFrame, createAgentPages, isAgentPage } from "./agentPage.ts";
import { createAsks } from "./asks.ts";
import { createHolds, LEFT_APP, NO_FRAMES, NO_PAGE, NO_PORT, NO_ROOM, NOT_RUNNING, OTHER_MACHINE } from "./hold.ts";
import { Mark } from "./Mark.tsx";
import { outlined, shootPick } from "./pickShot.ts";
import { ReleaseNotes } from "./ReleaseNotes.tsx";
import { keyboardBack } from "./seat.ts";
import { TerminalView } from "./TerminalView.tsx";
import { terminalUp } from "./terminalView.ts";

/** How long after a turn ends its preview is reloaded, or its frame put up: long enough for a
 * backend's --watch restart to settle first. */
const AFTER_TURN_MS = 1200;

/** The box an agent's own page is laid out in when the centre has none to copy: a pane has the
 * whole of it, and a frame in there measures nothing. A desk's worth of page. */
const AGENT_PAGE_BOX = { width: 1280, height: 800 };
/** how long a page a person was typing in has to take the keyboard back onto its own field
 * before the frame is given it with nothing focused: a message there and a focus back */
const REGAIN_WAIT_MS = 80;
/** How long a frame put up ahead of a press stays laid out once its page has loaded: time for
 * the app to render and fetch at the size it will be seen at. After that it is not displayed,
 * which is the state a browser stops drawing a frame in, and showing it is a frame's work. */
const WARM_SETTLE_MS = 1500;

/** read once at load (the token arrives in the URL fragment); calling it during render would write storage */
const HAS_TOKEN = hasToken();
/** How long a preview frame stays mounted after its worktree stops being the one shown. Kept a
 * while so switching back is instant; not for good, because a hidden page that polls its API is
 * still knocking on the proxy, and a knock is what keeps a worktree from sleeping. Remounting
 * costs a flash, not a boot: the server is up, and the frame opens on the page it was on. */
const HIDDEN_FRAME_MS = 2 * 60_000;

/** a preview frame the centre has up: its worktree, and the route it was opened at. The route is
 * fixed at mount: a frame's src is set from it, and setting a src navigates, so following the
 * page live would reload the app on every route it moved to */
interface MountedFrame {
  id: string;
  path: string;
}

/** navigate a frame to its own src again: setting the attribute navigates even when the value is
 * unchanged, which is the one reload that reaches a document with no bridge in it */
function renavigate(el: HTMLIFrameElement | undefined) {
  el?.setAttribute("src", el.src);
}
/** How long the app on screen stays there for the copy taking its place, while that one's frame is
 * still blank. Long enough for a server that is already up to answer, short enough that one which
 * never will gives way to the boot pane that says what its procs are doing. */
const CARRY_MS = 8_000;

/** the address a route of a preview opens at, or null for a route that leaves the preview's
 * origin (`//host`, `/\host`): the daemon refuses those, and this is the second lock */
function routeUrl(path: string, base: string): string | null {
  try {
    const url = new URL(path, base);
    return url.origin === new URL(base).origin ? url.href : null;
  } catch {
    return null;
  }
}

import { appPointer, inMacApp } from "../../app/macApp.ts";
import { previewsGated, useGrantedUrls } from "../../state/previewGrant.ts";
import { View } from "../../ui/View.tsx";
import { ChatPanel } from "../chat/ChatPanel.tsx";
import { attachShot, fadeFileDrag, fileDrop, noteFileDrag, plainDrop } from "../chat/useIntake.ts";
import { DesignPane } from "../design/DesignPane.tsx";
import { EditorPane } from "../editor/EditorPane.tsx";
import { Overlays } from "../overlays/Overlays.tsx";
import { TerminalPane } from "../terminal/TerminalPane.tsx";
import { chord, pageErrorText, previewPorts, previewUrl, relFile } from "../util.ts";
import { Boot } from "./Boot.tsx";
import { FirstWait } from "./FirstWait.tsx";
import { carriedFrame, FRAME_ALLOW, mayFrame, mountPath, NO_PORT_TEXT, seenFrame, shownFrame } from "./frames.ts";
import { Greenfield } from "./Greenfield.tsx";
import { Import } from "./Import.tsx";
import { LostPage } from "./LostPage.tsx";
import { type LostFrames, lostAfter, lostPicture, without } from "./lost.ts";
import { NewProject } from "./NewProject.tsx";
import { Setup } from "./Setup.tsx";
import { useSizeReadout } from "./sizeReadout.ts";
import { UpdatedCard } from "./UpdatedCard.tsx";
import { useMark } from "./useMark.ts";
import { waitingText } from "./waiting.ts";
import "./center.css";
import { wantsLinks } from "../../state/links.ts";
import { VisitTracker } from "../../state/visits.ts";
import { useOnChange } from "../../ui/hooks.ts";

/** the centre: one persistent iframe per visited worktree (switching is a display toggle,
 * so each preview keeps its app state + HMR socket while hidden), the editor pane, and the overlays */
/** `onRoot`: the column's own element, for the App to hand the top bar, which places its cluster over it.
 * `fileHead`: the seat the top bar keeps for the open file's head while zen has given the window
 * to the file and the bar is the window's title strip; null whenever it keeps none */
export function Center({
  onRoot,
  fileHead,
}: {
  onRoot: (el: HTMLDivElement | null) => void;
  fileHead: HTMLElement | null;
}) {
  const centerRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useCallback(
    (el: HTMLDivElement | null) => {
      centerRef.current = el;
      onRoot(el);
    },
    [onRoot],
  );
  const dispatch = useDispatch();
  const store = useStoreInstance();
  const sock = useSock();
  // a preview settling on a page counts toward the route bar's list; the tracker decides when. One
  // for the component's life, reading the socket through a ref, so a reconnect keeps what was sent.
  const sockRef = useRef(sock);
  sockRef.current = sock;
  const [visits] = useState(
    () =>
      new VisitTracker(
        (worktreeId, path, title) => {
          sockRef.current?.send({ t: "visit", worktreeId, path, title });
          // an app no scan could read offers its pages as links: gather this page's while it is on screen
          if (wantsLinks(store.getState().local[worktreeId]?.pages)) previewBus.post(worktreeId, { type: "links" });
        },
        (worktreeId, path, title) => sockRef.current?.send({ t: "page-title", worktreeId, path, title }),
      ),
  );
  useEffect(() => () => visits.dispose(), [visits]);
  const rows = useRows();
  const activeId = useActiveId();
  const active = useActive();
  const connected = useStore((s) => s.connected);
  const heard = useStore((s) => s.heard);
  const standing = useStore((s) => s.recalledAt !== null);
  const connectFailure = useStore((s) => s.connectFailure);
  const remote = useStore((s) => s.remote);
  const { host } = useUrls();
  const machine = useMachine();
  const machines = useMachines();
  const editor = useStore((s) => s.editor);
  // an empty project asks what to build before it asks how to start; the panes a previous project
  // left open (a project never laid out adopts what is on screen) hide, not close, until then, and
  // on the new-project view before it
  const greenfield = useGreenfield();
  const newProject = useNewProject();
  // the release notes take the centre over every view but the new-project one
  const notesPage = useStore((s) => s.notesPage);
  const bare = useBare();
  const termOpen = useStore((s) => s.layout.term) && !bare;
  // The terminal pane is keyed by worktree, so choosing another row remounts it. Its terminal takes
  // the keyboard only when the pane is asked for (opened, or ⌘J and "open a shell here" on one
  // already open), never when a switch carries an open pane along: the caret stays where the switch left
  // it, in the composer after a draft's first send. Both are read against the last commit.
  const focusTerm = useStore((s) => s.focusTerm);
  const termShown = useRef(false);
  const termAsked = useRef(focusTerm);
  const termOpened = !termShown.current || focusTerm !== termAsked.current;
  useEffect(() => {
    termShown.current = termOpen && !!activeId;
    termAsked.current = focusTerm;
  });
  // set up on purpose with nothing to run: no page will come, so the chat is what the centre shows
  const chatCentred = useChatCentred();
  // a first project's first message, sent and waiting on its agent's login: the page that says
  // so stands where this row's status line would
  const firstWait = useFirstWait();
  const waitingSent = useFirstWaitSent() ? firstWait : null;
  // a command in a terminal where the page would be: its stream is the centre's
  const termStream = useCentreStream();
  // the design pane outlines what it lists in the page, and a centre that is a chat or a terminal
  // has none
  const hasPage = useHasPage();
  const designOpen = useStore((s) => s.layout.design) && !bare && hasPage;
  const reloadReq = useStore((s) => s.reloadReq);
  const theme = useTheme();
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const zen = useStore((s) => s.zen);
  const zenFile = useStore(zenShowsFile);
  // a file held over the centre: it opens here, and the area says so
  const dropOver = useStore((s) => s.dragFiles?.at === "centre");
  const zenRef = useRef(zen);
  zenRef.current = zen;
  const log = useLocalField(activeId, "log");
  const incompatible = useStore((s) => s.incompatible);
  const needsSetup = useActiveRepoNeedingSetup();
  // reopened from settings / the palette for a repo that is already configured
  const reopened = useStore((s) =>
    s.overlay?.kind === "setup"
      ? (s.repos.find((r) => r.id === (s.overlay as { repoId: string }).repoId) ?? null)
      : null,
  );
  // once asked, the setup pane waits for the agent to put something in the tree before asking how
  // to start it: the pane that came back mid-turn would be a form over a directory still being
  // written. Reopened by hand is always shown.
  const treeEmpty = active?.worktree.empty === true;
  const busy = isBusy(active?.agent);
  // Not over a first message still waiting on its agent's login: the agent refused it and went
  // quiet, which is not the project having something to set up, and the page that holds the
  // login is what the person is in the middle of.
  const forcedSetup = needsSetup && !treeEmpty && !busy && !waitingSent ? needsSetup : null;
  const setupRepo = forcedSetup ?? reopened;
  // a clone being watched takes the centre too: same reason as the setup pane, in that the
  // project it belongs to cannot show one yet
  const watching = useStore((s) => s.pending.find((p) => p.id === s.activeImportId) ?? null);

  const [mounted, setMounted] = useState<readonly MountedFrame[]>([]);
  const mountedIds = useMemo(() => mounted.map((f) => f.id), [mounted]);
  const frameRefs = useRef(new Map<string, HTMLIFrameElement>());
  // each preview's origin: the only target we post to and the only sender we accept for that frame
  const originRefs = useRef(new Map<string, string>());
  // Which frames have something on them: the `loaded` their bridge sends for each page. Not the
  // store's `page.url`, which outlives the frame it was read from, while a frame that came down and
  // went back up is blank again until its app answers. State, not a ref: the frame that has just
  // painted is the one to show, and nothing else here would re-render to show it.
  const [loadedFrames, setLoadedFrames] = useState<readonly string[]>([]);
  // Frames whose last navigation brought no bridge: Chrome's own page for a port that refused
  // (the proxy was down for a restart, and the app inside reloaded itself into the gap), or a
  // document the proxy could not inject into. Nothing in there hears a message, so the reload the
  // bridge would run has to be the src set again, which navigates even when the string is the
  // same. A hello clears the mark; a `load` with no hello since the last one sets it. The order of
  // the two is not fixed (the hello is a message task, the load an event task), so the hello is
  // remembered until the load that follows it consumes it.
  const deadFrames = useRef(new Set<string>());
  const helloSinceLoad = useRef(new Set<string>());
  // Frames the Mac app says went to a page that did not load (lost.ts): its window draws nothing
  // in one, so the centre says what happened in its place. State, since the centre is what shows it.
  const [lost, setLost] = useState<LostFrames>({});
  const lostRef = useRef(lost);
  lostRef.current = lost;
  // the frame whose page a person can see (frames.ts), as its page was last told
  const seenRef = useRef<string | null>(null);
  // the frame held to be drawn (hold.ts): its page is told it is on screen for as long, whether
  // or not it is the one a person can see, since a page that streams its picture stops when hidden
  const drawnRef = useRef<string | null>(null);

  // navigate a dead frame again: on another machine with a fresh code, since the one in its
  // address was spent by the request that opened it
  // what the pages are asked and have yet to answer: the elements under a mark, a picture
  const asks = useRef(
    createAsks(
      (id, msg) => previewBus.post(id, msg),
      (id) => frameRefs.current.get(id),
      appPointer() ?? undefined,
    ),
  );
  // The frame held for a picture (hold.ts): a worktree's own, kept laid out whether or not it is
  // the one on screen and put up when it is down. A fresh object for each hold, so the effect
  // that answers "is it up" runs for a frame held twice in a row.
  const [hold, setHold] = useState<{ id: string } | null>(null);
  const heldId = hold?.id ?? null;
  const heldRef = useRef<string | null>(null);
  heldRef.current = heldId;
  // frames whose time hidden ran out while they were held: they come down when let go
  const overdue = useRef(new Set<string>());
  const areaHiddenRef = useRef(false);
  const storeRef = useRef(store);
  storeRef.current = store;
  const hostRef = useRef(host);
  hostRef.current = host;
  /** why this tab has no page of a worktree at all, whichever frame would show it */
  const noPage = useRef((id: string): string | null => {
    const s = storeRef.current.getState();
    const row = rowById(s, id);
    if (!row || !isOwned(row) || !rowHasPage(s, id)) return NO_PAGE;
    if (!row.procs.some((p) => p.status === "running")) return NOT_RUNNING;
    // no address here to put a frame up at, and the wait for one would end with no reason
    return previewUrl(id, previewPorts(row), s.remote, hostRef.current) === null ? NO_PORT : null;
  });
  // The agents' own pages (agentPage.ts): a second frame on a worktree's preview, in a holder of
  // its own under everything the centre shows. Not in the centre's area, which is not displayed
  // while a pane has its whole height: a frame in there measures nothing, and an agent at work
  // would be stopped by a file the person opened. Each is laid out at the size the centre had
  // when it went up and keeps it, so a point the agent read off a picture stays good while the
  // person moves a pane or the window.
  const [agentFrames, setAgentFrames] = useState<readonly AgentFrame[]>([]);
  const agentBoxes = useRef(new Map<string, { width: number; height: number }>());
  /** the worktree each agent's frame is of, by the frame's key */
  const agentOf = useRef(new Map<string, string>());
  const framesBox = useRef<HTMLDivElement | null>(null);
  const agentPages = useRef(
    createAgentPages({
      refuse: (id) => noPage.current(id),
      put: (frames) => {
        const box = framesBox.current;
        const room = box && box.clientWidth > 0 && box.clientHeight > 0;
        agentOf.current = new Map(frames.map((f) => [f.key, f.id]));
        for (const key of [...agentBoxes.current.keys()]) if (!agentOf.current.has(key)) agentBoxes.current.delete(key);
        for (const f of frames) {
          if (agentBoxes.current.has(f.key)) continue;
          agentBoxes.current.set(f.key, room ? { width: box.clientWidth, height: box.clientHeight } : AGENT_PAGE_BOX);
        }
        setAgentFrames(frames);
      },
      go: (key, path) => previewBus.post(key, path === null ? { type: "reload" } : { type: "navigate", path }),
    }),
  );
  const holds = useRef(
    createHolds({
      refuse: (id) => {
        const why = noPage.current(id);
        if (why) return why;
        // nothing in such a frame hears the ask, and the wait for it would end with no reason
        const gone = lostRef.current[id];
        if (gone) return lostPicture(gone);
        if (deadFrames.current.has(id)) return LEFT_APP;
        return areaHiddenRef.current ? NO_ROOM : null;
      },
      put: (id) => setHold(id ? { id } : null),
      drawn: (id, on) => {
        drawnRef.current = on ? id : null;
        // Only the end is said here. A frame that is not displayed measures nothing, and a page
        // told it is on screen before it has a box may not draw: its page says when it is laid
        // out (`laid`, below), and is told then. The page a person can see stays on screen.
        if (!on && seenRef.current !== id) previewBus.post(id, { type: "visible", on: false });
      },
    }),
  );

  const reopen = useRef((id: string) => renavigate(frameRefs.current.get(id)));
  useEffect(() => {
    previewBus.post = (id, m) => {
      if (m.type === "reload" && deadFrames.current.has(id)) return reopen.current(id);
      frameRefs.current.get(id)?.contentWindow?.postMessage({ __toyon: true, ...m }, originRefs.current.get(id) ?? "*");
    };
    previewBus.broadcast = (m) => {
      for (const [id, f] of frameRefs.current)
        f.contentWindow?.postMessage({ __toyon: true, ...m }, originRefs.current.get(id) ?? "*");
    };
    previewBus.marked = asks.current.marked;
    previewBus.shot = asks.current.shot;
    previewBus.press = asks.current.press;
  }, []);

  // what the Mac app says of the frames and of the windows it showed pages in
  useEffect(() => {
    if (!inMacApp()) return;
    const frameOf = (home: string) => {
      // An agent's page is a second frame on the same origin, and the app names a frame by its
      // origin alone: what it says is taken to be of the frame the person has.
      for (const [id, origin] of originRefs.current) if (origin === home && !isAgentPage(id)) return id;
      return null;
    };
    const onNote = (e: Event) => {
      const note = (e as CustomEvent<AppPageNote>).detail;
      // whatever a blank preview was waiting on (a sign-in, most of all) may be done now
      if (note.t === "window-closed") for (const id of Object.keys(lostRef.current)) reopen.current(id);
      else setLost((l) => lostAfter(l, note, frameOf));
    };
    window.addEventListener(APP_PAGE_EVENT, onNote);
    return () => window.removeEventListener(APP_PAGE_EVENT, onNote);
  }, []);

  // attribute bridge messages to their worktree via event.source, validate, dispatch
  useEffect(() => {
    // The seat that held the keyboard last, for a preview that takes it with no hand in it. This
    // window gets no event when focus enters a frame, and by the time the bridge reports it the
    // active element is the frame; a frame is not a seat, so focus landing on one leaves this be.
    // Let go to the body (a blur, a closed pane) there is no seat to give it back to. A move into
    // a frame reports no related target either, and the frame is the active element only once the
    // event has run its course, so the body is read a task later, not in the event.
    let held: HTMLElement | null = null;
    // The worktree whose own page a hand put the keyboard in, while it is still there. A person
    // typing in their preview holds no seat here, and an agent's press on its own page takes the
    // tab's one keyboard all the same: this is where it goes back to then.
    let hand: string | null = null;
    const onFocusIn = (e: FocusEvent) => {
      if (!(e.target instanceof HTMLElement) || e.target.tagName === "IFRAME") return;
      held = e.target;
      hand = null;
    };
    // The keyboard out of an agent's page, which no hand reaches (seat.ts). A page a person was
    // typing in takes it back itself, onto the field and the caret it had (the bridge's
    // `regain`): a focus from here lands on the frame with nothing in it focused. Should that
    // page have noted no field, the frame is given the keyboard anyway, so no key of theirs goes
    // on into a page they cannot see.
    const giveBack = (frame: HTMLIFrameElement) => {
      if (document.activeElement !== frame) return;
      const back = keyboardBack({
        seat: !!held?.isConnected && held !== document.body,
        hand,
        up: (id) => frameRefs.current.has(id),
      });
      if (back.to === "seat") held?.focus();
      else if (back.to === "nobody") frame.blur();
      else {
        const own = frameRefs.current.get(back.id);
        previewBus.post(back.id, { type: "press", id: 0, keyboard: "regain" });
        setTimeout(() => {
          if (document.activeElement === frame) own?.focus();
        }, REGAIN_WAIT_MS);
      }
    };
    // a person back in the window finds the keyboard where they left it, whatever an agent's
    // press did while they were away: no page said so then
    const onWindowFocus = () => {
      const at = document.activeElement;
      if (at instanceof HTMLIFrameElement && isAgentPage(at.dataset.frame ?? "")) giveBack(at);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget !== null) return;
      setTimeout(() => {
        if (document.activeElement === document.body) held = null;
      }, 0);
    };
    const onMsg = (e: MessageEvent) => {
      if (!(e.data as { __toyon?: boolean } | null)?.__toyon) return;
      for (const [id, frame] of frameRefs.current) {
        if (frame.contentWindow !== e.source) continue;
        if (e.origin !== originRefs.current.get(id)) return;
        const d = parseBridgeMsg(e.data);
        if (!d) return;
        // An agent's own page is there for its agent and nobody else. Where it is and what it
        // threw go to the daemon as the agent's, never into the store as the person's, and what
        // a hand would send from a page (a chord, a pick, a drop) cannot come from one no hand
        // reaches.
        if (isAgentPage(id)) {
          const of = agentOf.current.get(id);
          if (!of) return;
          switch (d.type) {
            case "visible":
              // nobody sees it, and it is up to be drawn and pressed: a page that streams its
              // picture has to ask for one
              previewBus.post(id, { type: "visible", on: true });
              break;
            case "loaded":
              helloSinceLoad.current.add(id);
              // the theme the person's own frame was given, so the page is drawn as they see it
              previewBus.post(id, bridgeThemeMsg(themeRef.current));
              agentPages.current.arrived(id, mountPath(d.url));
              asks.current.loaded(id);
              // the page started over: what it threw before is the daemon's to forget
              sockRef.current?.send({ t: "page-loaded", worktreeId: of, agent: true });
              break;
            case "navigated":
              agentPages.current.arrived(id, mountPath(d.url));
              break;
            case "hmr":
              sockRef.current?.send({ t: "page-loaded", worktreeId: of, agent: true });
              break;
            case "page-error": {
              const message = pageErrorText(d);
              if (message) sockRef.current?.send({ t: "page-error", worktreeId: of, message, agent: true });
              break;
            }
            case "shot":
            case "point":
              asks.current.hear(d, id);
              break;
            case "pressed":
              asks.current.hear(d);
              // A press that gave a field of the page the keyboard took it from whoever had it,
              // and the page's `focus` that says so (below) only comes while this window has the
              // system's focus. With the person in another app nothing says so, and they would
              // come back to a chat box that no longer takes what they type.
              giveBack(frame);
              break;
            case "focus":
            case "key":
              // the keyboard is in this page: a press focused a field, a field focused itself on
              // load, or a key of the person's landed here before the last of these was heard
              giveBack(frame);
              break;
          }
          return;
        }
        switch (d.type) {
          case "key":
            // bridge chord forwarding: replay as a real keydown so the app's handler sees it, and
            // the release of the modifier it rode as the keyup the walk's peek waits for
            window.dispatchEvent(
              new KeyboardEvent(d.up ? "keyup" : "keydown", {
                key: d.key,
                code: d.code,
                metaKey: d.meta,
                ctrlKey: !!d.ctrl,
                shiftKey: !!d.shift,
                altKey: !!d.alt,
              }),
            );
            break;
          case "hmr":
            dispatch({ a: "hmr", id });
            // the page hot-swapped what it runs: what it threw before is the daemon's to forget,
            // and a throw still there comes again on the fresh render
            sockRef.current?.send({ t: "page-loaded", worktreeId: id });
            break;
          case "visible":
            // the page asks: its listener was not there for anything said before its script ran
            previewBus.post(id, { type: "visible", on: seenRef.current === id || drawnRef.current === id });
            break;
          case "loaded":
            // this frame has a page on it now, so it is the one to show
            deadFrames.current.delete(id);
            helloSinceLoad.current.add(id);
            setLoadedFrames((l) => (l.includes(id) ? l : [...l, id]));
            setLost((l) => without(l, id));
            previewBus.post(id, bridgeThemeMsg(themeRef.current));
            previewBus.post(id, { type: "zen", on: zenRef.current });
            dispatch({ a: "hmr", id });
            dispatch({ a: "page", id, url: d.url, title: d.title });
            // the page started over: what it threw before is the daemon's to forget
            sockRef.current?.send({ t: "page-loaded", worktreeId: id });
            visits.note(id, d.url, d.title);
            asks.current.loaded(id);
            // a person may type here beside an agent's page: this page's field is what the
            // keyboard goes back to, once the page is noting which one that is
            if (agentOf.current.size > 0) previewBus.post(id, { type: "press", id: 0, keyboard: "follow" });
            break;
          case "navigated":
            dispatch({ a: "page", id, url: d.url, ...(d.title !== undefined ? { title: d.title } : {}) });
            visits.note(id, d.url, d.title);
            break;
          case "title":
            dispatch({ a: "page", id, title: d.title });
            visits.title(id, d.title);
            break;
          case "links":
            dispatch({ a: "links", id, links: d.links });
            break;
          case "page-error": {
            // to the daemon, which holds what the page threw and says it behind the agent's next
            // message; this tab keeps none of it
            const message = pageErrorText(d);
            if (message) sockRef.current?.send({ t: "page-error", worktreeId: id, message });
            break;
          }
          case "picked": {
            const { type: _t, verb, site, ...pick } = d;
            // which of the two files the click asked for; the bridge already resolved the fallback
            const from =
              site === "call" ? { file: pick.callFile, line: pick.callLine } : { file: pick.file, line: pick.line };
            // the source verb is navigation and nothing else: no chip, no chat. The frame has
            // already disarmed, so the store follows it
            if (verb === "code") {
              dispatch({ a: "set-picking", v: false });
              const wt = worktreeById(store.getState(), id)?.worktree;
              if (from.file) openSource(store, sock, id, relFile(from.file, wt?.path), from.line ?? 1);
              // the page recorded no file: the daemon searches the source for what the element shows,
              // and its answer carries this seq so a file opened meanwhile is not taken over
              else sock?.send({ t: "find-element", worktreeId: id, seq: nextSeq(), element: pick.element });
            }
            // the element into the box, and the page asked for its picture with the element found
            // in it. Read here and not held: the bus has its real `shot` only once this effect ran.
            else
              void shootPick(store, id, pick, {
                shot: previewBus.shot,
                outlined,
                attach: attachShot,
                accent: accentOf(themeRef.current),
              });
            break;
          }
          case "pick-cancel":
            dispatch({ a: "set-picking", v: false });
            break;
          case "laid":
            // the page held to be drawn has a box now: one that streams its picture stopped when
            // it was told it left the screen, and the picture waits half a second for a frame
            if (drawnRef.current === id && seenRef.current !== id) previewBus.post(id, { type: "visible", on: true });
            break;
          case "marked":
          case "shot":
            asks.current.hear(d, id);
            break;
          case "drag-files":
            // the pointer is inside a preview, which is the centre, or just left it for another
            // app or the shell; the shell's own window sees no dragover or dragleave in here to
            // tell it either
            if (d.over) noteFileDrag(store, store.getState().activeId ? { at: "centre" } : null);
            else fadeFileDrag(store);
            break;
          case "drop-files":
            // a file drop the page didn't take: the bridge swallowed it so the frame wouldn't
            // navigate to the file, and hands the files over as a drop on the centre. No handle
            // crosses the frame's origin, so they open as bytes
            fileDrop(store, sock, store.getState().activeId ? { at: "centre" } : null, plainDrop(d.files));
            break;
          case "focus":
            // a hand clicked or typed in the page: the keyboard is the page's and the seat is
            // released. Taken with no hand in it (a field focused on load, an app reloading under
            // someone typing in the terminal), it goes back to the seat that held it; with none
            // held, the page keeps it.
            if (d.gesture) {
              held = null;
              hand = id;
            } else if (document.activeElement === frame && held?.isConnected && held !== document.body) held.focus();
            break;
          case "highlight-miss":
            console.warn(
              `[toyon] highlight miss on ${d.path}: ${d.fileMatched} elements from this file, ` +
                `${d.withSource} elements with source info on page, ranges=${JSON.stringify(d.ranges)}`,
            );
            break;
        }
        return;
      }
    };
    window.addEventListener("message", onMsg);
    window.addEventListener("focus", onWindowFocus);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      window.removeEventListener("message", onMsg);
      window.removeEventListener("focus", onWindowFocus);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [dispatch, store, sock, visits]);

  // in zen the page under test owns the keyboard: tell every bridge to stop taking chords
  // (broadcast, not just the active frame, so a background preview isn't left holding them)
  useEffect(() => {
    previewBus.broadcast({ type: "zen", on: zen });
  }, [zen]);

  // agent finished a turn whose changes HMR couldn't cover: reload that preview (small delay so
  // backend --watch/--reload restarts settle first)
  // per worktree: two agents finishing within 1.2s must both reload their own preview
  const reloadTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // keyed on the request's counter: the same worktree asking again is a new request
  useOnChange([reloadReq?.id, reloadReq?.n], () => {
    if (!reloadReq) return;
    const { id } = reloadReq;
    // the agent's own page shows what the old code served too, and nothing reloads a page nobody
    // sees: it comes down, and the next picture loads a new one
    agentPages.current.drop(id);
    clearTimeout(reloadTimers.current.get(id));
    reloadTimers.current.set(
      id,
      setTimeout(() => {
        reloadTimers.current.delete(id);
        previewBus.post(id, { type: "reload" });
      }, AFTER_TURN_MS),
    );
  });
  // A turn ended on a row this tab follows: that row is what gets pressed next, and a frame that
  // has come down costs the press a page load. So the frame goes up now, held the way a picture
  // holds one (hold.ts), so the page loads at the size it will be seen at and not in a frame with
  // none; then it waits not displayed, like any row left a moment ago, and comes down on the same
  // clock if nobody comes. A frame already up needs nothing.
  const warmReq = useStore((s) => s.warmReq);
  const warmTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useOnChange([warmReq?.id, warmReq?.n], () => {
    if (!warmReq) return;
    const { id } = warmReq;
    clearTimeout(warmTimers.current.get(id));
    warmTimers.current.set(
      id,
      setTimeout(() => {
        warmTimers.current.delete(id);
        if (frameRefs.current.has(id)) return;
        holds.current
          .hold(id, () => new Promise<void>((resolve) => setTimeout(resolve, WARM_SETTLE_MS)), false)
          // no page to put up (asleep, a terminal, a pane over the centre): the press loads it,
          // as it would have
          .catch(() => {});
      }, AFTER_TURN_MS),
    );
  });

  // a worktree toyon did not make: its chat in the centre, and a shell in the terminal below it
  const activeRow = useActiveRow();
  const activeDiscovered = activeRow && !isOwned(activeRow) ? activeRow : null;
  // a removed worktree's page: over the row underneath, with the panes that are that row's hidden
  // the way the docks are (App.tsx), since a shell or a file of another worktree under this page
  // would read as this one's
  const archivedPage = useArchivedPage();
  // the frame mounts once a server answers; until then the boot pane shows what the procs are
  // doing, because the proxy's placeholder cannot tell compiling from crashed from the wrong port
  const activeReady = !!active && active.procs.some((p) => p.status === "running");
  // a terminal's turn comes sooner and lasts longer than a frame's: it shows the command being
  // set up, and a run that has ended is still what there is to read
  const termUp = !!active && termStream !== null && terminalUp(active.procs, termStream);
  // the centre has its content, whichever kind: until then the boot pane stands in
  const shows = termStream !== null ? termUp : activeReady;
  // a draft shows its base's own preview, which is the active row's
  const previewId = usePreviewId();
  const previewReady = previewId !== null && previewId === activeId && activeReady;
  // The rows that may have a frame (frames.ts): every other row's comes down, and goes up again
  // through the ready path when it is looked at. A row that left the list goes with them, so one
  // back from the archive starts with no frame, on a port that may not be its own any more.
  const framedKey = rows
    .filter((w) => isOwned(w) && mayFrame(w.procs))
    .map((w) => w.id)
    .join(" ");
  useEffect(() => {
    const framed = new Set(framedKey.split(" ").filter(Boolean));
    if (mountedIds.some((id) => !framed.has(id))) setMounted((m) => m.filter((f) => framed.has(f.id)));
  }, [framedKey, mountedIds]);
  // the frame opens on the page the store remembers for its worktree (the one it was on when its
  // last frame came down), read here and not in render: the route is the mount's, not the page's.
  // Never for a row whose frame the effect above takes down, or the two would take turns.
  useEffect(() => {
    if (previewId && previewReady && !mountedIds.includes(previewId) && framedKey.split(" ").includes(previewId)) {
      const path = mountPath(store.getState().local[previewId]?.page.url);
      setMounted((m) => [...m, { id: previewId, path }]);
    }
  }, [previewId, previewReady, mountedIds, framedKey, store]);
  // and a frame held for a picture goes up the same way when it is down: its server was running
  // when the hold was taken. One whose row went down under the hold stays down.
  useEffect(() => {
    if (heldId && !mountedIds.includes(heldId) && framedKey.split(" ").includes(heldId)) {
      const path = mountPath(store.getState().local[heldId]?.page.url);
      setMounted((m) => [...m, { id: heldId, path }]);
    }
  }, [heldId, mountedIds, framedKey, store]);
  // the hold is told once its frame is up with a page on it; the frame is laid out by then, since
  // this runs after the render that held it
  useEffect(() => {
    if (hold && mountedIds.includes(hold.id) && loadedFrames.includes(hold.id)) holds.current.ready(hold.id);
  }, [hold, mountedIds, loadedFrames]);
  // An agent's own page is kept while its worktree's turn runs, and comes down with the commands
  // that serve it: asleep, a page that polls would wake them, and one left up over a command that
  // stopped or started over shows what the old process served. A worktree with several commands
  // keeps its page while any of them runs; a `path` asked for loads the page again all the same.
  const turnsKey = rows
    .filter((w) => isBusy(w.agent))
    .map((w) => w.id)
    .join(" ");
  const servedKey = rows
    .filter((w) => isOwned(w) && w.procs.some((p) => p.status === "running"))
    .map((w) => w.id)
    .join(" ");
  useEffect(() => {
    const busy = new Set(turnsKey.split(" ").filter(Boolean));
    const served = new Set(servedKey.split(" ").filter(Boolean));
    for (const f of agentFrames) {
      if (served.has(f.id)) agentPages.current.turn(f.id, busy.has(f.id));
      else agentPages.current.drop(f.id);
    }
  }, [turnsKey, servedKey, agentFrames]);
  // A person may type in their own page beside an agent's: the pages they have up note which
  // field has the keyboard from here on, for it to go back to (`giveBack`).
  const agentsUp = agentFrames.length > 0;
  useEffect(() => {
    if (!agentsUp) return;
    for (const id of frameRefs.current.keys())
      if (!isAgentPage(id)) previewBus.post(id, { type: "press", id: 0, keyboard: "follow" });
  }, [agentsUp]);
  // a frame that has been hidden a while comes down; the timers start over on every switch, so
  // "a while" counts from the last time the set of hidden frames changed (a frame sent back to
  // its page keeps its clock: the set is the same)
  const mountedKey = mountedIds.join(" ");
  useEffect(() => {
    const timers = mountedKey
      .split(" ")
      .filter((id) => id && id !== previewId)
      .map((id) =>
        setTimeout(() => {
          // a picture is being drawn in it: it comes down when that is done
          if (heldRef.current === id) overdue.current.add(id);
          else setMounted((m) => m.filter((f) => f.id !== id));
        }, HIDDEN_FRAME_MS),
      );
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, [mountedKey, previewId]);
  useEffect(() => {
    const due = [...overdue.current].filter((id) => id !== heldId);
    if (due.length === 0) return;
    for (const id of due) overdue.current.delete(id);
    // one the person has gone back to in the meantime stays
    setMounted((m) => m.filter((f) => f.id === previewId || !due.includes(f.id)));
  }, [heldId, previewId]);
  // a frame that came down is blank when it goes back up, so it has to say `loaded` again. Kept
  // here rather than in the iframe's ref callback, which React runs on every render: a write there
  // is a render of its own, and two of them are a loop.
  useEffect(() => {
    setLoadedFrames((l) => (l.every((id) => mountedIds.includes(id)) ? l : l.filter((id) => mountedIds.includes(id))));
    setLost((l) => Object.keys(l).reduce((kept, id) => (mountedIds.includes(id) ? kept : without(kept, id)), l));
  }, [mountedIds]);
  const frames = useMemo(
    () =>
      rows.filter(isOwned).flatMap((w) => {
        // not waiting for the effect that takes it off the mounted list: the frame is gone in the
        // render that learns its row's port may be another's
        if (!mayFrame(w.procs)) return [];
        const m = mounted.find((f) => f.id === w.id);
        const base = previewUrl(w.worktree.id, previewPorts(w), remote, host);
        // on another device with no forwarded port for it: no frame, and the centre says why
        if (base === null) return [];
        const frame = { title: w.worktree.title };
        return [
          // a remembered route that would leave the preview's origin opens the root instead
          ...(m ? [{ ...frame, id: w.worktree.id, url: routeUrl(m.path, base) ?? base, agent: false }] : []),
          // its agent's own page on the same preview, under a key of its own for each mount: the
          // address it gets on another machine is its own too
          ...agentFrames
            .filter((a) => a.id === w.id)
            .map((a) => ({ ...frame, id: a.key, url: routeUrl(a.path, base) ?? base, agent: true })),
        ];
      }),
    [rows, mounted, agentFrames, remote, host],
  );
  // each frame's address: as built here, or carrying a one-time code for another machine
  const gated = previewsGated(machine, remote);
  const granted = useGrantedUrls(machine, frames, gated);
  // A dead frame comes back on the page it died on, which the store still holds (the error page
  // in the frame had no bridge to overwrite it): a route the mount's is not moves the mount, and
  // the src that follows from it navigates. The same route has to be set again as it is.
  reopen.current = (id) => {
    const path = mountPath(store.getState().local[id]?.page.url);
    if (mounted.some((f) => f.id === id && f.path !== path)) {
      setMounted((m) => m.map((f) => (f.id === id ? { ...f, path } : f)));
      return;
    }
    if (gated) granted.renew(id);
    else renavigate(frameRefs.current.get(id));
  };
  // a dead frame's server coming back (a proc turning `running` after a restart) is its cue to
  // try again; a frame with a page on it is left alone, its app already reloads on its own
  const runningKey = frames
    .filter((f) => rows.find((w) => w.id === f.id)?.procs.some((p) => p.status === "running"))
    .map((f) => f.id)
    .join(" ");
  useOnChange([runningKey], () => {
    for (const id of runningKey.split(" ")) if (deadFrames.current.has(id)) reopen.current(id);
  });

  // The app on screen stays there while the one a send put in its place is still a blank frame, so
  // a send that starts a worktree does not blank the centre (frames.ts has the rules; the store
  // names that row). A row chosen by hand shows its own frame at once. The carry ends when that
  // frame paints, and CARRY_MS after it began whether it did or not: a server that never answers
  // is what the boot pane is for.
  //
  // Taken during the render that switches, not in an effect after it: an effect runs once that
  // render has painted, and the frame it paints is the one with nothing on screen. React re-renders
  // on a set during render before it paints anything, which is the whole point of doing it here.
  const carryTo = useStore((s) => s.carryTo);
  const [carry, setCarry] = useState<string | null>(null);
  const [carryFrom, setCarryFrom] = useState<string | null>(previewId);
  const shownRef = useRef<string | null>(null);
  if (carryFrom !== previewId) {
    setCarryFrom(previewId);
    setCarry(
      carriedFrame({
        leaving: shownRef.current,
        arriving: previewId,
        carryTo,
        repoOf: (id) => rows.find((w) => w.id === id)?.repoId ?? null,
      }),
    );
  }
  useEffect(() => {
    if (!carry) return;
    const t = setTimeout(() => setCarry(null), CARRY_MS);
    return () => clearTimeout(t);
  }, [carry]);
  const painted = previewId !== null && loadedFrames.includes(previewId);
  const shownId = shownFrame({ previewId, painted, ready: previewReady, carry, mounted: mountedIds });
  const carried = shownId !== null && shownId !== previewId;
  // the frame the next switch carries, read in the effect that follows the render that showed it
  useEffect(() => {
    shownRef.current = shownId;
  });
  // a frame is on screen: nothing of toyon's own stands over the centre (the setup pane, a clone
  // being watched, the release notes) and the project has something to run
  const frameDue = shownId !== null && !setupRepo && !watching && !notesPage && !bare && hasPage;
  // a frame the Mac app's window left blank is not shown: the line about its page is
  const lostShown = frameDue && shownId !== null ? (lost[shownId] ?? null) : null;
  // the frame due is the selected row's own, and this device can open no address of it
  const noPort =
    frameDue &&
    shownId === previewId &&
    active !== null &&
    previewUrl(active.id, previewPorts(active), remote, host) === null;
  const frameShown = frameDue && !lostShown && !noPort;
  // the frames' box is the app's window: its size is read off it for the bar
  const [framesEl, setFramesEl] = useState<HTMLDivElement | null>(null);
  framesBox.current = framesEl;
  const mark = useMark(frameShown ? shownId : null, frameRefs);
  // which page is on screen, for an ask that comes from outside the render (an agent's picture):
  // the selected worktree's own frame, painted, and never one carried over from the row before
  const onScreen = useRef<string | null>(null);
  useEffect(() => {
    previewBus.shown = (s) => (s === store ? onScreen.current : null);
    previewBus.hold = (s, id, run) =>
      s === store ? holds.current.hold(id, run) : Promise.reject(new Error(OTHER_MACHINE));
    previewBus.agentOpen = (s, id, path, fallback, run) =>
      s === store ? agentPages.current.open(id, path, fallback, run) : Promise.reject(new Error(OTHER_MACHINE));
    previewBus.agentOn = (s, id, run) =>
      s === store ? agentPages.current.on(id, run) : Promise.reject(new Error(OTHER_MACHINE));
    previewBus.agentAt = (s, id) => (s === store ? agentPages.current.at(id) : null);
    return () => {
      previewBus.shown = () => null;
      previewBus.hold = () => Promise.reject(new Error(NO_FRAMES));
      previewBus.agentOpen = () => Promise.reject(new Error(NO_FRAMES));
      previewBus.agentOn = () => Promise.reject(new Error(NO_FRAMES));
      previewBus.agentAt = () => null;
    };
  }, [store]);
  const sayPreviewSize = useCallback((text: string | null) => dispatch({ a: "preview-size", text }), [dispatch]);
  useSizeReadout(framesEl, frameShown, sayPreviewSize);

  // editor pane: draggable height + full-height toggle, persisted
  const [editorH, setEditorH] = usePersisted(STORAGE.editorHeight, 0, (raw) => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 120 ? n : 0; // 0 = default 45%
  });
  const [designH, setDesignH] = usePersisted(STORAGE.designHeight, 0, (raw) => {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  });
  const [designFull, setDesignFull] = usePersisted(STORAGE.designFull, false, (raw) =>
    raw === null ? undefined : raw === "1",
  );
  const [editorFull, setEditorFull] = usePersisted(STORAGE.editorFull, false, (raw) =>
    raw === null ? undefined : raw === "1",
  );
  // terminal pane: below the editor pane, same drag, its own persisted height
  const [termH, setTermH] = usePersisted(STORAGE.termHeight, 240, (raw) => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 140 ? n : undefined;
  });
  // a stream opened to be read (a login's link and the prompt under it) gets half the column
  const termTall = useStore((s) => s.termTall);
  useOnChange([termTall], () => {
    const center = centerRef.current;
    if (termTall && center) setTermH(Math.max(termH, Math.round(center.clientHeight / 2)));
  });
  // a pane's new height is the pointer's distance from the pane's own bottom edge, which the panes
  // stacked below hold in place whichever of them are open. The room to grow is what the column
  // has left once the other fixed-height panes are laid out, less the 80px the preview (or a
  // full-height pane) keeps: the same floor as .center-area's min-height.
  const measurePane = (min: number) => (ev: PointerEvent, handle: HTMLElement) => {
    const pane = handle.parentElement;
    const center = centerRef.current;
    if (!pane || !center) return null;
    let fixed = 0;
    for (const el of Array.from(center.querySelectorAll<HTMLElement>(":scope > .pane"))) {
      if (el !== pane && !el.classList.contains("full")) fixed += el.offsetHeight;
    }
    const room = Math.max(center.clientHeight - fixed - 80, min);
    return Math.min(Math.max(pane.getBoundingClientRect().bottom - ev.clientY, min), room);
  };
  const startEditorDrag = useDragResize(measurePane(120), (h) => setEditorH(Math.round(h)));
  const startDesignDrag = useDragResize(measurePane(160), (h) => setDesignH(Math.round(h)));
  const startTermDrag = useDragResize(measurePane(140), (h) => setTermH(Math.round(h)));

  // a new project starts in a worktree, so its main stays empty until that worktree lands
  const landsFrom = useStore((s) =>
    active && isLead(active.worktree)
      ? (s.rows.find((r) => r.repoId === active.worktree.repoId && r.worktree?.kind === "worktree")?.worktree?.title ??
        null)
      : null,
  );
  // the sentence the centre says when nothing of theirs can be shown and no view stands in; null
  // hands the slot to one that does (see waiting.ts for the order and why it is that order)
  // how the Toyon behind this page was installed, kept from its last hello while the socket is down
  const install = useStore((s) => s.install);
  const say = waitingText({
    connected,
    heard,
    standing,
    connectFailure,
    hasToken: machine.serving ? HAS_TOKEN : true,
    projectChord: chord("project"),
    title: active?.worktree.title ?? null,
    machine: machine.serving ? null : machines.displayName(machine.origin),
    needsSetup: !!needsSetup,
    busy,
    treeEmpty,
    landsFrom,
    macApp: inMacApp(),
    appDaemon: install === "app",
  });

  // the design pane is about the page on screen, so a page of toyon's own over the centre has none
  const designShown = designOpen && !!activeId && !archivedPage && !notesPage;
  // a pane at full height, or a file in zen, takes the preview's place: the area is not rendered,
  // and a frame in it has no size for its page to be drawn at
  const areaHidden = zenFile || (!(zen && hasPage) && ((!!editor && editorFull) || (designShown && designFull)));
  onScreen.current = frameShown && painted && !carried && !areaHidden ? shownId : null;
  areaHiddenRef.current = areaHidden;
  // A page is told when it leaves the screen and when it comes back. Every frame but the one
  // painted is mounted and not displayed, which the browser still reports to its page as visible,
  // so a page that streams or polls would go on working for nobody.
  const seenId = seenFrame({ shownId, frameShown, areaHidden });
  useEffect(() => {
    const was = seenRef.current;
    if (was === seenId) return;
    seenRef.current = seenId;
    // a page left while it is being drawn hears it once the picture is done (`drawn`, above)
    if (was && drawnRef.current !== was) previewBus.post(was, { type: "visible", on: false });
    if (seenId) previewBus.post(seenId, { type: "visible", on: true });
  }, [seenId]);
  // what stands above the panes is a chat and not their app: the project's own with nothing to
  // run, a removed worktree's, or that of a worktree toyon does not run
  const chatAbove = chatCentred || !!archivedPage || !!activeDiscovered;

  return (
    <div className="center-root" ref={rootRef}>
      {/* the agents' own pages: laid out, drawn and pressed where nobody sees them, each at the
          size it went up at */}
      <div className="center-agent-frames" aria-hidden="true">
        {frames
          .filter((f) => f.agent)
          .map((f) => (
            <iframe
              key={f.id}
              // how the Mac app finds this frame's page when its pointer is asked for
              data-frame={f.id}
              ref={(el) => {
                if (el) {
                  frameRefs.current.set(f.id, el);
                  originRefs.current.set(f.id, new URL(f.url).origin);
                } else {
                  frameRefs.current.delete(f.id);
                  originRefs.current.delete(f.id);
                  helloSinceLoad.current.delete(f.id);
                }
              }}
              onLoad={() => {
                // a load with no hello brought a page nothing of Toyon's is in: it answers no ask,
                // and the next picture puts a new page up
                if (!helloSinceLoad.current.delete(f.id)) agentPages.current.dead(f.id);
              }}
              src={granted.urlOf(f.id) ?? undefined}
              title={f.title}
              // a page nobody sees is let do nothing a person would have to be there for
              allow=""
              style={agentBoxes.current.get(f.id) ?? AGENT_PAGE_BOX}
              tabIndex={-1}
            />
          ))}
      </div>
      {/* a full-height pane takes the preview's place; in zen the panes are hidden (app.css), so
          the preview comes back for the window rather than leaving the column blank, unless zen
          gave the window to the file, which then has the column whatever its height was. Only a
          pane that is drawn takes it: a page of toyon's own over the centre hides the design pane
          (below) and keeps the area, while a file read through an archived page is a pane like
          any other and takes the column from that page's chat. */}
      <div className={cx("center-area", dropOver && "drop-over")} style={{ display: areaHidden ? "none" : undefined }}>
        <div className="frames-wrap" ref={setFramesEl}>
          {frames
            .filter((f) => !f.agent)
            .map((f) => {
              const shown = frameShown && f.id === shownId;
              const held = f.id === heldId;
              return (
                <iframe
                  key={f.id}
                  // how the Mac app finds this frame's page when its pointer is asked for
                  data-frame={f.id}
                  ref={(el) => {
                    if (el) {
                      frameRefs.current.set(f.id, el);
                      originRefs.current.set(f.id, new URL(f.url).origin);
                    } else {
                      frameRefs.current.delete(f.id);
                      originRefs.current.delete(f.id);
                      deadFrames.current.delete(f.id);
                      helloSinceLoad.current.delete(f.id);
                    }
                  }}
                  onLoad={() => {
                    if (helloSinceLoad.current.delete(f.id)) deadFrames.current.delete(f.id);
                    else deadFrames.current.add(f.id);
                  }}
                  // no address yet (the code for another machine still on its way): the frame waits
                  // unmounted rather than opening an address it would be refused at
                  src={granted.urlOf(f.id) ?? undefined}
                  title={f.title}
                  allow={FRAME_ALLOW}
                  // one held for a picture is laid out too, behind what the centre shows
                  className={!shown && held ? "frame-held" : undefined}
                  style={{ display: shown || held ? "block" : "none" }}
                />
              );
            })}
          {mark && <Mark mode={mark.mode} onPress={mark.press} onLapse={mark.lapse} onMark={mark.finish} />}
          {/* the page stands in for every pane below: it is about a project that is not one of them;
              the release notes stand for everything but it, over whatever row is underneath */}
          {newProject ? (
            <NewProject project={newProject} />
          ) : notesPage ? (
            <ReleaseNotes />
          ) : (
            <>
              {watching && <Import key={watching.id} pending={watching} />}
              {greenfield && active && !watching && <Greenfield key={active.worktree.id} active={active} />}
              {setupRepo && !watching && !greenfield && (
                <Setup
                  // the form reads the guess once, so a fresh guess (the agent scaffolded) remounts it
                  key={`${setupRepo.id}:${JSON.stringify(setupRepo.config)}`}
                  repo={setupRepo}
                  onClose={forcedSetup ? undefined : () => dispatch({ a: "close" })}
                />
              )}
              {/* a worktree toyon does not run: the chat panel with nothing said yet, over a box that
                  takes it over */}
              {activeDiscovered && !setupRepo && !watching && !archivedPage && (
                <ChatPanel key={activeDiscovered.id} placement="centre" found={activeDiscovered} />
              )}
              {/* a removed worktree's chat, as it was: the chat panel, not a view of toyon's own */}
              {archivedPage && !setupRepo && !watching && (
                <ChatPanel key={archivedPage.id} placement="centre" archived={archivedPage} />
              )}
              {/* A command in a terminal. It stays mounted while a full-height pane hides the area:
                  closing its stream there would cut it off, and the reopen would replay it. */}
              {termUp &&
                active &&
                termStream !== null &&
                !setupRepo &&
                !watching &&
                !greenfield &&
                !bare &&
                !archivedPage && (
                  <TerminalView
                    key={`${active.worktree.id}:${termStream}`}
                    worktreeId={active.worktree.id}
                    stream={termStream}
                  />
                )}
              {lostShown && shows && !greenfield && <LostPage lost={lostShown} />}
              {noPort && shows && !greenfield && (
                <View wide>
                  <p className="status-line">{NO_PORT_TEXT}</p>
                </View>
              )}
              {/* a stale build is the same card wherever it is noticed: here, or a chunk that failed to load */}
              {!shows &&
                !activeDiscovered &&
                !archivedPage &&
                !setupRepo &&
                !watching &&
                !greenfield &&
                incompatible && (
                  <UpdatedCard foreign={machine.serving ? undefined : machines.displayName(machine.origin)} />
                )}
              {!shows &&
                !activeDiscovered &&
                !archivedPage &&
                !setupRepo &&
                !watching &&
                !greenfield &&
                !incompatible &&
                (waitingSent ? (
                  <FirstWait stage={waitingSent} />
                ) : say !== null ? (
                  <View wide>
                    <p className={cx("status-line", say.live && "live-text")}>{say.text}</p>
                  </View>
                ) : chatCentred ? (
                  // nothing runs, so no server is ever ready: this slot is always the chat's
                  <ChatPanel placement="centre" />
                ) : carried ? null : ( // the app still on screen says more than the pane would
                  active && <Boot worktree={active} log={log} terminal={termStream} />
                ))}
            </>
          )}
        </div>
      </div>
      {editor && (
        <EditorPane
          editor={editor}
          height={editorFull ? "100%" : editorH > 0 ? editorH : "45%"}
          full={editorFull || zenFile}
          above={chatAbove ? "chat" : "preview"}
          // the window is the file's in zen, with no preview above to split with
          onToggleFull={zenFile ? undefined : () => setEditorFull(!editorFull)}
          onDragStart={startEditorDrag}
          // the seat outlives zen by a render, and a head left in it would go with it
          headIn={zenFile ? fileHead : null}
        />
      )}
      {/* the panes remount per worktree, and they are siblings in one children array: a key both
          share is a duplicate key to React, which then paints a second copy of one on an update
          (the design pane, on the first pointer move of its resize) that no close removes */}
      {designShown && activeId && (
        <DesignPane
          key={`design:${activeId}`}
          worktreeId={activeId}
          height={designFull ? "100%" : designH > 0 ? designH : "55%"}
          full={designFull}
          onToggleFull={() => setDesignFull(!designFull)}
          onDragStart={startDesignDrag}
        />
      )}
      {termOpen && activeId && !archivedPage && !notesPage && (
        <TerminalPane
          key={`term:${activeId}`}
          worktreeId={activeId}
          opened={termOpened}
          height={termH}
          onDragStart={startTermDrag}
        />
      )}
      <Overlays />
    </div>
  );
}
