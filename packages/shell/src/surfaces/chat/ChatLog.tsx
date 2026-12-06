import {
  type ArchivedWorktree,
  type AttachmentInput,
  type AttachmentKind,
  isBusy,
  nextNumbers,
  numbered,
  numbersAfter,
  type OwnedWorktree,
  type PickMeta,
  pasteSummary,
  SHELL_TOOL,
  type WorktreeStatus,
} from "@toyon/shared";
import { type ComponentProps, useCallback, useMemo, useRef, useState } from "react";
import { previewBus } from "../../app/previewBus.ts";
import { takeBackQueued } from "../../state/attach.ts";
import { useDispatch, useSock, useStore, useStoreInstance, useUrls } from "../../state/context.tsx";
import { openSource } from "../../state/openSource.ts";
import type { OutboxEntry } from "../../state/outbox.ts";
import { useLocalField } from "../../state/selectors.ts";
import { localOf, type PendingAttachment, sentAttachments } from "../../state/store.ts";
import { IconButton } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { DocumentFind } from "../../ui/DocumentFind.tsx";
import { isFind } from "../../ui/find.ts";
import { useOnChange, useSecondsSince, useTail } from "../../ui/hooks.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Spinner } from "../../ui/Spinner.tsx";
import { type SelectionScope, selectedText, useKeyWithin, useSelectAllWithin } from "../../ui/selectAll.ts";
import { elapsed, pickLabel } from "../util.ts";
import { AttachmentSet } from "./AttachmentSet.tsx";
import { ChatItemView, QUIET_AFTER, ThoughtRow, ToolRow } from "./ChatItemView.tsx";
import { openCard } from "./cards.ts";
import { openChatLink } from "./chatLink.ts";
import { FileChip } from "./FileChip.tsx";
import { FOOT } from "./foot.ts";
import {
  type ChatEntry,
  groupTools,
  heldRow,
  indexOfSeq,
  openRow,
  ownCallRunning,
  placeSpawns,
  queuedRows,
  reuseEntries,
  spawnsAtWork,
  type ToolEntry,
} from "./group.ts";
import { ImageChip } from "./ImageChip.tsx";
import { MentionText } from "./Mentions.tsx";
import { useMentionDots } from "./mentionDots.ts";
import { PasteChip } from "./PasteChip.tsx";
import { PickChip } from "./PickChip.tsx";
import { isBlank } from "./recall.ts";
import { cachedRows, type RowCache } from "./rowCache.ts";
import { ShotChip } from "./ShotChip.tsx";
import { units } from "./tied.ts";
import { useFold } from "./useFold.ts";
import { chatPanel } from "./useIntake.ts";

/** the panel the log sits in, whichever placement mounted it: ⌘F from the composer under the log
 * means the conversation above it, as it does in Slack */
const panelRef = {
  get current() {
    return chatPanel.el;
  },
};

/** select-all is the rows: the log ends in the box, which is not what was read, and a caret in
 * the box keeps the browser's select-all of what is typed */
const ROWS: SelectionScope = { upTo: (el) => el.querySelector(":scope > .jump-seat"), except: FOOT };

/** What a queued message carries, on its row: the chips it was sent with, numbered as they will be
 * when it goes, and nothing to take off, since the message is taken back whole. An image and a
 * file are read from where they were uploaded, which the message holds until it is recorded; one
 * still uploading (a message waiting in the outbox) is drawn from the bytes this tab holds, and
 * the row's tag says that it waits, so the chip does not say it again. */
