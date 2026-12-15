// A picture for the worktree's agent: this tab's answer to a `shot-ask`. The page draws the
// picture itself, the way it does under a mark, the bytes go up the way a chip's image does, and
// the answer names the upload. A tab that cannot draw says why in words the agent reads, since a
// tool that fails without a reason is one an agent calls again.
//
// Of the agent's own page by default (agentPage.ts): a second frame on the preview, kept where
// nobody sees it. This ask is what puts that page up, and what sends it to another page: an agent
// looks at pages while the person is using theirs, and a preview sent somewhere else loses what
// they typed and where they were. The daemon asks one tab at a time for it, since each tab asked
// would put a page up.
//
// Of the person's own preview when asked (`theirs`): in its frame as it stands on screen or held
// unseen behind another row's (hold.ts), and never moved or made another width for it. The
// daemon asks the tabs that have the row on screen, and with none of those drawing it every other.

import type { ClientMsg, Measured, PressMiss, Seen, ServerMsg, Uploaded } from "@toyon/shared";
import { previewBus } from "../../app/previewBus.ts";
import type { Store } from "../../state/context.tsx";
import { type DaemonSocket, uploadAttachment } from "../../ws.ts";
import { type PreparedImage, prepareImage } from "../chat/images.ts";
import { PageLost } from "./agentPage.ts";
import type { Drawn, Shot } from "./asks.ts";
import { mountPath } from "./frames.ts";
import { leftOutParts } from "./picture.ts";

export type ShotAskMsg = Extract<ServerMsg, { t: "shot-ask" }>;

/** what an answer needs of the tab, so a test can stand in for the page and the daemon */
export interface ShotDeps {
  /** keep the worktree's own page drawable for as long as `run` takes: rejects with the reason
   * when this tab has no page of it */
  hold: <T>(id: string, run: () => Promise<T>) => Promise<T>;
  /** the page the person's preview is on: its path, query and hash */
  page: (id: string) => string;
  /** the agent's own page, put up or sent to `path` as asked, for as long as `run` takes */
  open: <T>(
    id: string,
    path: string | null,
    fallback: () => string,
    run: (key: string, opened: boolean) => Promise<T>,
  ) => Promise<T>;
  /** the page the agent's own page is on, or null when it has none up */
  at: (id: string) => string | null;
  /** a picture of the page in a frame: a worktree's own by the worktree, an agent's by its key */
  shot: (frame: string, how: Shot) => Promise<Drawn>;
  /** the picture within the bounds an image is sent under */
  prepare: (file: File) => Promise<PreparedImage>;
  upload: (blob: Blob) => Promise<Uploaded | string | null>;
  send: (msg: ClientMsg) => void;
}

export const shotDeps = (store: Store, sock: DaemonSocket): ShotDeps => ({
  hold: (id, run) => previewBus.hold(store, id, run),
  page: (id) => mountPath(store.getState().local[id]?.page.url),
  open: (id, path, fallback, run) => previewBus.agentOpen(store, id, path, fallback, run),
  at: (id) => previewBus.agentAt(store, id)?.path ?? null,
  shot: (frame, how) => previewBus.shot(frame, how),
  prepare: prepareImage,
  upload: (blob) => uploadAttachment(sock.urls, "image", blob),
  send: (msg) => sock.send(msg),
});

interface Taken {
  blob: Blob;
  warnings: string[];
  page: string;
  across?: number;
  seen?: Seen;
  measured?: Measured;
  opened?: boolean;
}

/** Answer one ask: the picture, or why this tab drew none. Never rejects. */
export async function answerShot(d: ShotDeps, msg: ShotAskMsg): Promise<void> {
  const { worktreeId: id, ask } = msg;
  // set once this tab has a page of the agent's up for the ask. A tab that drew nothing after
  // that still holds the page, and another tab asked in its place would put up a second.
  let mine = false;
  const fail = (why: PressMiss, reason: string) => d.send({ t: "shot-failed", ask, why, reason: reason.slice(0, 200) });
  try {
    const shot: Taken = msg.theirs
      ? // The view a picture showed is what a press reads a point off, and a press is made on
        // the agent's own page: one of the person's names no view.
        await d.hold(id, async () => {
          const { blob, warnings, across } = await d.shot(id, { full: msg.full, settle: true });
          return { blob, warnings, across, page: d.page(id) };
        })
      : await d.open(
          id,
          msg.path ?? null,
          () => msg.at ?? d.page(id),
          async (key, opened) => {
            mine = true;
            const drawn = await d.shot(key, {
              full: msg.full,
              settle: true,
              width: msg.width,
              height: msg.height,
              measure: msg.measure,
            });
            return { ...drawn, page: d.at(id) ?? msg.path ?? "/", opened };
          },
        );
    const image = await d.prepare(new File([shot.blob], "preview.png", { type: shot.blob.type || "image/png" }));
    const up = await d.upload(image.blob);
    const said = mine ? "refused" : "none";
    if (up === null) return fail(said, "The picture was drawn and did not reach Toyon.");
    if (typeof up === "string") return fail(said, `The picture was drawn and Toyon refused it: ${up}.`);
    d.send({
      t: "shot-taken",
      ask,
      upload: up.upload,
      page: shot.page,
      agent: !msg.theirs,
      ...(shot.opened ? { opened: true } : {}),
      width: image.width,
      height: image.height,
      ...(shot.across ? { across: Math.round(shot.across) } : {}),
      leftOut: leftOutParts(shot.warnings),
      // the view it showed, for a point the agent reads off it and asks to have pressed
      ...(shot.seen ? { seen: shot.seen } : {}),
      ...(shot.measured ? { measured: shot.measured } : {}),
    });
  } catch (e) {
    fail(
      e instanceof PageLost ? "unknown" : mine ? "refused" : "none",
      `There is no picture: ${(e as Error)?.message || "the page did not draw one"}.`,
    );
  }
}
