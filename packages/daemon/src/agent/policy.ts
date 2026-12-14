// Answers an agent's session/request_permission. The bounds come first in every mode: a write
// outside the worktree is rejected, and the reason is written into the transcript for the person,
// since ACP's response carries an outcome and no reason for the agent. Inside them the worktree's mode
// decides: `sandbox` and `auto` allow writes and sandboxed commands, `ask` (and `plan`, should a
// write arrive in it) turns each into a card for a person. A plan approval, `switch_mode` (Claude's
// ExitPlanMode, Codex's plan review), is a card in every mode: approving a plan nobody read is not
// a decision toyon can make. An agent with no OS sandbox of any kind has nothing under its commands,
// so each one is a card in every mode; and toyon's own secrets are refused to every tool, reads
// included. An agent that sandboxes its own commands runs them without asking, so the command it
// does ask about is one its sandbox would not take, and a yes runs it with nothing under it. So
// does the command Claude Code marks to run without its sandbox. Either is a card in `sandbox`,
// `ask` and `plan`. `auto` is the one mode that answers it yes, which is why only a person puts a
// chat in it. A request to widen the sandbox itself outlasts the command that asked, so it is a
// card in `auto` too.
// In `sandbox` the card for Claude's marked command says `review`: the session may put the command
// to a reviewer model first and draw the card only when that does not find it safe. The verdict
// here stays a card, so a session with no reviewer needs to know nothing about it. Never in `ask`
// or `plan`, where the person asked to read every command; never for a command left running in the
// background, which outlasts the one reading; never for Codex, whose request can name a folder and
// a host the command text does not.
// Toyon's own MCP tools pass in every mode: their arguments are routes and project names, not
// files, and the daemon checks them when the call lands.

