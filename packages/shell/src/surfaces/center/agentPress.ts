// A press for the worktree's agent, on its own page of the preview (agentPage.ts). The daemon
// asks the one tab that holds that page (`press-ask`); this is that tab's answer. The page does
// the pressing (bridge/src/press.ts), in a frame nobody sees, and the tab says what the page said
// the moment it says it, then sends the picture of the page after it the way an asked-for picture
// goes. Nothing here reaches the frame the person has: their preview is theirs.
//
// A press never puts the page up. What an agent names in a press it read off the page it was
// last shown, so a tab with no page of its own for the worktree says so and presses nothing, and
// so does one whose page has gone somewhere else since.
//
// What the daemon most needs from a tab that did not press is which way. A tab that sent the
// page nothing leaves the agent free to ask again. A tab that sent the press and heard nothing
// cannot say it did not land, and says that.

import {
  type ClientMsg,
  PRESS_ELSEWHERE,
  type PressAct,
  type PressMiss,
  type Seen,
  type ServerMsg,
  type Uploaded,
} from "@toyon/shared";
import { previewBus } from "../../app/previewBus.ts";
import type { Store } from "../../state/context.tsx";
import { type DaemonSocket, uploadAttachment } from "../../ws.ts";
import { type PreparedImage, prepareImage } from "../chat/images.ts";
import { type Drawn, type Pressed, PressMissed, type Shot } from "./asks.ts";
import { leftOutParts } from "./picture.ts";

export type PressAskMsg = Extract<ServerMsg, { t: "press-ask" }>;

/** what an answer needs of the tab, so a test can stand in for the page and the daemon */
export interface PressDeps {
  /** the agent's own page, for as long as `run` takes: rejects with a `NoPage` when this tab
   * has none up for the worktree */
  on: <T>(id: string, run: (key: string) => Promise<T>) => Promise<T>;
  /** the page the agent's own page is on (path, query and hash), or null when it has none up */
  at: (id: string) => string | null;
  press: (key: string, act: PressAct, seen?: Seen) => Promise<Pressed>;
  shot: (key: string, how: Shot) => Promise<Drawn>;
  /** the picture within the bounds an image is sent under */
  prepare: (file: File) => Promise<PreparedImage>;
  upload: (blob: Blob) => Promise<Uploaded | string | null>;
  send: (msg: ClientMsg) => void;
}

export const pressDeps = (store: Store, sock: DaemonSocket): PressDeps => ({
  on: (id, run) => previewBus.agentOn(store, id, run),
  at: (id) => previewBus.agentAt(store, id)?.path ?? null,
  press: (key, act, seen) => previewBus.press(key, act, seen),
  shot: (key, how) => previewBus.shot(key, how),
  prepare: prepareImage,
  upload: (blob) => uploadAttachment(sock.urls, "image", blob),
  send: (msg) => sock.send(msg),
});

/** a press this tab did not send to the page, and why */
class Unsent extends Error {}

/** Answer one ask. Never rejects. */
export async function answerPress(d: PressDeps, msg: PressAskMsg): Promise<void> {
  const { worktreeId: id, ask } = msg;
  const miss = (why: PressMiss, reason: string) =>
    d.send({ t: "press-failed", ask, why, reason: reason.slice(0, 300) || "the tab could not press" });
  // set as the press goes to the page: whatever fails after that, the press may have landed
  let sent = false;
  try {
    const shot = await d.on(id, async (key) => {
      // the page went somewhere of its own accord since the agent's last picture of it
      if (msg.page !== d.at(id)) throw new Unsent(PRESS_ELSEWHERE);
      sent = true;
      const pressed = await d.press(key, msg.act, msg.seen);
      if (pressed.did === undefined) {
        // the page's no, decided before it did anything. A view that moved is no fault of the
        // press: the agent takes a new picture and reads the point off that
        miss(pressed.moved ? "none" : "refused", pressed.refused ?? "the page refused the press");
        return null;
      }
      d.send({
        t: "press-done",
        ask,
        did: pressed.did,
        ...(pressed.at ? { at: pressed.at } : {}),
        page: d.at(id) ?? msg.page,
      });
      // the picture is its own answer from here: the press is told, whatever becomes of this
      try {
        const drawn = await d.shot(key, { settle: true });
        return { ...drawn, page: d.at(id) ?? msg.page };
      } catch (e) {
        return String((e as Error)?.message || "the page did not draw one");
      }
    });
    if (shot === null) return;
    // the page is this tab's to draw, whatever became of the picture
    const noPicture = (reason: string) =>
      d.send({ t: "shot-failed", ask, why: "refused", reason: reason.slice(0, 200) });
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
        page: shot.page,
        agent: true,
        width: image.width,
        height: image.height,
        ...(shot.across ? { across: Math.round(shot.across) } : {}),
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
