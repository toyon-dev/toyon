import { FILE_MAX_CHARS, isLead, isLongPaste, limitMessage } from "@toyon/shared";
import { type RefObject, useEffect, useRef } from "react";
import { type Copied, clipboardOfferDone, clipboardPasted } from "../../app/clipboardOffer.ts";
import { readCopiedSource } from "../../app/copiedSource.ts";
import { createFile, nextSeq } from "../../state/actions/file.ts";
import { attachFiles, attachText, attachUpload, noticeIn, roomIn, treeBox } from "../../state/attach.ts";
import type { Store } from "../../state/context.tsx";
import { useSock, useStoreInstance } from "../../state/context.tsx";
import { type ShotTie, tieOf } from "../../state/pending.ts";
import {
  archivedPageOf,
  composerBoxOf,
  type DropZone,
  foundPageOf,
  NEW_PROJECT_BOX,
  worktreeById,
} from "../../state/store.ts";
import type { DaemonSocket } from "../../ws.ts";
import { parentOf } from "../changes/fileTree.ts";
import { cardDropBox } from "./cards.ts";
import { imageFiles, otherFiles, type PreparedImage, prepareImage, readText } from "./images.ts";

/** the chat panel, registered by ChatPanel wherever it is placed. The drop is handled on the window (a file dropped on
 * anything that doesn't take it navigates the tab to that file and the session is gone), so the
 * window hit-tests against this to tell a drop that attaches from one that opens or is swallowed. */
export const chatPanel = { el: null as HTMLElement | null };

/** how long the highlight outlives the last sign of the drag. A dragleave the pointer is still
 * behind (it moved to another element) is followed by a dragover in the same iteration of the
 * browser's drag loop, so this only elapses when the drag really is over. */
const DRAG_GONE_MS = 80;
/** backstop, for a browser that ends a drag without a word: escape and a cancelled drag both go
 * quiet rather than firing anything. Long enough that a drag held still never blinks out. */
const DRAG_IDLE_MS = 2000;

/** the drag in flight, if any. Not in the store: only `dragFiles` (which place is lit) is
 * rendered, and a beat that arrives every 350ms shouldn't go through the reducer. */
let drag: { refused: boolean } | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;

const wait = (store: Store, ms: number) => {
  clearTimeout(idle);
  idle = setTimeout(() => endFileDrag(store), ms);
};

/** a file drag was just seen over `zone`, by this window's dragover or by a preview's bridge */
export function noteFileDrag(store: Store, zone: DropZone | null) {
  drag ??= { refused: false };
  store.dispatch({ a: "drag-files", v: drag.refused ? null : zone });
  wait(store, DRAG_IDLE_MS);
}

/** the pointer left an element, in this window or a preview's. Either it landed on another one,
 * and a dragover is about to say so, or the drag is over: dropped outside, escaped, or gone from
 * the window. */
export function fadeFileDrag(store: Store) {
  if (drag) wait(store, DRAG_GONE_MS);
}

/** whether the drag in flight was escaped: a drop of it goes nowhere (carried.ts asks too) */
export const fileDragRefused = () => drag?.refused ?? false;

/** the drag is over, or a row's drag ended (carried.ts): the highlight goes out at once */
export function endFileDrag(store: Store) {
  if (!drag) return;
  clearTimeout(idle);
  drag = null;
  store.dispatch({ a: "drag-files", v: null });
}

/** escape mid-drag. An OS drag can't be called off from script, so the rest of this one goes
 * inert: still swallowed (the browser must not navigate to the file) but taken nowhere. Browsers
 * mostly don't deliver keys during a drag; when they don't, the escape cancels the drag itself and
 * the highlight goes out with it. */
function refuseFileDrag(store: Store) {
  if (!drag) return;
  drag.refused = true;
  store.dispatch({ a: "drag-files", v: null });
}

let imageSeq = 0;

/** an image as its chip first shows it: drawn from the bytes this tab holds while they upload */
function imageChip(img: PreparedImage, tie: ShotTie = {}) {
  const { blob, ...shown } = img;
  return {
    kind: "image" as const,
    key: `img${++imageSeq}`,
    ...shown,
    ...tie,
    upload: "",
    bytes: blob.size,
    local: URL.createObjectURL(blob),
  };
}

/** How a picture of the preview joins a box: the picked elements it was taken with, the chip it
 * stands behind, and whether it is still wanted. A picture is drawn after the element it belongs
 * to is already in the box, and the message can be sent or the element taken off in between. */
