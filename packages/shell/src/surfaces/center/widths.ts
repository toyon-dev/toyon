// The page at the three screens a layout is checked on, as three pictures in the chat box. Each
// is the page's own picture (bridge/src/shot.ts) with its frame held at that width for the moment
// it takes: the page lays itself out as it would there, and is put back.

import { previewBus } from "../../app/previewBus.ts";
import { attachMark, noticeAtFrame, noticeIn } from "../../state/attach.ts";
import type { Store } from "../../state/context.tsx";
import { attachShot } from "../chat/useIntake.ts";
import { NOT_SHOWN } from "./asks.ts";
import { leftOut } from "./picture.ts";

/** the screens, by the word a person calls each and its width in CSS pixels */
export const WIDTHS = [
  ["phone", 390],
  ["tablet", 768],
  ["desk", 1280],
] as const;

/** what the pictures need of the shell, so a test can stand in for the page */
export interface WidthDeps {
  shot: (id: string, width: number) => Promise<{ blob: Blob; warnings: string[] }>;
  attach: (boxId: string, blob: Blob, name: string) => Promise<void>;
}

const real = (store: Store): WidthDeps => ({
  shot: (id, width) => previewBus.shot(id, { width, settle: true }),
  attach: (boxId, blob, name) => attachShot(store, boxId, blob, name),
});

/** Whether a preview's page is the thing on screen. The desk's centre says, since something of
 * Toyon's own can stand over it; a phone shows one face of one row, and the page is one of them. */
function shown(store: Store, id: string): boolean {
  const s = store.getState();
  return s.frame === "desk" ? previewBus.shown(store) === id : s.activeId === id && s.screen === "preview";
}

/**
 * Attach a preview's page at each width to the box written in for it. The pictures are all taken
 * before any is attached: on a phone the chat is another face, and going to it takes the page off
 * the screen. `done` runs once they are in the box. A width the page will not draw ends it there,
 * with what was drawn attached and the reason said. It takes seconds, and the person may have
 * gone elsewhere by the end of any of them: then nothing is attached, and no focus or face is
 * taken from where they are.
 */
export async function attachWidths(store: Store, id: string, done?: () => void, d: WidthDeps = real(store)) {
  if (!shown(store, id)) return noticeAtFrame(store, id, NOT_SHOWN);
  const drawn: Array<{ name: string; blob: Blob }> = [];
  const warnings: string[] = [];
  let failed: string | null = null;
  for (const [name, width] of WIDTHS) {
    try {
      const shot = await d.shot(id, width);
      if (!shown(store, id)) return;
      drawn.push({ name: `${name}-${width}.png`, blob: shot.blob });
      warnings.push(...shot.warnings);
    } catch (e) {
      if (!shown(store, id)) return;
      failed = (e as Error).message;
      break;
    }
  }
  // they go where a mark's picture does, as a mark that took nothing in
  const boxId = attachMark(store, id, [])?.boxId;
  if (!boxId) return;
  done?.();
  for (const { name, blob } of drawn) await d.attach(boxId, blob, name);
  // said once the chips are in: attaching clears what the box said
  const said = failed ?? leftOut(warnings);
  if (said) noticeIn(store, boxId, said);
}
