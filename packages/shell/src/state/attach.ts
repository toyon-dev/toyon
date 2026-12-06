// Attachments on their way into a composer box, whatever brought them: a long paste, a dropped
// file, a piece of a file from the editor by the clipboard or by ⌘L, an image, an element picked in
// a preview. One way in, so every kind is bounded and refused in the same words, and one way out to
// the wire.

import {
  type AttachmentKind,
  type ClientMsg,
  fmtBytes,
  limitMessage,
  PASTE_MAX_CHARS,
  PASTED_FILE_NAME,
  type PasteSource,
  type PickedElement,
  pasteSummary,
  roomFor,
  stripAnsi,
  UPLOAD_MAX_BYTES,
} from "@toyon/shared";
import { type DaemonUrls, uploadAttachment } from "../ws.ts";
import type { Store } from "./context.tsx";
import { outBoxOf } from "./outbox.ts";
import type { PendingAttachment, Place } from "./pending.ts";
import { chatChordAction, composerBoxOf, type State, worktreeById, zenShowsFile } from "./store.ts";

export { toInput } from "./pending.ts";

/** what could not be attached, said under the box it was for */
export const noticeIn = (store: Store, boxId: string, text: string) => store.dispatch({ a: "notice", id: boxId, text });

/** how many more of `kind` box `boxId` takes; says so when that is none */
export function roomIn(store: Store, boxId: string, kind: AttachmentKind): number {
  const room = roomFor(store.getState().local[boxId]?.attachments ?? [], kind);
  if (room === 0) noticeIn(store, boxId, limitMessage(kind));
  return room;
}

/** how long an upload the daemon did not answer waits before it is tried again, doubling to a ceiling */
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 10_000;

/** Which daemon a store's uploads go to. Bound where the store is built (state/machine.ts), so the
 * many ways bytes reach a composer (a paste, a drop, the picker, the clipboard's offer) need no
 * thread of their own for it; a store with none bound uploads nowhere, which reads as the daemon
 * not answering. */
const urlsByStore = new WeakMap<Store, DaemonUrls>();
export function bindUploads(store: Store, urls: DaemonUrls) {
  urlsByStore.set(store, urls);
}

/** an image or a file whose chip goes up now and whose bytes follow */
type Uploadable = Extract<PendingAttachment, { kind: "image" | "file" }>;

/** Put a chip up for bytes on their way to the daemon, and settle it when they land: the daemon's
 * id and count on the chip, or the chip gone and the reason under the box. `chip.local`, when set,
 * is an object URL this lets go of either way. `place` is where the chip joins the box when that is
 * not its end: over a chip it replaces, or behind the one it belongs beside. */
export async function attachUpload(store: Store, boxId: string, chip: Uploadable, blob: Blob, place: Place = {}) {
  const { local, ...settled } = chip;
  store.dispatch({ a: "attach", id: boxId, items: [{ ...chip, upload: "", uploading: true }], ...place });
  // The chip is followed by its key, not by the box it went into: a message sent while its bytes
  // are on their way takes the chip with it into an outgoing box, and the new-project view's box
  // moves whole to the row it becomes. Undefined once the chip is taken off.
  const where = (): string | undefined =>
    Object.entries(store.getState().local).find(([, l]) => l.attachments.some((a) => a.key === chip.key))?.[0];
  const urls = urlsByStore.get(store);
  // the chip ticks in whole percent, told once per step rather than on every network event; a
  // retry starts its count over, as the bytes do
  let shown = -1;
  const progress = (fraction: number) => {
    const percent = Math.min(99, Math.floor(fraction * 100));
    const at = where();
    if (percent === shown || at === undefined) return;
    shown = percent;
    store.dispatch({ a: "upload-progress", id: at, key: chip.key, progress: percent });
  };
  const send = () => {
    shown = -1;
    return urls ? uploadAttachment(urls, chip.kind, blob, progress) : Promise.resolve(null);
  };
  let up = await send();
  // The daemon is not answering: the chip waits and the upload is tried again until it lands or
  // the chip is taken off. Said once, under the box, since the chip itself reads as uploading.
  const waited = up === null;
  if (waited) noticeIn(store, where() ?? boxId, `${chip.name}: Toyon is not answering; it attaches once it is back`);
  for (let wait = RETRY_FIRST_MS; up === null && where() !== undefined; wait = Math.min(wait * 2, RETRY_MAX_MS)) {
    await new Promise((done) => setTimeout(done, wait));
    if (where() !== undefined) up = await send();
  }
  const at = where();
  if (up === null || at === undefined) {
    // taken off while it waited
  } else if (typeof up === "string") {
    store.dispatch({ a: "detach", id: at, key: chip.key });
    noticeIn(store, at, `${chip.name}: ${up}`);
  } else {
    const item: Uploadable =
      settled.kind === "file" ? { ...settled, ...up } : { ...settled, upload: up.upload, bytes: up.bytes };
    store.dispatch({ a: "attached", id: at, key: chip.key, item });
    // the wait is over, and so is what was said about it, unless something else has been said
    // since; a notice about an outgoing box is read under the box its message left
    const said = store.getState().local[outBoxOf(at)?.source ?? at]?.notice;
    if (waited && said?.startsWith(`${chip.name}: Toyon is not answering`)) noticeIn(store, at, "");
  }
  if (local) URL.revokeObjectURL(local);
}

