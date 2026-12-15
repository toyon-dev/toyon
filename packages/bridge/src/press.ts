// A press on the page, for the worktree's agent: a click, typed text, a key, a scroll or a drag,
// done with the events a hand would cause. Part of the bundle bridge.ts loads on first use
// (shot.ts), so none of this is in the script every page gets.
//
// The browser does not trust an event a script dispatches. Handlers run, and a click still
// follows a link, toggles a box and submits a form, but nothing the browser does of its own
// accord for a key or a wheel happens: no character is typed, Tab moves nothing, Enter submits
// nothing, nothing scrolls. Those are done here, each only where no handler of the page cancelled
// the event, which is the rule the browser itself goes by. A pointer a script moves cannot be
// captured either, so for the length of a drag the page's capture calls are answered here. What
// cannot be stood in for (a native picker's list, :hover, the browser's own drag and drop,
// anything that needs a person's own press) is refused or said.
//
// Every refusal is decided before the first event goes out: the tab that asked tells a press that
// did nothing from one that may have landed, and only the first leaves another tab free to try.

import { chordOf, isTyping, matchChord } from "@toyon/shared/chords";
import {
  type KeyMods,
  keyEventCode,
  NO_MODS,
  PRESS_DRAG_MAX_MS,
  PRESS_DRAG_MS,
  PRESS_HOLD_MAX_MS,
  PRESS_MOVED,
  PRESS_SAID_MAX,
  type PressAct,
  type PressTarget,
  type Pt,
  parseKey,
  type Seen,
} from "@toyon/shared/press";

/** what the page says of a press: what it did, or why it did nothing */
export interface Pressed {
  did?: string;
  refused?: string;
  /** the refusal is that the page is no longer the view the point was read off */
  moved?: boolean;
  /** where it landed, in the viewport; a drag's is where it was let go */
  at?: Pt;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** a sentence within what the shell's schema lets through */
export const clip = (s: string, max = PRESS_SAID_MAX) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** the view as it stands: what a picture of the part on screen shows, and what a point read off
 * that picture is held to */
export function seenNow(): Seen {
  const root = document.documentElement;
  return [
    root.clientWidth,
    root.clientHeight,
    Math.round(window.scrollX),
    Math.round(window.scrollY),
    Math.round(performance.timeOrigin),
  ];
}

/** Whether the page is no longer the view `then`. A pixel of slack on the sizes and offsets,
 * which are rounded from fractions on a dense screen; none on the document's birth. */
export function moved(then: Seen, now: Seen = seenNow()): boolean {
  for (let i = 0; i < 4; i++) if (Math.abs(then[i]! - now[i]!) > 1) return true;
  return then[4] !== now[4];
}

/** the element at a point, through open shadow roots: the document's own answer stops at a host */
function deepAt(x: number, y: number): Element | null {
  let el = document.elementFromPoint(x, y);
  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  return el;
}

/** an element by its tag and what tells it from its neighbours, with none of what it says */
export function tagged(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : "";
  const cls = !id && el.classList[0] ? `.${el.classList[0]}` : "";
  const type = el instanceof HTMLInputElement ? `[type=${el.type}]` : "";
  return `<${clip(`${tag}${id}${cls}`, 60)}${type}>`;
}

/** an element in a few words: its tag with what tells it from its neighbours, and what it says */
function describe(el: Element | null): string {
  if (!el) return "nothing";
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
  // a select's text is every option it holds, which names nothing
  const says = (
    el.getAttribute("aria-label") ||
    (field ? field.placeholder || field.name : el instanceof HTMLSelectElement ? el.name : el.textContent) ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
  return `${tagged(el)}${says ? ` "${clip(says, 40)}"` : ""}`;
}

/** the chain from a node out through its shadow hosts */
function lineage(el: Node | null): Node[] {
  const out: Node[] = [];
  for (let n: Node | null = el; n; n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null)) out.push(n);
  return out;
}
/** whether one is the other, or holds it */
const within = (a: Element, b: Element | null) => !!b && (lineage(b).includes(a) || lineage(a).includes(b));

interface Landing {
  el: Element;
  x: number;
  y: number;
}

/** whether a point is in the part of the page on screen */
function onScreen(x: number, y: number): boolean {
  const root = document.documentElement;
  return x >= 0 && y >= 0 && x < root.clientWidth && y < root.clientHeight;
}
const offScreen = (x: number, y: number) =>
  `${Math.round(x)}, ${Math.round(y)} is outside the part of the page on screen.`;

/** Where a press lands: the innermost element under the point and the point, or the sentence that
 * refuses it. A named element off screen is scrolled to first, which is the one thing here done
 * to the page ahead of a refusal: it moves nothing a press would not have moved. Not where the
 * page has to stay `still`: a drag ends at a point read off a picture, and a page scrolled under
 * that point is no longer the one in it. */
function land(t: PressTarget, still = false): Landing | string {
  const root = document.documentElement;
  if (t.on !== undefined) {
    const named = clip(t.on, 80);
    let found: NodeListOf<Element>;
    try {
      found = document.querySelectorAll(t.on);
    } catch {
      return `\`${named}\` is not a selector the page can read.`;
    }
    if (found.length === 0) return `\`${named}\` names nothing on the page.`;
    if (found.length > 1) return `\`${named}\` names ${found.length} elements; name one.`;
    const el = found[0]!;
    let r = el.getBoundingClientRect();
    if (!r.width || !r.height) return `${describe(el)} has no size on the page: it is hidden.`;
    if (still) {
      if (!onScreen(r.left + r.width / 2, r.top + r.height / 2)) {
        return `${describe(el)} is not in the part of the page on screen, and a drag ends at a point read off your picture. Scroll to it and take a new picture.`;
      }
    } else if (r.top < 0 || r.left < 0 || r.bottom > root.clientHeight || r.right > root.clientWidth) {
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      r = el.getBoundingClientRect();
    }
    const x = Math.min(Math.max(r.left + r.width / 2, 0), root.clientWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), root.clientHeight - 1);
    const top = deepAt(x, y);
    if (!within(el, top)) return `${describe(el)} is covered at its middle by ${describe(top)}.`;
    return { el: top ?? el, x, y };
  }
  const [x, y] = t.at ?? [root.clientWidth / 2, root.clientHeight / 2];
  if (!onScreen(x, y)) return offScreen(x, y);
  const el = deepAt(x, y);
  return el ? { el, x, y } : `Nothing is at ${Math.round(x)}, ${Math.round(y)}.`;
}

