// What a command the daemon watched leaves on the transcript: a `!` command's pipes, a landing
// step's, or the output file of a command the agent sent to the background. One shape for all of
// them, so the rows read alike whoever ran the command.

import { describeDuration } from "@toyon/shared";

/** what one command may leave on the transcript. Every subscriber replays the whole file, so a
 * `cat` of something large would cost every later open of the worktree, not just this one. */
export const OUTPUT_CAP = 200_000;

/** the output as the transcript renders it: the text fenced, so it draws as a block rather than
 * as prose, in a fence longer than any the text opens a line with, and a line under it for
 * anything the text alone would not say. A command killed at its ceiling gave up, and the line
 * says after how long when the ceiling is known. */
export function formatOutput(text: string, exit: number | string | null, truncated: boolean, ceiling?: number): string {
  const body = text.replace(/\n+$/, "");
  const notes: string[] = [];
  if (truncated) notes.push(`output cut at ${Math.round(OUTPUT_CAP / 1000)} KB`);
  if (exit === "timeout") notes.push(ceiling ? `gave up after ${describeDuration(ceiling)}` : "gave up at the ceiling");
  else if (typeof exit === "string") notes.push(`killed (${exit})`);
  else if (exit !== 0) notes.push(`exit ${exit}`);
  const parts: string[] = [];
  if (body.trim()) {
    const fence = fenceFor(body);
    parts.push(`${fence}\n${body}\n${fence}`);
  }
  parts.push(...notes);
  return parts.join("\n");
}

/** What the command printed, back out of a row's stored output: the text inside the fence, with
 * the notes under it gone. The close is the last line that is the opening run and nothing else:
 * a fence picked by `fenceFor` is on no line of the text, and a transcript also holds rows
 * fenced with a fixed triple one, whose text may have triple lines of its own above the close. */
export function unformatOutput(output: string): string {
  const fence = /^(`{3,})\n/.exec(output)?.[1];
  if (!fence) return "";
  const from = fence.length + 1;
  const mark = `\n${fence}`;
  for (let at = output.lastIndexOf(mark); at >= from; at = output.lastIndexOf(mark, at - 1)) {
    const after = output[at + mark.length];
    if (after === undefined || after === "\n") return output.slice(from, at);
  }
  return "";
}

/** The fence for text that may hold fences of its own: one backtick longer than the longest run
 * opening a line of it, where three spaces of indent still open a line, as markdown reads them.
 * A command that prints a markdown file would otherwise close its own block at the file's first
 * fence. The Claude adapter's rule for the content block it fences (`markdownEscape`). */
export function fenceFor(text: string): string {
  let ticks = 3;
  for (const [, run] of text.matchAll(/^ {0,3}(`{3,})/gm)) ticks = Math.max(ticks, run!.length + 1);
  return "`".repeat(ticks);
}
