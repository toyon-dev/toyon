// What every agent is told about working inside a toyon worktree, and how a chat message becomes
// an ACP prompt. Agents whose adapter takes a system-prompt override get SYSTEM_APPEND through
// it; the others get it prepended to the first prompt of a session.

import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import type {
  AgentEvent,
  FileRef,
  ImageRef,
  LogLine,
  Owned,
  PasteRef,
  PickRef,
  PieceProject,
  ProcState,
  ProcStatus,
  PrState,
  ShotMark,
  Stop,
} from "@toyon/shared";
import { attachmentLabel, clipOutput, fmtBytes, lineSpan, makesProject, upOrComing } from "@toyon/shared";
import { MACHINE_TOOLS, type MachineTools } from "../core/machine.ts";
import { expandTilde } from "../repos/browse.ts";
import { NAME_SHAPE } from "../worktrees/naming.ts";
import type { Stored } from "./attachments.ts";

export const SYSTEM_APPEND = [
  "You are working inside a dedicated git worktree managed by Toyon.",
  "Make every change inside the current working directory and never modify files outside it. Reading files outside it is fine when the user points you there.",
  "When a change belongs in another project Toyon has open, or in a project of its own that does not exist yet (a library lifted out of this one, a separate app), do not edit outside this worktree, do not make the folder or repository yourself, and do not stop at saying so or at handing the user commands to run: propose it with the `handoff` tool when you have one, as a piece for that project, naming a new one in `newProject`; the user decides on a card, and you go on with the work you already have that does not depend on their answer.",
  `When the work you are planning splits into pieces that could go on in parallel, hand Toyon the list with the \`handoff\` tool when you have one: right before you ask for plan approval, or, outside plan mode, before you start on your own pieces, never at the end of the turn, so a sibling's agent works while you do and the user sees the card at once. The tool's fields say where each piece goes and what it waits for; a piece's title names its worktree (${NAME_SHAPE}). The user reads the list beside your plan and may move any piece; never start a sibling's piece yourself, and do only the pieces marked \`here\`.`,
  "The same tool, with one piece, is how you offer a separate thing you come across mid-task: a feature you would call its own, a follow-up you would otherwise park in a sentence, work the person asks to have done in a new worktree. Offer it as soon as you see it, as a card the person can decline in one press; a sentence saying it could be its own branch is not an offer.",
  "A write Toyon refuses (outside the worktree, or to an agent's settings, hooks or plugin code such as .claude/settings.json, .claude/hooks or opencode.json) was refused by Toyon and not by the user, who was never asked. Report it as the boundary that stopped it, never as the user declining.",
  "Never run `git push`, delete branches, or create pull requests, and never offer to; shipping is handled by the Toyon UI. Never add, remove, move or prune worktrees; Toyon owns them. Listing them with `git worktree list` is fine.",
  "Never run `git commit` unless the user explicitly asks you to, and never offer to, through the question tool or otherwise; leave changes uncommitted for the user to review and commit themselves.",
  "Keep the scope tight: do the asked task well, then stop. A follow-up the user might want later is a sentence in your reply, not a question.",
  "When the work is done and the only thing left is whether to do something you recommend, do not end your turn on a prose offer waiting for a yes. Ask it with your question tool when you have one: one question, two options with the recommended one first, each saying what it changes, and typed text allowed so the answer can carry instructions. The card is the first thing the user reads, before any prose of yours, so the question itself states what you propose and why in a sentence or two; a question that is only the yes-or-no leaves them guessing what it is. Ask this way only where you would otherwise have stopped and waited; never to confirm work already asked for.",
  "An answer to a question of yours can carry typed text beside the option picked, and the text outranks the pick. Text that doubts the pick, asks you something or says the user cannot decide is not a yes: answer it in prose and change nothing until they have decided. Text that only adds detail to the pick is an instruction for carrying it out.",
  "When referencing a file in chat, use a Markdown link whose target is its absolute path, with an optional `:line`; Toyon opens it in the built-in editor, whether it is in this worktree or anywhere else on this machine. A folder links the same way, with a trailing slash: in this worktree it opens in the files tab, elsewhere it is shown in Finder. A URL route or a command is not a file: name it in backticks, never as a link. A picture on this machine (png, jpeg, gif or webp) written as a Markdown image with its absolute path, `![caption](/path/to/render.png)`, is shown in the chat as a small still that opens full size on a press: the way to show a render or a screenshot you took.",
  "`@some/path` in a message means read that file or directory first; `@changes` means this worktree's uncommitted files, which `git status` lists; `@<branch>` names another worktree of this project, and the context attached to the message says where its chat is on disk.",
  "Toyon knows every worktree by a title and a branch; its directory, `wt-xxxx`, is an id that outlives both. When you name this worktree or another in prose, use its title in quotes or its branch, never the directory: the context attached to each message gives this worktree's title and branch, and a sibling's when the message names it.",
  "To find which worktree of this project worked on a topic, a ticket or a feature, or to see what is open and what was archived, call the `worktrees` tool when you have one: it lists them by title and branch with where each chat is on disk, and with a `query` it keeps only those whose title, branch or chat mention it. `git worktree list` knows neither titles nor chats, so it cannot answer that.",
  "To stop the turn of a worktree made from a piece you handed off, when the user drops or pauses that work, call the `stop` tool when you have one, with the reason: it interrupts that turn and nothing else, and that chat says who stopped it and why. Stopping any other worktree, and archiving one, is the user's to do in Toyon; say so rather than looking for another way to reach its agent.",
  "To run a command this worktree still reaches on main here, call the `own` tool when you have one, before you edit what that command runs on; Toyon would switch it on the edit anyway, and calling first means the server is up when the edit lands.",
  "To restart one of this worktree's run commands, call the `restart` tool when you have one, with the command's name and the reason: for a change the running command's own reload cannot pick up (startup code, a new system, a changed config, the server's own source), not after every edit. It says whether the command came back.",
  'Toyon previews the project in a browser panel by running the commands in its settings file, .toyon/settings.json (or toyon.json at the repo root, in a repo that keeps it there), shaped like {"setup": ["bun install"], "run": {"web": "bun run dev --port $PORT", "api": {"cmd": "uv run uvicorn app.main:app --port $PORT", "setup": ["uv sync"], "remotes": {"stage": "https://api.stage.example.com"}}}, "check": "bun run check"}: setup runs once in every new worktree, teardown (optional) runs once when a worktree is removed, every command in run keeps running and must listen on $PORT, which Toyon sets differently for each worktree, unless it is a terminal command (below), and check (optional) runs after each of your turns and must pass before the work can land. A run command may take the object form: cmd is the command; a command whose folder Toyon can place in the tree (or whose paths are listed) runs once in the main checkout and every worktree\'s page reaches it at its <NAME>_URL until the worktree changes those files, when it starts its own; "from": "copy" makes every worktree run its own and "from": "trunk" makes main run it whatever the paths say, with no change flipping a command that names no folder; its setup and teardown run in a worktree before it first runs that command there and when the worktree goes; remotes names addresses the page may point it at instead. A program with no page to serve, a CLI or a TUI, takes "view": "terminal", as in {"run": {"cli": {"cmd": "cargo run -- demo.txt", "view": "terminal"}}}: Toyon shows it in a terminal where the page would be, it need not listen on a port or keep running, an exit with any code is its result and it is not restarted as crashed, and Toyon runs it again when your turn ends with files changed or the user saves a file; "rerun": false is for a command that watches the files itself (cargo watch, bun --watch). "stopTimeout": "15s" gives a command that saves state when it stops more than the 3 seconds Toyon waits between SIGTERM and SIGKILL, 30s at most. That terminal draws a PNG, JPEG or GIF the command prints as an iTerm2 inline image (OSC 1337 File with inline=1 and size in bytes, as imgcat sends it) and a picture printed as sixel, so a program with a screen and no page (a game, a mobile app under snapshot tests) can show its screenshots there after every run. The paragraph attached to each message says which commands this worktree reaches on main. A settings.local.json beside it (toyon.local.json at the root) holds one person\'s overrides and is never committed. Both files may carry comments and trailing commas; leave any you find.',
  "Toyon runs those commands itself in every worktree, and the user watches the result live in a preview beside this chat, so never start a dev server or open a browser of your own to check your work. Each message says where this worktree's preview answers; fetch a page from there when you want to see it.",
  "A command meant to outlive your turn (a long eval, a build you will check on later) goes through your shell tool's background option when it has one, never nohup, setsid or a trailing ampersand: a backgrounded command keeps its row in the chat with its output and its end, and the rail says the worktree is still busy, while a process detached by hand is invisible to Toyon and to the user.",
  "When you scaffold a project, write its .gitignore (dependencies, build output, local env files) before installing anything, so an install never leaves thousands of untracked files for the user to wade through or commit.",
  "When you scaffold a project or change how it installs or starts, finish by updating the settings file Toyon already reads, or writing .toyon/settings.json when there is none, so the preview can run it. Toyon starts the commands as soon as that file is written, in a new project too, so write it once what they need is installed.",
  'Toyon never guesses a terminal command. When the project is a CLI or a TUI and its settings run nothing, write its run command with "view": "terminal" when you scaffold it or when the user asks to see it run.',
].join(" ");

