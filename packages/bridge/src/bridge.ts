// Injected into preview pages by the per-worktree proxy.
// Reports navigation/errors/HMR to the shell; runs the element picker and
// file-highlight overlays; forwards Toyon keyboard chords.

// The proxy prepends the origins the shell can be served from. Outbound messages go only to those
// (postMessage drops a frame whose origin doesn't match, so posting once per candidate is safe);
// inbound commands are accepted only from the parent frame at one of them. Without the list
// (cloud with no known public host) both sides fall back to open.
import { chordOf, isBrowserSave, isTyping, matchChord, ZEN_CHORDS } from "@toyon/shared/chords";
import type { BridgeToShellMsg, ShellToBridgeMsg } from "@toyon/shared/protocol/bridge";
import { type Fiber, pickedAt, pickTarget, type Source, sourceOf } from "./fiber.ts";

type PickedTraits = Extract<BridgeToShellMsg, { type: "picked" }>["element"];

declare global {
  interface Window {
    __toyonShellOrigins?: string[];
    __toyonBridge?: boolean;
  }
}
// injected once per document: an htmx/Turbo fragment swap re-delivers the tag and would wrap
// history and double every listener
if (window.__toyonBridge) throw new Error("Toyon bridge already installed");
window.__toyonBridge = true;

const SHELL_ORIGINS: string[] = window.__toyonShellOrigins ?? [];
let shellOrigin: string | null = null;

const post = (msg: BridgeToShellMsg) => {
  try {
    const targets = shellOrigin ? [shellOrigin] : SHELL_ORIGINS.length ? SHELL_ORIGINS : ["*"];
    for (const t of targets) window.parent.postMessage({ __toyon: true, ...msg }, t);
  } catch {
    // not framed; nothing to do
  }
};

post({ type: "loaded", url: location.href, title: document.title });

// picker/highlight overlay colors follow the shell theme (sent on load and on theme change)
let accent = "#fa891e";
let accentFg = "#1d2021";

// vite announces applied hot updates on window — relay so the shell knows
// whether an agent's changes were HMR-covered or need a reload
window.addEventListener("vite:afterUpdate", () => post({ type: "hmr" }));

window.addEventListener("error", (e) => {
  post({ type: "page-error", message: String(e.message), source: e.filename, line: e.lineno });
});

window.addEventListener("unhandledrejection", (e) => {
  post({ type: "page-error", message: `unhandled rejection: ${String(e.reason)}` });
});

// hashchange as well as popstate: a hash router can navigate without the browser firing a popstate
const navigated = () => post({ type: "navigated", url: location.href, title: document.title });
const origPush = history.pushState.bind(history);
history.pushState = (...args) => {
  origPush(...args);
  placed();
  navigated();
};
const origReplace = history.replaceState.bind(history);
history.replaceState = (...args) => {
  origReplace(...args);
  navigated();
};
window.addEventListener("popstate", navigated);
window.addEventListener("hashchange", navigated);

// This frame's entries sit in the tab's joint history, so a back on the shell's tab can be spent
// on this frame while the shell's own screen stands still; a frame the shell has hidden looks like a
// swipe that did nothing. Each traversal is reported so the shell can answer it. The direction is
// the Navigation API's, which counts this frame's entries alone, and is unknown without it or to a
// page a traversal loaded fresh. Fragment navigations fire popstate too, and read as forward here.
const navApi = (window as { navigation?: { currentEntry: { index: number } | null } }).navigation;
let placedAt: number | null = null;
function placed() {
  placedAt = navApi?.currentEntry?.index ?? null;
}
placed();
window.addEventListener("popstate", () => {
  const was = placedAt;
  placed();
  const dir = was === null || placedAt === null || was === placedAt ? undefined : placedAt < was ? "back" : "forward";
  post({ type: "traversed", ...(dir ? { dir } : {}) });
});
const arrival = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
if (arrival?.type === "back_forward") post({ type: "traversed" });
window.addEventListener("pageshow", (e) => {
  if (e.persisted) post({ type: "traversed" });
});

