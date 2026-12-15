# Changelog

What changed in each release of Toyon, newest first.

## 0.34.0 (2026-12-15)

The agent works on a page of the preview that you do not see, so your preview stays where it is.

### New
- The agent's `press` and `screenshot` tools use a page of the preview that the agent has to itself, in the Mac app or in one browser tab. Your preview is not moved, resized or pressed.
- The agent has a `show` tool that offers you a page. Its row in the chat has a button that opens the page in your preview.
- `press` can hover. In the Mac app a click or typed text moves a real pointer.
- A press or a picture tells the agent the errors the page threw, in the call's row in the chat.
- A run command that sets `still` can also set `input`, a path that takes the agent's clicks, typed text and keys. With it the agent can press in a program behind an adapter, such as an emulator.
- The usage ring shows Codex plan usage as well as Claude's, with one labelled bar for each window.
- The Mac app has Find and Preview menus. A panel that is open has a checkmark in the View menu.
- In the Mac app, a sign-in window for another site can hand off to Okta Verify.

### Changed
- Claude Code runs through the official adapter, `@agentclientprotocol/claude-agent-acp`, at 0.117.1. Toyon's own build of it is no longer used. The Codex adapter is updated too.
- On a Mac, Toyon exits within a minute after you log out of macOS. Open the Mac app or run `toyon` after you log in.
- A copy that cannot get one of the eight preview ports still runs its commands. It has no preview.
- A file row for a symlink that leads outside the copy, to a folder or to nothing opens as the path it names, read-only.
- In a new window the worktree drawer starts open. A window where you closed it keeps it closed.
- The settings card lists theme above mode, and the theme row shows the theme's family name.
- A screenshot row has a camera icon. A row with a picture has an eye button that opens the picture at full size.
- In the Mac app, a page of another site shown in its own window cannot send requests to this machine or to your local network.

### Fixed
- After a macOS logout, a Toyon that kept running could not make commits and still answered as if it worked.
- Command output that printed a code fence of its own broke its row in the chat.
- In a short window the settings card ran past the bottom edge with no way to scroll.
- Clicking a row in the chat drew a line above and below it.
- Hovering a symlink row in the changes list wrote errors to the chat.

## 0.33.0 (2026-12-14)

The agent can click and type in the preview, and the Mac app replaces the browser's install button on a desktop.

### New
- The agent has a `press` tool that clicks, types, presses a key, scrolls or drags in the copy's preview, in your browser. The chat shows what was pressed, with a picture of the page after it and a ring where a drag was let go. In ask mode every press needs your approval. To turn the tool off, set `press` to `false` in the policy file.
- In the Mac app, a preview page that a signed-out site refuses shows a notice with an "open in a window" button. Sign in there, and every copy that points at that site works afterward. The app keeps its own cookies, so a site you are signed in to in your browser starts signed out in the app.

### Changed
- The install button is gone from the top bar on a desktop, and so is the Dock app it installed. Use the Mac app there. A browser tab still works, and on a phone you can still add Toyon to the home screen.
- `toyon` opens the Mac app when it is installed. Otherwise it opens a browser tab.
- A land no longer opens the pull request in a browser tab. The view button, the composer word and the landed row still link to it. The compare page still opens when `gh` is not set up.
- The shortcuts card lists back and forward for the history keys, and names the unread key "next unread worktree".

### Fixed
- A git lock file left on main made land report that the branch had diverged. Land now reports the lock, and reports a diverged branch only when the histories differ.
- A git command stopped at the ten minute limit left a lock file behind, and later git commands in that checkout were refused. Git is now given time to clean up before it is stopped.

## 0.32.0 (2026-12-14)

Toyon has a Mac app, and a new project starts from one text box.

### New
- Toyon has a Mac app, for Apple silicon and Intel. The download is at toyon.dev. The app updates itself, and waits while a reply is running or you are at the window. In a browser tab on a Mac without the app, the top bar shows "get the Mac app".
- The app puts the `toyon` command on your PATH the first time it starts, when that needs no password and no `toyon` is there already. "Install Command Line Tool" in the app's menu does the same on a press. `toyon uninstall` removes the link.
- "connect GitHub" in the name and email panel signs this machine in to GitHub and fills your name and email from the account. The GitHub command in the command palette opens the same row, and so does the new Git section of the settings card. On a machine with no `gh`, Toyon downloads it first.
- The same panel signs in to a GitHub Enterprise server by its address, next to a github.com account.
- A first message sent before the agent is installed or signed in is kept. A wait page shows the download and then the ways to sign in, and the message sends once you are signed in.

### Changed
- The new project page is one text box. Describe what to build to start a project, or paste a git URL alone to clone it. Toyon names the project from what you typed.
- When git has no name or email on a Mac, Toyon fills the missing one from your Mac account, so the first commit is not refused. To change them, use "git name and email" in the command palette.
- With no agent installed or signed in, the composer shows Claude Code, Codex and OpenCode in place of the model chips. Picking one downloads it. At first start Toyon downloads only the agent new chats start on.

### Fixed
- In the rail, the word before a row's counts, such as plan, sat one column to the right on a row level with main.

## 0.31.0 (2026-12-12)

The preview can show a game or an emulator through an adapter, and the agent can restart one of your run commands.

### New
- An adapter is a run command that serves a page for a program that is not a web app, such as a native game or an emulator. The new adapters page in the docs describes what an adapter must do and which programs were tried.
- A run command can set `still`, a path that returns a picture of the program's screen. The agent's screenshot uses it when no tab can draw the preview.
- The agent has a `restart` tool that restarts one run command, for a change the command does not pick up by reloading. The chat shows the command and the agent's reason.
- A run command can set `stopTimeout`, from `"1s"` to `"30s"`, for a program that saves its state when it stops. The default stays 3 seconds.
- A page in the preview can ask Toyon whether it is hidden, so a game or a page that polls can pause while another chat is open.
- `bun` and `bunx` work in a run command on a machine with no bun installed. A bun you installed is used first.

### Changed
- In a new project the preview starts as soon as the agent writes the settings file, during its first reply.
- The commit row shows the check result as soon as it arrives. Before, it waited for the commit message too, and land stayed unavailable until then.
- A background fetch of main that fails is tried once more after 20 seconds before the note reports it. The note reads "origin last answered" with the time of the last fetch that worked.
- While a plan is read for tasks, the plan card shows a line that says so. Yes still answers at once.
- When the agent's screenshot cannot be taken, the agent is told why: Toyon is open in no browser tab, the preview is not running, or a full-height pane is in the preview's place.
- The agent is told where Toyon's manual is on your machine and reads the adapters page when it sets up a project that is not a web app.
- When a reply ends in a chat this tab follows, its preview is loaded before you open the chat.

### Fixed
- A plan card left open when Toyon restarted left the chat with no way to continue.
- A copy made before the project had a settings file never ran `setup`.
- An SVG file dropped on the composer was refused as "not a readable image". It is attached as a PNG.
- A path in a tooltip could break in the middle of a file name at a hyphen. It breaks only at a slash.

### Not yet
- `@toyon-dev/preview-android`, the adapter for the Android emulator, is not published.

## 0.30.0 (2026-12-09)

Land can run your own merge command, a terminal command's pictures are drawn in the terminal, and the preview allows fullscreen and gamepads.

### New
- With `mergeWith` in `.toyon/settings.json`, one land press commits, pushes the branch, opens the pull request and runs a command of your own to merge it, such as `gh pr merge --admin --squash` or your team's landing tool. It runs as soon as the pull request is open, without waiting for GitHub's checks or reviews, and its output shows in the chat. The setup pane offers it as "a command merges it".
- The terminal draws pictures a terminal command prints: a PNG, JPEG or GIF sent as an iTerm2 inline image, or a sixel picture. After a reload the terminal shows the last 8 MB the run printed.
- The project switcher has a GitHub button on the row under the pointer, and the project menu has "open on GitHub", "reveal in Finder" and "copy path". The GitHub items show only for a project whose origin is on GitHub.
- With more than one machine listed, the new, clone and open flows in the project switcher let you choose the machine.

### Changed
- The project switcher lists the projects from every machine in one list you can filter, with the machine's name after each project. The rows for a new project, open, clone and adding a machine stay at the bottom while the list scrolls.
- The setup screen shows the commands Toyon found and one start button, with the settings behind a settings toggle. "Let the agent work it out" has the agent read the project and write the file.
- The preview allows fullscreen, gamepads, the keyboard layout, the screen wake lock, motion sensors, WebXR, writing to the clipboard and protected video. The share sheet, screen capture, passkeys and the Payment Request sheet work after you confirm in the browser's dialog. The camera, the microphone and your location stay off: open the page in its own tab to use them.
- A file your app's server sends compressed reaches the browser compressed and with its length, and the preview passes the address the browser asked for in a `Forwarded` header.
- A WebGL canvas is in a picture of the page when the page redraws it at least ten times a second, as a game does.
- The version mismatch card says whether Toyon on the other machine is older or newer and which side to update, and has a button that opens that machine's page.
- A notice from the agent shows as a compact notice row instead of a quote. A tooltip that shows a path wraps after a slash.
- On a server, Toyon keeps its state in `/data/.toyon` and projects in `/data/Projects`. A repository cloned from `TOYON_REPO_URL` goes in a folder named after it, and the starter app in `/data/Projects/starter`.

### Fixed
- A screenshot row treated the page it pictured as a file, so it had an open button that Toyon then refused.
- On a phone, choosing new project or a clone row in the project switcher left the screen blank.
- In a narrow changes dock the sync note under the commit box broke in the middle of a phrase.

### Not yet
- A server disk made by an earlier image is not moved to the new folders. The new image finds no state in `/data/.toyon` and starts as a fresh install; the earlier files stay on the disk in `/data/toyon`, `/data/home` and `/data/repo`.
- A WebGL canvas the page redraws only when something changes, as a map does, is still blank in a picture.

## 0.29.0 (2026-12-06)

You can send the agent a picture of the page, the agent can take one itself, and a command-line project runs in a terminal where the preview would be.

### New
- Hold `opt` over the preview, then click an element or drag a box, and your message gets a picture of the page with a ring or the boxed area, plus a chip for each element. The mark button in the chat box does the same without the key. Nothing asks for screen recording permission: the page draws the picture itself, so a frame from another site is left out and a WebGL canvas comes out blank.
- A pick with `cmd+E` attaches a picture of the preview with the element outlined, as one chip with the element. To send the element alone, right-click the chip and choose "remove the picture".
- On a phone, a round button over the preview attaches a picture of the screen with one tap, and "attach a picture of the page" in the menu marks an element or a box.
- "Attach pictures at phone, tablet and desk widths" in the command palette takes the page at 390, 768 and 1280 pixels wide and attaches all three.
- A picture in the chat box has a pen. Press it to draw on the picture before you send it.
- The agent has a screenshot tool for its chat's preview. It can ask for the visible part or the whole page, another page of the preview, or a width from 320 to 1920 pixels. Each call is a row in the chat with the picture under it. The chat must be open in a Toyon tab with its preview on screen.
- A command-line program can take the preview's place. Give its `run` command `"view": "terminal"` in `.toyon/settings.json` and it is shown in a terminal, run again when a turn ends with changed files or you save in the editor, and on `cmd+R`. Toyon does not guess this setting, and it is not shown on a phone.
- A handoff can propose a task for a project that does not exist yet. When you approve, Toyon makes the folder beside your other projects with an empty git repository, opens it and starts the chat there. It creates no remote and pushes nothing.

### Changed
- In sandbox mode, a command that Claude Code wants to run outside its sandbox is reviewed before you are asked. If the review finds it safe, the command runs and its row is marked `reviewed`; otherwise you get the approval card with the reason. A command that names a secret, an agent's settings file, `sudo`, a push or a pull request always gets the card. The review is one question to Claude's smallest model on your own sign-in. Codex has no reviewer and still asks. To turn the reviewer off, set `reviewer` to `false` in the policy file.
- A finished command's row keeps the end of its output, with a first line saying how much came before. A block cursor follows the output while a command is still running.
- The plan pane shows a plan from the agent's first write of it, before the approval card arrives.

### Fixed
- A long stretch of work could be cut into several turns when the model went quiet for more than 10 seconds between steps, and the agent could then be stopped as idle.
- A gateway model named like "Claude Opus 5.5" showed Claude twice in the model picker.
- The Your devices card treated any public name as a Tailscale name. A name set with `toyon remote` behind another front now shows this machine and a QR code, and the switch that would have removed the name is hidden. A machine behind a Tailscale front it does not own shows without the Tailscale note.

### Not yet
- The reviewer stops a careless command. It does not stop an agent that writes a script in the worktree and then runs it outside the sandbox.
- A picture is taken once the page has been still for half a second, so a page that loads its data slowly can be drawn before the data arrives.

## 0.28.0 (2026-12-03)

A command that leaves the agent's sandbox now asks first, the three agent adapters move to their current releases, and search and quick open are faster in large repositories.

### New
- A chat has a fourth permission mode. Sandbox is the new default: edits and sandboxed commands run, and a plan or a command that would run outside the agent's sandbox asks first. Auto does the same, but a command from Claude Code or Codex that leaves the sandbox runs without asking, and that command can read and write anything your user can. To switch a chat to auto, pick it next to the prompt, type `/auto`, or choose it on the approval card. Approving a plan also switches the chat to auto, unless you choose manual approval.
- In a Claude chat, a command's output shows while the command runs.
- An http or https address in the terminal pane is underlined on hover. cmd+click opens it in the browser, or ctrl+click off a Mac.

### Changed
- The Claude Code, Codex and OpenCode adapters move to the releases current on npm.
- A model id typed for Claude is sent as written, so a model your account can run is used exactly. Toyon falls back to the model's family only when the id is refused.
- Search lists results as they are found, in path order, and is much faster in a large repository. Quick open is faster with many files.
- Landing no longer waits while another worktree is being created or a branch or PR is being opened.
- The blame line shows a date for a change older than 4 weeks, such as Sep 10, and the month and year past a year.
- The rail names a row's mode only when it is plan. The chip next to the prompt still shows every mode.
- The subagent row has a new icon, a list with a lens. The "committed" and "last turn" headings in the changes dock show their tip beside the dock.

### Fixed
- Codex could run a command outside its sandbox without Toyon asking, and so could Claude in auto mode. Both now ask in every mode except auto, and a Codex request to widen its sandbox asks in every mode.
- A row restored from the archive could stay hidden as archived until the next refresh.
- In a narrow chat the PR comments line wrapped with its count left between two lines.