import { isAbsolute, resolve } from "node:path";
import type {
  PermissionOption,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk/unstable";
import { DEFAULT_PERMISSION_MODE, type PermissionMode, PRESS_TOOL } from "@toyon/shared";
import { toyonTool } from "./acp/map.ts";
import { canonical, within } from "./bounds.ts";
import type { Confinement } from "./registry.ts";
import type { Bounds } from "./sandbox.ts";

export type Verdict =
  | { kind: "allow" }
  | { kind: "reject"; tool: string; path: string; reason: string }
  /** `escapes`: the yes would let a command out of the agent's own sandbox, which the card says.
   * `review`: a reviewer model may give that yes in the person's place. */
  | { kind: "prompt"; escapes?: true; review?: true };

/** tool kinds that never write through the file tools; their side effects are the sandbox's job */
const NON_WRITE_KINDS = new Set(["execute", "read", "search", "fetch", "think"]);

/** the paths a call's raw input names, under the keys the agents use */
export function inputPaths(input: unknown): string[] {
  const raw: string[] = [];
  if (input && typeof input === "object") {
    const rec = input as Record<string, unknown>;
    // Claude says file_path, OpenCode filepath
    for (const k of ["file_path", "filepath", "filePath", "notebook_path", "path"]) {
      if (typeof rec[k] === "string") raw.push(rec[k] as string);
    }
    if (Array.isArray(rec.paths)) for (const p of rec.paths) if (typeof p === "string") raw.push(p);
  }
  return raw;
}

/** every path the request names: ACP locations first, then the raw tool input's usual keys */
export function requestedPaths(req: RequestPermissionRequest): string[] {
  const raw: string[] = [];
  for (const loc of req.toolCall.locations ?? []) if (typeof loc.path === "string") raw.push(loc.path);
  raw.push(...inputPaths(req.toolCall.rawInput));
  return [...new Set(raw)];
}

/** A request to widen the agent's own sandbox rather than to run one call: Codex's
 * `request_permissions` tool sends the profile it wants as `permissions`, and a command that asks
 * for more than the sandbox gives carries `additionalPermissions`. */
function widensSandbox(req: RequestPermissionRequest): boolean {
  const input = req.toolCall.rawInput;
  if (!input || typeof input !== "object") return false;
  const rec = input as Record<string, unknown>;
  return [rec.permissions, rec.additionalPermissions].some((p) => !!p && typeof p === "object");
}

/** Claude Code's Bash input can say to run the command with no sandbox, and Claude Code does so on
 * a yes unless its settings forbid the flag. Read loosely: a string may be taken for the boolean,
 * and a card too many costs one press. */
function leavesSandbox(req: RequestPermissionRequest): boolean {
  const input = req.toolCall.rawInput;
  if (!input || typeof input !== "object") return false;
  const flag = (input as Record<string, unknown>).dangerouslyDisableSandbox;
  return flag !== undefined && flag !== null && flag !== false && flag !== "false";
}

/** Claude's Bash input for a command it leaves running; read as loosely as the sandbox flag */
function backgrounded(req: RequestPermissionRequest): boolean {
  const input = req.toolCall.rawInput;
  if (!input || typeof input !== "object") return false;
  const flag = (input as Record<string, unknown>).run_in_background;
  return flag !== undefined && flag !== null && flag !== false && flag !== "false";
}

/** the shell command a request would run, when it names one as text */
export function requestedCommand(req: RequestPermissionRequest): string | null {
  const input = req.toolCall.rawInput;
  if (!input || typeof input !== "object") return null;
  const command = (input as Record<string, unknown>).command;
  return typeof command === "string" && command.trim() ? command : null;
}

export function decide(
  req: RequestPermissionRequest,
  bounds: Bounds,
  cwd: string,
  mode: PermissionMode = DEFAULT_PERMISSION_MODE,
  /** what holds the agent's commands, which is what a command's request means */
  confinement: Confinement = "claude-settings",
): Verdict {
  const tool = req.toolCall.name ?? req.toolCall.title ?? "tool";
  const paths = requestedPaths(req);
  const kind = req.toolCall.kind;
  // Claude's sandbox and Toyon's hold a command whatever the answer, so the policy can say yes. An
  // agent that sandboxes its own commands asks only for what that sandbox would not take (Codex:
  // a write outside the workspace, the network, its own git metadata), and the yes runs it
  // unconfined; Toyon cannot tell from the command what it touches, so a person reads it. The
  // same holds for the one command Claude's sandbox does not hold: the one marked to run without it.
  const widens = confinement === "adapter-sandbox" && widensSandbox(req);
  const escapes =
    widens ||
    (confinement === "adapter-sandbox" && kind === "execute") ||
    (confinement === "claude-settings" && leavesSandbox(req));
  // `auto` is the person's word that one command may leave the sandbox with nobody asked. A wider
  // sandbox is every later command's too, so that request is still theirs to read.
  const held = escapes && (mode !== "auto" || widens);
  const commandAsks = held || (kind === "execute" && confinement === "none");
  const review =
    held &&
    mode === "sandbox" &&
    confinement === "claude-settings" &&
    kind === "execute" &&
    requestedCommand(req) !== null &&
    !backgrounded(req);
  const card: Verdict = held
    ? { kind: "prompt", escapes: true, ...(review ? { review: true } : {}) }
    : { kind: "prompt" };
  // Claude's ExitPlanMode arrives here: a plan to read and a set of "yes, and…" options. Allowing
  // it would approve the plan and start the edits without anyone having seen it, so it is the one
  // request a person answers in every mode.
  if (kind === "switch_mode") return { kind: "prompt" };
  // Toyon's own tools write nothing through the file tools, and their arguments are the daemon's
  // to check when the call lands. What handoff proposes is the person's to decide on its own
  // card, so a permission card in front of it would be two gates for one decision. Allowed in
  // every mode, but for a press in ask mode: it does to the preview what a hand would, and ask
  // mode's word is that a person reads each act first. The tool holds the same line when the
  // call lands, so an agent that never asks here gets a refusal, not a press.
  const own = toyonTool(req.toolCall);
  if (own === PRESS_TOOL && mode === "ask") return { kind: "prompt" };
  if (own !== null) return { kind: "allow" };
  // in ask, what is inside the bounds is still a person's call; the bounds are checked first so an
  // outside write is a refusal with a reason, never a card offering to allow it
  const asks = mode === "ask" || mode === "plan";
  if (paths.length === 0) {
    if (kind === "execute" || escapes) return asks || commandAsks ? card : { kind: "allow" };
    if (kind && NON_WRITE_KINDS.has(kind)) return { kind: "allow" };
    if (kind === "edit" || kind === "delete" || kind === "move") {
      return {
        kind: "reject",
        tool,
        path: "",
        reason: "The call named no file path, so Toyon cannot tell whether it stays inside the worktree.",
      };
    }
    // a call that names no path and is not a write: another server's MCP tool. It writes nothing
    // through the file tools, so it is allowed in every mode.
    return { kind: "allow" };
  }
  for (const raw of paths) {
    const target = canonical(isAbsolute(raw) ? raw : resolve(cwd, raw));
    if (bounds.denyRead.some((d) => within(target, d))) {
      return {
        kind: "reject",
        tool,
        path: raw,
        reason: "The file holds Toyon's own credentials, which no agent reads or writes.",
      };
    }
    if (bounds.denyWrite.some((d) => within(target, d))) {
      return {
        kind: "reject",
        tool,
        path: raw,
        reason: "Agent settings, hooks and plugin code are yours to change, never the agent's.",
      };
    }
    // reads are open everywhere but the secrets, as they are in the OS sandbox, and a command's paths
    // are that sandbox's to confine; only a file tool that writes is held to allowWrite here
    if (kind && NON_WRITE_KINDS.has(kind)) continue;
    if (!bounds.allowWrite.some((a) => within(target, a))) {
      return {
        kind: "reject",
        tool,
        path: raw,
        reason: "The path is outside this worktree; Toyon confines every edit to it.",
      };
    }
  }
  // a read that names a path (Claude's Read, a search scoped to a directory) is never a card
  if (kind && NON_WRITE_KINDS.has(kind) && kind !== "execute" && !escapes) return { kind: "allow" };
  return asks || commandAsks ? card : { kind: "allow" };
}

/** the rules with nobody to ask. A side session (naming, planning, a recap) has no chat to draw a
 * card in and is only ever asked to read, so it runs as `plan`: a read inside the bounds passes,
 * and anything that would have been a card is refused quietly rather than shown to anyone. */
export function decideUnattended(
  req: RequestPermissionRequest,
  bounds: Bounds,
  cwd: string,
  confinement?: Confinement,
): RequestPermissionResponse {
  const verdict = decide(req, bounds, cwd, "plan", confinement);
  if (verdict.kind !== "prompt") return pickOption(req.options, verdict);
  const tool = req.toolCall.name ?? req.toolCall.title ?? "tool";
  return pickOption(req.options, { kind: "reject", tool, path: "", reason: "nobody is watching this session" });
}

/** the option that carries the verdict: allow_once (never allow_always, which would persist a
 * rule and widen the agent's own permissions), or a reject that does not cancel the turn when the
 * agent offers one.
 *
 * `prompt` is excluded on purpose. It has no option to pick, and the `else` below would answer it
 * as a reject, so a caller that forgets to hold it open gets a type error instead of an agent
 * that is silently denied. */
export function pickOption(
  options: PermissionOption[],
  verdict: Exclude<Verdict, { kind: "prompt" }>,
): RequestPermissionResponse {
  const byKind = (k: PermissionOption["kind"]) => options.filter((o) => o.kind === k);
  let chosen: PermissionOption | undefined;
  if (verdict.kind === "allow") {
    chosen = byKind("allow_once")[0] ?? byKind("allow_always")[0];
  } else {
    const rejects = byKind("reject_once");
    chosen = rejects.find((o) => o.optionId !== "cancel") ?? rejects[0] ?? byKind("reject_always")[0];
  }
  return chosen
    ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
    : { outcome: { outcome: "cancelled" } };
}