// An app names its page after it navigates, a tick or a fetch later, so the title is watched rather
// than read once. Only a real change is posted: the head also changes when scripts and styles land.
let lastTitle = document.title;
if (document.head) {
  new MutationObserver(() => {
    if (document.title === lastTitle) return;
    lastTitle = document.title;
    post({ type: "title", title: lastTitle });
  }).observe(document.head, { childList: true, subtree: true, characterData: true });
}

// zen: the shell is out of the way and the page owns the keyboard, so the table stands down
let zen = false;

// forward Toyon chords to the shell even when the preview has focus (plain ⌘F stays the
// page's own find: it isn't in the table). Escape is forwarded too but not taken: the shell
// closes whatever it has open, and the page still gets it for its own dialogs.
// The release of the modifier a forwarded chord rode goes too: the worktree walk (⌥↑/↓) holds
// the rail open while that key is down, and the keyup lands in here, where the shell cannot see it.
let rode: string | null = null;
window.addEventListener(
  "keyup",
  (e) => {
    if (window.__toyonShell || e.key !== rode) return;
    rode = null;
    post({ type: "key", key: e.key, meta: false, up: true });
  },
  true,
);
window.addEventListener(
  "keydown",
  (e) => {
    // a shell framed as a preview keeps its own keyboard: forwarding from here would leave the
    // inner shell dead to every chord and act on keys meant for it
    if (window.__toyonShell) return;
    // Option on its own arms the shell's mark over this page for as long as it is down, and the
    // page keeps the key. `rode` sends its release after it.
    if (e.key === "Alt") {
      if (zen || e.repeat) return;
      rode = "Alt";
      post({ type: "key", key: "Alt", meta: false, alt: true });
      return;
    }
    // ⌘S is the browser's Save Page As for the shell around this frame. Only the default is
    // cancelled, so the key still reaches a page that binds it (an editor under test), in zen or out
    if (isBrowserSave(e)) e.preventDefault();
    // the page is a guest keyboard: an alias it may use itself (⌃R in a web terminal) stays its own
    const chord = matchChord(e, { guest: true });
    // a word jump in one of the page's own fields stays the page's
    if (chord && chordOf(chord.id).textKeeps && isTyping(e.target)) return;
    // in zen only the chord that leaves zen is ours (and ⌘W, which keeps the app's window): a flow
    // under test that uses Escape or ⌘E has to reach the page, and the shell has no visible chrome
    // for the rest to act on anyway
    if (zen) {
      if (!chord || !ZEN_CHORDS.has(chord.id)) return;
    } else if (e.key === "Escape") {
      post({ type: "key", key: "Escape", meta: false });
      return;
    } else if (!chord) return;
    e.preventDefault();
    e.stopPropagation();
    post({
      type: "key",
      key: e.key,
      code: e.code,
      meta: e.metaKey,
      ctrl: e.ctrlKey,
      shift: e.shiftKey,
      alt: e.altKey,
    });
    rode = e.altKey ? "Alt" : e.ctrlKey ? "Control" : e.metaKey ? "Meta" : null;
  },
  true,
);

// A page that takes the keyboard on its own (a field focused on load, an app reloading under a
// hand typing in the shell's terminal) takes it from the shell, whose window sees no event when
// focus enters a frame. Reported with whether a hand in here asked for it: activation is a click
// or a key in the page a moment ago, and a fresh load has none. A browser without the API is
// read as a hand, so the shell leaves the page alone. A nested shell reports too: its field
// focused on load is exactly the take the outer one answers.
const tookKeyboard = () => post({ type: "focus", gesture: navigator.userActivation?.isActive ?? true });
window.addEventListener("focusin", tookKeyboard, true);
window.addEventListener("focus", tookKeyboard);
// a page whose own script ran first (the tag lands at the end of a document with no head) may
// have taken it already
if (document.hasFocus() && document.activeElement && document.activeElement !== document.body) tookKeyboard();