export type ShotHow = ShotTie & { after?: string; still?: () => boolean };

/** images on their way to the composer, from a paste or a drop. Reads the pending count from the
 * store at call time so neither call site has to subscribe to it. Each is a chip as soon as it is
 * sized, and uploads from there. */
async function attachImages(store: Store, boxId: string | null, files: File[], how: ShotHow = {}) {
  if (!boxId || files.length === 0) return;
  const { after, still, ...tie } = how;
  const room = roomIn(store, boxId, "image");
  if (room === 0) return;
  const results = await Promise.allSettled(files.slice(0, room).map(prepareImage));
  // asked here and not before the sizing: a message sent while that ran has emptied the box, and
  // the picture would be the first chip of the next one
  if (still && !still()) return;
  for (const r of results)
    if (r.status === "fulfilled") void attachUpload(store, boxId, imageChip(r.value, tie), r.value.blob, { after });
  const failed = results.find((r) => r.status === "rejected");
  if (failed) noticeIn(store, boxId, String((failed as PromiseRejectedResult).reason?.message ?? failed.reason));
  else if (files.length > room) noticeIn(store, boxId, `kept ${room} of ${files.length}: ${limitMessage("image")}`);
}

/** a picture of the preview, attached as a pasted one would be. Settles once its chip is in
 * the box, which is when something can be said about it: attaching clears what the box said. */
export function attachShot(
  store: Store,
  boxId: string,
  blob: Blob,
  name = "preview.png",
  how?: ShotHow,
): Promise<void> {
  return attachImages(store, boxId, [new File([blob], name, { type: blob.type })], how);
}

/** A picture that was drawn on, back in the box in place of the chip it was drawn from: sized and
 * uploaded as a pasted one is, under the place and the number the first had, and still the
 * picture of whatever element the first was taken with. One picture for one, so the box's room is
 * not asked. Settles once the chip is in, and rejects with what could not be made of the file. */
export async function attachDrawn(store: Store, boxId: string, over: string, drawn: File): Promise<void> {
  const tie = tieOf(store.getState().local[boxId]?.attachments ?? [], over);
  const img = await prepareImage(drawn);
  void attachUpload(store, boxId, imageChip(img, tie), img.blob, { over });
}

/** the clipboard's offer, taken: the chip a paste of it would have made */
export function attachCopied(store: Store, boxId: string, copied: Copied) {
  if (copied.kind === "image")
    void attachImages(store, boxId, [new File([copied.blob], "image.png", { type: copied.blob.type })]);
  else attachText(store, boxId, copied.text);
  clipboardOfferDone();
}

/** files of any kind on their way to the composer: pictures as images, everything else as files */
export function attachAny(store: Store, boxId: string | null, files: File[]) {
  const isImage = (f: File) => f.type.startsWith("image/");
  void attachImages(store, boxId, files.filter(isImage));
  attachFiles(
    store,
    boxId,
    files.filter((f) => !isImage(f)),
  );
}

/** The browser's file dialog, for a composer nothing can be pasted or dropped into: a phone's
 * keyboard offers a picture only to a field that takes one, and a textarea takes text. Unfiltered,
 * so a phone offers its files beside its photos: iOS puts the photo library, the camera and the
 * file browser on one sheet, and Android's browser lists photos as one source. */
export function pickAttachments(store: Store, boxId: string) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.onchange = () => attachAny(store, boxId, Array.from(input.files ?? []));
  input.click();
}

/** the box a drop lands in: the one the composer on screen writes in, or the question card that
 * has the box, since a drop on the card goes with the answer and not with the message written
 * behind it. Read at drop time, like the pending counts. */
export function dropBox(store: Store): string | null {
  const s = store.getState();
  // the new-project view's box stands in for a worktree that does not exist yet
  if (s.newProject) return NEW_PROJECT_BOX;
  // an archived or found worktree's page has its own box over the row underneath (Composer)
  const page = archivedPageOf(s) ?? foundPageOf(s);
  if (page) return page.id;
  const active = worktreeById(s, s.activeId);
  return cardDropBox(active ? s.local[active.worktree.id] : undefined) ?? composerBoxOf(active);
}

/** a drop on the chat panel, or on a rail row for that worktree's box: pictures as images,
 * everything else as files, and a folder refused by name, since the browser hands over no bytes
 * for one */
