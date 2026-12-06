// The preview's picture of itself: the page drawn from its own DOM, with nothing asked of the
// browser. Its own bundle, which bridge.ts loads the first time a picture is asked for: the
// renderer is twenty times the bridge's size, and most pages never need it.

import type { BridgeToShellMsg, ShellToBridgeMsg } from "@toyon/shared/protocol/bridge";
import { snapdom } from "@zumer/snapdom";

type Ask = Extract<ShellToBridgeMsg, { type: "shot" }>;
type Post = (msg: Extract<BridgeToShellMsg, { type: "shot" }>) => void;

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

/** how long the frame has to become the width the shell set it to before the page is drawn as
 * it is: the resize crosses to this process on its own time */
const WIDE_MAX_MS = 1500;

/** The page at the width it was asked to be drawn at. The shell sets the frame's width and asks in
 * the same breath, and the ask can arrive first. A timer and not a frame callback: a frame wider
 * than its window is partly off screen, and a browser may stop painting one of those. */
async function wide(width: number): Promise<void> {
  // by the clock and not by counting waits: a tab in the background runs its timers a second apart
  const from = performance.now();
  while (window.innerWidth !== width && performance.now() - from < WIDE_MAX_MS)
    await new Promise((resolve) => setTimeout(resolve, 20));
}

window.__toyonShot ??= async (ask, post) => {
  if (ask.width) await wide(ask.width);
  // a page laid out again for another width is one that has just changed, however it was asked
  if (ask.settle || ask.width) await settled();
  // The picture is drawn through an SVG image the renderer makes from the page, held in a data:
  // or blob: URL. A page whose Content-Security-Policy keeps images to named origins refuses it,
  // and the refusal is all that tells that failure from any other.
  let refused = false;
  const onRefusal = () => {
    refused = true;
  };
  document.addEventListener("securitypolicyviolation", onRefusal);
  try {
    const shot = await snapdom(document.documentElement, {
      clip: ask.full ? null : "viewport",
      backgroundColor: ground(),
      // an image another site serves without CORS cannot be read here; the daemon fetches it
      useProxy: "/__toyon/image?u={url}",
    });
    const blob = await shot.toBlob({ format: "png" });
    // the width it was drawn at goes back with it: a frame that never became the width asked for
    // is the shell's to refuse
    const warnings = [...new Set(shot.warnings.map((w) => String(w.code)))];
    post({ type: "shot", id: ask.id, blob, wide: window.innerWidth, warnings });
  } catch (e) {
    // the refusal is an event of its own, queued behind the failure it caused
    await new Promise((resolve) => setTimeout(resolve, 50));
    const error = refused ? "policy" : String((e as Error)?.message ?? e).slice(0, 200);
    post({ type: "shot", id: ask.id, warnings: [], error });
  } finally {
    document.removeEventListener("securitypolicyviolation", onRefusal);
  }
};