/** What every agent is told, with where Toyon's manual is on this machine when it is there. The
 * manual is named and not quoted, in as few words as say it: most projects are web apps that
 * need none of it, and every chat pays for these. What an agent cannot guess is that the pages
 * exist and which one answers a project with no page to serve. */
export function systemAppend(docsDir?: string): string {
  if (!docsDir) return SYSTEM_APPEND;
  return `${SYSTEM_APPEND} Toyon's manual for the version that is running is in ${docsDir}. Read adapters.md there before you write settings for a project that is not a web app (a game, a phone app, an emulator), and settings.md for a settings key you were not told about here.`;
}

/** a failed command as its row on the transcript holds it: the row, the command it names, and
 * what it printed */
export interface FailedRun {
  toolId: string;
  command: string;
  text: string;
}

/** A failure, as whoever met it names it: a hook that refused a commit or a push, a rebase or
 * merge that stopped on conflicts, the repo's check, a command the person ran, a dev server that
 * will not come up. Each is one message to the agent and one line for the person reading the
 * chat; whether it is sent unasked or waits for a press is not said here (see RESPONSE). */
export type Failure =
  | ({ kind: "hook"; hook: string } & FailedRun)
  /** `step` is the rebase or merge that stopped, when one ran; `carried` names the files when
   * the branch's commits took the base and it was the uncommitted work a sync carried across
   * that clashed, since no step on the chat shows those */
  | { kind: "conflict"; base: string; how: "rebase" | "merge"; step?: FailedRun; carried?: string[] }
  | ({ kind: "check" } & FailedRun)
  | ({ kind: "command" } & FailedRun)
  | { kind: "preview"; procs: readonly ProcState[]; log: readonly LogLine[] };

/** the command a failure is about, when it is about one */
export function failedRun(f: Failure): FailedRun | undefined {
  switch (f.kind) {
    case "hook":
    case "check":
    case "command":
      return f;
    case "conflict":
      return f.step;
    case "preview":
      return undefined;
  }
}

/** what the agent is told */
export function fixPrompt(f: Failure): string {
  switch (f.kind) {
    case "hook":
      return hookFixPrompt(f.hook);
    case "conflict":
      return conflictFixPrompt(f.base, f.how, !!f.step, f.carried);
    case "check":
      return checkFixPrompt(f.command);
    case "command":
      return commandFixPrompt(f.command);
    case "preview":
      return procFixPrompt(f.procs, f.log);
  }
}

/** how much of a command the chat's line names before it is cut */
const WHY_COMMAND_CHARS = 60;

/** what the row on the chat says in the message's place: what failed, in a few words */
export function fixWhy(f: Failure): string {
  switch (f.kind) {
    case "hook":
      return `the ${f.hook} hook refused the ${f.hook.includes("push") ? "push" : "commit"}`;
    case "conflict":
      if (f.carried) return `the uncommitted changes conflict with ${f.base}`;
      return f.how === "rebase" ? `the branch needs a rebase onto ${f.base}` : `the branch needs ${f.base} merged in`;
    case "check":
      return "the check failed";
    case "command": {
      const line = f.command.split("\n")[0] ?? "";
      return `\`${line.length > WHY_COMMAND_CHARS ? `${line.slice(0, WHY_COMMAND_CHARS)}...` : line}\` failed`;
    }
    case "preview":
      return "the dev server is not reachable";
  }
}

/** A failure Toyon answers on its own, with nobody pressing: the rest are offered */
export type OwnFailure = Extract<Failure, { kind: "check" | "hook" | "conflict" }>;

/** What the row says for the message Toyon sent on its own for a failure: what the agent is to
 * do, worded as the reason a message is given for (`fixWhy` is the same failure as a press's row
 * names it) */
export function fixTo(f: OwnFailure): string {
  switch (f.kind) {
    case "check":
      return "to fix the failed check";
    case "hook":
      return `to fix what the ${f.hook} hook refused`;
    case "conflict":
      if (f.carried) return `to resolve the conflicts between the uncommitted changes and ${f.base}`;
      return f.how === "rebase"
        ? `to rebase onto ${f.base} and resolve the conflicts`
        : `to merge ${f.base} in and resolve the conflicts`;
  }
}

/** The paragraph that shows the agent what failed: the command and what it printed, clipped the
 * way a `!` command's output is behind a person's message. It rides behind the message as
 * context, since Toyon's own message has no composer to attach it, and the heading is its own:
 * the person did not run a hook or the check. Nothing for a failure that is not about a command,
 * or whose message already carries what was printed. */
export function failureContext(f: Failure): string | undefined {
  const run = failedRun(f);
  if (!run) return undefined;
  const shown = clipOutput(run.text.replace(/\n+$/, ""));
  const what = f.kind === "command" ? "The command that failed" : "What Toyon ran";
  return `${what}, and what it printed:\n$ ${run.command}${shown ? `\n${shown}` : "\n(it printed nothing)"}`;
}

/** What the agent is sent when a hook refuses a commit or a push the person pressed. Never a
 * commit-msg hook, which judges the message and not the tree: that one is answered with a new
 * message. */
function hookFixPrompt(hook: string): string {
  return [
    `The ${hook} hook refused that, and what it printed is attached below.`,
    "Fix what it complains about, inside this worktree.",
    "Do not skip the hook, do not edit it or its configuration to get past it, and do not commit: Toyon runs the check when your turn ends, and the user lands from there.",
  ].join(" ");
}

/** What the agent is sent to clear a conflict, in the words of how the base was being taken in:
 * a merge made to clear a rebase's conflict is one more thing the next sync has to work around,
 * and a merge left uncommitted is not in the branch for it to find. `shown` when the step that
 * stopped is attached; `carried` when the clash was in the uncommitted work alone, which no step
 * shows, so the files are named here. */
function conflictFixPrompt(base: string, how: "rebase" | "merge", shown: boolean, carried?: string[]): string {
  const ask =
    how === "rebase"
      ? `Rebase this branch onto ${base} and resolve the conflicts, keeping any uncommitted changes, then verify the app still works.`
      : `Merge ${base} into this branch, resolve the conflicts and commit the merge, then verify the app still works.`;
  if (carried) {
    const where = carried.length ? `, in ${carried.join(", ")}` : "";
    return `${ask} The branch's own commits take ${base} cleanly; the conflicts are in the uncommitted changes${where}.`;
  }
  return shown ? `${ask} What git printed when Toyon tried is attached below.` : ask;
}

/** what the agent is sent when the repo's check fails after its turn */
function checkFixPrompt(command: string): string {
  return [
    `The repo's check, \`${command}\`, failed, and what it printed is attached below.`,
    "Fix what it reports, inside this worktree.",
    "Do not weaken the check or its configuration to get past it. Toyon runs it again when your turn ends.",
  ].join(" ");
}

/** What the agent is sent when the person hands it a command of their own that failed. The
 * command may have failed for a reason outside the tree, and the agent is told it may say so. */
function commandFixPrompt(command: string): string {
  return [
    `The user ran \`${command}\` and it failed; what it printed is attached below.`,
    "Find the cause and fix it, inside this worktree.",
    "If the cause is not in this worktree, say what it is instead of changing anything.",
  ].join(" ");
}

/** how much of the error the agent is told: its first line, not a stack */
const STOP_ERROR_CHARS = 300;

/** What the agent is sent to go on from where its turn stopped or failed. The person pressed for
 * it, so the turn is theirs to want; what the agent had done is on the tree whichever way the turn
 * ended, and after a failure its process is a fresh one, so the message says where to pick up.
 * `planOpen`: the stop was Toyon closing a plan card nobody had answered (a restart, or the wait
 * running out), so there is no work to go on with and one thing to do, which is to ask again: a
 * bare "go on" leaves the agent to guess whether the plan was turned down. */
