import {
  type EffectCallback,
  type RefCallback,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** Focus on mount — a chord may arrive while the preview iframe or Monaco holds focus, and
 * autoFocus alone loses that race, so take it explicitly on the next frame too. `select` also
 * selects an input's text, and only when focus is actually taken: selecting again on the next
 * frame would swallow a keystroke typed in between. `when` false takes nothing: on a touch screen
 * focusing a field raises the keyboard over half the window, and a list opened to be tapped
 * through should not open under one; a tap on the field asks for it. */
export function useFocusOnMount<T extends HTMLElement>(select = false, when = true): RefObject<T> {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!when) return;
    const take = () => {
      const el = ref.current;
      if (!el || document.activeElement === el) return;
      el.focus();
      if (select && el instanceof HTMLInputElement) el.select();
    };
    take();
    const f = requestAnimationFrame(take);
    return () => cancelAnimationFrame(f);
  }, [select, when]);
  return ref;
}

/** useState backed by localStorage (per browser); `parse` validates/clamps what was stored. The
 * value is held with its key, so a key that changes (a setting kept per repo, when the composer's
 * repo does) reads its own entry instead of keeping the last key's value. */
export function usePersisted<T>(
  key: string,
  fallback: T,
  parse: (raw: string | null) => T | undefined,
  /** where the value lives: the window's localStorage, or one machine's slice of it */
  store: { get(key: string): string | null; set(key: string, value: string): void } = WINDOW_STORAGE,
) {
  const read = (): T => {
    try {
      return parse(store.get(key)) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const [held, setHeld] = useState(() => ({ key, value: read() }));
  // state adjusted during render, React's pattern for state that follows a prop: the next render
  // holds the new key's entry, and this one reads it directly
  if (held.key !== key) setHeld({ key, value: read() });
  const value = held.key === key ? held.value : read();
  const set = (v: T) => {
    setHeld({ key, value: v });
    try {
      store.set(key, typeof v === "boolean" ? (v ? "1" : "0") : String(v));
    } catch {}
  };
  return [value, set] as const;
}

/** the window's own storage, for what is about this window and not one machine */
const WINDOW_STORAGE = {
  get: (key: string) => localStorage.getItem(key),
  set: (key: string, value: string) => localStorage.setItem(key, value),
};

/** whether the element is at least `min` wide, read again as it is resized. Measured before the
 * first paint, so a layout that needs the room is never drawn for a frame in a box without it. */
export function useAtLeast(ref: RefObject<HTMLElement | null>, min: number): boolean {
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setWide(el.clientWidth >= min);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, min]);
  return wide;
}

/** Pointer-drag resize: returns an onPointerDown for the handle. `measure` maps the pointer (and
 * the handle, for a size taken from where its own box sits) to a size; body gets `.resizing` and
 * the handle `.active` while dragging. */