/** the sentence for an element that is a frame, whose content is another document's; or null */
function framed(el: Element): string | null {
  if (!/^(IFRAME|FRAME|OBJECT|EMBED)$/.test(el.tagName)) return null;
  let from = "another document";
  try {
    const src = el.getAttribute("src") ?? el.getAttribute("data");
    if (src) from = new URL(src, location.href).origin;
  } catch {
    // an address the page itself could not load: the frame is still not this document
  }
  return `That is a frame from ${from}; a press reaches this page's own elements and cannot go into a frame.`;
}

/** Why this element is not pressed, or null. Each is something a dispatched click would get
 * wrong: a disabled control still runs its handlers, a frame's content is another document's, and
 * the rest need the browser to open something it only opens for a person. */
function unpressable(el: Element): string | null {
  const frame = framed(el);
  if (frame) return frame;
  const label = el.closest("label");
  const labelled = label instanceof HTMLLabelElement ? label.control : null;
  if (el.closest("input[type=file]") || (labelled instanceof HTMLInputElement && labelled.type === "file")) {
    return "That opens the browser's file chooser, which only a person's own press can open.";
  }
  const control = el.closest("button,input,select,textarea,fieldset,option");
  if (control?.matches(":disabled")) return `${describe(control)} is disabled.`;
  const link = el.closest("a[href]");
  if (link instanceof HTMLAnchorElement) {
    const where = link.origin === location.origin ? link.pathname + link.search + link.hash : link.href;
    if (link.hasAttribute("download")) return "That link downloads a file, which is the person's to press.";
    if (link.target && link.target !== "_self") {
      return `That link opens in another window, which a press cannot open. Its address is ${clip(where, 160)}.`;
    }
  }
  return null;
}

function fire(el: Element | Document, type: string, x: number, y: number, init: MouseEventInit = {}): boolean {
  const base: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    button: 0,
    buttons: 0,
    ...init,
  };
  const pointer = type.includes("pointer") || type === "click" || type === "contextmenu";
  // the mouse is pointer 1 in every engine, and the only pointer a page expects with no touch
  const ev = pointer
    ? new PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1, ...base })
    : new MouseEvent(type, base);
  return el.dispatchEvent(ev);
}

const FOCUSABLE =
  'a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex],[contenteditable=""],[contenteditable=true],[contenteditable=plaintext-only]';

/** what a press on `el` gives the keyboard to: the nearest thing that takes it, out through
 * shadow hosts */
function focusTarget(el: Element): HTMLElement | null {
  for (const n of lineage(el)) {
    if (n instanceof HTMLElement && n.matches(FOCUSABLE) && !n.matches(":disabled") && n.tabIndex >= -1) return n;
  }
  return null;
}

/** the pointer arrives before it presses: a menu a script opens on hover opens on the way */
function arrive(el: Element, x: number, y: number): void {
  fire(el, "pointerover", x, y);
  fire(el, "pointerenter", x, y, { bubbles: false });
  fire(el, "mouseover", x, y);
  fire(el, "mouseenter", x, y, { bubbles: false });
  fire(el, "pointermove", x, y);
  fire(el, "mousemove", x, y);
}

/** a mousedown nobody cancelled moves the keyboard, as it does under a hand */
function focusOn(el: Element): void {
  const to = focusTarget(el);
  if (to) to.focus({ preventScroll: true });
  else if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body)
    document.activeElement.blur();
}

// ---- the keyboard between presses ----

/** The element that last had the keyboard in this page, and the caret it had when it lost it.
 *
 * Kept here because the page does not keep it. A press that focuses a field takes the keyboard
 * from the shell, and the shell takes it straight back for the person typing there. A browser
 * clears the focused element of a frame whose keyboard went to the page around it: the field is
 * blurred, `document.activeElement` is the body, and the next key would land on nothing. So what
 * a press leaves the keyboard on is noted, and the next press that needs it there puts it back
 * (`regain`). */
