# Settings

A project's settings are in `.toyon/settings.json`. They list the commands Toyon runs for each chat.

## The file

- The file is `.toyon/settings.json`, or `toyon.json` at the project root.
- `.toyon/settings.local.json` or `toyon.local.json` overrides it for you only, and is not committed.
- Comments and trailing commas are allowed.

The first time you open a project, Toyon guesses the file from `package.json` and shows the commands it found. Press start to save the file and run them. To edit them first, press settings. To have the agent read the project and write the file, press "let the agent work it out". Without a `dev` or `start` script the guess is empty.

A new project has no settings file. Toyon starts the commands as soon as the agent writes one.

Each copy uses the settings file from its own branch, plus your local overrides. A branch that changes the settings is previewed with the new settings before it lands. If the branch has no settings file, the copy uses main's.

```json
{
  "setup": ["npm install"],
  "run": {
    "web": "vite --port $PORT --strictPort",
    "api": "node --watch server.js"
  },
  "check": "npm test",
  "land": { "route": "pr" },
  "afterLand": ["npm run build"],
  "timeouts": { "check": "30m" }
}
```

## Keys

| Key | What it does |
|---|---|
| `setup` | Commands run once, in order, when a copy is created. |
| `teardown` | Commands run once, in order, when a copy is removed or archived. A restored copy runs `setup` again. |
| `run` | Long-running commands, each with a name and a terminal tab. See [`run`](#run). Leave it out when the project has nothing to run, such as a library. |
| `preview` | The `run` command the preview shows. Default: `web`, or the first one. A [terminal command](#terminal-commands) is shown in a terminal. |
| `check` | A command that must exit 0 before a copy can land. It runs after every finished turn. Its output shows in the chat. It does not run again if no file changed since it passed. A message sent while it runs does not stop it. If the agent then changes a file, it stops and runs again when the turn ends. |
| `land` | How work lands. See [`land`](#land). |
| `afterLand` | Commands run in the main checkout after work lands. See [`afterLand`](#afterland). |
| `timeouts` | How long a run may take. See [`timeouts`](#timeouts). |
| `cache` | Files and folders to save from one copy and restore into the next. See [`cache`](#cache). |

### `run`

A value is a command, or an object with these fields:

| Field | What it does |
|---|---|
| `cmd` | The command. |
| `from` | `"trunk"`: main runs it and every copy shares it. `"copy"`: every copy runs it. |
| `paths` | Globs. If a copy changes a matching file, it runs its own instance of the command. |
| `setup`, `teardown` | Commands run before a copy first runs this command, and when the copy is removed. |
| `remotes` | Named addresses a copy can use instead of running the command. |
| `view` | `"terminal"` for a command-line program. See [Terminal commands](#terminal-commands). Default: `"page"`. |
| `rerun` | `false` for a terminal command that watches files itself. Default: Toyon runs it again when files change. |
| `still` | A path on the command's port that returns a PNG or JPEG of the program's screen. See [A still for the agent](adapters.md#a-still-for-the-agent). |
| `input` | A path on the command's port that takes a `POST` of one input message. It needs `still`. See [Input from the agent](adapters.md#input-from-the-agent). |
| `stopTimeout` | How long the command has to exit after SIGTERM before Toyon kills it, from `"1s"` to `"30s"`. Default: `"3s"`. Set it for a command that saves state when it stops, such as an emulator. |

How commands are shared is in [backends.md](backends.md).

### Terminal commands

A command-line program has no page to serve. Give its command `"view": "terminal"`:

```json
{
  "run": {
    "cli": { "cmd": "cargo run -- demo.txt", "view": "terminal" }
  }
}
```

If it is the [`preview`](#keys) command, it is shown in a terminal where the preview would be.

- The command does not have to listen on `$PORT` or keep running.
- When it exits, its output stays on screen. The top bar shows the exit code.
- Toyon runs it again when a turn ends with changed files, and when you save a file in the editor. Each run starts on a cleared screen.
- If you typed into the command, Toyon leaves it running. The top bar shows "Files changed since this started." and a "rerun" button.
- <kbd>⌘R</kbd> runs it again at any time. The agent can run it again with its [`restart`](agents.md#restart) tool.
- The terminal draws pictures the command prints: a PNG, JPEG or GIF as an iTerm2 inline image, or a sixel picture. A command that prints its screenshots shows them after every run. An inline image must give its `size` in bytes, as `imgcat` does.
- After a reload, the terminal shows the last 8 MB the run printed. Pictures count toward that.
- For a command that watches files itself, such as `cargo watch -x run`, set `"rerun": false`.
- A file the command writes into the project counts as a change. Add it to `.gitignore`, or the command runs again after every turn.
- Every copy runs its own. `"from": "trunk"`, `paths` and `remotes` are refused.
- It is not shown on a phone, and full-window mode is off for it.
- Toyon does not guess a terminal command. Write it yourself, or ask the agent.

### `land`

- `route`: `merge` merges into main on your machine and pushes nothing. This is the default. `push` merges, then pushes main. `pr` pushes the branch and opens a pull request on GitHub.
- `method`: `rebase` to keep each commit with no merge commit, `squash` for one commit, `merge` for a merge commit. Default on the `merge` and `push` routes: `rebase`, except that a branch holding a merge commit lands under a merge commit. With `rebase` written, that branch is refused until it is rebased. Default on the `pr` route: whatever the repository allows, squash first.
- `automerge`: `pr` only. GitHub merges the pull request once its rules allow.
- `mergeWith`: `pr` only. A command of your own that lands the pull request, in place of GitHub's merge: `gh pr merge --admin --squash`, or your team's landing tool. It cannot be set together with `automerge`.

With `mergeWith`, one `land` press commits, pushes the branch, opens the pull request and runs the command.

- It runs in the copy, in your login shell, on the pushed branch. `TOYON_PR` holds the pull request's number and `TOYON_PR_URL` its address.
- It runs as soon as the pull request is open. Toyon does not wait for GitHub's checks or reviews, so `check` is the gate.
- Its output shows in the chat. If it exits with an error, the pull request stays open and `land` runs the command again.
- The copy shows as landed once GitHub reports the pull request merged.
- `method` is not used. The command decides how the commits arrive.

The `pr` route needs the `gh` CLI, signed in. To install it and sign in, use "GitHub…" in the command palette. Without it, Toyon still pushes the branch and you open the pull request yourself. `toyon doctor` reports whether `gh` is installed and signed in.

With a merge queue, landing adds the pull request to the queue. The copy shows as landed once the queue merges it.

### `afterLand`

Commands run in the main checkout, in order, after work lands: a build, a migration, an install.

- Landing does not wait for them.
- If one fails, the rest are skipped and the failing line shows in the chat.
- If more work lands while they run, they run once more when they finish.

### `timeouts`

How long a run may take before Toyon kills it. The keys are `setup`, `check` and `commit`. A value is a duration such as `"90s"`, `"30m"` or `"1h"`. Default: 10 minutes each.

- `setup` applies to each setup command.
- `commit` covers a commit and the hooks it runs.
- A test suite that takes 20 minutes needs `"check": "30m"`. If a pre-commit hook runs it too, add `"commit": "30m"`.

### `cache`

A new copy starts with main's `node_modules`, cloned where the filesystem supports it: APFS, btrfs and XFS. A package in a subfolder is included: `web/node_modules` is cloned if `web/package.json` is committed and git ignores the folder. Anything else a copy builds is deleted with the copy unless `cache` lists it:

```json
{
  "check": "uv run mypy . && uv run pytest",
  "cache": ["node_modules", ".mypy_cache", ".testmondata"]
}
```

- The paths are saved when `check` passes, and restored into each new copy before `setup` runs.
- `cache` is read from main's settings file. A `cache` key added in a copy has no effect until it lands.
- A cache is saved once for each commit of main that a copy starts from: at the first `check` that passes. Later checks on that commit save nothing.
- A path that does not exist is skipped. A path the new copy already has is not replaced.
- A SQLite file is saved with its `-wal` and `-journal` files.
- A cache is reused only with the same platform, lockfiles and tool versions. Of those that match, a copy takes the one saved at its base commit, or the newest.
- Lockfiles in subfolders count if they are committed, such as `web/yarn.lock`.

The long form adds to what must match:

```json
{
  "cache": {
    "paths": [".mypy_cache", ".testmondata"],
    "key": ["pyproject.toml", "mypy.ini"],
    "tools": ["python3 --version", "uv run mypy --version"]
  }
}
```

- `key`: more files whose contents must match, besides the lockfiles.
- `tools`: commands whose output must match. Default, by lockfile: `bun --version` for `bun.lock`; `node --version` for npm, pnpm and yarn; `python3 --version` for uv, poetry and pip; `rustc --version` for cargo. `[]` checks none.

Caches are stored in `~/.toyon/cache.noindex`. The newest three per key are kept. A key unused for a month is deleted at the next start.

On APFS, btrfs and XFS a cache shares disk blocks with the copy it came from. On ext4 each one is a full copy, so caching `node_modules` there is worth it only if the install is slower than the copy.

## Command requirements

A `run` command must stay in the foreground and listen on `$PORT`. How it reloads is up to the command. A [terminal command](#terminal-commands) is exempt.

A command that serves a page for a game or an emulator is an [adapter](adapters.md).

- Each command gets its own `$PORT`.
- Each command gets the addresses of the others: `<NAME>_URL` and `VITE_<NAME>_URL`, plus `API_URL` for a command named `api`. An address stays the same for the copy's life, whether the command runs in the copy, on main or at a remote.
- Toyon's guess adds the port flag: `--port $PORT --strictPort` for Vite, `--port $PORT` for Astro.
- If a server starts on a different port, Toyon detects the port and the process log shows which flag to add. If it never listens, the preview shows an error.
- The preview sends each request on with `Host: localhost:<the command's port>`. The address the browser asked is in the `Forwarded` header, for a server that writes its own address into what it serves.
- A file the server sends compressed reaches the browser compressed, with its length.
- `bun` and `bunx` work in a command even if bun is not installed. Toyon's own bun is used when the machine has none. A bun you installed is used first.

## Start time

`toyon logs` shows how long a copy took to start: one line for setup and one for each `run` command.

```
12:04:31 info  [wt-2e6a] setup took 21.4s: copying dependencies 0.3s, yarn install 21.1s
12:04:38 info  [wt-2e6a] web answered on :51234 after 6.2s
```

- `setup took` lists the cache restore, the copy of `node_modules` and each setup command.
- `answered` is the time from the command starting to its port accepting a connection.

Vite compiles a file when the browser first asks for it, so the first page load takes longer than later ones. To compile files when the server starts, list them in the Vite config:

```js
export default defineConfig({
  server: {
    warmup: { clientFiles: ["./src/main.tsx", "./src/pages/*.tsx"] },
  },
});
```

## Large repositories

Toyon runs `git status` in each copy to list its changes. In a repository with hundreds of thousands of files, git's untracked cache makes that faster. Git leaves the cache off by default. To turn it on, add the command to `setup`:

```json
{
  "setup": [
    "git config --get core.untrackedCache >/dev/null || git config core.untrackedCache true",
    "npm install"
  ]
}
```

- The command writes the repository's git config. Main and every copy share it.
- It writes only when the value is unset. A value you chose stays, in any git config file.
- The cache needs a filesystem that updates a folder's modification time. To test yours, run `git update-index --test-untracked-cache`.
- `status.showUntrackedFiles` can stay at any value.

## Sleep

A copy's servers start when you open it.

- A copy unopened for two hours stops its servers. On a deployed machine it is five minutes. It is sooner when the machine is low on memory.
- The servers restart when you open the copy or its preview.
- The chat and the agent keep running. One exception: a question from the agent that nobody answered in that time expires. It is back in the chat box when you reopen the copy, and your answer is still sent to the agent.
- To change the delay, set `TOYON_PROC_SLEEP_MS` in milliseconds. Set it to `off` to keep the servers running.
- Over Tailscale, eight copies can show a preview on another device at once. A copy with no port for that still starts its servers and runs every command in `run`. Its preview is shown on your machine. See [how the ports are given out](remote.md#tailscale-with-no-domain).

Toyon itself exits after 30 minutes with no window or preview open and nothing running. Run `toyon` or open the Mac app to start it again.

- These count as running: an agent mid-turn, a command, a command the agent sent to the background, a wakeup it booked, a clone, and a build after a land.
- Toyon does not exit automatically when it is reached over the network, runs on a deployed machine, or was started by hand in a terminal.
- To change the delay, set `TOYON_STOP_AFTER_MS` in milliseconds. Set it to `off` to keep Toyon running.

On a Mac, Toyon exits within a minute after you log out of macOS, including when it is reached over the network. Open the Mac app or run `toyon` after you log in.

On a Mac, Toyon also prevents idle sleep while it is in use: an agent is mid-turn, a command is running, or Toyon is open from another device.

- After a phone disconnects, or while a question is open that could be answered from a phone, the Mac stays awake 30 minutes more.
- Closing the lid still sleeps the Mac.
- "keep awake" in Toyon's settings has three values: "while in use" (the default), "always" (as long as Toyon runs, on battery too) and "off".
- To turn it off regardless of the setting, set `TOYON_KEEP_AWAKE=off`.