export function useDragResize(
  measure: (e: PointerEvent, handle: HTMLElement) => number | null,
  onSize: (n: number) => void,
) {
  return (e: React.PointerEvent) => {
    e.preventDefault();
    document.body.classList.add("resizing");
    const handle = e.currentTarget as HTMLElement;
    handle.classList.add("active");
    const move = (ev: PointerEvent) => {
      const n = measure(ev, handle);
      if (n !== null) onSize(n);
    };
    const up = () => {
      document.body.classList.remove("resizing");
      handle.classList.remove("active");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
}

/** True only once `on` has held for `ms`, false the instant it drops. For states worth showing
 * when they persist and not worth a flash when they don't: the socket is down on first paint and
 * for a blink on every reconnect, and painting that immediately reads as the app still loading. */
export function useSettled(on: boolean, ms: number): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!on) {
      setSettled(false);
      return;
    }
    const t = setTimeout(() => setSettled(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return settled;
}

/** The last value that has held for `ms`; a new one takes over only once it has stayed that long,
 * and until then the one before it stands. For a line naming the stage of something that runs in
 * stages, most of them over before a name could be read: naming each as it starts flashes words
 * through the line, and holding a stage until its successor has proved slow keeps every word shown
 * one that was true for long enough to read. `undefined` takes over at once: nothing is not a name,
 * and the next run starts from nothing rather than from the last run's tail. */
export function useHeld<T>(value: T | undefined, ms: number): T | undefined {
  const [held, setHeld] = useState<T | undefined>(undefined);
  useEffect(() => {
    if (value === undefined) {
      setHeld(undefined);
      return;
    }
    const t = setTimeout(() => setHeld(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return held;
}

/** True once the faces the stylesheet asks for are in. An editor that holds its family as a string
 * (Monaco, xterm) measures its glyphs when it is built, and built while the shell's own mono face
 * is still in flight it measures the fallback the swap showed; it measures again when this flips. */
export function useFontsReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    document.fonts?.ready.then(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

/** how long a landing step runs before a shining line names it: a git call that is over inside
 * this is not a wait, and a name for it would be gone before it was read. One number for the
 * composer's line and the commit box's, so the two say the same step at the same moment. */
export const STEP_HOLD_MS = 1_500;

/** Whole seconds since `since` (a Date.now() stamp), ticking once a second while there is one; 0
 * while there is none. The stamp is the caller's and not this hook's, and it belongs in the store
 * against the thing it measures: a count that started when the component first saw it would start
 * over whenever the component is rebuilt, which the log and its rows are on every switch of
 * worktree. Nothing on the wire says when a call began, so a stamp taken when this tab heard of
 * it is the same undercount after a reload as for a call that began before the tab was open. */
export function useSecondsSince(since: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  const on = since !== undefined;
  useEffect(() => {
    if (!on) return;
    // the last tick may be from an earlier count, so the first reading is taken fresh
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return on ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
}

/** window.innerWidth, live */
export function useWindowWidth(): number {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return w;
}

/** Whether a media query holds, live: for a layout script has to follow, since a stylesheet's
 * own @media can restyle an element and cannot move one */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setOn(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return on;
}

/** Scroll a row's output into view once it opens. A row grows wherever the layout has room: up
 * while the transcript is short enough to sit on the composer, down once it scrolls. Either way the
 * output can land below the pane, so after the open commits the scroller moves down far enough to
 * show it, and no further than the header reaching the top: the header is the one thing that must
 * stay on the page. Call `reveal(row)` in the handler, before the state change, with the element
 * that grows: it is measured after the open commits, so its rect is the header and the output. */
export function useReveal(scroller: string) {
  const armed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = armed.current;
    if (!el) return;
    armed.current = null;
    const box = el.closest<HTMLElement>(scroller);
    if (!box) return;
    const b = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    // the scroller's own foot is spoken for (a box standing sticky at its end), as --scroll-foot
    const foot = parseFloat(getComputedStyle(box).getPropertyValue("--scroll-foot")) || 0;
    const below = r.bottom - (b.bottom - foot);
    if (below <= 0) return;
    const pad = parseFloat(getComputedStyle(box).paddingTop) || 0;
    box.scrollTop += Math.min(below, Math.max(0, r.top - b.top - pad));
  });
  return (el: HTMLElement | null) => {
    armed.current = el;
  };
}

/** how close to the end still counts as reading the end, so a pixel of rounding does not let go */
export const TAIL_SLACK = 40;

/** how long after the last scroll event the scroller still counts as moving: long enough that a
 * pause between two turns of the wheel does not blink a control that follows the motion, short
 * enough that it is gone before the reader has settled into reading */
const SCROLL_REST = 1200;

/** how long after the reader's last push a scroll event is still theirs: a wheel tick or a key
 * press scrolls in the frame after it, a smooth scroll a frame or two later, and a trackpad glide
 * keeps sending wheel events for as long as it lasts */
const HAND_MS = 150;

/** the keys the browser scrolls a box with, when nothing in it takes them first */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** A scroller that tails what it holds, the way a terminal does: the end stays in view while the
 * reader is at the end, and the moment they scroll up it stops following. Growth is watched in
 * the layout (the box, every child, and children as they come and go), not in state: a pin keyed
 * on data has to name every source of growth and misses the next.
 * Whether the reader has left the end is read from the element only while the reader is the one
 * moving it: a wheel, a finger, a scroll key, or a pointer held down on the box (a scrollbar drag,
 * a selection pulled past the edge) just before the scroll event. The scroller moves for other
 * reasons too, and none of them is the reader leaving: the box under it growing clamps it up, a row
 * taken out brings the end up to meet it, the browser's scroll anchoring holds the text above still
 * while the end moves, and the pin's own move arrives as an event a frame late with whatever landed
 * in between. Read from position alone, each of those measured as a reader scrolling up and needed
 * a rule of its own to tell apart. Here a scroll event with no hand behind it changes nothing while
 * pinned, and the next observer tick sets the end again. A scroll that neither the pin nor the
 * reader made (a jump to a marked row, a match brought into view) is reported by its maker through
 * `read`, which takes the position as it stands.
 * Off the end, position alone decides the way back: the reader reaching the end pins again, and
 * so does the end coming into view by itself, since either way it is in view.
 * While pinned the scroller takes no scroll anchoring: the end is the pin's to keep, and the
 * browser's own adjustment is a move the pin did not make.
 * `offEnd` and `offStart` say the reader is away from either end now, by the same slack, for a
 * control at each end that offers the rest of the way; `away` says `news` changed while they were
 * off the end, and it is a value and not the layout because a row the reader opened themselves
 * grows the same way a message arriving does. `moving` is the way the reader is pushing the
 * scroller, by wheel or finger, and null once they have rested: a control that follows the motion,
 * the way a phone's address bar does, shows for the direction they are already going and hides
 * when they settle to read. A scroll the layout or a jump caused is not motion; a scrollbar drag is
 * missed, and a person dragging the bar has the whole log under their hand already. The element
 * is read when the effect mounts, so it must be rendered from the first paint. */
export function useTail(
  ref: RefObject<HTMLElement | null>,
  news?: unknown,
): {
  offEnd: boolean;
  offStart: boolean;
  away: boolean;
  moving: "up" | "down" | null;
  pinned: () => boolean;
  jump: () => void;
  start: () => void;
  read: () => void;
} {
  const pinned = useRef(true);
  // when the reader last pushed the scroller, by wheel, finger or key
  const hand = useRef(Number.NEGATIVE_INFINITY);
  // and whether a pointer is down on it, which scrolls for as long as it is held
  const pressed = useRef(false);
  const [offEnd, setOffEnd] = useState(false);
  const [offStart, setOffStart] = useState(false);
  const [away, setAway] = useState(false);
  const [moving, setMoving] = useState<"up" | "down" | null>(null);
  const hold = useCallback(
    (at: boolean) => {
      pinned.current = at;
      if (ref.current) ref.current.style.overflowAnchor = at ? "none" : "";
    },
    [ref],
  );
  const lastTouch = useRef<number | null>(null);
  const rest = useRef<ReturnType<typeof setTimeout> | null>(null);
  useOnChange([news], () => {
    if (!pinned.current) setAway(true);
  });
  // one function for the life of the hook, so an effect keyed on it runs once
  const isPinned = useCallback(() => pinned.current, []);
  const read = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    hold(el.scrollHeight - el.scrollTop - el.clientHeight < TAIL_SLACK);
    setOffEnd(!pinned.current);
    setOffStart(el.scrollTop >= TAIL_SLACK);
    if (pinned.current) setAway(false);
  }, [ref, hold]);
  // Direction is read from the hand, not the scroll position: a row opening or closing moves the
  // log too (the browser anchors the position above it, a reveal scrolls its output into view,
  // the pin keeps the end in view as a reply streams), and none of that is the reader going
  // anywhere. A wheel's sign is the direction, and so is a finger's, inverted; a trackpad's
  // momentum keeps sending wheel events, so the caret rides the glide out.
  const push = useCallback((dy: number) => {
    // a finger dragging the screen sideways (useSwipe) still reaches the log's touch listeners,
    // and its few px of vertical jitter would show the jump while the reader is away from the end
    if (Math.abs(dy) < 4) return;
    setMoving(dy < 0 ? "up" : "down");
    if (rest.current) clearTimeout(rest.current);
    rest.current = setTimeout(() => setMoving(null), SCROLL_REST);
  }, []);
  // Both ends are reached in one step, the way End and Home reach them: across a long log a smooth
  // scroll takes a second of unreadable text going by, and the pin, which sets the end on every
  // resize, fights an animation still on its way there while a reply streams.
  const jump = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    hold(true);
    setOffEnd(false);
    setAway(false);
  }, [ref, hold]);
  // the reader's own press, so the scroll it makes is read as theirs; the scroll event keeps the
  // rest current, so this only moves
  const start = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    hand.current = performance.now();
    el.scrollTop = 0;
  }, [ref]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    hold(pinned.current);
    const byHand = () => pressed.current || performance.now() - hand.current < HAND_MS;
    const onScroll = () => {
      if (pinned.current && !byHand()) setOffStart(el.scrollTop >= TAIL_SLACK);
      else read();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const touch = () => {
      hand.current = performance.now();
    };
    const onWheel = (e: WheelEvent) => {
      touch();
      push(e.deltaY);
    };
    const onTouchStart = (e: TouchEvent) => {
      touch();
      lastTouch.current = e.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (e: TouchEvent) => {
      touch();
      const y = e.touches[0]?.clientY;
      if (y === undefined || lastTouch.current === null) return;
      push(lastTouch.current - y);
      lastTouch.current = y;
    };
    const onPointerDown = () => {
      pressed.current = true;
    };
    const onPointerUp = () => {
      pressed.current = false;
    };
    // a key the browser scrolls with, from focus inside the box or from none at all (the body),
    // which it takes to the box last pressed. Heard on the document, after a row's own handler has
    // had its say: a key one took scrolls nothing, and marking the hand for it costs nothing.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!SCROLL_KEYS.has(e.key)) return;
      const t = e.target;
      if (t === document.body || (t instanceof Node && el.contains(t))) touch();
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", onPointerUp, { passive: true });
    document.addEventListener("keydown", onKeyDown);
    const pin = () => {
      el.scrollTop = el.scrollHeight;
    };
    const ro = new ResizeObserver(() => {
      if (pinned.current) pin();
    });
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    // a row taken out moves the scroller with no resize to observe: the end came up to meet it
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) if (n instanceof Element) ro.observe(n);
        for (const n of r.removedNodes) if (n instanceof Element) ro.unobserve(n);
      }
      if (pinned.current) pin();
    });
    mo.observe(el, { childList: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      document.removeEventListener("keydown", onKeyDown);
      mo.disconnect();
      ro.disconnect();
      if (rest.current) clearTimeout(rest.current);
    };
  }, [ref, read, push, hold]);
  return { offEnd, offStart, away, moving, pinned: isPinned, jump, start, read };
}

