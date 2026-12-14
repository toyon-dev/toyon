import { describe, expect, test } from "bun:test";
import { allowsPermission, asker, onNavigate, onOpen, onPageNavigate } from "./policy.ts";

describe("allowsPermission", () => {
  test("the shell reads and writes the clipboard, notifies and saves dropped files", () => {
    for (const p of ["clipboard-read", "clipboard-sanitized-write", "notifications", "fullscreen", "fileSystem"]) {
      expect(allowsPermission(p, "shell")).toBe(true);
    }
  });

  test("a preview gets what the frame hands it in a browser, and never the camera or a device", () => {
    expect(allowsPermission("clipboard-sanitized-write", "preview")).toBe(true);
    expect(allowsPermission("fullscreen", "preview")).toBe(true);
    for (const p of ["media", "geolocation", "clipboard-read", "midi", "hid", "usb", "serial", "display-capture"]) {
      expect(allowsPermission(p, "preview")).toBe(false);
    }
  });

  test("an outside page in a window gets what a tab gives unasked, and never this machine's network", () => {
    expect(allowsPermission("clipboard-sanitized-write", "external")).toBe(true);
    expect(allowsPermission("fullscreen", "external")).toBe(true);
    for (const p of ["local-network-access", "loopback-network", "clipboard-read", "notifications", "media"]) {
      expect(allowsPermission(p, "external")).toBe(false);
    }
  });

  test("nobody gets the camera, and no other page gets anything", () => {
    expect(allowsPermission("media", "shell")).toBe(false);
    expect(allowsPermission("notifications", "other")).toBe(false);
    expect(allowsPermission("fullscreen", "other")).toBe(false);
  });
});

describe("asker", () => {
  test("the top of the window is the shell, and no other page there is anybody", () => {
    expect(asker("shell", true, true)).toBe("shell");
    expect(asker("external", true, true)).toBe("other");
    expect(asker("preview", true, true)).toBe("other");
  });

  test("a frame is a preview wherever it is served from, another machine's included", () => {
    expect(asker("preview", false, true)).toBe("preview");
    expect(asker("external", false, true)).toBe("preview");
    expect(asker("shell", false, true)).toBe("preview");
  });

  test("a window that shows a page has no shell: a page from this machine is a preview, any other is outside", () => {
    expect(asker("preview", true, false)).toBe("preview");
    expect(asker("preview", false, false)).toBe("preview");
    expect(asker("external", true, false)).toBe("external");
    expect(asker("external", false, false)).toBe("external");
    expect(asker("shell", true, false)).toBe("external");
    expect(asker("other", true, false)).toBe("external");
  });
});

describe("where a page goes", () => {
  test("the window stays on the shell and sends the rest to the browser", () => {
    expect(onNavigate("shell")).toBe("stay");
    expect(onNavigate("external")).toBe("browser");
    expect(onNavigate("preview")).toBe("browser");
    expect(onNavigate("other")).toBe("drop");
  });

  test("a link in a new tab is the browser's, and a scheme that is not a page is dropped", () => {
    expect(onOpen("https://example.com", "external", "foreground-tab")).toBe("browser");
    expect(onOpen("http://w3.toyon.localhost:10001/", "preview", "foreground-tab")).toBe("browser");
    expect(onOpen("https://example.com", "external", "background-tab")).toBe("browser");
    expect(onOpen("mailto:someone@example.com", "other", "foreground-tab")).toBe("browser");
    expect(onOpen("file:///etc/passwd", "other", "foreground-tab")).toBe("drop");
  });

  test("a popup is a window of the app's, one that starts empty included", () => {
    expect(onOpen("https://accounts.example.com/authorize", "external", "new-window")).toBe("window");
    expect(onOpen("http://w3.toyon.localhost:10001/callback", "preview", "new-window")).toBe("window");
    expect(onOpen("about:blank", "other", "new-window")).toBe("window");
  });

  test("no popup is the shell, a file or a mail link", () => {
    expect(onOpen("http://toyon.localhost:4141/", "shell", "new-window")).toBe("browser");
    expect(onOpen("file:///etc/passwd", "other", "new-window")).toBe("drop");
    expect(onOpen("mailto:someone@example.com", "other", "new-window")).toBe("browser");
    expect(onOpen("about:blank", "other", "foreground-tab")).toBe("drop");
  });

  test("a page's window goes wherever a sign-in sends it, and never to the shell", () => {
    expect(onPageNavigate("external")).toBe("stay");
    expect(onPageNavigate("preview")).toBe("stay");
    expect(onPageNavigate("other")).toBe("stay");
    expect(onPageNavigate("shell")).toBe("drop");
  });
});
