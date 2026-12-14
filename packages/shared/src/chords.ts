// The keyboard chords, once. The shell's key handler, the bridge's forwarder (chords pressed
// while the preview has focus), the shortcuts card and the palette hints all derive from this
// table, so a chord can't be handled in one place and forgotten in another.
//
// Dependency-free on purpose: the bridge bundle imports this file.

export type ChordId =
  | "quick-open"
  | "commands"
  | "search"
  | "chats"
  | "changes"
  | "files"
  | "panel-tab-prev"
  | "panel-tab-next"
  | "composer"
  | "rail"
  | "keys"
  | "pick"
  | "inspect"
  | "zen"
  | "new"
  | "terminal"
  | "design"
  | "term-tab"
  | "worktree"
  | "wt-prev"
  | "wt-next"
  | "wt-unseen-prev"
  | "wt-unseen-next"
  | "wt-back"
  | "wt-forward"
  | "wt-archive"
  | "mark-unread"
  | "project"
  | "refs"
  | "routes"
  | "reload"
  | "back"
  | "forward"
  | "close";

/** what the shell knows about the browser it runs in; each flag can swap an advertised key */
export interface ChordEnv {
  firefox?: boolean;
  /** the Mac app's window, which hands the page keys every browser tab keeps */
  app?: boolean;
}

export interface Chord {
  id: ChordId;
  /** the key as KeyboardEvent.key, lower-case for letters; "1-9" for the worktree switcher */
  key: string;
  shift?: boolean;
  /** bound and advertised as ⌃ rather than ⌘: for keys macOS takes before a browser sees them (⌘`
   * cycles windows), where every editor settled on the ⌃ form. ⌘ still counts when it does arrive
   * (an installed app window with nothing to cycle to). */
  ctrl?: true;
  /** bound and advertised as ⌥ with no ⌘: the rail's modifier. An arrow or ⌫ types nothing under
   * it, so ⌥↑/↓ can be the next-and-previous pair the way it is in Slack. A letter under ⌥ is how
   * macOS types a symbol or starts an accent (⌥U begins an umlaut), so the browser reports "Dead"
   * or the symbol rather than the letter, and a lettered ⌥ row is matched on the physical key;
   * every text field keeps it (`textKeeps`), since there it is the accent it always was. ⌥ with
   * ⌘ is Monaco's cursor family and never ours. */
  alt?: true;
  /** the same chord again on ⌃, with a key and ⇧ of its own: ⌃Tab and ⌃⇧Tab walk the worktrees
   * the way they walk a terminal's tabs. Every browser tab takes ⌃Tab before the page; the
   * Mac app's window has no tabs and hands it over, so that is where it is advertised.
   * `hostOnly` leaves the alias to a guest keyboard (a terminal, a previewed page) that already has
   * a use for it, the way Zed's terminal keeps ⌃R. */
  ctrlAlias?: { key: string; shift?: true; hostOnly?: true };
  /** the same chord again on ⌘⇧, for keys of its own: ⌘⇧[ and ⌘⇧] step through tabs in iTerm2,
   * Ghostty and every editor. Both spellings of a bracket are listed because with ⇧ held a browser
   * may report the shifted character, and the bridge forwards only `key`. A browser tab keeps both
   * for its own tabs, so like ⌃Tab they reach the page in an installed app. A letter is listed once:
   * the matcher lower-cases it. Never advertised. */
  cmdShiftAlias?: string[];
  /** other ⌘ keys that fire the same chord: ⌘N for new-worktree because it is the muscle-memory
   * key, though only the Mac app lets the page see it (Chrome tabs, Safari and Firefox all
   * take ⌘N as new window before the page). */
  aliases?: string[];
  /** a key with no modifier at all that fires the same chord: F1 for the palette, as in VS Code and
   * Cursor, and the key Firefox users are shown because Firefox owns ⌘⇧P. */
  bareAlias?: string;
  /** a focused text field keeps the chord: ⌥←/→ is a word jump in every field, editor and shell */
  textKeeps?: true;
  /** a field with nothing in it gives the chord up after all: the key has no text to act on there */
  emptyGives?: true;
}

