import type { ProcState } from "@toyon/shared";
import { type ComponentProps, type ReactNode, useRef } from "react";
import { GET_APP_URL, getAppDue } from "../../app/getApp.ts";
import { useInstallPrompt } from "../../app/installOffer.ts";
import { inMacApp } from "../../app/macApp.ts";
import { previewBus, togglePick } from "../../app/previewBus.ts";
import { notesOfferText } from "../../app/releaseNotes.ts";
import { selfNotice } from "../../app/selfNotice.ts";
import { updateNotice } from "../../app/updateNotice.ts";
import { daemonHost, openedOnDaemonMachine } from "../../state/actions/editor.ts";
import { previewItems } from "../../state/actions/preview.ts";
import { projectItems } from "../../state/actions/project.ts";
import { settingsItems } from "../../state/actions/settings.ts";
import { useDispatch, useSock, useStore, useStoreInstance } from "../../state/context.tsx";
import {
  useActive,
  useActiveWorktreeRepo,
  useBare,
  useCentreStream,
  useChatCentred,
  useLocalField,
  usePreviewId,
} from "../../state/selectors.ts";
import { barCentre, canOfferPhone, previewUp, whatsNew, zenShowsFile } from "../../state/store.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { useEdges, useEdgesOf, useMedia, useOnChange, usePinToView, useWindowWidth } from "../../ui/hooks.ts";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { openOut } from "../../ui/links.ts";
import { grouped, useContextMenu } from "../../ui/menu.ts";
import { tip } from "../../ui/Tooltip.tsx";
import { ProjectPicker } from "../overlays/ProjectPicker.tsx";
import { chord, runWord } from "../util.ts";
import "./topbar.css";
import { Field } from "../../ui/Field.tsx";
import { useFloatUp } from "../../ui/Float.tsx";
import { navCluster } from "./navCluster.ts";
import { RoutePicker } from "./RoutePicker.tsx";
import { ZenToggle } from "./ZenToggle.tsx";

/** the bar is the window's title bar: a browser's installed app with its window controls laid
 * over the page (the Mac app's window is the same strip, and says so with `inMacApp`). The query
 * topbar.css keys the same strip on. */
const TITLE_STRIP = "(display-mode: window-controls-overlay)";

/** the top bar: dock toggles, the route centered over the preview, tools (proc health badges the
 * composer's terminal button; a dead socket colours the worktree rail) */
/** `center`: the centre column's element, so the nav cluster can sit over it. `onFileHead`: the
 * seat the bar keeps for the open file's head, handed out while it keeps one and null otherwise */
