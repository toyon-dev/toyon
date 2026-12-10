# Preview adapters

The preview shows a web page. An adapter is a program that serves a page for something that is not a web app: a native game, a phone emulator, a console emulator.

An adapter is a `run` command, like a dev server. Its [`view`](settings.md#run) is `"page"`, the default, as a dev server's is. Toyon starts it and shows its page. Toyon does not install it or load its code.

```json
{
  "run": {
    "web": "bun preview/server.ts"
  }
}
```

Run a command-line program as a [terminal command](settings.md#terminal-commands). The terminal also draws pictures the command prints. Use it for a program that prints its screens after each run, such as snapshot tests of a phone app.

## Naming and running one

An adapter in your project is run from its folder:

```json
{ "run": { "web": "bun preview/server.ts" } }
```

A published adapter is run with `bunx`, with its version:

```json
{ "run": { "web": "bunx @your-scope/your-adapter@1.2.0" } }
```

- Write the version. Without one, two machines can run different versions of the adapter.
- `bunx` downloads the package the first time and keeps it.
- `bun` and `bunx` work in a command even if bun is not installed. See [command requirements](settings.md#command-requirements).
- Toyon's own adapters are named `@toyon-dev/preview-<name>`. `@toyon-dev/preview-android` is not published yet.

## Two kinds

- **The program runs in the page.** An emulator written for the browser, or a game you already build for the web. The adapter serves the files.
- **The program runs on your machine.** The adapter starts it with no window, sends its picture to a canvas in the page, and sends keys and the pointer back.

If the program has a native build, run that on your machine. The Bevy game below started in 7 seconds as a Mac build and in about a minute as a WebAssembly build. Its assets reloaded only in the Mac build.

These were tried in the preview, on a Mac with Apple silicon:

| What | Kind |
|---|---|
| A Bevy game built to WebAssembly | in the page |
| A Game Boy emulator with a ROM built from source | in the page |
| A Bevy game built for the Mac | on your machine |
| The Android emulator running an Expo app | on your machine |

## What an adapter must do

- Stay in the foreground and listen on `$PORT`. See [command requirements](settings.md#command-requirements).
- Serve an HTML page at `/`. Toyon adds one script to each HTML page it passes on. The picker, the mark and the pictures work through it.
- Stop when it gets SIGTERM. Toyon sends SIGKILL 3 seconds later. A program that saves state when it stops can ask for up to 30 seconds with [`stopTimeout`](settings.md#run).

## What an adapter should do

- [Give a still](#a-still-for-the-agent) if the program can draw its screen with no browser.
- Draw on a 2D canvas, or redraw a WebGL canvas at least ten times a second. A [picture of the page](preview.md#what-the-picture-leaves-out) leaves out a WebGL canvas that redraws less often.
- Send a frame only after the page has drawn the ones before it. A slow page then gets fewer frames and no backlog.
- [Ask whether the preview is hidden](preview.md#when-the-preview-is-hidden), and stop sending frames while it is.
- Reconnect when the adapter restarts. Reload the page if the adapter now serves a different one.
- Put downloads and build output in a folder git ignores. Each copy has its own.
- Ask before a large download, and before accepting a licence for you.

## What Toyon gives it

| Given | What it is |
|---|---|
| `$PORT` | The port to listen on. Each command of each copy gets its own. |
| `<NAME>_URL` | The address of another command of the copy. It is a fixed address in front of that command. It is not the port that command listens on. |
| `TOYON_WORKTREE`, `TOYON_ROOT` | The copy's id and the path of the main checkout. See [backends.md](backends.md). |
| The `Forwarded` header | The address the browser asked for, on each request from the preview. |
| `setup` | Commands run before the adapter first starts in a copy. Use it for a build or a download. See [settings.md](settings.md#keys). |

In the page:

- Fullscreen, pointer lock, gamepads and the motion sensors are allowed. The full list is under [permissions](preview.md#permissions).
- Sound plays after a click in the preview.
- Toyon keeps its own shortcuts. Every other key reaches the page after a click in it.
- A touch on a phone arrives as a pointer event.

## A still for the agent

The agent's [`screenshot`](agents.md#screenshot) tool is drawn by a Toyon tab. With no tab open there is no picture.

An adapter can give one itself. Name a path in the settings file:

```json
{
  "run": {
    "web": { "cmd": "bun preview/server.ts", "still": "/still.png" }
  }
}
```

- The path must return a PNG or a JPEG of the program's screen as it is now.
- At most 5 MB, and 2576 pixels on a side.
- Toyon asks the command directly, with a `GET`. It waits 5 seconds. A redirect is refused.
- Toyon asks only when no tab can draw the preview. The agent is told the picture is the program's screen and has no page around it.
- Only the [`preview`](settings.md#keys) command's still is used, and only while that command is running.

## Reloading

How a change reaches the screen is up to the adapter.

- A program in the page: rebuild on a saved file, then tell the page to load the new build. An emulator can keep its memory across the swap.
- A program on your machine: use its own hot reload. For Bevy, that is the Dioxus CLI with `--hot-patch`.

Some changes need the command to start again, such as startup code. The agent restarts a command with its [`restart`](agents.md#restart) tool. To restart one yourself, open the command palette and choose "restart" and the command's name.

## A slow first build

A game engine or an emulator can take minutes to build, and each new copy builds it again. List the build folder under [`cache`](settings.md#cache), and a new copy starts with the last build.

For a Rust project:

```json
{
  "check": "cargo check --locked",
  "cache": ["target"],
  "timeouts": { "setup": "30m" }
}
```

- `check` is required. A cache is saved when it passes.
- `timeouts.setup` is for the first build. Toyon stops a setup command after 10 minutes by default.
- Cargo builds your own crates again in a new copy and reuses every dependency.
- A change to `Cargo.lock` or a new `rustc` starts from a full build.

Measured on a Bevy game, with the build folder copied the way the cache copies it: the build took 27 seconds, against 312 seconds from nothing. The copy of a 4.9 GB folder took 0.2 seconds and under 10 MB of disk, on APFS.

## Limits

- One command is shown per copy: the [`preview`](settings.md#keys) command.
- A copy that is not opened for two hours stops its commands. See [sleep](settings.md#sleep). A program on your machine starts again from nothing when the copy wakes.
- Over Tailscale, eight copies can have a preview at once. A copy that gives up its preview to another stops its commands.
- Sound from a program on your machine plays on that machine. It does not reach a phone or another computer.
- A stream of JPEG frames was measured at 2 to 7 MB a second at the size of the preview. Use it on the same machine or the same network.
- No `SharedArrayBuffer` in the preview. A WebAssembly build with threads runs in its own tab.
- On a Mac, the agent's shell has no GPU. The agent cannot start a native game there to check it. It checks the preview with its [`screenshot`](agents.md#screenshot) tool.
