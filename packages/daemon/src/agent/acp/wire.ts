// What the wire does not carry, per adapter, and what toyon does about it. Every guess the daemon
// makes about a tool call, every private `_meta` key it reads and every update it drops is a row
// here, with the code that fills the hole and where the fix stands outside toyon. The rows are
// facts about the version registry.ts pins: a bump fails wire.test.ts until `at` moves, which is
// the moment to read each row against the new dist and flip the ones it closed. A site that can
// stand down reads its row through `wireFlags`; one that is the fallback for any agent that sends
// neither says so in `here` and reads nothing.

export interface WireGap {
  /** what the adapter does not send, or sends in a shape of its own, at the version in `at` */
  gap: string;
  /** what toyon does about it, and in which file */
  here: string;
  /** where the fix stands outside toyon: the ask, the issue or PR, or shipped and behind what */
  upstream: string;
  /** still true of the pinned version, so the code named in `here` runs. A row flipped closed
   * stands its site down; the row and the code go once a release has run that way. */
  open: boolean;
}

export interface AdapterWire {
  /** the adapter version the rows were read against; registry.ts pins the same one */
  at: string;
  gaps: Record<string, WireGap>;
}

/** the rows a site reads by name; every other row is read by a person. An adapter with no row
 * under a name is assumed to have the gap, since the daemon's inference is the fallback for any
 * agent that sends neither. */
export interface WireFlags {
  /** nothing says a call started running: the quiet-second release (session.ts holdInput) */
  noStartSignal: boolean;
  /** a call a steer dropped mid-input gets no terminal status: the marking (map.ts preempted) */
  cutCallUnreported: boolean;
  /** a backgrounded command's finish is off the wire: the tail of its output (background.ts) */
  backgroundFinish: boolean;
  /** a model id off the advertised list is refused unread: the id is left unsent (session.ts applyOption) */
  modelIdOffList: boolean;
  /** nothing marks where a turn the agent runs with no prompt out starts or ends: the quiet alone
   * ends it (session.ts trackOwn) */
  ownTurnUnmarked: boolean;
}

const FLAG_NAMES = [
  "noStartSignal",
  "cutCallUnreported",
  "backgroundFinish",
  "modelIdOffList",
  "ownTurnUnmarked",
] as const;

