// What a plan hands off, as a track under the editor pane's head: the plan first, when the page
// has one, then one pill per piece in the track's order (chat/handoff.ts), led by the mark the
// chat's handed-off row wears. A segmented track and not the pane's own strip, because the strip
// in the head read as the file's title, a caption over the text, and was passed over. The head
// keeps the file's title and its actions. A pill is a title, with the row's dot once the piece
// became a worktree, as the rail draws it: the open piece's fate is the line under its title, so
// a word on the pill said it twice. The pills keep to one line and scroll, with a fade on the edge
// that has more. A list of one has no track: there is nothing to switch between. A piece's page
// is its title, then a line only when the line says something the pill does not (bylineShown),
// then its text at a document's scale. The track stays put while the text scrolls, and a sibling
// opening the origin's plan sees the same track.

import { type AttachmentRef, leadHeading, type Piece, type PieceFate, pieceDoc } from "@toyon/shared";
import { useMemo, useRef, useState } from "react";
import { useSock, useStore, useUrls } from "../../state/context.tsx";
import { worktreeById } from "../../state/store.ts";
import { Button } from "../../ui/Button.tsx";
import { useOnChange } from "../../ui/hooks.ts";
import { Icon } from "../../ui/Icon.tsx";
import { type TabItem, Tabs, type TabsProps } from "../../ui/Tabs.tsx";
import { tip } from "../../ui/Tooltip.tsx";
import { FileChip } from "../chat/FileChip.tsx";
import {
  bylineShown,
  deciding,
  effectiveFate,
  fateSentence,
  fatesFor,
  fateWord,
  type HandoffItem,
  inProject,
  ownParts,
  type PieceStanding,
  pieceFate,
  pieceMark,
  pieceOrder,
  pieceStanding,
  waitHere,
  waitOf,
  waitsOnSelf,
} from "../chat/handoff.ts";
import { ImageChip } from "../chat/ImageChip.tsx";
import { useMarkdown } from "../chat/markdown.ts";
import { PasteChip } from "../chat/PasteChip.tsx";
import { PickChip } from "../chat/PickChip.tsx";
import { ShotChip } from "../chat/ShotChip.tsx";
import { units } from "../chat/tied.ts";
import { WorktreeChip } from "../chat/WorktreeChip.tsx";
import { dotClass } from "../util.ts";
import { MarkdownPreview } from "./MarkdownPreview.tsx";

function Chips({ refs, worktreeId }: { refs: AttachmentRef[]; worktreeId: string }) {
  const urls = useUrls();
  if (refs.length === 0) return null;
  return (
    <div className="editor-piece-chips">
      {units(refs).map((unit) => {
        if (unit.kind === "shot") {
          const { pick, image } = unit;
          return (
            <ShotChip
              key={`shot-${pick.n}`}
              className="in-chat"
              pick={pick}
              picture={{ ...image, src: urls.attachment(worktreeId, image.file) }}
            />
          );
        }
        const a = unit.item;
        return a.kind === "image" ? (
          <ImageChip
            key={`image-${a.n}`}
            className="in-chat"
            src={urls.attachment(worktreeId, a.file)}
            n={a.n}
            name={a.name}
            width={a.width}
            height={a.height}
            bytes={a.bytes}
          />
        ) : a.kind === "file" ? (
          <FileChip
            key={`file-${a.n}`}
            className="in-chat"
            name={a.name}
            bytes={a.bytes}
            href={a.text ? urls.attachment(worktreeId, a.file) : undefined}
          />
        ) : a.kind === "paste" ? (
          <PasteChip
            key={`paste-${a.n}`}
            className="in-chat"
            n={a.n}
            name={a.name}
            source={a.source}
            lines={a.lines}
            chars={a.chars}
            preview={a.preview}
            href={urls.attachment(worktreeId, a.file)}
          />
        ) : (
          <PickChip key={`pick-${a.n}`} className="in-chat" pick={a} worktreeId={worktreeId} />
        );
      })}
    </div>
  );
}

/** what the piece became, as the line over its text says it where there is no row to open */
function standingWords(s: PieceStanding, piece: Piece): string {
  const where = inProject(piece, "repoName" in s ? s.repoName : undefined);
  switch (s.kind) {
    case "starting":
      return "Starting.";
    case "failed":
      return `Could not start: ${s.error}`;
    case "here":
      return "This worktree's agent does it.";
    case "skipped":
      return "Skipped: nothing happened to it.";
    case "dropped":
      return s.reason;
    case "sent":
      return `Sent to ${s.title ?? "the worktree"}${where}.`;
    case "worktree":
      return `A worktree of its own${where}: ${s.title ?? "open it from the line above its text"}.`;
    case "queued":
      return `Queued until ${s.after ? (s.after.kind === "branch" ? s.after.branch : s.after.title) : (s.said ?? "its turn")} lands.`;
  }
}