export const CHORDS: readonly Chord[] = [
  { id: "quick-open", key: "p" },
  {
    id: "commands",
    key: "p",
    shift: true,
    bareAlias: "F1",
  },
  { id: "search", key: "f", shift: true },
  // ⌘G searches every chat in the project, Slack's pair: ⌘F finds in what is on screen, and ⌘G
  // looks through all of them. ⌘F is not a chord: a surface that is a document of its own answers
  // it in place (Monaco for a file, the markdown preview for a rendered one, the terminal for its
  // scrollback), and from the chrome it means the conversation. It stays the browser's in a pane
  // with no find of its own and in the previewed page. A focused Monaco keeps ⌘G as find-next
  // (app/keys.ts), and so does an open find box while it has the keyboard.
  { id: "chats", key: "g" },
  // ⌘B is the panel with your files in VS Code, Cursor and Zed, whichever side it stands on here.
  // ⌃⇧G is the git panel in VS Code and Zed and stays a hidden alias for the hand that knows it.
  // Both open the panel on its changes tab, whichever tab it was left on.
  { id: "changes", key: "b", ctrlAlias: { key: "g", shift: true } },
  // ⌘⇧E is the file tree's key in VS Code, Cursor and Zed, and here it opens the same panel on its
  // files tab
  { id: "files", key: "e", shift: true },
  // ⌥←/→ walk the panel's tabs the way ⌥↑/↓ walk the worktrees beside it. Anywhere text is typed
  // (the composer, the commit box, the editor, the terminal, a field on the page) keeps it as the
  // word jump it is there; an empty field has no word to jump over, so there the pair walks, as
  // ⌘←/→ and ⌥⌫ do.
  { id: "panel-tab-prev", key: "ArrowLeft", alt: true, textKeeps: true, emptyGives: true },
  { id: "panel-tab-next", key: "ArrowRight", alt: true, textKeeps: true, emptyGives: true },
  // ⌘L is Cursor's key for the chat, so it is the one a hand already reaches for, and the chat's only
  // chord: it opens the panel with the caret in the box, and shuts a panel that is open
  // (app/keys.ts). From the editor it brings the selection along as Cursor's does (the editor
  // answers it there, since Monaco keeps the key). A tab may lose it to the address bar, an
  // installed app always sees it.
  { id: "composer", key: "l" },
  // ⌘⇧K next to ⌘K: one makes a worktree, the other shows the panel of them. No alias: ⌘⇧L was
  // one, and it is add-to-chat in Cursor and select-all-matches in VS Code and Zed, so it caught
  // a reflex meant for something else. The rail is walked without opening it (⌥↑/↓, ⌘1-9), and
  // the palette and the bar button reach the toggle where the key does not.
  { id: "rail", key: "k", shift: true },
  // ⌘, is the macOS preferences key, and unlike ⌘N/⌘T/⌘W a page may preempt it in a tab as
  // well as in an installed app, so it is ours everywhere. ⌘/ is deliberately not bound: it is
  // toggle-comment in Monaco (and every editor), and the shell listens on window.
  { id: "keys", key: "," },
  // ⌘J is the bottom panel in VS Code, Cursor and Zed, and the terminal is what lives there. ⌃` is
  // their terminal key as well and stays for the hand that knows it; a page reaches it from a tab
  // and an app window alike, where ⌘` never arrives (macOS cycles windows with it).
  { id: "terminal", key: "j", ctrlAlias: { key: "`" } },
  { id: "design", key: "d" },
  // a focused xterm swallows nearly everything, so tab cycling needs a chord matchChord catches
  { id: "term-tab", key: "`", ctrl: true, shift: true },
  { id: "pick", key: "e" },
  // ⌘I is the same picker with the source as the click and ⌥ back to the chat: ⌘E adds an element
  // to the message, ⌘I jumps to its code, a key short of the browser's ⌘⌥I
  { id: "inspect", key: "i" },
  { id: "zen", key: "." },
  {
    id: "new",
    key: "k",
    aliases: ["n"],
  },
  { id: "worktree", key: "1-9" },
  // ⌥↑/↓ walk the rail the way ⌥↑/↓ walk Slack's channels, ⌃Tab and ⌘⇧[/] the way they walk a
  // terminal's tabs; ⌘1-9 jumps by position. A focused Monaco hands ⌥↑/↓ over as well: Editor.tsx
  // unbinds its move-line so the walk is the same key from inside the editor.
  {
    id: "wt-prev",
    key: "ArrowUp",
    alt: true,
    ctrlAlias: { key: "Tab", shift: true },
    cmdShiftAlias: ["[", "{"],
  },
  { id: "wt-next", key: "ArrowDown", alt: true, ctrlAlias: { key: "Tab" }, cmdShiftAlias: ["]", "}"] },
  // ⌥⇧↑/↓ is Slack's next-unread: the nearest worktree whose agent is waiting on you, else the
  // nearest with a turn nobody has looked at, else the nearest still working, and the walk's end
  // (main, the draft) when the rail is quiet. Down is on the shortcuts card; up is for the hand
  // that already knows it.
  { id: "wt-unseen-prev", key: "ArrowUp", alt: true, shift: true },
  { id: "wt-unseen-next", key: "ArrowDown", alt: true, shift: true },
  // ⌘←/→ step back and forward through the worktrees that were viewed, in the order they were
  // chosen, the way Slack's pair walks the channels you were in; ⌥↑/↓ walk the rail's order, this
  // walks yours. In a field the pair is the caret's jump to the line's ends and stays so while there
  // is a line; an empty field has no ends to jump to, and the composer holds the caret whenever a
  // worktree is on screen, so there the pair steps, as Slack's empty box lets its pair act. A step
  // lands the caret in that worktree's composer, draft and all, and a run that started keeps
  // stepping while ⌘ stays held (app/keys.ts), so a draft on the way does not stop it. In zen the
  // pair is the page's own back and forward instead (ZEN_ALIAS).
  { id: "wt-back", key: "ArrowLeft", textKeeps: true, emptyGives: true },
  { id: "wt-forward", key: "ArrowRight", textKeeps: true, emptyGives: true },
  // ⌥⌫ archives the worktree on screen, the one ⌥↑/↓ just walked to: the same modifier, and the
  // key that takes a thing away. It asks first when the row has work, as the menu's line does.
  // Where there is a word to delete it stays the word delete, the way ⌥←/→ stay the word jump. An
  // empty field has none, and the composer holds the caret whenever a worktree is on screen, so
  // there the key is the archive: kept for every field, it would only ever fire from a menu.
  // ⌘⌫ is not bound: it deletes to the line's start in a field and moves to the trash in Finder,
  // and a reflex for either landing on a worktree is the wrong surprise.
  { id: "wt-archive", key: "Backspace", alt: true, textKeeps: true, emptyGives: true },
  // ⌥U puts the unseen ring back on the worktree on screen, to come back to: the rail's modifier
  // again, beside ⌥↑/↓ and ⌥⌫, rather than Mail's ⌘⇧U. Under ⌥ the letter is a dead key on macOS,
  // so it is matched on the physical key, and a field keeps it as the umlaut it starts there.
  { id: "mark-unread", key: "u", alt: true, textKeeps: true },
  // ⌘O is "Open..." in VS Code on macOS and in vscode.dev, which takes it from the browser's own
  // open-file dialog the same way. ⌘⇧O opens it too. It is go-to-symbol in VS Code and Monaco, and a
  // focused editor still answers it that way, because Monaco stops the keydown for a key it binds.
  // ⌃R is open-recent in VS Code and Zed, and reverse history search in every shell, so a focused
  // terminal keeps it, and so does a previewed page, which may be a terminal of its own.
  { id: "project", key: "o", ctrlAlias: { key: "r", hostOnly: true }, cmdShiftAlias: ["o"] },
  // ⌘⇧G: G for git, the work elsewhere, a branch or a PR. A browser only uses it as find-previous
  // while its find bar is open, which a page may preempt; every other ⌘⇧ letter that reads as
  // "git" or "branch" is taken before the page sees it
  { id: "refs", key: "g", shift: true },
  // U for URL: the address bar's list, since ⌘L is the chat's and ⌘G searches the chats. Only Firefox has
  // a use for ⌘U (view source); Monaco's cursor-undo on it is unbound (Editor.tsx).
  { id: "routes", key: "u" },
  // ⌘R reloads the preview, the frame the hand is looking at, not the shell around it, and with
  // that app down it asks the daemon for the app again. ⌘⇧R is left to the browser: its hard reload
  // takes the shell and every preview with it, which is what the bigger reload should mean. Where
  // nothing on screen could be a preview (a chat in the centre, an archived page) the shell lets
  // ⌘R through to the browser (app/keys.ts). An installed app always hands ⌘R over; a tab may keep it.
  { id: "reload", key: "r" },
  // ⌘[/] are the browser's second back and forward pair (Safari and Chrome both offer it beside
  // ⌘←/→, which here walk the worktrees), and with a preview up they step that frame, the page the
  // hand is looking at, the same way ⌘R reloads it. Left to the browser they walk the tab's joint
  // history, which is the preview's entries and then the shell's own, so a press with nothing
  // behind the frame would take the tab out of the shell. With no preview up they are the
  // browser's (app/keys.ts). Next to ⌘⇧[/], the rail walk, the layout is Chrome's own: ⇧ for the
  // tabs, none for the page. A focused Monaco keeps them as indent and outdent, since it stops the
  // keys it binds before the window hears them.
  { id: "back", key: "[" },
  { id: "forward", key: "]" },
  // ⌘W closes the bottom pane Escape would (app/keys.ts), and keeps the window. In an installed app
  // the browser would close the window on it, and the hand that presses it there was closing a
  // terminal tab or an editor tab the way iTerm and VS Code taught it; the daemon keeps every agent
  // and process, so nothing is lost, but the shell is a dock click away for nothing gained. The row
  // also makes the bridge forward it from a focused preview instead of letting that frame's ⌘W
  // close the window. A browser tab takes ⌘W before the page sees it, and the shell lets it
  // through in one that does not, so the chord is only ever live in an installed app. ⌘Q stays the
  // app menu's: no key event reaches the page, and quitting is what it says. Never advertised.
  { id: "close", key: "w" },
];