let kept: { el: HTMLElement; caret: [number, number] | null } | null = null;

/** the element with the keyboard, through open shadow roots */
function deepActive(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function note(el: unknown): void {
  kept = el instanceof HTMLElement && el !== document.body ? { el, caret: isTextField(el) ? caret(el) : null } : null;
}

/** Note where the keyboard is. Only where it is known to be where a hand would have left it: in
 * the same task as the events that moved it, before the shell's taking it back can have landed. */
const keep = () => note(deepActive());

/** What the keyboard goes back to before a key: the kept element, when the page has lost it since.
 * A body that has the keyboard was given it by a hand or by the page, and that stands. */
function lost(): HTMLElement | null {
  const at = document.activeElement;
  return (!at || at === document.body) && !document.hasFocus() && kept?.el.isConnected ? kept.el : null;
}

/** Give the keyboard back to the element that last had it, with its caret where it was: a field
 * that selects its text when it is focused would have the next character replace what it holds. */
function regain(): void {
  const el = lost();
  if (!el) return;
  const at = kept?.caret;
  el.focus({ preventScroll: true });
  if (at && isTextField(el)) {
    try {
      el.setSelectionRange(...at);
    } catch {
      // a field type with no selection
    }
  }
}

/** Follow the keyboard while this page's frame has it, where the browser says each move: a field
 * the page focuses a moment after a press (a dialog that opens) is where the next key goes, and
 * the caret is read as the field loses the keyboard, before a handler of the page rewrites it.
 * A window the person is not in fires neither event, and there `keep` is all there is. */
let following = false;
function follow(): void {
  if (following) return;
  following = true;
  // where the keyboard already is: the events below say only where it goes next
  keep();
  window.addEventListener("focusin", (e) => note(e.composedPath()[0]), true);
  window.addEventListener(
    "focusout",
    (e) => {
      if (kept && e.composedPath()[0] === kept.el) note(kept.el);
    },
    true,
  );
}

/** The keyboard of a page a person types in, as its tab asks while an agent's own page is up
 * beside it. A press on that other page takes the tab's keyboard into its frame, and this page's
 * field is blurred with nobody having left it. `follow` starts the noting, so there is an element
 * and a caret to go back to; `regain` goes back, which takes the keyboard into this frame again
 * the way any focus a script makes does. A page that had the keyboard on nothing regains nothing. */
export function keyboard(what: "follow" | "regain"): void {
  if (what === "follow") follow();
  else regain();
}

/** `arrived`: the tab's real pointer is already on the point, and the browser fired what a
 * pointer arriving fires */
function click(at: Landing, act: Extract<PressAct, { do: "click" | "type" }>, arrived: boolean): string {
  const { el, x, y } = at;
  const right = act.do === "click" && act.button === "right";
  const times = act.do === "click" && act.count === 2 ? 2 : 1;
  const button = right ? 2 : 0;
  const buttons = right ? 2 : 1;
  if (!arrived) arrive(el, x, y);
  for (let n = 1; n <= times; n++) {
    const pointer = fire(el, "pointerdown", x, y, { button, buttons, detail: n });
    const mouse = fire(el, "mousedown", x, y, { button, buttons, detail: n });
    // cancelled, the keyboard stays where it was, which is not where the shell left it
    if (pointer && mouse) focusOn(el);
    else regain();
    fire(el, "pointerup", x, y, { button, detail: n });
    fire(el, "mouseup", x, y, { button, detail: n });
    if (right) fire(el, "contextmenu", x, y, { button: 2 });
    else fire(el, "click", x, y, { detail: n });
  }
  if (times === 2) fire(el, "dblclick", x, y, { detail: 2 });
  return `${right ? "right-clicked" : times === 2 ? "double-clicked" : "clicked"} ${describe(el)}`;
}

// ---- text ----

/** the value setter of the element's own class: a framework that tracks a field's value (React)
 * wraps the instance's, and a write through that one is a write it never hears of */
function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
}

const TEXT_TYPES = new Set(["text", "search", "url", "tel", "email", "password", "number"]);
const NO_VALUE_TYPES = new Set(["checkbox", "radio", "button", "submit", "reset", "file", "image", "hidden"]);
type TextField = HTMLInputElement | HTMLTextAreaElement;
const isTextField = (el: Element | null): el is TextField =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_TYPES.has(el.type));
const isEditable = (el: Element | null): el is HTMLElement => el instanceof HTMLElement && el.isContentEditable;
/** a field whose value is set whole, in its own format, where a person would use its picker */
const isPicked = (el: Element | null): el is HTMLInputElement =>
  el instanceof HTMLInputElement && !TEXT_TYPES.has(el.type) && !NO_VALUE_TYPES.has(el.type);

const inputEvent = (type: "beforeinput" | "input", inputType: string, data: string | null) =>
  new InputEvent(type, { inputType, data, bubbles: true, cancelable: type === "beforeinput", composed: true });

/** the selection of a text field, or its end: an email or a number field has none to read */
function caret(el: TextField): [number, number] {
  try {
    if (el.selectionStart !== null) return [el.selectionStart, el.selectionEnd ?? el.selectionStart];
  } catch {
    // a field type with no selection
  }
  return [el.value.length, el.value.length];
}

