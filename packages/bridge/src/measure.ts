// What a page reads of the elements a picture is asked to measure: where each stands, how big it
// is and how far it scrolls, as numbers. Part of the bundle bridge.ts loads on first use
// (shot.ts). It reads and nothing else: no element is scrolled to, focused or changed, and what
// an element says is left to the picture.

import { MEASURE_EDGE, MEASURE_MAX, MEASURE_NAME_MAX, type Measured, type MeasuredOne } from "@toyon/shared/press";
import { clip, scrollable, tagged } from "./press.ts";

/** an element's sizes as the browser gives them, in CSS pixels */
export interface Sizes {
  /** its box from the viewport's corner */
  rect: { left: number; top: number; width: number; height: number };
  /** its content's size, and how far that is scrolled */
  scroll: { width: number; height: number; left: number; top: number };
  /** the box its content scrolls in */
  client: { width: number; height: number };
  /** its computed overflow across and down */
  overflow: [across: string, down: string];
}

/** A number as it is sent: two places, which keeps the half pixel a dense screen lays out on, and
 * within the bound the shell holds an answer to. A page's own numbers can be anything, and one
 * the shell refuses would cost the others. */
const sent = (n: number) => Math.min(Math.max(Math.round(Number(n) * 100) / 100 || 0, -MEASURE_EDGE), MEASURE_EDGE);

/** One element's measure from its sizes. With `page` it is the document's own scroller, whose box
 * is the viewport. */
export function measured(el: string, s: Sizes, page = false): MeasuredOne {
  const over: [number, number] = [sent(s.scroll.width - s.client.width), sent(s.scroll.height - s.client.height)];
  return {
    el: clip(el, MEASURE_NAME_MAX),
    box: [sent(s.rect.left), sent(s.rect.top), sent(s.rect.width), sent(s.rect.height)],
    over,
    at: [sent(s.scroll.left), sent(s.scroll.top)],
    scrolls: [
      scrollable(s.overflow[0], s.scroll.width, s.client.width),
      scrollable(s.overflow[1], s.scroll.height, s.client.height),
    ],
    ...(page ? { page: true as const } : {}),
    // the test a press goes by when it calls an element hidden
    ...(!page && (!s.rect.width || !s.rect.height) ? { hidden: true as const } : {}),
  };
}

/** The overflow the viewport scrolls by on one axis: the root's, or the body's where the root
 * leaves it unset, which is how the browser itself picks. Anything but a hidden or clipped one
 * scrolls a document that runs past its window. */
function pageOverflow(axis: "overflowX" | "overflowY"): string {
  const root = getComputedStyle(document.documentElement)[axis];
  const own = root === "visible" && document.body ? getComputedStyle(document.body)[axis] : root;
  return /hidden|clip/.test(own) ? own : "auto";
}

function one(selector: string): MeasuredOne {
  try {
    const found = document.querySelectorAll(selector);
    const el = found.length === 1 ? found[0] : undefined;
    if (!el) return { found: found.length };
    const root = document.documentElement;
    const page = document.scrollingElement ?? root;
    if (el === page || el === root) {
      return measured(
        tagged(el),
        {
          rect: { left: 0, top: 0, width: root.clientWidth, height: root.clientHeight },
          scroll: { width: page.scrollWidth, height: page.scrollHeight, left: page.scrollLeft, top: page.scrollTop },
          client: { width: page.clientWidth, height: page.clientHeight },
          overflow: [pageOverflow("overflowX"), pageOverflow("overflowY")],
        },
        true,
      );
    }
    const style = getComputedStyle(el);
    return measured(tagged(el), {
      rect: el.getBoundingClientRect(),
      scroll: { width: el.scrollWidth, height: el.scrollHeight, left: el.scrollLeft, top: el.scrollTop },
      client: { width: el.clientWidth, height: el.clientHeight },
      overflow: [style.overflowX, style.overflowY],
    });
  } catch {
    // not a selector the page can read, or a page whose own getters throw: this one is unread
    // and the others are still measured
    return { unread: true };
  }
}

/** the measures of the one element each selector names, in the order asked, and the viewport they
 * were read in */
export function measure(selectors: string[]): Measured {
  const root = document.documentElement;
  return { view: [sent(root.clientWidth), sent(root.clientHeight)], of: selectors.slice(0, MEASURE_MAX).map(one) };
}