export function TopBar({
  center,
  onFileHead,
}: {
  center: HTMLDivElement | null;
  onFileHead: (el: HTMLElement | null) => void;
}) {
  // the nav cluster stays centred over the centre as drawn, clear of the bar's own lead and tools;
  // only this surface re-renders when any of the three moves
  const winW = useWindowWidth();
  const centre = useEdgesOf(center);
  const barRef = useRef<HTMLDivElement>(null);
  usePinToView(barRef);
  // a float is up that a press would close: the installed app's bar gives up being the window's
  // drag region for as long as it is, so a press on the bar's blank strip reaches the page
  const floatUp = useFloatUp();
  const [leadRef, lead] = useEdges<HTMLSpanElement>();
  const [toolsRef, tools] = useEdges<HTMLSpanElement>();
  const nav = navCluster({ winW, centre, leadRight: lead.right, toolsLeft: tools.left });
  const dispatch = useDispatch();
  const sock = useSock();
  const store = useStoreInstance();
  // a right-click on a control offers what the control opens, one level in: the gear's is the
  // settings card's choices. The toggles beside it have nothing of their own to add, and the app
  // menu that answers for them already carries each toggle with its chord.
  const cm = useContextMenu("bar");
  const active = useActive();
  // nothing to run: no page for the route cluster, the design outlines or zen to work on, and the
  // chat is the centre rather than a panel to toggle
  const chatCentred = useChatCentred();
  // a page in the centre: what the route cluster steers and zen gives the window to. A command in
  // a terminal has the cluster's place for its own bar, and no zen. A first-run screen has neither:
  // the bar would offer to steer a project that is not there, or one that is off screen.
  const kind = useStore(barCentre);
  const hasPage = kind === "page";
  const termStream = useCentreStream();
  // Zen on a file, where the strip stands: the window is the file's, so the strip is the file's
  // head, in the address's place. The address is about a page that is off screen, and the head
  // in a row of its own under the strip would be a second bar over the file. The head comes
  // without its close: the zen toggle after it is the one way out drawn, and a cross beside it
  // was two controls for leaving one thing. In a browser tab zen has no strip, and the head stays
  // the editor's first row, with the toggle at its end.
  const zenFile = useStore(zenShowsFile);
  const overlaid = useMedia(TITLE_STRIP);
  const titleStrip = overlaid || inMacApp();
  const fileHead = zenFile && titleStrip;
  const changesOpen = useStore((s) => s.layout.changes);
  const chatOpen = useStore((s) => s.layout.chat);
  const bare = useBare();
  const keysOpen = useStore((s) => s.overlay?.kind === "keys");
  const installEvt = useInstallPrompt();
  const id = active?.worktree.id ?? null;
  // an archived worktree's page, or the release notes, covers the preview, so the route cluster
  // has no page to steer
  const paged = useStore((s) => s.archivedPage !== null || s.notesPage);
  const ready = !!active && previewUp(active) && !paged;
  // each panel's toggle sits at its panel's end of the bar, so they trade places with the chat's
  // side: the rail stands outside the chat dock, so its toggle is the outer of the pair at the
  // chat's end. Everything else in the bar stays where it is, zen at the far right included. The
  // lead and the tools keep their places, so the cluster between them measures the same either way.
  const chatLeft = useStore((s) => s.chatSide) === "left";
  // A control at either end of the bar hangs its tip from its own outer edge, so the box grows
  // toward the bar's middle: centred, a box wider than the control stood out past it over the
  // first row of the panel the toggle is about, and at the bar's end ran into the window's edge
  const fromStart = { tipAlign: "start" } as const;
  const fromEnd = { tipAlign: "end" } as const;
  // the panel toggles leave the bar on a first-run screen: their panes are hidden there, and a
  // disabled button still lights and explains itself on hover as if it might do something
  const changesToggle = !bare && (
    <IconButton
      icon="branch"
      label="Changes panel"
      hint={chord("changes")}
      tone="chrome"
      on={changesOpen}
      {...(chatLeft ? fromEnd : fromStart)}
      onClick={() => dispatch({ a: "toggle-changes" })}
    />
  );
  const chatToggle = !bare && !chatCentred && (
    <IconButton
      icon="chat"
      label="Chat panel"
      hint={chord("composer")}
      tone="chrome"
      on={chatOpen}
      {...(chatLeft ? fromStart : fromEnd)}
      onClick={() => dispatch({ a: "toggle-chat" })}
    />
  );
  // lit while the rail is kept open as a column; a hover peek is not that, so it stays unlit. The
  // strip is always there, but with the rail collapsed this is the one control in view that says
  // there is a panel to open
  const railOpen = useStore((s) => s.railOpen);
  const railToggle = !bare && (
    <IconButton
      icon="worktrees"
      label="Worktree panel"
      hint={chord("rail")}
      tone="chrome"
      on={railOpen}
      {...(chatLeft ? fromStart : fromEnd)}
      onClick={() => dispatch({ a: "toggle-rail" })}
    />
  );
  return (
    <div className="top-bar" ref={barRef} data-float-up={floatUp || undefined}>
      {/* the lead: what stands at the bar's start in flow, measured so the cluster clears it */}
      <span className="bar-lead" ref={leadRef}>
        {chatLeft ? railToggle : changesToggle}
        {chatLeft && chatToggle}
        <ProjectPill />
        {/* what Toyon offers about itself, after the project it is scoped to */}
        {installEvt && (
          <Offer
            icon="download"
            data-tip="Install Toyon as an app (own window, dock icon)"
            onClick={() => void installEvt.prompt()}
          >
            install app
          </Offer>
        )}
        <GetAppOffer />
        <SelfOffer />
        <UpdateOffer />
        <NotesOffer />
      </span>
      {fileHead ? (
        <span className="bar-file" ref={onFileHead} />
      ) : (
        <>
          {hasPage ? (
            <RouteBar worktreeId={id} repoId={active?.repoId ?? null} ready={ready} left={nav.left} width={nav.width} />
          ) : (
            kind === "terminal" &&
            termStream !== null &&
            id &&
            !paged && (
              <RunBar
                worktreeId={id}
                name={termStream}
                proc={active?.procs.find((p) => p.name === termStream)}
                left={nav.left}
                width={nav.width}
              />
            )
          )}
          <span className="bar-grow" />
        </>
      )}
      {/* right cluster: phone · the panel toggles this edge holds · settings · zen. Settings and zen
          are about the whole window, so the pair holds the corner whichever side the chat is on and
          the toggles trade places inside it (zen last: it hides everything, so it sits at the
          edge). The terminal toggle lives in the composer: one shell per worktree, not app chrome.
          The design pane has no toggle here: it is a reference opened now and then, so its chord
          and its command row are the way in. */}
      <span className="bar-tools" ref={toolsRef}>
        <PhoneButton />
        {chatLeft ? changesToggle : chatToggle}
        {!chatLeft && railToggle}
        <IconButton
          icon="settings"
          label="Settings & shortcuts"
          hint={chord("keys")}
          tone="chrome"
          on={keysOpen}
          {...fromEnd}
          // the card this opens, so a press on the lit gear closes it rather than counting as a
          // press outside: the gesture that opened it may have been the chord, not this button
          aria-controls="keys-help"
          aria-expanded={keysOpen}
          onClick={() => dispatch({ a: "toggle", overlay: { kind: "keys" } })}
          {...cm.contextMenu(() => settingsItems(store.getState(), { sock, dispatch }))}
        />
        {/* the one tool the installed app's zen strip keeps: the strip is the window's title bar
            and stays anyway, and with no browser chrome around it, a lit toggle at the edge is the
            standing sign that this is a mode with a way out */}
        {hasPage && <ZenToggle className="bar-zen" />}
      </span>
    </div>
  );
}