/** Files that are not images, of any type: each is a chip at once and uploads as it stands. The
 * agent is told where the daemon stored it and reads it there, so nothing about its size or its
 * format is this side's to judge beyond what an upload takes. */
export function attachFiles(store: Store, boxId: string | null, files: File[]) {
  if (!boxId || files.length === 0) return;
  const room = roomIn(store, boxId, "file");
  if (room === 0) return;
  for (const f of files.slice(0, room)) {
    const name = f.name || "file";
    if (f.size > UPLOAD_MAX_BYTES) {
      noticeIn(store, boxId, `${name}: larger than ${fmtBytes(UPLOAD_MAX_BYTES)}`);
      continue;
    }
    const chip: Uploadable = { kind: "file", key: crypto.randomUUID(), upload: "", name, bytes: f.size, text: false };
    void attachUpload(store, boxId, chip, f);
  }
  if (files.length > room) noticeIn(store, boxId, `kept ${room} of ${files.length}: ${limitMessage("file")}`);
}

/** Attach text to composer box `boxId` as a chip. The text travels with the message: an `@path`
 * would name the file as it is by the time the agent reads it, not the lines that were taken. Text
 * past what a prompt should hold goes as a file instead, for the agent to read where it is stored;
 * a selection that long out of the editor is already a file in the worktree, and is named as one. */
export function attachText(
  store: Store,
  boxId: string | null,
  raw: string,
  from: { name?: string; source?: PasteSource } = {},
) {
  if (!boxId) return;
  // a whole-line copy ends in the line break, which is not one of the lines it names
  const text = stripAnsi(from.source ? raw.replace(/\r?\n$/, "") : raw);
  if (text.length > PASTE_MAX_CHARS) {
    if (from.source)
      // neither truncated nor dropped in silence: say what to do with something this big
      return noticeIn(store, boxId, "that paste is too large; save it in the worktree and reference it with @path");
    return attachFiles(store, boxId, [new File([text], PASTED_FILE_NAME, { type: "text/plain" })]);
  }
  if (roomIn(store, boxId, "paste") === 0) return;
  store.dispatch({
    a: "attach",
    id: boxId,
    items: [{ kind: "paste", key: crypto.randomUUID(), text, ...from, ...pasteSummary(text) }],
  });
}

/** A queued message taken back to be changed. The daemon moves it from the queue into the box,
 * words and chips, for every tab. The words in the box give way to it, and go first: the daemon
 * puts words back only into an empty box, since anything typed there is newer than what it holds. */
export function takeBackQueued(
  store: Store,
  sock: { send(msg: ClientMsg): void } | null,
  worktreeId: string,
  index: number,
) {
  store.dispatch({ a: "set-draft", id: worktreeId, text: "" });
  sock?.send({ t: "unqueue", worktreeId, index, edit: true });
}