## 0.27.0 (2026-12-02)

A message reaches the agent while a commit, a check or a command runs, and new worktrees and large repositories are faster.

### New
- A row for a message the agent sent to another worktree shows that worktree as a chip, and pressing the chip opens it. Main and an address Toyon does not recognise stay as text.
- Right-clicking a path or a mention in the composer draft opens the same menu it has after the message is sent.

### Changed
- Commits, checks, landing and ! commands no longer hold your messages. A send reaches the agent at once, and the composer has no queued state. The chat is held only while git rewrites the worktree's files: when main is brought in, when uncommitted work is carried across a sync, and when the branch restarts after a landing. A send during one of those shows a message instead of a queued row.
- In ! mode a paste goes in as plain text however long it is, and a pasted worktree name or branch stays as typed. Images and files still attach as chips. A word lists paths only once it contains a slash, so `!git p` no longer offers files, and a first word such as `scripts/af` completes.
- A new worktree is ready sooner. Dependency folders are copied eight at a time, which is about five times faster in a workspace with many small packages and no different for one large tree. On a Mac, a cache restore or a dependency copy clones the whole folder in one step where the disk allows it.
- Toyon follows the repo's own setting for untracked files and makes fewer git calls to read a worktree's state. Large repositories with git's untracked cache turned on gain the most; the settings page has a Large repositories section with the setup command. Opening a row or switching projects refreshes change counts that had gone stale.
- An agent on Claude Code can no longer move itself out of its worktree: Toyon denies the EnterWorktree and ExitWorktree tools.
- On a checkbox question, `n` or "add a note" opens the note under the row you pressed and ticks that row. Unticking it moves the text to Other.
- While a merged PR lands, the commit box keeps "PR merged." and shows "Pulling main from origin" under it, and the changes foot reads "pulling main from origin" instead of "land". The "create pr" label no longer flickers back before the landing shows.
- An image peek stays open when the chat scrolls under a resting pointer. It closes when the mouse moves or a button is pressed.
- A one-sentence thought shows as the folded Thought row, like longer ones.
- In a diff pane narrower than 900px the inline button is lit even when split is saved, since that is what is drawn. The split button's tip gives the width it needs.
- The interface text is set in Helvetica, then Arial, then the system font. Toyon Mono has a smaller dot under the exclamation and question marks and a narrower n. Sent and received rows have new arrow icons, and the changes tab shows `cmd+B` beside its label on hover instead of in a tooltip.

### Fixed
- Declining a plan with "No, keep planning" made the agent hand over the same list again.
- Redrafting a plan several times in one turn could have the fourth draft refused.
- Every Claude turn could exit at once after the Claude agent's dependencies changed underneath it. Toyon now reinstalls the agent when they no longer match.
- Scrolling left over the editor could trigger the browser's back gesture.
- On a phone, the path list ended on a clipped row above the keyboard.

## 0.26.0 (2026-11-15)

Landing defaults to rebase, stop ends the turn the moment you press it, and the composer completes file paths with tab.

### New
- Typing a path that starts with ~/ or / in the composer lists matching paths, and tab or enter takes the highlighted row; up and down move it with ghost text following. After a ! command, tab completes relative paths from the worktree the command runs in. A path outside the worktree that exists is underlined in the draft and the sent bubble, and pressing it opens it.
- Archived worktrees with unlanded work show a followup marker in the rail, with a command and a key to jump to them.
- Rendered markdown diffs have the same overview strip down the right edge as the code view, removed on the left half and added on the right. A press moves there, a drag scrolls, and the wheel works over it.
- A plan built in parts can be started by its own landing: handoff treats a worktree's own landing as the wake for the message waiting on it.

### Changed
- Landing on the here and push routes uses rebase when the repo's settings name no method: a fast-forward with no merge commit. The PR route still follows what the repo allows on GitHub. The setup view shows rebase for an unset repo and keeps merge when you pick it.
- Pressing stop ends the turn at once. A stopped agent no longer reads as an error, and the next message starts right away on the same agent process. An agent that does not acknowledge within five seconds is dropped.
- The rail orders its sections active, drafts, archived, discovered, the order a worktree ages, with the worktrees Toyon did not make last. A draft no longer blocks archive, and the archive press no longer asks about it.
- The agent keeps working after it offers a handoff card, on anything that does not depend on your answer. The running handoff row reads "splitting off work" while its list is being typed, and a piece sent into an already open chat reads started, queued, sent, not started or not sent on the sender's side, with a relay icon.
- The ahead count in the rail, the context line and the landed mark counts changes main lacks rather than commits, so a branch squashed on GitHub reads as level instead of ahead by one.
- Comment colours in Toyon Dark and Toyon Light are darker or lighter to reach about 3.4:1 on their grounds, and the chat's code blocks follow.
- The top bar's right-hand buttons sit closer together, in the order phone, branch tab, settings, zen. The files, changes and history tabs read at the same size as the rail rows beside them. Archived rows say landed instead of merged everywhere.
- Each answer in a reply to a multi-question card sits a paragraph apart from the last.

### Fixed
- A turn could stay open after the agent went idle, so the chat read as working for hours.
- Handoff news could be lost when Toyon's message was recorded before yours, a piece waiting on another in the same go showed a blank where its title belonged, and a handoff decline was recorded again on every boot. A piece moved to here before approval said it started right away when it still waited for a branch to land.
- A new line in the diff pane carried the word tint over the whole line as well as the line band.
- Clicking a choice inside a float, such as the land or file chips, left the float open.
- On an archived page with a file open from its history, the full height toggle looked pressed while the pane still split the column with the chat.
- The archive press could pick a sleeping landed row far down the rail; it now takes only a row that shows as landed.

## 0.25.0 (2026-11-13)

The Claude adapter moves to the current release, and a handoff now closes its loop: the row that sent a piece hears when it lands, and an agent can stop or message a sibling chat.

### New
- When a piece lands, the row that started the handoff and every row that sent a piece into it get a note saying what landed and where the piece's chat is, with the commit subjects under it. Their agents start once idle to bring in line anything that depended on the landing, unless a declared wait is still open or their own work is done.
- An agent can stop another worktree's running turn. The reason shows on the stopped row beside the calling chat's chip, and the tool refuses the chat that sent it the message, idle rows and itself.
- A message an agent sends to a sibling or a subagent shows as its own row in the chat, reading "sent to" with the name and the message.
- Right-clicking selected text leads the menu with copy selection, which copies the selection as plain text with table cells separated by tabs. The message a menu is about takes the accent edge while the menu is open. The file link menu gains copy file, which puts the file itself on the clipboard on a Mac.
- A question that allows several answers draws a tick box on each row. Digits and space tick and untick, and enter sends once something is ticked.
- Two fingers on the trackpad throw the full-size picture away, up or down, as a finger does on the phone. The picture follows the fingers while they are down, and a stop short of halfway brings it back.
- When the pinned Claude Code adapter version is held back by the machine's package age rule, the composer says so in one line and the agent's page names the version that answers in the meantime. Sending still works.

### Changed
- The Claude adapter is pinned to the fork of the 0.106.0 release. New sessions open in the agent's auto mode at this version, and Toyon's own switch to its default mode is what keeps the write policy in place.
- A piece reaches a landed worktree that is at work again, meaning it has uncommitted files or its agent is mid-turn. A landed row at rest is refused by name, and the tool's list of targets shows only the rows a send reaches.
- When a handoff card is answered and nothing starts a turn, the agent reads one sentence about it on its next message: where each piece went, a not now with no words, or a go that broke off. The plan read-off also asks for work a plan defers to a later branch, and reads plans up to 40,000 characters.
- Memory pressure is read from the compressor's limits instead of swap usage, which sits near 90% on a healthy Mac. A commit or check about to start while memory is short waits as short of memory and starts once memory eases.
- A background command row waits two hours for its finish notice instead of three minutes, and ends at once when the stop succeeds.
- An archived row opens its page from the press, without waiting for the worktree to be taken down. Worktree chips and handoff rows find their row across every project, and pressing one from another project switches to it.
- A chord that lands on a row outside the rail's view scrolls the rail just far enough to show it.
- In zen, the strip keeps the address, back, forward and reload cluster, and an open file's head draws in the strip beside them instead of on its own row.
- The expand control in a pane head draws as parting chevrons instead of a square, wrap leads the head's controls so nothing jumps when it hides, and the pickers no longer show a row of key hints.
- The design pane's button is gone from the top bar; it still opens with cmd+D, the palette and the app menu.
- Chat rows for plans, messages, restore, take over and the PR put their press in one slot at the far right, drawn as a box, and the rows that open a document share the label "details". A message sent in from another chat reads "message from".
- Toyon Mono's multiplication sign widened to match the fallback faces.

### Fixed
- A request the adapter failed on showed "Internal error" in the chat row and the log. The real text shows now, such as a Bedrock 403, so a lapsed AWS session raises the login card.
- Monaco's built-in formatters re-indented blocks in some files on save. They are off, and typing and pasting no longer reshape text.
- A handoff outside plan mode that kept no piece here told the agent to finish its turn, so it sat idle until you typed. It continues now.
- After a PR merged outside Toyon, the row could read as taken but not landed for a moment and offer a new PR.
- Removing a worktree now drops its file watch, so the watch server stops holding that tree in memory; a boot sweep clears watches left by worktrees already removed.
- The outline list on a long document ran over the bar; it has its own height and opens scrolled to the section being read.
- The dimmed verb on a quiet handoff row was hard to read against the dark band, links in a tool's output showed purple while it streamed, and the ! hint in the composer rode along behind every space typed.

## 0.24.0 (2026-11-12)

Changed markdown files open as a rendered diff, landing no longer drops work, and the daemon and the shell close several holes around tokens and links.

### New
- A changed markdown file opens as a rendered diff that marks which words, table cells and list items came and went. It follows the code diff's inline or split choice, and the editor head has one file, inline and split control in place of the separate markdown knobs.
- Once you open a changes row rendered, the next file you arrow or click to opens rendered too; a file that cannot render opens on its diff, and picking diff or file by hand ends the hold. Rows whose file can render show an eye on hover, and a second click on a previewed row takes it back to the diff.
- Back and forward step onto archived pages, switching project first when the archive belongs to another.
- Code blocks in chat keep their copy button visible on a touch screen, where there is no hover to reveal it.

### Changed
- Landing writes the commit message at press time. When the box is empty the quick model writes it under a "writing the message" step, and the land goes on without running the check again; with no answer the land is refused and nothing is committed.
- A land, commit, sync or PR press moves the row to the top of the rail as the work starts, whatever the outcome, instead of when it finishes. Automatic runs still move nothing.
- The handoff card opens its list page on arrival on the active worktree, except on a phone. Typing a letter or pressing n opens the note under "not now", a slide opens it on touch, and words sent with "not now" reach the worktree's agent once its turn ends.
- Panel chords such as cmd+L, cmd+J and cmd+B leave zen when a file fills the page and land in the panel asked for. Quick open keeps zen, and Esc on a file closes the file and leaves zen on the page.
- Toyon Mono was rebuilt three times: a slashed zero inside the ring, a wider asterisk, a thinner underscore, a new question mark hook, resized colon dots and new braces and j. Wrap and full-size are icon switches in the editor head, so a file name fits in a narrow pane.
- Links that are not routed go through one guard in the card band, PR comments and paste chips. Rendered documents drop styles, form controls and foreign classes, and every link that opens outside Toyon opens with noopener and noreferrer.
- The daemon refuses a let-me-in knock that arrives from its own preview, process or forwarder ports, another .localhost name or a preview under the public name; file routes carry a sandbox content security policy, and a short token file is regenerated.
- A read row that repeats keeps its shine through the gap between reads, as an edit row does. A kbd tag in a markdown preview draws as a boxed key, and a heading made only of a code span reads as a heading.
- The docs gained features, shortcuts, commands, using, backends and phone pages, and the remote, settings, agents, trust and policy pages were rewritten in shorter sentences.

### Fixed
- Landing or archiving a worktree could silently discard committed or unpushed work, or leave main half-merged. The leftover check now compares commits by content, so a rebased copy after a sync does not count as new work, and the push asks origin where the branch stands first: a plain push, a leased forced push over your own earlier tip, or a refusal that says why.
- A file with an accented or quoted name, such as café.txt, made the changes panel throw. Paths are read from git without quoting now, and git messages stay in English whatever the system language.
- Once Toyon Mono loaded, every mono line reflowed, because the stand-in faces had a different letter height. The fallbacks are now faces with the same cell, so nothing moves when the font arrives.
- A restart no longer kills an agent that is still starting, and a crashed adapter keeps its own exit text.
- Slow sideways trackpad scrolls in the editor were dropped once the gesture had settled as vertical; the turn is judged on travel summed over the gesture.
- Monaco's right-click menu, sticky scroll and inlay hint menus overlapped the files dock without a background. They are drawn as the shell's own menu in the top layer.
- @ offers the project's other worktrees on an archived or found chat, where before the mention went to the agent as plain text.
- A pull request merged while the row was open was recorded once, not again when the poll heard of it, and the comments row no longer runs "1 comment" into "on PR".
- Committing on a large repository no longer rebuilds the file tree, the folder list and the mention index when no paths changed, which blocked the page for about a fifth of a second on a 150k file repository.

## 0.23.0 (2026-11-10)

The shell reads in Toyon Mono, a face of its own, and a worktree reaches main's servers by default instead of starting every command again.

### New
- Code, the terminal, the editor and every other mono line read in Toyon Mono, a monospaced face drawn for Toyon and shipped with the shell, so the same letters show on every machine. The face is new and still being tuned; a letter that reads wrong is worth an issue.
- Main runs each command once, on its own working tree, and every worktree's page reaches it at its usual address. A worktree whose changes touch a command's files starts its own and the address quietly points there; one that only changes the page never pays for a server of its own. The page itself is never shared.
- When a command flips to a worktree, a card in the chat names the command and the file that caused it and offers the other places it could run: main's, or a remote named in settings. The chip under the composer follows the choice. A command moved back to main's by hand stays there until a further file under it changes, and it shows as preparing while its setup runs.
- `toyon send "fix the flaky test"` from a terminal inside a project sends that message into Toyon the way the chat box would: a new worktree from main, a take-over of a worktree Toyon does not run, or the chat of one it does. `--carry` brings main's uncommitted changes along, and an agent running in that terminal can run it too.
- A handoff row opens the plan page it came from: the eye control and the row menu offer open preview, open file, reveal and copy path.
- On a touch screen, a long press on plain transcript text selects it as the browser would. The message menu still opens on a link or a code block.

