import { describe, expect, test } from "bun:test";
import { failedTitle, pageTitle } from "./pageWindow.ts";

describe("pageTitle", () => {
  test("the host comes first, since the window has no address bar", () => {
    expect(pageTitle("https://accounts.example.com/authorize?x=1", "Sign in")).toBe("accounts.example.com: Sign in");
    expect(pageTitle("http://w3.toyon.localhost:10001/callback", "My app")).toBe("w3.toyon.localhost:10001: My app");
  });

  test("a page that names another site in its title still shows its own host first", () => {
    expect(pageTitle("https://evil.example/", "accounts.example.com")).toBe("evil.example: accounts.example.com");
  });

  test("a page with no title of its own is its host alone", () => {
    expect(pageTitle("https://accounts.example.com/authorize", "")).toBe("accounts.example.com");
    // what Chromium calls a page with no title: its address without the scheme
    expect(pageTitle("https://accounts.example.com/authorize", "accounts.example.com/authorize")).toBe(
      "accounts.example.com",
    );
  });

  test("a popup that starts empty has no host to show", () => {
    expect(pageTitle("about:blank", "")).toBe("");
    expect(pageTitle("", "")).toBe("");
  });
});

describe("failedTitle", () => {
  test("says the page did not load, since the window draws nothing in its place", () => {
    expect(failedTitle("https://accounts.example.com/authorize")).toBe("accounts.example.com: the page did not load");
    expect(failedTitle("about:blank")).toBe("The page did not load");
  });
});
