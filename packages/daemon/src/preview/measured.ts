// What a picture's `measure` found, in the words the agent reads under the picture's own
// sentence: one line for each selector asked, in the order asked. The numbers are the page's
// (bridge/src/measure.ts), bounded by the tab that passed them on; the selectors are the agent's
// own, as it asked them, and never what a page said they were.

import type { Measured, MeasuredOne } from "@toyon/shared";

/** said when a measure was asked and the tab's answer had none, or not one for each selector: a
 * page holding the bundle from before a measure could be asked draws its picture and reads nothing */
const NONE =
  "Nothing was measured: the page in that tab did not answer it. Load the page again with `path` and ask once more.";

/** the longest a selector is quoted at */
const NAMED_MAX = 80;

/** a number as it is said: two places at most, and no negative zero */
const n = (x: number) => String(Math.round(x * 100) / 100 || 0);

/** a selector as it is quoted: on one line, with no backtick to end the quote early */
function named(selector: string): string {
  const flat = selector.replace(/\s+/g, " ").replace(/`/g, "'");
  return `\`${flat.length > NAMED_MAX ? `${flat.slice(0, NAMED_MAX - 1)}…` : flat}\``;
}

/** How far the content runs past the box, and whether that scrolls. Nothing for content that
 * fits, within the pixel a fraction rounds to. `than` is what it is measured against. */
function past(one: Extract<MeasuredOne, { el: string }>, than: string): string {
  const [across, down] = [one.over[0] > 1, one.over[1] > 1];
  if (!across && !down) return "";
  const more = [across ? `${n(one.over[0])} wider` : "", down ? `${n(one.over[1])} taller` : ""].filter(Boolean);
  const content = ` Its content is ${more.join(" and ")} than ${than}`;
  const [goesAcross, goesDown] = [across && one.scrolls[0], down && one.scrolls[1]];
  if (!goesAcross && !goesDown) return `${content} and it does not scroll.`;
  const where = [goesAcross ? `${n(one.at[0])} across` : "", goesDown ? `${n(one.at[1])} down` : ""].filter(Boolean);
  // one axis of two that run over: say which, since the other is cut off
  const only = across && down && goesAcross !== goesDown ? (goesDown ? " down only" : " across only") : "";
  return `${content}, and it scrolls${only}: it is ${where.join(" and ")}.`;
}

function line(selector: string, one: MeasuredOne): string {
  const name = named(selector);
  if ("unread" in one) return `${name} is not a selector the page can read.`;
  if ("found" in one) {
    if (one.found === 0) return `${name} names nothing on the page.`;
    // one element is never said as a count: an answer that does is not one to word
    return one.found > 1 ? `${name} names ${one.found} elements; name one.` : `${name} was not measured.`;
  }
  if (one.page) return `${name} is the page.${past(one, "the part on screen")}`;
  // the page's own word for the element, kept to one line
  const el = one.el.replace(/[\r\n`]+/g, " ");
  if (one.hidden) return `${name} is ${el}: it has no size on the page, so it is hidden.`;
  const [left, top, width, height] = one.box;
  return `${name} is ${el}: at ${n(left)}, ${n(top)}, ${n(width)} by ${n(height)}.${past(one, "it")}`;
}

/** The lines that follow a picture's sentence when a measure was asked, each on a line of its
 * own; nothing when none was. */
export function measuredLines(asked: string[] | undefined, measured: Measured | undefined): string {
  if (!asked?.length) return "";
  if (!measured || measured.of.length !== asked.length) return `\n${NONE}`;
  const lead = `Measured in CSS pixels of the page, from the top left of the part on screen, which is ${n(measured.view[0])} by ${n(measured.view[1])}. These are not the picture's pixels: press a measured element with \`on\`.`;
  return `\n${[lead, ...asked.map((selector, i) => line(selector, measured.of[i]!))].join("\n")}`;
}
