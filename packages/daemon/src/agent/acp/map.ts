// ACP session/update notifications → AgentEvents. Tool calls arrive as a `tool_call` followed by
// any number of `tool_call_update`s; the transcript wants one tool-start and one tool-end, so a
// small memo per tool call id carries the pieces until the status settles.

import type {
  AvailableCommand,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionUpdate,
  StopReason,
  ToolCallContent,
  ToolKind,
} from "@agentclientprotocol/sdk/unstable";
import {
  type AgentCommand,
  type AgentEvent,
  emptyInput,
  mcpNameTitle,
  mcpTool,
  TOOL_SEARCH,
  TOYON_MCP_SERVER,
  type ToolImage,
  type ToolOutput,
  writingCall,
} from "@toyon/shared";
import { log } from "../../core/log.ts";
import { toolImage } from "../attachments.ts";
import { OUTPUT_CAP } from "../output.ts";
import { type BackgroundStart, backgroundStart, spawnDetached, stoppedTask } from "./background.ts";
import { unifiedDiff } from "./diff.ts";
import { currentValues, readOptions } from "./options.ts";
import { loopEnds, wakeupAt } from "./wakeup.ts";

export interface ToolMemo {
  name: string;
  title: string;
  kind?: ToolKind;
  /** the call's input as last sent, read once it ends: a command sent to the background says so here */
  input: unknown;
  content: ToolCallContent[];
  rawOutput?: unknown;
  ended: boolean;
  /** the agent is still writing the call: it takes an input (writingCall) and none has been forwarded */
  writing: boolean;
  /** what the adapter has refined that the shell has not been sent: an input that may be half
   * written waits here until something says the call is whole (`tool_call_update`, `release`) */
  held?: ToolRefine;
  /** a message steered into the turn landed while the call was being written (`preempted`) */
  cut?: boolean;
  /** a held input went out on a guess that the call was whole (`release`): a quiet second, or the
   * next call opening. Nothing on the wire said so, and the one thing that tells a whole call from
   * one cut off after its first field is what follows it (`abandoned`). */
  released?: boolean;
  /** the call that spawned this one, so a subagent's stream is read apart from the main agent's */
  parent?: string;
  /** the call starts a subagent, so its return may be only the launch (endOf) */
  spawns?: boolean;
  /** what the command has printed, where the adapter sends a command's output on its terminal
   * channel (`terminalOf`): the whole of it as last heard, which is the output the call ends with */
  printed?: string;
  /** how much of `printed` the row has been sent (`printedSince`) */
  shown?: string;
  /** the last of what the command printed after `printed` was full, and how much it printed after
   * that point in all: the row ends with the end of the output (`printedBlock`), which a command
   * that outran the cap printed here */
  past?: string;
  over?: number;
  /** the command's exit code, where the terminal channel named one */
  exit?: number;
}

/** the fields of a call that an update can change */
type ToolRefine = Omit<Extract<AgentEvent, { type: "tool-update" }>, "type" | "toolId">;

/** per-session memory of tool calls; cleared when the session's process goes away */
export type ToolMemos = Map<string, ToolMemo>;

/** where the bytes of a picture a call returned go: the mapper names the file and hands the bytes
 * over, and the tool-end it emits refers to the file by name */
export type ImageSink = (file: string, bytes: Buffer) => void;

/** a command Claude Code sent to the background has returned (background.ts): whether the session
 * has taken it on, in which case the row stays open and the session ends it when the command ends */
export type BackgroundSink = (toolId: string, start: BackgroundStart) => boolean;
/** the agent stopped a task it had sent to the background: the session ends the row held for it */
export type StopSink = (taskId: string) => void;
/** the session takes a wakeup's row on, to end it when the agent is back; `until` is the booked
 * time, or null when the call ended the loop instead, which ends the row booked before it */
export type WakeupSink = (toolId: string, until: number | null) => void;

/** Which call spawned this one, out of the `_meta` each adapter stamps on its own updates.
 *
 * Neither shape is the ACP draft for subagent sessions (agent-client-protocol#1992): that one moves
 * a subagent onto a session of its own and is negotiated at initialize, which toyon does not ask
 * for. What is left is the fallback both adapters emit unconditionally, and the two are not the
 * same fallback. Claude streams the subagent's own calls into the parent session stamped with the
 * id of the Task that started them, so those rows nest. Codex streams lifecycle markers only
 * ("Start subagent x") and never tags a child, so its rows carry the flag and stay flat: there is
 * no tree to draw from updates that do not arrive.
 */
