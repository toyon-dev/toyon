import { attachmentLabel, type PickMeta } from "@toyon/shared";
import { shotItems } from "../../state/actions/message.ts";
import { useUrls } from "../../state/context.tsx";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import { pickLabel } from "../util.ts";
import { AttachmentChip } from "./AttachmentChip.tsx";
import { DrawImage } from "./DrawImage.tsx";
import { PickWhere } from "./PickChip.tsx";

/** the picture half of the chip, as an image chip takes it */
export interface ShotPicture {
  src: string;
  /** the image's session number: the agent calls it "Image n", so the chip says which it is */
  n: number;
  name: string;
  width: number;
  height: number;
  uploading?: boolean;
  progress?: number;
}

/**
 * A picked element and the picture of the preview taken with it, as one chip: the picture's
 * thumbnail, then the element as its own chip names it. They were made by one click and mean one
 * thing, "this, here", so they stand and go together.
 *
 * The thumbnail opens the picture and the file names open the source, so the row is not one
 * control the way an image's is. Hovered, it shows the picture and outlines the element on the
 * page. In the composer the pen draws on the picture, the remove takes both, and the menu can
 * take the picture alone and leave the element.
 */
export function ShotChip({
  pick,
  picture,
  onHover,
  onOpen,
  onRemove,
  onUnpicture,
  onDrawn,
  className,
}: {
  pick: PickMeta;
  picture: ShotPicture;
  onHover?: (entering: boolean) => void;
  /** open the source the element was rendered from, at the line the chip names */
  onOpen?: (path: string, line: number) => void;
  /** take the element and its picture off the message */
  onRemove?: () => void;
  /** take the picture off and leave the element */
  onUnpicture?: () => void;
  /** takes the picture drawn on, in this one's place; settles once it is in the box */
  onDrawn?: (drawn: File) => Promise<void>;
  className?: string;
}) {
  const { host } = useUrls();
  const { src, n, name, width, height, uploading, progress } = picture;
  return (
    <AttachmentChip
      className={cx("image-chip shot-chip", className)}
      label={<img className="image-thumb" src={src} alt={name} width={40} height={40} />}
      after={
        <span className="pick-target">
          <Icon name="pick" className="icon-inline" /> {pickLabel(pick)}
          <PickWhere pick={pick} onOpen={onOpen} />
          <span className="pick-file row-dim">
            {" "}
            · {attachmentLabel("image", n)}
            {progress !== undefined ? (
              <>
                {" "}
                · <span className="pick-progress">{progress}%</span>
              </>
            ) : (
              uploading && " · uploading"
            )}
          </span>
        </span>
      }
      // the ratio holds the peek's shape until the image is in
      peek={<img src={src} alt={name} style={{ aspectRatio: `${width} / ${height}` }} />}
      full={<img src={src} alt={name} />}
      draw={
        onDrawn && {
          label: "Draw on image",
          view: (close) => <DrawImage src={src} name={name} onClose={close} onDone={onDrawn} />,
        }
      }
      menu={(ui) => shotItems(pick, src, { ...ui, unpicture: ui?.remove && onUnpicture, host })}
      removeLabel="Remove attachment"
      onRemove={onRemove}
      onHover={onHover}
    />
  );
}