### Changed
- `"paths": []` in settings is refused; write `"from": "trunk"` alone, which means the same thing: main runs the command and no file change flips it.
- The handoff going row lists each worktree by name as it is made, with its live dot once it exists, as the done row does. Handoff and worktrees tool rows read as a sentence, the piece titles or "the open ones and the newest archived", instead of a bare tool name.
- Asking the agent to split off, spin off or break out part of the work, or to put it in its own worktree, starts a handoff.
- Chat search ranks a hit that starts a word above one inside a longer word, so "rips" no longer sits level with "trips" and "strips", and the highlighted mark lands on the standalone word.
- opt+left and opt+right step the panel tabs when the focused field is empty, as cmd+left and cmd+right do. A field with text keeps the word jump.
- Under a picked option in your answer bubble, the option's description reads a step below the label and sits before the note you typed.
- Skill rows have a slash icon of their own, and a web search row wears the globe from the start instead of swapping to it once the call arrives.

### Fixed
- The PR button offered create pr on a worktree whose branch already had a pull request. Toyon now finds the PR on GitHub when a turn settles and when the window returns; a merged one is taken only when its commits are in the worktree's own history, so a reused branch name cannot pull in a stranger's.
- A landed worktree with a merged PR and uncommitted changes still said land in the composer, the rail menu and the changes tab.
- The shine on a long running command's line was sized to the whole hidden command and flashed the entire visible line. It is now one glint of one width travelling at one speed.
- Restoring an old worktree whose settings differed from main's crashed. Each worktree now reads its own settings file, and a config reload restarts only the rows whose command changed.
- A row held open for a background command or a booked wakeup now keeps the machine awake and the worktree out of sleep, as a running turn does.

## 0.22.0 (2026-11-03)

Your own messages and the agent's replies read the same way, with code, links and line breaks drawn as written, and the editor gains a split diff and an SVG preview.

### New
- The diff view has a split and inline toggle. Split closes the chat to make room and brings it back when you turn split off, unless you moved the chat yourself. It is hidden on a phone and for files with no other side.
- SVG files open in a preview in the editor, drawn from the file text so nothing runs or loads from outside, from the files tab, cmd+P or a tool row. It can expand to full size on a paper ground.
- Code spans and fenced blocks in your own messages are drawn as code, in the sent bubble and while the message is queued or uploading, with the same colouring the agent's fences get.
- A reference such as owner/repo#123 in chat links to the issue or pull request on GitHub, and a bare or backticked web address links in both the agent's rows and your own messages.
- Clicking a blame note in the editor opens the pull request for that line, or the commit page when the commit came without one. A commit the remote does not have gets no link, so nothing opens a 404.
- Agent adapters install from a private registry such as Artifactory. When a registry's release-age gate holds a package back, the composer says so and offers install anyway, and a certificate error or a 404 gets one sentence with the way out.
- In the full view of a picture, a double tap zooms about the tapped point and a second one returns; one finger pans while zoomed.

### Changed
- A single newline in a reply is a line break, as it is in a GitHub comment or Claude Code's terminal, so multi-line quotes no longer run together. Documents such as the markdown preview and the release notes keep their wrapped paragraphs.
- An open question card no longer counts as work. The idle clock treats a waiting row as a candidate and expires the card when it fires, and the archive sweep, idle stop, auto update and port eviction no longer wait on an open card.
- The red failed and blue landed row colours show only while a server is up under the row; an asleep row reads as quiet gray until you open it.
- In zen, cmd+left and cmd+right step back and forward through the page like cmd+[ and cmd+]. Outside zen they still walk the worktrees you viewed.
- The let-me-in page, opened on localhost, says that running toyon in a terminal on this machine opens the shell already let in.
- The version chip's menu has a toyon.dev row, and the README leads its links with the site.
- The docs gained an install page, and the preview, agents and trust pages were rewritten as references in plainer prose.

### Fixed
- A long press on a rail, changes or files row on a touch screen started a drag instead of opening the menu. Rows still drag into the composer where there is a pointer.
- The purple dot for a commit, land or sync in flight showed only in the rail; the @ menu, transcript marks and worktree chip showed green.

## 0.21.0 (2026-11-02)

Splitting work is called handoff again and the pieces it starts wake each other as they land, pull request review lands in a page of its own, and the project switcher clones from a URL.

### New
- Pull request review comments show on a page of their own, grouped by file with replies under their parent and a link to GitHub. An add to chat button puts a thread in the composer as a chip without sending it, and the rail ring still lights when new comments arrive.
- On the PR route, where main merges through a merge queue, landing adds the pull request to the queue and the copy reads as landed once the queue merges it. While GitHub holds a PR, in the queue or on auto-merge with checks running, Toyon asks about it every half minute as long as a window is open.
- Pasting a git URL into the project switcher, or giving one to the CLI, clones the repository into a folder and opens it as a project. The switcher has a clone from a URL row.
- The chat says when the agent runs a different model than the one asked for, whether it fell back on its own or the pick was not in its list, and the model chip reads as the agent's choice.
- A picture named by path in a reply shows as a still on the reply, several in a strip, and a press opens it full size. Before, it drew as a broken image.
- A working-tree HTML file has an open in preview button in the editor, since the reading frame runs no scripts and a page drawn by script looks empty there. Video clips open in the file viewer with the browser's own controls.
- Folder links and file:// links in a reply are file links; an outside folder reveals in Finder when the page is on the daemon's machine.
- When Toyon was started with npx, an offer above the composer runs the global install and says how it went.
- `toyon doctor` reports whether the GitHub CLI is installed and signed in, and what that means for the PR route.

### Changed
- The split tool and the `/split` verb are called handoff and `/handoff` again, in the menu, the palette, the picker and the agent's instructions, and handoff has an icon of its own. Older chats are rewritten on the daemon's first start, so lists from 0.18 to 0.20 keep their shape.
- An agent whose piece waits on another branch is woken by a message once that branch lands, instead of sitting idle until you type. A handoff sibling inherits the origin's agent, model and effort as well as its mode.
- Answering a handoff card moves the row to the end of the chat and shows your answer as a bubble with your note. The n key adds a note on any row that takes one. When a plan goes back with no, keep planning, each re-proposed piece keeps the fate you pressed last.
- The handoff card keeps the count in its question and one press that opens the list, like the plan card. A handoff page opens with its title, a list of one gets no track, and a track that overflows scrolls on one line.
- A message sent while the agent works goes in between its steps instead of cutting off the command it is on. The Claude Code adapter comes from Toyon's fork for this until the change lands upstream; the daemon is on ACP SDK 2, and the Codex and OpenCode adapters are pinned to current releases.
- Mode and profile picks are kept per project in the daemon rather than in the browser, so new worktrees and handoffs start with the settings you chose. Model and effort picks follow a renamed model and drop a missing one instead of being stamped forever.
- Landing or creating a PR moves the row to the top of the rail, as a send does, so a landed row is in view to archive. A landed worktree with new uncommitted changes shows its live colour again until it lands again, and once a worktree has landed, archiving no longer asks about a shown plan or an unread reply.
- The worktree panel toggle sits in the top bar beside the other panel toggles, and the rail list runs to the bottom.
- The project picker lists open folder or file right after your projects, shows only the name on a project row, and the row menu holds switch, project settings and forget. Forgetting a project with live worktrees archives them, and they come back as restorable when the project is opened again.
- Enter on a multi-select question ticks the cursor row when nothing is ticked, and moves on once something is. Pickers no longer restate enter and esc, and the search palette accents the matched letters.
- A plan document is built the same way everywhere it is read, opens at the same height with or without a track, and a plan with its own heading uses it as the title.
- Links in Toyon Dark and Toyon Light take a calmer colour of the same hue. Links under a command's output take the text colour with a faint underline. Imported VS Code themes bring their own link colour.
- The composer shows a born from line naming the row that spawned this one, and the argument hint after a command comes from what is typed.
- Agents are asked to link folders with a trailing slash and to put routes and commands in backticks, and a long command is steered to the background flag instead of nohup.

### Fixed
- A hung quick-model session could pin naming until restart, leaving rows unnamed and faint. The ask now times out, and naming is retried after a turn ends.
- A saved model the agent no longer lists was sent as is, so the picker showed a stale name; it now follows the listed model or clears. A chat's model was reset to the default whenever an older build's list left it out, and a restarted daemon refused a model another process spelled differently.
- A confirmed landing was hidden by one stray file. The landed mark now shows while leftovers are still reported.
- A booked wakeup's row ended when you sent a message; it ends only when the wakeup fires, is rebooked or is stopped.
- A handoff piece with a long title was refused; it is now cut and the worktree named once it opens. A worktree that received a handoff stayed where it was in the rail, and a sibling started on the adapter's default model when none was set.
- A piece that waited on a skipped or landed sibling was stuck; it starts.
- Chat pictures shrank while you typed because the cap followed the composer's height.
- On touch screens a swipe starting on a question card scrolled the card instead of the transcript and pushed the question under the box's edge.
- Top bar tooltips were cut off below the bar; they sit beside their control and swap sides when the room runs out. The dot in a tooltip sits on a whole pixel.
- Switching back to a worktree showed another's plan title when two shared a plan path.
- On a phone, the swipe back to a worktree you just left answers within 800 ms instead of a second and a half.
- On some mobile browsers the end of a shining path went blank; the ellipsis keeps its colour.
- Rendered HTML previews load from a separate origin with a ticket per page, so inline images and styles load without weakening the main origin, and saving a page no longer evicts other pages.

## 0.20.0 (2026-10-28)

The rail shows work that goes on while the chat is quiet, agents find their sibling worktrees on their own, and the phone moves between the list and a worktree in one swipe.

### New
- A rail row shows a purple dot while its agent runs a command in the background or has a wakeup booked, and while Toyon commits or lands the worktree, so the row reads as busy with its chat closed.
- An agent can look up the project's other open worktrees and recently archived ones, by title, branch or the words you wrote in them.
- Web addresses in code blocks and in a tool's output are links that open in a new tab.
- A landed card links the PR it merged when the land went through one.
- The right-click menu on a worktree or archived row offers reveal transcript in Finder, once the chat has its first message.
- An answered question card shows the description of each option you picked beneath the pick.
- On a phone, one edge swipe from the chat, the preview or the code returns to the list, and a swipe the other way within a second and a half goes back to the worktree you left. The bar's marker now moves with the screen instead of trailing it.

### Changed
- Archiving a row with an unsent draft or a busy agent asks first and names the reason. The menu item ends in an ellipsis exactly when it will ask.
- An archived row shows in the archive list the moment you archive it.
- A single piece proposed from a worktree that holds no work yet is offered to run here, in that worktree, rather than in a new one. The agent is told why.
- Agents are asked to split work into worktrees before starting on their own part, so the card shows at once and the sibling agents start alongside.
- `/split` reads its first word as a project only when it names an open project exactly, or is `here`. Anything else is the whole message for this project.
- A pieces list with one piece shows as a plain line with its text open beneath it.
- The pieces card for another project shows that worktree's current mode, not the mode it had when the card was made.
- When you answer a plan card, the agent hears that its pieces list came back with the plan, instead of taking it as lost.
- A worktree mention puts its dot after the title, outside the underline.

### Fixed
- A split piece always gets a worktree of its own. Before, it could take over the new row you were typing in and leave your draft stranded there.
- Agents can list worktrees with git; only the commands that change worktrees are refused.
- Claude's quick model is picked from the models Claude offers, so Bedrock and dated model names work without a setting.
- A Mac with its screen dark no longer goes to sleep in the moment Toyon restarts.
- On a phone, closing the plan no longer opens it again.
- A piece queued after the branch you are in says it starts when this branch lands, instead of linking to your own worktree.
- A settings row keeps its name on one line when the value beside it is long.

## 0.19.0 (2026-10-26)

A plan can be split into pieces that each get their own worktree, worktrees go by their titles everywhere, and the phone shell becomes a place you can work from: screens you swipe between, chats you can read offline, a share sheet that lands in a chat, and a true black background.

### New
- An agent can split its plan into pieces. The list shows at the head of the plan, one line per piece, each bound for this worktree, a new worktree of this project or of another one you have open, or an open worktree already on that part. You read and move each piece before you approve; nothing starts until you do. A worktree made from a piece is born with that text as its approved plan, its first message says who wrote it, and a piece can wait on an earlier one. The `/split` verb raises the same card from your own words.
- A worktree made from a piece shows a brief row beside its chat with the origin agent's words, your note and the file they came from; pressing it opens that file, or the archived copy once the origin is gone.
- Rail rows, changes rows, file rows and the editor head can be dragged into the composer, which inserts a mention at the drop point. A pasted branch name or worktree directory that matches a sibling becomes its mention as well, on the desk and from a phone keyboard.
- The phone's screens sit in one line and a sideways swipe moves between them, including the preview, with each screen keeping its scroll position. One swipe back also closes the keyboard.
- The phone keeps your chats and transcripts in its own storage. When the daemon cannot be reached it shows the last known rows read-only, and sends are refused until it is back.
- Sharing a file to Toyon from a phone goes to the worktree list, where the row you tap receives it, skipping the attach button's picker. The attach button itself takes any file now, not only pictures.
- A phone can turn on OLED black in settings: the chosen dark theme's grounds go to true black, text and accents stay as they were, and an installed app paints its status bar to match.
- A quick flick on a phone rail row archives it without reaching the rung.
- A note field on a card draws a send at the end of its row on touch, so a note goes without reaching for the composer.
- The composer, agent prose and Toyon's own rows name a worktree by its title with a status dot, never by its id or branch. The agent is told the title and branch on each send and renames show up live, and a mention still reaches an archived worktree, whose tip says so and opens its page.