function spawnOf(meta: Record<string, unknown> | null | undefined): { parentToolId?: string; subagent?: boolean } {
  const claude = asRecord(asRecord(meta).claudeCode);
  const parentToolId = typeof claude.parentToolUseId === "string" ? claude.parentToolUseId : undefined;
  // codex's marker is the thread it describes, not a flag. Reading it as one would put the mark on
  // anything that ever lands under that key, so the shape has to be there as well as the key.
  const codex = asRecord(asRecord(meta).codex).subagent;
  // Claude's adapter sets its own spawn flag for one client only, so the tool's name is what every
  // client gets: the two names Claude Code has given the tool that starts a subagent
  const spawns = claude.toolName === "Agent" || claude.toolName === "Task";
  const subagent = spawns || claude.subagent === true || Object.keys(asRecord(codex)).length > 0;
  return { ...(parentToolId ? { parentToolId } : {}), ...(subagent ? { subagent: true } : {}) };
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** What an update carries of a command's output, on the terminal channel both builtin adapters that
 * have one write under `_meta`: `terminal_output_delta` is text to add to what the command has
 * printed, `terminal_output` the whole of it again, and `terminal_exit` its end. The keys are the
 * extension Zed's adapters started; ACP's own terminals are the client's to run, which is not this. */
function terminalOf(meta: Record<string, unknown> | null | undefined): {
  add?: string;
  whole?: string;
  exit?: number;
} {
  const data = (key: string) => {
    const text = asRecord(asRecord(meta)[key]).data;
    return typeof text === "string" ? text : undefined;
  };
  const add = data("terminal_output_delta");
  const whole = data("terminal_output");
  const exit = asRecord(asRecord(meta).terminal_exit).exit_code;
  return {
    ...(add !== undefined ? { add } : {}),
    ...(whole !== undefined ? { whole } : {}),
    ...(typeof exit === "number" ? { exit } : {}),
  };
}

/** A command's output on the terminal channel, kept for its row (`printedSince`) and its result
 * (`endOf`). Capped as every watched command's is: one that prints without end is still one row. */
function takePrinted(memo: ToolMemo, meta: Record<string, unknown> | null | undefined) {
  // an ended call's output is on its row: what trails in after (a backgrounded command's exit) is
  // not kept, since the memo outlives the call by as long as the agent's process runs
  if (memo.ended) return;
  const terminal = terminalOf(meta);
  if (terminal.whole !== undefined) {
    delete memo.past;
    delete memo.over;
    keepPrinted(memo, "", terminal.whole);
  } else if (terminal.add !== undefined) keepPrinted(memo, memo.printed ?? "", terminal.add);
  if (terminal.exit !== undefined) memo.exit = terminal.exit;
}

function keepPrinted(memo: ToolMemo, had: string, add: string) {
  const room = OUTPUT_CAP - had.length;
  memo.printed = had + add.slice(0, room);
  if (add.length <= room) return;
  memo.past = ((memo.past ?? "") + add.slice(room)).slice(-KEPT);
  memo.over = (memo.over ?? 0) + add.length - room;
}

/** What a running command has printed that its row has not been sent, as the chunk that brings the
 * row level: the new end of it, or all of it where what the row holds is no longer how it starts.
 * Null where the row is level, or the call has ended and its result is the row's output.
 *
 * Not an event: it goes to the tabs watching and never to the transcript, which holds a command's
 * output once, on its end. And not sent as it arrives (session.ts holdOutput): a command's result
 * comes as its whole output on this channel and then its status, and only what follows tells that
 * from a chunk of a command still running. Sent at once, every row would be sent its output twice. */
export function printedSince(toolId: string, memo: ToolMemo): ToolOutput | null {
  const printed = memo.printed;
  const shown = memo.shown ?? "";
  if (memo.ended || printed === undefined || printed === shown) return null;
  memo.shown = printed;
  return printed.startsWith(shown)
    ? { toolId, text: printed.slice(shown.length) }
    : { toolId, text: printed, replace: true };
}

/** What the rows of the commands still running hold, each as the whole of it: for a tab that has
 * only now started watching, which the chunks sent before it came never reached. */
export function shownOutput(memos: ToolMemos): ToolOutput[] {
  const out: ToolOutput[] = [];
  for (const [toolId, memo] of memos) {
    if (!memo.ended && memo.shown) out.push({ toolId, text: memo.shown, replace: true });
  }
  return out;
}

/** Claude's sandbox asking whether a command may reach a host. The adapter draws the question as a
 * call named for the check, with the host only in its input, and no tool ever runs behind it. */
const NETWORK_ASK = "SandboxNetworkAccess";

/** whether a call is the network ask. Claude's adapter names the tool in `name` or, where it sends
 * none, only in its `_meta`, with the title repeating it. Only this check reads the meta; the
 * row's name stays what the adapter sent. */
function isNetworkAsk(update: { name?: string | null; _meta?: Record<string, unknown> | null }): boolean {
  return update.name === NETWORK_ASK || asRecord(asRecord(update._meta).claudeCode).toolName === NETWORK_ASK;
}

/** A ToolSearch arrives with no kind of its own: a dot, the loader's name and nothing else, over a
 * list of the tools it found; what it asked for is in the input, which lands after the call opens. */
function isToolSearch(update: { name?: string | null; _meta?: Record<string, unknown> | null }): boolean {
  return update.name === TOOL_SEARCH || asRecord(asRecord(update._meta).claudeCode).toolName === TOOL_SEARCH;
}

/** a ToolSearch's row before its query is in: the call is still being written */
const TOOL_SEARCH_OPENING = "loading a tool";

/** what a ToolSearch did, as the sentence its row reads: the names behind `select:` were loaded,
 * spaced, else its keywords were looked for, as typed. The loader's own name never prints: beside
 * the tools it fetched it was a second internal name, and under a search glyph the words alone
 * read as a search of the code. "" until the input is in. */
function toolSearchTitle(rawInput: unknown): string {
  const query = asRecord(rawInput).query;
  if (typeof query !== "string") return "";
  const names = /^select:(.*)$/.exec(query.trim());
  if (!names) return `looked for a tool: ${query.trim()}`;
  // an MCP server's tool is loaded under its wire name; the sentence says the server and the
  // tool's words, as the tool's own row will
  const loaded = (names[1] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const mcp = mcpTool(s);
      return mcp ? `${mcp.server} ${mcp.tool}` : s;
    })
    .join(", ");
  return loaded ? `loaded ${loaded}` : "";
}

