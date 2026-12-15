import type { MenuChecks } from "@toyon/shared";
import { archivedPageOf, changesTabShown, chatChordAction, hasPage, type State } from "../state/store.ts";

/** Which of the Mac app's menu toggles are on. A panel is marked while it is on screen, which is
 * when its key would shut it (app/keys.ts): open, and not put off screen by the preview or a file
 * filling the window. The two keys of the changes panel each name a tab, and the mark follows the tab. */
export function menuChecks(s: State): MenuChecks {
  // in force only where there is a page to fill the window with
  const zen = s.zen && hasPage(s);
  const up = (open: boolean) => open && !zen;
  const tab = changesTabShown(s);
  return {
    composer: up(chatChordAction(s).a === "toggle-chat"),
    changes: up(s.layout.changes) && (tab === "changes" || archivedPageOf(s) !== null),
    files: up(s.layout.changes) && tab === "files",
    terminal: up(s.layout.term),
    rail: up(s.railOpen),
    design: up(s.layout.design),
    zen,
  };
}
