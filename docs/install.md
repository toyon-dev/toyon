# Install

Toyon is a Mac app. It also installs from [npm](https://www.npmjs.com/package/toyon), on macOS or Linux.

How to use it is in [using.md](using.md). To run it on your own server instead, see [remote.md](remote.md).

## Mac app

Download Toyon for [Apple silicon](https://github.com/toyon-dev/toyon/releases/latest/download/Toyon-arm64.dmg) or for [Intel](https://github.com/toyon-dev/toyon/releases/latest/download/Toyon-x64.dmg). Open the download, drag Toyon to Applications, and open it.

- The app includes git and Bun. Toyon uses your own when the machine has them.
- Toyon started from the app takes its environment from your login shell. Your dev servers and agents get the `PATH` your terminal has.
- The first time it starts, the app puts `toyon` on your `PATH`, if that needs no password and no `toyon` is there already. Otherwise choose "Install Command Line Tool" in the Toyon menu.
- Closing the window or quitting the app leaves Toyon running. To stop it, choose "Stop Toyon and Quit" in the Toyon menu.
- If a Toyon from npm is already running, the app asks whether to use it or to stop it and start its own. Both use the same projects and chats.

How to start a project in the app is in [quickstart.md](quickstart.md).

## npm

Toyon needs git and [Node 18](https://nodejs.org) or newer.

```sh
cd your-project
npx toyon
```

Toyon opens in a browser tab. To install it as an app, press the install button in the top bar. This works in Chrome, Arc, Brave and Edge.

To install it globally:

```sh
npm i -g toyon
toyon ~/projects/app
```

- `toyon .` opens the current folder, in the app if you installed it.
- `toyon --help` lists every command, and so does [commands.md](commands.md).
- If you started with npx, Toyon offers the global install above the chat box.

## Requirements

- macOS or Linux. Windows through WSL2 is not supported yet.
- For the Mac app, macOS 13 or newer.
- For npm, git and Node 18 or newer.
- An active Claude Code, Codex or OpenCode account. See [agents.md](agents.md).
- On Linux, bubblewrap and socat for the agents' sandbox: `sudo apt install bubblewrap socat`.

## Check your setup

```sh
toyon doctor
```

It checks that git, the sandbox and the agents are set up, and reports what failed. On Linux it also prints the AppArmor profile that Ubuntu 24.04 and later need.

## Update

The Mac app updates itself. Every six hours it checks GitHub and downloads a newer version. It installs the version when no chat is replying and nobody is at the Mac. To check now, choose "Check for Updates" in the Toyon menu. Once a version is downloaded, "Restart to Update" in the same menu installs it.

A global npm install updates itself too. Use `toyon update` to force an update. With npx, run `npx toyon@latest`. See [commands.md](commands.md#toyon-update).

To disable updates, use `TOYON_UPDATES=off`. For the Mac app, set it in your shell profile.

## Uninstall

```sh
toyon uninstall
```

Your projects and `toyon/` branches stay. A Fly machine and `tailscale serve` entries are not removed, so remove those first. See [commands.md](commands.md#toyon-uninstall).

- For the Mac app, then move Toyon from Applications to the Trash. With no `toyon` on your `PATH`, run `/Applications/Toyon.app/Contents/Resources/bin/toyon uninstall`.
- For npm, `npm uninstall -g toyon` then removes the command.