/** where a selection end sits inside `el`, as a count of the text before it */
function textOffsetIn(el: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** the text node and offset `at` characters into `el`, clamped to its end */
function textPointIn(el: HTMLElement, at: number): [Node, number] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let last: Text | null = null;
  for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
    if (seen + t.data.length >= at) return [t, at - seen];
    seen += t.data.length;
    last = t;
  }
  return last ? [last, last.data.length] : [el, 0];
}

/** Keep `el.innerHTML` at `html`, carrying the selection across each swap. Replacing the markup
 * drops every node under `el`, and a selection end that sat in one collapses to a point before
 * them, so a drag through a message still streaming restarted from its first character with every
 * markdown tick, and a selection made in it vanished on the next. The ends inside `el` are held
 * as counts of the text before them and put back on the new nodes: a stream appends, so the text
 * before a point is the same text after the swap. React's own `dangerouslySetInnerHTML` gives no
 * turn between the old nodes going and the new ones landing, so the swap is done here. */
export function useLiveHtml(ref: RefObject<HTMLElement | null>, html: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sel = window.getSelection();
    const inside = (n: Node | null): n is Node => !!n && el.contains(n);
    const anchor =
      sel && sel.rangeCount > 0 && inside(sel.anchorNode) ? textOffsetIn(el, sel.anchorNode, sel.anchorOffset) : null;
    const focus =
      sel && sel.rangeCount > 0 && inside(sel.focusNode) ? textOffsetIn(el, sel.focusNode, sel.focusOffset) : null;
    const held =
      sel && (anchor !== null || focus !== null)
        ? ([sel.anchorNode, sel.anchorOffset, sel.focusNode, sel.focusOffset] as const)
        : null;
    el.innerHTML = html;
    if (!sel || !held) return;
    const [a, ao] = anchor === null ? [held[0], held[1]] : textPointIn(el, anchor);
    const [f, fo] = focus === null ? [held[2], held[3]] : textPointIn(el, focus);
    if (a && f) sel.setBaseAndExtent(a, ao, f, fo);
  }, [ref, html]);
}

