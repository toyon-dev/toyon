// `toyon` in a terminal for a person who has the Mac app. The app makes the link once, without
// asking, the first time it starts: only where that takes no password and no `toyon` is on the
// PATH already. Install Command Line Tool in the menu does the same on a press and says what
// happened, which is how a person gets the line to paste where a password is needed.
// The link itself is made by `toyon link` (packages/cli/src/link.ts), which knows the person's
// login PATH; this is when it is tried and the words for each result.

import type { LinkOutcome } from "@toyon/shared/cli-link";
import type { Build } from "./runtime.ts";

/** Whether the item is in the menu. The link points into this bundle, so it is offered only from
 * a copy that stays where it is: not a build out of a checkout, and not an app still on its disk
 * image or in the hidden folder macOS runs a download from, whose path goes away. */
export function linkOffered(build: Build, packaged: boolean, inApplications: boolean): boolean {
  return packaged && !build.dev && !build.smoke && inApplications;
}

export interface LinkOnceDeps {
  offered: boolean;
  /** this copy of the app has tried before, on any earlier start */
  tried: () => boolean;
  mark: () => void;
  make: () => Promise<LinkOutcome | null>;
  log: (line: string) => void;
}

/** The link, made once on the app's first start and never tried again: a person who removes it
 * afterwards keeps it removed. It is marked as tried before it is made, so a start that dies
 * halfway is not a reason to try on every start after. */
export async function linkOnce(d: LinkOnceDeps): Promise<void> {
  if (!d.offered || d.tried()) return;
  d.mark();
  const out = await d.make();
  const where = out && "path" in out ? ` at ${out.path}` : "";
  d.log(`toyon command: ${out ? out.kind : "not made"}${where}`);
}

const KINDS = new Set(["made", "already", "moved", "foreign", "manual"]);

/** the result `toyon link` printed, or null when it printed none (it failed, and said why) */
export function readOutcome(stdout: string): LinkOutcome | null {
  const line = stdout.trim().split("\n").pop() ?? "";
  try {
    const out = JSON.parse(line) as { kind?: unknown };
    return typeof out.kind === "string" && KINDS.has(out.kind) ? (out as LinkOutcome) : null;
  } catch {
    return null; // not JSON: an error line, or nothing
  }
}

export interface LinkDialog {
  message: string;
  detail: string;
  /** a line for the person to paste into Terminal, offered behind a Copy button */
  copy: string | null;
}

const AGAIN = "then choose Install Command Line Tool again";

export function linkDialog(out: LinkOutcome): LinkDialog {
  switch (out.kind) {
    case "made":
      return {
        message: "The toyon command is installed",
        detail: `It is at ${out.path}. Open a new Terminal window and run toyon in a project's folder.`,
        copy: null,
      };
    case "already":
      return {
        message: "The toyon command is already installed",
        detail: `${out.path} runs the Toyon in this app.`,
        copy: null,
      };
    case "moved":
      return {
        message: "The toyon command now runs this app",
        detail: `${out.path} pointed at another copy of Toyon.`,
        copy: null,
      };
    case "foreign": {
      const remove =
        out.from === "npm"
          ? `It is the npm install. Run npm uninstall -g toyon in Terminal, ${AGAIN}.`
          : out.from === "bun"
            ? `It is the Bun install. Run bun remove -g toyon in Terminal, ${AGAIN}.`
            : `It is not this app's. Remove or rename it, ${AGAIN}.`;
      return {
        message: "Another toyon is on your PATH",
        detail: `${out.path} was left as it is. ${remove}`,
        copy: null,
      };
    }
    case "manual":
      return {
        message: "Run one line in Terminal to finish",
        detail: `Toyon cannot write to a folder on your PATH. Paste this line into Terminal. It asks for your Mac password.\n\n${out.line}`,
        copy: out.line,
      };
  }
}