const CLAUDE: AdapterWire = {
  at: "0.117.1",
  gaps: {
    partialInput: {
      gap:
        "A call's input arrives one top-level field at a time, as `tool_call_update`s carrying `rawInput` and " +
        "nothing else, and nothing marks a refine partial or the last one whole. The whole input of a read " +
        "or a plain command arrives the same way.",
      here:
        "map.ts holds the refine (`held`) and sends it with whatever shows the call has moved on: its " +
        "content, a status, the next call, or the quiet second below. The fallback for every agent; no flag.",
      upstream: "Not asked yet. A mark on the last refine, or no partial refines at all, would retire the hold.",
      open: true,
    },
    noStartSignal: {
      gap:
        "Nothing says a call started running: `tool_call` when it is written, then one update with " +
        "`completed` or `failed` when it returns. The `in_progress` beats since 0.95.0 ride Claude Code's " +
        "tool progress, seconds into a long tool, never at the start. A command's output (terminalChannel) " +
        "starts three seconds into it, so its first chunk is a late sign, and a quick command gives none.",
      here:
        "session.ts holdInput releases a held input after a quiet second, so a running call does not read " +
        "as still being written; the shell counts the oldest open call as the one executing. A command's " +
        "first chunk of output releases a held input too (map.ts), as any update that is not a refine does. " +
        "Flag: the timer.",
      upstream:
        "Owed to agentclientprotocol/claude-agent-acp: a PreToolUse hook sending `in_progress` on the call's " +
        "id (0.95.0 has one, for v2 Edit and Write previews only). Then mapUpdate forwards it as the start " +
        "stamp and the shell shines from it rather than from the head of the batch.",
      open: true,
    },
    terminalChannel: {
      gap:
        "A command's output comes on private `_meta` keys, to a client declaring " +
        "`clientCapabilities._meta.terminal_output_delta`, and declaring it moves every command's result " +
        "there as well. While a command runs (since 0.108.0): updates with no status carrying " +
        "`terminal_output_delta`, text to add, or `terminal_output`, the whole output again, polled every " +
        "half second once Claude Code has made the command a task, three seconds in. The result: the " +
        "whole output on one of the same keys, then a second update with the status and `terminal_exit`, " +
        "and no text content block. Nothing tells the result's output from a chunk of a command still " +
        "running. A command sent to the background gets `terminal_exit` with a null code when its task " +
        "ends, on an update with no status.",
      here:
        "session.ts declares the key at initialize. map.ts keeps the text per call (terminalOf), ends the " +
        "row with it fenced as the adapter fences the content block it replaces, in a fence longer than " +
        "any the output opens a line with (endOf, the adapter's rule since 0.117.0), and reads a " +
        "backgrounded command's notice off it. session.ts holdOutput sends a chunk to the tabs watching " +
        "the row, never to the transcript, 100 ms after it arrives unless the status came first, so a " +
        "result is not sent as a chunk and again as the end. The " +
        "late exit of a backgrounded command goes unread: it has no code, and the session log's notice " +
        "has. No flag: an agent that sends none of the keys is read as before.",
      upstream:
        "The keys are the terminal extension Zed's adapters started; ACP v2 has display terminals of its " +
        "own. Not asked: the status on the update that carries the result's output would retire the hold.",
      open: true,
    },
    cutCallUnreported: {
      gap:
        "A call a steered message pre-empted while its input streamed got nothing: no status, no update. " +
        "Since 0.117.0 a client's steer goes at `next` (steerPriority) and pre-empts nothing, so a steer " +
        "drops no call. A cancel closes every open call with `failed`.",
      here:
        "map.ts marks every open call of the main agent's when a steer is injected (`preempted`) and ends a " +
        "marked or still-writing call when the agent's next word or call arrives (`abandoned`, `cut: true` " +
        "on the tool-end). Flag: the marking; the writing check stays as the fallback. Closed with " +
        "steerPriority: a steer at `next` joins between steps, so no call is dropped and the marking would " +
        "end a running call as never written when the next one opens.",
      upstream: "Moot since 0.117.0: only the adapter's own goal control still sends `now`, and toyon never calls it.",
      open: false,
    },
    steerPriority: {
      gap:
        "Closed since 0.117.0 (agentclientprotocol/claude-agent-acp#1809): a message steered into a running " +
        "turn goes at the SDK priority `next`, taken in at the next tool boundary with the tool results, and " +
        "at `later` while a permission or an elicitation is open, which waits for the running cycle to end. " +
        "`now`, which aborts the step the CLI is on (since CLI 2.1.286 a foreground tool moves to the " +
        "background instead), is kept for the adapter's own goal control. A client cannot choose: " +
        "`_meta.steering.priority` is not read.",
      here:
        "session.ts sends a card's follow-up (an image, a note, the edited plan) before the card's reply " +
        "resolves so it lands on `later`. No flag: the ordering is harmless either way.",
      upstream:
        "Shipped in 0.117.0 as the default, which is the one priority toyon asked for. The client's choice " +
        "that #1175 and #1350 asked for is still unreviewed and nothing here needs it.",
      open: false,
    },
    backgroundFinish: {
      gap:
        "A command sent to the background returns at once with a task id and an output path, and the wire " +
        "says nothing more of it but a `terminal_exit` with no code when its task ends (terminalChannel).",
      here:
        "background.ts tails the output file into the row and reads the finish off Claude Code's own session " +
        "log, on four strings toyon does not own. A task the agent stops gets no notice there, and its row " +
        "ends on the TaskStop call naming it. Flag: the sink mapUpdate keeps a background row open through.",
      upstream:
        "Shipped: `async_task_spawned`, `async_task_progress`, `async_task_state_update` and " +
        "`_session/async_task/stop`, but only to a client declaring `_meta.jetbrains.air.capabilities` with " +
        "`asyncTasks` at initialize; no AIR-only key reaches any other client. Ask for a neutral capability, " +
        "or declare that meta.",
      open: true,
    },
    wakeupUnreported: {
      gap:
        "A wakeup the agent books for itself (ScheduleWakeup) returns at once with the delay taken, the turn " +
        "ends, and the wire says nothing about the agent being due back, or when; the turn that fires is an " +
        "autonomous one with no link to the call.",
      here:
        "wakeup.ts reads the delay off the call's input, holds the row until the next turn, and lets go a " +
        "grace past the booked time when none came. No flag.",
      upstream:
        "Not asked. The AIR async-task lifecycle is the nearest shape; a booked wakeup as a task with its " +
        "due time would retire the hold.",
      open: true,
    },
    ownTurnUnmarked: {
      gap:
        "A cycle Claude Code starts on its own (a background task's notice, a wakeup that fires) has no " +
        "prompt to answer, and its start and end go as a task to an AIR client alone. Any other client can " +
        "read both off `usage_update`: one with no `cost` each time the model starts a reply, which comes " +
        "with the thinking block and so up to a minute ahead of the first word or call, and one with `cost` " +
        "at the cycle's result. Between a tool's result and the next call the wire is silent for as long as " +
        "the model thinks, a minute on a long context, since signature-only thinking sends no chunk.",
      here:
        "session.ts trackOwn opens the turn on the first figure and lets the quiet end it only after the " +
        "second; a result that arrives over a call still open is a subagent's, and the turn goes on. With " +
        "no result the turn is let go after OWN_STALL_MS. Flag: the marks; an agent without them ends on " +
        "the quiet alone.",
      upstream:
        "Not asked. The AIR async-task lifecycle carries the real start and end; a neutral capability for " +
        "it would retire the reading of `cost`.",
      open: false,
    },
    modelIdOffList: {
      gap:
        "Closed since 0.107.3: `session/set_config_option` passes a model id the picker did not list on to " +
        "Claude Code, and the id becomes the current value with a row of its own. An id Claude Code will " +
        "not run is still refused, as -32602 `Invalid value for config option model: <id>. <reason>`.",
      here:
        "session.ts applyOption sends a wanted id the list lacks as written and lets the record follow the " +
        "id that comes back. An invalid-params refusal is the agent's answer, not a failed turn: the id is " +
        "then placed on the list (`relistChoice`), or the chat says it is not offered and the record is " +
        "cleared. Flag: the send; for an agent with the gap the id is placed on the list or left unsent.",
      upstream: "Shipped in 0.107.3. The shell's picker offering an id that was typed is what is left, and is toyon's.",
      open: false,
    },
    subagentMeta: {
      gap:
        "A subagent's calls stream into the parent session stamped `_meta.claudeCode.parentToolUseId`; the " +
        "spawn flag is set for one client only, so the tool's name (Agent, Task) stands in for it.",
      here: "map.ts spawnOf reads the stamp and the names, and nests the rows under the spawning call. No flag.",
      upstream:
        "The ACP draft for subagent sessions (agent-client-protocol#1992) is the real shape; the adapter " +
        "serves it behind the AIR `nativeSubagentSessions` capability only.",
      open: true,
    },
    mcpTitleRespelled: {
      gap:
        "Since 0.109.1 an MCP tool's `title` is its wire name respelled, `<server>: <tool>`, where it was the " +
        "wire name itself; `name` and `_meta.claudeCode.toolName` still carry `mcp__<server>__<tool>`. The " +
        "title rides the call and every update that refines it.",
      here:
        "map.ts plainTitle and toyonTitle fold the respelling back to the name, so the row reads the server " +
        "and the tool as words and one of Toyon's own tools keeps its bare name. A permission card keeps " +
        "the respelling as its title. No flag.",
      upstream: "Nothing to ask: a sentence about the call would be a title; this is the name.",
      open: true,
    },
    mcpServerIcon: {
      gap:
        "An MCP server's tool arrives under its wire name (`mcp__<server>__<tool>`) with the server repeated " +
        "as `_meta.claudeCode.mcpServer: { name, source }` and nothing of the server itself: not the `icons` " +
        "or `websiteUrl` the server sent at MCP initialize (spec 2025-11-25). The adapter forwards the SDK's " +
        "`mcpServer` whole; the SDK's `mcpServerStatus().serverInfo` is `{ name, version }`, so the icons " +
        "are dropped inside Claude Code, before the adapter sees them.",
      here:
        "agent-tools.ts mcpTool reads the server off the wire name and toolCall.ts draws the cube beside it; " +
        "the meta's `name` and `source` go unread. No flag.",
      upstream:
        "anthropics/claude-code#95558 (open, no maintainer reply; five earlier tickets closed by the stale " +
        "bot) asks the CLI and Desktop to render `serverInfo.icons`; the SDK host side, `serverInfo` and " +
        "the per-call `mcpServer` carrying `icons` and `websiteUrl` from the handshake, is toyon's comment " +
        "there. Then one adapter PR forwards them under the same meta key " +
        "(a fork pin can carry it meanwhile), and map.ts passes the icon that matches the theme to the row. " +
        "A second handshake from toyon or the adapter to fetch them is ruled out: it doubles every " +
        "connection, OAuth included, for a glyph.",
      open: true,
    },
    rateLimitMeta: {
      gap:
        "The account's limits are ACP's own since 0.117.1: `quota/status_update` pushes pools of meters " +
        "(the plan's five-hour and weekly windows, each model's weekly window, extra usage) to every client " +
        "unasked, `quota/status` answers them, and `agentCapabilities.quota` advertises both. What the wire " +
        "still lacks is a field for which pool is the plan's own: a model's pool is told from it by its id " +
        "and named by its label, which says the window as well (`Fable weekly`). A push comes only when a " +
        "reply moves a figure, so a session nobody has written in pushes none. A turn the limit rejects " +
        "fails with -32003, Quota exceeded, whose message is Claude Code's own words and whose `data` names " +
        "the pool, the meter and its reset.",
      here:
        "quota.ts reads the snapshot: every meter with a length and a percentage is a window, pool `plan` " +
        "is the plan itself, and any other pool's label, less a trailing `weekly`, is the name in front of " +
        "its windows. session.ts takes each push and asks `quota/status` once as a session opens. Meters " +
        "of money (extra usage) are not drawn. The refused turn's row shows the error's words and its " +
        "`data` goes unread: the push ahead of the error marks the window out, with its reset, in the " +
        "usage panel. No flag: a pool id or a label that moves changes a row's name and nothing else. The " +
        'private `usage_update._meta["_claude/rateLimit"]` is no longer read.',
      upstream:
        "Shipped as `quota/status`. Not asked yet: a mark on the pool that is the plan's own, and a model's " +
        "name on its pool apart from the window's.",
      open: true,
    },
    authStatusMeta: {
      gap:
        "Which credential the agent runs on arrives as `_auth/status_update`, advertised under " +
        "`agentCapabilities._meta.authStatus`, with no request method. Since 0.104.0 the same identity is " +
        "also pushed as ACP's own `auth/status_update` and answered on `auth/status` (`auth.status`). Since " +
        "0.117.1 a 403 that names no revoked token fails the turn as a refused request and not as a sign-out.",
      here:
        "authstatus.ts reads the private one. The daemon registers no handler for `auth/status_update`, so " +
        "that push is dropped. No flag.",
      upstream:
        "Interim extension, on both builtin adapters. Claude's first-class method has shipped and the " +
        "daemon's SDK carries it; reading it is daemon work.",
      open: true,
    },
    steeringMeta: {
      gap:
        "A message into the running turn is `_session/steering`, advertised under `_meta.steering.supported`, " +
        "with `idleBehavior: promptRequired` the one option a client may ask for.",
      here: "steering.ts and session.ts steer. No flag.",
      upstream: "Interim extension, on both builtin adapters.",
      open: true,
    },
    elicitSpelling: {
      gap:
        "AskUserQuestion comes as a form elicitation: one select per question, a free-text companion named " +
        "`question_<n>_custom`, and an option's longer sample parked in a field EnumOption has no slot for.",
      here: "elicit.ts reads the names. No flag.",
      upstream: "The spellings are the adapter's; nothing to ask until forms gain a companion field.",
      open: true,
    },
    droppedUpdates: {
      gap:
        "Updates toyon gets and does not read: `plan` (the task list; `plan_update` and `plan_removed` go " +
        "to a client declaring `clientCapabilities.plan`), `current_mode_update` beyond the plan check, " +
        "and the title the adapter generates for the session. Withheld for want of a capability toyon " +
        "does not declare: `compaction_update` (`session.compaction`; a " +
        "compaction comes as a tool call instead), `prompt_suggestions_update` (`session.promptSuggestions`, " +
        "since 0.109.0; Claude Code is not asked to predict at all without it) and `cursor_update` " +
        "(`session.cursors`; since 0.116.0 a turn's end announces a cursor for the end of the conversation " +
        "there too). Since 0.114.0 `current_mode_update` also follows the mode Claude Code itself " +
        "reports, at a turn's start or after a `session/set_mode` it answered with another mode. Since " +
        "0.117.0 the title also follows a name Claude Code gives the session mid-run.",
      here: "map.ts drops them at its default arm; session.ts reads the mode update for plan only. No flag.",
      upstream: "Shipped. Each is daemon work to read, not an ask.",
      open: true,
    },
    steerEchoUnnamed: {
      gap:
        "The adapter keeps the uuid of the message it injected and surfaces nothing of it: no update says " +
        "which words answer the steer, only that one was injected.",
      here:
        "session.ts reads the first tool-start, or a text-delta under a message other than the one the steer " +
        "cut, as the answer (`answered`, `steerMark`); deltas the pre-emption cut off can trail in and clear " +
        "it, so a stop in that window drops the message. No flag.",
      upstream: "Not asked: the echo's uuid on the first update of the answer would retire the guess.",
      open: true,
    },
    clearContextStrandsSteers: {
      gap:
        "Closed since 0.117.1 (agentclientprotocol/claude-agent-acp#1825): the plan card has no clear-context " +
        "option for any client, Claude Code's `showClearContextOnPlanAccept` setting is not read, and no " +
        "answer drops the conversation a plan was written in. From 0.108.0 to 0.117.0 that option ended the " +
        "cycle the card was asked in and started a fresh conversation under the same prompt, which stranded " +
        "a message steered into the old one and not yet read. The card's options are `exit-plan-auto`, " +
        "`exit-plan-bypass`, `exit-plan-accept-edits` where neither elevated mode is offered, " +
        "`exit-plan-default` and `reject`.",
      here:
        "session.ts still holds every message that would steer while a plan card is up (`planHold`), so what " +
        "rides a plan's yes (the edited plan, the pieces list, words beside the pick) follows that answer " +
        "instead of going ahead of it. The swap half (`holdForSwap`, `SWAP_WAIT_MS`, modes.ts " +
        "`clearsContext`) answers option ids this adapter no longer sends. No flag: the hold costs nothing " +
        "where no answer drops a conversation.",
      upstream: "Shipped as a removal in 0.117.1. Nothing owed; the swap half can go.",
      open: false,
    },
    textBurstAfterTools: {
      gap:
        "After a tool result, Fable 5.1 and Opus 5.5 open a thinking block, stay silent for as long as the " +
        "reply takes to write, then deliver every text delta inside a few milliseconds. The adapter forwards " +
        "what it gets; the burst is the model's stream. Sonnet 5 and Haiku 4.5 stream.",
      here: "Nothing: toyon cannot stream text it has not been given. No flag.",
      upstream: "Upstream of the adapter, in the CLI or the model. Reporting it is the user's call.",
      open: true,
    },
    thinkingSignatureOnly: {
      gap:
        "The newest models stream signature-only thinking blocks, which the adapter skips, so no " +
        "`agent_thought_chunk` ever comes for them and the model remembers reasoning toyon never saw.",
      here:
        "Nothing: a note an agent says it made mid-turn is checked against the transcript, and a missing " +
        "text-delta means it was thought. No flag.",
      upstream: "Not asked; a summarized thinking display would need the CLI to produce one.",
      open: true,
    },
    noReplayOnResume: {
      gap:
        "`session/load` replays the whole history as ordinary updates, which no gate on the daemon's side can " +
        "tell from fresh ones; `session/resume` replays nothing. All three builtin adapters offer resume.",
      here:
        "session.ts respawns a reaped adapter through resume and gives an agent without it a new session; " +
        "the transcript on disk is what the chat draws from. No flag.",
      upstream:
        "Nothing to ask; the AIR `loadReplayEnd` marker is the adapter's answer for clients that load. Since " +
        "0.114.0 `_session/read` (advertised as `_meta.sessionRead`) reads a stored session without resuming " +
        "it, and since 0.115.0 a subagent's history too.",
      open: true,
    },
    unsandboxedCommand: {
      gap:
        "A Bash call whose input sets `dangerouslyDisableSandbox: true` runs with no sandbox once allowed, " +
        "and its permission request is an ordinary command's: kind `execute`, the command as the title, " +
        "the model's sentence as content, no path, and the options `allow-once` and `reject` with no " +
        "always-allow. The flag in `rawInput` is the only thing that tells it from a command the sandbox " +
        "holds. Seen writing a file under the home directory with nobody asked, before the policy read it. The " +
        "result's `_meta.claudeCode.toolResponse` repeats the flag after the run. With an allow rule " +
        "for the command in the project's `.claude/settings.json` the request still came.",
      here:
        "sandbox.ts leaves `allowUnsandboxedCommands` on, since a test run that needs a pty has no other " +
        "way out. policy.ts reads the flag off the request and makes it a card in every mode but `auto`, and " +
        "session.ts permissionParts asks it as a command outside the sandbox. No flag.",
      upstream:
        "Not asked. A mark on the request itself, apart from the tool's input, would keep the policy from " +
        "reading a private field of one tool.",
      open: true,
    },
    clearRefused: {
      gap:
        "Since 0.117.1 a prompt or a steer whose last text block starts with `/clear`, `/reset` or `/new` is " +
        "refused with -32600, `/clear would start a new conversation that this session can't follow. Start " +
        "a new session to clear the context.`, where it reached Claude Code before. A command of the " +
        "person's own by one of those names still runs.",
      here:
        "Nothing: toyon offers no clear of its own and the command is not on the list the adapter sends. A " +
        "typed one fails its turn with the adapter's sentence as the error, and the next message is " +
        "answered in the same conversation. No flag.",
      upstream:
        "Nothing to ask; the refusal is the adapter's answer to a conversation it cannot follow. A clear " +
        "of toyon's own would be a new session in the same worktree.",
      open: true,
    },
    airFence: {
      gap:
        "Served only to a client that declares `_meta.jetbrains.air` at initialize, never to any other: " +
        "async tasks, fork session (`_meta.jetbrains.air.fork`), exact git patches in diffs (`diffPatch`), " +
        "the plan file capability, subagent sessions (`nativeSubagentSessions`), the session index with " +
        "rename and archive, session failures as structured updates, custom instructions, recommended " +
        "config values, session rewind, and since 0.116.0 a guard that refuses a second writer of a held " +
        "session.",
      here:
        "Nothing is declared, so none of it arrives. The fork is what forking a chat into a new worktree " +
        "would ride on; the patch would replace diff.ts. No flag.",
      upstream: "Ask for the pieces toyon wants as neutral capabilities, or declare the meta and take the lot.",
      open: true,
    },
  },
};

