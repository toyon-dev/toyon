// A picture of the preview for the worktree's agent. The daemon asks every tab that has the row
// on screen (`shot-ask`); this is one tab's answer. The page draws the picture itself, the way it
// does under a mark, the bytes go up the way a chip's image does, and the answer names the upload.
// A tab that cannot draw says why in words the agent reads, since a tool that fails without a
// reason is one an agent calls again.

import type { ClientMsg, ServerMsg, Uploaded } from "@toyon/shared";
import { previewBus } from "../../app/previewBus.ts";
import type { Store } from "../../state/context.tsx";
import { type DaemonSocket, uploadAttachment } from "../../ws.ts";
import { type PreparedImage, prepareImage } from "../chat/images.ts";
import type { Shot } from "./asks.ts";
import { mountPath } from "./frames.ts";
import { leftOutParts } from "./picture.ts";

export type ShotAskMsg = Extract<ServerMsg, { t: "shot-ask" }>;

/** what an answer needs of the tab, so a test can stand in for the page and the daemon */
export interface ShotDeps {
  /** the worktree whose page is on screen here, or null */
  shown: () => string | null;
  /** the page a preview is on: its path, query and hash */
  page: (id: string) => string;
  go: (id: string, path: string) => Promise<void>;
  shot: (id: string, how: Shot) => Promise<{ blob: Blob; warnings: string[] }>;
  /** the picture within the bounds an image is sent under */
  prepare: (file: File) => Promise<PreparedImage>;
  upload: (blob: Blob) => Promise<Uploaded | string | null>;
  send: (msg: ClientMsg) => void;
}

const NOT_ON_SCREEN =
  "The tab that has this worktree open does not have its preview on screen: something else is over the centre, or its page has not loaded. There is no picture.";

export const shotDeps = (store: Store, sock: DaemonSocket): ShotDeps => ({
  shown: () => previewBus.shown(store),
  page: (id) => mountPath(store.getState().local[id]?.page.url),
  go: (id, path) => previewBus.go(id, path),
  shot: (id, how) => previewBus.shot(id, how),
  prepare: prepareImage,
  upload: (blob) => uploadAttachment(sock.urls, "image", blob),
  send: (msg) => sock.send(msg),
});

/** Answer one ask: the picture, or why this tab drew none. Never rejects. */
export async function answerShot(d: ShotDeps, msg: ShotAskMsg): Promise<void> {
  const { worktreeId: id, ask } = msg;
  const fail = (reason: string) => d.send({ t: "shot-failed", ask, reason });
  if (d.shown() !== id) return fail(NOT_ON_SCREEN);
  try {
    // a page asked for by the path it is already on is left as it stands: opening it again would
    // reload it, and lose what the person typed and where they scrolled
    if (msg.path !== undefined && msg.path !== d.page(id)) {
      await d.go(id, msg.path);
      // the person chose another row while the page was on its way
      if (d.shown() !== id) return fail(NOT_ON_SCREEN);
    }
    const shot = await d.shot(id, { full: msg.full, settle: true, width: msg.width });
    const image = await d.prepare(new File([shot.blob], "preview.png", { type: shot.blob.type || "image/png" }));
    const up = await d.upload(image.blob);
    if (up === null) return fail("The picture was drawn and did not reach Toyon.");
    if (typeof up === "string") return fail(`The picture was drawn and Toyon refused it: ${up}.`);
    d.send({
      t: "shot-taken",
      ask,
      upload: up.upload,
      page: d.page(id),
      width: image.width,
      height: image.height,
      leftOut: leftOutParts(shot.warnings),
    });
  } catch (e) {
    fail(`There is no picture: ${(e as Error)?.message || "the page did not draw one"}.`.slice(0, 200));
  }
}
