import { describe, expect, test } from "bun:test";
import { CHORD_LABELS, CHORDS, chordKeydown, MENU_TOGGLES, matchChord } from "@toyon/shared";
import {
  accelerator,
  daemonItems,
  menuLabel,
  menuTemplate,
  pageMenuTemplate,
  readChecks,
  SYSTEM_EDIT_ITEMS_OFF,
} from "./menu.ts";

const entries = menuTemplate().flatMap((s) => s.items);
const chords = entries.filter((e) => e.kind === "chord");

/** the keys the system roles in the template take for themselves */
const ROLE_KEYS = ["Cmd+Z", "Cmd+Shift+Z", "Cmd+X", "Cmd+C", "Cmd+V", "Cmd+A", "Cmd+Q", "Cmd+H", "Cmd+M", "Cmd+0"];

describe("menuTemplate", () => {
  test("every chord item names a chord the shell has, and a key that reaches it", () => {
    for (const e of chords) {
      expect(CHORDS.some((c) => c.id === e.id)).toBe(true);
      expect(matchChord(chordKeydown(e.id)!)?.id).toBe(e.id);
    }
  });

  test("no key is given to two items, or taken from a system role", () => {
    const keys = entries.flatMap((e) =>
      (e.kind === "chord" || e.kind === "act") && e.accelerator ? [e.accelerator] : [],
    );
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(ROLE_KEYS).not.toContain(k);
  });

  test("reloading the shell has the key a browser tab reloads it with", () => {
    expect(entries.find((e) => e.kind === "act" && e.act === "reload-shell")).toMatchObject({
      accelerator: "Cmd+Shift+R",
    });
  });

  test("the keys the shell owns are not handed to the system's reload and close", () => {
    const roles = entries.flatMap((e) => (e.kind === "role" ? [e.role] : []));
    expect(roles).not.toContain("reload");
    expect(roles).not.toContain("forceReload");
    expect(roles).not.toContain("close");
  });
});

describe("the menus follow the shortcuts card", () => {
  const sectionsOf = (label: string) =>
    (menuTemplate().find((s) => s.label === label)?.items ?? []).flatMap((e) =>
      e.kind === "chord" ? [CHORD_LABELS[e.id].section] : [],
    );

  test("a key is under the same word in the menu bar as on the card", () => {
    expect(new Set(sectionsOf("Find"))).toEqual(new Set(["Find"]));
    expect(new Set(sectionsOf("Preview"))).toEqual(new Set(["Preview"]));
    expect(new Set(sectionsOf("View"))).toEqual(new Set(["Panels"]));
    // File is the card's Worktrees, with the key that closes a pane
    expect(new Set(sectionsOf("File"))).toEqual(new Set(["Worktrees", "Panels"]));
    expect(sectionsOf("Edit")).toEqual([]);
  });

  test("no chord a text field keeps is named: the menu would take the key from the field", () => {
    for (const e of chords) expect(CHORDS.find((c) => c.id === e.id)?.textKeeps).toBeUndefined();
  });
});

describe("the marks beside the toggles", () => {
  test("each toggle is one item, and no other item takes a mark", () => {
    const marked = chords.filter((e) => e.check).map((e) => e.id);
    expect([...marked].sort()).toEqual([...MENU_TOGGLES].sort());
  });

  test("what the shell says is read whole or not at all", () => {
    const on = Object.fromEntries(MENU_TOGGLES.map((id) => [id, id === "terminal"]));
    expect(readChecks(on)).toEqual(on as ReturnType<typeof readChecks>);
    expect(readChecks({ ...on, more: true })).toEqual(on as ReturnType<typeof readChecks>);
    expect(readChecks({ ...on, terminal: "yes" })).toBeNull();
    expect(readChecks({ terminal: true })).toBeNull();
    expect(readChecks(null)).toBeNull();
    expect(readChecks("terminal")).toBeNull();
  });
});

describe("pageMenuTemplate", () => {
  const page = pageMenuTemplate({ commandLine: true }).flatMap((s) => s.items);

  test("none of the shell's chords: a key pressed over a page would act on the shell behind it", () => {
    expect(page.filter((e) => e.kind === "chord")).toEqual([]);
  });

  test("close and reload are the system's there, for the page in front", () => {
    const roles = page.flatMap((e) => (e.kind === "role" ? [e.role] : []));
    expect(roles).toContain("close");
    expect(roles).toContain("reload");
  });

  test("the app's own items stay: updates, start, stop and quit", () => {
    const acts = page.flatMap((e) => (e.kind === "act" ? [e.act] : []));
    for (const act of ["check-updates", "restart-update", "install-cli", "start", "stop-quit", "logs"] as const) {
      expect(acts).toContain(act);
    }
    // these two act on the shell's window, which is not the one in front
    expect(acts).not.toContain("reload-shell");
    expect(acts).not.toContain("devtools");
  });
});

