import { type AttachmentKind, numbered } from "@toyon/shared";
import { previewBus } from "../../app/previewBus.ts";
import { useDispatch, useSock, useStoreInstance, useUrls } from "../../state/context.tsx";
import { openSource } from "../../state/openSource.ts";
import type { PendingAttachment } from "../../state/store.ts";
import { pickLabel } from "../util.ts";
import { AttachmentSet } from "./AttachmentSet.tsx";
import { DraftChip } from "./DraftChip.tsx";
import { PickChip } from "./PickChip.tsx";
import { ShotChip } from "./ShotChip.tsx";
import { units } from "./tied.ts";
import { attachDrawn } from "./useIntake.ts";

type Pick = Extract<PendingAttachment, { kind: "pick" }>;

/**
 * What waits in the composer's box, as chips over its field. A picked element lights its place on
 * the preview while the pointer is on its chip and opens its source, and one that came with a
 * picture of the preview is one chip with it (tied.ts): taken off together, or the picture alone.
 */
export function BoxChips({
  items,
  next,
  boxId,
  frameId,
  worktreeId,
}: {
  items: readonly PendingAttachment[];
  /** the number the next attachment of each kind takes, past what the chat has sent and queued */
  next: Readonly<Record<AttachmentKind, number>>;
  boxId: string;
  /** the preview on screen, where a hovered element is outlined; none, and nothing is */
  frameId: string | null;
  /** the worktree whose source a chip opens and reads */
  worktreeId: string | null | undefined;
}) {
  const dispatch = useDispatch();
  const store = useStoreInstance();
  const sock = useSock();
  const urls = useUrls();
  // numbered on the list as it is sent, whatever is drawn as one chip: "Image 2" is the second
  // image of the message, with an element or without
  const numberOf = new Map(numbered(items, next));
  const detach = (key: string) => dispatch({ a: "detach", id: boxId, key });
  const light = (pick: Pick) => (entering: boolean) => {
    if (!frameId) return;
    previewBus.post(
      frameId,
      entering
        ? { type: "highlight-selector", selector: pick.selector, label: pickLabel(pick) }
        : { type: "highlight-clear" },
    );
  };
  const open = (path: string, line: number) => {
    if (worktreeId) openSource(store, sock, worktreeId, path, line);
  };
  return (
    <AttachmentSet>
      {units(items).map((unit) => {
        if (unit.kind === "shot") {
          const { pick, image } = unit;
          return (
            <ShotChip
              key={pick.key}
              pick={pick}
              picture={{
                src: image.local ?? urls.upload(image.upload),
                n: numberOf.get(image) ?? 0,
                name: image.name,
                width: image.width,
                height: image.height,
                uploading: image.uploading,
                progress: image.progress,
              }}
              onHover={light(pick)}
              onOpen={open}
              onRemove={() => {
                detach(image.key);
                detach(pick.key);
              }}
              onUnpicture={() => detach(image.key)}
              onDrawn={(drawn) => attachDrawn(store, boxId, image.key, drawn)}
            />
          );
        }
        const { item } = unit;
        if (item.kind !== "pick")
          return (
            <DraftChip
              key={item.key}
              item={item}
              n={numberOf.get(item) ?? 0}
              boxId={boxId}
              onRemove={() => detach(item.key)}
            />
          );
        return (
          <PickChip
            key={item.key}
            pick={item}
            tipText={item.html}
            onHover={light(item)}
            worktreeId={worktreeId}
            onOpen={open}
            onRemove={() => detach(item.key)}
          />
        );
      })}
    </AttachmentSet>
  );
}