### Changed
- Handoff is folded into pieces: the one tool and the one card cover sending work to an open worktree as well as a new one. Stored handoff rows in old chats are rewritten once when the daemon starts, so nothing is lost.
- The variants count on the new-worktree row and the batch button are gone. Pasting feedback into one box gave no view of what would happen; the pieces list is that view.
- Open terminal left the worktree row menu and the palette, since cmd+J already opens the app terminal. The menu now leads with copy branch name, reveal in Finder and copy path, puts stop agent and view changes under one rule, and drops copy transcript path and copy session id, which stay in the palette.
- The swipe ladder on a phone rail row no longer offers land. Landing stays a press from the composer, where its line says what it will do.
- On a phone the composer rides with the end of the transcript and folds to one line as you read back, the name strip folds while you type, a tap on the folded box takes you to the end, and the keyboard drops after a send.
- Each message tells the agent where the worktree stands: clean or dirty, how far ahead of main, landed or not, and any PR on it. Before, it only heard about a sibling's land and answered from a stale picture after your own land, commit or push.
- The model picker labels the default row with the model and effort the agent actually ran, instead of a fixed name.
- The spinner is the four-square mark everywhere; the ring is gone.
- A Write followed by Edits of the same file folds into one row with a count, and a tool-search row is dropped once the next item lands, staying only when nothing followed it.
- On the desk the log's scrollbar stops above the composer instead of running alongside it.
- The daemon row's byline sits under its sentence in the dim tier, and a grafted row stacks its branch on a phone instead of truncating it. Tips on the changes rows sit on the chat's side of the row.
- The shell loads faster over a slow link: assets ship precompressed, the first request goes out before the stylesheet, a reopened chat fetches only what changed, and a fold's body is built the first time it opens. The largest transcript paints in less than half the time on a throttled phone.
- Phone type is sized from the phone: inline code sits one point under the prose, and tool rows return to the small mono.
- The Claude Code adapter is pinned to 0.95.0.

### Fixed
- An Edit cut off after its path went out left a running row that hid the spinner for the whole turn, and a tool call steered into could keep shining after the agent moved on.
- A nameless notice from Claude Code ran into the model's next reply as one line of text.
- A worktree mention lost its link once the worktree was archived, @- listed every worktree, and a lone digit or hex letter matched through the directory name. Mentions now match by title and branch only.
- Hovering a card option moved the cursor but left the keyboard on a transcript row, so the digit and letter keys went there.
- cmd+R reloads only the preview in every state; where the app is crashed, stopped or asleep it starts the preview instead of reloading the shell.
- The "Toyon was updated" card showed on a phone only for other machines, so a phone could not tell its own daemon needed a restart.
- In a browser without scroll-driven animations the first column of a wide table was dimmed at rest.

## 0.18.0 (2026-10-23)

Stop and the ask cards say what they are doing while they do it, and the phone rail's swipe reads as one gesture with the rungs the row actually offers.

### New
- A plan card can take a note with its answer. Open the field under a row, write the note, and Enter answers with that row and sends the words after it, so a plan is accepted with a condition in one step. The draft stays with the card when you switch worktrees.
- Up in a blank composer walks onto the card answers you wrote a note for, and puts that note back in the box, in with your messages and bang commands.
- When Claude runs on Amazon Bedrock and the AWS sign-in has lapsed, the turn ends on a card instead of an error row. Its first button sets Claude Code to refresh the sign-in itself from then on; the others run a one-off login or send the message again.
- On a phone, tapping the usage ring opens the meters with the menu beneath them.
- An installed app and its splash screen get a full icon on one colour in place of the monogram.

### Changed
- Pressing stop shows at once: the button breathes and the rail dot pulses red until the turn has really ended. Before, nothing moved for as long as the cancel took, up to half a minute, so the press read as ignored.
- An option's preview on an ask card sits under its own row and scrolls past twelve lines, instead of in a band that followed the cursor and resized the card.
- The editor pane head leads with the file name and dims the directory after it. The directory shortens and then drops when the pane is narrow, and copy path and reveal moved into the head's right-click menu.
- The phone rail's swipe follows one ladder, land, then archive, then more, and shows only the rungs the row's menu offers. A landed and clean row has no land rung, so archive takes the short drag. The well behind the row darkens with the slide and fades as the row settles.
- Opening a file under Toyon's home works for transcripts, logs, themes and launcher sources. Only the daemon's own state and credentials are refused, and the refusal says so.
- A slow first connection no longer flips the window to a reason: the shell tries twice before naming one, so the list stays on screen, and a wrong token is still named at once. The boot page draws the four-square mark after a short delay.
- A queued message shows its tag on a line above the text, and the commit row's tip sits on the chat's side of the row as a rail row's does.

### Fixed
- With Fable at its weekly cap, the usage ring drew the next fullest window and the out-until warning matched no row. The Fable week is now a row of its own in the usage view, the ring and the warning.
- A message sent mid-turn that the agent went on to answer past a stop was queued and run a second time.
- A reply that ended in an error or on a sign-in card left its row marked as running, in the moment and in the stored chat.
- An image attached to a card answer was lost; it now reaches the agent with the words.
- A chat that paused to ask you something was listed twice on the updated card, as asking and as finished. It shows once, as asking.
- Typing a full @ worktree name and a space now closes the mention menu, and a trailing ?, ! or . no longer keeps it open or gets swallowed by Enter.
- Pressing go on after a stop or error now moves the row up the rail like any send.
- On a phone, the status bar matches the screen behind it once the app has booted, instead of a different shade above the body.
- A mostly vertical scroll in a diff no longer drifts it a pixel sideways.
- A code chip inside a table cell no longer wraps at its spaces; a table of chips scrolls sideways on a phone instead.
- The offer line under the composer clipped the focus ring on a long offer, and the sync note sat beside the behind-main count while a sync ran instead of at the row's end.

### Not yet
- The app icon is a stand-in until the final one is drawn.

## 0.17.0 (2026-10-21)

The composer's @ menu reaches the other worktrees of the project, the editor pane can wrap long lines, and a git command that hangs no longer holds up every later landing.

### New
- The composer's @ menu lists the project's other worktrees. A bare @ offers the three you sent to most recently, each with its status dot, title and the time since the last send, and typing part of a title searches them all. The pick puts the worktree's name in the message so the agent can read that chat.
- The editor pane has a wrap button that folds long lines at the pane's edge or goes back to sideways scrolling. The choice holds for the window and applies to the diff view too.
- Up and down walk the archived and discovered rows of the rail as they already walked your own. Stepping onto an archived row opens its page and keeps the focus on the row.
- `toyon <file>` with a window already open shows the file there and brings the window forward instead of opening a second one, and the project picker takes a file as well as a folder.

### Changed
- On the PR route the button reads create PR until a pull request exists, since open read as opening its page.
- The plan row in the transcript shows the plan's first heading, as the row above the composer does, and keeps the path in its tooltip and menu.
- The chats palette leads each group with the chat's name and the age of its newest hit, and shows the chat's ask beneath it on up to two lines.
- Project search stops at a page of results so a lockfile cannot fill it, and a new query or a closed palette cancels the running one. The footer says when not every match is shown. The symbol lookup on cmd+I stops reading once it has enough rows, so a common name no longer drains the whole project.
- A plain git command inside a landing or sync has a ten-minute ceiling. Before, one hung process could hold the project's lock and silently queue every later land or sync; now it is killed and the row says so.
- The daemon's log rotates at 10 MB, is readable only by you, opens each run with a line naming the version, and no longer prints the signed-in link with its token. Refusals, git failures and closed connections take one line each instead of a stack trace.
- Agent settings, hooks and plugin code are denied to the agent file by file instead of by folder, so its skills, commands and prompts are ordinary edits again. The refusal row names what it guards.
- Archiving the row you are on moves you to the nearest row above it that is waiting, done, unseen, working or has its app up, and only looks below when none qualifies, so old worktrees parked at the bottom of the rail are not pulled into view.
- While a commit or land runs, the commit box shows the step's line where the message was and keeps its height, so the foot does not jump. The typed message is held and clears only once the tree is clean, so a refused hook gives the words back to edit.
- Waiting lines in the files tree, history, design pane, terminal, boot and import views and the pickers show as live text instead of a spinner beside the words.
- The archived row's menu item reads delete instead of delete for good; the confirm dialog still spells out what goes with it.
- When a sync finds that the changes carried on the row no longer fit over main, it asks the agent to fix them and names the clashing files, instead of leaving a bare line on the row.

### Fixed
- A reply containing a raw HTML tag such as `<title>` or `<script>` drew nothing after the tag; the tags now show as text.
- A table wider than the chat column scrolls inside itself, with a fade at the edge that has more behind it, instead of pushing the whole transcript sideways.
- Switching worktrees quickly could paint the previous chat's text in the new one for a moment.
- The caret in an empty composer was drawn behind the ghost text; it shows over it now.
- Sideways scrolling in the editor that ran off a line's end no longer triggers the browser's back or forward swipe.
- Clicking a tool row left a lone accent line across the top of the transcript on the next keypress; the focus ring now draws whole inside the row.
- The time tip on a daemon row followed the pointer across the next message; it sits above the word it belongs to.
- The Dock helper wrote the signed-in link, token included, to its launcher log. The link is printed only to a terminal now; a file gets the bare address and the token file's path.
- A landing mark could stay on a row after its record had moved on, and a failed Tailscale status check raised an unhandled error instead of reading as not running.

## 0.16.0 (2026-10-18)

Streamed replies are written to the transcript a few characters at a time instead of a line at a time, the plan card follows the file Claude Code keeps itself, and the checks and preview in the PR line are links.

### New
- In the composer's PR line, "checks running", "checks failed" and "preview up" are links: checks open the pull request's checks tab and the preview opens the branch on its host. A right-click offers to open or copy the link. Under automerge the line says "when checks pass" while checks run and carries no link.
- A sent attachment's menu can reveal the copy Toyon kept in Finder, or copy its path, in archived chats too.
- The editor header has a copy button beside reveal that puts the file's full path on the clipboard. It is hidden for a loose file dropped in from outside the worktree.
- In the full view of an attachment, the left and right arrow keys step to the previous or next attachment of the same message, with a position count beside the close button. Closing returns focus to the chip you ended on.

### Changed
- Text streamed by the agent is written to the transcript a few characters a frame instead of a line at a time, so a pinned transcript scrolls smoothly rather than jumping a line per repaint. A reply the agent hands over whole, as after a tool call, still shows at once.
- The plan card reads the plan file Claude Code keeps itself, in a folder in the worktree that git ignores, so a plan rejected and revised no longer shows a stale copy. An agent that keeps no file still gets Toyon's numbered copy. The plan row in the composer is named by the plan's first heading and follows rewrites; the file name stays in its tooltip and menu.
- An agent that looked unavailable is checked again whenever the composer or its settings page shows it, or when the window regains focus, so signing in or finishing an install clears the warning without a restart. Before, it was checked once at boot.
- Once a landing has merged a pull request, the row drops the PR as soon as new work starts over it; undoing that work brings it back with its link.
- The preview threw row and its fix press are gone. What the page threw still rides behind your next message, so the agent sees it there.
- The release notes open in the same document view as the editor's markdown preview, with the same type, a jump list of headings, find and select-all.

### Fixed
- In the installed app, a press on the top bar's blank strip closes an open address list or menu, instead of only dragging the window.
- A preview that reopened after its worktree slept, or after the proxy restarted, came back at the root. It now returns to the page it was on, with its query and hash.
- The element picker's outline draws above the page's own popovers and menus, which could hide it.
- In the address field above the preview, enter on a cleared field goes to the root instead of reloading the page, and the key hint says so while the field is empty.
- The typed row in the address list no longer repeats its path as a guessed name, and a path ending in a query no longer gets a garbled page name.
- A second message sent while a landing's commit was still running took the sending slot from the first, so the two drew out of order. The placeholder now holds its place behind queued messages.
- Text in the composer, the question card and the commit box sits exactly in line with the transcript, so an answer no longer jumps sideways by a couple of pixels as it goes through.

## 0.15.0 (2026-10-15)

A row from another project that is waiting on you now shows on the rail in front of you, files dropped on the rail land in a worktree's composer, and a tool row that touched a file grows an eye that opens it.

### New
- A row from another project joins the rail while its agent is waiting on you, or while a turn there finished unseen. It stays while you read it, so answering or clearing it does not pull it away. Before, a blocked agent in another project stayed out of sight until you opened the switcher.
- Dragging files from your desktop over the rail unfurls it and lights the row under the pointer, and a short rest on a row switches to it. Dropping puts the files in that worktree's composer; a drop on the lead row opens a new draft with them.
- A tool row that reads or writes a file carries an eye button that opens it: the diff for an edit, otherwise the file, with markdown rendered first. It appears once the tool call has returned, so it never points at a file that does not exist yet.
- The changes tab shows a preview button when a pull request has a deploy preview, read from its status checks (Amplify, Netlify) or from its newest successful deployment (Vercel, Cloudflare Pages, Render). The PR line in the composer and on the rail card ends with "preview up". A merged or closed PR carries none.
- After Toyon updates itself, a chip in the top bar opens what changed, in the centre, as these notes.

### Changed
- Keyboard focus shows as a rounded ring in the accent colour on every control, row and link, kept inside the row's band so it never crosses a bubble edge or the next row.
- The commit subject, body and recap are written while the check still runs, so the commit box fills in sooner, and a failed check keeps the message on the row.
- A first message on the warm row where new work is typed starts the row at once and the git work follows: the row says checking out and then copying dependencies, and the chat log says it is waiting for the agent when the start takes a while. Lands and branch writes no longer wait on a checkout, so a large project does not hold them up. If the start fails, the message returns to the box unsent.
- Open menus no longer offer Zed, VS Code or Cursor. A file outside the worktree gets an open row that reads it in the editor pane, every menu keeps reveal in Finder, and reveal works on any path, including a backticked absolute path in the chat. The editor pane's "open in" dropdown is now a reveal button.
- The editor pane hides the diff toggle when a file reads the same on both sides, not only when it is new to the branch. Typing into such a file brings the toggle back once the autosave reaches disk.
- An agent whose adapter is missing or still downloading says so in settings, the picker and the composer. A failed download is retried with a growing wait, and an adapter that arrives by another route clears the failure.
- Plan approval offers auto first, matching Claude Code's own dialog.
- A tool search row reads as a sentence: "loading a tool", then "loaded WebSearch, WebFetch" or "looked for a tool: notebook jupyter".
- The usage panel on the compact ring opens on keyboard focus as well as on hover, sits centred above the ring like a tooltip, and drops when the ring's menu opens.
- The offer to install Toyon as an app shows in the composer as well as the top bar.
- On the PR route the button reads open PR until a pull request exists. Once one is open, land merges it and update sends it new commits.
- Restoring an archived worktree puts its row back on the rail at once and does the git work behind it; a refused restore takes the row away again.
- The route bar above the preview is a real field: a click and drag selects text, and its list of routes hangs under it at the field's width.
- The composer's up-arrow history offers only commands you typed; the check Toyon runs after a turn and a landing's git steps stay out of it.
- After a run of clean edits, the row keeps its shimmer until the next call lands, instead of flashing a working mark between edits to the same file.

