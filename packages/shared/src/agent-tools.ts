// What counts as "this turn changed something the preview should reload for". Two signals, one
// question, because transcripts written before the ACP adapter carry Claude tool names only:
//
// EDIT_KINDS — the ACP tool kind on tool-start. Bash-like "execute" is here on purpose: `bun add`,
//   migrations and codegen change the app without an edit tool.
// EDIT_TOOLS — the fallback for events without a kind: the Claude tool names, Bash included.

import { ASK_TOOL, TOOL_SEARCH, type ToolKind } from "./protocol/events.ts";

export const EDIT_KINDS: ReadonlySet<ToolKind> = new Set<ToolKind>(["edit", "delete", "move", "execute"]);
export const EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"]);

/** did this tool-start touch the app? */
export function isEditTool(ev: { name: string; kind?: ToolKind }): boolean {
  return ev.kind ? EDIT_KINDS.has(ev.kind) : EDIT_TOOLS.has(ev.name);
}

// The narrower question a recap asks: did it write a file? A shell command can change the app
// without being an edit anyone would count, so `execute` and Bash are left out here.
export const WRITE_KINDS: ReadonlySet<ToolKind> = new Set<ToolKind>(["edit", "delete", "move"]);
export const WRITE_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export function isWriteTool(ev: { name: string; kind?: ToolKind }): boolean {
  return ev.kind ? WRITE_KINDS.has(ev.kind) : WRITE_TOOLS.has(ev.name);
}

// A call whose input the agent writes out token by token: its row exists before the path or
// command it names has arrived, and until then the call is being written, not run. A think or a
// mode switch has nothing to write, so an empty input there is the whole call. A tuple, so the
// phrase the shell prints per kind is typed over exactly this set.
export const WRITTEN_KINDS = ["read", "edit", "delete", "move", "search", "execute", "fetch"] as const;
export type WrittenKind = (typeof WRITTEN_KINDS)[number];

export function isWrittenKind(kind: string | undefined): kind is WrittenKind {
  return (WRITTEN_KINDS as readonly string[]).includes(kind ?? "");
}

/** The agent is still writing this call: it takes an input and none has arrived. Two calls
 * outside WRITTEN_KINDS are written, both sent by the adapter with no kind of their own: an ask
 * (ASK_TOOL), whose question is the longest input an agent types, and a ToolSearch, whose query
 * lands only after the call opens. The daemon reads this to end a call a message steered into the
 * turn cut off (acp/map.ts `abandoned`), and the shell to drop the row such a call leaves
 * (chat/group.ts `cutOff`) and to say what is being written. */
export function writingCall(call: { name: string; kind?: string }, input: unknown): boolean {
  return (isWrittenKind(call.kind) || call.name === ASK_TOOL || call.name === TOOL_SEARCH) && emptyInput(input);
}

/** An MCP server's tool, under the name an adapter gives it: Claude's `mcp__<server>__<tool>`, or
 * `<server>/<tool>`. Neither is a word anyone would print, so this reads the two words out of it:
 * the server as named, and the tool as words, its underscores and hyphens read as spaces. The
 * split is at the first `__` after the prefix, so a server with one underscore of its own keeps
 * it; a server written with a double underscore is the one spelling this cannot tell apart, and
 * such a name is read with the shorter server. Null for a name that is not an MCP tool's. */
const MCP_NAME = /^(?:mcp__(.+?)__(.+)|([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+))$/;

export function mcpTool(name: string): { server: string; tool: string } | null {
  const m = MCP_NAME.exec(name);
  if (!m) return null;
  const server = m[1] ?? m[3] ?? "";
  const tool = m[2] ?? m[4] ?? "";
  return { server, tool: tool.replace(/[_-]+/g, " ").trim() };
}

/** An MCP tool's wire name as claude-agent-acp titles the call, `<server>: <tool>`, split where
 * `mcpTool` splits and the tool left as spelled. It is the name again and not a sentence about the
 * call, so a title equal to it says nothing the name does not. Null for a name that is not an MCP
 * tool's. */
export function mcpNameTitle(name: string): string | null {
  const m = MCP_NAME.exec(name);
  return m ? `${m[1] ?? m[3]}: ${m[2] ?? m[4]}` : null;
}

/** no input yet: nothing, or the empty list of locations a call with no raw input starts as */
export function emptyInput(input: unknown): boolean {
  if (!input || typeof input !== "object") return true;
  const rec = input as Record<string, unknown>;
  return Object.keys(rec).every((k) => k === "locations" && Array.isArray(rec[k]) && rec[k].length === 0);
}