/** Zed-style, beside the panel toggle at the bar's start: the project of the worktree on screen,
 * which is the rail's unless the row is a guest of this rail, when it names the guest's own; opens
 * the switcher as a dropdown right under itself, so the list appears where the click already was.
 * It carries no mark for activity in other projects: beside the name, a mark reads as being about
 * this project, and the switcher's rows already say which project is working. */
function ProjectPill() {
  const dispatch = useDispatch();
  const sock = useSock();
  const repo = useActiveWorktreeRepo();
  // the menu's verbs act on the project named, and on a guest offer the switch to its own rail
  const railRepoId = useStore((s) => s.activeRepoId);
  const rows = useStore((s) => s.rows);
  const repos = useStore((s) => s.repos);
  // the pill opens the switcher, so one level in is the switch itself, the roomier form the
  // switcher's folder button opens, and the open project's own verbs, the ones its row carries
  const cm = useContextMenu("bar");
  const pillMenu = () =>
    grouped([
      [
        {
          id: "project",
          label: repos.length > 1 ? "switch project…" : "open project…",
          key: chord("project"),
          onClick: () => dispatch({ a: "open", overlay: { kind: "projects", form: "pill" } }),
        },
        {
          id: "project-disk",
          label: "find a project on disk…",
          onClick: () => dispatch({ a: "open", overlay: { kind: "projects", form: "disk" } }),
        },
      ],
      // the bar is the desk frame's, so never the phone
      repo ? projectItems(repo, railRepoId, { sock, dispatch }, rows, false) : [],
    ]);
  // the other forms draw over the preview instead; this is only the panel that drops out of here
  const open = useStore((s) => s.overlay?.kind === "projects" && s.overlay.form === "pill");
  // "open project" is what an empty daemon deserves, not what a page that has not heard from its
  // daemon should guess: until hello the pill keeps its box and says nothing
  const heard = useStore((s) => s.heard);
  // the page is about a project that is not the one behind it, so the pill does not name that one
  const page = useStore((s) => s.newProject !== null);
  return (
    <span className="bar-project">
      <Button
        tone="chrome"
        className="bar-pill"
        on={open}
        {...tip(repos.length > 1 ? "Switch project" : "Open a project", chord("project"))}
        onClick={() => dispatch({ a: "toggle", overlay: { kind: "projects", form: "pill" } })}
        {...cm.contextMenu(pillMenu)}
      >
        <span className="bar-project-name">{page ? "new project" : (repo?.name ?? (heard ? "open project" : ""))}</span>
      </Button>
      {open && <ProjectPicker form="pill" />}
    </span>
  );
}