### Fixed
- When the agent enters plan mode on its own, the chip and the rail follow it; they stayed on auto.
- The generated commit text sometimes described the previous landing instead of the files being committed. It now covers the work since the last landing, including one made by hand in a terminal, and squash and PR text list the branch's earlier subjects under a line saying they were squashed in.
- A question card left open across a restart stays open and can still be answered, instead of being settled as cancelled.
- Pressing a verb word in the empty composer (land, update, merge, check, archive) returns focus to the composer instead of dropping it on the page, and check no longer picks up a stray note from the press.
- The standing project list in the picker leads with the open project, so down reaches the other project instead of "new project".
- The transcript no longer shifts sideways as a card comes and goes; the space for its scrollbar is held either way.
- A tip from a chip no longer shows over a view expanded from it.
- In `!` mode the first line of the composer keeps its height, so the placeholder, caret and text no longer sit a few pixels up.
- A `!` command typed while a sync runs stays in the box, with a line under the field saying the sync is running, instead of clearing and being refused with nothing to recall.
- A file drag carried from the preview straight to another app no longer leaves the drop highlight on until it times out.

## 0.14.0 (2026-10-14)

Once Toyon is installed as an app from the top bar, `toyon .` opens it there, and the chats palette says what each chat was about.

### New
- The chats palette shows each chat's first message as a quiet line under its head, so a short title such as "Followup sweep" still says what the chat was about.

### Changed
- `toyon .` opens the installed Toyon app when Chrome, Arc, Brave or Edge has one, and your default browser otherwise. The `--app` and `--pwa` options are gone; the install button in the top bar is how Toyon becomes an app of its own.
- A sync waiting for the turn to end shows as a shimmering line where the sync button stood, and its tooltip says the row's menu calls it off.
- Images attached to the composer are hidden while a `!` draft is in it.

### Fixed
- Pressing go on a handoff card closes the card at once while the other project's copy is still being made; a slow copy in a large checkout left it looking unpressed. A go that Toyon was stopped under reads as failed when it comes back.
- Answering a question card, or allowing or denying a permission, moves the worktree's row to the top of the rail, as sending a message does.
- A worktree pushed by hand, with no tracking set, shows how many commits are still unpushed, read from origin's copy of the branch, instead of no count.
- Edit and write cards no longer show the same diff twice.
- A web search in the tool row no longer shows its query in two pairs of quotes.
- Images attached to the message that restores a chat show on its waiting row straight away instead of after the agent echoes the message.
- The composer no longer shrinks by a line when a `!` draft switches it to the mono face.
- Opening the warm row where new work is typed, or changing its servers while its setup still ran, could start your app on a copy with no dependencies and spend its restarts. The start at the end of setup is now the only one.

## 0.13.0 (2026-10-11)

Most of this release is the phone and the machines around it: rows slide to their actions, one devices card lists every machine you have, and a folder with no git in it can become a project where it sits.

### New
- A plain folder can be opened as a project in place. Toyon makes the first commit from what is there, leaving node_modules and .DS_Store out, and the project picker offers an open row for such folders. A folder that holds other managed projects is refused.
- Pairing a phone and adding a machine are one devices card, reached from one icon labelled "Your devices". It lists this machine first with a reach dot, then every machine on your tailnet with a dot and a status word, and a connect or sign-in button where Tailscale needs one. A machine that misses one probe now reads as not answering for a while instead of vanishing.
- On the phone, a worktree row slides left through its actions: archive, land, more. The word and glyph change at each rung, the phone ticks where it can, and letting go on more opens the menu. A mouse or trackpad drag works the same way.
- A sync pressed while the agent is working is kept and runs when the turn settles, and the row says it is waiting. Archiving clears it, and a commit or land already running takes it over.
- Image and file chips show a whole percent while they upload, in the composer and on the held row. A message sent before its uploads finish waits in an outgoing box as a queued row and goes once they are in, never ahead of an earlier message to the same chat.

### Changed
- The preview's size shows at the trailing end of the route bar, a tier quieter than the path, for as long as a frame is on screen, instead of as a badge over the preview.
- A page error that throws while the agent is working is held and shown once as one row when the turn ends, so a running build stays quiet. A row lists what the page was left throwing, oldest first.
- The project picker lists the project you last sent to first, and a project keeps that place after its rows are archived or landed. Other machines' lists are ordered the same way.
- A machine that is asleep or not answering stays in the switcher under its own heading with a row to switch to it. Fly machines are no longer woken by loading the page.
- On the phone, the home screen drops the machine rows: with more than one machine, the bar names the current one next to the worktree count, and the other machines' headings in the picker end with their state. The owed button counts across machines.
- On the phone, a question card folds to one line while you read up the log, the same as the blank composer, and comes back at the end. Menus and the switcher take the window's width, and the palette stays above the keyboard.

### Fixed
- Back on the phone no longer leaves the worktree list for an empty window, and a swipe back after tapping the transcript no longer dies on the app's own history.
- The installed app's status bar on Android and the first paint on load now match the screen's ground instead of flashing another colour.
- The agent's preview tool refused a route such as `/` as a path outside the project.
- The switcher pill no longer grows when it opens, and its name no longer drops a pixel on a 2x display.

## 0.12.0 (2026-10-09)

Opening the app while Toyon is stopped now shows a page that starts it, and a machine on your tailnet knocks to be let in instead of pairing. The preview also tells the agent what went wrong on the page, and the agent can look at the page itself.

### New
- When Toyon is not running, the installed app shows an offline page with a button that starts it, instead of a browser error. The same works from the terminal with `toyon start`.
- A machine on your tailnet knocks to be let in, and add-a-machine finds the machines on the tailnet, so switching between them no longer needs a pairing step. Only a page that is a Toyon of its own, or one on this machine, may knock; a stray web page cannot.
- An error thrown by the page in the preview shows up in the chat as a row with an offer to fix it. The agent has a preview tool that renders the page out of sight, so it can see the result of its change.
- A `!` command that is still running floats at the foot of the chat log, the way an agent's background command does. Several started while the agent talks stack there in start order, each with its own stop, and settle back where they were typed when they exit.
- A landed row, an archived note, the rail card and the composer ghost all say what landed, from the commit and pull request subjects. Older chats are filled in at startup.
- The slash menu lists your own commands first, then Toyon's. Typing filters across all of them.
- Pictures added on a question card travel with the answer, in their own box under it, instead of staying in the composer.
- The preview shows its width and height in a small badge while you resize it.
- When a chat ends on the same error twice in a row, the continue offer says so and suggests waiting it out. It stays pressable; the choice is yours.

### Changed
- The composer on the desk grows with what you type, up to half the chat panel, and starts at five lines.
- The new project page ends in the same composer as a chat, so describing a project and sending it work the way a message does. The create button and the separate agent question are gone, and a refusal, such as a taken name, shows under the box.
- Clicking the usage ring opens the compact menu, the same one a right-click opened, and the pinned usage panel is gone. The hover figures gain a quiet line with the signed-in account and plan.
- An approved plan shows as a plan row from the agent and a bubble with your choice, like an answered question, instead of a dim permission row.
- The done mark after a command is only for a command you typed. The git steps a landing runs no longer carry it.
- Switching to another copy by hand hides the old app at once. The old page stays on screen only for the copy a send just opened, until the new one paints.
- `toyon pair`, the toyon.cloud launcher and `toyon --install-app` are gone. The knock flow replaces pairing, and the installed web app is the one Toyon app.

### Fixed
- Swiping back and forward with the trackpad over the preview works again. The lock that stops bounce and pull to refresh now covers the vertical axis only.
- A tool row kept its spinner and counting clock when an agent error ended the turn.
- Removing a pick chip left the preview outlining the element the chip pointed at.
- A file dropped from the index but still on disk showed twice in the changes dock.
- Enter on a whole path in the route picker went to a page beneath it. A whole path or a trailing slash now goes where you typed, and the typed row reads "as typed".
- A land press that hit a rebase conflict asked the agent to fix it but kept offering land mid-rebase.

### Not yet
- The knock flow and switching between machines have been exercised on one Mac so far. The walk across a real tailnet is still owed.

## 0.11.0 (2026-10-07)

This release reaches past one project and one machine: an agent can hand a task to another project, and the installed app can open the chats of another machine over Tailscale. The context ring also shows how much of your Claude plan is left.

### New
- An agent can hand a task to another project. When the work it needs sits outside the current folder, it asks through a card in the composer. Go starts a chat in a fresh copy of that project, which shows as a guest row in this rail, and when that copy lands, a line in this chat says so. The card says whether the new chat would start in auto mode, and a note can go along with it.
- The installed app switches between machines. Each machine your Toyon knows keeps its own connection, so the palette and the machine picker list every one of them and open its chats from the same app. Trusting a phone from another machine records the trust there, and editor links open on the machine that holds the files.
- The context ring shows your Claude plan usage as a level inside it. Hovering the ring opens a panel with a bar each for context, the 5-hour window and the week, with tokens, cost and reset times under them and the compact row at its foot. Sessions on an API key or on Codex report no plan, so their ring is unchanged.
- An entry in agents.json under a built-in agent's id, with no command, tunes that agent instead of replacing it: its environment and session options are added over Toyon's own, so a Claude Code plugin folder or extra MCP servers load for every chat. Toyon's own session rules still apply on top. The recipe is in the agents guide.
- The plan chip in the composer has a right-click menu: open the plan in your editor, reveal it in Finder, or copy its path.

### Changed
- A permission card leads with a plain sentence saying what the tool is about to do, with the command set apart below it in a band that runs edge to edge.
- Streaming a reply uses less CPU. Chunks reach the log on a tick instead of one by one, rows that did not change keep their element, and the spinner on a running tool row no longer repaints the whole page, so the fan stays quieter on long turns.
- The rail draws from the numbers it already has instead of waiting on a git read per row, so it stays fluid with many copies. The counts refresh in the background.
- A subagent row stays folded while it runs, with its shine, call count and seconds; a click still pins it open. A spawn row reads as writing until its prompt has arrived.
- Tab in an empty composer goes to the offered verb first, whatever the word is, and a second Tab moves on to the commit message when there is something to commit. Shift+Tab goes back.
- The shortcuts card lists the most reached-for chords first in each section, with jump to file at the top of Find.
- A plan sent again unchanged keeps its number instead of taking a new one. A plan edited in the pane is a new revision.
- Each preview runs in its own browser process, so an app that runs out of memory cannot take the shell down with it. Cookie logins inside the preview keep working.
- Under a remote name, a plain http request to the public address is redirected to https instead of being refused.
- Tool rows whose glyph already says what they are (asked, skill, monitor) drop the repeated name, and a skill row is titled with the skill and its arguments, such as `/code-review high`.
- On the send page, an answer shows the pick on its line and a typed note on a quieter line beneath it.

### Fixed
- Changing the mode from the chip mid-turn now reaches the running agent, which used to keep working in the old mode and write a plan file.
- A /model typed in the chat held until the next prompt, then reverted. It now stays.
- Answering a question or a permission while scrolled up brings the log back to the end, and the log no longer mistakes its own layout scrolls for yours and stops following.
- A question cut off by a steer stayed open and made every later command read as queued.
- Pressing restore twice on one archived copy made a duplicate row or deleted the first copy's folder. A second press now shows restoring and returns the same row.
- A process that caught the stop signal could outlive its copy and keep its port. Stopping now escalates within the grace period, and a restart of Toyon sweeps the strays left from before.
- The landing verdict could call a check still running when a later reply said it had finished. The last reply now has the final word.

### Not yet
- Switching machines has been exercised with two daemons on one Mac. The walk across a real tailnet is still to be done.

## 0.10.0 (2026-10-06)

Most of this release is the phone: the chat gives the log its room, a tap opens what you meant, back goes where you expect, and a picture swipes away. Around it, a failed check or command now comes with an offer to have the agent fix it, and the Mac stays awake while a phone is waiting on it.

### New
- When a check or a `!` command fails, a strip under it offers to have the agent fix it. A failed landing check goes to the agent on its own, once, without waiting for you to type. Toyon's own message is kept apart from yours, so it never shows up in recaps, commit messages or search as something you said.
- The composer has a paperclip. It opens the file dialog and turns what you pick into chips, the same as a paste or a drop. On a phone it opens the photo picker with recent screenshots first.
- An opt-in setting, "offer what is copied", reads the clipboard when the window comes to the front. A picture, or text long enough to be a chip, is offered at the top of the composer with an attach button. The same copy is never offered twice.
- A keep-awake setting, in the settings menu and on the keys card: while in use, always, or off. While in use is the default, and holds the Mac awake while an agent works, a command runs, a remote shell is open or a question is waiting, so a phone's ask card never goes dead to a sleeping Mac.
- The pair card says whether the phone is on your tailnet, by pinging it, and `toyon pair` prints the same line under its QR. Before, a phone with Tailscale switched off read as "address not found".
- A discovered copy opens its chat in the centre, like an archived one. Sending a message there takes the copy over and hands the message to its agent. The preview stays off until the agent writes a file.
- A `!` command that exits clean shows a check mark after it, so a silent success no longer looks like a row that never ran. Older transcripts gain the mark too.
- The context tooltip gives advice from half full: worth compacting between tasks, then compact before the next task from 80 percent.