/** what ⌘L hands over: the text it selected and whose file that is. The editor names the lines;
 * a rendered document keeps none, so it names the file alone. */
export type Taken = { worktreeId: string; text: string } & ({ source: PasteSource } | { name: string });

/** ⌘L from the editor or a rendered document. A selection joins the box the chat is writing in, as
 * a chip named for its file, and the keyboard goes to the box with it. What is already waiting
 * there is not added twice: the same lines, or the same text out of the same document. With
 * nothing selected it is the chat's toggle, as ⌘L is everywhere else. */
export function addToChat(store: Store, taken: Taken | null) {
  const s = store.getState();
  const active = worktreeById(s, s.activeId);
  const boxId = composerBoxOf(active);
  // the editor holds the active worktree's file; lines from any other checkout would mislead
  if (taken && boxId && taken.worktreeId === active?.worktree.id && taken.text.trim()) {
    const from = "source" in taken ? { source: taken.source } : { name: taken.name };
    const waiting = (s.local[boxId]?.attachments ?? []).some((a) => {
      if (a.kind !== "paste") return false;
      if (!("source" in taken)) return a.name === taken.name && a.text === taken.text;
      const { path, startLine, endLine, ref } = taken.source;
      return (
        a.source?.path === path &&
        a.source.startLine === startLine &&
        a.source.endLine === endLine &&
        a.source.ref === ref
      );
    });
    if (!waiting) attachText(store, boxId, taken.text, from);
  }
  // zen on a file has no chat on screen for the bare chord to shut: there it asks for the chat
  store.dispatch(taken || zenShowsFile(s) ? { a: "focus-chat" } : chatChordAction(s));
}

/** The box the files tab's words go into: the composer on screen, for the worktree the tab shows.
 * Null for a worktree toyon only found, which has no composer to take them. */
export function treeBox(s: State, worktreeId: string): string | null {
  if (worktreeId !== s.activeId) return null;
  return composerBoxOf(worktreeById(s, worktreeId));
}

/** a file or folder named in a message, the way the @ menu names one */
export const mentionOf = (path: string, folder: boolean) => `@${path}${folder ? "/" : ""}`;

/** paths named together, one mention each a space apart, with the space that ends the run so the
 * sentence can go on */
export const mentionRun = (items: readonly { path: string; folder: boolean }[]) =>
  `${items.map((i) => mentionOf(i.path, i.folder)).join(" ")} `;

/** `words` put into `text` at `at`, a space apart from the word before, since an `@` only reads as
 * a mention at the start of a word; the caret lands after them */
export function spliceWords(text: string, at: number, words: string): { text: string; caret: number } {
  const gap = at > 0 && !/\s/.test(text[at - 1] ?? "") ? " " : "";
  const next = `${text.slice(0, at)}${gap}${words}${text.slice(at)}`;
  return { text: next, caret: at + gap.length + words.length };
}

/** Words from a menu or a drop away from the textarea, after what the box already holds. Through
 * set-draft like a keystroke, so the draft is kept like one, and the keyboard goes to the box to
 * finish the sentence. */
export function appendWords(store: Store, boxId: string, words: string) {
  const draft = store.getState().local[boxId]?.draft ?? "";
  store.dispatch({ a: "set-draft", id: boxId, text: spliceWords(draft, draft.length, words).text });
  store.dispatch({ a: "focus-chat" });
}

/** words from the files tab, into the composer on screen for the worktree the tab shows */
function appendToBox(store: Store, worktreeId: string, words: string) {
  const boxId = treeBox(store.getState(), worktreeId);
  if (boxId) appendWords(store, boxId, words);
}

/** "add to chat" on a files-tab row: the path, as a mention */
export function mentionInChat(store: Store, worktreeId: string, path: string, folder: boolean) {
  appendToBox(store, worktreeId, mentionRun([{ path, folder }]));
}

/** "add to chat" over the files checked in the changes list: every path, as one run of mentions */
export function mentionFilesInChat(store: Store, worktreeId: string, paths: readonly string[]) {
  if (paths.length === 0) return;
  appendToBox(store, worktreeId, mentionRun(paths.map((path) => ({ path, folder: false }))));
}