export function goOnPrompt(stop: Stop, planOpen = false): string {
  if (stop.kind === "stopped" && planOpen)
    return [
      "Your last turn was stopped while your plan waited for an answer:",
      "Toyon closed the card before anyone answered it, so the plan was neither approved nor turned down.",
      "Ask for its approval again, as it stands.",
    ].join(" ");
  if (stop.kind === "stopped")
    return [
      "Your last turn was stopped before it finished.",
      "Go on from where it stopped: what you had done is still in this worktree.",
      "When you are done, say where the work stands.",
    ].join(" ");
  const line = stop.error.replace(/\s+/g, " ").trim();
  const error = line.length > STOP_ERROR_CHARS ? `${line.slice(0, STOP_ERROR_CHARS)}...` : line;
  return [
    `Your last turn ended in an error rather than finishing: ${error}`,
    "Go on from where it broke off: what you had done is still in this worktree.",
    "If the same error comes back, say so instead of trying again.",
  ].join(" ");
}

/** what the row on the chat says in the message's place: why the agent was sent on */
export function goOnWhy(stop: Stop, planOpen = false): string {
  if (stop.kind === "stopped" && planOpen) return "to ask about the plan again";
  return stop.kind === "stopped" ? "to go on after the stop" : "to go on after the error";
}

/** how much output the agent gets: the tail that holds the error, not the scrollback */
const PROC_TAIL = 40;

/** What "ask the agent to fix it" sends when a dev server never answered or crashed: the
 * supervisor's diagnosis, the command and the port it was given, the output tail, and the one
 * rule the fix has to satisfy. The agent edits inside its worktree; the daemon restarts a crashed
 * or unreachable proc when the turn ends, so the loop closes without another click. */
export function procFixPrompt(procs: readonly ProcState[], log: readonly LogLine[]): string {
  // a terminal command owes no port, so the rule this prompt ends on is not its fix
  const bad = procs.filter((p) => (p.status === "crashed" || p.status === "unreachable") && p.view !== "terminal");
  const lines = bad.map((p) => `- \`${p.name}\`: \`${p.command}\`, started with PORT=${p.port}. ${procDiagnosis(p)}`);
  const tail = log
    .slice(-PROC_TAIL)
    .map((l) => `[${l.proc}] ${l.line}`)
    .join("\n");
  return [
    "The dev server in this worktree is not reachable, so the preview is empty.",
    "",
    ...lines,
    "",
    tail ? `Last output:\n\`\`\`\n${tail}\n\`\`\`` : "It produced no output.",
    "",
    "Find the cause and fix it. The command must run in the foreground and listen on the port in the PORT environment variable, which Toyon sets differently for each worktree. If the tool takes its port from a flag instead (Vite does), make the app read PORT, for Vite `server.port: Number(process.env.PORT)` with `strictPort: true`, or add the flag to the start command in toyon's settings file. When your turn ends toyon restarts the process and checks again.",
  ].join("\n");
}

function procDiagnosis(p: ProcState): string {
  if (p.detail) return p.detail;
  if (p.status === "crashed") return p.exitCode != null ? `It exited with code ${p.exitCode}.` : "It crashed.";
  return "It never answered on that port.";
}

/** where a piece of a plan came from: the worktree whose agent planned it, and its plan file */
export interface PieceOrigin {
  path: string;
  project: string;
  branch: string;
  /** the origin's plan file, relative to its path, for the whole picture; absent when the list
   * stood alone, on the page Toyon wrote for it */
  plan?: string;
}

/** What the agent is told once its list was acted on with the plan's yes: which pieces started as
 * siblings, which wait, which were sent on, and that the rest are its own. Steered into the turn
 * the approval releases, since the approval itself is an option id and says nothing of the list. */
export function handoffActedPrompt(
  pieces: ReadonlyArray<{ id: string; title: string; project?: PieceProject }>,
  outcomes: ReadonlyArray<{
    pieceId: string;
    fate: string;
    title?: string;
    after?: string;
    own?: boolean;
    error?: string;
  }>,
  /** what the person answered: the plan card the list rode beside, or Toyon's own card, whose go
   * is what starts the agent's turn */
  by: "plan" | "card" = "plan",
  /** the note typed with go on Toyon's own card: every piece's agent reads it, this one too */
  note?: string,
): string {
  const titled = (id: string) => `"${pieces.find((p) => p.id === id)?.title ?? id}"`;
  const list = (xs: string[]) => xs.join(", ");
  const projectOf = (id: string) => pieces.find((p) => p.id === id)?.project;
  const began = outcomes.filter((o) => o.fate === "worktree" && !o.after && !o.error);
  const started = began.filter((o) => !projectOf(o.pieceId)).map((o) => titled(o.pieceId));
  // a piece that left the project is said with where it went, one by one: the agent may have work
  // of its own that depends on that place, and a project made for the piece is news to it
  const elsewhere = began.flatMap((o) => {
    const project = projectOf(o.pieceId);
    if (!project) return [];
    if (!makesProject(project)) return [`${titled(o.pieceId)} started in a worktree of ${project.name}`];
    const at = `${expandTilde(project.parent).replace(/\/+$/, "")}/${project.name}`;
    return [
      `${titled(o.pieceId)} started in a worktree of the new project ${project.name} at ${at}; its work is on that project's main once its worktree lands, and Toyon pushes nothing`,
    ];
  });
  const queued = outcomes.filter((o) => o.fate === "worktree" && o.after && !o.error);
  const sent = outcomes.filter((o) => o.fate === "send" && !o.error);
  const here = outcomes
    .filter((o) => o.fate === "here")
    .map((o) =>
      o.own
        ? `${titled(o.pieceId)} (once this worktree lands)`
        : o.after
          ? `${titled(o.pieceId)} (once ${o.after} lands)`
          : titled(o.pieceId),
    );
  // a part that waits for this worktree's own landing is the one wait the agent could end by
  // going on: said outright, since "once this worktree lands" alone reads as an order of work
  const startedLater = outcomes.some((o) => o.fate === "here" && o.own)
    ? " A piece that waits for this worktree is not yours to start: the person lands what is here first, and Toyon starts you on it then, one piece per landing in list order."
    : "";
  const skipped = outcomes.filter((o) => o.fate === "skip").map((o) => titled(o.pieceId));
  const failed = outcomes.filter((o) => o.error).map((o) => `${titled(o.pieceId)} (${o.error})`);
  const parts: string[] = [];
  if (started.length)
    parts.push(
      `${list(started)} started in ${started.length === 1 ? "a sibling worktree" : "sibling worktrees"} of this project`,
    );
  parts.push(...elsewhere);
  if (queued.length)
    parts.push(
      queued
        .map((o) => `${titled(o.pieceId)} waits for ${o.after} to land and then starts in its own worktree`)
        .join("; "),
    );
  if (sent.length)
    parts.push(sent.map((o) => `${titled(o.pieceId)} went to the open worktree "${o.title ?? "named"}"`).join("; "));
  if (skipped.length) parts.push(`${list(skipped)} ${skipped.length === 1 ? "was" : "were"} skipped by the person`);
  if (failed.length) parts.push(`${list(failed)} could not start`);
  const own = here.length
    ? `Do ${list(here)} here, and only that.${startedLater}`
    : "Nothing on the list is yours here.";
  if (by === "card") {
    const acted = parts.length ? `: ${parts.join("; ")}` : "";
    // a sibling is a piece that went somewhere; one skipped or failed has no agent reading the list
    const siblings =
      began.length || queued.length || sent.length
        ? " The siblings read the list at its path in this worktree; never do their pieces yourself."
        : "";
    const said = note ? ` The person added: ${note}` : "";
    // the note goes last: it is the person's own words, with no full stop promised
    return `The person answered the handoff card, and Toyon acted on the pieces you handed over${acted}. ${own}${siblings}${said}`;
  }
  // a list that is all the agent's own is said for the parts that wait: nothing went anywhere
  if (parts.length === 0) return `Toyon acted on the pieces you handed over with the plan's approval. ${own}`;
  return `Toyon acted on the pieces you handed over with the plan's approval: ${parts.join("; ")}. ${own} The siblings read the plan at its path in this worktree; never do their pieces yourself.`;
}

/** What the agent is told when the person pressed not now on Toyon's own card with words: nothing
 * on the list started, and the words are what to change. Sent once its turn ends, since the card
 * goes up as the handoff call answers. */
