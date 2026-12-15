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
| The iOS Simulator running an Expo app | on your machine |

## The preview kit

[`@toyon-dev/preview-kit`](https://www.npmjs.com/package/@toyon-dev/preview-kit) is a library for an adapter whose program runs on your machine. It needs bun 1.4 or newer.

```sh
bun add @toyon-dev/preview-kit
```

- The kit listens on `$PORT`, serves the page, sends the frames, gives the still and stops on SIGTERM.
- It passes keys and the pointer from the page to your code.
- You write the part that starts the program and reads its screen.
- The kit also exports `probeCommand`, `watchServer`, `frameFile` and `preview.setPage`. Test helpers are in `@toyon-dev/preview-kit/testing`.
- The options and the exports are in the package's README.

## What an adapter must do

- Stay in the foreground and listen on `$PORT`. See [command requirements](settings.md#command-requirements).
- Serve an HTML page at `/`. Toyon adds one script to each HTML page it passes on. The picker, the mark and the pictures work through it.
- Stop when it gets SIGTERM. Toyon sends SIGKILL 3 seconds later. A program that saves state when it stops can ask for up to 30 seconds with [`stopTimeout`](settings.md#run).

## What an adapter should do

- [Give a still](#a-still-for-the-agent) if the program can draw its screen with no browser.
- [Take input](#input-from-the-agent) at a path if it gives a still.
- [Name both paths](#paths-from-the-adapter) in a document. Toyon uses only the paths it names.
- Draw on a 2D canvas, or redraw a WebGL canvas at least ten times a second. A [picture of the page](preview.md#what-the-picture-leaves-out) leaves out a WebGL canvas that redraws less often.
- Send a frame only after the page has drawn the ones before it. A slow page then gets fewer frames and no backlog.
- [Ask whether the preview is hidden](preview.md#when-the-preview-is-hidden), and stop sending frames while it is. Send a frame as soon as it is shown again. Before a picture of a hidden page, Toyon tells the page it is shown.
- Write to the page's DOM only when a value changes. Toyon takes a picture when the DOM has not changed for half a second. It waits 4 seconds at most. A page that sets an attribute on every frame makes each picture take 4 seconds.
- Reconnect when the adapter restarts. Reload the page if the adapter now serves a different one.
- Put build output in a folder git ignores. Each copy has its own.
- Put a large download in one folder for the machine, outside the project. Every copy shares it. See [emulators and simulators](#emulators-and-simulators).
- Ask before a large download, and before accepting a licence for you.

## Check an adapter

The [kit](#the-preview-kit)'s `probe` command checks an adapter with no browser. The adapter can be built on the kit, written by hand or written in another language.

```sh
bunx @toyon-dev/preview-kit probe -- bun preview/server.ts
```

- The probe starts the command after `--` as Toyon does, with `$PORT` set.
- It checks `$PORT`, the page, the still and SIGTERM. It checks that frames stop for a slow page and for a hidden one.
- It posts a touch to `/input`. For an adapter with no such path, add `--no-input`.
- The exit code is 1 when a check fails.
- For a program that runs in the page, add `--in-page`. The probe then posts no touch. To check an input path as well, name it with `--input`.
- For an adapter that gives no still, add `--no-still`.
- `bunx @toyon-dev/preview-kit help` lists every option.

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

The agent's [`screenshot`](agents.md#screenshot) tool draws a page of the preview that the agent has to itself. For an adapter that would be a second viewer of one program.

An adapter can give the picture itself, at a path it [names in its document](#paths-from-the-adapter) as `still`.

- The path must return a PNG or a JPEG of the program's screen as it is now.
- At most 5 MB, and 2576 pixels on a side.
- Toyon asks the command directly, with a `GET`. It waits 5 seconds. A redirect is refused.
- A command that names a `still` is [a program behind a page](agents.md#a-program-behind-a-page). The agent's picture is the still, with a tab open or without, and the agent has no page of the preview.
- The agent is told the picture is the program's screen and has no page around it.
- A command that names no `still` is treated as a web page. The agent's page is then a second page on the command, open beside yours. Serve more than one viewer, or name a `still`.
- To tell the agent something about the picture, set the `x-toyon-note` header on the answer. The agent is given its text with the picture, up to 300 characters. Use it for how old the picture is, or what it is a picture of.
- Only the [`preview`](settings.md#keys) command's still is used, and only while that command is running.

## Input from the agent

The agent's [`press`](agents.md#press) tool clicks, types, presses keys and scrolls on the agent's page of the preview. A command that names a `still` has no such page, so the agent cannot press unless the command takes the input.

An adapter can take the input itself, at a path it [names in its document](#paths-from-the-adapter) as `input`.

- An `input` needs a `still`. The agent reads a point off the still, and gets the next still as the answer.
- An adapter built on the [kit](#the-preview-kit) takes input at `/input`.
- Toyon asks the command directly. Each request is a `POST` with one message as JSON.
- A press is several messages. Toyon sends them in order and waits for each answer.
- Answer with any 2xx status once the program has the input. Toyon waits 5 seconds. A redirect is refused.
- A `text/plain` body is given to the agent, up to 300 characters. Use it for what the agent should know about the input.
- Any other status stops the press. The agent is told the status and the `text/plain` body.
- Half a second after the last message, Toyon reads the still. The agent is given its [`x-toyon-note`](#a-still-for-the-agent) too.
- Toyon posts every press to the command, with a tab open or without. A point is read off the still.
- Only the [`preview`](settings.md#keys) command's path is used, and only while that command is running.

Toyon sends three messages:

```json
{ "t": "touch", "phase": "start", "id": 0, "x": 0.5, "y": 0.25 }
{ "t": "text", "text": "Ada" }
{ "t": "key", "key": "Enter", "code": "Enter", "down": true, "repeat": false }
```

| Message | Sent for | Fields |
|---|---|---|
| `touch` | A click, a scroll, a drag | `phase` is `"start"`, `"move"`, `"end"` or `"cancel"`. `id` is 0. `x` and `y` are fractions of the still, from 0 to 1. |
| `text` | Typed text | `text` |
| `key` | A key | `key` and `code` are the browser's names. `down` is true, then false. `repeat` is false. |

- A click is `"start"`, then `"end"` at the same place 60 ms later.
- A scroll is one finger dragged the other way: `"start"`, eight `"move"`, then `"end"` at the place of the last move.
- A drag is one finger carried from the first point to the second, with the same messages.
- A modifier is a key. `Shift+Tab` is Shift down, Tab down, Tab up, Shift up.
- `code` is left out for a character whose key depends on the keyboard layout.
- If the command refuses a message part of the way through a press, Toyon sends `"cancel"` for a finger that is down and `down` false for each key that is down.
- A program with a mouse gets the same messages. Treat `"start"` and `"end"` as a click at that place.

The agent cannot name an element, right-click, clear a field or hover this way. Those need a page.

## Paths from the adapter

An adapter names its `still` and `input` paths in a JSON document. A project's settings file names neither.

Serve the document at `/.well-known/toyon-adapter.json`:

```json
{ "toyon": "adapter", "still": "/still.png", "input": "/input" }
```

The document:

- `"toyon": "adapter"` is required.
- `still` and `input` are paths on the command, each starting with one `/`. Leave out a path the adapter does not serve.
- Each path must answer as its section above describes.
- Answer with status 200 and the content type `application/json`. At most 4096 bytes.
- Toyon ignores a field it does not know.

What Toyon does with it:

- Toyon asks the command directly, with a `GET`. It waits 3 seconds. A redirect is refused.
- Toyon asks when the agent first calls `screenshot` or `press` after the command starts. It keeps the answer until the command restarts.
- A command that does not answer in time is asked again on the next call.
- An `input` is used only with a `still`.
- Any other answer names no paths: another status, another content type, no `"toyon": "adapter"`. A dev server that returns its index page for that path is treated as a web page.
- If `still` or `input` is not a path starting with one `/`, Toyon ignores the whole document.
- Only the [`preview`](settings.md#keys) command is asked.

Toyon reads the document from version 0.35.0. Version 0.34.0 read the two paths from `still` and `input` in the settings file. Those keys are ignored now.

## Reloading

How a change reaches the screen is up to the adapter.

- A program in the page: rebuild on a saved file, then tell the page to load the new build. An emulator can keep its memory across the swap.
- A program on your machine: use its own hot reload. For Bevy, that is the Dioxus CLI with `--hot-patch`.

Some changes need the command to start again, such as startup code. The agent restarts a command with its [`restart`](agents.md#restart) tool. To restart one yourself, open the command palette and choose "restart" and the command's name.

## Emulators and simulators

A phone emulator takes seconds to start and gigabytes of disk. Run it as a command beside the adapter:

```json
{
  "run": {
    "web": { "cmd": "bun preview/server.ts", "from": "copy" },
    "device": {
      "cmd": "bun preview/device.ts",
      "from": "copy",
      "stopTimeout": "20s",
      "teardown": ["bun preview/device.ts remove"]
    },
    "metro": { "cmd": "bunx expo start --localhost --port $PORT", "from": "copy" }
  }
}
```

- `web` is the adapter. It serves the page and sends touches to the copy's device.
- `device` starts the copy's device with no window. It must listen on `$PORT`, as every run command does. It can answer there with the device's state.
- `metro` is the app's dev server. The adapter reads its address from `METRO_URL`.

For the device:

- Keep it in a command of its own. The adapter then restarts in under a second and the device stays up. A device restart took 10 seconds and lost the app's state.
- Set `"from": "copy"` on each command. Each copy then has its own device and its own dev server.
- Name the device after the copy. `TOYON_WORKTREE` is the copy's id.
- Keep the emulator and its system images in one folder for the machine. Make each copy's device a clone of one template device. On APFS a clone takes disk only for what it changes. Without this, each copy of the Android project took 6.6 GB.
- Delete the copy's device in [`teardown`](settings.md#run).
- Set [`stopTimeout`](settings.md#run) if the device takes more than 3 seconds to shut down.
- Shut the device down when the command gets SIGTERM. The iOS Simulator is started by a macOS service. It is not a child of the command, and the signal does not reach it.
- If the first download has to ask you something, such as a licence, do it in a command you run in a terminal. You cannot type an answer to a `setup` command.

Measured on a Mac with Apple silicon, at the size of the preview:

| | Frames a second | A touch to its frame | A saved change on screen |
|---|---|---|---|
| Android emulator | 59 | 27 ms | 160-190 ms |
| iOS Simulator | 58 | 28 ms | 137-177 ms |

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
- Over Tailscale, eight copies can show a preview on another device at once. A copy with no port still runs its commands, and its preview is shown on your machine. The agent's `restart` works on it. If no tab on your machine can draw it, `screenshot` gives its [still](#a-still-for-the-agent) and `press` goes to its [input](#input-from-the-agent). See [how the ports are given out](remote.md#tailscale-with-no-domain).
- Sound from a program on your machine plays on that machine. It does not reach a phone or another computer.
- A stream of JPEG frames was measured at 2 to 7 MB a second at the size of the preview. Use it on the same machine or the same network.
- A running phone emulator takes about 3 GB of memory. Measured: 3 GB for the Android emulator, 3.4 GB for the iOS Simulator.
- `simctl` cannot stream the iOS Simulator's screen or send it a touch. The adapter tried here used Xcode's private frameworks. An Xcode update can break it.
- No `SharedArrayBuffer` in the preview. A WebAssembly build with threads runs in its own tab.
- On a Mac, the agent's shell has no GPU. The agent cannot start a native game there to check it. It checks the preview with its [`screenshot`](agents.md#screenshot) tool.