const CODEX: AdapterWire = {
  at: "2.15.0",
  gaps: {
    askBehindFlag: {
      gap:
        "The request_user_input tool is listed outside plan mode only behind a feature flag; without it a " +
        "question that needs a yes ends the turn as prose.",
      here: "registry.ts sends the flag in CODEX_CONFIG. No flag.",
      upstream: "Codex's own default, not the adapter's.",
      open: true,
    },
    noteMeta: {
      gap: "The ask's free-text field is marked `{ questionId, role: 'user_note' }` under a `codex` meta key.",
      here: "elicit.ts reads it. No flag.",
      upstream: "The adapter's spelling; see Claude's elicitSpelling.",
      open: true,
    },
    terminalChannel: {
      gap:
        "A command's output comes only on the `_meta` terminal keys, whatever the client declares: " +
        "`terminal_output_delta` chunks as the command prints, the last of them (the whole output of a " +
        "quick command) on the update that carries the status, and `terminal_exit` beside it. A command " +
        "given no terminal (a read, a listing) sends `rawOutput: { exit_code }` in place of the exit. " +
        "No content block carries the output, and `rawOutput` never does. What a command prints first can " +
        "be missing altogether: of a command printing a line a second, the first line never reached the " +
        "wire in four runs of four at 2.13.0, nor in two of two at 2.15.0.",
      here:
        "map.ts reads the keys as it reads Claude's (terminalOf), so the row fills as the command prints, " +
        "off the transcript, and ends with the output fenced; exitCodeOf reads the raw exit code, which " +
        "is never printed. " +
        "No flag.",
      upstream: "Not reported: the lost first chunk is the adapter's or Codex's own, and nothing here can restore it.",
      open: true,
    },
    subagentFlat: {
      gap:
        "Subagents arrive as lifecycle calls only ('Start subagent x', 'Complete subagent x'); no child call is " +
        "ever tagged. The spawn mark rides `_meta.jetbrains.air.subagent` for an AIR client alone, and " +
        "`subagent_update` (child sessions, since 2.5.0) only behind the `subagents` capability; toyon declares " +
        "neither, so the standard meta carries no mark at all.",
      here:
        "map.ts spawnOf reads a `_meta.codex.subagent` object that no release since 2.0.1 sends a standard " +
        "client, so the rows draw as plain calls, flat under the agent. No flag.",
      upstream:
        "The same subagent sessions draft as Claude's; declaring `subagents` at initialize would bring the " +
        "child sessions, and then a reader for them.",
      open: true,
    },
    deviceCodeLogin: {
      gap: "The device-code login is offered only to a client advertising URL elicitation.",
      here:
        "session.ts withholds `elicitation.url` at initialize, so off the laptop Codex logs in with an API " +
        "key. No flag.",
      upstream: "Nothing to ask: a card could take the URL and the code. Daemon work.",
      open: true,
    },
    noDenyList: {
      gap: "No equivalent of the command deny list Claude and OpenCode take, so a push is refused only by policy.",
      here: "policy.ts decides each command instead. No flag.",
      upstream:
        "Codex's permission profile is the candidate. Since 2.6.0 a profile Codex lists is a mode of its own, " +
        "`permission-profile:<id>`, and applies only in that mode: under `agent` or `read-only` the adapter " +
        "sends the built-in mode's sandbox policy and no profile. Since 2.14.0 the mode list is cut to what " +
        "Codex's managed requirements allow, and an `INITIAL_AGENT_MODE` the cut list lacks falls back to " +
        "`agent`, then `workspace-write`, then `read-only`.",
      open: true,
    },
    rateLimitPrivate: {
      gap:
        "No rate-limit figures on `usage_update`. Since 2.14.0 the account's limits come as ACP's own " +
        "`quota/status_update`, pushed to every client unasked, and on request as `quota/status` " +
        "(`agentCapabilities.quota`): a pool per limit Codex lists, each with a `primary` and a `secondary` " +
        "meter carrying `usedPercent`, a `window` as long as the plan's own (`PT5H`, `P7D`, `P30D`), a " +
        "label by that length since 2.15.0 and `resetsAt`, then a `Credits` pool of money. Codex's own pool " +
        "has no label; a limit with a name of its own (a model's) carries it. A turn the limit refuses " +
        "fails with -32003, Codex's words as its message and `data` naming the pool, the meter and its reset.",
      here:
        "quota.ts reads the snapshot, the same reader as Claude's rateLimitMeta: every meter with a length " +
        "and a percentage is a window, a pool with no label is the plan itself, and a labelled pool's label " +
        "is the name in front of its windows. session.ts takes each push and asks `quota/status` once as a " +
        "session opens. The credits pool is not drawn. The refused turn's row shows the error's words; its " +
        "`data` goes unread. No flag.",
      upstream: "Shipped. Not asked yet: a mark on the pool that is the plan's own, in place of the missing label.",
      open: true,
    },
    steeringMeta: {
      gap:
        "`_session/steering` as Claude's, and no priority to choose. A steer that arrives after " +
        "a cancel, or during `/compact` or `/review`, is answered `promptRequired` and not injected. One " +
        "already answered `injected` whose turn is then interrupted is dropped when the turn completes, " +
        "with nothing said to the client.",
      here: "steering.ts. No flag.",
      upstream: "Interim extension.",
      open: true,
    },
    guardianEscalation: {
      gap:
        "In the `agent` mode (Auto review), the adapter's default, a command the sandbox would refuse goes " +
        "to Codex's own reviewer: a `Guardian Review` call of kind `think` whose `rawOutput.decisionSource` " +
        "is `agent`, and once approved the command runs outside the sandbox with no " +
        "`session/request_permission`. Seen at 2.5.0 and at 2.13.0 writing a file under the home directory. " +
        "In `workspace-write`, the same sandbox with the person as reviewer, the command comes as a " +
        "permission request of kind `execute` that names the command and no path, and its one reject is " +
        "`cancel`. Nothing on the request says it is an escalation, and the reason Codex gives for it " +
        "reaches a v2 client only. A commit in a linked worktree is one: the sandbox refuses the index " +
        "lock under the main checkout's git directory, though that directory is sent as an additional root.",
      here:
        "registry.ts runs Codex in `workspace-write`, never `agent`. policy.ts makes a command's request " +
        "from an agent with its own sandbox a card in every mode but `auto`, since the yes runs it unconfined and " +
        "the command does not say what it touches; session.ts permissionParts asks it as that. A request " +
        "for more permissions (`request_permissions`, or `additionalPermissions` beside a command) is " +
        "held in every mode, `auto` included, read from the adapter's code alone: nothing here has made Codex send one. " +
        "No flag.",
      upstream:
        "Nothing to ask about the mode; the choice is toyon's. Worth asking: a mark on the request for " +
        "what the sandbox refused (a write outside, the network, the git directory), which would let the " +
        "policy refuse the first and allow the last without a card.",
      open: true,
    },
    asyncQuestion: {
      gap:
        "Since 2.6.0 a Codex message delivered `async` with questions comes as a form elicitation with no " +
        "`toolCallId`, no `required` list and `_meta.codex.delivery` set to `async`, while the turn carries " +
        "on or after it ended; an accepted answer is steered in and can start a turn with no prompt out. " +
        "Since 2.14.0 the form's `message` is the first question's text and the sentence saying Codex keeps " +
        "working rides `requestedSchema.description`. " +
        "Nothing here has made Codex send one, so it is read from the adapter's code alone.",
      here:
        "session.ts onElicit would draw it as any question card, which reads the row as waiting while the " +
        "agent works. No flag.",
      upstream: "Probe first: which Codex feature sends these, and whether the card should hold the row.",
      open: true,
    },
    optionPushedAhead: {
      gap:
        "Since 2.6.0 a `session/set_config_option` or `session/set_mode` is followed by a `config_option_update` " +
        "carrying the whole list, written before the reply to the request itself. OpenCode does the same.",
      here:
        "session.ts keeps the value it is asking for (`Live.asking`) and reads the push that reports it as " +
        "the answer come early, not as the agent switching its own model. No flag.",
      upstream: "Nothing to ask; the order is the adapter's to choose.",
      open: true,
    },
    hollowLoad: {
      gap:
        "`session/load` replays the retained history since 2.5.0, where 2.0.1 answered with a minimal " +
        "response; `session/resume`, the one toyon uses, replays nothing either way, so whether the model " +
        "still holds the conversation after the five-minute reaper is unverified.",
      here: "Nothing yet; the reaper treats Codex like the others. No flag.",
      upstream:
        "Probe first: prompt, wait past the reaper, ask about the first turn. If the context is gone, the " +
        "reaper skips agents whose load is hollow, or the chat marks the boundary.",
      open: true,
    },
    rejectEndsTurn: {
      gap:
        "A file change's permission request offers one reject, `cancel`, which ends the turn, so a refused " +
        "out-of-tree edit ends it. A command's request carries a second reject since 2.5.0, `decline` " +
        '("No, continue without running it"), which returns to the model; one asking for additional ' +
        "permissions offers only `cancel`, and so did each escalation out of the sandbox seen at 2.13.0. " +
        "Since 2.6.0 a command request's title is the command itself.",
      here:
        "policy.ts pickOption prefers a reject whose id is not `cancel`, so a refused command now continues; " +
        "a refused edit still shows the turn as blocked by the agent (`agent-blocked`). No flag.",
      upstream: "Not asked; the same decline on file changes is the ask.",
      open: true,
    },
  },
};