function dropOnChat(store: Store, dropped: Dropped[], boxId = dropBox(store)) {
  attachAny(
    store,
    boxId,
    dropped.filter((d) => !d.folder).map((d) => d.file),
  );
  // after the attaching, which answers an earlier notice
  const folder = dropped.find((d) => d.folder);
  if (boxId && folder) noticeIn(store, boxId, `${folder.file.name}: a folder cannot be attached; drop its files`);
}

/** A dropped file and the handle it came with, in Chromium. The handle is asked for inside the
 * drop event, since the item list is emptied when the event returns; the answer arrives later. */
export interface Dropped {
  file: File;
  handle: Promise<FileSystemFileHandle | null>;
  /** the item is a folder, which arrives looking like an empty file */
  folder?: boolean;
}

const NO_HANDLE: Promise<FileSystemFileHandle | null> = Promise.resolve(null);

/** what Chromium adds to a dropped item; lib.dom leaves it out */
type HandleItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };

function takeDrop(dt: DataTransfer | null): Dropped[] {
  if (!dt) return [];
  const out: Dropped[] = [];
  for (const item of Array.from(dt.items) as HandleItem[]) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (!file) continue;
    const handle =
      item.getAsFileSystemHandle?.().then(
        (h) => (h?.kind === "file" ? (h as FileSystemFileHandle) : null),
        () => null,
      ) ?? NO_HANDLE;
    out.push({ file, handle, folder: item.webkitGetAsEntry?.()?.isDirectory === true });
  }
  // a browser that fills `files` alone
  if (out.length === 0) for (const file of Array.from(dt.files)) out.push({ file, handle: NO_HANDLE });
  return out;
}

/** files with no handle to them: a drop the bridge caught inside a preview frame */
export const plainDrop = (files: File[]): Dropped[] => files.map((file) => ({ file, handle: NO_HANDLE }));

/** the text a loose file holds, or null when it is not text. Empty and `tooLarge` past what the
 * pane shows, the same cap the daemon puts on a worktree file. */
async function readLoose(file: File): Promise<{ text: string; tooLarge: boolean } | null> {
  // UTF-8 spends at most four bytes a character, so past this many bytes the text is over the cap
  // whatever it decodes to, and is not read
  const cap = FILE_MAX_CHARS * 4;
  if (file.size > cap) return { text: "", tooLarge: true };
  const text = await readText(file, cap);
  if (text === null) return null;
  return text.length > FILE_MAX_CHARS ? { text: "", tooLarge: true } : { text, tooLarge: false };
}

/** A drop on the centre: a picture goes to the chat, as any picture does. The first text file
 * opens in the editor pane, editable when a handle came with it; anything else is said by name. */
async function dropOnCentre(store: Store, dropped: Dropped[]) {
  const boxId = dropBox(store);
  const worktreeId = store.getState().activeId;
  const say = (text: string) => boxId && noticeIn(store, boxId, text);
  const images = dropped.filter((d) => d.file.type.startsWith("image/")).map((d) => d.file);
  if (images.length) void attachImages(store, boxId, images);
  const rest = dropped.filter((d) => !d.file.type.startsWith("image/"));
  const first = rest[0];
  if (!first || !worktreeId) return;
  const read = await readLoose(first.file);
  if (!read) return void say(`${first.file.name}: not a text file`);
  const handle = await first.handle;
  store.dispatch({
    a: "open-loose",
    v: {
      worktreeId,
      name: first.file.name,
      ...read,
      // a dropped binary is turned away above: the browser holds its bytes, and the daemon has no
      // grant to draw it from
      binary: false,
      source: handle ? { kind: "handle", handle } : { kind: "bytes" },
      seq: nextSeq(),
    },
  });
  if (rest.length > 1) say(`opened ${first.file.name}; one file opens at a time`);
}

/** A drop on a folder in the files tab: each text file is written there under its own name and
 * opened. A picture, a binary, or more than the pane shows is refused by name, and so is a name
 * already taken, in the daemon's words. */
