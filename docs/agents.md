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

Toyon gives each agent seven tools over MCP.

| Tool | What it does |
|---|---|
| [`worktrees`](#worktrees) | Lists the project's other chats. |
| [`handoff`](#handoff) | Proposes splitting work into tasks, each for a chat. |
| [`own`](#own) | Starts the copy's own instance of a shared command. |
| [`stop`](#stop) | Stops the turn of a chat started from one of this chat's tasks. |
| [`restart`](#restart) | Restarts one of the copy's run commands. |
| [`screenshot`](#screenshot) | Takes a picture of the copy's preview. |
| [`press`](#press) | Clicks, types, scrolls or drags in the copy's preview. |

An agent gets the tools if it announces HTTP MCP support when a session starts. Claude Code and Codex do. Who can call the tools is in [trust.md](trust.md).

An agent has six tools and no `press` on a machine whose [policy file](policy.md) sets `press` to `false`.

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

### `screenshot`

Takes a picture of the copy's preview and gives it to the agent. The chat shows the picture under the call.

- The page draws the picture in the Mac app or your browser, as it does for a [mark](preview.md#marking-the-page). Toyon must be open in the app or in a browser tab. The app's window counts as a tab below. If no tab is open, the agent is told that there is no picture.
- The tab can be on another chat. It then draws this chat's page out of sight, at the size of the preview it shows. The preview must be running.
- A page that [asked whether it is hidden](preview.md#when-the-preview-is-hidden) is told it is shown while the picture is taken.
- The picture is of the part on screen. The agent can ask for the whole page.
- The agent can name another page of the preview. Toyon loads that page out of sight for the picture. Your preview stays on its page. The picture has nothing you typed or opened. The agent cannot press in that picture. To press on that page, it sends your preview there with [`press`](#press).
- The agent can ask for a width from 320 to 1920 pixels, to see the page as a phone or a desk lays it out. For the page you are on, your preview is that wide for the moment of the picture, then as it was. For another page, your preview does not change.
- The picture is taken when the page has not changed for half a second. A page that loads its data more slowly can be drawn before the data arrives.
- If no tab can draw the preview and its command [gives a still](adapters.md#a-still-for-the-agent), the agent gets that picture. It shows the program's screen without the page. If the command sends a sentence about the picture, the agent is given it.
- The picture leaves out [what a mark's picture leaves out](preview.md#what-the-picture-leaves-out). The agent is told what was left out.
- With a picture of the page you are on, the agent is told the errors that page has thrown since it last loaded, up to five. A page that threw none adds nothing. A picture of another page comes without errors.

### `press`

Clicks, types, presses a key, scrolls or drags in the copy's preview, in the Mac app or your browser. The chat shows what was pressed, with a picture of the page after it.

- The page does the pressing, in one Toyon tab. Toyon must be open in the Mac app or in a browser tab. The app's window counts as a tab below. If no tab is open, the agent is told that nothing was pressed.
- If no tab can press and the preview's command [takes input](adapters.md#input-from-the-agent), Toyon sends the press to that command. See [With no tab](#with-no-tab).
- The tab can be on another chat. The preview must be running. A tab on a phone does not press.
- A press is real. A form it submits is submitted.
- The agent can send the preview to another page of the same preview. Your preview goes to that page. What you typed on the page it leaves is lost.
- If the preview is already on that page, it stays as it is.
- The agent names an element with a CSS selector, or a point in the last picture it was given. An element off screen is scrolled to first.
- A click can be a double click or a right click. A right click reaches the page's own menu. The browser's menu does not open.
- A point is refused if the page scrolled, changed size, reloaded or went to another page after that picture. The agent takes a new picture.
- The agent is told which element was pressed. The picture is taken when the page has not changed for half a second.
- The picture in the chat has a ring where the press landed. For a drag, the ring is where it was let go.
- The agent is told the errors the page threw after the press, up to five. An error thrown after the picture is taken is not in the answer.
- Typed text goes in at the end of a field. The agent can empty the field first. On a select, the text is the option's label. On a date, time, colour or range field, the text is the value.
- Enter, Space, Tab, Escape and Backspace do what they do in a browser. Any other key reaches only the page's own key handlers.
- A key can be pressed with Shift, Control, Alt or Meta.
- A key can be held for up to 2 seconds, for a game.
- A key goes to the element the last press focused. Typed text with no element named goes there too.
- After a press the keyboard goes back to where you had it in Toyon. The element in the page loses focus until the next key.
- A list that closes when its field loses focus is closed in the picture.
- A drag starts on an element or a point and ends at a second point in the picture. It takes 300 milliseconds unless the agent sets a time, up to 2 seconds.
- A drag sends pointer and mouse events. An element that captures the pointer follows it. A drag does not select text, move a native range field or move an element marked `draggable`.
- Toyon's own shortcuts are refused.
- A press cannot open a file chooser, a new tab, a download, fullscreen or pointer lock.
- A press cannot reach inside a frame from another site. A disabled control and a covered element are refused.
- In a browser tab CSS `:hover` does not apply.
- In the Mac app the pointer is real. It moves to each click, `:hover` applies under it, and a hover moves it without pressing.
- The pointer stays there until you move yours over the preview.
- The list of a native select or date field does not open.
- It is refused in plan mode. In ask mode each press is a card.
- It is refused while a command of the copy is pointed at a remote.

The limits are in [trust.md](trust.md#what-press-can-do).

#### With no tab

A [preview adapter](adapters.md) shows a program that is not a web page, such as an emulator. Its command can take a press itself, at the `input` path of the settings file.

- Toyon sends the press there when no tab is open, or when no open tab has the page.
- The agent reads a point off the command's [still](adapters.md#a-still-for-the-agent). It gets that still from `screenshot` with no tab open.
- A click is one finger down and up at the point. A scroll is one finger dragged the other way. A drag is one finger carried from the first point to the second.
- Typed text and keys go to the program.
- The agent cannot name an element, right-click, clear a field, hover or go to a page. Those are refused.
- The agent gets the still taken half a second after the press. The next point is read off that still.
- A point read off a still goes to the command even if a tab has opened since.
- If the command refuses a message part of the way through a press, Toyon tells it to lift the finger and the keys, and tells the agent.
- The same modes apply: refused in plan mode, a card in ask mode.

## Claude Code

Claude Code loads your user, project and local settings, so your permission rules, hooks, slash commands, plugins and MCP servers work as they do in the terminal.

Toyon connects to Claude Code through `@toyon-dev/claude-agent-acp`. This is Toyon's build of the official adapter, with changes that are waiting to be merged upstream. It is downloaded from npm.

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