/** One of Toyon's own tools, under whatever name the adapter gives an MCP tool: Claude's
 * `mcp__toyon__<tool>`, a `toyon/<tool>`, or the bare name with the server's in the meta. The
 * server's name has to be there, so another server's tool of the same name is left alone. The
 * bare tool name, or null for any other call. */
const TOYON_TOOL = new RegExp(`^(?:mcp__${TOYON_MCP_SERVER}__|${TOYON_MCP_SERVER}/)([A-Za-z0-9_-]+)$`);
export function toyonTool(update: { name?: string | null; _meta?: Record<string, unknown> | null }): string | null {
  const meta = asRecord(asRecord(update._meta).claudeCode).toolName;
  for (const spelled of [update.name ?? "", typeof meta === "string" ? meta : ""]) {
    const m = TOYON_TOOL.exec(spelled);
    if (m) return m[1]!;
  }
  return null;
}

/** a Toyon tool's row words: as the adapter titled it, else its bare name. The wire name in any of
 * its spellings, the adapter's `toyon: <tool>` title included, is no title. */
function toyonTitle(tool: string, title: string | null | undefined): string {
  const named = !title || toyonTool({ name: title }) !== null || title === `${TOYON_MCP_SERVER}: ${tool}`;
  return named ? tool : title;
}

/** A call's title, less the adapter's respelling of an MCP wire name (`server: tool` for
 * `mcp__server__tool`). The shell reads a title that differs from the name as the call's own
 * sentence and sets it where a path or a command would go; the respelling there repeats the server
 * the row already leads with. Folded back to the name, the row reads server and tool as words. */
function plainTitle(name: string, title: string): string {
  return title === mcpNameTitle(name) ? name : title;
}

/** the title an update refines its call with, folded as the call's first one was: the adapter
 * repeats its own spelling of the name on every update */
function updateTitle(
  memo: { name: string },
  update: { name?: string | null; title?: string | null; _meta?: Record<string, unknown> | null },
): string | null | undefined {
  if (!update.title) return update.title;
  const own = toyonTool(update);
  if (own) return toyonTitle(own, update.title);
  return plainTitle(update.name ?? memo.name, update.title);
}

/** the words a call's row starts with: the agent's own, except a network ask's, which reads as the
 * host it named under the fetch glyph rather than as the check's internal name. No word beside it:
 * the answer under the row says allowed or refused, which is all that tells it from a fetch */
