# Agents

Toyon works with three agents: Claude Code, Codex and OpenCode. Each chat runs one agent session, over the Agent Client Protocol (ACP).

Sign in to an agent from the chat, with that agent's account. MCP servers run the way each agent runs them, outside Toyon's sandbox.

## Compare

|  | Claude Code | Codex | OpenCode |
|---|---|---|---|
| Downloaded | on first start if new chats start on it, otherwise when you first pick it | the same | the same |
| Signs in with | a Claude plan or an Anthropic API key | a ChatGPT plan or an OpenAI API key | `opencode auth login`, any provider |
| Reads | your user, project and local settings | its own config file | a config Toyon writes |
| Shell sandbox | Claude Code's, built from settings Toyon writes | Codex's | Toyon's |
| `git push` refused by rule | yes | no | yes |
| Can read Toyon's token | no | yes, from shell commands | no |
| Subagents | yes | yes | no |
| Effort levels | yes | yes | no |
| Steering mid-turn | yes | yes | no |
| Toyon's tools | yes | yes | only if OpenCode announces HTTP MCP support at start |

## Tools

Toyon gives each agent eight tools over MCP.

| Tool | What it does |
|---|---|
| [`worktrees`](#worktrees) | Lists the project's other chats. |
| [`handoff`](#handoff) | Proposes splitting work into tasks, each for a chat. |
| [`own`](#own) | Starts the copy's own instance of a shared command. |
| [`stop`](#stop) | Stops the turn of a chat started from one of this chat's tasks. |
| [`restart`](#restart) | Restarts one of the copy's run commands. |
| [`screenshot`](#screenshot) | Takes a picture of the agent's page of the preview, or of your preview. |
| [`press`](#press) | Clicks, types, scrolls or drags on the agent's page. |
| [`show`](#show) | Offers you a page to open in your preview. |

An agent gets the tools if it announces HTTP MCP support when a session starts. Claude Code and Codex do. Who can call the tools is in [trust.md](trust.md).

An agent has seven tools and no `press` on a machine whose [policy file](policy.md) sets `press` to `false`.

### `worktrees`

Lists the project's other chats, open and archived. For each one it returns the title, the branch, the path of the chat on disk, and the first message sent there.

With a query, it returns only the chats whose title, branch or messages mention it. An agent asked about a ticket can find the chat that worked on it without knowing the branch.

### `handoff`

Splits planned work into tasks. The agent gives you a list, and each task goes to one of:

- this chat,
- a new chat, in this project, in another open project, or in a new project,
- an open chat that is already working on that part.

A new chat works on a new copy of the project. The app calls it a worktree.

Before you approve:

- In plan mode, the list is at the top of the plan, one line per task. You can read each task and move it.
- Outside plan mode, the list is a card in the chat.
- The list shows any other project involved and the permission mode.
- Nothing starts until you approve.

**A new project.** The agent can propose a task for a project that does not exist yet, for example a library moved out of this one. The list shows the name and the folder. When you approve, Toyon makes the folder beside your other projects with an empty git repository, opens it, and starts the chat there. Toyon does not create a remote and does not push. A task for a new project cannot wait for a branch.

After you approve:

- A new chat starts with the task as its approved plan. Its first message names the chat that wrote it.
- Its agent starts at once, unless the task waits for a branch. Its dev servers start the first time you open it.
- A task sent to an open chat arrives as a message that names the chat that sent it. When that chat next lands, the chat that sent the task shows what landed and its agent starts, as below.
- When a chat started from a task lands, the chat that proposed the task shows what landed. The first time, its agent starts: it is told what landed and where the other chat is on disk, and replies with what it did about it.

A task can wait for a branch to land before it starts:

- A task for a new chat can wait, and so can a task kept in this chat. A task sent to an open chat cannot.
- It waits for another open chat of this project, for another task on the list, or for this chat. A task that waits for another task waits for the chat that task starts.
- Before you approve, the list shows which branch the task waits for. You can move it to this chat or skip it. A task moved to this chat still waits.
- After you approve, the chat lists a task for a new chat as queued. A line under the chat box shows which branch it waits for.
- When the branch lands, the new chat starts from main, with the task as its plan. The chat that proposed it shows the new chat. A pull request counts once it is merged.
- The new chat's agent is not told what landed. If the same branch lands again, the agent is told with its next message.
- A task kept in this chat starts when the branch lands. The agent is told which branch landed, what it put on main and where that chat is on disk, and does the task.
- Tasks kept in this chat that wait for this chat start one per landing, in list order.
- If the branch has landed when you approve, the task starts at once.
- If the chat it waits for is archived or removed before it lands, a task for a new chat is dropped, with any task that waited for it. The chat shows why. A task kept in this chat stops waiting: the agent is told that the work is not on main, and does the task only if it can be done without that work.
- A task waits for as long as the chat it waits for is open. After you approve, you cannot start it early or cancel it. Archiving the chat that proposed it drops it.

`/handoff` does the same from your own message, without the tool. `/handoff fix the footer` sends that work to a new chat in this project. Start with another open project's name to send it to a chat there.

`/handoff` has no option for a wait. To make the work wait, name the branch in your message: `/handoff fix the footer once toyon/header lands`. The agent writes the task, and the card reads "queue a worktree" when the task waits. An agent without Toyon's tools cannot set a wait.

### `own`

Starts the copy's own instance of a shared command. See [backends.md](backends.md#shared-commands).

- The agent calls it before it edits the backend, so the frontend already uses the copy's instance when the edit is saved.
- The command's `setup` runs first, in its terminal tab. The chat shows what changed and why.
- It cannot switch a command back to main or to a remote. Use the chip under the chat box for that.
- It is refused in plan mode.

### `stop`

Stops the running turn of a chat that was started from one of this chat's tasks. It does what the stop button does, from the chat that proposed the task.

- The agent calls it when you drop or pause that work. It gives a reason.
- The stopped chat shows which chat stopped it and why. Its row in the list of chats is marked unread, and its chat box offers to continue.
- The chat and its copy stay. A message already queued there runs next, as after any stop.
- It cannot stop a chat that a task was sent to, or any other chat. Stop those yourself.
- It cannot archive a chat.

### `restart`

Restarts one run command of the copy, by its name in the settings file. The agent gives a reason.

- The agent calls it for a change the running command does not pick up by reloading: startup code, a changed config, the server's own source.
- The row in the chat shows the command and the reason.
- The agent waits up to 45 seconds. It is told that the command answers on its port again, or that it did not come back, with the last lines the command printed.
- A terminal command is run again. If you typed into it, Toyon leaves it running and offers you the rerun in the top bar.
- If the copy is asleep or has not started, all its commands start.
- If the settings file changed since the commands started, all of them restart with the new settings. A command you just added to the file starts this way.
- A shared command that runs on main is not restarted. The agent calls [`own`](#own) first.
- It does not run `setup` and does not reload your preview.
- In a new project with no settings file yet, it is refused. Toyon starts the commands once the agent writes the file.
- It is refused in plan mode.

### The agent's page

The agent does not use your preview. It has a page of the same preview that you do not see, in the Mac app or in one browser tab.

- [`screenshot`](#screenshot) opens the page. [`press`](#press) acts on it.
- Your preview is not moved, resized or pressed by the agent.
- The page opens where your preview is. It is a new load, so it has nothing you typed, opened or scrolled to.
- The page shares cookies and local storage with your preview. If the agent signs out on its page, you are signed out too.
- A page that does something when it loads does it twice: once for you and once for the agent.
- The page is the size the preview had when the page opened. It keeps that size if you resize the window or open a file.
- The page stays open while the agent's turn runs, and for 2 minutes after the turn ends and after it was last used. It closes when the copy sleeps or its command restarts.
- A tab keeps at most four agents' pages. A fifth closes the one used least recently.
- Toyon must be open in the Mac app or in a browser tab. The app's window counts as a tab below. A tab on a phone keeps no agent's page.
- The page is allowed no camera, microphone, clipboard, fullscreen or other [permission](preview.md#permissions).
- A preview whose command [gives a still](adapters.md#a-still-for-the-agent) has no agent's page. See [A program behind a page](#a-program-behind-a-page).

### `screenshot`

Takes a picture and gives it to the agent. The chat shows the picture under the call.

- The picture is of the agent's page. The page draws it, as it does for a [mark](preview.md#marking-the-page).
- If the copy's commands are asleep, Toyon starts them first. If they do not start, the agent is told why.
- If no tab is open, the agent is told that there is no picture.
- The picture is of the part on screen. The agent can ask for the whole page.
- The agent can name a page of the preview. Its page loads that page first. A page that is named always loads, so what the agent typed on its page is lost.
- The agent can ask for a width and a height, each from 320 to 1920 pixels, to see the page as a phone or a desk lays it out. The size is for that picture only. The page can be left scrolled somewhere else. A page larger than the preview's room in the window is drawn whole. A part of it that loads only when it comes on screen is not loaded if it is outside that room.
- The agent can name up to four elements by CSS selector. It is told where each one is, how big it is and whether it scrolls, in the page's pixels. Nothing on the page is changed.
- The agent can ask for your preview instead. The picture is your page as it is, with what you typed and opened. The agent cannot press in that picture, send your preview to a page, resize it or measure it.
- A picture of your preview can come from a tab on another chat. That tab draws your page out of sight. A page that [asked whether it is hidden](preview.md#when-the-preview-is-hidden) is told it is shown while the picture is taken.
- The picture is taken when the page has not changed for half a second. A page that loads its data more slowly can be drawn before the data arrives.
- The agent is told when its page was opened for the picture, and when a page it had before was closed in between.
- The picture leaves out [what a mark's picture leaves out](preview.md#what-the-picture-leaves-out). The agent is told what was left out.
- The agent is told the errors the page in the picture has thrown since it last loaded, up to five. A page that threw none adds nothing.

### `press`

Clicks, types, presses a key, scrolls, drags or hovers on the agent's page. The chat shows what was pressed, with a picture of the page after it.

- A press needs the agent's page to be open. If it is not, nothing is pressed and the agent is told to take a picture first.
- A press is refused if the agent's page went to another page after the agent's last picture.
- A press is real. A form it submits is submitted.
- The agent names an element with a CSS selector, or a point in the last picture of its page. An element off screen is scrolled to first.
- A click can be a double click or a right click. A right click reaches the page's own menu. The browser's menu does not open.
- A point is refused if the page scrolled, changed size, reloaded or went to another page after that picture. The agent takes a new picture.
- The agent is told which element was pressed. The picture is taken when the page has not changed for half a second.
- The picture in the chat has a ring where the press landed. For a drag, the ring is where it was let go.
- The agent is told the errors its page threw after the press, up to five. An error thrown after the picture is taken is not in the answer.
- Typed text goes in at the end of a field. The agent can empty the field first. On a select, the text is the option's label. On a date, time, colour or range field, the text is the value.
- Enter, Space, Tab, Escape and Backspace do what they do in a browser. Any other key reaches only the page's own key handlers.
- A key can be pressed with Shift, Control, Alt or Meta.
- A key can be held for up to 2 seconds, for a game.
- A key goes to the element the last press focused. Typed text with no element named goes there too.
- A press takes the keyboard for a moment. Toyon gives it back to where you had it: the chat box, or the field you were typing in in your preview. A key you type in that moment can be lost.
- A list that closes when its field loses focus is closed in the picture.
- A drag starts on an element or a point and ends at a second point in the picture. It takes 300 milliseconds unless the agent sets a time, up to 2 seconds.
- A drag sends pointer and mouse events. An element that captures the pointer follows it. A drag does not select text, move a native range field or move an element marked `draggable`.
- Toyon's own shortcuts are refused.
- A press cannot open a file chooser, a new tab, a download, fullscreen or pointer lock.
- A press cannot reach inside a frame from another site. A disabled control and a covered element are refused.
- In the Mac app the pointer is real. It moves to each click, and `:hover` applies under it. A hover moves it without pressing.
- In a browser tab a hover sends the hover events. A menu that a script opens is open. A menu that CSS `:hover` opens is not. The agent is told which.
- The list of a native select or date field does not open.
- It is refused in plan mode. In ask mode each press is a card. The card names the page the agent's page is on.
- It is refused while a command of the copy is pointed at a remote.

The limits are in [trust.md](trust.md#what-press-can-do).

### `show`

Offers you a page of the preview. The call's row in the chat has a button that opens the page in your preview.

- Your preview does not move until you press the button.
- The agent names the page as a path, such as `/orders?tab=open`.
- What the agent did on its own page reaches yours only through the path, a cookie or local storage.
- It is allowed in every mode. Nothing happens until you press.

### A program behind a page

A [preview adapter](adapters.md) shows a program that is not a web page, such as an emulator. If the adapter [names a `still`](adapters.md#paths-from-the-adapter), the agent has no page of that preview. A second page would be a second viewer of one program.

- `screenshot` gives the agent the command's [still](adapters.md#a-still-for-the-agent), with a tab open or without. It shows the program's screen without the page. If the command sends a sentence about the picture, the agent is given it.
- `press` goes to the command's [`input`](adapters.md#input-from-the-agent) path. A command that names no `input` cannot be pressed.
- The agent reads a point off the still.
- A click is one finger down and up at the point. A scroll is one finger dragged the other way. A drag is one finger carried from the first point to the second.
- Typed text and keys go to the program.
- The agent cannot name an element, right-click, clear a field or hover. Those are refused.
- The agent gets the still taken half a second after the press. The next point is read off that still.
- If the command refuses a message part of the way through a press, Toyon tells it to lift the finger and the keys, and tells the agent.
- The same modes apply: refused in plan mode, a card in ask mode.
- The agent can still ask `screenshot` for your preview. A tab draws your page.

## Claude Code

Claude Code loads your user, project and local settings, so your permission rules, hooks, slash commands, plugins and MCP servers work as they do in the terminal.

Toyon connects to Claude Code through `@agentclientprotocol/claude-agent-acp`, the official adapter. It is downloaded from npm.

### Flags and environment

Toyon starts the agent without a shell, so flags and shell-profile variables you use in the terminal are not applied. Set them in `~/.toyon/agents.json`, under the agent's id, with no `command`:

```json
{
  "claude": {
    "env": { "CLAUDE_CONFIG_DIR": "/Users/me/.claude-work" },
    "meta": {
      "claudeCode": {
        "options": {
          "plugins": [{ "type": "local", "path": "/Users/me/.claude/mods/sprint-fast" }]
        }
      }
    }
  }
}
```

| Field | What it does |
|---|---|
| `env` | Variables added to the agent's environment. They override existing ones. |
| `meta` | Options sent with every chat session of that agent. |

- For Claude Code, any Agent SDK option goes under `claudeCode.options`. `plugins` loads a plugin from a folder, as `--plugin-dir` does. `agents` adds agents. `mcpServers` adds servers. Paths must be absolute.
- Toyon's rules are applied after `meta` and cannot be overridden.
- Codex accepts the same two fields. Its adapter defines what its `meta` accepts.
- Toyon reads the file when it starts.

### Mods

A mod is a plugin whose hooks are functions. Mods work in Toyon, installed or loaded from a folder.

- A command a mod adds is in the command list, and its text reply appears in the chat.
- Anything a mod draws in the terminal, such as a pane or a line by the spinner, is not shown.

## Codex

Codex reads its own config file.

- Its sandbox does not accept a list of denied files, so its shell commands can read Toyon's token.
- Only its instructions stop it from pushing.
- Codex asks for your approval before it runs a command outside its sandbox, in every mode except auto. `git commit` is one such command.
- Use ask mode for a copy that matters.

## OpenCode

OpenCode is a larger download. Install it from its row's menu, then sign in with `opencode auth login` in the chat's terminal. It uses the providers you signed in to.

- It runs on a config Toyon writes, so a repository's `opencode.json` cannot loosen its limits.
- All of OpenCode runs inside Toyon's sandbox.
- It has no subagents, no effort levels and no steering mid-turn.

The limits for each agent are in [trust.md](trust.md).