/** how long a copy control reads as done before it offers the copy again */
export const COPIED_MS = 1500;

/** Run `fn` when `deps` change (and once on mount), reading whatever is current at that moment.
 * An effect keyed on the signal it answers, which the exhaustive-dependencies rule cannot express:
 * listing everything the body reads would run it on updates it does not answer to. The commit box
 * clears its draft when the worktree changes, not when that worktree's status ticks; the picker
 * reports its active row when the row's key changes, not when the parent rebuilds the results
 * array. The one exemption from that rule lives here, so a call site says `useOnChange([wt.id],
 * …)` and the rule holds everywhere else. `fn` may return a cleanup, as an effect's may. */
export function useOnChange(deps: readonly unknown[], fn: EffectCallback) {
  const latest = useRef(fn);
  latest.current = fn;
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on `deps` by design, see above
  useEffect(() => latest.current(), deps);
}

/** An element's left and right edges in the window, live: re-read when the element's size changes
 * and when the window's does, which between them cover a flex row's own moves. Rounded, and stored
 * only when they differ, so a resize that leaves them be re-renders nothing. The element comes in
 * as a value rather than a ref: a ref to a sibling's element is still empty while this component's
 * own layout effect runs, so it could not be observed from here. */
export function useEdgesOf(el: HTMLElement | null): { left: number; right: number } {
  const [edges, setEdges] = useState({ left: 0, right: 0 });
  useLayoutEffect(() => {
    if (!el) return;
    const read = () => {
      const b = el.getBoundingClientRect();
      let { left, right } = b;
      // inside a box usePinToView has drawn smaller and moved: the edges as laid out, not as drawn
      const pin = el.closest<HTMLElement>("[data-pinned]");
      if (pin) {
        const p = pin.getBoundingClientRect();
        const k = pin.offsetWidth / p.width;
        left = pin.offsetLeft + (left - p.left) * k;
        right = pin.offsetLeft + (right - p.left) * k;
      }
      const next = { left: Math.round(left), right: Math.round(right) };
      setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    window.addEventListener("resize", read);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", read);
    };
  }, [el]);
  return edges;
}