// A file dropped on a page that doesn't take it navigates that frame to the file: drop a
// screenshot on the preview and the running app is gone. Swallow those and hand the files to the
// shell, which opens them as a drop on the centre. A page keeps its own drop zones: a handler that
// called preventDefault has claimed the drag, and this backs off.
const fileDrag = (e: DragEvent) => !e.defaultPrevented && !!e.dataTransfer?.types.includes("Files");
window.addEventListener("dragover", (e) => {
  if (!fileDrag(e)) return;
  e.preventDefault();
  // the shell takes the drop, and the cursor should say so before it: the shell's window sees no
  // dragover while the pointer is in here, so this is the only place that can
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  // each dragover is also what tells the shell where the drag is (it coalesces them; nothing re-renders)
  post({ type: "drag-files", over: true });
});
// The shell's window sees no dragleave for this frame either. A drag carried straight out of it
// to another app would leave the centre lit until the shell's idle backstop gave up on it, so the
// frame says when the pointer left; a leave between elements in here is followed by a dragover.
window.addEventListener("dragleave", (e) => {
  if (fileDrag(e)) post({ type: "drag-files", over: false });
});
window.addEventListener("drop", (e) => {
  if (!fileDrag(e)) return;
  e.preventDefault();
  post({ type: "drop-files", files: Array.from(e.dataTransfer?.files ?? []) });
});

// ---- React fiber source mapping (the rules are in fiber.ts) ----

function fiberOf(el: Element): Fiber | null {
  for (const k of Object.keys(el)) {
    if (k.startsWith("__reactFiber$")) return (el as unknown as Record<string, Fiber>)[k] ?? null;
  }
  return null;
}

// ---- overlay (picker highlight + file highlight) ----

let overlay: HTMLDivElement | null = null;
const CAN_POPOVER = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;
// A page's own menu or dialog sits in the browser's top layer, above any z-index, so a box drawn
// around one of its rows would be hidden under it. The overlay sits in the top layer too, and
// every paint starts from a cleared (hidden) overlay and shows it again, which puts it after a
// float the page opened since: the one shown last is on top.
function ensureOverlay(): HTMLDivElement {
  if (!overlay?.isConnected) {
    overlay = document.createElement("div");
    // the UA sheet gives a popover a border, padding, a centred fit-content box and a canvas
    // background: all of it off, so this is the bare viewport-sized layer it was as a plain div
    overlay.style.cssText =
      "position:fixed;inset:0;width:auto;height:auto;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;z-index:2147483647;";
    if (CAN_POPOVER) overlay.popover = "manual";
    document.documentElement.appendChild(overlay);
  }
  if (CAN_POPOVER && !overlay.matches(":popover-open")) overlay.showPopover();
  return overlay;
}

function clearOverlay() {
  if (!overlay) return;
  overlay.innerHTML = "";
  if (CAN_POPOVER && overlay.matches(":popover-open")) overlay.hidePopover();
}

const CHIP_H = 20;

/** The fill is what separates the two things a box can mean. An outline alone is the picker's
 * default, where a click attaches the element to the chat. A filled box means source: the picker
 * with the modifier held, and the change-hover highlight arriving from the other direction. */