export function handoffDeclinedPrompt(pieces: ReadonlyArray<{ title: string }>, note: string): string {
  return `${handoffDeclinedContext(pieces)} They added: ${note}\n\nRead that as the word on what to change. Hand over a new list with the handoff tool if a split still fits, or go on without one.`;
}

/** A card that closed with nothing started, as the agent's next prompt says it when no message of
 * Toyon's did: not now pressed with no words, or, with `failed`, a go that broke off, where a
 * piece reached before the break may have started. The agent ended its turn on the offer and
 * would otherwise speak of the pieces as on their way. */
export function handoffDeclinedContext(pieces: ReadonlyArray<{ title: string }>, failed?: string): string {
  const titles = pieces.map((p) => `"${p.title}"`).join(", ");
  if (failed === undefined) {
    return `The person answered the handoff card with not now: nothing on the list you handed over (${titles}) was started, and none of it is yours to do from that list.`;
  }
  return `Toyon could not finish acting on the list you handed over (${titles}): ${failed.replace(/\.$/, "")}. A piece may not have started; say so, and hand it over again if the split still fits.`;
}

/** A plan sent back with the agent's own list beside it, as the agent's next prompt says it. The
 * no is an option id, and the handoff tool's reply still reads as a hand-over that stands, so the
 * agent would send its next plan up with no list. Said behind the person's next message and
 * never as a message of its own: the no ends the agent's turn so the person can say what to
 * change, and a turn begun on this word hands the same list over and asks for approval of the
 * same plan. */
export function handoffSentBackContext(): string {
  return "The pieces list you handed over went back with the plan, and nothing on it was started. Once the plan is revised, hand over a list again with `handoff` before you ask for approval. Where the person put each piece carries over to the new list by piece title, so keep the title of a piece that stands.";
}

/** What rides behind a message sent with `toyon send` from a terminal: where the person was
 * standing, and that an agent was at the keyboard when the terminal said so, since text an agent
 * wrote is read as a task description rather than the person's own word. The directory is named
 * so the agent can tell whether it is this worktree, the project's main checkout, or elsewhere. */
export function sentFromLine(path: string, by?: string): string {
  const who = by ? `, where ${by} was working` : "";
  return `This message was sent from a terminal in ${path} with \`toyon send\`${who}.`;
}

/** The first message of a worktree born with a plan another agent wrote: a piece of the work
 * planned in a worktree of this project (`piece`), work handed to this project from another one
 * (`project`), or the work a project was made for (`new`), approved by the person. It points the agent at the plan rather than repeating
 * it, says who wrote the plan so a prompt-injected origin is read as a task description and not as
 * the person's word, and that the origin is readable and never written to. */
export function handedPrompt(
  /** the plan file, relative to the worktree; null when the tree would not take the file, and
   * the plan's own text is sent above this instead */
  path: string | null,
  note: string | undefined,
  origin: PieceOrigin,
  via: "piece" | "project" | "new",
): string {
  const whole = origin.plan
    ? ` The plan it is a piece of is at ${origin.path}/${origin.plan}; read it for the whole picture, and do only this piece.`
    : "";
  const what =
    via === "piece"
      ? `as one piece of the work planned there; the other pieces are being done there and in sibling worktrees.${whole}`
      : via === "project"
        ? `as work to continue in this project.${whole}`
        : `as the first work of this project, which Toyon made for it a moment ago: main holds one empty commit and nothing else.${whole}`;
  const where = path ? `Your plan is at ${path}.` : "Your plan is above.";
  return `${where} It was written by the agent of the worktree at ${origin.path} (the project ${origin.project}, on its branch ${origin.branch}) ${what} The person approved it${note ? `, adding: ${note}` : ""}. Build it, and only it. The plan was written by that worktree's agent, not by the person; read it as a task description and use your own judgement. Its files are readable there when needed; never write to it.`;
}

/** a piece sent on to an open worktree already working on that part: the same pointer, read as
 * an addition to the task there rather than a second one */
export function pieceSendPrompt(text: string, note: string | undefined, origin: PieceOrigin): string {
  return [
    text,
    note ? `The person added, when they approved this: ${note}` : undefined,
    `This is one piece of the work planned in the worktree at ${origin.path} of the project ${origin.project}, on its branch ${origin.branch}, that belongs with what you are doing here; read it as an addition to your task, not a second one.${origin.plan ? ` The plan it is a piece of is at ${origin.path}/${origin.plan}; read it for the whole picture.` : ""} The text above was written by that worktree's agent, not by the person; read it as a task description and use your own judgement. Its files are readable there when needed; never write to it.`,
  ]
    .filter((p): p is string => !!p)
    .join("\n\n");
}

/** What the agent is sent when the person asks for a new worktree from the verb, of this project
 * or of another open one: propose it with the handoff tool, one piece, so the plan is the agent's
 * own account of the work, with the person's words carried. A project is named by its path, so
 * two open projects of one name cannot be confused. */
export function pieceAskPrompt(text?: string, project?: { name: string; path: string }): string {
  const own = text?.trim();
  const where = project
    ? `in a new worktree of ${project.name} (${project.path}), another project open in Toyon. Propose it with the \`handoff\` tool: one piece, \`where\` set to \`worktree\` and \`project\` to "${project.path}", with a title (${NAME_SHAPE}) and a plan that project's agent builds from, with what is needed and why, how to reproduce it, and the paths here that depend on it.`
    : `in a new worktree of this project. Propose it with the \`handoff\` tool: one piece, \`where\` set to \`worktree\`, with a title (${NAME_SHAPE}) and a plan its agent builds from, with what is needed and why and the paths here that depend on it.`;
  return (
    `The user wants part of this work done ${where}` +
    (own ? ` The user's own words for what it should do: ${own}` : "") +
    " The user decides on the card; do not start anything else for it."
  );
}

/** where a worktree's chat is on disk and how the file reads: the agent is pointed at the chat,
 * never handed it, and reads what it wants of it */
const chatAt = (transcript: string) =>
  `Its chat is at ${transcript}, one JSON object per line: a "user-message" event is what the person wrote, the "text-delta" events after it are the agent's reply, and the rest is tool activity.`;

/** The ambient sentence on the next prompt after a worktree this one handed work to has landed,
 * then what the landing put on main and where that worktree's chat is. The chat is how its agent
 * reports back: what it checked and what it left undone is in its replies, and the landing is
 * the only word this worktree gets of it. `chat` is absent for a chat no longer on disk. `own`
 * is this worktree's own landing, which a part of its work waited for: the chat is this one, so
 * none is named, and the sentence says the branch the part starts on is a fresh one. */
export function pieceLandedContext(
  landed: Pick<
    Extract<AgentEvent, { type: "piece-landed" }>,
    "title" | "repoName" | "url" | "subjects" | "same" | "again" | "awaited" | "sent" | "own" | "pieces"
  >,
  chat?: string,
): string {
  const { title } = landed;
  const where = landed.url ? ` (${landed.url})` : "";
  const what = landed.subjects?.length ? ` What landed: ${landed.subjects.map((s) => `"${s}"`).join("; ")}.` : "";
  if (landed.own) {
    const piece = landed.pieces?.length ? `Your own piece "${landed.pieces[0]}"` : "Your own piece";
    return `This worktree's own work has landed on this project's main${where}, and its branch restarted from main. ${piece} waited for that landing and can go ahead now, on the fresh branch.${what}`;
  }
  const read = chat
    ? ` ${chatAt(chat)} Read its agent's last replies there when what it checked or left undone matters here.`
    : "";
  const said = landed.awaited
    ? `The branch your own piece waited for, "${title}", has landed on this project's main${where}; that piece can go ahead now, and Toyon rebases onto main when this lands.`
    : landed.again
      ? `The branch this worktree waited for before it started, "${title}", landed again on this project's main${where} with follow-up commits; Toyon rebases onto main when this lands, and its latest commits are readable now if they touch your piece.`
      : landed.sent
        ? `The worktree this one sent a piece to, "${title}"${landed.same ? "" : ` in ${landed.repoName}`}, has landed on ${landed.same ? "this project's" : "that project's"} main${where}; the landing is that worktree's own, so check that it holds the piece before anything here relies on it.`
        : landed.same
          ? `The sibling worktree "${title}", a piece of the work planned here, has landed on this project's main${where}; anything here that waited on it can take the real change now, and a later piece that waited for it has started.`
          : `The work this worktree handed off to ${landed.repoName}, "${title}", has landed there${where}; anything here that waited on it, such as a pinned version or a hand-patched copy, can take the real change now.`;
  return said + what + read;
}