async function dropOnTree(
  store: Store,
  sock: DaemonSocket | null,
  zone: Extract<DropZone, { at: "tree" }>,
  dropped: Dropped[],
) {
  const boxId = treeBox(store.getState(), zone.worktreeId) ?? dropBox(store);
  const say = (text: string) => boxId && noticeIn(store, boxId, text);
  const deps = { sock, dispatch: (a: Parameters<Store["dispatch"]>[0]) => store.dispatch(a) };
  for (const { file } of dropped) {
    const read = await readLoose(file);
    if (!read) {
      say(`${file.name}: not a text file`);
      continue;
    }
    if (read.tooLarge) {
      say(`${file.name}: too large to add here`);
      continue;
    }
    const path = zone.dir ? `${zone.dir}/${file.name}` : file.name;
    const why = await createFile(deps, { worktreeId: zone.worktreeId, path }, read.text);
    if (why) say(`${file.name}: ${why}`);
  }
}

/** a file drop the shell swallowed away from every place that takes one: it went nowhere, so say
 * where it should have gone */
function missedFileDrop(store: Store) {
  const boxId = dropBox(store);
  if (boxId)
    noticeIn(store, boxId, "drop a file on the chat to attach it, on the preview to open it, or on a folder to add it");
}

/** A file drop, from this window or from a preview's bridge, on `zone`. The drag ends here; one
 * escaped mid-flight is swallowed and taken nowhere. */
export function fileDrop(store: Store, sock: DaemonSocket | null, zone: DropZone | null, dropped: Dropped[]) {
  const refused = drag?.refused ?? false;
  endFileDrag(store);
  if (refused || dropped.length === 0) return;
  if (!zone) missedFileDrop(store);
  // the new-project view has no chat panel, so the centre is its box: every file attaches, as on the chat
  else if (zone.at === "chat" || (zone.at === "centre" && store.getState().newProject)) dropOnChat(store, dropped);
  else if (zone.at === "centre") void dropOnCentre(store, dropped);
  else if (zone.at === "rail") dropOnRail(store, zone, dropped);
  else void dropOnTree(store, sock, zone, dropped);
}

/** A drop on a worktree row: the row comes up, the way its click brings it (the lead opens the
 * draft), and the files attach in its box, so a file meant for another worktree's chat gets there
 * in one move. No caret: the drop is the whole gesture. */
function dropOnRail(store: Store, zone: Extract<DropZone, { at: "rail" }>, dropped: Dropped[]) {
  const w = worktreeById(store.getState(), zone.worktreeId);
  if (!w) return;
  store.dispatch(isLead(w.worktree) ? { a: "open-draft" } : { a: "activate", id: w.worktree.id });
  dropOnChat(store, dropped, composerBoxOf(w));
}

/** the drag carries files from outside the page: the OS, or another window */
export const hasFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types).includes("Files");

/** The place under the pointer that takes a file, if any. The chat panel is asked first: centred,
 * it sits inside the centre. In the files tab, a folder row, a file row for the folder it is in,
 * or the tree's own space for the root; a submodule's files are not this worktree's. The centre
 * takes the rest, but not the terminal or design pane stacked in it, and only with a worktree on
 * screen to lend the pane its id, or the new-project view, whose box takes the drop. */
function zoneAt(store: Store, target: EventTarget | null): DropZone | null {
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  if (!el) return null;
  if (chatPanel.el?.contains(el)) return dropBox(store) ? { at: "chat" } : null;
  // a worktree row on the rail, for the box of the worktree it names; a found or archived row
  // has no box, and the ground between rows is nowhere
  const railRow = el.closest<HTMLElement>(".rail [data-wt]")?.dataset.wt;
  if (railRow) return worktreeById(store.getState(), railRow) ? { at: "rail", worktreeId: railRow } : null;
  const tree = el.closest<HTMLElement>(".tree");
  const worktreeId = tree?.dataset.worktree;
  if (tree && worktreeId) {
    const row = el.closest<HTMLElement>("[data-path]");
    const kind = row?.dataset.kind;
    if (kind === "submodule") return null;
    const path = row?.dataset.path ?? "";
    return { at: "tree", worktreeId, dir: kind === "file" ? parentOf(path) : path };
  }
  if (!el.closest(".center-root") || el.closest('[data-pane="terminal"], [data-pane="design"]')) return null;
  const s = store.getState();
  return s.activeId || s.newProject ? { at: "centre" } : null;
}

/** the app-wide file drag, mounted once. Every drag is intercepted, because the browser's own
 * answer to a stray file drop is to navigate the tab to that file; the place under the pointer
 * decides what a drop does, and lights up only while the pointer is actually over it. */