function drawBox(rect: DOMRect, label?: HTMLElement, fill = true) {
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;outline:2px solid ${accent};outline-offset:-1px;${fill ? `background:${accent}14;` : ""}border-radius:2px;`;
  if (label) {
    // the chip sits above the box, but the box's viewport is an iframe: anything pinned near the top
    // edge would put the chip under the shell's chrome, so it drops below the box instead, and
    // inside it when the bottom is off-screen too
    const above = rect.top >= CHIP_H;
    const below = rect.bottom + CHIP_H <= window.innerHeight;
    label.style.top = above ? `${-CHIP_H}px` : below ? `${rect.height + 4}px` : "2px";
    if (!above && !below) label.style.left = "2px";
    box.appendChild(label);
  }
  ensureOverlay().appendChild(box);
  // the chip starts at the box's left edge, so a box near the right edge carries it off the page:
  // slide it back in, never past the left edge
  if (label) {
    const r = label.getBoundingClientRect();
    const over = r.right - (window.innerWidth - 2);
    if (over > 0) {
      const left = Number.parseFloat(label.style.left || "0");
      label.style.left = `${left - Math.min(over, Math.max(0, r.left - 2))}px`;
    }
  }
}

function chip(text: string, hint?: string): HTMLElement {
  const el = document.createElement("div");
  el.textContent = text;
  el.style.cssText = `position:absolute;left:0;background:${accent};color:${accentFg};font:11px -apple-system,sans-serif;padding:1px 6px;border-radius:3px;white-space:nowrap;`;
  if (hint) {
    const h = document.createElement("span");
    h.textContent = `  ${hint}`;
    h.style.opacity = "0.55";
    el.appendChild(h);
  }
  return el;
}

// ---- element picker ----

let picking = false;
// what the overlay is drawing, which is also what a click acts on: the box you saw is the thing
// you get
let shownEl: Element | null = null;
// the modifiers swap where a click sends the element: alt trades the verb the picker was armed with
// (the chat for ⌘E, a source file for ⌘I) for the other, and shift picks which of the two sources
// it is. Read off the mouse rather than the keyboard, because the chord that armed the picker may
// have left focus in the shell, where a keydown in here never arrives. Every mousemove carries both.
let alt = false;
let shift = false;
/** armed by ⌘I: the plain click opens the source, and alt is the way to the chat */
let inspect = false;

const at = (s: Source) => `${shortFile(s.file)}${s.line ? `:${s.line}` : ""}`;

function paintPick(el: Element) {
  shownEl = el;
  clearOverlay();
  const picked = pickedAt(fiberOf(el));
  const { src, comp, call } = picked;
  const target = pickTarget(picked, shift);
  // the other source is offered under shift, in both directions: it is the same key back
  const other = target === src ? call : src;
  const code = alt !== inspect;
  // an element with no fiber source still goes to its code: the shell searches the source for what
  // it shows, so the chip says it will look rather than naming a file
  const hints = (...h: Array<string | false | null>) => h.filter(Boolean).join("  ") || undefined;
  const label = code
    ? target
      ? chip(`open ${at(target)}`, hints(other && `⇧ ${at(other)}`, inspect && "⌥ chat"))
      : chip(`find ${named(el)}`, hints(inspect && "⌥ chat"))
    : chip(comp ? `<${comp} />${target ? ` · ${at(target)}` : ""}` : named(el), hints(!inspect && "⌥ code"));
  drawBox(el.getBoundingClientRect(), label, code);
}

/** the element as a selector reads: its tag with the id, or else the first class */
function named(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const first = el.classList[0];
  return (el.id ? `${tag}#${el.id}` : first ? `${tag}.${first}` : tag).slice(0, 48);
}

// attributes people type out literally, so they read the same on the page as in the source
const WRITTEN = new Set(["name", "placeholder", "aria-label", "title", "alt", "for", "href", "type", "role", "src"]);

/** what the element shows of itself, for the search that stands in for a fiber source */
function traitsOf(el: Element): PickedTraits {
  let text = "";
  for (const n of Array.from(el.childNodes)) if (n.nodeType === Node.TEXT_NODE) text += n.textContent ?? "";
  const attrs: Array<[string, string]> = [];
  for (const a of Array.from(el.attributes)) {
    if (attrs.length === 12) break;
    if (a.value && (WRITTEN.has(a.name) || a.name.startsWith("data-")))
      attrs.push([a.name.slice(0, 40), a.value.slice(0, 200)]);
  }
  return {
    tag: el.tagName.toLowerCase().slice(0, 40),
    id: el.id.slice(0, 200),
    classes: Array.from(el.classList)
      .slice(0, 16)
      .map((c) => c.slice(0, 120)),
    text: text.replace(/\s+/g, " ").trim().slice(0, 200),
    attrs,
  };
}