function QueuedChips({
  items,
  next,
  worktreeId,
  onOpen,
}: {
  items: readonly (AttachmentInput | PendingAttachment)[];
  next: Readonly<Record<AttachmentKind, number>>;
  worktreeId: string;
  onOpen: (path: string, line: number) => void;
}) {
  const urls = useUrls();
  // numbered on the list as it is sent, whatever is drawn as one chip
  const numberOf = new Map(numbered(items, next));
  const srcOf = (a: Extract<(typeof items)[number], { kind: "image" }>) =>
    ("local" in a && a.local) || urls.upload(a.upload);
  return (
    <AttachmentSet>
      <div className="msg-attachments">
        {units(items).map((unit) => {
          if (unit.kind === "shot") {
            const { pick, image } = unit;
            return (
              <ShotChip
                key={`shot-${numberOf.get(pick)}`}
                className="in-chat"
                pick={pick}
                picture={{
                  src: srcOf(image),
                  n: numberOf.get(image) ?? 0,
                  name: image.name,
                  width: image.width,
                  height: image.height,
                  progress: "progress" in image ? image.progress : undefined,
                }}
                onOpen={onOpen}
              />
            );
          }
          const a = unit.item;
          const n = numberOf.get(a) ?? 0;
          return a.kind === "image" ? (
            <ImageChip
              key={`image-${n}`}
              className="in-chat"
              src={srcOf(a)}
              n={n}
              name={a.name}
              width={a.width}
              height={a.height}
              bytes={a.bytes}
              progress={"progress" in a ? a.progress : undefined}
            />
          ) : a.kind === "file" ? (
            <FileChip
              key={`file-${n}`}
              className="in-chat"
              name={a.name}
              bytes={a.bytes}
              href={a.text && a.upload ? urls.upload(a.upload) : undefined}
              progress={"progress" in a ? a.progress : undefined}
            />
          ) : a.kind === "paste" ? (
            <PasteChip
              key={`paste-${n}`}
              className="in-chat"
              n={n}
              name={a.name}
              source={a.source}
              {...pasteSummary(a.text)}
              text={a.text}
            />
          ) : (
            <PickChip key={`pick-${n}`} className="in-chat" pick={a} worktreeId={worktreeId} onOpen={onOpen} />
          );
        })}
      </div>
    </AttachmentSet>
  );
}

/** A message this tab sent that is still on its way to the daemon: an upload it names has not
 * landed (outbox.ts). A queued row, since that is what it is, this side of the socket: the tag
 * says what it waits on, the chip says which, and it can be taken back into the box or dropped. */
function HeldRow({
  entry,
  next,
  worktreeId,
  root,
  onOpen,
}: {
  entry: OutboxEntry;
  next: Readonly<Record<AttachmentKind, number>>;
  worktreeId: string;
  root: string | undefined;
  onOpen: (path: string, line: number) => void;
}) {
  const dispatch = useDispatch();
  const sock = useSock();
  const text = useLocalField(entry.id, "draft");
  const items = useLocalField(entry.id, "attachments");
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the links inside are the controls; the root only routes their clicks
    <div className="msg-user queued-msg" onClick={(e) => openChatLink(e, root, worktreeId, { sock, dispatch })}>
      <span className="queued-tag">
        <Icon name="clock" className="icon-inline" />
        {/* the one waiting row with something under way: the bytes are moving, so the word shines
            the way a running call's does, where a queued message holds still */}
        <span className="live-text">uploading</span>
      </span>
      <span className="queued-actions">
        <IconButton
          icon="edit"
          label="Edit: puts it back in the input"
          onClick={() => dispatch({ a: "unsend", id: entry.id })}
        />
        <IconButton
          icon="close"
          label="Remove: it is not sent"
          onClick={() => dispatch({ a: "drop-out", id: entry.id })}
        />
      </span>
      <div className="queued-text">
        {items.length > 0 && <QueuedChips items={items} next={next} worktreeId={worktreeId} onOpen={onOpen} />}
        <MentionText text={text} worktreeId={worktreeId} root={root} />
      </div>
    </div>
  );
}

/** no spawn at work: one frozen set, so a turn that is over keys the same placement every render */
const NONE: ReadonlySet<string> = new Set();

/** a row of the log: which component draws it, with what (rowCache.ts) */
type LogRow =
  | { kind: "tool"; props: ComponentProps<typeof ToolRow> }
  | { kind: "thought"; props: ComponentProps<typeof ThoughtRow> }
  | { kind: "item"; props: ComponentProps<typeof ChatItemView> };

/** the transcript for the active worktree: items, working indicator, waiting messages, jump-down pill.
 * `lead` is a line the conversation starts from: the first child of the log, so it sits on the
 * composer in an empty chat and scrolls up as the conversation grows, the way a message would.
 * `tail` is the last thing said, after every message. `foot` is the box (and the lead row's intro
 * over it): on the desk it stands under the log, so the log's scrollbar ends above it; on the
 * phone it is the log's own last child, sticky at the scroller's foot, so it rides with the end
 * of the transcript (chat.css, useFold). A removed worktree's chat is
 * `archived` instead of `active`: the same log under the same id, with nothing running in it. One
 * toyon does not run is `found`: an empty log under the row's id, holding what its box sends on
 * the way. */