/** useEdgesOf for an element this component renders: put the callback on it as its `ref` */
export function useEdges<T extends HTMLElement>(): [RefCallback<T>, { left: number; right: number }] {
  const [el, setEl] = useState<T | null>(null);
  return [setEl, useEdgesOf(el)];
}

/** A trackpad pinch reaches the page as a wheel event with ctrl held, and the window only zooms
 * when nothing cancels it. A widget that scrolls itself in script (the editor, the terminal) takes
 * every wheel event and cancels it, pinch included, so the pinch is stopped on its way down to the
 * widget. For `onWheelCapture` on the box the widget mounts in. */
export function passPinch(e: { ctrlKey: boolean; stopPropagation: () => void }): void {
  if (e.ctrlKey) e.stopPropagation();
}

/** Whether the window is at rest: not pinch-zoomed. A hair over 1 is rounding at the end of a
 * pinch back out, not a zoom. */
const atRest = (scale: number): boolean => scale < 1.01;

/** Whether a wheel event a widget let through is one the box around it keeps. A widget that
 * scrolls itself in script leaves a wheel event it has no room for to the window, so a pinch-zoomed
 * window pans. At rest the window has nowhere to scroll, and a sideways event reaching it is the
 * browser's swipe back: a gesture that starts at the end of a long line is a read of it and not a
 * wish to leave the page. So at rest the box keeps every event the widget left, as the widget
 * itself would by default. A pinch is a wheel with ctrl held and is nobody's to cancel. */
export function keepsWheel(e: { ctrlKey: boolean; defaultPrevented: boolean }, scale: number): boolean {
  if (e.defaultPrevented || e.ctrlKey) return false;
  return atRest(scale);
}