function splice(el: TextField, start: number, end: number, text: string, inputType: string): void {
  setValue(el, el.value.slice(0, start) + text + el.value.slice(end));
  try {
    el.setSelectionRange(start + text.length, start + text.length);
  } catch {
    // a field type with no selection keeps its caret at the end
  }
  el.dispatchEvent(inputEvent("input", inputType, text || null));
}

/** the caret at the end of what a press focused, where the next character goes */
function caretToEnd(el: Element | null): void {
  if (isTextField(el)) {
    try {
      el.setSelectionRange(el.value.length, el.value.length);
    } catch {
      // no selection to place
    }
  } else if (isEditable(el)) {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }
}

/** the selection inside an editable element, or its end */
function rangeIn(el: HTMLElement): Range {
  const sel = getSelection();
  const now = sel?.rangeCount ? sel.getRangeAt(0) : null;
  if (now && el.contains(now.commonAncestorContainer)) return now;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  return range;
}

/** Text into an editable element. The editing command goes through the page's own editor and
 * fires the browser's own input events, so it is tried first; one engine refuses it in a frame
 * that does not hold the keyboard, and there the events are sent by hand and the text put in at
 * the selection unless the page's editor cancelled the first and did it itself. */
function edit(el: HTMLElement, text: string, inputType = "insertText"): void {
  if (text && document.execCommand(inputType === "insertText" ? "insertText" : "insertLineBreak", false, text)) return;
  if (!text && document.execCommand("delete")) return;
  if (!el.dispatchEvent(inputEvent("beforeinput", inputType, text || null))) return;
  const range = rangeIn(el);
  range.deleteContents();
  if (text) {
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
  }
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  el.dispatchEvent(inputEvent("input", inputType, text || null));
}

/** one character into whatever holds the keyboard; false when that is no field */
function insert(el: Element | null, text: string): boolean {
  if (isTextField(el)) {
    if (!el.dispatchEvent(inputEvent("beforeinput", "insertText", text))) return true;
    splice(el, ...caret(el), text, "insertText");
    return true;
  }
  if (isEditable(el)) {
    edit(el, text, text === "\n" ? "insertLineBreak" : "insertText");
    return true;
  }
  return false;
}

/** the option of a select a person typing `text` over it would land on */
export function optionFor<T extends { label: string; value: string }>(options: readonly T[], text: string): T | null {
  const want = text.trim().toLowerCase();
  if (!want) return null;
  const said = (o: T) => o.label.replace(/\s+/g, " ").trim().toLowerCase();
  return (
    options.find((o) => said(o) === want || o.value.toLowerCase() === want) ??
    options.find((o) => said(o).startsWith(want)) ??
    null
  );
}

/** Why `text` cannot go into the field a press on `el` would focus, or null. Asked before the
 * press: a select with no such option and a date in the wrong format are refused with the page
 * untouched. The format is tried on a copy of the field that never joins the document. */
function untypable(el: Element, text: string): string | null {
  const field = focusTarget(el);
  if (field instanceof HTMLSelectElement) {
    const options = [...field.options];
    const option = optionFor(options, text);
    const offers = options
      .slice(0, 8)
      .map((o) => clip(o.label.trim(), 24))
      .join(", ");
    if (!option) return `${describe(field)} has no option ${JSON.stringify(clip(text, 40))}. It offers: ${offers}.`;
    if (option.disabled) return `The option ${JSON.stringify(clip(option.label.trim(), 40))} is disabled.`;
  }
  if (isPicked(field)) {
    const probe = field.cloneNode() as HTMLInputElement;
    probe.value = text;
    if (text && !probe.value) {
      const like = {
        date: "2026-12-14",
        time: "14:30",
        "datetime-local": "2026-12-14T14:30",
        month: "2026-12",
        week: "2026-W51",
        color: "#ff8800",
      }[field.type];
      return `${describe(field)} takes its own format${like ? `, such as ${like}` : ""}.`;
    }
  }
  return null;
}