const OPENCODE: AdapterWire = {
  at: "1.19.6",
  gaps: {
    exitInMetadata: {
      gap:
        "Every shell call completes, a refused write included; how it went is `rawOutput.metadata.exit` and " +
        "never the status.",
      here: "map.ts exitCodeOf reads it. No flag.",
      upstream: "Not asked; a `failed` status for a non-zero exit would retire the read.",
      open: true,
    },
    modeAsOption: {
      gap: "Modes come as a config option named `mode`, not as ACP's modes.",
      here: "session.ts modeConfigId and options.ts readModeOption. No flag.",
      upstream: "Not asked; ACP v2 makes the mode a config option for every agent, so this is the shape to come.",
      open: true,
    },
    noPlanReview: {
      gap:
        "A plan written in OpenCode's `plan` mode ends the turn as prose: no permission request, no " +
        "`switch_mode` call, nothing for a client to put up for review.",
      here:
        "Plan mode maps to OpenCode's `plan` and nothing reads a plan back; the person moves the worktree " +
        "to a write mode and says go, and session.ts applyMode sets `build` before that prompt. No flag.",
      upstream: "Not asked; Claude's ExitPlanMode request is the shape.",
      open: true,
    },
    noQuestionTool: {
      gap:
        "Over ACP the model is given no question tool, and says so when told to use one: a question that " +
        "needs an answer is prose that ends the turn, never an elicitation.",
      here: "Nothing: the answer is the person's next message. No flag.",
      upstream: "Not asked; a form elicitation as both other builtins send would make it a card.",
      open: true,
    },
    providerErrorHangs: {
      gap:
        "A provider that refuses the stream (the free tier's usage limit, seen at 1.19.5) is logged in " +
        "OpenCode's own log and nothing reaches the wire: no update, no error, and `session/prompt` never " +
        "answers, so the turn stays working until a stop. Not seen again at 1.19.6, where no provider at " +
        "hand refused.",
      here:
        "Nothing yet: the row spins and the person presses stop, which drops the process once the prompt " +
        "has gone unanswered for STOP_GRACE_MS. No flag.",
      upstream:
        "Not asked; the prompt should fail with the provider's words, as Claude's and Codex's do. Probe whether " +
        "a keyed provider's refusal behaves the same before asking.",
      open: true,
    },
  },
};

