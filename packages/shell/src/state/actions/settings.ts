import { type KeepAwakeMode, resolveTheme, type ThemePrefs } from "@toyon/shared";
import { clipboardOfferState, setClipboardOffer } from "../../app/clipboardOffer.ts";
import { grouped, type MenuEntry } from "../../ui/menu.ts";
import { githubLabel } from "../github.ts";
import { darkNow, type State } from "../store.ts";
import type { Deps } from "./deps.ts";

export const appearanceLabel: Record<ThemePrefs["mode"], string> = {
  dark: "dark",
  light: "light",
  system: "follow system",
  daylight: "follow daylight",
};

export const keepAwakeLabel: Record<KeepAwakeMode, string> = {
  use: "while in use",
  always: "always",
  off: "off",
};

/** browser file dialog to raw theme text (the daemon parses JSONC and converts) */
export function pickThemeFile(onText: (name: string, source: string) => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,.jsonc,application/json";
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) f.text().then((source) => onText(f.name, source));
  };
  input.click();
}

export type SettingsState = Pick<
  State,
  | "themePrefs"
  | "themes"
  | "systemDark"
  | "daylight"
  | "agents"
  | "defaultAgent"
  | "chatSide"
  | "blackGround"
  | "frame"
  | "keepAwake"
  | "github"
>;

/** What the settings card holds, as a list: the gear's right-click and the palette's settings
 * lines. A picker line carries its current value as the detail, so the menu answers "which one
 * is it now" before it is opened; `sub` says the palette comes back here on Escape. */
export function settingsItems(s: SettingsState, { sock, dispatch }: Deps): MenuEntry[] {
  const prefs = s.themePrefs;
  const themeName = (tid: string) => s.themes.find((t) => t.id === tid)?.name ?? tid;
  const clipboard = clipboardOfferState();
  return grouped([
    [
      {
        id: "theme",
        label: "theme…",
        detail: resolveTheme(prefs, s.themes, darkNow(s)).name,
        sub: true,
        onClick: () => dispatch({ a: "open", overlay: { kind: "theme", slot: "theme" } }),
      },
      {
        id: "appearance",
        topic: "theme",
        label: "light or dark…",
        detail: appearanceLabel[prefs.mode],
        sub: true,
        onClick: () => dispatch({ a: "open", overlay: { kind: "appearance" } }),
      },
    ],
    [
      {
        id: "agent",
        label: "default agent…",
        detail: s.agents.find((a) => a.id === s.defaultAgent)?.name ?? s.defaultAgent,
        sub: true,
        onClick: () => dispatch({ a: "open", overlay: { kind: "agent" } }),
      },
    ],
    [
      // two values, so the line is the switch: a press flips it and nothing opens
      {
        id: "chat-side",
        label: "chat side",
        detail: s.chatSide,
        onClick: () => dispatch({ a: "toggle-chat-side" }),
      },
      // the phone's alone: an OLED panel is the device in hand, and the desk's ground is ruled by
      // hours of reading, where black makes light text bloom
      ...(s.frame === "phone"
        ? [
            {
              id: "black-ground",
              topic: "theme",
              label: "OLED black",
              detail: s.blackGround ? "on" : "off",
              onClick: () => dispatch({ a: "toggle-black-ground" }),
            },
          ]
        : []),
      // only where the browser keeps a grant for reading the clipboard; the first press that
      // turns it on is where the browser asks
      ...(clipboard.access === "none"
        ? []
        : [
            {
              id: "clipboard-offer",
              label: "offer what is copied",
              detail: clipboard.access === "denied" ? "blocked in site settings" : clipboard.on ? "on" : "off",
              onClick: () => setClipboardOffer(!clipboard.on),
            },
          ]),
    ],
    // the daemon's own, so only where the daemon has it to offer: a Mac it can hold awake
    ...(s.keepAwake === null
      ? []
      : [
          [
            {
              id: "keep-awake",
              label: "keep awake…",
              detail: keepAwakeLabel[s.keepAwake],
              sub: true,
              onClick: () => dispatch({ a: "open", overlay: { kind: "keep-awake" } }),
            },
          ],
        ]),
    [
      {
        // what a person's saves are labelled with: asked by nothing, so this is where it is changed
        // named whole: the gear's menu shows the label alone, and "name and email" says nothing there
        id: "git-identity",
        label: "git name and email…",
        sub: true,
        onClick: () => dispatch({ a: "open", overlay: { kind: "git-identity" } }),
      },
      // The sign-in lives in that same panel, under the two fields it fills. It has a line of its
      // own because someone looking for GitHub types "github", which the line above does not hold.
      // Only where the daemon offers it.
      ...(s.github
        ? [
            {
              id: "github",
              label: "GitHub…",
              detail: githubLabel(s.github),
              sub: true,
              onClick: () => dispatch({ a: "open", overlay: { kind: "git-identity" } }),
            },
          ]
        : []),
    ],
    [
      {
        id: "theme-import",
        topic: "theme",
        label: "import a VS Code theme…",
        onClick: () => pickThemeFile((name, source) => sock?.send({ t: "import-theme", name, source })),
      },
      {
        id: "theme-rescan",
        topic: "theme",
        label: "rescan editor themes",
        onClick: () => sock?.send({ t: "rescan-themes" }),
      },
    ],
    // per-slot overrides for mismatched pairs; the picker fills both slots by family so these sit last
    [
      {
        id: "theme-dark",
        topic: "theme",
        label: "dark slot override…",
        detail: themeName(prefs.dark),
        sub: true,
        onClick: () => dispatch({ a: "open", overlay: { kind: "theme", slot: "dark" } }),
      },
      {
        id: "theme-light",
        topic: "theme",
        label: "light slot override…",
        detail: themeName(prefs.light),
        sub: true,
        onClick: () => dispatch({ a: "open", overlay: { kind: "theme", slot: "light" } }),
      },
    ],
  ]);
}
