// A press in the preview for the worktree's agent. The daemon asks one tab at a time
// (`press-ask`), never several, since each would press; this is that tab's answer. The page does
// the pressing (bridge/src/press.ts), in its frame as it stands on screen or held unseen behind
// another row's (hold.ts), and the tab says what the page said the moment it says it, then sends
// the picture of the page after it the way an asked-for picture goes.
//
// A `go` is the one act the page is not asked for: the tab sends the frame to the path, and says
// where it landed. It is the person's own preview that moves, which is why it is a press and
// not a picture: a picture of another page is drawn in a frame of its own and moves nothing.
//
// What the daemon most needs from a tab that did not press is which way. A tab that sent the
// page nothing (it has no page of that worktree, the person is picking an element there, the
// page moved on) leaves another tab free to be asked. A tab that sent the press and heard
// nothing cannot say it did not land, and says that: asking another tab then could press twice.

import {
  type ClientMsg,
  type PageAct,
  PRESS_ELSEWHERE,
  PRESS_NO_POINTER,
  type PressMiss,
  type Seen,
  type ServerMsg,
  type Uploaded,
  wentWords,
} from "@toyon/shared";
import { appPointer } from "../../app/macApp.ts";
import { previewBus } from "../../app/previewBus.ts";
import type { Store } from "../../state/context.tsx";
import { type DaemonSocket, uploadAttachment } from "../../ws.ts";
import { type PreparedImage, prepareImage } from "../chat/images.ts";
import { type Pressed, PressMissed, type Shot } from "./asks.ts";
import { mountPath } from "./frames.ts";
import { leftOutParts } from "./picture.ts";

export type PressAskMsg = Extract<ServerMsg, { t: "press-ask" }>;

/** said when the person has the element picker armed on the page: the press would be their pick */
export const PICKING = "the person is picking an element in the preview, and a press would be taken as their pick";

/** what an answer needs of the tab, so a test can stand in for the page and the daemon */
export interface PressDeps {
  /** keep the worktree's page pressable and drawable for as long as `run` takes: rejects with
   * the reason when this tab has no page of it */
  hold: <T>(id: string, run: () => Promise<T>) => Promise<T>;
  /** the page a preview is on: its path, query and hash */
  page: (id: string) => string;
  /** whether the element picker is armed over that preview */
  picking: (id: string) => boolean;
  press: (id: string, act: PageAct, seen?: Seen) => Promise<Pressed>;
  /** send the preview to a path, settling once its page says it arrived */
  go: (id: string, path: string) => Promise<void>;
  /** whether this tab has a real pointer to put on a page (the Mac app's window has) */
  real: boolean;
  shot: (id: string, how: Shot) => Promise<{ blob: Blob; warnings: string[]; seen?: Seen }>;
  /** the picture within the bounds an image is sent under */
  prepare: (file: File) => Promise<PreparedImage>;
  upload: (blob: Blob) => Promise<Uploaded | string | null>;
  send: (msg: ClientMsg) => void;
}

export const pressDeps = (store: Store, sock: DaemonSocket): PressDeps => ({
  hold: (id, run) => previewBus.hold(store, id, run),
  page: (id) => mountPath(store.getState().local[id]?.page.url),
  picking: (id) => {
    const s = store.getState();
    return !!s.picking && s.activeId === id;
  },
  press: (id, act, seen) => previewBus.press(id, act, seen),
  go: (id, path) => previewBus.go(id, path),
  real: appPointer() !== null,
  shot: (id, how) => previewBus.shot(id, how),
  prepare: prepareImage,
  upload: (blob) => uploadAttachment(sock.urls, "image", blob),
  send: (msg) => sock.send(msg),
});

/** a press this tab did not send to the page, and why */
class Unsent extends Error {}

/** The preview sent to a path, said the way a page says a press. A path it is already on is left
 * as it stands: opening it again would reload it, and lose what the person typed there. */
async function went(d: PressDeps, id: string, path: string): Promise<Pressed> {
  const was = d.page(id);
  if (path !== was) await d.go(id, path);
  return { did: wentWords(path, was, d.page(id)) };
}

/** Answer one ask. Never rejects. */
export async function answerPress(d: PressDeps, msg: PressAskMsg): Promise<void> {
  const { worktreeId: id, ask } = msg;
  const miss = (why: PressMiss, reason: string) =>
    d.send({ t: "press-failed", ask, why, reason: reason.slice(0, 300) || "the tab could not press" });
  // set as the press goes to the page: whatever fails after that, the press may have landed
  let sent = false;
  try {
    const shot = await d.hold(id, async () => {
      if (d.picking(id)) throw new Unsent(PICKING);
      if (msg.page !== undefined && msg.page !== d.page(id)) throw new Unsent(PRESS_ELSEWHERE);
      // a hover is the real pointer or it is nothing: a tab without one leaves it to one with
      if (msg.act.do === "hover" && !d.real) throw new Unsent(PRESS_NO_POINTER);
      sent = true;
      const pressed = msg.act.do === "go" ? await went(d, id, msg.act.path) : await d.press(id, msg.act, msg.seen);
      if (pressed.did === undefined) {
        // the page's no, decided before it did anything. A view that moved is no fault of the
        // press, and another tab may still hold the view the point was read off
        miss(pressed.moved ? "none" : "refused", pressed.refused ?? "the page refused the press");
        return null;
      }
      d.send({ t: "press-done", ask, did: pressed.did, ...(pressed.at ? { at: pressed.at } : {}), page: d.page(id) });
      // the picture is its own answer from here: the press is told, whatever becomes of this
      try {
        return await d.shot(id, { settle: true });
      } catch (e) {
        return String((e as Error)?.message || "the page did not draw one");
      }
    });
    if (shot === null) return;
    const noPicture = (reason: string) => d.send({ t: "shot-failed", ask, reason: reason.slice(0, 200) });
    if (typeof shot === "string") return noPicture(`There is no picture: ${shot}.`);
    try {
      const image = await d.prepare(new File([shot.blob], "preview.png", { type: shot.blob.type || "image/png" }));
      const up = await d.upload(image.blob);
      if (up === null) return noPicture("The picture was drawn and did not reach Toyon.");
      if (typeof up === "string") return noPicture(`The picture was drawn and Toyon refused it: ${up}.`);
      d.send({
        t: "shot-taken",
        ask,
        upload: up.upload,
        page: d.page(id),
        // a press is made in the person's own frame, and so is its picture
        fresh: false,
        width: image.width,
        height: image.height,
        leftOut: leftOutParts(shot.warnings),
        ...(shot.seen ? { seen: shot.seen } : {}),
      });
    } catch (e) {
      noPicture(`There is no picture: ${(e as Error)?.message || "it could not be sent"}.`);
    }
  } catch (e) {
    const reason = (e as Error)?.message || "the tab could not press";
    if (e instanceof PressMissed) miss(e.why, reason);
    else miss(sent ? "unknown" : "none", reason);
  }
}