function heading(update: {
  name?: string | null;
  title: string;
  kind?: ToolKind | null;
  rawInput?: unknown;
  _meta?: Record<string, unknown> | null;
}): {
  name: string;
  title: string;
  kind?: ToolKind;
} {
  const name = typeof update.name === "string" ? update.name : "";
  const host = asRecord(update.rawInput).host;
  if (isNetworkAsk(update) && typeof host === "string") return { name: "", title: host, kind: "fetch" };
  // no kind of its own: it is preparation, not a search of anything, so it wears the plain dot
  if (isToolSearch(update)) {
    return { name: TOOL_SEARCH, title: toolSearchTitle(update.rawInput) || TOOL_SEARCH_OPENING, kind: "other" };
  }
  // folded to the bare name the shell keys on, whatever prefix the adapter put on it
  const own = toyonTool(update);
  if (own) return { name: own, title: toyonTitle(own, update.title), kind: "other" };
  return { name, title: plainTitle(name, update.title), ...(update.kind ? { kind: update.kind } : {}) };
}

/** A network ask's row ends with the answer to it. No tool runs behind that call, so no update ever
 * settles it, and the row would spin for the rest of the transcript. Null for every other request,
 * whose call ends when its tool does. */
export function endOfAsk(
  req: RequestPermissionRequest,
  res: RequestPermissionResponse,
  memos: ToolMemos,
): AgentEvent | null {
  const memo = memos.get(req.toolCall.toolCallId);
  if (req.toolCall.name !== NETWORK_ASK || !memo || memo.ended) return null;
  const outcome = res.outcome;
  const picked = outcome.outcome === "selected" ? req.options.find((o) => o.optionId === outcome.optionId) : undefined;
  const allowed = picked?.kind === "allow_once" || picked?.kind === "allow_always";
  memo.ended = true;
  return {
    type: "tool-end",
    toolId: req.toolCall.toolCallId,
    output: allowed ? "allowed" : "refused",
    isError: !allowed,
  };
}

/** A held input goes out: the call is whole, or has been quiet long enough to be read as whole.
 * Null where nothing is held, or the call ended first. */
export function release(toolId: string, memo: ToolMemo): AgentEvent | null {
  const held = memo.held;
  if (!held) return null;
  delete memo.held;
  if (!emptyInput(memo.input)) memo.writing = false;
  memo.released = true;
  return memo.ended ? null : { type: "tool-update", toolId, ...held };
}

/** A steered message was injected: the main agent's generation is pre-empted, so a call of its own
 * still being written will not run, whatever part of its input has arrived or trails in after.
 * Every open call of the main agent's is marked, not only one still counted as writing: a call
 * whose first field closed and went out on a quiet second (`release`) reads as whole and running,
 * and an Edit cut off between its path and its strings is exactly that. Marked rather than ended
 * here, because a call that is whole may be running already: that one ends by its status, which
 * lands before the agent says anything more, and a cut one by whatever answers the steer
 * (`abandoned`). A subagent's calls are its own generation and are left alone. */
export function preempted(memos: ToolMemos) {
  for (const memo of memos.values()) {
    if (!memo.ended && !memo.parent) memo.cut = true;
  }
}

/** The calls still waiting for their input when this stream moved on, ended: nothing more is coming
 * for them. The Claude adapter finishes one call's input before it opens the next, two calls in one
 * message included, and its prose never follows a call it is still writing; so a call with no
 * input when the next call or word arrives was cut off, which a message sent mid-turn does
 * (steering.ts: the agent pre-empts its own generation), and the adapter then sends nothing for it,
 * no status and no update. Left alone the row would shimmer until the turn ends and then print
 * the adapter's placeholder title as if a tool by that name had run. Read per spawning call: two
 * subagents' streams interleave, and one of them writing a call says nothing about the other's.
 *
 * A call with an input held is the exception when what arrives is another call (`opening`): the
 * earlier call of two in one message looks exactly like that, whole and about to run, so its input
 * goes out and the row stays open. A call cut off after a field closed and answered with a call
 * reads the same on the wire, so it is told apart by the steer that cut it (`preempted`): its
 * input never goes out, and the row ends as one that was never written.
 *
 * A call the steer marked ends here whether or not it still counts as writing: one whose first
 * field had already gone out looks whole, but a whole call that was running returns its result
 * before the agent's next word or call, so one still open at that point never ran. Left open it
 * would hold the batch's head for the rest of the turn: the row shines on, and the mark under the
 * log stays away because a call of the agent's own is "running". The end says it was cut, so the
 * shell can drop a row whose input it already has.
 *
 * The same holds for a call whose input went out on a guess (`released`) with no steer marked
 * on the daemon's side: the adapter injects a steered message where it finds a seam, which can
 * be the middle of a call opened long after the steer was accepted, and the abort reads here as a
 * path going out on the quiet second and then the agent's next thought. Only words tell: a call
 * released by the next call opening is the first of a batch, whole and about to run. */