/** What the protocol itself lacks, at the SDK version the daemon speaks (`@agentclientprotocol/sdk`
 * in the daemon's package.json), as opposed to what one adapter does with it. */
export const PROTOCOL: AdapterWire = {
  at: "2.15.0",
  gaps: {
    noUpdatedInput: {
      gap:
        "A permission answer carries only the chosen option id, no revised input, so an edited plan cannot go " +
        "back as the approval of something else.",
      here:
        "session.ts approves the plan as it stands and sends the edited file to the agent as a message after " +
        "it. No flag.",
      upstream: "An ask on the spec: `updatedInput` on `RequestPermissionResponse`, as MCP's elicitation has.",
      open: true,
    },
    noCheckpoint: {
      gap: "The Claude SDK checkpoints files per turn; ACP exposes none of it.",
      here: "Discarding a file from the changes list is the rewind; the worktree is the checkpoint. No flag.",
      upstream: "Not asked; the worktree model makes it a small loss.",
      open: true,
    },
    cancelledIsV2: {
      gap:
        "A tool call status of `cancelled` exists on the v2 wire only; v1 reports a dropped call as `failed` " +
        "with a sentence saying it never ran.",
      here: "map.ts reads `failed` as an error and the shell draws the sentence. No flag.",
      upstream: "Comes with the v2 move.",
      open: true,
    },
    v2Blocked: {
      gap:
        "The v2 wire changes the turn model (the prompt answers at once, the end comes as a state update) and " +
        "the Claude adapter's v2 path has no `_session/steering`: there a prompt sent while a turn runs " +
        "steers it, at `next` since 0.117.0. codex-acp routes v2 since 2.5.0 (SDK 2.1).",
      here:
        "The daemon imports the full v1 draft (`@agentclientprotocol/sdk/unstable`), which the SDK keeps " +
        "beside the v2 entrypoints it still labels experimental. The session's turn lifecycle and its tests " +
        "are written against v1. No flag.",
      upstream:
        "Both builtin adapters serve v2, and Claude's busy prompt is the native equivalent of a steer. " +
        "What is left is toyon's: a turn-model redesign, not a type migration.",
      open: true,
    },
    commandInputShape: {
      gap:
        "`AvailableCommandInput` is the unstructured variant at this version; v2 widens it to a union keyed " +
        "by `type`.",
      here: "map.ts mapCommands reads `input.hint` directly. No flag.",
      upstream: "Comes with the v2 move; a `type` check first.",
      open: true,
    },
    withheldCapabilities: {
      gap:
        "Capabilities toyon does not declare, so the agent never sends what rides on them: client fs (the " +
        "agent edits with its own tools), a client terminal (a terminal content block is a marker with " +
        "nothing behind it; a command's output comes on the adapters' `_meta` terminal keys instead), URL " +
        "elicitation (a browser mid-turn), the session capabilities the draft has gained by this version " +
        "(`promptSuggestions`, `cursors`, `rewind`), and the AIR meta above. The draft also carries " +
        "`auth/status_update` and `quota/status_update`, which an agent pushes with nothing declared.",
      here:
        "session.ts initialize declares form elicitation, `session.notices`, terminal-auth and " +
        "`terminal_output_delta` only. It takes the quota push (quota.ts) and registers no handler for " +
        "`auth/status_update`, so the SDK drops that one: the identity is read off `_auth/status_update`. " +
        "No flag.",
      upstream: "Toyon's choice per capability; URL elicitation is the one worth revisiting.",
      open: true,
    },
  },
};

/** the rows per builtin adapter, by agent id */
export const WIRES: Record<string, AdapterWire> = { claude: CLAUDE, codex: CODEX, opencode: OPENCODE };

/** the flags a table yields: a row's `open`, or the gap assumed where the table has no row */
export function flagsOf(wire: AdapterWire | undefined): WireFlags {
  const flags = {} as Record<(typeof FLAG_NAMES)[number], boolean>;
  for (const name of FLAG_NAMES) flags[name] = wire?.gaps[name]?.open ?? true;
  return flags;
}

/** what the daemon still has to infer for this agent */
export function wireFlags(agentId: string): WireFlags {
  return flagsOf(WIRES[agentId]);
}