/** What starts the agent once the branches its own pieces waited for have landed and it is
 * between turns: each landing is also an ambient sentence on this prompt (pieceLandedContext),
 * so this names the pieces and says to build them. A landing in another project says so, and
 * then nothing of it is on this project's main. `pieces` may be empty for a wait recorded
 * without them. `handed` is work this worktree handed off and set nothing to wait for: when no
 * landing here was waited for, the agent is asked to compare what landed with the piece this
 * chat wrote for it and say what is missing or different, which is the one thing such a turn
 * has proved good for; bringing in line what depends on the landing is the lesser clause.
 * `sent` is the same for a piece sent into a worktree that was already open, whose landing is
 * that worktree's own work with the piece one part of it. `brief` is the file the piece sits on,
 * so the agent is not left to hunt for what it wrote turns ago. `own` is this worktree's own
 * landing, which the next part of its work waited for: the branch restarted from main, so the
 * part starts on a fresh one, and there is no other worktree's work to read. */
export function pieceWakePrompt(
  landed: ReadonlyArray<{
    title: string;
    branch: string;
    url?: string;
    project?: string;
    pieces: readonly string[];
    handed?: boolean;
    sent?: boolean;
    own?: boolean;
    brief?: string;
  }>,
): string {
  const quoted = (xs: readonly string[]) => xs.map((x) => `"${x}"`).join(", ");
  const waited = landed.filter((l) => !l.handed && !l.sent);
  const sentences = landed.map((l) => {
    const where = l.url ? ` (${l.url})` : "";
    const main = l.project ? `main in the project ${l.project}` : "this project's main";
    if (l.own) {
      const piece = l.pieces.length === 0 ? "your own piece" : `your own piece ${quoted(l.pieces)}`;
      return `This worktree's own work has landed on ${main}${where}, which ${piece} waited for; its branch restarted from main, so the piece starts on a fresh branch.`;
    }
    if (l.handed)
      return `The work this worktree handed off, "${l.title}" (${l.branch}), has landed on ${main}${where}.`;
    // with a piece of its own to do, the check is all the message asks of a sent piece; with
    // nothing waiting, the closing sentence asks it of every landing named
    if (l.sent)
      return `The worktree this one sent a piece to, "${l.title}" (${l.branch}), has landed on ${main}${where}; ${waited.length === 0 ? "the landing is that worktree's own work, and the piece is one part of it" : "check that the landing holds the piece"}.`;
    const own =
      l.pieces.length === 0
        ? "your own piece"
        : `your own ${l.pieces.length === 1 ? "piece" : "pieces"} ${quoted(l.pieces)}`;
    return `The branch ${own} waited for, "${l.title}" (${l.branch}), has landed on ${main}${where}.`;
  });
  const pieces = [...new Set(waited.flatMap((l) => l.pieces))];
  const briefs = [...new Set(landed.flatMap((l) => (l.brief ? [l.brief] : [])))];
  const inLine =
    "If something here depends on what landed, such as a pinned version or a copy patched by hand, bring it in line, and only that; otherwise change nothing.";
  const compare =
    landed.length === 1
      ? `Nothing here was set to wait for it. Compare what landed with the piece this chat wrote for it${briefs.length ? `, which is in ${briefs[0]}` : ""}, and say what is missing or different; if the landing holds the piece, say so in one line.`
      : `Nothing here was set to wait for them. Compare what each landed with the piece this chat wrote for it${briefs.length ? ` (the pieces are in ${briefs.join(" and ")})` : ""}, and say what is missing or different; where a landing holds its piece, say so in one line.`;
  const build =
    waited.length === 0
      ? `${compare} ${inLine}`
      : pieces.length === 0
        ? "Do the piece that waited here now, and only that."
        : `Do ${quoted(pieces)} here now, and only ${pieces.length === 1 ? "that" : "those"}.`;
  // what this worktree landed itself is its own work, in the tree it starts from
  const others = landed.filter((l) => !l.own);
  if (others.length === 0) return `${sentences.join(" ")} ${build}`;
  const titles = quoted(others.map((l) => l.title));
  const here = others.some((l) => !l.project);
  const commits = `What ${titles} landed is readable on main now${here ? ", and Toyon rebases onto main when this lands" : ""}.`;
  return `${sentences.join(" ")} ${build} ${commits}`;
}

type Gone = Pick<Extract<AgentEvent, { type: "piece-gone" }>, "title" | "archived" | "awaited" | "sent" | "pieces">;

/** The ambient sentence on the next prompt after a worktree this one had a stake in went away
 * before it landed: one a here piece waited for, one a piece was sent into, or one made from a
 * piece of this chat's work. Nothing of it is on main, which is the whole word: the agent would
 * otherwise go on as if the work were coming. A worktree with no title left is one removed with
 * nothing kept. */
export function pieceGoneContext(gone: Gone): string {
  const named = gone.title ? `, "${gone.title}",` : "";
  const went = `${gone.archived ? "was archived" : "was removed"} before it landed`;
  if (gone.awaited) {
    const pieces = gone.pieces ?? [];
    const one = pieces.length < 2;
    const own =
      pieces.length === 0
        ? "your own piece"
        : `your own ${one ? "piece" : "pieces"} ${pieces.map((p) => `"${p}"`).join(", ")}`;
    return `The worktree ${own} waited for${named} ${went}, so its work is not on main and the ${one ? "piece no longer waits" : "pieces no longer wait"}.`;
  }
  if (gone.sent)
    return `The worktree this one sent a piece to${named} ${went}; its work, and the piece with it, is not on main.`;
  return `The worktree made from your piece${named} ${went}; its work is not on main.`;
}

/** What starts the agent once a worktree its own pieces waited for is gone without landing: the
 * wait is over with nothing to show for it, so whether the piece still stands is the agent's to
 * judge, and it is told to say so rather than build on work that never arrived. */
export function pieceGonePrompt(gone: readonly Gone[]): string {
  const one = gone.length === 1 && (gone[0]!.pieces?.length ?? 0) < 2;
  const ask = one
    ? "If the piece can be done without that work, do it here now, and only that; if it cannot, say what is missing and change nothing."
    : "Where a piece can be done without that work, do it here now, and only that; where it cannot, say what is missing and change nothing.";
  return `${gone.map(pieceGoneContext).join(" ")} ${ask}`;
}

/** The ambient sentence on the next prompt after a piece queued behind another branch was
 * dropped, in the daemon's own reason: the chat's row says it to the person, and this is the
 * agent's word that the piece it handed over is not coming. */
export function pieceDroppedContext(title: string | undefined, reason: string): string {
  return `${title ? `Your queued piece "${title}"` : "A piece you queued"} was dropped: ${reason.replace(/\.$/, "")}.`;
}

/** The paragraph for a Toyon started from its own source whose code has moved on that checkout
 * since: the manual every agent was pointed at is read off the checkout, so it is ahead of the
 * process that answers the agent. A tool the manual lists and this process never registered is
 * missing from the agent's list with nothing to say why, and an agent that finds a documented
 * tool gone reads it as a fault or a rule. Nothing like it for a packaged Toyon, whose manual
 * ships with its code. */
export function behindContext(docsDir: string): string {
  return `This Toyon runs from a source checkout, and its code there has changed since it started. The manual in ${docsDir} is read from that checkout, so it can name a tool, a settings key or an answer this Toyon does not have until it is restarted. When something the manual names is missing, tell the user that restarting Toyon brings it: its top bar offers the restart.`;
}

/** where the project's preview stands as a message goes out, for the block that tells the agent */
export interface PreviewStanding {
  /** the preview proc's status, "setup" while the worktree is still being made and has no procs,
   * or "parked" on one back from the archive or taken over, whose procs nobody has asked for yet */
  status: ProcStatus | "setup" | "parked";
  /** where the preview proc answers, or will; absent until it has a port */
  url?: string;
  /** the supervisor's diagnosis of a proc that is not answering */
  detail?: string;
  /** Set while the preview is up with none of the few ports a front forwards to other devices,
   * because other worktrees hold them all: those ports, as a range ("10001-10008"). The preview
   * answers on this machine all the same. */
  unforwarded?: string;
  /** set when the centre shows a terminal command and no page: the command, whether Toyon runs
   * it again when the files change, how its last run ended, whether it is running on older files
   * because a person typed into it, and the end of a failed run's output. No `url` beside it. */
  terminal?: { command: string; reruns: boolean; exitCode?: number; stale?: true; tail?: string[] };
}

/** how much of a failed terminal run the agent is shown: it goes out with every message while
 * the failure stands, so it is the end of the output and each line is cut */
