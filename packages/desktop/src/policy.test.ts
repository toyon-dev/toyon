import { describe, expect, test } from "bun:test";
import {
  allowsPermission,
  allowsRequest,
  asker,
  isSignInPage,
  onNavigate,
  onOpen,
  onPageNavigate,
  opensSignInApp,
  reaches,
  sender,
} from "./policy.ts";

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

describe("where a request leads", () => {
  test("this machine, by any of its names and addresses", () => {
    for (const url of [
      "http://127.0.0.1:5173/",
      "http://localhost:5173/api",
      "http://LOCALHOST:5173/",
      "http://localhost.:5173/",
      "http://w3.toyon.localhost:10001/",
      "ws://127.0.0.1:5173/hmr",
      "wss://localhost/",
      "http://127.8.9.10/",
      "http://[::1]:3000/",
      "http://0.0.0.0:3000/",
      "http://[::]:3000/",
      "http://[::ffff:127.0.0.1]/",
      // one number, hex and short forms are all the same address once parsed
      "http://2130706433/",
      "http://0x7f.0.0.1/",
      "http://127.1/",
    ]) {
      expect(reaches(url)).toBe("loopback-network");
    }
  });

  test("the network around it, by address or by a name only that network answers", () => {
    for (const url of [
      "http://10.0.0.5/",
      "http://172.16.0.1/",
      "http://172.31.255.255:8080/",
      "http://192.168.1.20:5173/",
      "http://169.254.169.254/latest/meta-data",
      "http://100.64.0.1/",
      "http://100.127.255.254/",
      "http://[fd12:3456:789a::1]/",
      "http://[fe80::1]/",
      "http://[::ffff:10.0.0.1]/",
      "http://printer.local/",
      "https://nas.local:5001/",
    ]) {
      expect(reaches(url)).toBe("local-network");
    }
  });

  test("anywhere else, and an address that names no machine", () => {
    for (const url of [
      "https://example.com/",
      "https://localhost.example.com/",
      "https://notlocalhost/",
      "https://example.local.com/",
      "http://8.8.8.8/",
      "http://172.32.0.1/",
      "http://172.15.0.1/",
      "http://100.128.0.1/",
      "http://192.169.0.1/",
      "http://128.0.0.1/",
      "http://[2606:4700:10::6814:179a]/",
      "http://[::ffff:8.8.8.8]/",
      "blob:http://127.0.0.1:5173/0a1b",
      "data:text/html,http://127.0.0.1/",
      "about:blank",
      "not an address",
    ]) {
      expect(reaches(url)).toBe(null);
    }
  });

  test("a name says nothing about where it resolves", () => {
    for (const url of ["http://lvh.me:5173/", "http://127.0.0.1.nip.io/", "https://local.example.com/"]) {
      expect(reaches(url)).toBe(null);
    }
  });
});

describe("who sent a request", () => {
  test("the origin that issued it, whatever frame it came through", () => {
    expect(sender("https://example.com", ["https://other.example/"])).toBe("https://example.com");
    expect(sender("http://localhost:5173", [])).toBe("http://localhost:5173");
  });

  test("a page with no origin of its own is the nearest page around it", () => {
    expect(sender("null", ["about:srcdoc", "https://example.com/page"])).toBe("https://example.com/page");
    expect(sender("null", ["data:text/html,x", "about:srcdoc", "http://localhost:5173/"])).toBe(
      "http://localhost:5173/",
    );
    expect(sender(undefined, ["", "https://example.com/"])).toBe("https://example.com/");
  });

  test("a page with nothing around it stays nobody, and a request no page issued is the app's own", () => {
    expect(sender("null", [])).toBe("null");
    expect(sender("null", ["data:text/html,x"])).toBe("null");
    expect(sender(undefined, [])).toBe(null);
  });
});

describe("allowsRequest", () => {
  const outside = { page: "https://example.com" };

  test("an outside page in a window reaches nothing on this machine or its network", () => {
    for (const type of ["xhr", "image", "script", "subFrame", "webSocket", "ping", "other"]) {
      expect(allowsRequest("loopback-network", type, "external", outside)).toBe(false);
      expect(allowsRequest("local-network", type, "external", outside)).toBe(false);
    }
  });

  test("a request that leads anywhere else is sent, whoever asks", () => {
    for (const who of ["shell", "preview", "external", "other"] as const) {
      expect(allowsRequest(null, "xhr", who, outside)).toBe(true);
    }
  });

  test("a window goes where a sign-in sends it, this machine included", () => {
    expect(allowsRequest("loopback-network", "mainFrame", "external", outside)).toBe(true);
    expect(allowsRequest("local-network", "mainFrame", "external", outside)).toBe(true);
  });

  test("a preview and the shell reach this machine and its network", () => {
    for (const network of ["loopback-network", "local-network"] as const) {
      expect(allowsRequest(network, "xhr", "preview", { page: "http://w3.toyon.localhost:10001" })).toBe(true);
      expect(allowsRequest(network, "webSocket", "preview", { page: "https://w3.box.example" })).toBe(true);
      expect(allowsRequest(network, "xhr", "shell", { page: "http://toyon.localhost:4141" })).toBe(true);
    }
  });

  test("an Okta sign-in page reaches Okta Verify, and no page that only looks like one does", () => {
    expect(allowsRequest("loopback-network", "xhr", "external", { page: "https://acme.okta.com" })).toBe(true);
    for (const page of ["https://acme.okta.com.evil.example", "http://acme.okta.com", "null"]) {
      expect(allowsRequest("loopback-network", "xhr", "external", { page })).toBe(false);
    }
  });

  test("a page served from the network reaches its neighbours and itself, and still not this machine", () => {
    for (const page of ["http://192.168.1.20:5173", "http://10.0.0.5", "https://nas.local:5001"]) {
      expect(allowsRequest("local-network", "xhr", "external", { page })).toBe(true);
      expect(allowsRequest("loopback-network", "xhr", "external", { page })).toBe(false);
    }
  });

  test("the top of the shell's window, when it is not the shell, reaches nothing", () => {
    expect(allowsRequest("loopback-network", "xhr", "other", outside)).toBe(false);
    expect(allowsRequest("loopback-network", "xhr", "other", { page: "null" })).toBe(false);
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
