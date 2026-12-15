import { describe, expect, test } from "bun:test";
import { allowsPermission, asker, isSignInPage, onNavigate, onOpen, onPageNavigate, opensSignInApp } from "./policy.ts";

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

  test("an Okta sign-in page in a window reaches Okta Verify: this machine, and the app by its own link", () => {
    const page = "https://acme.okta.com/";
    for (const p of ["local-network-access", "loopback-network", "local-network"]) {
      expect(allowsPermission(p, "external", { page })).toBe(true);
    }
    const opens = "com-okta-authenticator://authenticate";
    expect(allowsPermission("openExternal", "external", { page, opens })).toBe(true);
    // the page's address in full, as a request carries it
    expect(allowsPermission("openExternal", "external", { page: `${page}oauth2/v1/authorize?x=1`, opens })).toBe(true);
  });

  test("a sign-in page gets no other app, and nothing else an outside page does not", () => {
    const page = "https://acme.okta.com/";
    expect(allowsPermission("openExternal", "external", { page })).toBe(false);
    for (const opens of ["zoommtg://join", "file:///etc/passwd", "mailto:someone@example.com", "not an address"]) {
      expect(allowsPermission("openExternal", "external", { page, opens })).toBe(false);
    }
    for (const p of ["clipboard-read", "notifications", "media", "geolocation", "hid"]) {
      expect(allowsPermission(p, "external", { page })).toBe(false);
    }
  });

  test("no other outside page reaches this machine or opens Okta Verify", () => {
    const opens = "com-okta-authenticator://authenticate";
    for (const page of [
      "https://example.com/",
      "https://okta.com.example.com/",
      "https://acme.okta.com.evil.example/",
    ]) {
      expect(allowsPermission("loopback-network", "external", { page })).toBe(false);
      expect(allowsPermission("openExternal", "external", { page, opens })).toBe(false);
    }
  });

  test("a preview and the shell open no app, whatever address they are served from", () => {
    const ask = { page: "https://acme.okta.com/", opens: "com-okta-authenticator://authenticate" };
    expect(allowsPermission("openExternal", "preview", ask)).toBe(false);
    expect(allowsPermission("openExternal", "shell", ask)).toBe(false);
    expect(allowsPermission("openExternal", "other", ask)).toBe(false);
  });

  test("nobody gets the camera, and no other page gets anything", () => {
    expect(allowsPermission("media", "shell")).toBe(false);
    expect(allowsPermission("notifications", "other")).toBe(false);
    expect(allowsPermission("fullscreen", "other")).toBe(false);
  });
});

describe("a sign-in page", () => {
  test("is a page on one of Okta's own hosts, over https", () => {
    for (const url of [
      "https://acme.okta.com",
      "https://acme.okta.com/login/login.htm?fromURI=%2F",
      "https://dev-123456.oktapreview.com/",
      "https://acme.okta-emea.com/",
      "https://ACME.okta.com/",
    ]) {
      expect(isSignInPage(url)).toBe(true);
    }
  });

  test("is no other host, no name under one, and nothing over http", () => {
    for (const url of [
      "http://acme.okta.com/",
      "https://okta.com/",
      "https://a.b.okta.com/",
      "https://acme.okta.com.example.com/",
      "https://example.com/acme.okta.com",
      "https://acme-okta.com/",
      "https://acme.okta.com@example.com/",
      "https://acme.okta.co/",
      "about:blank",
      "",
    ]) {
      expect(isSignInPage(url)).toBe(false);
    }
  });

  test("opens Okta Verify by its link, and no other app", () => {
    expect(opensSignInApp("com-okta-authenticator:/deviceChallenge?challengeRequest=abc")).toBe(true);
    expect(opensSignInApp("com-okta-authenticator://authenticate")).toBe(true);
    for (const url of ["https://com-okta-authenticator/", "okta-verify://x", "mailto:a@example.com", ""]) {
      expect(opensSignInApp(url)).toBe(false);
    }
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
    expect(onOpen("https://example.com", "external", "foreground-tab", "http://toyon.localhost:4141/")).toBe("browser");
    expect(
      onOpen("http://w3.toyon.localhost:10001/", "preview", "foreground-tab", "http://toyon.localhost:4141/"),
    ).toBe("browser");
    expect(onOpen("https://example.com", "external", "background-tab", "http://toyon.localhost:4141/")).toBe("browser");
    expect(onOpen("mailto:someone@example.com", "other", "foreground-tab", "http://toyon.localhost:4141/")).toBe(
      "browser",
    );
    expect(onOpen("file:///etc/passwd", "other", "foreground-tab", "http://toyon.localhost:4141/")).toBe("drop");
  });

  test("a popup is a window of the app's, one that starts empty included", () => {
    expect(
      onOpen("https://accounts.example.com/authorize", "external", "new-window", "http://toyon.localhost:4141/"),
    ).toBe("window");
    expect(
      onOpen("http://w3.toyon.localhost:10001/callback", "preview", "new-window", "http://toyon.localhost:4141/"),
    ).toBe("window");
    expect(onOpen("about:blank", "other", "new-window", "http://toyon.localhost:4141/")).toBe("window");
  });

  test("no popup is the shell, a file or a mail link", () => {
    expect(onOpen("http://toyon.localhost:4141/", "shell", "new-window", "http://toyon.localhost:4141/")).toBe(
      "browser",
    );
    expect(onOpen("file:///etc/passwd", "other", "new-window", "http://toyon.localhost:4141/")).toBe("drop");
    expect(onOpen("mailto:someone@example.com", "other", "new-window", "http://toyon.localhost:4141/")).toBe("browser");
    expect(onOpen("about:blank", "other", "foreground-tab", "http://toyon.localhost:4141/")).toBe("drop");
  });

  test("a sign-in page's link to its app goes to that app, from that page alone", () => {
    const link = "com-okta-authenticator://authenticate";
    for (const disposition of ["new-window", "foreground-tab"]) {
      expect(onOpen(link, "other", disposition, "https://acme.okta.com/login")).toBe("browser");
      expect(onOpen(link, "other", disposition, "https://example.com/")).toBe("drop");
      expect(onOpen(link, "other", disposition, "http://w3.toyon.localhost:10001/")).toBe("drop");
      expect(onOpen("zoommtg://join", "other", disposition, "https://acme.okta.com/login")).toBe("drop");
    }
  });

  test("a page's window goes wherever a sign-in sends it, and never to the shell", () => {
    expect(onPageNavigate("external")).toBe("stay");
    expect(onPageNavigate("preview")).toBe("stay");
    expect(onPageNavigate("other")).toBe("stay");
    expect(onPageNavigate("shell")).toBe("drop");
  });
});
