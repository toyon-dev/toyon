// What the new-project view works out for itself, apart from how it is drawn: the name a project
// gets when none was typed, whether there is anything to make yet, and why return cannot make it.

import { candidateName, projectNameError, projectNameFrom } from "@toyon/shared";
import type { NewProjectState } from "../../state/store.ts";

/** the name a project gets when the box holds something that names nothing: a picture, a file,
 * or words that are all filler */
export const UNNAMED = "project";

/** enough of an email for git to label work with; git itself checks nothing */
const EMAIL = /^[^\s@]+@[^\s@]+$/;

export function emailOk(email: string): boolean {
  return email.trim() === "" || EMAIL.test(email.trim());
}

/** The name before any numbering, and whether it was the person's own. Typed by hand it is theirs
 * and is never changed; a folder made the project where it stands keeps its name; a clone takes
 * its repository's; a project only described is named by its first telling words. Empty when
 * there is nothing yet to name. */
export function baseName(
  page: Pick<NewProjectState, "mode" | "name">,
  box: { draft: string; attached: boolean },
  cloneName: string | null,
): { name: string; typed: boolean } {
  if (page.mode === "init") return { name: page.name, typed: true };
  if (page.name.trim()) return { name: page.name.trim(), typed: true };
  if (page.mode === "clone") return { name: cloneName ?? "", typed: false };
  const told = projectNameFrom(box.draft);
  if (told) return { name: told, typed: false };
  return { name: box.draft.trim() || box.attached ? UNNAMED : "", typed: false };
}

/** The name the project will be made under. A worked-out name steps past folders that are
 * already there (`recipe-app-2`), since nobody chose it; a typed one is the person's and is
 * refused by `whyNot` instead. `exists` is what is known of the folders asked about so far. */
export function freeName(base: { name: string; typed: boolean }, exists: (name: string) => boolean | undefined) {
  if (!base.name || base.typed) return base.name;
  let n = 1;
  while (exists(candidateName(base.name, n)) === true && n < 50) n++;
  return candidateName(base.name, n);
}

/** Nothing to make a project from yet: an empty box and no name typed. Return does nothing there,
 * as it does in any empty chat box, so it is never a refusal and `whyNot` is not asked about it. */
export function nothingYet(page: Pick<NewProjectState, "mode">, name: string): boolean {
  return page.mode === "create" && !name;
}

/** why return cannot make the project yet, said under the box on the press; null when it can.
 * Asked once there is something to make (`nothingYet`). */
export function whyNot(at: {
  page: Pick<NewProjectState, "mode" | "phase">;
  name: string;
  typed: boolean;
  /** a folder by that name is already there */
  taken: boolean;
  /** the folder picked as the location is already a project */
  existing: boolean;
  /** the folder it goes in, as the page reads it out */
  where: string;
  email: string;
}): string | null {
  if (at.page.phase !== "editing") return null;
  if (at.existing) return "the folder you chose is already a project: open it, or choose another";
  if (at.page.mode === "init") return emailOk(at.email) ? null : "that email is not an address";
  if (!at.name) return "that address names no project";
  const bad = projectNameError(at.name);
  if (bad) return bad;
  if (at.taken && at.typed) return `${at.where} already has a folder called ${at.name}`;
  return emailOk(at.email) ? null : "that email is not an address";
}