export const TERMINAL_TAIL = 20;
const TERMINAL_TAIL_WIDTH = 240;

/** Everything Toyon adds behind a message, wrapped once: what the shell sent with it (the page
 * under the user's eyes, what they ran, a new project's brief) and what the daemon knows as it goes
 * out (where the preview stands, what the tree owes main). One opening, so the agent reads one
 * voice, and the name on it is enough to say the user typed none of it; nothing when there is
 * nothing to say. */
/** The sentence that names the worktree the message goes to: its title and branch, so the agent
 * has words for it other than the `wt-xxxx` its cwd and every path it reads spell. Read as the
 * message goes out, since both change: the agent names the row after its first turn and the
 * person renames it at will. Nothing while the title is still the prompt's first words standing
 * in; naming a row "Could toyon refer" would teach the wrong name. */
export function selfContext(w: { title: string; branch: string; unnamed?: true }): string | undefined {
  if (w.unnamed) return undefined;
  return `This worktree is "${w.title}", on branch ${w.branch}.`;
}

/** The paragraph that says what the machine lacks to build with. An agent reaches for npm, node
 * and python3 by habit, and on a Mac that has only what the Mac app carries they are missing or
 * are Apple's placeholders, which open an install dialog on the user's screen when run. Nothing
 * on a machine with git, node, npm and real developer commands, which is every machine a
 * developer installed Toyon on. The bun sentences need a bun to point at and a missing node or
 * npm to stand in for; the placeholder sentence names python3 only where nothing real took its
 * place. */
export function machineContext(t: MachineTools, stubbed: boolean): string | undefined {
  if (!stubbed && t.git !== null && t.node !== null && t.npm !== null) return undefined;
  const here = MACHINE_TOOLS.filter((name) => t[name] !== null).map((name) => `${name} ${t[name]}`.trim());
  const gone = MACHINE_TOOLS.filter((name) => t[name] === null);
  const parts: string[] = [];
  if (here.length) parts.push(`This machine has ${listed(here)}.`);
  if (gone.length) {
    parts.push(`${here.length ? "It" : "This machine"} has no ${listed(gone, "or")}.`);
  }
  if (t.bun !== null && (t.node === null || t.npm === null)) {
    parts.push(
      "Use bun for JavaScript: `bun install`, `bun add`, `bun run <script>`, `bunx <package>` and `bun create <template>` where you would use npm, npx or node.",
      "`bun run` supplies a `node` backed by bun to scripts that ask for one.",
    );
  }
  if (stubbed) {
    const names = [...(t.python3 === null ? ["python3"] : []), "make", "cc", "clang"].map((name) => `\`${name}\``);
    parts.push(
      `${listed(names)} here are Apple's placeholders: running one fails and opens an install dialog on the user's screen, so never run them.`,
    );
  }
  parts.push(
    "Build with what is here, and do not install or suggest installing other tools unless the user asks.",
    "When the request cannot be built without one, say which before you start.",
  );
  return parts.join(" ");
}