/** the chords that still act in zen, where the preview owns the keyboard: the one that leaves
 * zen, ⌘W, which with the panes off screen only keeps the app's window where it is, and the two
 * back/forward pairs, which left to the browser could walk the tab out of the shell. Both pairs
 * mean the page's history there (ZEN_ALIAS). */
export const ZEN_CHORDS: ReadonlySet<ChordId> = new Set<ChordId>([
  "zen",
  "close",
  "back",
  "forward",
  "wt-back",
  "wt-forward",
]);

export type ChordMatch = { id: Exclude<ChordId, "worktree"> } | { id: "worktree"; digit: number };

/** What a chord means in zen when it means something else there: ⌘←/→ are the page's own back and
 * forward, the browser reflex for an app filling the window, rather than the viewed-worktree walk,
 * whose rail peek and composer are off screen with nothing to show a step. Zen is a mode the hand
 * chose and the whole screen shows, so unlike a focus the meaning can turn on it. Applied by the
 * shell once zen is in force (app/keys.ts); the bridge forwards the chord as pressed. */
const ZEN_ALIAS: Partial<Record<ChordId, Exclude<ChordId, "worktree">>> = {
  "wt-back": "back",
  "wt-forward": "forward",
};

export function zenChord(m: ChordMatch | null): ChordMatch | null {
  if (!m || m.id === "worktree") return m;
  const to = ZEN_ALIAS[m.id];
  return to ? { id: to } : m;
}