function abandoned(memos: ToolMemos, parent: string | undefined, opening = false): AgentEvent[] {
  const out: AgentEvent[] = [];
  for (const [toolId, memo] of memos) {
    if (memo.ended || memo.parent !== parent) continue;
    if (!(memo.writing || memo.cut || (memo.released && !opening))) continue;
    if (opening && memo.held && !memo.cut) {
      const sent = release(toolId, memo);
      if (sent) out.push(sent);
      continue;
    }
    memo.ended = true;
    out.push({ type: "tool-end", toolId, cut: true });
  }
  return out;
}

export function mapUpdate(
  update: SessionUpdate,
  memos: ToolMemos,
  tag: string,
  sink?: ImageSink,
  background?: BackgroundSink,
  wakeup?: WakeupSink,
  stopped?: StopSink,
): AgentEvent[] {
  switch (update.sessionUpdate) {
    case "agent_message_chunk": {
      // the adapter forwards a subagent's prose like any other chunk and only declines to count it
      // as the turn's answer, so without this it lands in the transcript under the main agent's
      // name: the one thing it is not
      const { parentToolId } = spawnOf(update._meta);
      const out = abandoned(memos, parentToolId);
      const text = textOf(update.content, tag, "message");
      if (text === null) return out;
      out.push(
        parentToolId
          ? { type: "tool-delta", toolId: parentToolId, text }
          : { type: "text-delta", text, ...(update.messageId ? { messageId: update.messageId } : {}) },
      );
      return out;
    }
    case "agent_thought_chunk": {
      // a subagent's reasoning stays where it was thought. The row is a record of what the call
      // produced, and unlabelled thinking folded into that panel reads as something it decided.
      const { parentToolId } = spawnOf(update._meta);
      const out = abandoned(memos, parentToolId);
      if (parentToolId) return out;
      const text = textOf(update.content, tag, "thought");
      if (text !== null) out.push({ type: "thinking-delta", text });
      return out;
    }
    case "tool_call": {
      const spawn = spawnOf(update._meta);
      const out = abandoned(memos, spawn.parentToolId, true);
      const input = update.rawInput ?? { locations: update.locations ?? [] };
      const head = heading(update);
      const memo: ToolMemo = {
        ...head,
        input,
        content: update.content ?? [],
        rawOutput: update.rawOutput,
        ended: false,
        writing: writingCall(head, input),
        ...(spawn.parentToolId ? { parent: spawn.parentToolId } : {}),
        ...(spawn.subagent ? { spawns: true } : {}),
      };
      memos.set(update.toolCallId, memo);
      takePrinted(memo, update._meta);
      out.push({
        type: "tool-start",
        toolId: update.toolCallId,
        name: memo.name,
        input,
        ...(memo.kind ? { kind: memo.kind } : {}),
        title: memo.title,
        ...spawn,
      });
      // some agents report a one-shot tool already finished
      if (update.status === "completed" || update.status === "failed")
        out.push(endOf(update.toolCallId, memo, update.status, sink, background, wakeup, stopped));
      return out;
    }
    case "tool_call_update": {
      let memo = memos.get(update.toolCallId);
      const out: AgentEvent[] = [];
      if (!memo) {
        // an update for a call we never saw start (adapter quirk): show it rather than lose it
        const spawn = spawnOf(update._meta);
        const input = update.rawInput ?? { locations: update.locations ?? [] };
        memo = {
          name: update.name ?? "",
          title: update.title ?? update.name ?? "tool",
          ...(update.kind ? { kind: update.kind } : {}),
          input,
          content: [],
          ended: false,
          writing: writingCall({ name: update.name ?? "", kind: update.kind ?? undefined }, input),
          ...(spawn.parentToolId ? { parent: spawn.parentToolId } : {}),
          ...(spawn.subagent ? { spawns: true } : {}),
        };
        memos.set(update.toolCallId, memo);
        out.push({
          type: "tool-start",
          toolId: update.toolCallId,
          name: memo.name,
          input,
          ...(memo.kind ? { kind: memo.kind } : {}),
          title: memo.title,
          ...spawn,
        });
      }
      const refined: ToolRefine = { ...memo.held };
      // a ToolSearch's title is read off its query, which the update carries in the input and never
      // in its title: that only ever repeats the loader's name
      const title = memo.name === TOOL_SEARCH ? toolSearchTitle(update.rawInput) : updateTitle(memo, update);
      if (title && title !== memo.title) refined.title = memo.title = title;
      // a folded name stays folded: the adapter's update repeats its own spelling of the same tool
      if (update.name && update.name !== memo.name && toyonTool(update) !== memo.name)
        refined.name = memo.name = update.name;
      if (update.kind && update.kind !== memo.kind) refined.kind = memo.kind = update.kind;
      if (update.rawInput !== undefined) refined.input = memo.input = update.rawInput;
      // An update with input but neither content nor status may be the Claude adapter's
      // partial-input refine, sent each time a top-level field of the streaming input closes.
      // Forwarding those repaints the row once per field, the command and then the sentence that
      // replaces it, so the row reads as still being written until the whole call is in. Nothing
      // on the update says which it is: the adapter leaves out every field that repeats what it
      // last sent, so the whole input of a read or a plain command arrives with no content
      // either. It is held, and goes out with whatever shows the call has moved on: its content,
      // its status, the next call (abandoned), or a quiet second (session.ts).
      if (update.rawInput !== undefined && update.content === undefined && update.status === undefined) {
        if (out.length === 0) memo.held = refined;
        return out;
      }
      delete memo.held;
      if (!emptyInput(memo.input)) memo.writing = false;
      if (Object.keys(refined).length > 0 && !memo.ended && out.length === 0) {
        out.push({ type: "tool-update", toolId: update.toolCallId, ...refined });
      }
      // an update's content is the whole collection, not an addition to it: the Claude adapter
      // sends an Edit's diff twice, first built from the input and then the real patch from the
      // PostToolUse hook, and keeping both prints the same hunk twice on the card
      if (update.content) memo.content = update.content;
      if (update.rawOutput !== undefined) memo.rawOutput = update.rawOutput;
      takePrinted(memo, update._meta);
      if ((update.status === "completed" || update.status === "failed") && !memo.ended) {
        out.push(endOf(update.toolCallId, memo, update.status, sink, background, wakeup, stopped));
      }
      return out;
    }
    case "config_option_update": {
      const values = currentValues(readOptions(update.configOptions));
      return Object.keys(values).length > 0 ? [{ type: "session-info", sessionId: "", ...values }] : [];
    }
    case "usage_update": {
      // only a priced session gets a cost; a foreign currency would mislead as dollars, so it is
      // dropped rather than converted
      const cost = update.cost && update.cost.currency === "USD" ? update.cost.amount : undefined;
      return [
        {
          type: "usage",
          used: update.used,
          size: update.size,
          ...(cost !== undefined ? { cost } : {}),
          ts: Date.now(),
        },
      ];
    }
    case "notice": {
      // the adapter's own word to the person (a hook that timed out, a server that did not
      // start), which it sends as a notice only because session.ts declares the capability. The
      // text is plain: the adapter strips the markdown a hook's message carried.
      const title = update.title.trim();
      const detail = update.description?.trim();
      if (!title && !detail) return [];
      const severity = update.severity === "warning" || update.severity === "error" ? update.severity : "info";
      return [
        {
          type: "agent-notice",
          severity,
          // a notice with nothing but a description still has one sentence to lead with
          title: title || (detail as string),
          ...(title && detail ? { detail } : {}),
          ts: Date.now(),
        },
      ];
    }
    default:
      // plans, mode/compaction updates: nothing renders them yet. Slash commands
      // are taken by the session before they reach here, since they are not transcript content.
      log.debug(tag, `acp: ignoring ${update.sessionUpdate}`);
      return [];
  }
}

