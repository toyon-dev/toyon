# Commands

Every `toyon` command. `toyon --help` prints the same list.

The Mac app puts `toyon` on your `PATH` the first time it starts. See [install.md](install.md#mac-app).

| Command | What it does |
|---|---|
| `toyon [path]` | Open the project at `path`, or the current folder. A path to a file opens that file. |
| `toyon <git url>` | Open Toyon ready to clone that repository into the current folder. See [using.md](using.md#new-project). |
| `toyon send [text]` | Send a message about the current folder. From the main checkout it starts a new copy; from a copy it goes to that chat; a git worktree made outside Toyon is taken over. Takes the text, `--file <path>` or stdin. `--carry` moves main's uncommitted changes into the new copy. |
| `toyon start` | Start Toyon without opening it. |
| `toyon stop` | Stop Toyon, and every dev server and agent it runs. |
| `toyon restart` | Restart Toyon on the installed version. Open windows reconnect. |
| `toyon update` | Install the newest version, then restart once no chat is mid-reply. [More](#toyon-update). |
| `toyon version` | Print the installed version, and the running one. |
| `toyon doctor` | Check the setup and report what failed. |
| `toyon logs` | Print Toyon's log. `-f` follows it; `-n N` sets how many lines. |
| `toyon uninstall` | Remove Toyon's files from this machine. Your projects and `toyon/` branches are kept. [More](#toyon-uninstall). |
| `toyon remote <name>` | Open Toyon from another device at `https://name`, through a reverse proxy on this machine. `--ports` puts each preview on its own port, for a proxy without a wildcard certificate. See [remote.md](remote.md). |
| `toyon remote --tailscale` | Open Toyon from your tailnet, at this machine's Tailscale name. |
| `toyon remote` | Print the remote setting. |
| `toyon remote off` | Turn remote access off, and remove the `tailscale serve` entries Toyon set. |
| `toyon pair` | Show this machine's address as a QR code, and let devices in from the terminal. See [phone.md](phone.md). |
| `toyon deploy fly up <name>` | Run Toyon on your own Fly account at `https://name.fly.dev`. `--region <code>` picks the region; `--repo <url>` clones a repository onto it the first time. |
| `toyon deploy fly url <name>` | Print the link to that machine again. |
| `toyon deploy fly destroy <name>` | Delete that app and its volume. `--yes` skips the confirmation. |

## `toyon update`

A global install updates itself. Every six hours it checks npm, installs the newest version, and restarts after no agent has worked for a couple of minutes. Open tabs reload on their own. Use `toyon update` to force an update.

- `toyon version` prints the installed and the running version.
- To disable updates, use `TOYON_UPDATES=off` in the environment.
- With npx there is nothing to update. npx runs the version you name, so `npx toyon@latest` gets the newest.
- The Mac app updates itself from GitHub, and `toyon update` does nothing there. To check now, choose "Check for Updates" in the Toyon menu. See [install.md](install.md#update).

## `toyon uninstall`

It lists what it will remove from `~/.toyon`, asks you to confirm, and stops Toyon. `--yes` skips the confirmation. `npm uninstall -g toyon` then removes the command.

- Removed: state, chat transcripts, the agent adapters and every copy's folder.
- Removed for the Mac app: the `toyon` link on your `PATH`, and the app's data in `~/Library`. Then move Toyon from Applications to the Trash.
- Kept: your projects, every `toyon/` branch, and each project's Toyon settings.

It does not remove these. Run the command first:

- A Fly machine: `toyon deploy fly destroy <name>`.
- `tailscale serve` entries set by `toyon remote --tailscale`: `toyon remote off`.

## Environment

Toyon started from the Mac app reads these from your login shell, so set them in your shell profile.

| Variable | What it does |
|---|---|
| `TOYON_HOME` | Where Toyon keeps its state. Default: `~/.toyon`. |
| `TOYON_PORT` | The port Toyon listens on. Default: 4141. |
| `TOYON_UPDATES` | Set to `off` to disable the update check and the install. |
| `TOYON_PROC_SLEEP_MS` | How long an unopened copy keeps its servers running, in milliseconds. Set to `off` to keep them running. See [settings.md](settings.md#sleep). |
| `TOYON_STOP_AFTER_MS` | How long Toyon stays up with nothing open or running, in milliseconds. Set to `off` to keep it running. |
| `TOYON_KEEP_AWAKE` | Set to `off` to stop Toyon from keeping a Mac awake. |
| `TOYON_LOGIN_SESSION` | Set to `off` to stop Toyon from checking for a macOS logout. Use it when Toyon does not start and `toyon logs` says macOS cannot look up the account. |