describe("updates in the menu", () => {
  const acts = entries.flatMap((e) => (e.kind === "act" ? [e] : []));

  test("a check is always offered, and the restart only once the app has something to install", () => {
    expect(acts.find((e) => e.act === "check-updates")?.hidden).toBeUndefined();
    expect(acts.find((e) => e.act === "restart-update")?.hidden).toBe(true);
  });
});

describe("start and stop in the menu", () => {
  const app = menuTemplate()[0]?.items ?? [];
  const at = (act: string) => app.findIndex((e) => e.kind === "act" && e.act === act);

  test("they share one place: start is not shown until Toyon is found stopped, and sits on stop", () => {
    expect(app[at("start")]).toMatchObject({ hidden: true });
    expect(app[at("stop-quit")]).not.toHaveProperty("hidden");
    expect(at("stop-quit")).toBe(at("start") + 1);
  });

  test("one of the two is shown, never both and never neither", () => {
    expect(daemonItems(true)).toEqual({ start: false, "stop-quit": true });
    expect(daemonItems(false)).toEqual({ start: true, "stop-quit": false });
  });
});

describe("what macOS adds to a menu by itself", () => {
  const both = [menuTemplate(), pageMenuTemplate()];

  test("full screen is one item of the app's own, never the role macOS doubles", () => {
    for (const sections of both) {
      const items = sections.flatMap((s) => s.items);
      expect(items.filter((e) => e.kind === "role" && e.role === "togglefullscreen")).toEqual([]);
      expect(items.filter((e) => e.kind === "act" && e.act === "fullscreen")).toHaveLength(1);
    }
  });

  test("the Edit menu's extras are turned off, and the emoji picker keeps its key", () => {
    expect(Object.keys(SYSTEM_EDIT_ITEMS_OFF).sort()).toEqual([
      "NSAutoFillSystemInsertMenuEnabled",
      "NSDisabledCharacterPaletteMenuItem",
      "NSDisabledDictationMenuItem",
    ]);
    for (const sections of both) {
      const edit = sections.find((s) => s.role === "editMenu")?.items ?? [];
      expect(edit.find((e) => e.kind === "act" && e.act === "emoji")).toMatchObject({
        accelerator: "Ctrl+Cmd+Space",
        hidden: true,
      });
    }
  });
});

describe("the help menu", () => {
  const help = menuTemplate().find((s) => s.role === "help")?.items ?? [];

  test("the manual, the notes, the source, a place to report, and the logs", () => {
    expect(help.flatMap((e) => (e.kind === "act" ? [e.act] : []))).toEqual(["help", "notes", "repo", "report", "logs"]);
  });
});

describe("the command line tool in the menu", () => {
  const acts = (commandLine: boolean) =>
    menuTemplate({ commandLine }).flatMap((s) => s.items.flatMap((e) => (e.kind === "act" ? [e.act] : [])));

  test("offered only when the app says its place is one a link can point at", () => {
    expect(acts(false)).not.toContain("install-cli");
    expect(acts(true)).toContain("install-cli");
  });

  test("it sits with the app's own upkeep, after the update items", () => {
    const all = acts(true);
    expect(all.indexOf("install-cli")).toBe(all.indexOf("restart-update") + 1);
  });
});

describe("accelerator", () => {
  test("spells a chord the way Electron reads one", () => {
    expect(accelerator("quick-open")).toBe("Cmd+P");
    expect(accelerator("commands")).toBe("Cmd+Shift+P");
    expect(accelerator("keys")).toBe("Cmd+,");
    expect(accelerator("back")).toBe("Cmd+[");
    expect(accelerator("panel-tab-next")).toBe("Alt+Right");
  });

  test("a new worktree shows the key only an app window is given", () => {
    expect(accelerator("new")).toBe("Cmd+N");
  });
});

describe("menuLabel", () => {
  test("the shell's wording in a menu's case", () => {
    expect(menuLabel("new")).toBe("New Worktree");
    expect(menuLabel("search")).toBe("Search in Files");
    expect(menuLabel("reload")).toBe("Reload Preview");
    expect(menuLabel("refs")).toBe("Open Branch or PR");
    expect(menuLabel("composer")).toBe("Chat Panel");
  });
});