function onPickMove(e: MouseEvent) {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  if (!el) return;
  const changed = el !== shownEl || e.altKey !== alt || e.shiftKey !== shift;
  alt = e.altKey;
  shift = e.shiftKey;
  if (changed) paintPick(el);
}

/** an element as the shell is told of it: who rendered it and where, and what it shows */
function told(el: Element, { src, comp, call }: ReturnType<typeof pickedAt>) {
  return {
    component: comp,
    file: src?.file ?? null,
    line: src?.line ?? null,
    callFile: call?.file ?? null,
    callLine: call?.line ?? null,
    selector: cssPath(el),
    tag: el.tagName.toLowerCase(),
    classes: (el as HTMLElement).className?.toString?.().slice(0, 200) ?? "",
    text: el.textContent?.trim().slice(0, 120) ?? "",
    html: el.outerHTML.slice(0, 600),
    route: location.pathname + location.search,
    element: traitsOf(el),
  };
}

function onPickClick(e: MouseEvent) {
  e.preventDefault();
  e.stopPropagation();
  const el = shownEl ?? document.elementFromPoint(e.clientX, e.clientY);
  const picked = pickedAt(el ? fiberOf(el) : null);
  shift = e.shiftKey;
  const target = pickTarget(picked, shift);
  // a click ends the mode either way: an armed crosshair left over the page after the file opened
  // turns the next click on the app into another open. With no fiber source the code verb still
  // stands, and the shell searches the source for the traits sent below.
  const code = e.altKey !== inspect;
  stopPicking();
  if (!el) return;
  post({
    type: "picked",
    verb: code ? "code" : "chat",
    // resolved here rather than in the shell: the fallback is the picker's rule, and the shell
    // should be able to trust that the site it is told about is one the message carries
    site: target && target === picked.call ? "call" : "source",
    ...told(el, picked),
  });
}

/** What a mark took in: the outermost elements lying whole inside its box, four at most, since a
 * mark around a page is not a list of everything on it. A mark that holds none was drawn inside
 * one element or over a gap, and names what is under its middle. */
function markedIn(x: number, y: number, w: number, h: number): Element[] {
  const out: Element[] = [];
  const walk = (el: Element) => {
    for (const c of Array.from(el.children)) {
      const r = c.getBoundingClientRect();
      if (r.width && r.height && r.left >= x && r.top >= y && r.right <= x + w && r.bottom <= y + h) out.push(c);
      else walk(c);
    }
  };
  walk(document.body);
  const mid = out.length ? null : document.elementFromPoint(x + w / 2, y + h / 2);
  return mid ? [mid] : out.slice(0, 4);
}

function onPickKey(e: KeyboardEvent) {
  if (e.key === "Escape" && e.type === "keydown") {
    e.preventDefault();
    e.stopPropagation();
    stopPicking();
    post({ type: "pick-cancel" });
    return;
  }
  // the pointer is often still, resting on the element being decided about
  if ((e.key === "Alt" || e.key === "Shift") && (alt !== e.altKey || shift !== e.shiftKey)) {
    alt = e.altKey;
    shift = e.shiftKey;
    if (shownEl) paintPick(shownEl);
  }
}

function startPicking(code: boolean) {
  inspect = code;
  // already armed: ⌘E and ⌘I trade the verb in place, and the box under the pointer says so
  if (picking) {
    if (shownEl) paintPick(shownEl);
    return;
  }
  picking = true;
  shownEl = null;
  alt = false;
  shift = false;
  document.addEventListener("mousemove", onPickMove, true);
  document.addEventListener("click", onPickClick, true);
  document.addEventListener("keydown", onPickKey, true);
  document.addEventListener("keyup", onPickKey, true);
  document.documentElement.style.cursor = "crosshair";
}