/** a sentence asking the agent to change the project's shape, left in the box and never sent */
export function askAgent(store: Store, worktreeId: string, sentence: string) {
  appendToBox(store, worktreeId, sentence);
}

/** the box a pick from frame `frameId` belongs in: the frame is a row's preview, the lead's
 * included, and the box is that row's */
function pickBox(s: State, frameId: string): string | null {
  return worktreeById(s, frameId) ? frameId : null;
}

/** the directory a frame's source paths can start with: the worktree's checkout */
function checkoutOf(s: State, frameId: string): string[] {
  const wt = worktreeById(s, frameId)?.worktree;
  return wt ? [wt.path] : [];
}

/** `path` relative to the checkout when it lies inside it, else as it came: a guessed root would
 * name a file the agent cannot find */
function inside(path: string | null, roots: readonly string[]): string | null {
  if (!path) return path;
  const root = roots.find((r) => path.startsWith(`${r}/`));
  return root ? path.slice(root.length + 1) : path;
}

/** say `text` in the box written in for frame `frameId` */
export function noticeAtFrame(store: Store, frameId: string, text: string) {
  const boxId = pickBox(store.getState(), frameId);
  if (boxId) noticeIn(store, boxId, text);
}

/** a picked element as a chip in box `boxId`, its paths made relative to the checkout it was
 * picked in so they read the same in whichever worktree the message starts. The same element twice
 * is one chip. Answers with the new chip's key, or null when none went in. */
function addPick(store: Store, boxId: string, frameId: string, picked: PickedElement): string | null {
  const s = store.getState();
  // what the page showed of the element is for searching the source when it recorded no file; the
  // agent reads the pick's markup instead
  const { classes: _classes, route: _route, element: _element, ...meta } = picked;
  const roots = checkoutOf(s, frameId);
  const pick = { ...meta, file: inside(meta.file, roots), callFile: inside(meta.callFile, roots) };
  if (pickKey(s, boxId, pick.selector) !== undefined || roomIn(store, boxId, "pick") === 0) return null;
  const key = crypto.randomUUID();
  store.dispatch({ a: "attach", id: boxId, items: [{ kind: "pick", key, ...pick }] });
  return key;
}

/** the key of the picked element waiting in box `boxId` under `selector`, the name a box knows a
 * pick by */
export function pickKey(s: State, boxId: string, selector: string): string | undefined {
  return (s.local[boxId]?.attachments ?? []).find((a) => a.kind === "pick" && a.selector === selector)?.key;
}

/** ⌘E's click in a preview. The element joins the box written in for that frame, and the keyboard
 * goes back to the box, since the click left it in the frame. Answers with the box and the chip's
 * key when a chip went in, for the picture that follows it there; null when the element was
 * already waiting, the box is full or the frame has none. */
export function attachPick(
  store: Store,
  frameId: string,
  picked: PickedElement,
): { boxId: string; key: string } | null {
  store.dispatch({ a: "set-picking", v: false });
  const boxId = pickBox(store.getState(), frameId);
  if (!boxId) return null;
  const key = addPick(store, boxId, frameId, picked);
  store.dispatch({ a: "focus-chat" });
  return key ? { boxId, key } : null;
}

/** A mark made over a preview. The elements it took in join the box written in for that frame,
 * each as a pick would. Answers with that box, for the picture that goes with them and anything
 * said about it, and with the elements that went in as chips of their own: one already waiting
 * was picked at another time, maybe on another page, and this mark's picture is not its picture.
 * Null when the frame has no box. */
export function attachMark(
  store: Store,
  frameId: string,
  elements: readonly PickedElement[],
): { boxId: string; added: Array<{ selector: string; key: string }> } | null {
  store.dispatch({ a: "set-marking", v: false });
  const boxId = pickBox(store.getState(), frameId);
  if (!boxId) return null;
  const added = elements.flatMap((el) => {
    const key = addPick(store, boxId, frameId, el);
    return key ? [{ selector: el.selector, key }] : [];
  });
  store.dispatch({ a: "focus-chat" });
  return { boxId, added };
}