function textOf(content: { type: string; text?: string }, tag: string, what: string): string | null {
  if (content.type === "text" && typeof content.text === "string") return content.text;
  log.debug(tag, `acp: dropping non-text ${what} block (${content.type})`);
  return null;
}

function endOf(
  toolId: string,
  memo: ToolMemo,
  status: "completed" | "failed",
  sink?: ImageSink,
  background?: BackgroundSink,
  wakeup?: WakeupSink,
  stopped?: StopSink,
): AgentEvent {
  memo.ended = true;
  // a command's output keeps its end, whichever way it came; anything else is read from its start
  const cut = memo.kind === "execute" ? truncateEnd : truncate;
  const output = [printedBlock(memo, status), summarizeToolOutput(memo.content, memo.rawOutput, cut)]
    .filter(Boolean)
    .join("\n");
  // the text has gone into the output, and the memo stays for the life of the agent's process
  delete memo.printed;
  delete memo.shown;
  delete memo.past;
  delete memo.over;
  // a command sent to the background has only started: its row stays open, marked, and the
  // session ends it once the command has (background.ts). The wire says nothing more about it.
  if (status === "completed" && memo.kind === "execute" && background) {
    const start = backgroundStart(memo.input, output);
    if (start && background(toolId, start)) return { type: "tool-update", toolId, background: true };
  }
  // the agent stopped a task itself: this call closes like any other, and the row held for the
  // task ends with it. A stop that failed stopped nothing, and that row waits on.
  if (status === "completed" && stopped) {
    const taskId = stoppedTask(memo.name || memo.title, memo.input);
    if (taskId !== null) stopped(taskId);
  }
  // a wakeup the agent booked has only been booked: the row stays open, saying when, and the
  // session ends it when the agent is back (wakeup.ts). The adapter names the call by its title
  // where it sends no name.
  if (status === "completed" && wakeup) {
    const name = memo.name || memo.title;
    const until = wakeupAt(name, memo.input);
    if (until !== null) {
      wakeup(toolId, until);
      return { type: "tool-update", toolId, background: true, until };
    }
    // the loop's end books nothing and closes like any call, and the row held for the booking
    // before it has nothing left to wait for
    if (loopEnds(name, memo.input)) wakeup(toolId, null);
  }
  const images = sink ? toolImages(memo.content, sink) : [];
  // read off the whole of what the call returned: the output above is cut to length, and a spawn's
  // opens with its brief, which is often longer than the cut
  const detached = status === "completed" && !!memo.spawns && spawnDetached(wholeText(memo.content, memo.rawOutput));
  return {
    type: "tool-end",
    toolId,
    output,
    isError: status === "failed" || (memo.exit ?? exitCodeOf(memo.rawOutput)) > 0,
    ...(detached ? { detached: true } : {}),
    ...(images.length ? { images } : {}),
  };
}