/** Safari-style: back/forward/reload + the preview's route, anchored to the middle of the centre.
 * The address is a field like a browser's: the caret in it brings the list of pages up under it,
 * and a path is typed over the address. */
function RouteBar({
  worktreeId: id,
  repoId,
  ready,
  left,
  width,
}: {
  worktreeId: string | null;
  repoId: string | null;
  ready: boolean;
  left: number;
  width: number;
}) {
  const url = useLocalField(id, "page").url;
  const dispatch = useDispatch();
  const open = useStore((s) => s.overlay?.kind === "routes");
  const previewSize = useStore((s) => s.previewSize);
  // the list belongs to one worktree's preview: switching worktrees, or the preview going down,
  // closes it rather than leaving it over an address it no longer describes
  useOnChange([id, ready], () => {
    if (open) dispatch({ a: "close" });
  });
  // the nav cluster is the preview's chrome: a right-click on any of it offers the page as a page,
  // in a real tab or as its address. The field beside it is an input and keeps the browser's own.
  const cm = useContextMenu("bar");
  const pageMenu = cm.contextMenu(() =>
    ready ? previewItems(url, { reload: () => id && previewBus.post(id, { type: "reload" }) }) : [],
  );
  const picking = useStore((s) => s.picking);
  // the frame on screen, the same one ⌘I arms: while drafting that is the base's preview, not the row's
  const frameId = usePreviewId();
  // the three are actions, not switches, so they take no chrome tone: its seat says "on". The picker
  // at the end declines it too, for its own reason: it is a mode, lit in the accent like the
  // composer's picker, so the two read as one family whichever is armed
  return (
    <div className="bar-center" style={{ left, width }}>
      <IconButton
        icon="back"
        label="Back"
        hint={chord("back")}
        disabled={!ready}
        onClick={() => id && previewBus.post(id, { type: "back" })}
        {...pageMenu}
      />
      <IconButton
        icon="forward"
        label="Forward"
        hint={chord("forward")}
        disabled={!ready}
        onClick={() => id && previewBus.post(id, { type: "forward" })}
        {...pageMenu}
      />
      <IconButton
        icon="reload"
        label="Reload preview"
        hint={chord("reload")}
        disabled={!ready}
        onClick={() => id && previewBus.post(id, { type: "reload" })}
        {...pageMenu}
      />
      <span className="bar-route">
        {/* the address field, which is the route list's own strip; before the preview is up there
            is no address and nowhere to go, so an empty field holds the box */}
        {ready && id && repoId ? (
          <RoutePicker key={id} worktreeId={id} repoId={repoId} url={url} open={open} />
        ) : (
          <Field className="bar-path" value="" readOnly disabled />
        )}
        {/* the preview's size, at the address's end; Center.tsx measures it */}
        {previewSize && <span className="bar-size">{previewSize}</span>}
      </span>
      {/* ⌘I's own button: the page's inspector belongs in the page's chrome, where devtools keeps
          it. The chat's pick has no button: ⌘E and the palette arm it, and the pointer's way to an
          element for the chat is the mark's button in the composer, where it lands. The zen
          strip leaves it out (topbar.css): the file a pick opens is a pane, and zen has those off
          screen */}
      <IconButton
        icon="inspect"
        className="bar-inspect"
        label="Pick an element to open its code"
        hint={chord("inspect")}
        // the same pick with the chat as its landing: named here so the pair is learned together
        also={{ text: "Add an element to chat", key: chord("pick") }}
        on={picking === "code"}
        disabled={!ready || !frameId}
        onClick={() => frameId && togglePick(frameId, picking, dispatch, "code")}
      />
    </div>
  );
}