export function useFileDrop() {
  const store = useStoreInstance();
  const sock = useSock();
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      // a surface that took the drag itself (a text drop into a field) keeps it
      if (e.defaultPrevented || !hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      noteFileDrag(store, zoneAt(store, e.target));
      // the cursor carries the same answer as the highlight: nowhere else will take this
      if (e.dataTransfer) e.dataTransfer.dropEffect = store.getState().dragFiles ? "copy" : "none";
    };
    const onDrop = (e: DragEvent) => {
      if (e.defaultPrevented || !hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      fileDrop(store, sock, zoneAt(store, e.target), takeDrop(e.dataTransfer));
    };
    const onDragLeave = () => fadeFileDrag(store);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") refuseFileDrag(store);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragleave", onDragLeave);
    // capture: a preview forwards its own escapes to the shell as a synthetic keydown, and this
    // should see them whatever else is listening
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [store, sock]);
}

/**
 * The composer's paste, in precedence order: an image wins, because copying a spreadsheet cell or
 * a figure offers an image and a text flavour and the picture is what was meant; then a non-image
 * file, attached as a file (a Finder copy carries no text to fall through to); then a selection copied in the editor
 * that takes in a line break, which is a piece of the file rather than words for the sentence, on a
 * chip named for its file and lines; then text the field takes in a shape of its own (`takeText`,
 * which says so with true: a worktree's name, put in as the `@branch` that names it); then text
 * long enough to bury the textarea. Anything shorter is typed in as usual. ⌘⇧V types any text
 * in, however long or wherever it was copied from, and so does a field that answers `typed` with
 * true: a draft whose text is read where it stands, with nowhere for a chip's to go. `boxId` is
 * where the attachment waits; `worktreeId` is the worktree on screen, whose files a copy has to
 * come from for its lines to mean anything to the agent.
 */
export function useComposerPaste(
  boxId: string | null,
  worktreeId: string | null,
  takeText?: (text: string) => boolean,
  typed?: () => boolean,
) {
  const store = useStoreInstance();
  // a paste event carries no modifiers, so the chord is noted on its keydown, which the browser
  // follows with the paste before the keyup that clears it
  const plain = useRef(false);
  const onPasteKey = (e: React.KeyboardEvent) => {
    plain.current = (e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "v";
  };
  const onPasteKeyUp = () => {
    plain.current = false;
  };
  const onPaste = (e: React.ClipboardEvent) => {
    clipboardPasted();
    const images = imageFiles(e.clipboardData);
    if (images.length > 0) {
      e.preventDefault();
      return void attachImages(store, boxId, images);
    }
    const files = otherFiles(e.clipboardData);
    if (files.length > 0) {
      e.preventDefault();
      return attachFiles(store, boxId, files);
    }
    if (plain.current || typed?.()) return;
    // text/plain, never text/html: an editor or a web page offers both, and the markup is style
    // noise the model has no use for
    const text = e.clipboardData.getData("text/plain");
    if (text.trim() && takeText?.(text)) {
      e.preventDefault();
      return;
    }
    const source = text.trim() ? readCopiedSource(e.clipboardData, worktreeId) : null;
    if (!(source && text.includes("\n")) && !isLongPaste(text)) return;
    e.preventDefault();
    attachText(store, boxId, text, source ? { source } : {});
  };
  return { onPaste, onPasteKey, onPasteKeyUp };
}

/**
 * Text the field is given whole without a paste. A phone keyboard's clipboard key is no paste to
 * the browser: the keyboard commits the copied text in one insert, the way it commits a word, and
 * no paste event carries it, so useComposerPaste never sees it. Every insert that arrives whole
 * outside a composition is shown to `take`, which says with true that it put the text in itself.
 * A native listener, since React's onBeforeInput is built on the older textInput event and does
 * not say what kind of insert it is. On `root`, which stays mounted while `field` comes and goes
 * behind a card.
 */
export function useWholeInsert(
  root: RefObject<HTMLElement | null>,
  field: RefObject<HTMLTextAreaElement | null>,
  take: (text: string) => boolean,
) {
  const latest = useRef(take);
  latest.current = take;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onBeforeInput = (e: Event) => {
      const { inputType, data, isComposing } = e as InputEvent;
      if (e.target !== field.current || isComposing || !data) return;
      if (inputType !== "insertText" && inputType !== "insertFromPaste") return;
      if (latest.current(data)) e.preventDefault();
    };
    el.addEventListener("beforeinput", onBeforeInput);
    return () => el.removeEventListener("beforeinput", onBeforeInput);
  }, [root, field]);
}
