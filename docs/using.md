# Using Toyon

Each chat works on its own copy of your project, with the app running in the preview.

## Existing local project

Run `toyon` in the project's folder. In the Mac app, press <kbd>⌘O</kbd> and choose the folder.

The first time you open a project, Toyon guesses how to run it from the `dev` or `start` script in `package.json`. If the preview fails to load, Toyon offers to have the agent fix it. See [settings.md](settings.md) for more configuration options.

Your dev server must listen on `$PORT`, because Toyon sets a different port for each chat.

## New project

Run `toyon` outside a project, or open the Mac app. Describe a new project in a sentence, or paste a git URL alone to clone it. The steps in the Mac app are in [quickstart.md](quickstart.md).

`toyon https://github.com/you/app` opens Toyon ready to clone that repository into the current folder. Links to a branch, a file or a pull request on GitHub, GitLab or Codeberg work too.

## Start a chat

Your first message starts a copy of the project: a branch and a git worktree, with your dependencies and `.env` files. Sign in to your agent from the chat. Toyon downloads the agent new chats start on at first start, and another agent when you first pick it. See [agents.md](agents.md).

- Chats never work on main. Main changes only when you land.
- Uncommitted changes on main can be moved into the copy.
- The dot beside each chat shows whether its app is running or it is waiting for you. The counts show how much it changed.
- After two hours unopened, a copy's servers stop. The chat and the agent keep running. See [settings.md](settings.md#sleep).
- A project without a page still works. A command-line program is shown in a terminal where the preview would be. With nothing to run, the chat is shown there. See [settings.md](settings.md#terminal-commands).

## Ask for a change

Type what you want and send it. Toyon tells the agent which page you are on and what errors it has thrown. See [preview.md](preview.md#what-the-agent-is-told).

- **Point at the page.** Press <kbd>⌘E</kbd>, then click an element. It becomes a chip in your message with a picture of the page, and the agent gets its component, file and line. To send the element alone, right-click the chip and choose "remove the picture".
- **Mark the page.** Hold <kbd>⌥</kbd> over the preview, then click an element or drag a box. Your message gets a picture: the whole preview with a ring where you clicked, or the area inside the box. See [preview.md](preview.md#marking-the-page).
- **Draw on a picture.** Press the pen on a picture in the chat box, then draw with the pointer or a finger. Press done, and your message gets the drawn picture.
- **Steer.** Send a message while the agent is working. OpenCode cannot be steered mid-turn.
- **Run a command yourself.** Start the line with `!`. The agent is told what you ran with your next message, but not the output.
- **Split off part of the work.** `/handoff fix the footer` proposes a new chat for that task. It starts when you approve. See [agents.md](agents.md).

## Check the change

The preview shows the copy's app. Your dev server reloads it as the agent writes.

- **Find what changed on the page.** Hover a file in the changes list to outline everything it draws on the current page. Hover a line in a diff to outline its element. If nothing is outlined, the change is on another page.
- **Open the code.** Press <kbd>⌘I</kbd> and click an element to open its line in the editor. Hold <kbd>⌥</kbd> while clicking to swap <kbd>⌘E</kbd> and <kbd>⌘I</kbd>.
- **Fix it yourself.** Browse the files, edit a file or a diff, and run a terminal.
- **Debug the page.** Open your browser's devtools on the preview. They work in the installed app too. In the Mac app, choose "Developer Tools" in the View menu.
- **Check it on a phone.** Pair your phone to open the chat and the preview there. See [phone.md](phone.md).
- **Run your check.** If the settings have a `check` command, it runs after every finished turn and its output shows in the chat. `/check` runs it now.

If the server crashed, a card replaces the page. See [preview.md](preview.md#when-the-page-is-empty).

## Permission modes

Each chat has a mode, shown next to the prompt. Type `/sandbox`, `/auto`, `/ask` or `/plan` to switch.

| Mode | What the agent can do |
|---|---|
| sandbox | The default. Edits and sandboxed commands run. A plan needs your approval. A command that would run outside the sandbox is reviewed first. It needs your approval unless the reviewer finds it safe. |
| auto | The same as sandbox, but a command that would run outside the sandbox runs with no review and no approval. |
| ask | Every edit and every command needs your approval first. |
| plan | The agent can read but not change anything. It proposes a plan, and approving it starts the work in auto or ask. |

In sandbox mode, the approval card for a command outside the sandbox can also switch the chat to auto.

What the sandbox allows in each is in [trust.md](trust.md).

## Land

To keep a change, press land or type `/land`. Land merges the chat's branch into main on your machine. If the settings have a `check` command, it must pass first.

- Nothing is pushed by default. Set `land.route` in the settings to push main or open a pull request. See [settings.md](settings.md#land).
- `/archive` archives the copy after it has landed.
- Agents are told not to push or delete branches. See [trust.md](trust.md#pushing).

## Shortcuts

Press <kbd>⌘,</kbd> for the full list. What else Toyon does is in [features.md](features.md), and each feature with its shortcut is in [shortcuts.md](shortcuts.md).

## Disk

- Each copy is a git worktree in `~/.toyon/worktrees.noindex`, with its own `node_modules`.
- On APFS, btrfs and XFS a copy is cloned copy-on-write. It takes seconds, and almost no space until its files change.
- On ext4 and other filesystems without reflinks, each copy is a full copy, `node_modules` included.
- The setup log shows which kind of copy was made.
- Toyon keeps one spare copy per project set up in advance, so the next chat starts faster.
- A copy is deleted only when you remove it.

## Limits

- The editor shows one file at a time.
- Copies share one database unless the settings create one per copy. A copy can run a separate server, but a database or a compose stack that server connects to is shared, migrations included. See [backends.md](backends.md#a-database-per-copy).
- Logins are not carried between copies. Each preview has its own cookies, so a new chat's app starts signed out, and an OAuth provider cannot redirect into a preview.
