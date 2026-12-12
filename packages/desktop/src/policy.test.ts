import { describe, expect, test } from "bun:test";
import { allowsPermission, asker, onNavigate, onOpen } from "./policy.ts";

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

  test("nobody gets the camera, and no other page gets anything", () => {
    expect(allowsPermission("media", "shell")).toBe(false);
    expect(allowsPermission("fullscreen", "external")).toBe(false);
    expect(allowsPermission("notifications", "other")).toBe(false);
  });
});

describe("asker", () => {
  test("the top of the window is the shell, and no other page there is anybody", () => {
    expect(asker("shell", true)).toBe("shell");
    expect(asker("external", true)).toBe("other");
    expect(asker("preview", true)).toBe("other");
  });

  test("a frame is a preview wherever it is served from, another machine's included", () => {
    expect(asker("preview", false)).toBe("preview");
    expect(asker("external", false)).toBe("preview");
    expect(asker("shell", false)).toBe("preview");
  });
});

describe("where a page goes", () => {
  test("the window stays on the shell and sends the rest to the browser", () => {
    expect(onNavigate("shell")).toBe("stay");
    expect(onNavigate("external")).toBe("browser");
    expect(onNavigate("preview")).toBe("browser");
    expect(onNavigate("other")).toBe("drop");
  });

  test("a new window is the browser's, and a scheme that is not a page is dropped", () => {
    expect(onOpen("https://example.com", "external")).toBe("browser");
    expect(onOpen("http://w3.toyon.localhost:10001/", "preview")).toBe("browser");
    expect(onOpen("mailto:someone@example.com", "other")).toBe("browser");
    expect(onOpen("file:///etc/passwd", "other")).toBe("drop");
  });
});
