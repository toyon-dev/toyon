# Quick start

Start a new project in the Mac app. To install with npm, or on Linux, see [install.md](install.md).

## Requirements

- A Mac with macOS 13 or newer.
- An active Claude Code, Codex or OpenCode account. See [agents.md](agents.md).

## Install

1. Download Toyon from [toyon.dev](https://toyon.dev/#install). There is one download for Apple silicon and one for Intel.
2. Open the download and drag Toyon to Applications.
3. Open Toyon. macOS asks whether Toyon may use the local network. Toyon uses it so your phone can open Toyon, and to reach servers your projects run on other devices.

The app includes git and Bun. It updates itself. See [install.md](install.md#mac-app).

## Start a project

1. Describe the app in the box, such as "a recipe app that scales the ingredients".
2. Pick your agent in the box: Claude Code, Codex or OpenCode.
3. Press <kbd>return</kbd>. Toyon downloads the agent, then shows the ways to sign in. Your message is sent once you are signed in.
4. The agent builds the app. The preview beside the chat shows it running.

- Toyon names the project from what you typed and makes it in `~/Projects`. To change the name or the folder, press the name in the box before you send.
- The first time, the page reads "Welcome" with the name from your Mac account. Press the name to change the name and email on your commits, or to connect GitHub.

## Ask for a change

Type what you want and send it. You can send while the agent is working.

- To point at something on the page, press <kbd>⌘E</kbd>, then click it. It is added to your message.
- Each chat works on its own copy of the project. Press <kbd>⌘N</kbd> to start another chat while the first one works.

## Keep a change

Press land. Land merges the chat's branch into main on your machine. Nothing is pushed by default.

## Open a project you already have

- Press "open a folder" on the new project page, or press <kbd>⌘O</kbd>.
- Drag a folder onto Toyon in the Dock.
- To clone a repository, paste its git URL alone in the box.

Toyon guesses how to run the project. See [using.md](using.md#existing-local-project).

## Quit

Closing the window or quitting the app leaves Toyon running, so a chat that is replying continues. To stop it, choose "Stop Toyon and Quit" in the Toyon menu.

## Next

- [using.md](using.md): chats, the preview, permission modes and landing.
- [install.md](install.md#mac-app): updates, the `toyon` command and uninstalling.
- [phone.md](phone.md): opening Toyon from your phone.