/** Whether the viewport is told to hold a sideways overscroll (`data-wheel-kept` on the root,
 * base.css): while the pointer is over the box and the window is at rest. Zoomed, the sideways
 * scroll is the window's pan and stays its own. */
export function holdsSwipe(over: boolean, scale: number): boolean {
  return over && atRest(scale);
}

/** Keeps a box's sideways scroll from becoming the browser's swipe back, by both of the things a
 * browser reads. One is the wheel events: the ones `keepsWheel` names are cancelled on the element,
 * by a listener of its own rather than a React handler (React registers wheel as passive, and a
 * passive listener cannot cancel), in the bubble phase so the widget inside has already taken what
 * it could. The other is the viewport's own word: Chromium on a Mac starts the swipe only when the
 * viewport lets a sideways overscroll through, so the root is marked while the pointer is over the
 * box, and the mark holds whichever event of a gesture got past the first. A wheel over the box
 * marks it too: a box drawn under a pointer that has not moved gets no enter. */
export function useKeepWheel(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const view = window.visualViewport;
    let over = false;
    const mark = () => {
      if (holdsSwipe(over, view?.scale ?? 1)) root.dataset.wheelKept = "";
      else delete root.dataset.wheelKept;
    };
    const enter = () => {
      if (over) return;
      over = true;
      mark();
    };
    const leave = () => {
      over = false;
      mark();
    };
    const onWheel = (e: WheelEvent) => {
      if (keepsWheel(e, view?.scale ?? 1)) e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    // in the capture phase: a wheel the box's own axis hold drops never bubbles
    el.addEventListener("wheel", enter, { capture: true, passive: true });
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    view?.addEventListener("resize", mark);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("wheel", enter, { capture: true });
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
      view?.removeEventListener("resize", mark);
      leave();
    };
  }, [ref]);
}

/** a wheel gesture's axis as it stands: settled once the hand has clearly moved along one */
export interface WheelGesture {
  axis: "x" | "y" | null;
  /** travel along each axis while the axis is unsettled */
  dx: number;
  dy: number;
  /** once the axis is settled, how much further the hand has gone across it than along it */
  across: number;
  /** when the last event came, to tell one gesture from the next */
  at: number;
}
export const NO_GESTURE: WheelGesture = { axis: null, dx: 0, dy: 0, across: 0, at: Number.NEGATIVE_INFINITY };
/** travel along one axis before a gesture's axis is settled: a mouse wheel's tick settles it at
 * once, a trackpad's first fraction of a pixel does not */
const AXIS_PX = 2;
/** a hand this much further across the axis than along it has turned, not leaned. Summed over the
 * gesture and not asked of one event: a slow sideways scroll sends a pixel or two at a time, and
 * every event dropped still keeps the gesture alive, so no single one of them would ever turn it */
const TURN_PX = 4;
/** quiet after which the next event begins a new gesture */
const GESTURE_GAP = 300;

/** Whether a wheel event scrolls, and the gesture after it. A trackpad reports both axes, and
 * the first event of a two-finger scroll often leans a fraction of a pixel sideways as the
 * fingers land. Monaco keeps each event's larger axis and rounds the amount up to a whole pixel,
 * so that lean put the text a pixel under the gutter, and the vertical gesture after it never
 * moved it back. A gesture has one axis, the one the hand has clearly moved along: until that is
 * known nothing scrolls, and after it events leaning the other way are dropped until the hand has
 * gone far enough across to be a turn. */
export function wheelAxis(
  g: WheelGesture,
  e: { deltaX: number; deltaY: number },
  now: number,
): { scrolls: boolean; next: WheelGesture } {
  const ax = Math.abs(e.deltaX);
  const ay = Math.abs(e.deltaY);
  // Monaco's own tie goes to the vertical
  const lean = ax > ay ? "x" : "y";
  const same = now - g.at <= GESTURE_GAP ? g : NO_GESTURE;
  if (same.axis === null) {
    const dx = same.dx + ax;
    const dy = same.dy + ay;
    const axis = Math.max(dx, dy) >= AXIS_PX ? (dx > dy ? "x" : "y") : null;
    return { scrolls: axis !== null && axis === lean, next: { axis, dx, dy, across: 0, at: now } };
  }
  const across = Math.max(0, same.across + (same.axis === "x" ? ay - ax : ax - ay));
  if (lean === same.axis) return { scrolls: true, next: { ...same, across, at: now } };
  if (across >= TURN_PX) return { scrolls: true, next: { ...same, axis: lean, across: 0, at: now } };
  return { scrolls: false, next: { ...same, across, at: now } };
}