/** Normalised chord detection for a keydown: ⌘ (no ⌃/⌥) for most rows, ⌃ alone for the rows that
 * ask for it and for a row's ⌃ alias, ⌘⇧ for a row's ⌘⇧ alias, ⌥ alone for the ⌥ rows (a lettered
 * one by its `code`, since macOS reports the key as "Dead" or a symbol), no modifier at all for a
 * row's bare alias; letters case-insensitive so a browser that reports "F" for ⌘⇧F and one that
 * reports "f" agree; shift must match the table exactly (⌘⇧B is not ⌘B). `guest` is a keydown from
 * a keyboard with uses of its own (a terminal, a previewed page), which keeps every `hostOnly`
 * alias. */
export function matchChord(
  e: {
    key: string;
    metaKey: boolean;
    shiftKey: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    code?: string;
  },
  { guest = false }: { guest?: boolean } = {},
): ChordMatch | null {
  if (e.altKey) {
    if (e.metaKey || e.ctrlKey) return null;
    const c = CHORDS.find(
      (c) =>
        c.alt &&
        !!c.shift === e.shiftKey &&
        (c.key === e.key || (c.key.length === 1 && e.code === `Key${c.key.toUpperCase()}`)),
    );
    return c && c.id !== "worktree" ? { id: c.id } : null;
  }
  // a bare key is the kind a program in the terminal or a previewed page binds itself (F1 is help
  // in most of them), so a guest keyboard keeps every bare alias
  if (!e.metaKey && !e.ctrlKey) {
    if (e.shiftKey || guest) return null;
    const c = CHORDS.find((c) => c.bareAlias === e.key);
    return c && c.id !== "worktree" ? { id: c.id } : null;
  }
  if (!!e.ctrlKey === e.metaKey) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.metaKey && !e.shiftKey && key >= "1" && key <= "9") return { id: "worktree", digit: Number(key) };
  for (const c of CHORDS) {
    if (c.id === "worktree") continue;
    const a = c.ctrlAlias;
    if (a && e.ctrlKey && a.key === key && !!a.shift === e.shiftKey && !(guest && a.hostOnly)) return { id: c.id };
    if (e.metaKey && e.shiftKey && c.cmdShiftAlias?.includes(key)) return { id: c.id };
    if (c.alt) continue;
    // a ⌘ row never fires on ⌃; a ⌃ row fires on either
    if ((e.ctrlKey && !c.ctrl) || !!c.shift !== e.shiftKey) continue;
    if (c.key === key || c.aliases?.includes(key)) return { id: c.id };
  }
  return null;
}