/**
 * The track's pills: the plan's when the page has one (`plan` is its label), then the pieces. A
 * pill is a title, with the row's dot once the piece became a worktree; its fate is the line under
 * the open page's title, one press away, so a pill carries no tip. `current` and `onPick` are the
 * pane's, since the open pill is the pane's state and not the list's. Nothing for a page with no
 * list, and nothing for one pill, which has nothing to switch to.
 */
export function usePieceTabs(
  item: HandoffItem | null,
  plan: string | null,
  current: string,
  onPick: (id: string) => void,
): Omit<TabsProps<string>, "end"> | undefined {
  const rows = useStore((s) => s.visible);
  return useMemo(() => {
    if (!item) return undefined;
    const items: TabItem<string>[] = [];
    if (plan !== null) items.push({ id: "plan", label: plan });
    for (const piece of pieceOrder(item)) {
      const mark = pieceMark(item, piece);
      // the row's own dot, so the track reads as the rail does; a row gone from the rail has none
      const row = "worktreeId" in mark ? rows.find((r) => r.worktree.id === mark.worktreeId) : undefined;
      items.push({
        id: piece.id,
        lead: row ? <span className={`dot ${dotClass(row)}`} /> : null,
        label: piece.title,
      });
    }
    if (items.length < 2) return undefined;
    return { items, current, onPick, owner: "handoff", label: "the plan and what it hands off", segmented: true };
  }, [item, plan, current, onPick, rows]);
}

/** The track under the pane's head: the handed-off mark, then the pills on one line. Pills past
 * the edge scroll, and the edge they are past fades, so the row says there is more; the open pill
 * is brought into view whenever it changes, since the default one can sit past the edge. */