function stopPicking() {
  picking = false;
  inspect = false;
  shownEl = null;
  alt = false;
  shift = false;
  clearOverlay();
  document.removeEventListener("mousemove", onPickMove, true);
  document.removeEventListener("click", onPickClick, true);
  document.removeEventListener("keydown", onPickKey, true);
  document.removeEventListener("keyup", onPickKey, true);
  document.documentElement.style.cursor = "";
}

// stable-enough CSS path for re-highlighting the picked element later
function cssPath(el: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  for (let depth = 0; cur && cur !== document.documentElement && depth < 6; depth++) {
    if (cur.id) {
      parts.unshift(`#${CSS.escape(cur.id)}`);
      break;
    }
    const parent: Element | null = cur.parentElement;
    const idx = parent ? Array.from(parent.children).indexOf(cur) + 1 : 1;
    parts.unshift(`${cur.tagName.toLowerCase()}:nth-child(${idx})`);
    cur = parent;
  }
  return parts.join(" > ");
}

function shortFile(f: string): string {
  const i = f.lastIndexOf("/src/");
  return i >= 0 ? f.slice(i + 1) : f.split("/").slice(-2).join("/");
}

// ---- file/line highlight (hover a change -> outline what it renders) ----

function fileMatches(srcFile: string, path: string): boolean {
  return srcFile.endsWith(path) || path.endsWith(shortFile(srcFile));
}

/** ranges = changed line spans (post-offset numbering); null/empty = whole file.
 * A single one-line range means "the element this line belongs to": exact match,
 * else the nearest element opening above (attribute/handler lines). Multi-line
 * ranges use an ~8-line span intersect (fiber lines mark opening tags only). */
function matchElements(path: string, ranges: Array<[number, number]> | null) {
  const fromFile: Array<{ el: Element; line: number }> = [];
  let withSource = 0;
  for (const el of Array.from(document.querySelectorAll("*"))) {
    const src = sourceOf(fiberOf(el));
    if (src) withSource++;
    if (!src || !fileMatches(src.file, path)) continue;
    fromFile.push({ el, line: src.line ?? -1 });
  }
  if (!ranges || ranges.length === 0) return { matched: fromFile, fromFile, withSource };

  const precise = ranges.length === 1 && ranges[0]![0] === ranges[0]![1];
  if (precise) {
    const target = ranges[0]![0];
    const exact = fromFile.filter((c) => c.line === target);
    if (exact.length > 0) return { matched: exact, fromFile, withSource };
    // nearest element opening above the hovered line
    const above = fromFile.filter((c) => c.line > 0 && c.line < target);
    above.sort((x, y) => y.line - x.line);
    return { matched: above.slice(0, 1), fromFile, withSource };
  }

  const matched = fromFile.filter((c) => ranges.some(([a, b]) => c.line >= a - 8 && c.line <= b + 1));
  return { matched, fromFile, withSource };
}

function highlightFile(path: string, ranges: Array<[number, number]> | null) {
  clearOverlay();
  const { matched, fromFile, withSource } = matchElements(path, ranges);
  let count = 0;
  for (const { el } of matched) {
    if (count >= 40) break;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      drawBox(rect);
      count++;
    }
  }
  if (count === 0) {
    // nothing lit up — tell the shell why so misses are diagnosable
    post({ type: "highlight-miss", path, fileMatched: fromFile.length, withSource, ranges });
  }
}

// ---- the finger, for the phone's swipe between its screens ----