### Changed
- On the phone, scrolling up the transcript folds the header to the tabs and the blank composer to one line, which gives the log about 114 pixels more on a narrow screen, and both come back at the bottom. The composer rests at three lines and grows to eight as you type. Tool rows sit at the same step as the reply text.
- On the phone, tapping a copy opens its chat. Back goes box, diff, chat, home. Archiving the open copy returns to the list, and a fresh launch starts on it. Code opens on the changes list, with no line numbers in the diff. A swipe back closes an open menu or picker instead of leaving the page.
- On the phone, Enter makes a new line and a send button sends; a hardware keyboard still sends with `cmd+Enter`. A full-size picture follows a vertical drag, flies off when thrown and bounces back when released slowly, and a tap closes it. Pinch zoom is locked on the frame except over a picture or a paste. Row menus drop the items the phone cannot use.
- The phone home list marks no row as current, idle rows read quieter so live ones stand out, and the time sits at the right edge on every row.
- Toyon restarts itself in one step after an update: the updated screen asks the daemon to restart as it appears, shows the chats it is waiting on and reloads when Toyon is back. The bar chip offers "restart Toyon" when both a reload and a restart are owed. The restart hint names the right command for an npx or a global install.
- Landing by rebase refuses a copy whose branch holds a merge commit, leaves main untouched and prefills the rebase prompt. Squash and merge still land it.
- Row highlights are one thing: the cursor moves with the pointer, so a menu, a picker or the question box never lights two rows at once.
- Compact opens its menu on a left click too, so compacting takes a deliberate second click, and the row says why it is disabled mid-turn.
- A note typed beside a pick on a question card outranks the pick. Text that doubts it, asks something or says you cannot decide gets an answer in prose and no changes.
- An archived card says "Auto archived" on its top line, with the reason and the idle time in the foot. The changes dock splits commits into "landed" and "not landed" with no per-landing headers.
- A quick land no longer flashes its run count and stop button; both appear only once the run has lasted a second and a half.
- The installed app's manifest takes the theme's colours, so the status bar and launch screen match the theme. The tab pill slides between segments.

### Fixed
- A message sent mid-turn with an attachment could stop the log from following the end, and so could answering a question after Esc. Both keep following now.
- A tool call cut off by a message sent mid-turn no longer shines on, and later edits no longer read as queued behind it.
- A warm-up and a send arriving together could start three agent sessions. They share one now.
- On the phone, the question card's typed-answer field could sit under the keyboard, tapping "new messages" dropped the keyboard, and closing a float could reopen the copy for a moment. All three are fixed.
- Time spent in the background no longer counts toward the reconnect wait, so coming back to the phone no longer finds a stale "offline" verdict.
- A `sed` chain with `grep -i` in it showed the terminal icon instead of the read icon.

The daemon needs a restart, and the updated screen now does that for you.

## 0.9.0 (2026-10-03)

The changes dock says more about what changed: tests apart from source, the tests a change touched by name, and the files each turn of the agent touched. The chat answers at the press, and every chat in a project, open or archived, is in one picker.

### New
- The changes list puts test files under their own "tests" label after the source, and a test file opens into the names of the tests the change touched. Commits in the history tab use the same order.
- The changes dock folds the files each agent turn touched under that turn, so a session reads like a run of commits. Committed changes fold as well, and the fold is remembered per project.
- `cmd+G` lists every chat in the project, open and archived, before you type, and narrows by name or branch from the first character. Tab switches to names only, which also matches an archived chat's first message. The separate archive picker is gone; archived rows keep restore and delete on their menu.
- Restoring an archived chat brings back its copy, its setup and its chat without starting the app. The preview says it is off and offers "start preview", and it starts on its own when the agent writes a file.
- A large file dropped on the chat attaches as a chip that uploads when it is attached, instead of being pasted in whole.
- Pinch zooms the whole app, from the editor and the terminal too, and a trackpad pan moves the zoomed window. The top bar keeps its normal size along the top of what is visible.
- Left and right arrows work the same in every tree: the files tab, history commits, test names, tool rows and rail headings. Right opens a row or steps onto its first child; left closes it or climbs to the parent.
- The project switcher has an "open folder" row under "+ new project".
- An empty changes tab says where the branch stands, "same as main" or "no changes of its own" when it is behind, with the age of the last commit.

### Changed
- A message appears in the log with the working spinner the moment you send it, not when the daemon answers. A send that is refused puts the text back in the composer.
- A tool call waiting behind an earlier one sits dim with "queued" after it, instead of shimmering as if it were running. The shine starts when its turn comes.
- A permission card no longer removes the tool row it was asking about. An allowed call shows its output like any other, and a denied, skipped or expired one keeps its row with one line saying which.
- A question you set aside with Esc, or one cut off by a stop, comes back from one row at the top of the composer: the word answer, pressable like land, beside the question itself. Pressing it reopens the question with your earlier picks. The orange asking row in the log is gone.
- The question box keeps its height while you move through it. Every option shows its description all the time, `n` adds a note to the highlighted option in a field inside that row, and Enter sends. A lone question shows no send button on desktop, since a pick or Enter already sends it.
- A tool row takes its icon from the command's real verb. A leading `cd`, variable assignments and `export` are skipped, a `sed` that only prints reads as a read, and a heredoc that writes a file reads as an edit.
- `opt+backspace` archives the chat on screen whenever the caret sits in an empty field, not only while its menu is open. A field with text, the editor and the terminal keep word delete.
- After you archive the row you are on, focus goes to a chat waiting on you, then to the next landed row, then to an unseen or working one, then to one with its app running.
- The rail draws the newest 25 archived rows and one row saying how many more there are, which opens the picker. A row archived automatically says why on its card, for example "auto archived: not opened in 2h".
- Landed and archived rows in the chat say how long ago it was, and Toyon's own rows in the chat are the height and face of the rows around them.
- The land line holds still while a land runs. The second line under it appears only when something blocks the land; the file count and the check result are in the land word's tooltip.
- The changes tab's tooltip carries its chord and the counts of uncommitted files and changed lines, in place of a number beside the label.
- A diff shows one slider: the editor's own scrollbar takes no width while the colour strip is showing.
- A reload no longer flashes white before the theme is applied, and in dark themes the preview frame takes the centre's ground until its page has drawn.
- A chip's preview opens on the side away from the chat dock.

### Fixed
- `toyon doctor` on a fresh install reported the agents as failed, and exited with an error, while they were still installing. That is an ok line now; only an install that failed is a fault.
- Sending a message while a question was open left the agent waiting on the question, so it never read the message. The send now closes the question as skipped, and a pending permission or plan approval is denied the same way.
- The first line of the first file opened in the editor could come up half coloured on a slow machine.
- A command row could keep its placeholder title and never show its command, and the first of two calls in one message could be dropped.
- Dragging to select text in the chat while a question is open keeps the selection.
- The log keeps following after a send; a late scroll event could stop it.
- A land's fetch no longer races a background fetch of the same project.
- A fitted diff with an edit spanning lines ran one row too tall and scrolled.
- The far left strip of an attachment chip opens it, as its tip said it would.
- Pressing a button in a picker's strip, such as names only, keeps the caret in the search field.
- Rail rows that unfold under a hovered heading show at once.

### Not yet
- During a pinch the top bar wobbles for a moment and settles when the gesture ends.

## 0.8.1 (2026-10-01)

Mostly fixes to how the agent's work reads after the adapter move in 0.8.0, and two things a sync and a landing no longer refuse.

### New
- A pasted text chip opens rendered when the paste is markdown: from a markdown file, or with two or more kinds of structure in it. A button in the card's corner shows the text as it was sent. Hovering a picked-element chip shows the source around its line.
- "copy description" on a tool row's menu copies the agent's own sentence for the call.
- The version row has a right-click menu with the release notes, the latest release and the repository, and the update chip says when you are already up to date instead of staying quiet.
- `toyon doctor` shows an agents row when an adapter failed to upgrade, which is why a newer model can be missing in Toyon while it works in the terminal.

### Changed
- A sync no longer refuses when the copy has uncommitted changes. It sets them aside, brings main in, and puts them back, and the commit box offers that instead of blocking.
- A land with uncommitted edits can carry a message typed alongside it. The daemon commits first, then lands, so nothing is lost.
- `cmd+B`, `cmd+shift+E`, `cmd+L`, `cmd+shift+K` and `cmd+J` toggle their panel: closed when it is open, open with the keyboard in it when it is shut, wherever focus is. The tab chords still switch to their own tab.
- A row with commits ahead and nothing uncommitted draws its `+N` in the dirty column, so the name gets the room.
- Pasted text chips and image chips share one frame, with the same "open full size" tip, menu and remove button.

### Fixed
- A resumed Claude Code session ran without Toyon's rules, since only a new session was given them. A resume now carries the same rules as a new session.
- With the adapter from 0.8.0, a subagent call showed as a plain "Task" row, and one launched in the background read as finished. The row is a spawn row again with its title while the brief streams, a background subagent floats and shines while it works, two of them keep their order, and the open row's edge stays whole when a child row is hovered.
- The question tool's row shows a chat icon and "writing the question" while a long question is written, instead of a bare ring with the raw tool name. Monitor, TaskOutput and Skill rows have icons too.
- Escape in the composer closes an open overlay or the folder dialog instead of stopping the turn under it.

## 0.8.0 (2026-09-30)

The agents move up: Claude Code 2.1.284 with Opus 5.5 and Sonnet 5.5, Codex 2.0.0 and OpenCode 1.18.33. Under it, an install under a running daemon no longer leaves it unreachable, and a landing no longer refuses because main has files it would not touch.

### New
- `cmd+F` in a terminal pane opens a find box for that terminal. The chord goes to whichever pane has focus: a terminal, the chat, or a document.
- A command Claude Code runs in the background shows its output in its row as it runs. The row floats at the foot of the log like a working subagent and closes when the command ends, or when the daemon restarts, instead of shining on.
- Quotes in `cmd+G` and in the chats picker match the exact phrase, in that order, while unquoted words still match in any order.
- Shift-click picks a range of files in the changes list, the way it picks rows on the rail, and a bar under the list discards them or adds them to the chat draft. A row's menu has "select" for the same without the keyboard.
- A restored copy gets its own row in the log, beside the landed, blocked and grafted ones.

### Changed
- The Claude Code adapter moves to 0.84.0, which brings Claude Code 2.1.284 with Opus 5.5 and Sonnet 5.5; the Codex adapter moves to 2.0.0 and OpenCode to 1.18.33. Both adapters changed how a question with a typed answer arrives, and the cards follow. OpenCode installs the new version the next time it is selected.
- A rebase or merge landing, and main's pull, let git try first and refuse only when git says an uncommitted file on main would be overwritten, naming those files. Before, any uncommitted file on main refused the landing. A squash landing keeps the strict check, because its recovery resets main.
- A row's hover card leads with its state and the last recap; the branch stays in the row menu for copying. Where the pull request stands follows when one is out, the foot shows the cost and the messages queued behind a turn, and context appears only once it has run past half the window. Main's card says what landed last, with its age, and whether main is level with origin, behind it, held back or could not reach it. An archived row's card shows the first message sent there.
- An open thought, a call's output, a diff or a picture sits in a recess in the log, and the command strip reads level with the row's header with a rule before its output.
- The landed, blocked, grafted, restored and archived rows share one shape that spans the log at the width of an open band, and the archived row's note is shorter.
- Stop sits in the field's corner, under any chips and the plan line stacked above it, and no longer overlaps a chip's close button. Chips in the composer read like the rest of the app's rows.

### Fixed
- Installing a new version while the daemon was running could leave it as a process nobody could reach: the daemon read the new version before npm had finished writing the binary it restarts from, closed its server, and failed to start again. It now checks that the replacement starts before giving anything up, waits until the version on disk has read the same for a minute, and exits if the restart still fails so the next `toyon` starts clean.
- The version row and the up-to-date toast name the registry npm is set up for, since a company mirror can list Toyon behind the public one. `toyon doctor` prints the same line.
- `cmd+S` in the preview or the shell no longer opens the browser's save sheet. A page that handles `cmd+S` itself still gets the key.
- A pasted text chip in the composer opens on a click before the message is sent, as it already did in the transcript.
- A long run without spaces in your own message, such as a pasted path, wraps inside the bubble instead of widening the chat log.

Stop the daemon first with `toyon stop`: a 0.7.0 daemon left running during the install can hit the bug above. If one already has, `toyon stop` and then `toyon` clears it.

## 0.7.0 (2026-09-29)

Most of this release is about files that are not in the copy and backends that are. A file dropped on the window or the Dock icon, or linked by the agent from anywhere on the machine, opens in the editor pane; the copies of one project can share the database or API that main runs instead of each starting their own. Under it, a project that lands by push or pull request now measures every copy against main on GitHub.

