// The preview's picture of itself: the page drawn from its own DOM, with nothing asked of the
// browser. Its own bundle, which bridge.ts loads the first time a picture is asked for: the
// renderer is twenty times the bridge's size, and most pages never need it. A press (press.ts)
// rides in the same bundle and comes in by the same door: it is as seldom asked for, its answer
// is followed by a picture, and the bridge has no bytes for a second loader.

import type { Pt } from "@toyon/shared/press";
import type { BridgeToShellMsg, ShellToBridgeMsg } from "@toyon/shared/protocol/bridge";
import { snapdom } from "@zumer/snapdom";
import { measure } from "./measure.ts";
import { keyboard, laidOut, press, seenNow } from "./press.ts";
import { standIn, stills } from "./still.ts";

type Shot = Extract<ShellToBridgeMsg, { type: "shot" }>;
type Ask = Shot | Extract<ShellToBridgeMsg, { type: "press" }>;
type Post = (msg: Extract<BridgeToShellMsg, { type: "shot" | "pressed" | "point" | "laid" }>) => void;

declare global {
  interface Window {
    __toyonShot?: (ask: Ask, post: Post) => void;
  }
}

const CLEAR = new Set(["rgba(0, 0, 0, 0)", "transparent"]);

/** The colour the browser paints behind the page: the root's background, else the body's, else
 * its own canvas. A drawn picture is transparent wherever nothing paints, and a page shorter than
 * its window is mostly that. */
function ground(): string {
  for (const el of [document.documentElement, document.body]) {
    const colour = el ? getComputedStyle(el).backgroundColor : "";
    if (colour && !CLEAR.has(colour)) return colour;
  }
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  const dark = /dark/.test(scheme) && (!/light/.test(scheme) || matchMedia("(prefers-color-scheme: dark)").matches);
  return dark ? "#121212" : "#fff";
}

/** how long the page has to go without a change to count as still, and the longest a picture
 * waits for that: a page that never stops moving (a clock, a feed) is drawn as it is by then.
 * Stillness is all a page shows of a request in flight, so the gap is long enough for a local
 * server's answer and a slower one is drawn before it lands. */
const QUIET_MS = 500;
const SETTLE_MAX_MS = 4000;

/** The page once it has loaded and stopped changing. A picture a hand asked for is of the moment
 * of the press; one asked for unseen, right after an edit hot-swapped or a route was opened, would
 * catch the page half way through drawing itself. */
function settled(): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const seen = new MutationObserver(() => still());
    const done = () => {
      clearTimeout(quiet);
      clearTimeout(cap);
      seen.disconnect();
      resolve();
    };
    const cap = setTimeout(done, SETTLE_MAX_MS);
    const still = () => {
      clearTimeout(quiet);
      quiet = setTimeout(done, QUIET_MS);
    };
    const watch = () => {
      seen.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      still();
    };
    if (document.readyState === "complete") watch();
    else window.addEventListener("load", watch, { once: true });
  });
}

/** how long the frame has to become the size the shell set it to before the page is drawn as
 * it is: the resize crosses to this process on its own time */
const SIZED_MAX_MS = 1500;

/** The page at the size it was asked to be drawn at, on each axis that was asked. The shell sets
 * the frame's size and asks in the same breath, and the ask can arrive first. A timer and not a
 * frame callback: a frame larger than its window is partly off screen, and a browser may stop
 * painting one of those. */
