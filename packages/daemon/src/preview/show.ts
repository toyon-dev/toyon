// The `show` tool: the agent offers the person a page of the preview. Nothing here reaches a
// page, and nothing moves: the call's row in the chat carries a press that sends the person's own
// preview to the path (the shell's toolCall.ts), and the preview goes there when they press it.
//
// An offer and not a move, because the preview is theirs. An agent works on a page of its own
// (shot.ts), and a preview sent somewhere under a hand loses what was typed on the page it left.
// So there is no card and no mode refuses it: until the person presses, nothing has happened.

import { PREVIEW_PATH, PREVIEW_PATH_MAX, SHOW_TOOL } from "@toyon/shared";
import type { McpTool, McpToolResult, ToolProvider } from "../agent/mcp.ts";

export interface ShowDeps {
  /** whether the worktree is on the record */
  known: (worktreeId: string) => boolean;
}

const SHAPE = "show takes { path: string }: a page of the preview, starting with one slash, such as /orders?tab=open.";

const refused = (text: string): McpToolResult => ({ text, isError: true });

export class ShowTool implements ToolProvider {
  constructor(private d: ShowDeps) {}

  tool(): McpTool {
    return {
      name: SHOW_TOOL,
      description:
        "Offer the person a page of this worktree's preview: they get a row in the chat that opens it in their own preview. Their preview does not move until they press it. Use it once, when you built or changed a page they are not on, or when the address carries the state they should see. Your own page does not go with it: what you did there reaches theirs only where it is in the address, a cookie or local storage.",
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "The page, as a path on the preview: /settings, /orders?tab=open.",
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
    };
  }

  call(worktreeId: string, args: unknown): McpToolResult {
    const path = parse(args);
    if (path === null) return refused(SHAPE);
    if (!this.d.known(worktreeId)) return refused("unknown worktree");
    return {
      text: `Offered: the person has a row in the chat that opens ${path} in their preview. Their preview has not moved, and goes there when they press it.`,
    };
  }
}

/** the path that was offered, or null when the input names none */
export function parse(args: unknown): string | null {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const { path } = args as { path?: unknown };
  return typeof path === "string" && path.length <= PREVIEW_PATH_MAX && PREVIEW_PATH.test(path) ? path : null;
}
