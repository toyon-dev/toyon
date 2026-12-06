import { type ReactNode, useRef, useState } from "react";
import type { ChipUi } from "../../state/actions/message.ts";
import { IconButton } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { FullAttachment } from "../../ui/FullAttachment.tsx";
import { type MenuEntry, useContextMenu } from "../../ui/menu.ts";
import { useAttachmentSlot } from "./AttachmentSet.tsx";
import { ChipPeek } from "./ChipPeek.tsx";

/**
 * The frame an attachment that holds something to read shares: a row that opens what it holds at
 * the window's size when pressed, shows it beside the transcript while hovered, and carries its
 * menu. The image and the paste fill it with their own label, peek and full view. A chip with no
 * `full` has nothing to open: its label is inert and it shows no peek.
 *
 * A chip whose picture can still change names a `draw`: a button beside the remove and a row in
 * the menu, since a finger has no hover and reaches a menu only by holding still, and the view
 * they open, which the chip draws while it is up.
 *
 * Which chip is open is the list's (AttachmentSet), so the full view can step to the chips beside
 * this one; the view itself is drawn here, with what the chip shows now.
 */
export function AttachmentChip({
  className,
  label,
  after,
  tip,
  peek,
  full,
  draw,
  menu,
  removeLabel,
  onRemove,
  onHover,
}: {
  className?: string;
  label: ReactNode;
  /** what the row says beside the label and outside its link: words with links of their own,
   * which cannot stand inside the button the label is */
  after?: ReactNode;
  /** what the hover says when there is nothing to open */
  tip?: string;
  peek?: ReactNode;
  full?: ReactNode;
  /** what the button that opens the pen says, and the view it opens, handed its way out */
  draw?: { label: string; view: (close: () => void) => ReactNode };
  /** its menu, on the chip (which can open and remove it) and inside the full view (which cannot) */
  menu: (ui?: ChipUi) => MenuEntry[];
  removeLabel: string;
  onRemove?: () => void;
  /** the pointer came over the chip or left it: a chip that stands for something on the page
   * shows where */
  onHover?: (entering: boolean) => void;
}) {
  const chip = useRef<HTMLDivElement | null>(null);
  const cm = useContextMenu("chat");
  const canOpen = full !== undefined;
  const slot = useAttachmentSlot(chip, canOpen);
  const [drawing, setDrawing] = useState(false);
  const startDrawing = draw ? () => setDrawing(true) : undefined;
  // a remove unmounts the chip under the pointer, so no mouseleave follows: the hover ends here
  // or what it showed on the page stays
  const remove =
    onRemove &&
    (() => {
      onHover?.(false);
      onRemove();
    });
  return (
    // the tip trails the pointer: centred under a row this wide it lands on the row below
    <div
      ref={chip}
      className={cx("pick-chip row row-sm", className)}
      // with words of its own beside the label, only the label opens: the tip is on it
      data-tip={canOpen && after === undefined ? "Open full size" : tip}
      data-tip-placement="follow"
      onMouseEnter={onHover && (() => onHover(true))}
      onMouseLeave={onHover && (() => onHover(false))}
      {...cm.contextMenu(() => menu({ open: canOpen ? slot.show : undefined, draw: startDrawing, remove }))}
    >
      {canOpen ? (
        <button
          type="button"
          className="chip-link"
          data-tip={after === undefined ? undefined : "Open full size"}
          onClick={slot.show}
        >
          {label}
        </button>
      ) : (
        label
      )}
      {after}
      {draw && (
        <IconButton
          icon="edit"
          label={draw.label}
          tone="quiet"
          // the press leaves the keyboard where it is, so the view can hand it back there: the
          // drawn picture is a new chip, and focus left on this button would go with the old one
          onMouseDown={(e) => e.preventDefault()}
          onClick={startDrawing}
        />
      )}
      {remove && <IconButton icon="close" label={removeLabel} tone="quiet" onClick={remove} />}
      {/* not under the pen: its view is inside this row, so a pointer anywhere over it is over the chip */}
      {canOpen && peek !== undefined && !drawing && <ChipPeek chip={chip}>{peek}</ChipPeek>}
      {slot.open && canOpen && (
        <FullAttachment owner="chat" onClose={slot.close} menu={() => menu()} nav={slot.nav}>
          {full}
        </FullAttachment>
      )}
      {drawing && draw?.view(() => setDrawing(false))}
    </div>
  );
}