/** The route bar's place over a command in a terminal: the rerun where a page has its reload, the
 * command where it has its address, and how the run stands where it has its size. A run that was
 * left going over changed files, because a person had typed into it, says so here and offers the
 * rerun: in the bar and not under the terminal, where a line appearing would resize the program
 * that was just left alone. */
function RunBar({
  worktreeId,
  name,
  proc,
  left,
  width,
}: {
  worktreeId: string;
  name: string;
  /** absent until the command has a place among the worktree's procs */
  proc: ProcState | undefined;
  left: number;
  width: number;
}) {
  const sock = useSock();
  const rerun = () => sock?.send({ t: "term-restart", worktreeId, stream: name });
  return (
    <div className="bar-center" style={{ left, width }}>
      <IconButton icon="reload" label={`Rerun ${name}`} hint={chord("reload")} disabled={!proc} onClick={rerun} />
      <span className="bar-route">
        {proc?.stale ? (
          <span className="bar-run-offer">
            <span className="bar-run-say">Files changed since this started.</span>
            <Button variant="outline" onClick={rerun}>
              rerun
            </Button>
          </span>
        ) : (
          <>
            <Field
              className="bar-path"
              value={proc?.command ?? ""}
              readOnly
              disabled={!proc}
              aria-label={`${name} command`}
            />
            {proc && <span className="bar-run-state">{runWord(proc)}</span>}
          </>
        )}
      </span>
    </div>
  );
}

/** An offer about Toyon itself, in the bar: an action and not a switch, so it takes no
 * chrome tone, and a word beside its icon rather than a bare icon, since it is not in the bar
 * every day and has to say what it is. While it is being done the word says so and shines, the way
 * a chat call still out does, rather than Button's own `busy`, which hides the word under a
 * spinner. The icon goes with the press: at rest it marks the word as something to do, and once
 * that is under way the shine already says so, and an icon beside it would say the same thing twice. */
/** The Mac app, offered from a browser tab on a Mac that does not have it. A link out, since the
 * download is the site's: nothing here can install an app. */
function GetAppOffer() {
  const sock = useSock();
  const macApp = useStore((s) => s.macApp);
  const due = getAppDue({
    inMacApp: inMacApp(),
    macApp,
    onDaemonMachine: openedOnDaemonMachine(daemonHost(sock)),
  });
  if (!due) return null;
  return (
    <Offer
      icon="download"
      data-tip="Toyon in the Dock, in a window of its own. Opens the download page"
      onClick={() => openOut(GET_APP_URL)}
    >
      get the Mac app
    </Offer>
  );
}

function Offer({
  icon,
  busy,
  children,
  ...rest
}: { icon: IconName; busy?: boolean; children: ReactNode } & Omit<ComponentProps<typeof Button>, "children">) {
  return (
    <Button disabled={busy} {...rest}>
      {!busy && <Icon name={icon} className="icon-inline" />}
      <span className={cx(busy && "live-text")}>{children}</span>
    </Button>
  );
}

/** Toyon behind the checkout it runs from, and the one catch-up that is next. A chip here rather
 * than a notice in the corner: landing a change is meant to be the end of the job, and a build
 * that runs for minutes has no business holding the composer, or a corner of the window, while it
 * does. The word is the verb; what the state means is the chip's tip, with the last
 * line a failed build printed under it. There is no dismiss: the checkout does not move back, so
 * the chip stays until it is acted on. A build the page watched finish leaves the chip offering
 * the reload, since the bar going quiet would otherwise be the only sign that this page is now the
 * stale half; the reload itself is what clears it. With a restart owed as well the chip offers
 * that alone, and the page reloads when the daemon is back. */
