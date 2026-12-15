# Security

Agents run in a sandbox and can write only inside their copy of the project. This page lists what Toyon enforces and what it does not.

## Known gaps

- Codex's shell commands can read Toyon's token. Codex's sandbox does not accept a list of denied files.
- `git push` is blocked by a command filter for Claude Code and OpenCode, and is not blocked for Codex. See [Pushing](#pushing).
- MCP servers run outside Toyon's sandbox, the way each agent runs them.
- Opening a repository runs its setup commands, its dev server and its agent configuration, including OpenCode's `.opencode/plugin`. Open only repositories you trust.

## Network

- Toyon listens on loopback only. It refuses connections from other addresses, and requests with a non-loopback `Host` header.
- Every request from the Mac app, a browser tab and the CLI carries a per-machine token, stored in `~/.toyon/token`.
- Nothing is exposed to your network.

Remote access does not change where Toyon listens. A reverse proxy on the same machine (Caddy, `tailscale serve`, or Fly's proxy on a Fly machine) accepts one hostname, over https only. A preview reached through that hostname also needs a cookie that Toyon's page is given. The dev server behind the preview never receives the cookie. See [remote.md](remote.md).

The log, `~/.toyon/daemon.log`, is readable only by your user and never contains the token. Past about 10 MB it is rotated at the next start, and one older file is kept.

## Mac app

- The app is signed with a Developer ID and notarised by Apple. It installs an update only if the same developer signed it.
- The app includes Chromium, through Electron, and Bun, git and ripgrep.
- The window shows Toyon only. A link to another site opens in your browser.
- An Okta sign-in page in a window of the app may open Okta Verify. See [preview.md](preview.md#sign-in).
- A release build refuses to start with a debugging port.
- For a press, the app attaches Chromium's debugger to its own window from inside the app, sends one pointer move to the agent's page of the preview, and detaches. It opens no debugging port and sends no click and no key.
- What a preview may use in the app is in [preview.md](preview.md#permissions).

## Sandbox

Every process a shell command starts runs in an OS sandbox: Seatbelt on macOS, bubblewrap on Linux. It can write to the copy, its git metadata, the temp directories and the package-manager caches. It cannot write anywhere else.

| Agent | Sandbox |
|---|---|
| Claude Code | Claude Code's, built from settings Toyon writes. A command that Claude Code marks to run outside it needs your approval in ask and plan mode. In sandbox mode it is [reviewed](#reviewer) first. In auto mode it runs. |
| Codex | Codex's. A command that needs to run outside it asks for your approval first, in every mode except auto. A request to widen the sandbox asks in every mode. |
| OpenCode | Toyon's. OpenCode has no sandbox, so Toyon runs all of OpenCode inside one. |

File tools do not go through the shell. A permission policy applies the same write limits to them. A refused write shows in the transcript.

### Files an agent cannot edit

An agent cannot change its sandbox or another agent's. These paths in the copy are blocked:

| Agent | Blocked paths |
|---|---|
| Claude Code | `.claude/settings.json`, `.claude/settings.local.json`, `.claude/hooks/`, `.claude/agents/` |
| Codex | `.codex/config.toml`, `.codex/hooks.json`, `.codex/hooks/`, `.codex/rules/` |
| OpenCode | `opencode.json` and `opencode.jsonc`, at the root or in `.opencode/`. In `.opencode/`: `plugin/`, `plugins/`, `tool/`, `tools/`, `agent/`, `agents/`. |

Skills, commands and prompts in those directories, and their scripts, can be edited.

Agents cannot read or write `~/.toyon/token` or `agents.json`. The exceptions are Codex, whose shell commands can read the token, and any command that runs outside the sandbox.

## Permission modes

Each chat has a permission mode: sandbox, auto, ask or plan. The mode is per chat, so one chat can run in ask while the others run in sandbox. See [using.md](using.md#permission-modes).

In auto mode, a command that Claude Code or Codex runs outside its sandbox runs without asking. That command can read and write anything your user can, including Toyon's token and the agent's settings. New chats start in sandbox mode. To switch a chat to auto, pick it next to the prompt, type `/auto`, or choose it on the approval card. Approving a plan also switches the chat to auto, unless you choose manual approval.

### Reviewer

In sandbox mode, a command that Claude Code marks to run outside the sandbox is reviewed before you are asked. The review is one question to Claude's smallest model, on your own sign-in. It takes about 2 seconds.

- If the answer is safe, the command runs. Its row in the chat is marked `reviewed`.
- If the answer is anything else, or there is no answer, you get the approval card. The card shows the reason.
- A command that names a secret, an agent's settings file, `sudo`, a push or a pull request gets the card with no review.
- A command that Claude Code leaves running in the background gets the card with no review.

The reviewer is given the command and the path of the copy. It is not given the agent's messages or the output of any tool. It does not open the files that the command runs.

The reviewer stops a careless command. It does not stop an agent that writes a script in the copy and then runs it outside the sandbox.

Codex has no reviewer. A Codex command outside the sandbox asks for your approval in sandbox mode.

To turn the reviewer off on a machine, set `reviewer` to `false` in the [policy file](policy.md). In ask mode nothing is reviewed and every command asks.

## Pushing

A copy's commits are written to the main repository's `.git`, so the sandbox has to allow writes there. The sandbox cannot distinguish a commit from a push.

- **Claude Code and OpenCode.** `git push`, branch deletion, `git worktree` and `gh pr` are refused by rules in the configuration Toyon writes. The rules are checked before a command runs.
- **Claude Code.** Its `EnterWorktree` and `ExitWorktree` tools are denied by name in the same configuration.
- **Codex.** There are no such rules.
- **All agents** are instructed not to push.

The rules match the text of the command. A command written differently could get past them. If your git credentials are on the machine, an agent could still find a way to push.

## Tools Toyon gives agents

Toyon gives each agent eight tools over MCP: `worktrees`, `handoff`, `own`, `stop`, `restart`, `screenshot`, `press` and `show`. What they do is in [agents.md](agents.md). This section covers who can call them and what they are limited to.

Access:

- The MCP server listens on loopback.
- Each agent process gets a separate bearer token. The token works for these tools only, and for that chat only.
- A new token is created each time the agent process starts. It is kept in memory, never written to disk or to a log, and stops working when the process exits.
- The token is visible in the agent's process arguments. Any process that can read those arguments can call the tools.
- Toyon's main token, in `~/.toyon/token`, does not work on this server.

Limits:

- `worktrees` only reads. The agent could read the same information from disk.
- `handoff` only proposes. Nothing starts until you approve. A chat started from it uses the proposing chat's permission mode. If that mode is plan, the new chat starts in auto mode.
- `own` starts a command in the copy. It is refused in plan mode.
- `stop` interrupts the running turn of a chat started from one of the calling chat's tasks. It cannot stop any other chat. It changes no files and removes nothing. The stopped chat shows which chat asked and why.
- `restart` restarts a run command of the calling chat's copy, or starts that copy's commands when they are not running. It runs only commands the settings file names, and never a shared command on main. It changes no files. It is refused in plan mode, and in a new project with no settings file yet.
- `screenshot` gives the agent a picture of its own page of its chat's preview. See [the agent's page](#the-agents-page). The agent can call it at any time, and each call is a row in the chat with the picture under it. It changes no files, and it cannot take a picture of anything outside the preview.
- `screenshot` can tell the agent the size and place of elements it names on its own page, and how many elements a selector matches. It reads no text from the page and runs no script of the agent's. It does this in plan mode too.
- `screenshot` can also give the agent a picture of your preview as it is in your browser, with what you typed into the page. It does not move, resize or measure your preview.
- `screenshot` starts the copy's commands if they are asleep.
- `press` clicks, types, scrolls and drags on the agent's page. See below.
- `show` puts a button in the chat that opens a page of the preview in your preview. Nothing moves until you press it. It is allowed in every mode.

### The agent's page

The agent works on a page of the preview that you do not see. What it does is in [agents.md](agents.md#the-agents-page).

- The page is a hidden frame in the Mac app or in one browser tab. It loads pages that Toyon's proxy served for the calling chat's preview, and no other address.
- The agent does not move, resize or press your preview. `show` is the one thing Toyon does to your preview for an agent, and only when you press its button.
- The page shares cookies and local storage with your preview. Your app can change your preview when the agent's page changes those. If the agent signs out, you are signed out.
- A page that does something when it loads does it once more for the agent. `screenshot` loads a page in plan mode and while a command is pointed at a remote.
- You do not see a press happen. The row in the chat, with the element pressed and the picture after it, is the record.
- A press takes the keyboard for a moment, and Toyon gives it back. A key you type in that moment can go to the agent's page or be lost.
- The page is allowed no camera, microphone, clipboard, fullscreen or other permission.
- The page stays open for 2 minutes after the agent's turn ends.
- With `press` turned off in the [policy file](policy.md), the agent still has its page to take pictures of.

### What `press` can do

`press` is the one tool that acts on a page.

Reach:

- It acts on the agent's page of the calling chat's preview only, on pages that Toyon's proxy served.
- It cannot press in your preview, in another chat's preview, in Toyon's window, or inside a frame from another site.
- It cannot open the agent's page or send it to another page. `screenshot` does that.
- A preview command that [names a `still`](adapters.md#a-still-for-the-agent) has no agent's page. If it [names an `input` path](adapters.md#input-from-the-agent), it is sent the press. Toyon posts to that path on the command's own port and to no other address. A redirect is refused. The command is the project's own, and Toyon already runs it.
- Toyon reads both paths from the command, with a `GET` on its own port. A redirect is refused. An answer with a path to another address is ignored.
- It acts with the session your preview has: its cookies and the accounts the app is signed in to. The page already runs the code the agent writes, with the same session.

What the browser refuses:

- The browser treats a press as a script. A file chooser, a new tab, a clipboard write, fullscreen, pointer lock, a payment sheet and a passkey prompt need your own click.
- For about 5 seconds after you click in the preview, a script on the page can use your click to open a new tab or a file chooser. This is true of any page.
- `press` refuses file fields and download links at all times.
- In the Mac app Toyon moves the pointer for a press. The move is real input. The click and the keys are still a script, so this list holds in the app.

Limits:

- It is refused in plan mode.
- In ask mode each press is a card that shows what will be pressed and the page the agent's page is on. Toyon refuses a press with no approved card, whatever the agent's own settings allow. A card approved on one page is not used on another.
- It is refused while a command of the copy is pointed at a remote with the chip under the chat box.
- In sandbox and auto mode there is no card. Each press is a row in the chat, with the element that was pressed and a picture of the page after it.
- One call is one press. Typed text is 2,000 characters at most. A drag is 2 seconds at most. Presses run one at a time, in the tab that keeps the agent's page.
- To turn it off on a machine, set `press` to `false` in the [policy file](policy.md).

Not covered:

- Toyon knows a remote only by its chip. If the app's own configuration names a real backend, `press` acts on it.
- A command that the copy reaches on main is shared by every chat of the project.
- Any process that can read the agent's process arguments can call the tools, `press` included.

## Managed machines

A company can turn parts of Toyon off for everyone on a machine with a root-owned policy file, pushed over MDM. See [policy.md](policy.md).

- It can turn off: updates, `toyon deploy`, remote access (or allow Tailscale only), individual agents, custom agents, the port-80 listener, the personal Claude plan sign-in, and the `press` tool.
- The user of the machine cannot change it.
- If the file cannot be read, everything it controls is turned off.
- `toyon doctor` shows the active policy and which file it came from.

## Telemetry

Toyon sends no telemetry. These are the requests Toyon makes:

| Request | When |
|---|---|
| Update check, to your npm registry | Every six hours, for an npm install. To disable it, use `TOYON_UPDATES=off` or the policy file. |
| Update check, to github.com | Every six hours, for the Mac app. The same two settings disable it. |
| Mac app download, from github.com | When a newer Mac app is out. |
| Adapter download, from npm | On first start, for the agent new chats start on. Again when you first pick another agent. |
| Fly | When you deploy there. |
| GitHub CLI download, from github.com | When you press "connect GitHub", or "connect" for a GitHub Enterprise host, on a machine with no `gh`. Again when the version Toyon pins changes. |
| GitHub, through `gh` | github.com, and any GitHub Enterprise host you sign in to. When you sign in. When a window connects, to read who is signed in. For pull requests. Toyon turns off `gh`'s own telemetry for these. |

All other traffic comes from the agents you sign into, your dev servers, and `git push`.

## Report a vulnerability

Report it in the repository's Security tab. Do not open a public issue. [SECURITY.md](../SECURITY.md) lists what to include.
