// What the setup pane says under a command about who runs it: the three answers the file can
// give, and what the daemon made of the saved one. Pure, so the words are tested as data.

import type { RepoInfo, RunEntry, RunProc } from "@toyon/shared";
import { runCmd } from "@toyon/shared";
import type { ChipOption } from "../../ui/ChipPicker.tsx";

/** who runs a command, as the file says it: nothing (main, when Toyon can place its files), the
 * trunk whether or not it can (no change flips one it cannot), or every copy its own */
export type From = "auto" | "trunk" | "copy";

/** What else the file's long form carries beside the command and who runs it: paths, setup,
 * teardown, remotes, and whether it is a terminal command. The pane edits none of it, and a save
 * writes it back as it was, since the agent and the file are where a recipe is written. */
export type ProcRest = Omit<RunProc, "cmd" | "from">;

/** a row's parts from the file's entry, whichever form it took */
export function entryParts(entry: RunEntry): { cmd: string; from: From; rest: ProcRest } {
  if (typeof entry === "string") return { cmd: entry, from: "auto", rest: {} };
  const { cmd, from, ...rest } = entry;
  return { cmd, from: from ?? "auto", rest };
}

/** The `run` a save writes from the pane's rows, in their order, a row with no name or no
 * command left out. The first row is the page, which no `from` applies to; an entry the long form
 * would add nothing to is written as the command alone. */
export function runEntries(
  rows: Array<{ name: string; cmd: string; from: From; rest: ProcRest }>,
): Record<string, RunEntry> {
  return Object.fromEntries(
    rows
      .filter((p) => p.name.trim() && p.cmd.trim())
      .map((p, i) => {
        const entry: RunProc = {
          ...p.rest,
          cmd: p.cmd.trim(),
          ...(i > 0 && p.from !== "auto" ? { from: p.from } : {}),
        };
        return [p.name.trim(), Object.keys(entry).length === 1 ? entry.cmd : entry];
      }),
  );
}

/** What `start` will run, as the folded pane says it in one line: each command with the words that
 * join it to the one before. The install lines run one after another and the servers start
 * together once they are done, so the first are joined by "then" and the servers by "and". A row
 * a save would leave out (no name or no command) is left out here too. */
export function startLine(
  install: string[],
  rows: Array<{ name: string; cmd: string }>,
): Array<{ join: string; cmd: string }> {
  const servers = rows.filter((p) => p.name.trim() && p.cmd.trim()).map((p) => p.cmd.trim());
  return [
    ...install.map((cmd, i) => ({ join: i === 0 ? "" : ", then ", cmd })),
    ...servers.map((cmd, i) => ({ join: i > 0 ? " and " : install.length > 0 ? ", then " : "", cmd })),
  ];
}

export const SHARING: ChipOption<From>[] = [
  {
    id: "auto",
    label: "auto",
    chip: "shared: auto",
    description:
      "main runs it for every worktree when the command names a folder Toyon can watch; a worktree that changes it runs its own",
  },
  {
    id: "trunk",
    label: "always",
    chip: "shared: always",
    description:
      "main runs it for every worktree; a worktree that changes a folder the command names runs its own, and nothing flips a command that names none",
  },
  { id: "copy", label: "never", chip: "shared: never", description: "every worktree runs its own" },
];

/** What the saved file comes to for this row, read off the daemon's tier: nothing while the row is
 * not what the file has (a new or edited command has no tier yet), nothing for a command every
 * copy runs by the file's word (the chip says it), else who runs it and what flips it. */
export function tierHint(
  name: string,
  cmd: string,
  from: From,
  repo: Pick<RepoInfo, "config" | "tier">,
): string | null {
  const saved = repo.config.run[name.trim()];
  if (saved === undefined || runCmd(saved) !== cmd.trim()) return null;
  if (from === "copy") return null;
  const tier = repo.tier?.[name.trim()];
  if (tier && tier.paths.length > 0) {
    return `main runs it; a worktree that changes ${tier.paths.join(", ")} runs its own`;
  }
  // the trunk's word shares a command that names nothing to watch, and then nothing flips it
  if (tier || from === "trunk") return "main runs it for every worktree; no change here flips it";
  return "every worktree runs its own: the command names nothing Toyon can watch";
}
