# Preview

The preview is a browser frame showing your copy's dev server. How to use it is in [using.md](using.md); its shortcuts are listed under <kbd>⌘,</kbd>.

To show a game or an emulator in it, see [adapters.md](adapters.md).

## What the agent is told

With every message, Toyon tells the agent:

- the route you are on and the page title,
- the errors the page has thrown since it last loaded, up to five, oldest first,
- the preview's address, so the agent checks its work there instead of starting another server,
- any `!` commands you ran since your last message, without their output.

Toyon reads the page when you press send. A reload clears the errors. The errors sent with a message are not saved to the transcript, because a half-written edit throws errors while the dev server reloads it.

The agent is also told the errors when it uses a preview tool. A picture comes with the errors the page in it has thrown since it last loaded. A press comes with the errors the agent's page threw after the press. They are in the tool's answer, in the call's row in the chat. The errors of the agent's page are not sent with your messages.

A message that is only a slash command is sent without any of this, so the command still runs.

## What the agent can do

The agent has three tools for the preview. It works on [a page of its own](agents.md#the-agents-page) that you do not see. Your preview is not moved, resized or pressed.

- [`screenshot`](agents.md#screenshot) takes a picture of the agent's page, or of your preview.
- [`press`](agents.md#press) clicks, types, presses a key, scrolls or drags on the agent's page.
- [`show`](agents.md#show) puts a button in the chat that opens a page in your preview.

The first two run in the Mac app or your browser. The chat shows each call as a row, with the picture under it. The limits are in [trust.md](trust.md#the-agents-page).

## How the picker finds the line

The chip is named for the element's component, `<PriceBadge />`, or its tag if it has no component. The agent gets the component, the file and line, the element's text and its HTML.

- **React in development.** The picker reads the source location React records for each element. React 19 is supported.
- **Anything else:** a server-rendered template, a production build, plain HTML. Toyon searches the source for the element's id, classes, text and attributes such as a placeholder. One clear match opens at once; otherwise you pick from a short list.

For a shared control, such as a `<button>` inside your own `Button` component, the chip links two lines: the one that uses the component, usually the one to change, and the one that defines it. The agent is told which is which.

The picker draws an outline and never changes the page.

A pick also attaches a picture of the preview with an outline around the element. The picture and the element are one chip. The picture has no outline when the element cannot be told from others like it, as in a long list. If the page cannot draw its picture, the chip is the element alone and the reason is under the chat box.

## Marking the page

Hold <kbd>⌥</kbd> over the preview. Click an element, or drag a box around an area.

Your message gets:

- after a click, a picture of the whole preview with a ring where you clicked, and a chip for the element,
- after a drag, a picture of the area inside the box, and a chip for each element that is whole inside it, four at most. If no element is whole inside the box, the chip is the element under its middle.

After a click, the picture and its element are one chip, as with the picker. After a drag around several elements, the picture and each element are chips of their own. The agent is told which elements a picture was taken with, and that the ring or outline is Toyon's and not on the page.

The mark button in the chat box works without the key. Press it, then click or drag once. <kbd>Esc</kbd> cancels.

On a phone, a round button lies over the preview. Tap it to attach a picture of the screen. Toyon then opens the chat. Drag the button to move it; it stays against the left or right edge.

To mark an element or a box on a phone, open the menu and choose "attach a picture of the page", then tap or drag. To cancel, switch to another tab.

- Another key pressed while <kbd>⌥</kbd> is down cancels the mark, so <kbd>⌥↑</kbd> and the other shortcuts work as before.
- With the preview in the full window, <kbd>⌥</kbd> is left to your app.

### At three widths

Choose "attach pictures at phone, tablet and desk widths" in the command palette, or in the menu on a phone. Toyon sets the preview 390, 768 and 1280 pixels wide in turn, takes a picture at each, and puts the preview back. The three pictures are attached to your message.

- The page is the same page at each width. It is not loaded again, so what you typed and where you scrolled stay.
- The page gets a resize for each width. Each picture is taken when the page has not changed for half a second.
- It works from a phone: the desk picture is the page laid out 1280 wide.

### What the picture leaves out

The page draws the picture from its own markup. The browser is not asked for permission. Some things do not come out as they are on screen:

- A frame from another site is left out. Toyon says so under the chat box.
- A WebGL canvas is in the picture if the page redraws it at least ten times a second, as a game does. If the page redraws it only when something changes, as a map does, it is blank.
- Checkboxes and other native controls lose the system accent colour.
- An image from another site is fetched by Toyon for the picture. If it cannot be fetched, it is left out and Toyon says so.
- A page whose Content-Security-Policy keeps images to named origins cannot draw its picture. The element chips are still attached.

## Permissions

The preview is a frame inside Toyon. A browser lets a frame use a feature only if the page around it allows that feature.

Allowed in the preview:

- Fullscreen, gamepads, the keyboard layout, the screen wake lock, the motion sensors and WebXR.
- Writing to the clipboard.
- Protected video (Encrypted Media Extensions).
- The share sheet, screen capture, passkeys and the Payment Request sheet. You confirm each use in the browser's dialog. The Mac app has no such dialog, so these four are not allowed there.

Not allowed in the preview:

- The camera, the microphone and your location.
- Reading the clipboard.
- MIDI, USB, serial, HID and Bluetooth devices.
- The list of installed fonts, window placement across screens and idle detection.

A browser saves your answer for these under Toyon's address. One "allow" would then apply to the preview of every project, and to every script those pages load.

To use one of them, open the page in its own tab. Right-click the back, forward or reload button in the top bar and choose "open in a new tab". In the Mac app the item is "open in the browser". On a phone, press the button beside the preview tab. The browser then asks about that page only.

Sound plays after you click in the preview, as in a tab.

## Sign in

The Mac app keeps its own cookies. A site you are signed in to in your browser is signed out in the app.

- A popup the page opens is a window of the app. A sign-in there applies to the preview.
- A sign-in page usually cannot be shown in a frame. When the preview goes to one, Toyon shows its address in place of the page. Press "open in a window" and sign in. The preview reloads when you close the window.
- Okta FastPass works in a window when the sign-in page is on `*.okta.com`, `*.oktapreview.com` or `*.okta-emea.com`. That page may open Okta Verify. FastPass does not work on a sign-in page at your company's own address.
- A link that opens a new tab opens in your browser.

In a browser tab, the preview uses that browser's cookies.

## When the preview is hidden

A page in the preview cannot tell when Toyon hides it. The browser reports the page as visible for as long as the tab is. A page that keeps working without drawing, such as one that streams a game or polls a server, can ask Toyon:

```js
let shown = true;
if (parent !== window) {
  addEventListener("message", (e) => {
    const d = e.data;
    if (e.source === parent && d?.__toyon && d.type === "visible" && typeof d.on === "boolean") {
      shown = d.on;
    }
  });
  parent.postMessage({ __toyon: true, type: "visible" }, "*");
}
```

- Toyon answers, then sends the message again each time the answer changes.
- The preview is hidden while another chat is open, while a setup view or a file at full height is shown in its place, and on a phone while another screen is open.
- A hidden tab or a minimised window is the browser's to report. Pause when `document.hidden` is true or `shown` is false.
- While the preview is hidden, every element of the page measures 0 by 0.
- Toyon takes a picture of a hidden page for the agent's [`screenshot`](agents.md#screenshot) and [`press`](agents.md#press). It sends `on: true` once the page has its size, and `on: false` after the picture.
- The picture is taken when the page has not changed for half a second. Draw a frame in that time.
- A page that does not ask needs no change.
- In a tab of its own the page gets no answer, and `shown` stays true.

## When the page is empty

If the server crashed or never answered, a card replaces the page with the reason and the last lines of its output.

- **"ask the agent to fix it"** sends the agent the command, its port, how it failed, the end of the log, and the [rules a command must follow](settings.md#command-requirements). It is offered while the agent is idle. When the turn ends, Toyon restarts the server and checks again.
- **"edit setup"** opens the command so you can change it yourself.

## Limits

- No network panel. Use your browser's devtools on the frame.
- No `SharedArrayBuffer`. A page that needs it, such as a WebAssembly build with threads, runs in its own tab.
- No shared logins. Each copy has its own cookies, so a new chat's app starts signed out, and an OAuth provider cannot redirect into a preview. See [backends.md](backends.md#a-database-per-copy).