### New
- Drop a file on the chat to attach it, on the editor or the preview to open it, or on a folder in the files tab to write it there. A file dropped on the Dock icon opens in the editor pane too, and so does a link the agent gives to a file outside the copy: the pane shows it on its own, with save, or in the copy it belongs to. A picture opens as a picture. A link the daemon refuses is underlined in red with the reason in its tip. The Dock drop is macOS; run `toyon --install-app` once after upgrading so the app on this machine takes it.
- The copies of a project can share what main runs. Tick "shared from main" under a command on the setup pane and every copy's page reaches that one at its usual address; a copy starts its own the moment its changes touch that command's files, and says so once under the composer. The setup pane says when it sees a local database the copies would share and offers to have the agent write the recipe. Nothing is shared until you tick it. Details in [docs/settings.md](https://github.com/toyon-dev/toyon/blob/main/docs/settings.md).
- A `teardown` list in settings runs when a copy is removed or archived, with the same variables setup had, so a database or compose project made for that copy goes with it.
- A `cache` list in settings names what a copy builds, such as its node_modules. Once the project's check passes it is kept, and the next copy gets a clone of it ahead of its setup. Entries are keyed by lockfiles and tool versions, the newest three are kept, and a month unused drops one.
- A `timeouts` key in settings sets the ceilings for setup, check and commit runs, for suites that take half an hour. The commit box and the composer show the stage's elapsed time and whether it is running, queued or stopped. At most two checks run at once per project; a third waits its turn.
- The editor shows who last touched the line the caret is on, and how long ago, after the line. Resting the pointer on it shows the commit. A line not committed yet says so.
- `cmd+F` in a markdown document or in the chat searches that document alone, with the matches painted in place.
- A code block in the chat has a copy button on hover and "copy code" on its right-click menu, and long lines in a block wrap instead of scrolling sideways.
- A picture open in the editor pane opens full size on a click or from the pane header.
- `/check` with words after it hands the agent a note for the commit message, so the subject and body can say what the diff does not show.
- `cmd+G` finds a chat message when every word of the query appears in it, in any order, and hits are grouped under one head per chat.
- A diff opens fitted to the pane. A change that fits shows whole with no folds; a larger one grows context around each change until the pane is full. When it still scrolls, a strip beside the scrollbar marks every change and the part on screen.
- The daemon stops itself once no window or preview has been open and nothing has been working for half an hour, and the next `toyon` or Dock launch starts one again. One you ran yourself in a terminal, one reached over the network and one on a deployed machine never stop on their own. `TOYON_STOP_AFTER_MS` sets the delay, and `off` turns it off.

### Changed
- A project that lands by push or pull request measures every copy against main on GitHub: the counts, a sync, a new copy and a landing all read that main, so a main checkout that is dirty or on another branch hides nothing and blocks nothing. The push route commits in the copy and pushes straight to GitHub. Main here follows on its own, and the trunk's note says why when it cannot. The rail's behind count says when GitHub was last reached.
- A pull request merged on GitHub lands its copy, whatever state main here is in: the copy restarts from main and the box offers archive. A copy whose checkout you switched to another branch by hand is counted and landed as that branch.
- When the tree has changes and no commit message exists, because the agent was down when it was asked, the commit box and the composer offer check in land's place and say what is missing. Land comes back with the answer. A project whose agent has no quick model is told the message is yours to write.
- The commit, land, update, merge and sync buttons show one shining line, the verb at once and the step once it has held a moment, in place of a spinner beside a label. The ready line under the verb goes while a land runs.
- A working subagent's row floats at the foot of the log with its seconds on the call it is running, then settles into place once the turn ends. The row is no longer drawn twice, and the quiet count no longer goes stale while a subagent is busy.
- Stop on a command row, and a timeout, end the whole process group. A command whose shell exits leaving a child running stays live, marked as in the background, until the child ends.
- A backend that comes back on another port after a crash stays reachable from the page and from its siblings, and one process of a copy can be restarted on its own.
- `opt+backspace` archives the current copy, with the same confirm as the menu when it has pending work. Mark unread moves from `cmd+shift+U` to `opt+U`.
- The editor hands `opt+shift+up`, `opt+shift+down` and `cmd+U` to the shell, and `cmd+K` in the editor makes a new file.
- An answered question reads as the agent's words and your reply, not as a form. The card states what it proposes and why, the thought above it closes, its send button goes on a one-question pick since Enter sends, and the description of an option sits under that option.
- A rail tip reads state and branch on one line, then the last stop's sentence with when it was, then cost and context. Tips stay up while a reply streams, main's tip is a card like the others, and the terminal's tab tips take the same shape. The rail footer shows context before cost, and a row's counts read ahead, dirty, behind.
- When the daemon is offline, only the rows that were live show a hollow ring in the fault colour; idle and asleep rows keep their gray.
- One pill sits at the foot of the chat: up or down while you scroll that way, gone a second after, and "new messages" when a reply arrives below. A press jumps.
- Toyon Dark and Toyon Light use orange for the accent, so a selection and an error no longer share a colour. A custom theme can name its own accent, and an imported VS Code theme takes its brand colour as the accent.
- Palettes centre on the whole window rather than the space between the docks.
- `cmd+P` and the `@` menu list files in tree order after the changed ones, files before folders at each level, and show the status column only while something is modified.
- The landed, blocked, grafted, asking, queued and restoring tags carry an icon in the row's glyph column.
- A thought, a command's output and a picture share one height cap in the log, with the newest line kept in view. Elapsed times past 99 seconds read as minutes and seconds.
- With Codex, a thought with several headlines reads by its newest, with the earlier ones folded under it.
- An `@` tag links only to a file in the copy; a typo or an email stays text.
- A pane title that overflows clips instead of pushing its buttons over the dock.
- The plan path at the top of the composer is itself the button that opens it.
- The preview has a manual: [docs/preview.md](https://github.com/toyon-dev/toyon/blob/main/docs/preview.md) covers the frame's keys, the picker, the change outline, the design pane and the fix card.

### Fixed
- Pasting a path or any text that starts with `/` or `@` no longer opens the slash or mention menu.
- `cmd+1` through `cmd+9` while a question card is open switch chats without answering the card.
- A Codex question with a typed-answer option is drawn as a card instead of being declined.
- Claude Code's ToolSearch call shows as a search row with its query instead of a bare label.
- An archived chat holding only an image keeps it when you come back.
- The agent no longer offers to commit as a card.
- A picture under a tool row no longer makes its band scroll.
- The landed tag survives a reload.
- A copy no longer reads as needing a check for a moment between land and archive.
- The setup fix prompt tells the agent to copy any other ignored file the base checkout needs, not only node_modules, and not to copy a virtualenv.

If a daemon from 0.6.0 is still running it says so, and `toyon restart` starts the new one.

## 0.6.0 (2026-09-23)

Most of this release is the chat saying what is going on while the agent works: what a landing is doing step by step, what a command prints as it runs, how long the running call has been at it, and whether a silence is the model thinking or a request still waiting to be accepted. Under it, a policy file lets a company turn parts of Toyon off for a whole machine.

### New
- Pressing land shows each step as it happens, committing, checking, merging, and what a hook or a test prints streams into the chat when a step takes a while or fails. Stop cancels it. Every tab of the project shows the same landing, a message sent meanwhile waits until it ends, a command typed with a leading `!` is refused with the reason, and a second press does nothing.
- A `!` command prints into the chat as it runs instead of all at once when it finishes, and the hint under an empty `!` says the agent sees the output with your next message.
- The line under the log tells a queue from a think. Until the model accepts the request it reads "waiting for the model" with the seconds; from then it reads "thinking". The running call's row carries its own seconds, only the call actually executing counts, and a task still being named shows a spinner until its brief lands.
- A company's IT can turn parts of Toyon off for everyone on a machine with a file pushed over MDM: updates, deploy, remote access or Tailscale only, which agents exist, custom agents, the port-80 listener and the Claude plan sign-in. Absent means allowed, the stricter of two sources wins, and a file that will not read fails closed. `toyon doctor` prints the policy in effect, and the shell says which file greyed a control. The keys are in [docs/policy.md](https://github.com/toyon-dev/toyon/blob/main/docs/policy.md).
- A picture the agent reads, a screenshot for instance, shows under its row, and a press opens it full size.
- An `.html` file opened from the chat or the files tab draws as a page in the editor pane, the way a markdown file draws as a document, and redraws as the agent writes it. Its scripts stay off, so the page cannot reach the shell around it; running the page is what the preview is for.
- The files tab has "new file" on folders, on files and in the empty space under the tree. It opens the file it made.
- `cmd+shift+G` groups pull requests and branches under their own heads, and a long title no longer crushes the name beside it.
- `cmd+up` in the composer lands on the oldest sent message and `cmd+down` returns the caret to the box, from anywhere in the recall walk.
- An archived worktree's page is one list: what it left uncommitted, then each run of commits under the landing that carried it, with one cursor walking both. An uncommitted row opens the diff of that change alone.
- With Codex, a read, search or command row now reads like Claude's: the file name with its icon, repeated reads folded with a count, and the command a pipeline ran.

### Changed
- Stop sits in the composer's top right corner, where Escape already cancels, instead of on the working row. The working row is a small spinner that keeps its height, so the log no longer jumps when the agent's state changes, and it hides while a reply is streaming.
- The commit box reads as one card: the verb, a space and the subject, the subject on the same tier as the ready line under it, and no second line when it would repeat the first.
- A landing or a sync that hits a conflict no longer switches you to that worktree mid-read. The prompt goes into that worktree's draft, and its chat and its dot on the rail say where to look.
- Clicking a worktree row on the rail puts the caret in its composer, as the keyboard walk does.
- A diff only folds an unchanged stretch of ten lines or more; shorter gaps show as code.
- Selected text in the shell has its own colour instead of the system highlight, which read poorly against dim text.
- The counts on a rail row sit in a new order after the branch name.

### Fixed
- Sending a message with the log scrolled up left the reply off screen. The log jumps to the end on send.
- Dragging a selection over a reply that was still streaming collapsed it back to the row's start.
- A message sent mid-stream opened a stray second row for the rest of the reply, which broke tables and lists in it.
- A link that was still arriving jittered the lines below it as it closed.
- A name like `__init__.py` came out half bold with stray underscores.
- A second edit to the same file opened its own row instead of folding onto the first, when the first was still arriving.
- A background agent's row kept its lifted colour after it finished, and the line under the log stayed silent while it ran.
- The quiet count under the log restarted from zero when you switched worktrees and came back.
- A worktree whose naming failed stayed dim for good. It is asked for again at the end of the next turn.
- Landing a worktree a second time, after its earlier pull request had merged and GitHub deleted the branch, was refused as stale. The push goes through as a fresh branch; a branch that moved under someone else's commits is still refused.
- The pull request route rebased onto a local main that could be behind, so an already-merged commit could survive and open a duplicate pull request. It fetches first, and a merged pull request whose fast-forward failed pulls instead of landing.
- A landing check killed by a restart wrote a finished verdict with no check behind it. A failed check now leaves the verdict pending, and the daemon re-runs it when it comes back.
- Archiving a worktree could quietly fail and the row came back on the next click.
- A preview that stayed on Chrome's connection-refused page after a daemon restart reloads by itself.
- A progress bar that redraws over several lines, yarn's or pnpm's, filled the boot view with one copy per frame. It is one row that updates.
- A diff opened from the changes list showed a mangled "hidden lines" strip.
- An outline treated the document's h1 as a section, so everything under it read as indented. It is the title.

### Not yet
- The order of the counts on a rail row is still being tuned.

Toyon 0.5.x installs this release by itself, or when you run `toyon update`; a copy run through `npx` takes `npx toyon@latest`.

## 0.5.0 (2026-09-20)

The plus on the rail is now a copy of your project that is already running, so the first message lands on a live app and its agent is up before you press enter. Questions from the agent come one at a time in the composer, and the composer's empty box carries the check that turns into land.

### New
- The plus on the rail is a real row: its own copy of the project, already built and waiting, with a preview, a transcript and a box. A message sent from it stays in that row, nothing boots or reloads, and the next copy warms behind it. The first character you type starts its agent, so enter meets a process that is already up. Main itself no longer runs its own app while that copy stands in for it: one server per project.
- Opening the plus fetches origin and moves main up when it is clean and behind, so the row on screen is the latest main. A main with uncommitted files or one that has diverged stays where it is, and the line under the composer says which.
- Questions from the agent open one at a time in a box over the composer: a digit picks an option, the arrow keys move between questions, `n` adds a note and `d` skips. Each question is a tab across the top, and stop sits in the box's foot. The transcript keeps a short row while the box is open and a summary once it closes.
- The composer's empty box shows a check word for work with no verdict yet. Pressing it runs the check and the landing question by hand, and the word turns into land once they pass. The recap under it is two lines: the commit subject, and whether the work is ready, not ready, or has changed since it was written. The sentence is written with the verdict as the turn ends, not two minutes later, and a turn that only answers gets a one-line recap of its own.
- A pull request that is missing work pushed since it was opened gets an `update` beside merge and view.
- Each plan the agent proposes is its own numbered file under `.toyon/plans/`, so a rejected plan and your edits to it survive the next round. The folder goes into the archive beside the chat, and the active plan's path sits at the top of the composer with an open verb. Sending a plan back reads as handing it back, not stopping.
- A rendered markdown file gets an outline: a strip of ticks down the left of the editor, one per heading and nested by depth, with the section being read set darker. Pointing at the strip lists the titles, and a title scrolls to its heading.
- File links in the transcript open in the editor pane, at the line when one is named, and open the diff when the file differs from main. They are set in the code face. Right-click gives the editors, copy path, reveal in Finder and copy message; a web link opens in the browser or a new tab. A path outside the worktree reads as plain text.
- `cmd+L` with text selected in the preview sends it to the chat as a chip named for its source file. `cmd+left` and `cmd+right` step the preview back and forward.
- In the installed app, `cmd+W` closes the pane Escape would (terminal, editor, design) and keeps the window.
- A chat row's menu offers copy transcript path and copy session id, on archived rows too, so another agent can be pointed at a chat.
- The files tab lists gitignored files dim, and a folder ignored as a whole is one closed row. Appearance settings show the running version and whether an update is waiting.
- A commit refused by a hook, during land or from the changes panel, leaves a row on the transcript with everything git and the hook printed, so the agent can be asked to fix it. Long command output kept for the agent now keeps its end as well as its start.
- While a restart waits for chats mid-reply, the updated card lists them, one row each with the rail's dot, and offers restart now. A reload of that page picks the wait back up.
- A daemon that crashed or was killed no longer leaves its dev servers and agents running under the next one; they are reclaimed at boot.
- Tool rows say what the agent is doing before the call arrives: writing the command, choosing a file, writing the change. Edits to one file fold onto the run above, a row with nothing to show does not open, and a long thought stops at most of the chat's height and follows its own newest line. During a background fan-out the line under the log reads how many agents are working, with their calls counted beside it.
- A picture attached to the composer previews on hover and opens full size on click.

### Changed
- `opt+up`, `opt+down`, `ctrl+tab` and `cmd+shift+[` switch worktrees without showing the rail. Hold the modifier past a beat, or press again, and the rail slides in at once and leaves when the key comes up. `cmd+1` to `cmd+9` hand the caret to the composer.
- Landing no longer moves a row to the bottom of the rail; it stays where it was, in aqua, with archive on it. The message reads what the press did: committed and merged into main, and pushed on the push route.
- The behind-main line under the composer is gone; the count is in land's tooltip. The row's tooltip on the rail leads with title and branch, then its state and a recap line for a row you have not looked at, with cost and context at the edge.
- Menus are shorter and grouped. The worktree row offers open terminal and reveal in Finder; Zed, VS Code and Cursor stay on files, tool rows and panes. File rows group open and add to chat, then Finder and the copy items, then the rename and delete asks.
- An archived worktree is one line on the rail: its name, how many files it carried, and how long ago.
- Renaming a worktree keeps the title you typed even when git needs a different spelling for the branch.
- Toyon's own rows (a `!` command, the check, a refused commit) print the command alone. A network ask reads as the host under the globe, and repeated asks for one host fold into one row with a count.
- The effort chip marks the default row unless you chose a level, and the default row says what the default is.
- Select-all inside the transcript, or inside a rendered document, selects that alone rather than the whole page.
- The boot line says why a copy went to sleep: the clock, memory, or a port lease. Memory pressure is read from sustained paging, not one burst.
- The build after a land waits until every preview a restart brought back is up, so it does not fight them for the machine.

### Fixed
- A `git pull` typed in a terminal could fail with "Unable to create index.lock" while Toyon read main's status. Toyon's reads no longer take that lock.
- When main's changes could not be counted, a new worktree came up empty and the first message was dropped. The message is sent regardless, and a main that git no longer reads as a checkout is refused up front with the command that puts it back.
- A chat waking from sleep replayed its transcript and could post a stray reply as a new message. It resumes the session instead.
- A preview page that focuses a field on load, including after a daemon restart, no longer steals the keyboard from the terminal.
- A reopened terminal fed vim stray keys from its own scrollback, so Escape, `:wq` and `i` appeared to do nothing.
- One paste of one picture attached it two or three times in Safari and from Finder.
- `opt+up` walked the composer's sent-message recall before switching worktrees, leaving the wrong draft behind.
- A tool call cut off by a stop or a restart showed as running forever, and an interrupted call kept its shine through the next turn. Both close now, and a turn the agent starts on its own is shown as working.
- The first open of an archived chat loaded nothing until the page was left and reopened.
- The working row slid under the composer while a streamed message settled, and stayed there through the next call.
- Picture chips shrank the composer's text box to two lines.
- A file the agent read is highlighted for its language, and a table the agent writes with an empty header row no longer shows a blank band above it.
- A row's tooltip and its phone status line said "Running" over a row that was landing, and the working label doubled the ghost text under the log.

### Not yet
- A picture chip in the composer has no right-click menu yet.
- With Codex, the row for a read, search or list action names the action but not the command it ran.
- Under memory pressure, which copies and agents go to sleep first is still being tuned.

Toyon 0.4.x installs this release by itself, or when you run `toyon update`; a copy run through `npx` takes `npx toyon@latest`.

## 0.4.1 (2026-09-18)

Mostly fixes: a project whose branch never committed a `.gitignore` no longer fills its worktrees with untracked files, and a phone stays in Toyon when it wakes or goes back.

### New
- A plan the agent proposes is written to `.toyon/plan.md` and opens in the editor pane, rendered, while the card waits for your answer. The file is kept out of git. If you edit the plan before approving it, the agent is sent to your version rather than building the one it proposed.

### Changed
- A line that only gained or lost a few characters is drawn once in the diff, with the added text highlighted and the removed text struck through and dimmed in place. It used to be drawn twice, old above new.
- On a phone, the worktree tabs read chat, preview and code. Menus drop their key hints and get a close button, and a picker's field is as tall as the bar it opens from.
- Main's row on the rail reads "new worktree", the word used everywhere else.
- An image or a paste in the chat opens over the window and closes with `Escape`, instead of leaving the page for the bare file.

### Fixed
- In a project whose branch has no committed `.gitignore`, a new worktree listed every ignored file, `node_modules` first, as your own changes, and could not land or sync until something was committed. The ignore rules now apply without adding a file to the worktree, and a very long list of new files no longer slows every preview and chat while it is counted.
- Removing a large worktree no longer shows every one of its files as deleted while the removal runs.
- When a failed carry of your changes into a new worktree is undone, only the files it brought are removed. It used to wipe everything untracked, including the worktree's installed dependencies.
- The back button or swipe on a phone moves back through Toyon's own screens instead of leaving Toyon for a blank page.
- A phone taken out of a pocket no longer flashes "the daemon is not running" for a second while it reconnects.

Toyon 0.4.0 installs this release by itself, or when you run `toyon update`; a copy run through `npx` takes `npx toyon@latest`.

## 0.4.0 (2026-09-17)

Most of this release is about two things: answering your chats from a phone, and reading a project without leaving Toyon. A remote Toyon now pairs with a phone by a scanned code and draws one screen at a time there, and the files tab and the editor pane show more of what a project holds.

### New
- A phone gets its own layout. The rail is a list of your worktrees, and a worktree opens on its chat, its running app or its changes, one at a time, switched from the top bar. From there you can see what is waiting on you, answer, read, steer, stop, and start a new worktree from main. A row opens on its app when nothing is asked of you, and on its chat when it waits on an answer, finished unread or broke. Taps leave nothing lit behind them.
- A Toyon opened through a public name pairs with a phone by a code. The top bar's "open on phone" shows a QR code that works once, for two minutes, and never carries your token; the phone signs in with it and then opens toyon.cloud with the machine added. `toyon pair` prints a code in the terminal. Once a phone has paired, the words give way to a phone icon beside the other tools.
- The editor pane shows images, and opens a markdown file rendered, with the file and its diff one button away. A changed markdown file clicked in the changes tab still opens on its diff. Relative links open that file in the pane, and relative images load from the worktree.
- `.toyon/settings.json` and `toyon.json` accept comments and trailing commas. A save from the setup pane changes only the values you edited, so your comments stay, and a broken file names the line and column that broke it.
- When the rail is kept open, you can drag its edge to set its width, and it opens to that width when it peeks.

### Changed
- The files tab comes first in the changes panel, and a project opened for the first time shows it. Moving through the tree with the arrows opens each file as you land on it, `Enter` moves the keyboard into the file, and each folder's depth is drawn as a line down the tree. The panel remembers which tab it showed across a reload.
- `opt+left` and `opt+right` step through the files, changes and history tabs and move the keyboard there. Plain `left` and `right` no longer switch tabs; they open and close what is under the cursor. `cmd+B` opens the panel on changes, the way `cmd+shift+E` opens it on files, and closes it only from the changes list.
- Code in the editor pane is coloured with the same grammars VS Code uses, so calls, JSX and attributes read as what they are. The syntax colours are calmer: tags take the function colour in every theme, and Toyon Dark and Light soften their keywords, strings and attributes. Code in the chat follows.
- Main's row on the rail reads "new workstream" with a plus, which is what pressing it does. The branch name moved into its tip.
- New worktrees get names of one or two words, short enough to fit the rail. A name that reads as an error message is refused and the fallback is used.
- The agent is told on every message that Toyon is already running your app and at which address. Agents used to start a second dev server of their own, and the turn never ended.
- Headings in the chat are set at the size of the message around them, and tables in the chat and in a rendered file draw one rule between cells.

### Fixed
- Toyon starts when bun's install script was skipped, as pnpm does and newer npm warns it will. Toyon used to stop on a stub even with a working bun installed; it now checks each bun it finds by asking its version, including the ones asdf and mise put on your path.
- On a machine whose previews each use a port of their own (the Tailscale route, and a deployed machine by default), a sleeping worktree gives its port back. Opening a ninth worktree used to leave its preview loading; now the one you looked at longest ago stops and hands over its port, while one you are viewing or one an agent is working in keeps its own.
- When a worktree's commits and changes cannot be kept, archiving leaves it in place and says why. It used to be archived anyway, and that work was lost.
- An `afterLand` command that fails now says so under main's composer in every project, and a land that arrives while those commands are running gets its own run afterwards.
- The editor pane no longer colours brackets gold, orchid and blue, no longer shows a file as plain text for a moment before colouring it, and no longer flickers a loading line on every open.
- Quiet text no longer fades into a highlighted row: a menu item under the keyboard, a message you walked back to, a tool row under the cursor and a hovered tab keep their text readable.

### Not yet
- A phone can answer and steer, but setting up, importing or making a project still happens at the machine Toyon runs on.

Toyon 0.3.0 installs this release by itself, or when you run `toyon update`; a copy run through `npx` takes `npx toyon@latest`. Each project's docks and panes open in their default layout once, since the layout is saved in a new shape.

## 0.3.0 (2026-09-16)

Most of this release is about Toyon looking after itself. It installs new versions the way a site deploys them, archives the worktrees that finished with nothing left to keep, and adds a files tab so you can find a file without asking for it.

### New
- Toyon keeps itself current. It asks your own npm registry for a newer version at start and every six hours, installs it once no agent has been working for two minutes, and reloads open tabs onto the new one. `toyon update` does it when you ask. A copy run through `npx` is shown the command instead, since `npx` never replaces what it cached, and `TOYON_UPDATES=off` turns the whole thing off for a machine. The top bar only speaks when you have to know: an install that failed, or a restart waiting on a reply.
- `cmd+shift+E` opens a files tab in the changes panel, listing every file in the worktree. Hovering a file outlines what it draws in the preview. A row opens it in the editor, or drags onto the chat, and its menu adds it to the chat, copies where it is, or opens it in Zed, VS Code or Cursor. The tab reads: renaming or moving a file leaves a sentence in the composer for the agent, because a rename breaks imports and a moved page changes its address.
- A worktree that finished with nothing left to keep archives itself. Its last turn has to be done and read, nothing uncommitted and nothing ahead of main, no tab showing it, no draft in its box, and five newer rows above it on the rail. It waits two hours after you last opened it. `TOYON_ARCHIVE_AFTER_MS` changes that window, and `off` turns it off. When one of a group of variants lands, the attempts it beat are archived too, and their commits are kept so you can take a piece of one later.
- An archived worktree shows what it carried: the work it never committed, the commits it never landed, and a history grouped by each landing. Files open read-only, and nothing on the page can commit or discard.
- What you type in a chat box is kept by Toyon rather than by the browser, so it is there in another tab, on your phone, and after the worktree is archived.

### Changed
- Removing a worktree is called archiving, in the box, the row menu, the slash command and the confirms. It was already what happened; now it says so.
- The close button on the terminal, editor or design pane names that pane's own key, since that key also reopens it. `Escape` still closes the pane you last clicked into.
- `toyon` and `toyon version` say when the daemon that is running is older than the one installed, and point at `toyon restart`.

### Fixed
- A worktree stops running for memory only when less than 15% of it is free, or when macOS reports critical pressure. macOS starts reporting pressure with a third of memory still free, which put worktrees to sleep every few seconds and woke them again the moment you looked at one. This closes the "Not yet" from 0.2.0.
- `cmd+R` reloads the page when there is no preview to reload, during setup, with the app stopped, or on a project whose chat takes the middle.
- Screen readers now say which row the cursor is on in the changes list, the history and the files tab.

### Not yet
- Nothing marks a worktree as one to keep. If the sweep archives a row you wanted on the rail, one press brings it back; how often that happens is being watched before a keep is added.
- Updates go through the registry npm is set up for. If that registry has no `toyon`, Toyon says it cannot check, and `toyon doctor` names the registry.

Toyon 0.2.0 cannot update itself, so install this one the way you installed that one: `npm i -g toyon@latest` and then `toyon restart`, or `toyon stop` and then `npx toyon@latest`. From here on Toyon does it for you.

## 0.2.0 (2026-09-15)

Most of this release is about the worktrees you are not looking at. They stop running when nobody needs them, their chats can be searched, and an archived one reads as a chat you can pick back up. Main becomes the place new work starts.

### New
- A worktree you are not looking at stops running its app after two hours, or after five minutes on a deployed machine. It starts again when you open it or someone visits its preview, and its chat and agent keep going throughout. `TOYON_PROC_SLEEP_MS` changes the delay, and `off` turns it off.
- When your machine runs low on memory, the worktree that has gone unused the longest stops running first.
- `cmd+G` searches what was said in every chat in the project, including archived worktrees. It looks at your messages and the agent's replies, not at tool output, and picking a result opens the chat at that message.
- An archived worktree opens as its chat, showing what it spent. Sending a message brings the worktree back and hands the message to its agent.
- When the agent starts a subagent, the subagent's work folds under one row, which stays open while it runs.
- `/plan`, `/ask`, `/auto`, `/land` and `/close` work in the composer, whichever agent you use.
- Setting up a new project asks which agent to use before you describe what to build.
- A project can keep `toyon.json` to itself or commit it with the repo, and switching between the two moves the file for you.
- A project can list `afterLand` commands, which run in the project folder each time main moves. `toyon restart` restarts Toyon, unless a turn is running.
- You can send a paste, an image or a picked element without typing anything.
- Every file's menu and every worktree's menu can copy its path.
- A worktree whose last turn failed shows a red dot until you start another.

### Changed
- Main is where new work starts. It has no chat of its own, and whatever you type in its box starts a new worktree. Uncommitted files on main stay behind unless you tick the box to bring them along. Starting a worktree from another worktree is gone, and a `!` command typed on main runs in its terminal.
- The chat now sits on the left, with the changes panel on the right. The "chat side" setting moves it back.
- The changes panel starts closed and opens on its own the first time there is a change to show.
- Toasts are gone. When something is refused or fails, it is said on the chat it is about, or under the box you typed in. A landed worktree says so on its chat.
- Worktrees land by rebase unless you choose otherwise, so main's history stays in one line. The setup pane explains each land option more plainly.
- `cmd+R` reloads only the preview, and `cmd+shift+R` still reloads everything. The page list has moved from `cmd+G` to `cmd+U`, and `F1` opens the palette. Toyon no longer uses `cmd+shift+E` or `cmd+shift+L`.
- Reloading or closing the tab no longer asks first. What you were typing in the composer, and edits the editor had not saved yet, are still there when you come back.
- The commit box shows how far the worktree is behind main on a line of its own, with sync beside it, so land is the one button that stands out.
- A file that is new to the worktree opens as the file itself, rather than as a comparison where every line is added.
- `Escape` closes the pane you last clicked into, rather than always the editor first.
- Moving between worktrees with `opt+up`, `opt+down` or `ctrl+tab` briefly opens the collapsed rail so you can see where you landed, and leaves the caret in the chat's box unless you were in the terminal or the editor. The `opt+shift` jump does the same, and now visits finished turns you have not read before worktrees that are still working.
- A worktree that is working shows a pulsing green dot, and a running step in the chat no longer has a yellow dot after it.
- Hovering an image in the chat shows it larger, beside the chat rather than over the messages.
- The widths you dragged the chat and changes panels to are forgotten once, after upgrading.

### Fixed
- In zen, the terminal, editor and design panes are hidden too, and come back as they were.
- Starting a chat or switching worktrees no longer sends your typing into the terminal.
- A question from the agent in a long chat keeps its send and skip buttons in view.
- A long chat scrolls all the way back to its first message.
- A right-click menu closes when you click anywhere else.
- A running step's text stays readable while you hover it.
- In the installed app, the side panels fit the window instead of pushing the rail off screen.
- When a change is shown inline, the removed lines no longer slide down over the rest of the file.
- The rail's marker and the address bar move with the panels instead of catching up afterwards.
- Claude models used through Bedrock or Vertex show their name and version, such as "Opus 4.6", rather than a cut-off identifier.
- Reaching a usage limit shows the message once, not a second time as an error.

### Not yet
- On macOS, low memory stops a worktree only when the system itself reports pressure. Running short before that is only logged for now, until there is enough data to choose the right point.

If Toyon is already running, run `toyon stop` first, then `npx toyon@latest`.

## 0.1.0 (2026-09-14)

The first release on npm.
