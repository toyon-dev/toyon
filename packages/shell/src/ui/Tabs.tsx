import { type CSSProperties, type KeyboardEvent, type ReactNode, useRef } from "react";
import { cx } from "./cx.ts";
import { Kbd } from "./Kbd.tsx";
import { step } from "./listNav.ts";
import { type MenuEntry, useContextMenu } from "./menu.ts";
import { rowState } from "./rowState.ts";
import type { tip } from "./Tooltip.tsx";
import "./tabs.css";

/** one tab: a label, and the two slots either side of it */
export type TabItem<Id extends string> = {
  id: Id;
  label: ReactNode;
  /** before the label: the proc's status dot */
  lead?: ReactNode;
  /** after the label, on the open tab only: the stream's restart. The tab grows to hold it when
   * it opens, which is the honest shape: the control exists for the stream you are looking at. A
   * sibling of the tab's own button floated over its end rather than a child, since a button
   * cannot hold one, and the tab's button stays the whole tab. */
  trail?: ReactNode;
  /** the key that opens this tab, after its label in the quiet tier while the tab is hovered. It
   * hangs off the label's end on the label's baseline and takes no room, so the label stands
   * where it would without one and nothing moves when the key shows. */
  chord?: string;
  tip?: ReturnType<typeof tip>;
  /** what a right-click on the tab offers */
  menu?: () => MenuEntry[];
  /** in a `fill` strip, the tab takes its label's width instead of an even share: an icon tab
   * beside two words would otherwise be as wide as either */
  fit?: boolean;
  /** the tab's name for a reader, where the label is an icon */
  ariaLabel?: string;
  /** the tab stands apart at the strip's far end: the step that comes after the alternatives (the
   * ask's send page after its questions), which beside them would read as one more of them */
  far?: boolean;
};

export type TabsProps<Id extends string> = {
  items: TabItem<Id>[];
  current: Id;
  onPick: (id: Id) => void;
  /** the tabs share the strip's width evenly; otherwise each takes its label's width and the rest
   * of the strip stays sunken */
  fill?: boolean;
  /** mono for a strip of literals the person typed somewhere else (proc names); ui for labels */
  font?: "ui" | "mono";
  /** a segmented control rather than a strip: a rounded track with the open tab raised out of it
   * as a pill. For a strip that heads a whole screen with a strip of its own further down, where
   * two joined strips read as one thing twice. With `fill` the pill slides to the tab that opens,
   * which counts on even seats: no `fit` or `far` tab in a filled segmented strip. */
  segmented?: boolean;
  /** with `segmented`: the track at a chip's size, for a pair that sits among a row of buttons
   * (the editor head's page or text) rather than heading a screen. The full track is the dense
   * row's whole height and would stand over the chips beside it. */
  dense?: boolean;
  /** no recess and no track: the labels stand on the parent's own ground, each sized to itself,
   * and the open one is marked by a rule under its label. For a strip inside a screen whose header
   * is already a control, where a recess or a track makes a second band under the first, and the
   * joined form has nothing to join to because the ground over, in and under the strip is one
   * colour. The mark is a line rather than a fill, so it is a different shape from both. */
  quiet?: boolean;
  /** a cluster on the strip's far end, outside the scrolling list: a pane's close */
  end?: ReactNode;
  /** the strip's accessible name */
  label: string;
  /** whose context menu the tabs open */
  owner: string;
};

/**
 * A strip of alternatives with one open. The open tab is painted in the ground of whatever sits
 * under the strip (`--tabs-ground`, set by the parent beside its own background) and the rule
 * under the strip breaks there, so the tab reads as joined to its content rather than as a
 * pressed button. The others sit on the sunken tone. That is the whole mark: no accent, no seat,
 * because the tab metaphor already says which one you are on.
 *
 * The strip is the dense row height, the pane head's, so a strip standing in for a pane's header
 * changes no geometry.
 * Current is `data-state` on the tab, the same word a row uses; `aria-selected` on the button is
 * for the reader. A tab never takes Button's `on`: that is a toggle's accent.
 */
export function Tabs<Id extends string>({
  items,
  current,
  onPick,
  fill,
  font,
  segmented,
  dense,
  quiet,
  end,
  label,
  owner,
}: TabsProps<Id>) {
  const cm = useContextMenu(owner);
  const list = useRef<HTMLDivElement>(null);
  const at = Math.max(
    0,
    items.findIndex((it) => it.id === current),
  );
  // roving tabindex: the open tab is the one in the tab order, and the arrows move between them
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = items.findIndex((it) => it.id === current);
    const next = items[step(i, e.key === "ArrowRight" ? 1 : -1, items.length)];
    if (!next) return;
    onPick(next.id);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[items.indexOf(next)]?.focus();
  };
  return (
    <div
      className={cx(
        "tabs",
        fill && "tabs-fill",
        font === "mono" && "tabs-mono",
        segmented && "tabs-segmented",
        dense && "tabs-dense",
        quiet && "tabs-quiet",
      )}
    >
      <div
        className="tabs-list"
        role="tablist"
        aria-label={label}
        ref={list}
        onKeyDown={onKeyDown}
        // where the pill stands and how many seats the track has: the stylesheet places it from
        // these alone, so it slides between seats with nothing measured
        style={segmented ? ({ "--tabs-at": at, "--tabs-count": items.length } as CSSProperties) : undefined}
      >
        {items.map((it) => {
          const open = it.id === current;
          return (
            <div
              key={it.id}
              className={cx("tab", open && !!it.trail && "tab-trailed", it.fit && "tab-fit", it.far && "tab-far")}
              data-state={rowState({ current: open })}
              {...(it.menu ? cm.contextMenu(it.menu) : {})}
            >
              <button
                type="button"
                className="tab-btn"
                role="tab"
                aria-selected={open}
                tabIndex={open ? 0 : -1}
                onClick={() => onPick(it.id)}
                {...it.tip}
                {...(it.ariaLabel ? { "aria-label": it.ariaLabel } : {})}
              >
                {it.lead}
                {it.chord ? (
                  // one box for the pair, so the key sits in the label's line and not beside it as
                  // an item of the button's own
                  <span>
                    {it.label}
                    <Kbd k={it.chord} className="tab-key" />
                  </span>
                ) : (
                  it.label
                )}
              </button>
              {open && it.trail && <span className="tab-trail">{it.trail}</span>}
            </div>
          );
        })}
      </div>
      {end && <span className="tabs-end">{end}</span>}
    </div>
  );
}