/** the event the Mac app's menu sends into the page for a chord: `detail` is a `ChordMenuPress` */
export const APP_CHORD_EVENT = "toyon:chord";

/** A press on a menu item that names a chord. `byKey`: the menu's own key equivalent fired it and
 * not a pointer, so the page may have seen the same keydown already. */
export interface ChordMenuPress {
  id: ChordId;
  byKey: boolean;
}

/** The keydown that means a chord, as `matchChord` reads one: what a menu press is turned back
 * into, so it meets the same handler and the same gates as the key. Null for the worktree digits,
 * which are nine keys and no one chord. */
export function chordKeydown(id: ChordId): {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
} | null {
  if (id === "worktree") return null;
  const c = chordOf(id);
  return { key: c.key, metaKey: !c.alt && !c.ctrl, ctrlKey: !!c.ctrl, altKey: !!c.alt, shiftKey: !!c.shift };
}

/** ⌘S, ⌘⇧S, and their ⌃ forms on Linux: the browser's Save Page As, a Finder sheet over the whole
 * app. Not a chord: it has no verb of its own outside the editor, where Monaco binds save-now and
 * stops the key before the window sees it. Elsewhere only the browser's default is cancelled
 * (app/keys.ts, the bridge's forwarder), so a previewed app that binds ⌘S itself still hears it. */
export function isBrowserSave(e: { key: string; metaKey: boolean; ctrlKey?: boolean; altKey?: boolean }): boolean {
  if (e.altKey || e.key.toLowerCase() !== "s") return false;
  return !!e.ctrlKey !== e.metaKey;
}

export function chordOf(id: ChordId): Chord {
  const c = CHORDS.find((x) => x.id === id);
  if (!c) throw new Error(`unknown chord ${id}`);
  return c;
}

/** the ⌘N chord that reaches worktree i of count, if any: ⌘1–8 by position, ⌘9 always the last one */
export function worktreeChord(i: number, count: number): string | undefined {
  if (i === count - 1) return "⌘9";
  return i < 8 ? `⌘${i + 1}` : undefined;
}

/** ⌘9 is the last worktree (macOS tab convention); ⌘1–8 by position */
export function worktreeIndex(digit: number, count: number): number | null {
  if (count === 0) return null;
  if (digit === 9) return count - 1;
  return digit - 1 < count ? digit - 1 : null;
}

/** the keyboard is in something text is typed into: a field, a textarea (Monaco's and xterm's
 * included) or an editable element. Structural, so the daemon can import this file without the DOM. */
export function isTyping(el: unknown): boolean {
  const e = el as { tagName?: string; isContentEditable?: boolean; type?: string } | null;
  if (!e?.tagName) return false;
  if (e.isContentEditable || e.tagName === "TEXTAREA") return true;
  return e.tagName === "INPUT" && !["button", "checkbox", "radio", "range", "submit", "reset"].includes(e.type ?? "");
}

/** a plain field holding no text. The editor and the terminal type through a textarea that is
 * always empty while the text lives elsewhere, so theirs never counts. */
export function isEmptyField(el: unknown): boolean {
  const e = el as { tagName?: string; value?: unknown; closest?: (sel: string) => unknown } | null;
  if (e?.tagName !== "TEXTAREA" && e?.tagName !== "INPUT") return false;
  return e.value === "" && !e.closest?.(".monaco-editor, .xterm");
}

/** the focused element keeps this chord for its own text */
export function fieldKeeps(id: ChordId, el: unknown): boolean {
  const c = chordOf(id);
  return !!c.textKeeps && isTyping(el) && !(c.emptyGives && isEmptyField(el));
}