function SelfOffer() {
  const self = useStore((s) => s.self);
  const rebuilt = useStore((s) => s.rebuilt);
  const repos = useStore((s) => s.repos);
  const sock = useSock();
  // once a restart is asked for, the update chip says how it is going; two chips would both offer it
  const asked = useStore((s) => s.update?.restarting != null);
  const notice = selfNotice(self, repos, rebuilt);
  if (!notice || asked) return null;
  const word = notice.busy
    ? "rebuilding"
    : notice.reload
      ? "reload Toyon"
      : notice.build === "rebuild"
        ? "rebuild Toyon"
        : (notice.build ?? "restart Toyon");
  const act = () => {
    if (notice.reload) window.location.reload();
    else if (self) sock?.send(notice.build ? { t: "run-after-land", repoId: self.repoId } : { t: "restart-daemon" });
  };
  return (
    <Offer icon="reload" busy={notice.busy} onClick={act} {...tip(notice.text, undefined, { detail: notice.detail })}>
      {word}
    </Offer>
  );
}

/** Toyon updates itself without a word; this shows only when that needs a person: an install that
 * failed, which a press tries again, or a pressed restart waiting on a reply. Where a managed
 * policy turned updates off there is nothing to offer: a bar chip is removed, never greyed. */
function UpdateOffer() {
  const update = useStore((s) => s.update);
  const updates = useStore((s) => s.managed.updates);
  const sock = useSock();
  const notice = updateNotice(update);
  if (!notice || !updates) return null;
  return (
    <Offer
      icon="reload"
      busy={notice.busy}
      onClick={() => {
        if (notice.retry) sock?.send({ t: "update-now" });
      }}
      {...tip(notice.text)}
    >
      {notice.word}
    </Offer>
  );
}

/** The first page after Toyon updated itself: what changed, offered once. Toyon updates without a
 * word and the tabs reload by themselves, so this is the one sign a release happened. A press
 * opens the notes and takes the chip with it, and the next page load drops it either way; nothing
 * waits on it, so it is an offer and never a notice, and it has no dismiss of its own. */
function NotesOffer() {
  const dispatch = useDispatch();
  const to = useStore(whatsNew);
  const from = useStore((s) => s.ranBefore);
  // the new-project view stands for every pane, and the press would be refused there
  const newProject = useStore((s) => s.newProject !== null);
  if (!to || !from || newProject) return null;
  const { word, text } = notesOfferText(from, to);
  return (
    <Offer icon="book" onClick={() => dispatch({ a: "open-release-notes" })} {...tip(text)}>
      {word}
    </Offer>
  );
}

/** A machine that has a public name, or could (Tailscale signed in with HTTPS on), opens on a
 * phone from here, at the head of the tools: the devices card, which leads with the address.
 * Until a device has been let in it says so in words, since nothing else tells anyone the
 * machine can be opened elsewhere; after that it is the devices glyph alone, a tool like the
 * ones beside it, named for the card it opens, which lists other machines as well as phones.
 * The glyph is the card's wherever a door to it is drawn. Never on a phone, which is the thing
 * that would scan it. */
function PhoneButton() {
  const dispatch = useDispatch();
  const shown = useStore(canOfferPhone);
  const letIn = useStore((s) => s.letIn);
  const open = useStore((s) => s.overlay?.kind === "devices");
  if (!shown) return null;
  const toggle = () => dispatch({ a: "toggle", overlay: { kind: "devices" } });
  if (letIn) {
    return (
      <IconButton
        icon="devices"
        label="Your devices"
        tone="chrome"
        on={open}
        tipAlign="end"
        aria-expanded={open}
        onClick={toggle}
      />
    );
  }
  return (
    <Offer
      icon="devices"
      aria-expanded={open}
      onClick={toggle}
      {...tip("Open this machine on your phone, and let it in")}
    >
      open on phone
    </Offer>
  );
}