/** What a command printed on the terminal channel, as the block its row ends with. Fenced the way
 * the Claude adapter fences the same text for a client with no terminal, so a row reads the same
 * whichever way its output came: a `console` block, a plain one for a command that failed, and
 * nothing for a command that printed nothing. The fence is picked for the text the row keeps: a
 * cut can land inside a line and leave a run of backticks opening one. */
function printedBlock(memo: ToolMemo, status: "completed" | "failed"): string {
  const past = memo.past ?? "";
  const printed = ((memo.printed ?? "") + past).trimEnd();
  if (!printed.trim()) return "";
  const kept = truncateEnd(printed, KEPT, (memo.over ?? 0) - past.length);
  const fence = fenceFor(kept);
  return `${fence}${status === "failed" ? "" : "console"}\n${kept}\n${fence}`;
}

/** The fence for text that may hold fences of its own: one backtick longer than the longest run
 * opening a line of it, where three spaces of indent still open a line, as markdown reads them.
 * A command that prints a markdown file would otherwise close its own block at the file's first
 * fence. The Claude adapter's rule for the content block it fences (`markdownEscape`). */
function fenceFor(text: string): string {
  let ticks = 3;
  for (const [, run] of text.matchAll(/^ {0,3}(`{3,})/gm)) ticks = Math.max(ticks, run!.length + 1);
  return "`".repeat(ticks);
}

/** every word the call returned, uncut */
function wholeText(content: ToolCallContent[], rawOutput: unknown): string {
  const parts = content.flatMap((c) => (c.type === "content" && c.content.type === "text" ? [c.content.text] : []));
  if (typeof rawOutput === "string") parts.push(rawOutput);
  return parts.join("\n");
}

/** the pictures among a call's content blocks (a read of a screenshot is one image block and no
 * text), each handed to the sink and named for the row. A block in a format the shell would not
 * draw is left out; the row then reads as a call that printed nothing. */
export function toolImages(content: ToolCallContent[], sink: ImageSink): ToolImage[] {
  const out: ToolImage[] = [];
  for (const c of content) {
    if (c.type !== "content" || c.content.type !== "image") continue;
    const img = toolImage(c.content.data, c.content.mimeType);
    if (!img) continue;
    sink(img.ref.file, img.bytes);
    out.push(img.ref);
  }
  return out;
}

/** A command's exit code, where the agent reports one beside the output. OpenCode marks every shell
 * call it ran as completed, a refused write included, and says how it went only here. Codex sends
 * one as the whole raw output of a command it gave no terminal (a read, a listing). */
function exitCodeOf(rawOutput: unknown): number {
  const raw = asRecord(rawOutput);
  const exit = asRecord(raw.metadata).exit ?? raw.exit_code;
  return typeof exit === "number" ? exit : 0;
}

/** what the chat shows under a finished tool row: the agent's content blocks, else its raw output.
 * A picture is a content block of its own (toolImages) and never words: a read of a screenshot
 * has said everything once the picture is on the row, so its raw output, which is the same
 * picture as a base64 dump, is not the fallback. */
export function summarizeToolOutput(
  content: ToolCallContent[],
  rawOutput: unknown,
  cut: (s: string) => string = truncate,
): string {
  const parts: string[] = [];
  let pictured = false;
  for (const c of content) {
    if (c.type === "content") {
      if (c.content.type === "text") parts.push(c.content.text);
      else if (c.content.type === "image") pictured = true;
    } else if (c.type === "diff") {
      // fenced as a diff so the chat colors it without a `--- path` header to key on: the row above
      // already names the file, and it named it with the worktree path spelled out in full
      const body = unifiedDiff(c.oldText ?? "", c.newText);
      if (body) parts.push(`\`\`\`diff\n${body}\n\`\`\``);
    }
    // a terminal block is a marker and no text: what the command printed comes beside it, on the
    // terminal channel (terminalOf), or from a client terminal, which toyon does not offer
  }
  if (parts.length > 0) return cut(parts.join("\n"));
  if (pictured) return "";
  if (typeof rawOutput === "string") return cut(rawOutput);
  if (rawOutput && typeof rawOutput === "object") {
    const rec = rawOutput as Record<string, unknown>;
    for (const k of ["formatted_output", "output", "stdout", "text"])
      if (typeof rec[k] === "string") return cut(rec[k] as string);
    // an exit code and nothing else is how the command went, which the row's mark says (exitCodeOf)
    if (Object.keys(rec).every((k) => k === "exit_code")) return "";
    return cut(JSON.stringify(rawOutput, null, 1));
  }
  return "";
}

/** how much of a call's output its row keeps. The transcript holds it, and every tab that opens
 * the chat replays the transcript. */
const KEPT = 4000;

export function truncate(s: string, max = KEPT): string {
  return s.length > max ? `${s.slice(0, max)}\n… (${s.length - max} more chars)` : s;
}

/** The cut for what a command printed, which keeps the end: how it went is in its last lines (a
 * test count, the error it stopped on), and they are what its row showed while it ran. Text that
 * is one fenced block is cut inside the fence, so the block still opens, and closes on a fence as
 * long as the one it opened with. `dropped` is how much was let go ahead of `s` before it got here. */
export function truncateEnd(s: string, max = KEPT, dropped = 0): string {
  const ticks = /^`{3,}/.exec(s)?.[0] ?? "";
  const open = ticks && s.endsWith(`\n${ticks}`) ? s.indexOf("\n") + 1 : 0;
  const body = open ? s.slice(open, -ticks.length - 1) : s;
  const cut = Math.max(0, body.length - max) + dropped;
  if (cut === 0) return s;
  const kept = `… (${cut} earlier chars)\n${body.slice(-max)}`;
  if (!open) return kept;
  // the fence the block came in was long enough for its whole lines; the line the cut opened is new
  const fence = "`".repeat(Math.max(ticks.length, fenceFor(kept).length));
  return `${fence}${s.slice(ticks.length, open)}${kept}\n${fence}`;
}

/** What the composer's `/` picker renders, out of what the agent advertised. Names go through
 * verbatim: the Claude adapter re-expands `/mcp:server:cmd` into `/server:cmd (MCP)` on the way
 * back, so normalising one here would break MCP prompts. Capped so a chatty adapter cannot flood
 * every subscribed socket on each change. One entry per name, the first: the picker keys its rows
 * by name, and a name advertised twice (a user and a project command both called `review`) left a
 * stale row behind when the list narrowed. */
export function mapCommands(cmds: AvailableCommand[]): AgentCommand[] {
  const seen = new Set<string>();
  return cmds
    .filter((c) => {
      if (typeof c.name !== "string" || c.name.length === 0 || c.name.length > 120 || seen.has(c.name)) return false;
      seen.add(c.name);
      return true;
    })
    .slice(0, 300)
    .map((c) => ({
      name: c.name,
      description: c.description ?? "",
      // ACP v1: AvailableCommandInput is the unstructured variant, so the hint is always here.
      // The v2 schema widens it to a union and this will need a `c.input.type` check first.
      ...(c.input?.hint ? { hint: c.input.hint } : {}),
    }));
}

/** ACP's "cancelled" is what the old transcripts call "interrupted"; keep one word in the shell */
export function mapStopReason(r: StopReason): string {
  return r === "cancelled" ? "interrupted" : r;
}
