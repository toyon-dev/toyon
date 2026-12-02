// The note after the caret's line, who and when, and the commit the card over it names.

import type { BlameCommit, FileBlame } from "@toyon/shared";
import { ago } from "../util.ts";

/** The commit a line's blame names: null for a line the blame does not reach (a file git cannot
 * blame, or a line past its end) or one only the working tree has. */
export function blameCommit(blame: FileBlame, line: number): BlameCommit | null {
  const idx = blame.lines[line - 1];
  if (idx === undefined || idx < 0) return null;
  return blame.commits[idx] ?? null;
}

const DAY = 86_400_000;
const DAY_OF_YEAR = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const MONTH_OF_YEAR = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" });

/** When a line was committed. A count is read at a glance while it is small, "3d" or "2w"; past
 * four weeks it is arithmetic, and the note has the width a narrow row lacks, so it names the date:
 * the day while the year goes without saying, the year once it does not. */
export function blameAge(at: number): string {
  const days = (Date.now() - at) / DAY;
  if (days < 28) return ago(at);
  return (days < 365 ? DAY_OF_YEAR : MONTH_OF_YEAR).format(at);
}

/** One line of blame as the note reads it: who and when, and "not committed yet" for a line only
 * the working tree has. What the commit said is the card's, on hover. */
export function blameLine(blame: FileBlame, line: number): string | null {
  const idx = blame.lines[line - 1];
  if (idx === undefined) return null;
  if (idx < 0) return "not committed yet";
  const c = blame.commits[idx];
  if (!c) return null;
  // a commit with no author named is still a commit: its sha stands in
  return `${c.author || c.sha.slice(0, 7)}, ${blameAge(c.at)}`;
}