export function HandoffTrack({ tabs }: { tabs: Omit<TabsProps<string>, "end"> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ start: false, end: false });
  // the fades follow the list: read on its scroll and on its size, and again when the pills change
  useOnChange([tabs.items], () => {
    const list = ref.current?.querySelector<HTMLElement>(".tabs-list");
    if (!list) return;
    const read = () => {
      const at = list.scrollLeft;
      const start = at > 1;
      const end = at + list.clientWidth < list.scrollWidth - 1;
      setMore((m) => (m.start === start && m.end === end ? m : { start, end }));
    };
    read();
    list.addEventListener("scroll", read, { passive: true });
    const seen = new ResizeObserver(read);
    seen.observe(list);
    return () => {
      list.removeEventListener("scroll", read);
      seen.disconnect();
    };
  });
  useOnChange([tabs.current], () => {
    ref.current
      ?.querySelector<HTMLElement>('.tabs-list [data-state~="current"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  return (
    <div
      ref={ref}
      className="editor-handoff-track"
      data-more-start={more.start ? "" : undefined}
      data-more-end={more.end ? "" : undefined}
    >
      <span className="editor-handoff-mark" {...tip("Handed off from this plan")}>
        <Icon name="handoff" />
      </span>
      <Tabs {...tabs} />
    </div>
  );
}

/** what became of the open piece, as the line over its text states it: standingWords, with the
 * row's chip in place of its name where there is a row to open */
function Standing({ item, piece, worktreeId }: { item: HandoffItem; piece: Piece; worktreeId: string }) {
  const s = pieceStanding(item, piece);
  // a part that waits for this worktree's own landing, for as long as the record still holds it:
  // once its landing came the agent is on it, and the wait is no longer true
  const self = useStore((st) => st.visible.find((r) => r.worktree.id === worktreeId)?.worktree);
  const waitsHere = waitsOnSelf(piece, worktreeId) && !!self && ownParts(self).includes(piece.title);
  const where = inProject(piece, "repoName" in s ? s.repoName : undefined);
  switch (s.kind) {
    case "starting":
      return <span className="live-text">starting</span>;
    case "failed":
    case "skipped":
    case "dropped":
      return <>{standingWords(s, piece)}</>;
    case "sent":
      return (
        <>
          Sent to {s.worktreeId ? <WorktreeChip id={s.worktreeId} title={s.title} /> : (s.title ?? "the worktree")}
          {where}.
        </>
      );
    case "worktree":
      return (
        <>
          A worktree of its own{where}: <WorktreeChip id={s.worktreeId} title={s.title} />.
        </>
      );
    case "queued":
      return (
        <>
          Queued until{" "}
          {s.after?.kind === "branch" ? (
            <WorktreeChip id={s.after.id} title={s.after.branch} />
          ) : (
            (s.after?.title ?? s.said ?? "its turn")
          )}{" "}
          lands.
        </>
      );
    case "here": {
      // the wait the origin's own work named: a branch by its row, a piece by the worktree it
      // became, which the line under the box says too for as long as it stands
      if (waitsHere) return <>This worktree's agent does it, once this lands.</>;
      const after = waitsOnSelf(piece, worktreeId) ? undefined : piece.after;
      const on = after && "piece" in after ? item.pieces.find((p) => p.id === after.piece) : undefined;
      const became = on ? pieceStanding(item, on) : null;
      const wait =
        after && "id" in after ? (
          <WorktreeChip id={after.id} title={after.title} />
        ) : became && (became.kind === "worktree" || became.kind === "sent") && became.worktreeId ? (
          <WorktreeChip id={became.worktreeId} title={became.title ?? on?.title} />
        ) : on ? (
          on.title
        ) : null;
      return wait ? <>This worktree's agent does it, once {wait} lands.</> : <>This worktree's agent does it.</>;
    }
  }
}

/** A piece's page: the document its worktree is born with (pieceDoc), read as that file is, at a
 * document's scale with its links and images resolved against the file the list sits on. The
 * document's title first, drawn by the same renderer as the rest. Then a line, when it says
 * something the pill does not: while the list is the person's it states the fate and offers the
 * others; once answered, what became of the piece with the row to open. Then the attachments the
 * piece carries, and the body. `alone`: the page has no track over it, so the line is the only
 * place the fate is said. */
export function PiecePage({
  item,
  piece,
  alone,
  worktreeId,
  path,
  version,
  openSeq,
  focus,
  onChat,
}: {
  item: HandoffItem;
  piece: Piece;
  alone: boolean;
  worktreeId: string;
  /** the file the list sits on, which the piece's relative links and images are read from */
  path: string;
  version: string | null | undefined;
  openSeq: number;
  focus: boolean;
  onChat: (selected: string) => void;
}) {
  const sock = useSock();
  const press = (fate: PieceFate) => sock?.send(pieceFate(item, worktreeId, piece.id, fate));
  const fate = effectiveFate(item, piece);
  // done here the piece keeps its wait only while the branch it named is open and unlanded, which
  // is the row's to say
  const awaitedId = piece.after && "id" in piece.after ? piece.after.id : undefined;
  const awaited = useStore((s) => worktreeById(s, awaitedId)?.worktree);
  const wait = fate === "here" ? waitHere(item, piece, awaited) : waitOf(item, piece);
  const others = deciding(item) ? fatesFor(piece, item.pieces).filter((f) => f !== fate) : [];
  // the document always opens with a heading, which the line is drawn under
  const { title, rest } = useMemo(() => leadHeading(pieceDoc(piece)), [piece]);
  const heading = useMarkdown(`# ${title}`);
  const byline = bylineShown(item, piece, alone) && (
    <p className="editor-piece-line hint">
      {deciding(item) ? (
        <>
          {fateSentence(piece, fate, wait, waitsOnSelf(piece, worktreeId))}
          {others.length > 0 && (
            <>
              {" "}
              Instead:{" "}
              {others.map((f, i) => (
                <span key={f}>
                  {i > 0 && " · "}
                  <Button variant="inline" onClick={() => press(f)}>
                    {f === "send" && piece.to ? `send to ${piece.to.title}` : fateWord(piece, f)}
                  </Button>
                </span>
              ))}
            </>
          )}
        </>
      ) : (
        <Standing item={item} piece={piece} worktreeId={worktreeId} />
      )}
    </p>
  );
  const lead = (
    <div className="md md-preview editor-piece-head">
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: html is DOMPurify-sanitized markdown output */}
      <div dangerouslySetInnerHTML={{ __html: heading }} />
      {byline}
      <Chips refs={piece.attachments} worktreeId={worktreeId} />
    </div>
  );
  return (
    <MarkdownPreview
      text={rest}
      path={path}
      worktreeId={worktreeId}
      version={version}
      openSeq={openSeq}
      focus={focus}
      onChat={onChat}
      lead={lead}
    />
  );
}
