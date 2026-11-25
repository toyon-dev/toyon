// The shell's prose face, as a choice. Inter is the token's own value (styles/tokens.css) and the
// default; a pick writes another stack over it on the root, where every --type-ui-* composes it.
// A shipped face is an @font-face in tokens.css whose file the browser fetches only once a rule
// asks for the family, so the faces nobody picked cost no download. A named face is whatever the
// device has under that name, and the device's own face stands behind every pick for the glyphs
// a file does not carry and for a name the device does not have. The pick is kept in this
// browser alone: which faces a device has is the device's.

import { useSyncExternalStore } from "react";
import { STORAGE } from "../state/keys.ts";

/** the token the whole prose ramp is built on; every --type-ui-* composes it */
const TOKEN = "--face-ui";

/** the device's own face: the name every browser resolves, then the older Apple one */
const SYSTEM = 'system-ui, -apple-system, "Segoe UI", sans-serif';

interface Face {
  id: string;
  label: string;
  /** what the row says beside the name, where the name alone leaves a question open */
  hint?: string;
  /** a family the shell ships, declared in tokens.css */
  shipped?: string;
  /** families the device may have, by name, most wanted first */
  named?: string;
}

/** the token's own stack, untouched */
const DEFAULT = "inter";

const FACES: readonly Face[] = [
  { id: DEFAULT, label: "Inter", hint: "the default" },
  { id: "overused-grotesk", label: "Overused Grotesk", shipped: "Overused Grotesk" },
  { id: "geist", label: "Geist", shipped: "Geist" },
  { id: "public-sans", label: "Public Sans", shipped: "Public Sans" },
  { id: "roboto", label: "Roboto", shipped: "Roboto" },
  { id: "system", label: "system", hint: "this device's own" },
  { id: "helvetica", label: "Helvetica", hint: "if this device has it", named: "Helvetica, Arial" },
  { id: "verdana", label: "Verdana", hint: "if this device has it", named: "Verdana" },
];

export const UI_FACE_IDS: readonly string[] = FACES.map((f) => f.id);

const faceOf = (id: string) => FACES.find((f) => f.id === id);

export function uiFaceLabel(id: string): string {
  return faceOf(id)?.label ?? "Inter";
}

export function uiFaceHint(id: string): string | undefined {
  return faceOf(id)?.hint;
}

/** every family the list names as shipped, for the test that holds each to an @font-face */
export const SHIPPED_UI_FAMILIES: readonly string[] = FACES.flatMap((f) => (f.shipped ? [f.shipped] : []));

/** the stack a pick puts on the root, or null for the default, which leaves the token alone */
export function uiFaceStack(id: string): string | null {
  const face = faceOf(id);
  if (!face || face.id === DEFAULT) return null;
  if (face.shipped) return `"${face.shipped}", ${SYSTEM}`;
  return face.named ? `${face.named}, ${SYSTEM}` : SYSTEM;
}

function stored(): string {
  try {
    const v = localStorage.getItem(STORAGE.uiFace);
    return v && UI_FACE_IDS.includes(v) ? v : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

function persist(id: string) {
  try {
    if (id === DEFAULT) localStorage.removeItem(STORAGE.uiFace);
    else localStorage.setItem(STORAGE.uiFace, id);
  } catch {}
}

let pick = typeof localStorage === "undefined" ? DEFAULT : stored();
const listeners = new Set<() => void>();

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function uiFaceNow(): string {
  return pick;
}

export function useUiFace(): string {
  return useSyncExternalStore(subscribe, () => pick);
}

function write(id: string) {
  const stack = uiFaceStack(id);
  const root = document.documentElement;
  if (stack) root.style.setProperty(TOKEN, stack);
  else root.style.removeProperty(TOKEN);
}

let seq = 0;

/** Switch the shell's prose face. The pick shows in the menus at once; the token moves only once
 * a shipped face's file is in, so no frame is drawn in the fallback and then redrawn. A file
 * that does not arrive (offline) still takes the pick: its stack falls through to the device's
 * own face until the file can be fetched. */
export async function setUiFace(id: string): Promise<void> {
  const mine = ++seq;
  pick = UI_FACE_IDS.includes(id) ? id : DEFAULT;
  persist(pick);
  for (const l of listeners) l();
  const family = faceOf(pick)?.shipped;
  if (family) {
    try {
      await document.fonts.load(`400 13px "${family}"`);
    } catch {
      // the stack below still names the family, and the browser fetches again when it can
    }
    // a later pick has moved on; its own write is the one that counts
    if (mine !== seq) return;
  }
  write(pick);
}

/** at boot, before the first paint: the face this browser was reading the shell in. Written
 * without waiting for a file, so the first frame is already set in the pick's stack and the
 * face swaps in under it the way the default does. */
export function restoreUiFace(): void {
  if (pick !== DEFAULT) write(pick);
}