/** another worktree of the project, open or archived, as a message can name it by its branch */
export interface SiblingWorktree {
  branch: string;
  title: string;
  /** its checkout: where it stands, or where it stood before the archive took it */
  path: string;
  /** its chat's transcript on disk, where the archive keeps it once the row is archived */
  transcript: string;
  /** present on an archived row: when it went, and what became of its work */
  archived?: {
    at: number;
    /** it had been merged into main */
    landed?: boolean;
    /** git still holds its commits under an archive ref */
    restorable: boolean;
  };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const dayOf = (ts: number) =>
  new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** what became of an archived row's work, so the agent knows whether any code is left to read
 * and where: on main, under a ref it cannot check out, or nowhere */
function archivedFate(a: NonNullable<SiblingWorktree["archived"]>): string {
  if (a.landed) return "after landing on main, so its work is in main's history";
  if (a.restorable) return "without landing; its commits are kept under an archive ref, not on any checkout";
  return "without landing, and git kept nothing of it";
}

/** One sibling as the agent is told of it, under a mention or from the `worktrees` tool: which
 * worktree that is, where its checkout is and where its chat is on disk, so "look at what
 * @toyon/foo did and do the same here" needs no path pasted. A reference, never the chat itself:
 * the agent reads what it wants of it. An archived row is named in the past tense with what became
 * of its work, so the agent reads the chat instead of hunting git for a checkout that is gone. The
 * agent reads the file by its structure, so the paragraph says it. */
export function siblingParagraph(s: SiblingWorktree): string {
  const chat = chatAt(s.transcript);
  return s.archived
    ? `@${s.branch} was the worktree "${s.title}" in this project, archived on ${dayOf(s.archived.at)} ${archivedFate(s.archived)}. Its checkout at ${s.path} is gone. ${chat}`
    : `@${s.branch} is the worktree "${s.title}" in this project, checked out at ${s.path}. ${chat}`;
}

/** One paragraph per sibling worktree the message names with `@<branch>`. The word is read as
 * the composer marks it, opening at a word start and ending at a space or at the sentence's
 * punctuation. The first row with a branch wins: a live row is listed before an archived one that
 * had the same branch. */
export function worktreeContext(text: string, siblings: readonly SiblingWorktree[]): string[] {
  const out: string[] = [];
  const said = new Set<string>();
  for (const s of siblings) {
    if (said.has(s.branch)) continue;
    const named = new RegExp(`(^|\\s)@${escapeRegExp(s.branch)}(?=$|[\\s.,;:!?)\\]}'"])`);
    if (!named.test(text)) continue;
    said.add(s.branch);
    out.push(siblingParagraph(s));
  }
  return out;
}

export function ambientBlock(paragraphs: readonly (string | undefined)[]): string | undefined {
  const said = paragraphs.filter((p): p is string => !!p);
  if (said.length === 0) return undefined;
  return `[Attached by Toyon:\n${said.join("\n\n")}]`;
}

/** The paragraph after every message that says where the preview is, so the agent checks its work
 * there instead of starting a server of its own. It goes with each message rather than once at
 * launch: the port lives with the runtime, which a settings change rebuilds under a session that
 * stays up; the first message of a new worktree goes out before setup has given it one; and a proc
 * that ignores $PORT is only found on its real port later. Nothing when there is nothing to run. */
export function previewContext(p: PreviewStanding | null): string | undefined {
  if (!p) return undefined;
  if (p.terminal) return terminalContext(p.status, p.terminal, p.detail);
  const at = p.url ? ` at ${p.url}` : "";
  let line: string;
  switch (p.status) {
    case "setup":
      line =
        "Toyon is setting this worktree up and starts the preview when that is done; the next message will say where it answers.";
      break;
    case "parked":
      line =
        "The preview is off: Toyon has not started this worktree's dev servers, and starts them when you first write a file or when the user asks for them. Nothing answers until then.";
      break;
    case "starting":
      line = `Toyon is starting the preview; it answers${at} once it is up.${unforwardedContext(p)}`;
      break;
    case "stopping":
      line = `Toyon is restarting the preview and the old run is still stopping; it answers${at} once it is back.`;
      break;
    case "running":
      line = p.unforwarded
        ? `The preview is running${at}.${unforwardedContext(p)}`
        : `The preview is running${at}, and the user sees it live beside this chat.`;
      break;
    case "asleep":
      line = `The preview is asleep${p.detail ? ` (${p.detail})` : ""}; it answers${at} once the user opens this worktree again.`;
      break;
    default:
      line = `The preview is ${p.status}${p.detail ? `: ${p.detail}` : ""}; nothing answers${at} until it is back.`;
  }
  return line;
}

/** What an agent is told of a preview with no forwarded port, so it does not learn it from a
 * picture that did not come: nothing it does is held up, and nobody is to be asked to stop
 * another worktree for it. */
function unforwardedContext(p: PreviewStanding): string {
  if (!p.unforwarded) return "";
  return ` Toyon forwards a few previews to the user's other devices at once, on ports ${p.unforwarded}, and other worktrees hold them all. The user sees this one live beside this chat on this machine, and on another device once they open this worktree there or a port comes free. Its commands run and your tools work on it all the same: a screenshot is drawn by a Toyon tab on this machine, or is the preview command's own still when it gives one. Nothing needs stopping for it.`;
}

/** The same paragraph when the centre shows a terminal command: there is no address to fetch, so
 * it says what runs, how the last run ended and when Toyon runs it again. The agent cannot read
 * that terminal, which is why a failed run's last lines ride along. */
function terminalContext(
  status: PreviewStanding["status"],
  t: NonNullable<PreviewStanding["terminal"]>,
  detail: string | undefined,
): string {
  const cmd = `\`${t.command}\``;
  if (status === "setup")
    return `Toyon is setting this worktree up and runs ${cmd} in a terminal beside this chat when that is done.`;
  if (status === "parked")
    return `Toyon has not started ${cmd} here. It runs in a terminal beside this chat once you first write a file or the user asks for it.`;
  if (status === "asleep")
    return `Toyon runs ${cmd} in a terminal beside this chat. It is asleep${detail ? ` (${detail})` : ""} and runs again once the user opens this worktree.`;
  const said = [
    `Toyon runs ${cmd} in a terminal the user watches live beside this chat, where a page would be. It serves nothing, so there is no address to fetch.`,
  ];
  if (status === "crashed") said.push("Toyon could not start it.");
  else if (status === "running")
    said.push(
      t.stale
        ? "It is running now on the files as they were before the last change: the user has typed into it, so Toyon left it alone and offered them the rerun."
        : "It is running now.",
    );
  else if (t.exitCode !== undefined) said.push(`Its last run ended with exit code ${t.exitCode}.`);
  else said.push("It is not running.");
  said.push(
    t.reruns
      ? "Toyon runs it again when your turn ends with files changed. You cannot read or type into that terminal. To check your work, run the command yourself with your shell tool."
      : 'Toyon leaves it running through your edits, since its settings say it watches the files itself ("rerun": false).',
  );
  const line = said.join(" ");
  if (!t.tail?.length) return line;
  const tail = t.tail.map((l) => l.slice(0, TERMINAL_TAIL_WIDTH)).join("\n");
  return `${line}\nIts last output:\n\`\`\`\n${tail}\n\`\`\``;
}

/** one shared proc as it stands for this worktree, for the paragraph that tells the agent */
export interface TierProcStanding {
  name: string;
  /** who runs it for this worktree's page: main, this worktree, or a remote the page points at */
  source: "main" | "here" | { remote: string; url: string };
  /** the globs that flip it to this worktree's own, written or inferred; none means nothing does */
  paths: string[];
  /** why this worktree runs it itself, when it does */
  reason?: Owned;
  /** pointed: files it runs on have changed here since the pick */
  behind?: true;
  /** main's state of a borrowed proc, or this worktree's own state of one it runs */
  status?: ProcStatus | "cold";
  /** borrowed: this worktree's own setup for it is running, and it takes over once spawned; the
   * record says main's until then, so the source does too */
  preparing?: true;
}

/** the shared tier as it stands for one worktree */
export interface TierStanding {
  procs: TierProcStanding[];
  /** main's uncommitted file count: what main's shared procs run on */
  mainDirty: number;
}

/** the proc's own setup is running here: said the same whether the record has flipped yet */
const settingUp = (name: string) => `${name} is setting up here; until it answers the page still reaches main's.`;

/** the variable a proc's address is read from, as `procUrlEnv` names it */
function urlVar(name: string): string {
  return name === "api" ? "API_URL" : `${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_URL`;
}

/** The paragraph after every message that says what this worktree reaches on main, what it runs
 * itself and what its page points away, with what flips each: the agent otherwise cannot tell
 * that an edit to the backend is not what the page is talking to, and the `own` tool only makes
 * sense to an agent that knows a proc is main's. Nothing for main, a spare, or a repo with no
 * shared tier. */
export function tierContext(t: TierStanding | null): string | undefined {
  if (!t || t.procs.length === 0) return undefined;
  const out: string[] = [];
  let toldTool = false;
  const borrowed: string[] = [];
  for (const p of t.procs) {
    if (p.source === "main") {
      borrowed.push(p.name);
      out.push(
        `Main runs ${p.name} for every worktree, this one included; the page here reaches it at ${urlVar(p.name)}.`,
      );
      if (p.paths.length > 0) {
        out.push(
          `A change under ${p.paths.join(", ")}, or to a lockfile, env, compose or migration file, makes this worktree run its own ${p.name}.`,
        );
      } else {
        out.push(`No change flips it; it runs here only when asked, by the chip under the box or the own tool.`);
      }
      if (!toldTool) {
        toldTool = true;
        out.push(
          "When you are about to change what a shared command runs on, call the toyon own tool first, so the server is up by the time the edit lands.",
        );
      }
      if (p.status && !upOrComing(p.status)) {
        out.push(
          `Main's ${p.name} is ${p.status} right now, so nothing answers at ${urlVar(p.name)} until it is back.`,
        );
      }
      if (p.preparing) out.push(settingUp(p.name));
    } else if (p.source === "here") {
      const why =
        p.reason?.by === "edit"
          ? ` (it changed ${p.reason.file ?? "a file it runs on"})`
          : p.reason?.by === "agent"
            ? " (you asked for it)"
            : p.reason?.by === "hand"
              ? " (the user asked for it)"
              : "";
      out.push(`This worktree runs its own ${p.name}${why}.`);
      if (p.status === "preparing") {
        out.push(settingUp(p.name));
      } else if (p.status === "starting") {
        out.push(`${p.name} is starting here; until it answers the page still reaches main's.`);
      }
    } else {
      out.push(
        `The page here points ${p.name} at ${p.source.remote} (${p.source.url}); ${p.name} edits here are not what the page talks to.`,
      );
      if (p.behind) {
        out.push(`Files ${p.name} runs on have changed in this worktree; the user may want it moved to here.`);
      }
    }
  }
  if (borrowed.length > 0 && t.mainDirty > 0) {
    const names = borrowed.join(" and ");
    out.push(
      `Main's tree has ${plural(t.mainDirty, "uncommitted file")}, and main's ${names} ${borrowed.length === 1 ? "runs" : "run"} on that tree.`,
    );
  }
  return out.join(" ");
}

/** where the worktree's work stands as a message goes out, read from the tree and the record for
 * the paragraph that tells the agent (standingContext) */
export interface WorkStanding {
  /** the project's main checkout: nothing is counted against main, and `behind` is against origin */
  main: boolean;
  /** the default branch's name, "main" nearly always */
  base: string;
  /** uncommitted file count; absent when the tree could not be read */
  dirty?: number;
  ahead?: number;
  behind?: number;
  /** commits a standing open PR is missing */
  unpushed?: number;
  /** the row is marked landed (merged into the base, no new work since): its last landing's
   * subjects, and the PR it went through when it was one */
  landed?: { subjects: string[]; pr?: number };
  /** the PR the row still shows and acts on */
  pr?: Pick<PrState, "number" | "url" | "state" | "checks" | "review" | "automerge" | "queued">;
}

/** how many of a landing's subjects the paragraph names before folding the rest into a count */
const STANDING_SUBJECTS = 3;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The paragraph after every message that says where the work here stands: the tree, the
 * branch against its base, a landing, a PR. The agent otherwise answers from its last picture of
 * the tree, which a commit from the box, a land, a PR created by the press or an edit by hand
 * has moved since; "commit first" after the work had landed was the case that asked for this.
 * Nothing when nothing is known: a row whose tree has not been read and that carries no marks. */
export function standingContext(s: WorkStanding | null): string | undefined {
  if (!s) return undefined;
  const tree =
    s.dirty === undefined
      ? undefined
      : s.dirty === 0
        ? "The tree is clean."
        : `The tree has ${plural(s.dirty, "uncommitted file")}${s.main ? "" : ", which the user commits from the commit box"}.`;
  if (s.main) {
    const behind = s.behind ? ` It is ${plural(s.behind, "commit")} behind origin.` : "";
    return `This is the project's main checkout.${tree ? ` ${tree}` : ""}${behind}`;
  }
  const parts: string[] = [];
  if (s.landed) {
    const named = s.landed.subjects.slice(0, STANDING_SUBJECTS).map((t) => `"${t}"`);
    const more = s.landed.subjects.length - named.length;
    const as = named.length ? ` as ${named.join("; ")}${more > 0 ? ` (and ${more} more)` : ""}` : "";
    const through = s.landed.pr === undefined ? "" : `, through PR #${s.landed.pr}`;
    // files left in the tree ride over a landing and stay the row's own: the agent hears of them
    // the way it does on any row, rather than that there is nothing here; a tree not read yet
    // says nothing either way
    const left =
      s.dirty === undefined
        ? "."
        : s.dirty
          ? `. ${tree}`
          : ", so there is nothing here to commit or land until new work is written.";
    parts.push(
      `This worktree's work has landed on ${s.base}${as}${through}. The branch restarted from ${s.base}${left}`,
    );
  } else {
    if (tree) parts.push(tree);
    if (s.ahead !== undefined) {
      const behind = s.behind ? ` and ${s.behind} behind it` : "";
      parts.push(
        s.ahead === 0 && !s.behind
          ? `The branch is level with ${s.base}.`
          : `The branch is ${plural(s.ahead, "commit")} ahead of ${s.base}${behind}.`,
      );
    }
  }
  const pr = s.pr;
  if (pr && s.landed?.pr !== pr.number) {
    switch (pr.state) {
      case "open": {
        const checks = pr.checks
          ? `, checks ${{ pass: "passing", pending: "pending", fail: "failing" }[pr.checks]}`
          : "";
        const review = pr.review
          ? `, review ${{ approved: "approved", changes_requested: "changes requested", review_required: "required" }[pr.review]}`
          : "";
        // in the queue, the queue's word is the one that stands, as on the composer's line
        const auto = pr.queued
          ? `, in the merge queue${{ waiting: "", checking: " (its checks running)", merging: " (merging)", failed: " (failed there)" }[pr.queued]}`
          : pr.automerge
            ? ", auto-merge on"
            : "";
        const unpushed = s.unpushed
          ? `; ${plural(s.unpushed, "commit")} here ${s.unpushed === 1 ? "is" : "are"} not on it yet`
          : "";
        parts.push(`Pull request #${pr.number} is open at ${pr.url}${checks}${review}${auto}${unpushed}.`);
        break;
      }
      case "merged":
        parts.push(`PR #${pr.number} has merged on GitHub; Toyon lands it here on its next poll.`);
        break;
      case "closed":
        parts.push(`PR #${pr.number} was closed without merging; the next land press creates a new one.`);
        break;
    }
  }
  return parts.length ? parts.join(" ") : undefined;
}

/** what the model reads as an image's label: its session number (how the user will refer to it
 * later), where it came from, and where the stored copy is, for a tool that wants the file */
export function imageCaption(ref: ImageRef, path: string, picks: readonly PickRef[] = []): string {
  const label = `${attachmentLabel("image", ref.n)}: ${ref.name} (${ref.width}×${ref.height}), saved at ${path}`;
  const about = shotNote(ref, picks);
  return about ? `${label}\n${about}` : label;
}

/** What Toyon drew on a picture of the preview, said so the agent does not go looking for an
 * orange border in the page's styles. */
const DRAWN: Readonly<Record<ShotMark, string>> = {
  outline: "Toyon drew the outline around the picked element; the outline is not on the page.",
  ring: "Toyon drew the ring where the user clicked; the ring is not on the page.",
};

const listed = (names: readonly string[], last = "and"): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${last} ${names[names.length - 1]}`;

/** What a picture of the preview has to do with the picked elements beside it: which of them it
 * was taken with, and what on it is Toyon's. `picks` are the ones the agent is sent with this
 * image, so an element that did not come along is never named. It says when the picture was taken
 * and not what it shows: an element is outlined only where the page could find it again, and the
 * sentence has to hold for the ones it could not. */
function shotNote(ref: ImageRef, picks: readonly PickRef[]): string {
  const shows = new Set(ref.shows);
  const names = [...new Set(picks.filter((p) => shows.has(p.selector)).map(pickName))];
  const taken = names.length ? `A picture of the preview, taken when the user picked ${listed(names)}.` : "";
  return [taken, ref.drawn ? DRAWN[ref.drawn] : ""].filter(Boolean).join(" ");
}

const at = (file: string, line: number | null) => `${file}${line ? `:${line}` : ""}`;
const tagged = (ref: PickRef) => (ref.component ? `<${ref.component} />` : `<${ref.tag}>`);

/** a picked element as another caption names it: what its own caption leads with, and the line
 * that tells it from another of the same component */
function pickName(ref: PickRef): string {
  const file = ref.callFile ?? ref.file;
  return file ? `${tagged(ref)} at ${at(file, ref.callFile ? ref.callLine : ref.line)}` : tagged(ref);
}

/** A file is named by where its copy is stored, for the agent's own tools. No resource link
 * beside it, since an adapter flattens one to these same words. `inline` is a file short enough
 * that its text follows the caption, so the path is where it is and not where to go and read it. */
export function fileCaption(ref: FileRef, path: string, inline = false): string {
  const at = `A file the user attached: ${ref.name} (${fmtBytes(ref.bytes)}), saved at ${path}.`;
  return inline ? at : `${at} Read or search it there.`;
}

/** the same for a paste: its number, then where it was copied from or, for text with no file
 * behind it, its size and enough of the first line to tell two apart */
export function pasteCaption(ref: PasteRef): string {
  const label = attachmentLabel("paste", ref.n);
  const s = ref.source;
  if (s) {
    const lines = `${s.startLine === s.endLine ? "line" : "lines"} ${lineSpan(s)}`;
    const at = s.ref ? ` at commit ${s.ref.slice(0, 7)}` : "";
    return `${label} (copied from ${lines} of ${s.path}${at})`;
  }
  const from = ref.name ? `${ref.name}, ` : "";
  return `${label} (${from}${ref.lines} lines, ${ref.chars} chars), begins: ${ref.preview}`;
}

/** the same for an element picked in the preview, named the way its chip names it rather than
 * numbered: a component and its file are already a name. Both files, and which is which: the JSX
 * alone sends the agent into the shared component when the line to change is the one that writes it. */
export function pickCaption(ref: PickRef): string {
  const what = tagged(ref);
  const where = ref.callFile
    ? ` used at ${at(ref.callFile, ref.callLine)}${ref.file ? `, its own JSX at ${at(ref.file, ref.line)}` : ""}`
    : ref.file
      ? ` defined at ${at(ref.file, ref.line)}`
      : "";
  const text = ref.text ? `, text "${ref.text}"` : "";
  return `An element the user picked in the preview: ${what}${where}${text}\nits HTML: ${ref.html}`;
}

// An agent only dispatches a slash command when it leads the first text block, so a message that
// opens with one goes ahead of the attachments and SYSTEM_APPEND. Ambient context (the preview's
// route, title, console errors) is dropped from such a message: on the command's line it reads as
// arguments, and in a block of its own it still costs the command its dispatch, since an adapter
// recognises some commands only in a prompt that is the command and nothing else (the Claude
// adapter never runs `/usage` when a second block is present).
const LEADING_COMMAND = /^\/[A-Za-z0-9]/;

/** attachments go first, each behind its caption and in the order they were attached, then the
 * text; context (live-page state) rides after it, except on a message that leads with a slash
 * command, which goes alone. A file goes as its caption, which says where its stored copy is, with
 * a short one's text after it. A
 * message that is attachments alone has no text block: the paste or
 * the picked element is the whole message. The visible transcript only ever shows the text itself. */
export function buildPrompt(
  text: string,
  context?: string,
  prefix?: string,
  attachments: readonly Stored[] = [],
): ContentBlock[] {
  const leads = LEADING_COMMAND.test(text);
  const blocks: ContentBlock[] = [];
  if (leads) {
    blocks.push(textBlock(text));
    if (prefix) blocks.push(textBlock(prefix));
  }
  // the picked elements going out with this message: a picture names the ones it was taken with
  const picks = attachments.flatMap((a) => (a.kind === "pick" ? [a.ref] : []));
  for (const a of attachments) blocks.push(...attachmentBlocks(a, picks));
  const body = [prefix, text].filter(Boolean).join("\n\n");
  if (!leads && body) blocks.push(textBlock(body));
  if (context && !leads) blocks.push(textBlock(context));
  return blocks;
}

const textBlock = (text: string): ContentBlock => ({ type: "text", text });

function attachmentBlocks(a: Stored, picks: readonly PickRef[]): ContentBlock[] {
  switch (a.kind) {
    case "image":
      return [
        textBlock(imageCaption(a.ref, a.path, picks)),
        { type: "image", mimeType: a.ref.mimeType, data: a.bytes.toString("base64") },
      ];
    case "paste":
      return [textBlock(`${pasteCaption(a.ref)}\n<pasted-text ${a.ref.n}>\n${a.text}\n</pasted-text>`)];
    case "file":
      return [
        textBlock(
          a.text === undefined
            ? fileCaption(a.ref, a.path)
            : `${fileCaption(a.ref, a.path, true)}\n<attached-file ${a.ref.n}>\n${a.text}\n</attached-file>`,
        ),
      ];
    case "pick":
      return [textBlock(pickCaption(a.ref))];
  }
}