// The shell on a phone slides between its screens under a finger, and a finger on this frame is
// never seen by the shell. Asked for (`touches`), the frame reports a one-finger drag the page
// leaves alone: one that starts on nothing that scrolls sideways and nothing that claims the
// sideways gesture through touch-action, and that no handler of the page cancels. A sideways
// gesture of the page's own does one of those, or the browser's own pan would take it from the
// page. A shell framed as a preview is the app being looked at and reports like any other; it
// slides no screens of its own while framed, so the touch-action its screens name for that
// swipe is not read as a claim, where a box of its own that scrolls sideways, and a row's slide
// cancelling the move, still are.
let touches = false;
let tracking = false;
const claims = (on: Element | null): boolean => {
  for (let el = on; el && el !== document.documentElement; el = el.parentElement) {
    const cs = getComputedStyle(el);
    const ox = cs.overflowX;
    if ((ox === "auto" || ox === "scroll") && el.scrollWidth > el.clientWidth + 1) return true;
    if (window.__toyonShell) continue;
    const ta = cs.touchAction;
    if (ta !== "auto" && ta !== "manipulation" && !ta.includes("pan-x")) return true;
  }
  return false;
};
const touchAt = (e: TouchEvent, phase: "start" | "move" | "end" | "cancel") => {
  const t = e.touches[0] ?? e.changedTouches[0];
  if (t) post({ type: "touch", phase, x: t.clientX, y: t.clientY });
};
window.addEventListener(
  "touchstart",
  (e) => {
    tracking = false;
    if (!touches || e.touches.length !== 1) return;
    const on = e.target instanceof Element ? e.target : null;
    if (on?.closest("input, textarea, [contenteditable]") || claims(on)) return;
    tracking = true;
    touchAt(e, "start");
  },
  { capture: true, passive: true },
);
// read once every listener of the page has had the event, since one of them cancelling it is the
// page taking the gesture; the rest of the drag is reported on the same delay so the order holds
const touchLater = (e: TouchEvent, phase: "move" | "end" | "cancel") => {
  if (!tracking) return;
  setTimeout(() => {
    if (!tracking) return;
    const taken = phase === "move" && (e.defaultPrevented || e.touches.length !== 1);
    if (phase !== "move" || taken) tracking = false;
    touchAt(e, taken ? "cancel" : phase);
  }, 0);
};
window.addEventListener("touchmove", (e) => touchLater(e, "move"), { passive: true });
window.addEventListener("touchend", (e) => touchLater(e, "end"), true);
window.addEventListener("touchcancel", (e) => touchLater(e, "cancel"), true);

// ---- commands from the shell ----