export function ChatLog({
  active,
  archived,
  found,
  lead,
  tail,
  foot,
}: {
  active: OwnedWorktree | null;
  archived?: ArchivedWorktree | null;
  found?: WorktreeStatus | null;
  lead?: React.ReactNode;
  tail?: React.ReactNode;
  foot?: React.ReactNode;
}) {
  const sock = useSock();
  const store = useStoreInstance();
  const dispatch = useDispatch();
  const phone = useStore((s) => s.frame === "phone");
  const id = active?.worktree.id ?? archived?.id ?? found?.id ?? null;
  const items = useLocalField(id, "chat");
  const queue = useLocalField(id, "queue");
  const sending = useLocalField(id, "sending");
  // each queued message's chips count on from the sent ones and from the messages queued ahead of it
  const sentNumbers = useMemo(() => nextNumbers(sentAttachments(items)), [items]);
  const queuedNumbers = useMemo(() => {
    let at = sentNumbers;
    return queue.map((q) => {
      const mine = at;
      at = numbersAfter(at, q.attachments ?? []);
      return mine;
    });
  }, [queue, sentNumbers]);
  // messages this tab sent that wait for an upload to land (outbox.ts): behind the queue, since
  // the daemon has not had them yet, and numbered on from it
  const outbox = useStore((s) => s.outbox);
  const held = useMemo(() => {
    let at = queue.reduce((n, q) => numbersAfter(n, q.attachments ?? []), sentNumbers);
    return outbox
      .filter((entry) => entry.log === id)
      .map((entry) => {
        const mine = at;
        at = numbersAfter(
          at,
          entry.kinds.map((kind) => ({ kind })),
        );
        return { entry, next: mine };
      });
  }, [outbox, id, queue, sentNumbers]);
  // Every send passes through the daemon's queue on its way to the agent, for as long as the
  // session takes to open or a hold on the tree lasts. The bubble drawn at the press is that same
  // message, so its queued row would say it twice and lift the log by a row until it drained.
  const echoed = sending?.message ? queue.findIndex((q) => q.text === sending.message?.text) : -1;
  const logRef = useRef<HTMLDivElement>(null);
  // the agent's marks on the project's rows wear the rows' live dot, stamped in place
  useMentionDots(logRef, id);
  // a hand resting on the transcript: select-all is the conversation, not the shell around it
  useSelectAllWithin(logRef, ROWS);
  // and so is find: the browser's would read the rail and the panes with it, and count what is
  // not on screen. A selection in the log at the press is what is looked for. The box, once open,
  // answers ⌘F itself, so a press with the caret in it never reaches here. A hand on the chrome
  // (the rail, a dock, the bar) means the conversation as well: it is what is on screen to read.
  const [find, setFind] = useState<{ seed: string; seq: number } | null>(null);
  const openFind = useCallback(() => {
    const seed = (logRef.current && selectedText(logRef.current)) ?? "";
    setFind((f) => ({ seed: seed || f?.seed || "", seq: (f?.seq ?? 0) + 1 }));
  }, []);
  const fromChrome = useCallback(
    // a pane is a surface of its own: one that answers ⌘F took the key before it got here, and
    // the rest keep the browser's. So does an overlay, which holds the keyboard over the chat.
    (held: Element | null) => !held?.closest("[data-pane]") && !store.getState().overlay,
    [store],
  );
  useKeyWithin(panelRef, isFind, openFind, fromChrome);
  const closeFind = (current: Range | null) => {
    setFind(null);
    // the box goes, the match stays, as the reader's selection
    if (current) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(current);
    }
  };

  // the log tails the conversation: the newest line stays in view until the reader scrolls up.
  // While they scroll, one pill at the foot of the log offers the rest of the way in the direction
  // they are going, the start or the end, and fades when they settle to read. Something arriving
  // while they are up names itself on the pill and stays. Another chat opens at its end.
  const follow = useTail(logRef, items);
  useOnChange([id], () => follow.jump());
  const upSeg = follow.offStart && follow.moving === "up";
  const downSeg = follow.offEnd && (follow.moving === "down" || follow.away);
  // A press on a segment keeps the caret where it is. On a phone the pill is tapped with the
  // keyboard up, and a press that moved focus to the button would drop it: the log grows by the
  // keyboard's height under the finger, and the tap is spent on that instead of the jump.
  const keepCaret = (e: React.MouseEvent) => e.preventDefault();
  const jump = (upSeg || downSeg) && (
    <div className={cx("jump", follow.away && "jump-news")}>
      {upSeg && (
        <button className="jump-up" onMouseDown={keepCaret} onClick={follow.start} data-tip="Jump to start">
          <Icon name="caret-up" className="icon-inline" />
        </button>
      )}
      {downSeg && (
        <button className="jump-down" onMouseDown={keepCaret} onClick={follow.jump} data-tip="Jump to latest">
          <Icon name="caret" className="icon-inline" />
          {follow.away && " new messages"}
        </button>
      )}
    </div>
  );
  // On a phone, a reader up in the log wants the screen for it: the box rides down with the end
  // of the transcript as they scroll up, one piece with it, and once it has ridden as far as its
  // top rows it stops on them and the bar folds to its row, and both stay that way until the end
  // is back within the box's reach. By place and not by the hand, unlike the pill: bars that came
  // and went with each turn of the thumb were a thing to watch, and the end is the one place the
  // box and the name are for.
  const setReading = useCallback((on: boolean) => dispatch({ a: "reading", on }), [dispatch]);
  useFold(logRef, phone, setReading);

  // The composer's walk back through what was sent marks the row it is on and brings that row to
  // the top of the log, so what came after it is what fills the pane. A walk that ends in a blank box
  // (esc, a send, down past the newest) puts the log back where it began, pinned to the bottom if it
  // was; one that ends in an edit leaves the log on the message being edited.
  const mark = useLocalField(id, "mark");
  const walkAt = mark?.by === "walk" ? mark.at : undefined;
  const walkStart = useRef<{ bottom: boolean; top: number } | null>(null);
  // the marked row to the top of the log, a walk's or a search hit's
  const scrollToMarked = () => {
    const el = logRef.current;
    const row = el?.querySelector<HTMLElement>(':scope > [data-state~="cursor"]');
    if (!el || !row) return;
    const pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - pad;
    follow.read();
  };
  useOnChange([walkAt], () => {
    const el = logRef.current;
    if (!el) return;
    if (walkAt === undefined) {
      const start = walkStart.current;
      walkStart.current = null;
      if (!start || !isBlank(localOf(store.getState(), id).draft)) return;
      if (start.bottom) follow.jump();
      else {
        el.scrollTop = start.top;
        follow.read();
      }
      return;
    }
    walkStart.current ??= { bottom: follow.pinned(), top: el.scrollTop };
    scrollToMarked();
  });
  // A send goes to the end from wherever the reader was: the reply is what they are waiting for
  // now, and the message just sent is its only anchor. Pinning here, before the message lands,
  // is what keeps it in view once it does; the pill is for what arrives while they read, not this.
  // Declared after the walk's effect so that a walk ending in a send jumps rather than restores.
  const sent = useLocalField(id, "sent");
  useOnChange([sent], () => {
    if (sent) follow.jump();
  });
  // a message held for an upload is a send as well, at the press: the row it waits on is the anchor
  const heldCount = held.length;
  const heldBefore = useRef(heldCount);
  useOnChange([heldCount], () => {
    if (heldCount > heldBefore.current) follow.jump();
    heldBefore.current = heldCount;
  });
  // A hit picked in the chats palette marks its row the same way. The chat may still be on its way
  // (a worktree this tab had not opened, an archived page), so the row arriving scrolls to it as
  // well as the pick does; `n` scrolls again when the same hit is picked twice.
  const reveal = mark?.by === "reveal" ? mark : undefined;
  const revealAt = useMemo(() => (reveal ? indexOfSeq(items, reveal.seq) : -1), [items, reveal]);
  const markAt = walkAt ?? (revealAt >= 0 ? revealAt : undefined);
  useOnChange([reveal?.n, revealAt], () => {
    if (revealAt >= 0) scrollToMarked();
  });

  // stable across renders so memoized rows don't re-render on every delta
  const onPickHover = useCallback(
    (p: PickMeta, entering: boolean) => {
      if (!id) return;
      if (entering) previewBus.post(id, { type: "highlight-selector", selector: p.selector, label: pickLabel(p) });
      else previewBus.post(id, { type: "highlight-clear" });
    },
    [id],
  );

  const busy = isBusy(active?.agent);
  // the ask in the box under the log, with the stop on its own floor: a row here saying the agent
  // waits, with a second stop, said what the box already says. Parked, the box is the plain one
  // again and this row is the log's word that the turn is waiting on you.
  const cardParked = useLocalField(id, "cardParked");
  const askInBox = useMemo(() => {
    const card = openCard(items);
    return !!card && cardParked !== card.id;
  }, [items, cardParked]);
  const wt = active?.worktree;
  // one array per worktree: a fresh one on every render would defeat the rows' memo. An archived
  // chat's paths are under the directory it had, which is gone but is still what they are relative to
  const root = wt?.path ?? archived?.path ?? found?.path;
  const roots = useMemo(() => (root ? [root] : []), [root]);
  // calls that did the same thing to the same file, back to back, are one row carrying a count,
  // and a subagent's calls are the run under the row that started it. The turn's state is in it
  // for one row: a tool load at the foot is the next call's opening while the agent is in a turn
  // and nothing once the turn ended on it (loadRow in group.ts)
  const grouped = useMemo(() => groupTools(items, roots, busy), [items, roots, busy]);
  // A subagent at work is not in the transcript yet: its row floats at the foot of the log, under
  // everything the main agent has done since, shining with its count ticking, and joins the flow
  // where its work ended once it is done (placeSpawns in group.ts). Each floating row carries its
  // own count, on the subagent's call that is executing when the fold is open and on its own line
  // when closed, so a fan-out of three says which one is slow. Nothing floats once the turn is over:
  // a turn that ended on a subagent's call would otherwise hold its row at the foot for good.
  const atWork = useMemo(() => (busy ? spawnsAtWork(items) : NONE), [busy, items]);
  const placed = useMemo(() => placeSpawns(grouped, atWork), [grouped, atWork]);
  const floating = placed.floating;
  // a row that prints the same as last render is last render's entry (reuseEntries), which is what
  // lets the row cache below hand React the element it had; the array itself holds when every row
  // did, and so does everything read off it below. Kept across renders in a ref: it is this
  // render's own output, so the write is safe to repeat.
  const lastFlow = useRef<ChatEntry[]>([]);
  const entries = useMemo(() => {
    lastFlow.current = reuseEntries(lastFlow.current, placed.flow);
    return lastFlow.current;
  }, [placed]);
  // the one row that opens itself while the agent runs; everything else in the turn is a line.
  // A turn stopped on a question is still the turn: the thought before the ask stays open while
  // the box waits, since it is the case the question is made from.
  const working = active?.agent === "working";
  const inTurn = working || active?.agent === "waiting";
  const liveRow = useMemo(() => (inTurn ? openRow(entries) : -1), [inTurn, entries]);
  // the live marks and the word are about now, not about what is open: the agent is thinking only
  // while the thought is the newest thing in the log, and the thought stays open well past that.
  // A reply arriving is the same motion: the words landing say busy where the reader is looking,
  // so the row below stays out of it the way it does for a thought
  const last = entries.at(-1);
  const streaming =
    working && last && "item" in last && (last.item.kind === "thinking" || last.item.kind === "assistant")
      ? entries.length - 1
      : -1;
  // the newest `!` command is the one whose output is open; each one closes the one before it.
  // Read over every row and not the flow alone: a running one floats, and the one before it, back
  // in the flow, would open again as the flow's newest.
  const newestShell = grouped.findLast((e) => "tools" in e && e.tools[0]?.name === SHELL_TOOL)?.at;
  // How long the log has been silent, in whole seconds. Between two calls nothing is in flight and
  // no row is live, and that gap is most of a turn; a mark that moves would say "busy" the same way
  // whether the agent is thinking or wedged, and this is the one signal that changes with the
  // difference: nothing while results keep landing, a number climbing when they stop. It measures
  // silence rather than the turn, so a running call counts too: a hung command is silence.
  // The stamp is the store's, not this component's: the log is one component showing whichever
  // worktree is active, so a stamp kept here would start over on every switch back. The render
  // that lands a result already sees the new stamp, so the count leaves in that render.
  const chatAt = useLocalField(id, "chatAt");
  const quiet = useSecondsSince(busy ? chatAt : undefined);
  // A silence has two halves that read differently: the request sitting in the provider's queue,
  // and the model holding the turn with nothing to show. The agent's usage figure lands between
  // them, reported the moment the model starts replying and before any of the reply, so a figure
  // newer than the last item is the model's acknowledgement, and the count restarts there. The
  // figure is not labelled: the one closing the previous reply can land just after a fast call's
  // result and pass for the acknowledgement, and then the queue's wait is counted as the model's.
  // Rare, and the healthy case (acknowledged within a second or two) shows no word at all.
  const usage = useLocalField(id, "usage");
  const heardAt = usage?.heard !== undefined && chatAt !== undefined && usage.heard > chatAt ? usage.heard : undefined;
  const heard = useSecondsSince(busy ? heardAt : undefined);
  // the press, while no status frame has said the row is busy: the daemon is still making the
  // worktree the message starts (a checkout, a branch under the repo lock) or the agent its
  // process, and a mark that spun alone for that long read as the send having gone nowhere
  const sentSecs = useSecondsSince(sending && !busy ? sending.at : undefined);
  // What in the log already says busy where the reader is looking: the shimmer on a running call
  // of the main agent's own (ownCallRunning in group.ts says which calls count), a thought or
  // reply still arriving, or a spawn row floating at the foot. The word under the log shows only
  // when nothing does, in the gap between two calls. A running call's row carries its own count
  // (ToolRow), so under it there is no line at all: one count below could not say which of two
  // calls running at once is the slow one. A floating spawn row counts the same way, from the
  // log's stamp: a subagent's calls land in the log, so its silence is the log's, and the row that
  // says who is working is where the reader looks for how long (ToolRow hands the stamp on to the
  // subagent's executing call once the fold is open). A stalled thought has no row to count on,
  // so its silence alone is still said here.
  const calling = ownCallRunning(items, busy);
  const fanned = floating.length > 0;
  const moving = streaming >= 0 || calling || fanned;
  // The gap between an edit returning and the next call: the edit row keeps its shine for the
  // call that most likely comes next (heldRow in group.ts), as a file being read in pieces does
  // for the next piece, and the mark under the log stays
  // away, so a short gap moves nothing at the foot. A silence past the threshold is news, and
  // the mark's word (thinking, waiting for the model) says whose it is, so the row lets go then.
  const holding = working && !moving && quiet < QUIET_AFTER ? heldRow(entries, roots) : -1;
  // the rows written behind the executing one that have not started, which hold still until they do
  const queued = useMemo(() => queuedRows(entries), [entries]);
  // The one call executing, the head of the batch, and when it got there, stamped by the store
  // (the row is rebuilt on every switch of worktree, so a clock of its own would start over).
  // Its row counts the wait, found by the call's id: a `!` command at the head floats, so the
  // flow's first open row is the agent's own call behind it, which is not the one counting.
  const running = useLocalField(id, "running");
  const sinceOf = (entry: ToolEntry) =>
    running && entry.tools.some((t) => t.id === running.id) ? running.at : undefined;

  // The rows: last render's element wherever the row gets the same props (rowCache.ts), so a token
  // streaming into the foot of a long log costs the rows above it nothing. `worktreeId` is among
  // every row's props, so another worktree's row under the same number is never handed over. The
  // cache is written during render because it is this render's own output: an element is a pure
  // function of its props, so a render React threw away leaves nothing in it that the next one
  // could not have made itself.
  //
  // A fresh element is not a fresh instance: React keeps the component under the same key, with
  // its state. A row's markup is state that follows its text an effect later, throttled to a
  // stream tick (useMarkdown), so a row handed another transcript's item under the same number
  // paints the words it had for a frame to a tick. The key names the worktree too, and a switch
  // mounts the rows anew with the right words on their first paint.
  const fileRoot = active?.worktree.path;
  const keyOf = (at: number) => `${id ?? ""}:${at}`;
  const rowOf = (entry: ChatEntry, i: number): LogRow =>
    "spawn" in entry
      ? { kind: "tool", props: { tools: [entry.spawn], run: entry.run, roots, worktreeId: id } }
      : "tools" in entry
        ? {
            kind: "tool",
            props: {
              tools: entry.tools,
              next: entry.next,
              live: i === liveRow || entry.at === newestShell,
              held: i === holding,
              since: sinceOf(entry),
              queued: queued.has(i),
              roots,
              worktreeId: id,
              // a `!` command is never grouped, so the walk's index is the row's own
              marked: entry.at === markAt,
            },
          }
        : entry.item.kind === "thinking"
          ? {
              kind: "thought",
              props: { item: entry.item, open: i === liveRow, streaming: i === streaming, worktreeId: id, fileRoot },
            }
          : {
              kind: "item",
              props: {
                item: entry.item,
                worktreeId: id,
                onPickHover,
                marked: entry.at === markAt,
                streaming: working && i === entries.length - 1,
              },
            };
  const rowCache = useRef<RowCache<LogRow>>(new Map());
  const cached = cachedRows(rowCache.current, entries, rowOf, (entry, row) =>
    row.kind === "tool" ? (
      <ToolRow key={keyOf(entry.at)} {...row.props} />
    ) : row.kind === "thought" ? (
      <ThoughtRow key={keyOf(entry.at)} {...row.props} />
    ) : (
      <ChatItemView key={keyOf(entry.at)} {...row.props} />
    ),
  );
  rowCache.current = cached.cache;

  const wrap = (
    <div className="chat-wrap">
      <div className="chat-log" ref={logRef}>
        {lead}
        {cached.rows}
        {/* the subagents at work and the commands still running, the agent's in the background and
            the person's own, under everything that landed since they started: the same row, with
            the same key, so it keeps its fold and moves rather than remounts when it settles. A
            `!` command's row is the row it is in the flow: open while it is the newest, counting
            its own run and not the log's silence (the agent's reply landing beside it is not its
            motion), and on the walk. */}
        {floating.map((entry) =>
          "spawn" in entry ? (
            <ToolRow
              key={keyOf(entry.at)}
              tools={[entry.spawn]}
              run={entry.run}
              working
              since={chatAt}
              roots={roots}
              worktreeId={id}
            />
          ) : entry.tools[0]?.name === SHELL_TOOL ? (
            <ToolRow
              key={keyOf(entry.at)}
              tools={entry.tools}
              live={entry.at === newestShell}
              since={sinceOf(entry)}
              roots={roots}
              worktreeId={id}
              marked={entry.at === markAt}
            />
          ) : (
            <ToolRow key={keyOf(entry.at)} tools={entry.tools} since={chatAt} roots={roots} worktreeId={id} />
          ),
        )}
        {/* the row is status alone: the stop is the composer's, in the field's corner, which stays
            put where this row scrolls off as soon as the log is read back. So while a call runs
            above, a spawn row floats, or a thought shimmers and the silence is short, there is no
            row: the shimmer says it, and the call's or the spawn's row counts its own wait. */}
        {/* a message just sent, ahead of the agent's own copy of it: the bubble it will be, chips
            included, and under it the row below, which is one
            element from the press to the first reply so the mark never restarts */}
        {id && sending?.message && (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the links inside are the controls; the root only routes their clicks
          <div className="msg-user" onClick={(e) => openChatLink(e, root, id, { sock, dispatch })}>
            {sending.message.attachments && (
              <QueuedChips
                items={sending.message.attachments}
                next={sentNumbers}
                worktreeId={id}
                onOpen={(path, line) => openSource(store, sock, id, path, line)}
              />
            )}
            {/* the references drawn as the sent row will draw them, a worktree by its title, so
                the bubble does not change its words when the daemon's copy takes its place */}
            <MentionText text={sending.message.text} worktreeId={id} root={root} />
          </div>
        )}
        {active &&
          (sending ||
            (busy &&
              !(active.agent === "waiting" && askInBox) &&
              !calling &&
              !fanned &&
              holding < 0 &&
              !(moving && quiet < QUIET_AFTER))) && (
            <div className="working-row">
              {/* waiting is not activity: it is blocked on you, and the rail keeps that dot steady
                for the same reason */}
              {active.agent === "waiting" ? (
                "waiting for your answer…"
              ) : moving ? (
                // the silence is the news, so it gets the word
                quiet >= QUIET_AFTER && (
                  <span>
                    quiet for<span className="working-num">{elapsed(quiet)}</span>
                  </span>
                )
              ) : (
                <span className="working-mark">
                  {/* the mark and not a word: "working" said what the mark says, and the row is
                    read a hundred times a session. A word stays only where it adds a fact the
                    mark cannot: who is working, or where the wait is. */}
                  <Spinner />
                  {!busy && sending
                    ? sentSecs >= QUIET_AFTER && (
                        <>
                          {/* nothing has taken the message yet: not the model, not the agent's
                            process; the wait is toyon's own, and the word says where it is */}
                          <span className="working-word">waiting for the agent</span>
                          <span className="working-num">{elapsed(sentSecs)}</span>
                        </>
                      )
                    : heardAt !== undefined
                      ? // gated on its own count, not the whole silence: a short think after a long
                        // queue would otherwise flash a word for a wait that has just begun
                        heard >= QUIET_AFTER && (
                          <>
                            {/* with no call open and nothing streaming, a silence this long after the
                            model took the request is the model holding the turn: its thinking is
                            summarized, and the summary lands only once the thought is done, so a
                            long think is a hole in the log. Naming it says where the wait is. Under
                            the threshold a healthy turn would flick the number on and off with
                            every result; past it, the silence is the news */}
                            <span className="working-word">thinking</span>
                            <span className="working-num">{elapsed(heard)}</span>
                          </>
                        )
                      : quiet >= QUIET_AFTER && (
                          <>
                            {/* the model has not taken the request yet: the wait is the provider's
                              queue, not the agent's, and the word says so before it can read as the
                              model working hard */}
                            <span className="working-word">waiting for the model</span>
                            <span className="working-num">{elapsed(quiet)}</span>
                          </>
                        )}
                </span>
              )}
            </div>
          )}
        {/* only an agent that cannot take a message mid-turn leaves one waiting here. The rest go
            into the turn as they are sent, and read as an ordinary message in the place they landed. */}
        {id &&
          queue.map((message, i) =>
            i === echoed ? null : (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the links inside are the controls; the root only routes their clicks
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: the queue is messages in send order; position is the identity, and a removed entry closes the gap
                key={`q-${i}`}
                className="msg-user queued-msg"
                onClick={(e) => openChatLink(e, root, id, { sock, dispatch })}
              >
                <span className="queued-tag">
                  <Icon name="clock" className="icon-inline" />
                  queued
                </span>
                <span className="queued-actions">
                  <IconButton
                    icon="edit"
                    label="Edit: removes from queue, puts it back in the input"
                    onClick={() => takeBackQueued(store, sock, id, i)}
                  />
                  <IconButton
                    icon="close"
                    label="Remove from queue"
                    onClick={() => sock?.send({ t: "unqueue", worktreeId: id, index: i })}
                  />
                </span>
                <div className="queued-text">
                  {message.attachments && (
                    <QueuedChips
                      items={message.attachments}
                      next={queuedNumbers[i] ?? sentNumbers}
                      worktreeId={id}
                      onOpen={(path, line) => openSource(store, sock, id, path, line)}
                    />
                  )}
                  <MentionText text={message.text} worktreeId={id} root={root} />
                </div>
              </div>
            ),
          )}
        {id &&
          held.map(({ entry, next }) => (
            <HeldRow
              key={entry.id}
              entry={entry}
              next={next}
              worktreeId={id}
              root={root}
              onOpen={(path, line) => openSource(store, sock, id, path, line)}
            />
          ))}
        {tail}
        {/* the pill's seat, which on the phone rides with the box and stops over what it keeps on screen */}
        <div className="jump-seat">{jump}</div>
        {phone && foot}
      </div>
      {find && (
        <DocumentFind
          root={logRef}
          body={logRef}
          skip={FOOT}
          seed={find.seed}
          seq={find.seq}
          onClose={closeFind}
          // a match brought into view is a scroll the pin did not make and the reader did not drive
          onReveal={follow.read}
        />
      )}
    </div>
  );
  if (phone) return wrap;
  // the foot under the log on the desk: the log's scrollbar ends above the box, where a bar that
  // ran down beside it read as the box's own
  return (
    <>
      {wrap}
      {foot}
    </>
  );
}
