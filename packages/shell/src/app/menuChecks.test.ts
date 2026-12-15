import { expect, test } from "bun:test";
import { MENU_TOGGLES } from "@toyon/shared";
import { initialState, type State } from "../state/store.ts";
import { menuChecks } from "./menuChecks.ts";

const base = initialState({ clientId: "t" });
const withLayout = (layout: Partial<State["layout"]>, more: Partial<State> = {}): State => ({
  ...base,
  ...more,
  layout: { ...base.layout, ...layout },
});

test("every toggle the menu marks is named, and nothing else", () => {
  expect(Object.keys(menuChecks(base)).sort()).toEqual([...MENU_TOGGLES].sort());
});

test("a pane is marked while it is open", () => {
  expect(menuChecks(withLayout({ term: false, design: false }))).toMatchObject({ terminal: false, design: false });
  expect(menuChecks(withLayout({ term: true, design: true }))).toMatchObject({ terminal: true, design: true });
});

test("the changes panel has two keys, and the mark is on the one whose tab is showing", () => {
  expect(menuChecks(withLayout({ changes: true, changesTab: "files" }))).toMatchObject({ changes: false, files: true });
  expect(menuChecks(withLayout({ changes: true, changesTab: "changes" }))).toMatchObject({
    changes: true,
    files: false,
  });
  expect(menuChecks(withLayout({ changes: false, changesTab: "files" }))).toMatchObject({
    changes: false,
    files: false,
  });
});

test("the worktree panel is marked while it is pinned open", () => {
  expect(menuChecks({ ...base, railOpen: true }).rail).toBe(true);
  expect(menuChecks({ ...base, railOpen: false }).rail).toBe(false);
});

test("the chat panel is marked while its dock is open", () => {
  expect(menuChecks(withLayout({ chat: true })).composer).toBe(true);
  expect(menuChecks(withLayout({ chat: false })).composer).toBe(false);
});

test("full-bleed puts every panel off screen, so it alone is marked while it is on", () => {
  const open = withLayout({ chat: true, term: true, changes: true }, { railOpen: true });
  expect(Object.values(menuChecks(open)).filter(Boolean).length).toBeGreaterThan(2);
  const on = menuChecks({ ...open, zen: true });
  expect(Object.entries(on).filter(([, v]) => v)).toEqual([["zen", true]]);
});