window.addEventListener("message", (e) => {
  if (e.source !== window.parent) return;
  if (SHELL_ORIGINS.length && !SHELL_ORIGINS.includes(e.origin)) return;
  const raw = e.data as { __toyon?: boolean } | null;
  if (!raw?.__toyon) return;
  shellOrigin = e.origin;
  const d = raw as unknown as ShellToBridgeMsg;
  switch (d.type) {
    case "reload":
      location.reload();
      break;
    case "navigate":
      // full navigation: always correct regardless of the app's router (or lack of one).
      // Same-origin paths only: never a scheme, so a bad frame can't send the page elsewhere
      if (/^[/?#]/.test(d.path)) location.assign(d.path);
      break;
    case "back":
    case "forward": {
      // history.back() walks the tab's joint session history, so a frame with nothing of its own
      // behind it would step the shell's tab out of the shell. The Navigation API counts this
      // frame's entries alone, so where it exists the step is only taken when the frame has one;
      // a browser without it takes the step as before.
      const nav = (window as { navigation?: { canGoBack: boolean; canGoForward: boolean } }).navigation;
      const can = d.type === "back" ? nav?.canGoBack : nav?.canGoForward;
      if (can === false) break;
      if (d.type === "back") history.back();
      else history.forward();
      break;
    }
    case "touches":
      touches = d.on;
      break;
    case "links": {
      // the pages an app with no route table offers from here: same-origin links a click would follow
      const seen = new Set<string>();
      const links: Array<{ path: string; text: string }> = [];
      for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
        if (a.origin !== location.origin || a.target === "_blank" || a.hasAttribute("download")) continue;
        const path = a.pathname + (a.hash.startsWith("#/") ? a.hash : "");
        if (path.startsWith("/__toyon") || seen.has(path)) continue;
        seen.add(path);
        const text = (a.textContent || a.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
        links.push({ path, text: text.slice(0, 80) });
        if (links.length >= 200) break;
      }
      post({ type: "links", links });
      break;
    }
    case "pick-start":
      startPicking(d.verb === "code");
      break;
    case "pick-mods":
      if (picking && (alt !== d.alt || shift !== d.shift)) {
        alt = d.alt;
        shift = d.shift;
        if (shownEl) paintPick(shownEl);
      }
      break;
    case "pick-cancel":
      stopPicking();
      break;
    case "shot":
    case "press": {
      // The renderer is a bundle of its own (shot.ts), fetched the first time it is asked for.
      // One that never arrives is not reported: the shell stops waiting on its own, and the
      // words for it would cost this bundle more than the case is worth.
      const draw = () => window.__toyonShot?.(d, post);
      if (window.__toyonShot) draw();
      else {
        const s = document.createElement("script");
        s.src = "/__toyon/shot.js";
        s.onload = draw;
        document.head.append(s);
      }
      break;
    }
    case "mark":
      post({
        type: "marked",
        id: d.id,
        elements: markedIn(...d.box).map((el) => told(el, pickedAt(fiberOf(el)))),
      });
      break;
    case "highlight-file":
      highlightFile(d.path, d.ranges ?? null);
      break;
    case "highlight-computed": {
      clearOverlay();
      // An inherited property is on every element whether or not it puts anything on screen: the
      // root font matches a wrapper div as readily as the label inside it. Inherited only counts
      // where text is actually painted, which is an element with a text node of its own rather
      // than a descendant with one. Background and border do not inherit, so they count wherever
      // they land.
      const inherits = /^(color|font|line-height|letter-|text-|word-)/;
      const paints = (el: Element) => {
        // a form control draws its value and its placeholder with no child node to find, so the
        // composer's "no worktree selected" is text on screen and a text-node test says otherwise
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
        for (let n = el.firstChild; n; n = n.nextSibling) {
          if (n.nodeType === 3 && n.textContent && n.textContent.trim()) return true;
        }
        return false;
      };
      // one getComputedStyle per element, and the properties come off the same resolved object, so
      // the cost is the resolve and not the count of them. Measured at 11ms for ten thousand
      // elements, which is why this runs on hover with no debounce.
      const els = document.querySelectorAll("*");
      let first = true;
      for (let i = 0; i < els.length; i++) {
        const cs = getComputedStyle(els[i]!);
        const ok = ([prop, v]: [string, string]) =>
          cs.getPropertyValue(prop) === v && (!inherits.test(prop) || paints(els[i]!));
        const hit = d.match === "any" ? d.props.some(ok) : d.props.every(ok);
        // only the first carries the label, for the same reason highlight-selector does it
        if (hit) {
          drawBox(els[i]!.getBoundingClientRect(), first && d.label ? chip(d.label) : undefined);
          first = false;
        }
      }
      break;
    }
    case "highlight-selector": {
      clearOverlay();
      try {
        // every match, not the first: the design pane asks "where is this class" about a class used
        // thirty times, and one box out of thirty answers a question nobody asked. Only the first
        // carries the label, or a dense page turns into a wall of tags.
        const all = document.querySelectorAll(d.selector);
        for (let i = 0; i < all.length; i++) {
          drawBox(all[i]!.getBoundingClientRect(), i === 0 && d.label ? chip(d.label) : undefined);
        }
      } catch {
        // an invalid selector is the caller's bug, and throwing here would kill the message pump
      }
      break;
    }
    case "highlight-clear":
      clearOverlay();
      break;
    case "zen":
      zen = d.on;
      break;
    case "theme":
      // interpolated into cssText: hex colors only
      if (/^#[0-9a-f]{3,8}$/i.test(d.accent)) accent = d.accent;
      if (/^#[0-9a-f]{3,8}$/i.test(d.accentFg)) accentFg = d.accentFg;
      break;
  }
});
