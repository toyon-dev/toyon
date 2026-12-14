// A picture of the preview for the worktree's agent. The daemon asks the tabs that have the row
// on screen, and with none of those drawing it every other tab (`shot-ask`); this is one tab's
// answer. The page draws the picture itself, the way it does under a mark, in its frame as it
// stands on screen or held unseen behind another row's (hold.ts), the bytes go up the way a
// chip's image does, and the answer names the upload. A tab that cannot draw says why in words
// the agent reads, since a tool that fails without a reason is one an agent calls again.
//
// A page the preview is not on is drawn in a frame of its own, loaded for the picture and gone
// after it: an agent looks at pages while the person is using theirs, and a preview sent
// somewhere else loses what they typed and where they were.

import type { ClientMsg, Seen, ServerMsg, Uploaded } from "@toyon/shared";
import { previewBus } from "../../app/previewBus.ts";
import type { Store } from "../../state/context.tsx";
import { type DaemonSocket, uploadAttachment } from "../../ws.ts";
import { type PreparedImage, prepareImage } from "../chat/images.ts";
import type { Drawn, FreshShot, Shot } from "./asks.ts";
import { mountPath } from "./frames.ts";
import { leftOutParts } from "./picture.ts";

export type ShotAskMsg = Extract<ServerMsg, { t: "shot-ask" }>;

/** what an answer needs of the tab, so a test can stand in for the page and the daemon */
export interface ShotDeps {
  /** keep the worktree's page drawable for as long as `run` takes: rejects with the reason when
   * this tab has no page of it */
  hold: <T>(id: string, run: () => Promise<T>) => Promise<T>;
  /** the page a preview is on: its path, query and hash */
  page: (id: string) => string;
  shot: (id: string, how: Shot) => Promise<{ blob: Blob; warnings: string[]; seen?: Seen }>;
  /** the picture of a page loaded in a frame of its own, and the page that frame ended on */
  fresh: (id: string, how: FreshShot) => Promise<Pick<Drawn, "blob" | "warnings"> & { page: string }>;
  /** the picture within the bounds an image is sent under */
  prepare: (file: File) => Promise<PreparedImage>;
  upload: (blob: Blob) => Promise<Uploaded | string | null>;
  send: (msg: ClientMsg) => void;
}

export const shotDeps = (store: Store, sock: DaemonSocket): ShotDeps => ({
  hold: (id, run) => previewBus.hold(store, id, run),
  page: (id) => mountPath(store.getState().local[id]?.page.url),
  shot: (id, how) => previewBus.shot(id, how),
  fresh: (id, how) => previewBus.fresh(store, id, how),
  prepare: prepareImage,
  upload: (blob) => uploadAttachment(sock.urls, "image", blob),
  send: (msg) => sock.send(msg),
});

/** Answer one ask: the picture, or why this tab drew none. Never rejects. */
export async function answerShot(d: ShotDeps, msg: ShotAskMsg): Promise<void> {
  const { worktreeId: id, ask } = msg;
  const fail = (reason: string) => d.send({ t: "shot-failed", ask, reason });
  try {
    // a page asked for by the path the preview is already on is the person's own, as it stands
    const fresh = msg.path !== undefined && msg.path !== d.page(id);
    // The view a picture showed is what a press reads a point off, and a press is made in the
    // person's own frame: one of a frame of its own names no view, since that frame is gone.
    const shot: { blob: Blob; warnings: string[]; page: string; seen?: Seen } = fresh
      ? { ...(await d.fresh(id, { path: msg.path as string, full: msg.full, width: msg.width })), seen: undefined }
      : await d.hold(id, async () => ({
          ...(await d.shot(id, { full: msg.full, settle: true, width: msg.width })),
          page: d.page(id),
        }));
    const image = await d.prepare(new File([shot.blob], "preview.png", { type: shot.blob.type || "image/png" }));
    const up = await d.upload(image.blob);
    if (up === null) return fail("The picture was drawn and did not reach Toyon.");
    if (typeof up === "string") return fail(`The picture was drawn and Toyon refused it: ${up}.`);
    d.send({
      t: "shot-taken",
      ask,
      upload: up.upload,
      page: shot.page,
      fresh,
      width: image.width,
      height: image.height,
      leftOut: leftOutParts(shot.warnings),
      // the view it showed, for a point the agent reads off it and asks to have pressed
      ...(shot.seen ? { seen: shot.seen } : {}),
    });
  } catch (e) {
    fail(`There is no picture: ${(e as Error)?.message || "the page did not draw one"}.`.slice(0, 200));
  }
}