/** Holds the box's wheel events to one axis per gesture (`wheelAxis`) ahead of the widget inside:
 * in the capture phase, so the widget never sees a dropped event. A dropped event is still kept
 * from the window as `useKeepWheel` keeps the rest, since one uncancelled event in a gesture is
 * enough to arm the browser's swipe. A pinch is nobody's to hold. */
export function useWheelAxis(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let gesture = NO_GESTURE;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      const { scrolls, next } = wheelAxis(gesture, e, e.timeStamp);
      gesture = next;
      if (scrolls) return;
      e.stopPropagation();
      if (keepsWheel(e, window.visualViewport?.scale ?? 1)) e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => el.removeEventListener("wheel", onWheel, { capture: true });
  }, [ref]);
}

/** Marks an element `data-zoomed` while the window is pinch-zoomed, for a stylesheet that locks
 * the pinch at rest: a lock that held while zoomed would leave no way back out. */
export function useZoomMark(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const mark = () => {
      const el = ref.current;
      if (!el) return;
      // a hair over 1 is rounding at the end of a pinch back out, not a zoom
      if (view.scale < 1.01) delete el.dataset.zoomed;
      else el.dataset.zoomed = "";
    };
    mark();
    view.addEventListener("resize", mark);
    return () => view.removeEventListener("resize", mark);
  }, [ref]);
}

/** Writes the height of the window's visible part on the element (`--visible-height`), for a
 * stylesheet that bounds a box by what is on screen. The on-screen keyboard shrinks the visual
 * viewport and, on iOS, nothing else: no unit follows it, so a list sized in vh keeps its foot
 * under the keys. On the element and not through state, as the pin above: it moves while the
 * keyboard slides. */
export function useVisibleHeight(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const write = () => {
      ref.current?.style.setProperty("--visible-height", `${Math.round(view.height)}px`);
    };
    write();
    view.addEventListener("resize", write);
    return () => view.removeEventListener("resize", write);
  }, [ref]);
}

/** Holds a full-width strip at its own size on the top edge of a pinch-zoomed window. The pinch
 * magnifies the page under a view that pans over it, and nothing in CSS follows that view, so the
 * element is told where the view is and how far it is zoomed (`--pin-x`, `--pin-y`,
 * `--pin-scale`, with `data-pinned` while zoomed) and its stylesheet draws it there. The values go
 * on the element and not through state: they change on every frame of the gesture. */
export function usePinToView(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const place = () => {
      const el = ref.current;
      if (!el) return;
      // a hair over 1 is rounding at the end of a pinch back out, not a zoom
      if (view.scale < 1.01) {
        delete el.dataset.pinned;
        return;
      }
      el.dataset.pinned = "";
      el.style.setProperty("--pin-x", `${view.offsetLeft}px`);
      el.style.setProperty("--pin-y", `${view.offsetTop}px`);
      el.style.setProperty("--pin-scale", String(1 / view.scale));
    };
    place();
    view.addEventListener("resize", place);
    view.addEventListener("scroll", place);
    return () => {
      view.removeEventListener("resize", place);
      view.removeEventListener("scroll", place);
    };
  }, [ref]);
}

/** `fn`'s latest answer, asked again `everyMs` after each answer lands while `live`; undefined
 * before the first. Each ask waits for the one before it, so a slow answer never piles up. */
export function usePolled<T>(fn: () => Promise<T>, everyMs: number, live: boolean): T | undefined {
  const [value, setValue] = useState<T>();
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!live) return;
    let on = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () =>
      void latest.current().then((v) => {
        if (!on) return;
        setValue(v);
        timer = setTimeout(ask, everyMs);
      });
    ask();
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [everyMs, live]);
  return value;
}