/** the keyboard's own events for a field whose value is one thing chosen */
function chosen(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  setValue(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function type(act: Extract<PressAct, { do: "type" }>, at: Landing | null, arrived: boolean): string {
  if (at) {
    click(at, act, arrived);
    caretToEnd(document.activeElement);
  } else regain();
  const field = document.activeElement;
  if (field instanceof HTMLSelectElement) {
    const option = optionFor([...field.options], act.text);
    if (!option)
      return `${describe(field)} has no option ${JSON.stringify(clip(act.text, 40))}, and nothing was chosen`;
    chosen(field, option.value);
    return `chose ${JSON.stringify(clip(option.label.trim(), 40))} in ${describe(field)}`;
  }
  if (isPicked(field)) {
    chosen(field, act.text);
    return `set ${describe(field)} to ${JSON.stringify(clip(field.value, 40))}`;
  }
  if (act.clear && isTextField(field)) splice(field, 0, field.value.length, "", "deleteContentBackward");
  else if (act.clear && isEditable(field)) {
    getSelection()?.selectAllChildren(field);
    edit(field, "", "deleteContentBackward");
  }
  let keys = 0;
  let typed = 0;
  for (const ch of act.text) {
    const to = keyTarget();
    const key = ch === "\n" ? "Enter" : ch;
    if (quiet(() => to.dispatchEvent(new KeyboardEvent("keydown", keyInit(key, NO_MODS))))) {
      if (key === "Enter" && !(to instanceof HTMLTextAreaElement) && !isEditable(to)) enter(to);
      else if (insert(to, ch)) typed++;
    }
    quiet(() => keyTarget().dispatchEvent(new KeyboardEvent("keyup", keyInit(key, NO_MODS))));
    keys++;
  }
  const into = describe(keyTarget());
  return typed > 0
    ? `typed ${typed} characters into ${into}`
    : `sent ${keys} characters as keys to ${into}, which is not a field: only the page's own key handlers read them`;
}

// ---- keys ----

/** Run a key dispatch with the bridge's own key listeners standing down. They forward Escape and
 * Toyon's chords to the shell for a hand at the keyboard, and stand down while this flag is set
 * (it is how a shell framed as a preview keeps its keys); an agent's key is for the page alone.
 * A dispatch is synchronous, so the flag is back before anything else can read it. */
function quiet<T>(run: () => T): T {
  const was = window.__toyonShell;
  window.__toyonShell = true;
  try {
    return run();
  } finally {
    window.__toyonShell = was;
  }
}

const keyTarget = (): Element => document.activeElement ?? document.body;

const KEY_CODES: Readonly<Record<string, number>> = {
  Enter: 13,
  Escape: 27,
  Tab: 9,
  Backspace: 8,
  Delete: 46,
  " ": 32,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
};

function keyInit(key: string, mods: KeyMods): KeyboardEventInit {
  const code = keyEventCode(key);
  // the legacy numbers, which older handlers still read
  const keyCode = KEY_CODES[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
  return { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true, view: window, ...mods };
}

/** what Enter does where no handler took it; the words that say so, or none */
function enter(el: Element): string {
  if (el instanceof HTMLInputElement && !NO_VALUE_TYPES.has(el.type)) {
    const form = el.form;
    if (!form) return "";
    const submit = form.querySelector<HTMLElement>(
      "button:not([type]),button[type=submit],input[type=submit],input[type=image]",
    );
    // the form's own button submits it, so its name and value go along; a disabled one submits nothing
    if (submit?.matches(":disabled")) return "";
    form.requestSubmit(submit);
    return ", which submitted its form";
  }
  if (
    el instanceof HTMLElement &&
    el.matches("button,a[href],summary,input[type=button],input[type=submit],input[type=reset]")
  ) {
    if (unpressable(el)) return "";
    el.click();
    return ", which pressed it";
  }
  if (el instanceof HTMLTextAreaElement || isEditable(el)) insert(el, "\n");
  return "";
}

function tab(back: boolean): string {
  const all = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (n) => !n.matches(":disabled") && n.tabIndex >= 0 && n.getClientRects().length > 0,
  );
  if (all.length === 0) return "";
  const from = document.activeElement instanceof HTMLElement ? all.indexOf(document.activeElement) : -1;
  const next = all[(from + (back ? -1 : 1) + all.length) % all.length] ?? all[0]!;
  next.focus();
  return `, which moved the keyboard to ${describe(next)}`;
}

function dismiss(): string {
  const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")]
    .filter((d) => d.matches(":modal"))
    .pop();
  if (dialog) {
    if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
    return ", which closed the dialog";
  }
  const popover = [...document.querySelectorAll<HTMLElement>("[popover]")]
    .filter((p) => p.popover === "auto" && p.matches(":popover-open"))
    .pop();
  if (popover) {
    popover.hidePopover();
    return ", which closed the popover";
  }
  return "";
}

function backspace(el: Element): void {
  if (isTextField(el)) {
    const [start, end] = caret(el);
    if (!el.dispatchEvent(inputEvent("beforeinput", "deleteContentBackward", null))) return;
    splice(el, start === end ? Math.max(0, start - 1) : start, end, "", "deleteContentBackward");
  } else if (isEditable(el)) {
    const range = rangeIn(el);
    if (range.collapsed) getSelection()?.modify("extend", "backward", "character");
    edit(el, "", "deleteContentBackward");
  }
}

const SPACE_PRESSES = "button,summary,input[type=checkbox],input[type=radio],input[type=button],input[type=submit]";

async function key(act: Extract<PressAct, { do: "key" }>): Promise<Pressed> {
  const parsed = parseKey(act.key);
  if (typeof parsed === "string") return { refused: parsed };
  const { key: k, mods } = parsed;
  // the chords the bridge takes from a hand before the page sees them are not the page's from an
  // agent either: it would be told a key was pressed that never reaches it from a person. Asked
  // of where the key will go, before the keyboard is moved there: a refusal moves nothing
  const chord = matchChord({ key: k, code: keyInit(k, mods).code, ...mods }, { guest: true });
  if (chord && !(chordOf(chord.id).textKeeps && isTyping(lost() ?? keyTarget()))) {
    return { refused: `${clip(act.key, 40)} is one of Toyon's own keys and never reaches the page.` };
  }
  regain();
  const target = keyTarget();
  const hold = Math.min(Math.max(act.hold ?? 0, 0), PRESS_HOLD_MAX_MS);
  const went = quiet(() => target.dispatchEvent(new KeyboardEvent("keydown", keyInit(k, mods))));
  const plain = !mods.altKey && !mods.ctrlKey && !mods.metaKey;
  let also = "";
  if (went && plain) {
    if (k === "Enter") also = enter(target);
    else if (k === "Tab") also = tab(mods.shiftKey);
    else if (k === "Escape") also = dismiss();
    else if (k === "Backspace") backspace(target);
    else if ([...k].length === 1 && !target.matches(SPACE_PRESSES)) insert(target, k);
  }
  if (hold) {
    // the shell takes the keyboard back while the key is down: it comes up where it went down,
    // or where the page's own handler moved it
    keep();
    await sleep(hold);
    regain();
  }
  const up = keyTarget();
  quiet(() => (up.isConnected ? up : document.body).dispatchEvent(new KeyboardEvent("keyup", keyInit(k, mods))));
  // a button is pressed by Space as the key comes up
  if (
    went &&
    plain &&
    k === " " &&
    target instanceof HTMLElement &&
    target.matches(SPACE_PRESSES) &&
    !unpressable(target)
  ) {
    target.click();
    also = ", which pressed it";
  }
  keep();
  const held = hold ? ` for ${hold} ms` : "";
  return {
    did: clip(`pressed ${act.key}${held} on ${describe(target)}${also}${went ? "" : " (the page handled it)"}`),
  };
}

// ---- scroll ----

/** Whether a box scrolls on one axis: its overflow there says it may, and its content runs past
 * it by more than the pixel a fraction rounds to. One test for a scroll and for a measure, so
 * what the one calls a scroller the other scrolls. */
export const scrollable = (overflow: string, content: number, box: number) =>
  /auto|scroll/.test(overflow) && content > box + 1;

/** the nearest box around `el` that scrolls the way asked, or the page */
function scroller(el: Element, dx: number, dy: number): Element {
  for (let n: Element | null = el; n && n !== document.documentElement && n !== document.body; n = n.parentElement) {
    const cs = getComputedStyle(n);
    const down = dy !== 0 && scrollable(cs.overflowY, n.scrollHeight, n.clientHeight);
    const across = dx !== 0 && scrollable(cs.overflowX, n.scrollWidth, n.clientWidth);
    if (down || across) return n;
  }
  return document.scrollingElement ?? document.documentElement;
}

function scroll(act: Extract<PressAct, { do: "scroll" }>, at: Landing): string {
  const [dx, dy] = act.by;
  const wheel = new WheelEvent("wheel", {
    deltaX: dx,
    deltaY: dy,
    deltaMode: 0,
    clientX: at.x,
    clientY: at.y,
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
  });
  // a page that reads the wheel itself (a map, a canvas) has scrolled in its own way
  if (!at.el.dispatchEvent(wheel)) return `sent a wheel of ${dx}, ${dy} to ${describe(at.el)}, and the page handled it`;
  const box = scroller(at.el, dx, dy);
  const was = [box.scrollLeft, box.scrollTop];
  box.scrollBy({ left: dx, top: dy, behavior: "instant" });
  const went = [Math.round(box.scrollLeft - was[0]!), Math.round(box.scrollTop - was[1]!)];
  if (!went[0] && !went[1]) return `nothing under ${describe(at.el)} scrolls that way`;
  return `scrolled ${box === document.scrollingElement ? "the page" : describe(box)} by ${went[0]}, ${went[1]}`;
}

// ---- drag ----

/** how far apart a drag's moves are, in CSS pixels, and the most of them one drag makes */
const DRAG_STEP = 12;
const DRAG_MOVES_MAX = 40;

/** how many moves carry the pointer that far */
export const dragMoves = (dx: number, dy: number) =>
  Math.min(Math.max(Math.ceil(Math.hypot(dx, dy) / DRAG_STEP), 1), DRAG_MOVES_MAX);

/** Why a drag does not start on this element, or null. Each is a drag the browser makes itself
 * under a hand and sends the page no pointer moves for, so the events sent here would move
 * nothing and the answer would say they had. */
function undraggable(el: Element): string | null {
  const frame = framed(el);
  if (frame) return frame;
  const control = el.closest("button,input,select,textarea,fieldset,option");
  if (control?.matches(":disabled")) return `${describe(control)} is disabled.`;
  if (control instanceof HTMLInputElement && control.type === "range") {
    return `${describe(control)} is moved by the browser itself, which a drag here cannot do. Set it with type and its value.`;
  }
  const native = el.closest('[draggable="true"]');
  if (native) {
    return `${describe(native)} is marked draggable, so the browser moves it with its own drag and drop, which a press cannot start: a drag here is pointer and mouse events.`;
  }
  return null;
}

/** the mouse's pointer, as `fire` sends it */
const POINTER = 1;

/** Pointer capture for the length of a drag. A page that follows a drag by capturing the pointer
 * on `pointerdown` loses this one: no pointer of the browser's is down, so one engine's
 * `setPointerCapture` throws and the other's returns having captured nothing. While this stands,
 * the three calls on the mouse's pointer are answered here, by the rules the browser keeps: a
 * capture asked for takes hold before the next pointer event, the element that has it hears
 * every move and the up wherever the pointer is, and both ends are told. Any other pointer is
 * the browser's own and goes to it. */
function capturing() {
  const proto = Element.prototype;
  const real = { set: proto.setPointerCapture, release: proto.releasePointerCapture, has: proto.hasPointerCapture };
  let live = true;
  /** the element that has the pointer, and the one that will from the next event on */
  let holds: Element | null = null;
  let asked: Element | null = null;
  const set = function (this: Element, id: number): void {
    if (!live || id !== POINTER) real.set.call(this, id);
    // the one thing the browser refuses of a pointer that is down
    else if (!this.isConnected) throw new DOMException("The element is not in a document.", "InvalidStateError");
    else asked = this;
  };
  const release = function (this: Element, id: number): void {
    if (!live || id !== POINTER) real.release.call(this, id);
    else if (asked === this) asked = null;
  };
  const has = function (this: Element, id: number): boolean {
    return live && id === POINTER ? asked === this : real.has.call(this, id);
  };
  proto.setPointerCapture = set;
  proto.releasePointerCapture = release;
  proto.hasPointerCapture = has;
  /** Before each pointer event: what was asked for since the last one takes hold. The element
   * the next event goes to, or null when nothing has the pointer. An element taken off the page
   * lets go, and the document is told in its place. */
  const settle = (x: number, y: number): Element | null => {
    if (asked && !asked.isConnected) asked = null;
    if (asked !== holds) {
      const was = holds;
      holds = asked;
      if (was) fire(was.isConnected ? was : document, "lostpointercapture", x, y, { cancelable: false });
      if (holds) fire(holds, "gotpointercapture", x, y, { cancelable: false });
    }
    return holds;
  };
  return {
    settle,
    /** the pointer is up: whatever had it lets go */
    end(x: number, y: number): void {
      asked = null;
      settle(x, y);
    },
    /** The page has its own calls back. One it wrapped in the meantime stays wrapped, and from
     * here on reaches the browser's through ours. */
    off(): void {
      live = false;
      if (proto.setPointerCapture === set) proto.setPointerCapture = real.set;
      if (proto.releasePointerCapture === release) proto.releasePointerCapture = real.release;
      if (proto.hasPointerCapture === has) proto.hasPointerCapture = real.has;
    },
  };
}

const elementsOut = (el: Element) => lineage(el).filter((n): n is Element => n instanceof Element);

/** The pointer leaves one element for another with the button down: the events a page marks a
 * place to drop on by. Mouse events as well only while the page is getting them. */
function cross(was: Element, now: Element, x: number, y: number, mouse: boolean): void {
  const old = elementsOut(was);
  const fresh = elementsOut(now);
  for (const kind of mouse ? ["pointer", "mouse"] : ["pointer"]) {
    if (was.isConnected) {
      fire(was, `${kind}out`, x, y, { buttons: 1, relatedTarget: now });
      for (const n of old) {
        if (!fresh.includes(n)) fire(n, `${kind}leave`, x, y, { buttons: 1, bubbles: false, relatedTarget: now });
      }
    }
    fire(now, `${kind}over`, x, y, { buttons: 1, relatedTarget: was });
    for (const n of [...fresh].reverse()) {
      if (!old.includes(n)) fire(n, `${kind}enter`, x, y, { buttons: 1, bubbles: false, relatedTarget: was });
    }
  }
}

/** A drag: the pointer goes down on the target, is carried to `to` in moves a few pixels apart,
 * and comes up there. Each move goes to whatever is under the pointer then, or to the element
 * that captured it. */
async function drag(at: Landing, act: Extract<PressAct, { do: "drag" }>): Promise<string> {
  const { el, x, y } = at;
  const [tx, ty] = act.to;
  const over = Math.min(Math.max(act.over ?? PRESS_DRAG_MS, 0), PRESS_DRAG_MAX_MS);
  const moves = dragMoves(tx - x, ty - y);
  const capture = capturing();
  try {
    arrive(el, x, y);
    // a pointerdown the page cancelled is followed by no mouse events until the pointer is up:
    // the browser's rule, and what a page that listens for both kinds relies on to hear one drag
    const mouse = fire(el, "pointerdown", x, y, { button: 0, buttons: 1 });
    if (mouse && fire(el, "mousedown", x, y, { button: 0, buttons: 1, detail: 1 })) focusOn(el);
    else regain();
    // noted here and not at the end: the shell has taken the keyboard back by then
    keep();
    let under = el;
    const from = performance.now();
    for (let i = 1; i <= moves; i++) {
      // By the clock, not a wait per move: a frame nobody sees has its timers slowed to one a
      // second, and there the moves still owed go out together once the first wait is over.
      const wait = from + (over * i) / moves - performance.now();
      if (wait > 0) await sleep(wait);
      const px = x + ((tx - x) * i) / moves;
      const py = y + ((ty - y) * i) / moves;
      const held = capture.settle(px, py);
      const to = held ?? deepAt(px, py) ?? document.documentElement;
      if (!held && to !== under) cross(under, to, px, py, mouse);
      under = to;
      fire(to, "pointermove", px, py, { buttons: 1 });
      if (mouse) fire(to, "mousemove", px, py, { buttons: 1 });
    }
    // the page may have moved what is under the pointer since the last move: the up is aimed anew
    const held = capture.settle(tx, ty);
    const up = held ?? deepAt(tx, ty) ?? document.documentElement;
    fire(up, "pointerup", tx, ty, { button: 0 });
    if (mouse) fire(up, "mouseup", tx, ty, { button: 0, detail: 1 });
    capture.end(tx, ty);
    // A click follows a drag under a hand too, on what both ends of it were inside, and a page
    // that drags is written to expect it. Not on a link: a hand that drags one carries it off.
    const both = held ?? elementsOut(el).find((n) => n.isConnected && n.contains(up)) ?? null;
    if (both && !both.closest("a[href]") && !unpressable(both)) fire(both, "click", tx, ty, { detail: 1 });
    const onto = deepAt(tx, ty);
    return `dragged ${describe(el)}${onto && onto !== el ? ` and let go over ${describe(onto)}` : ""}`;
  } finally {
    capture.off();
  }
}

/** how long a page waits to be laid out before a press is refused */
const LAID_OUT_MAX_MS = 1500;

/** The page once it is laid out. A frame put up unseen for the press was not displayed a moment
 * ago, and the browser lays nothing out in a frame that is not: its viewport keeps the size it
 * last had while every element in it measures nothing. Being displayed again crosses to this
 * process on its own time, and a press before it does would find the whole page hidden. By the
 * clock, since a frame nobody sees may get no frame callbacks. */
export async function laidOut(): Promise<boolean> {
  const root = document.documentElement;
  const from = performance.now();
  while (!(root.clientWidth && root.clientHeight && root.getBoundingClientRect().width)) {
    if (performance.now() - from > LAID_OUT_MAX_MS) return false;
    await sleep(20);
  }
  return true;
}

/** Puts the tab's real pointer on a point of the viewport and says whether it is there. Only a
 * tab that has one (the Mac app) lends it. It is a move and nothing more: the browser gives a
 * pointer that moves no activation and no keyboard, so every press after it is still script. */
export type Point = (at: Pt) => Promise<boolean>;

/** One press. Never rejects: a throw from the page's own handlers is part of what happened. */
export async function press(act: PressAct, seen?: Seen, point?: Point): Promise<Pressed> {
  if (!(await laidOut())) return { refused: "the page is not laid out in this tab, so nothing on it can be pressed" };
  if (seen && moved(seen)) return { refused: PRESS_MOVED, moved: true };
  follow();
  if (act.do === "key") return key(act);
  // typed with no target, the text goes where the keyboard is and nothing is pressed first
  const aimed = act.at !== undefined || act.on !== undefined;
  const at = aimed || act.do !== "type" ? land(act, act.do === "drag") : null;
  if (typeof at === "string") return { refused: clip(at) };
  if (at && act.do === "drag") {
    const why = undraggable(at.el) ?? (onScreen(...act.to) ? null : offScreen(...act.to));
    if (why) return { refused: clip(why) };
  } else if (at && act.do !== "scroll" && act.do !== "hover") {
    // a hover presses nothing, so nothing a press would get wrong rules it out: a disabled control
    // has a hover of its own, and a frame is hovered as a hand would hover it
    const why = unpressable(at.el) ?? (act.do === "type" ? untypable(at.el, act.text) : null);
    if (why) return { refused: clip(why) };
  }
  // where it landed: the point pressed, and for a drag the point it was let go at
  const landed = act.do === "drag" ? act.to : at && aimed ? [at.x, at.y] : null;
  const where: Pt | undefined = landed ? [Math.round(landed[0]!), Math.round(landed[1]!)] : undefined;
  // The real pointer goes where a click or typed text is aimed, so CSS :hover holds under it as
  // under a hand's. Asked for after every refusal is decided: it is the first thing done to the
  // page. A scroll is aimed at a box, and a drag is let go somewhere else than it starts: both
  // leave the pointer where it was.
  const arrived = !!point && !!at && aimed && act.do !== "scroll" && act.do !== "drag" && (await point([at.x, at.y]));
  if (act.do === "hover") {
    const on = where ? { at: where } : {};
    if (arrived) return { did: clip(`moved the pointer onto ${describe(at!.el)}`), ...on };
    // No real pointer in this tab: :hover follows the browser's own and no event, so the events
    // a pointer arriving fires are all there is to send. A menu the page's script opens on them
    // is open; one its stylesheet opens is not, and the answer says which this was.
    arrive(at!.el, at!.x, at!.y);
    return {
      did: clip(
        `sent hover events to ${describe(at!.el)}: a menu a script opens is open, one a stylesheet opens with :hover is not`,
      ),
      ...on,
    };
  }
  try {
    const did =
      act.do === "click"
        ? click(at!, act, arrived)
        : act.do === "type"
          ? type(act, at, arrived)
          : act.do === "drag"
            ? await drag(at!, act)
            : scroll(act, at!);
    if (act.do === "click" || act.do === "type") keep();
    return { did: clip(did), ...(where ? { at: where } : {}) };
  } catch (e) {
    // a handler of the page threw into the dispatch: the press went out, and this is what it met
    const threw = String((e as Error)?.message ?? e);
    return {
      did: clip(`pressed ${describe(at?.el ?? null)}, and the page threw: ${threw}`),
      ...(where ? { at: where } : {}),
    };
  }
}