async function sized(width?: number, height?: number): Promise<void> {
  // by the clock and not by counting waits: a tab in the background runs its timers a second apart
  const from = performance.now();
  const off = () => (!!width && window.innerWidth !== width) || (!!height && window.innerHeight !== height);
  while (off() && performance.now() - from < SIZED_MAX_MS) await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Where the one element `selector` names stands in the viewport, as left, top, width and height.
 * Nothing when it names none, or several, or one that is off screen: the selector is a short path
 * with no id above it in a deep tree, so it can match a row of look-alikes, and an outline round
 * the wrong one tells whoever reads the picture something false. */
function boxOf(selector: string): [number, number, number, number] | undefined {
  let found: NodeListOf<Element>;
  try {
    found = document.querySelectorAll(selector);
  } catch {
    // not a selector: the ask came with one the page cannot read
    return undefined;
  }
  const el = found.length === 1 ? found[0] : undefined;
  if (!el) return undefined;
  const r = el.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const seen =
    r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < clientWidth && r.top < clientHeight;
  return seen ? [r.left, r.top, r.width, r.height] : undefined;
}

/** The bridge's own overlay: the box and label it paints over a picked or highlighted element. It
 * is a popover on the root, which the renderer brings into a picture on purpose, and a picture of
 * the page is of the page. Known by how the bridge styles it, since the bridge has no bytes to
 * spare for a mark of its own. */
function ours(el: Element): boolean {
  const { style } = el as HTMLElement;
  return (
    el.parentElement === document.documentElement && style?.zIndex === "2147483647" && style.pointerEvents === "none"
  );
}

/** how long the tab has to say its real pointer is on the page before the press goes on without */
const POINT_WAIT_MS = 1000;

/** the presses waiting to hear whether the real pointer arrived, by the press's id */
const pointing = new Map<number, (arrived: boolean) => void>();

window.__toyonShot ??= (ask, post) => {
  if (ask.type === "shot") return void draw(ask, post);
  // the tab's answer to a `point`, which comes in under the press's own name
  if ("pointed" in ask) return void pointing.get(ask.id)?.(ask.pointed);
  // and its word about this page's keyboard, for a person typing here beside an agent's page
  if ("keyboard" in ask) return keyboard(ask.keyboard);
  // A tab with a real pointer (the Mac app) puts it where the press lands when asked, once. One
  // that never answers leaves the press to go on as script alone.
  const point = ask.real
    ? (at: Pt) =>
        new Promise<boolean>((resolve) => {
          const done = (arrived: boolean) => {
            clearTimeout(late);
            pointing.delete(ask.id);
            resolve(arrived);
          };
          const late = setTimeout(() => done(false), POINT_WAIT_MS);
          pointing.set(ask.id, done);
          post({ type: "point", id: ask.id, at });
        })
    : undefined;
  void shown(post)
    .then(() => press(ask.act, ask.seen, point))
    .then((pressed) => post({ type: "pressed", id: ask.id, ...pressed }));
};

/** Say the page is laid out, once it is. The frame may have been put up for this ask, and a page
 * that draws only while it is on screen (one that streams an emulator's picture) was told it is
 * not: the tab tells it otherwise on this cue, when the page has a box to draw in. A page that
 * never gets one says nothing. */
async function shown(post: Post): Promise<void> {
  if (await laidOut()) post({ type: "laid" });
}

async function draw(ask: Shot, post: Post): Promise<void> {
  const resized = !!ask.width || !!ask.height;
  if (resized) await sized(ask.width, ask.height);
  // a picture asked for unseen: the wait below is then the page's time to draw what it had
  // stopped drawing
  if (ask.settle) await shown(post);
  // a page laid out again for another size is one that has just changed, however it was asked
  if (ask.settle || resized) await settled();
  // The picture is drawn through an SVG image the renderer makes from the page, held in a data:
  // or blob: URL. A page whose Content-Security-Policy keeps images to named origins refuses it,
  // and the refusal is all that tells that failure from any other.
  let refused = false;
  const onRefusal = () => {
    refused = true;
  };
  document.addEventListener("securitypolicyviolation", onRefusal);
  try {
    // before the box is read: a canvas can take a few frames to hold one worth keeping
    const canvases = await stills(!!ask.full);
    // Read in the tick the drawing starts, so the box is of the layout the picture shows. The
    // picture of what is on screen is as wide as the root's client box, which leaves a scrollbar
    // out, and a box is only placed on that picture: the whole document's has another origin.
    const across = document.documentElement.clientWidth;
    // the view the picture is of, for a point read off it later: the whole document shows none
    const seen = ask.full ? {} : { seen: seenNow() };
    const box = ask.outline && !ask.full ? boxOf(ask.outline) : undefined;
    // read in the same tick, for the same reason: the numbers are of the layout in the picture
    const measured = ask.measure && !ask.full ? { measured: measure(ask.measure) } : {};
    const shot = await snapdom(document.documentElement, {
      clip: ask.full ? null : "viewport",
      backgroundColor: ground(),
      // an image another site serves without CORS cannot be read here; the daemon fetches it
      useProxy: "/__toyon/image?u={url}",
      exclude: [ours],
      excludeMode: "remove",
      // a canvas goes in as the still taken of it; the renderer's own reading comes too late
      plugins: [
        {
          name: "stills",
          resolveNode: (el) => {
            const still = canvases.get(el);
            return still ? standIn(el as HTMLCanvasElement, still) : undefined;
          },
        },
      ],
    });
    const blob = await shot.toBlob({ format: "png" });
    // the size it was drawn at goes back with it: a frame that never became the size asked for
    // is the shell's to refuse
    const warnings = [...new Set(shot.warnings.map((w) => String(w.code)))];
    // a frame resized while it was drawn (the chat opening beside it) laid the page out again
    // under the box: no box, rather than one in the wrong place
    const held = box && document.documentElement.clientWidth === across ? { box } : {};
    post({
      type: "shot",
      id: ask.id,
      blob,
      wide: window.innerWidth,
      tall: window.innerHeight,
      across,
      ...seen,
      ...held,
      ...measured,
      warnings,
    });
  } catch (e) {
    // the refusal is an event of its own, queued behind the failure it caused
    await new Promise((resolve) => setTimeout(resolve, 50));
    const error = refused ? "policy" : String((e as Error)?.message ?? e).slice(0, 200);
    post({ type: "shot", id: ask.id, warnings: [], error });
  } finally {
    document.removeEventListener("securitypolicyviolation", onRefusal);
  }
}
