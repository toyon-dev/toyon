import { expect, test } from "bun:test";
import { appUserAgent } from "./userAgent.ts";

const electron =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Toyon/0.31.0 Chrome/156.0.0.0 Electron/45.7.0 Safari/537.36";

test("reads as Chrome, with the one token the shell knows its window by", () => {
  expect(appUserAgent(electron, "Toyon", "0.31.0")).toBe(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 ToyonApp/0.31.0",
  );
});

test("the token is what the shell's page tests for", () => {
  expect(/ ToyonApp\//.test(appUserAgent(electron, "Toyon", "0.31.0"))).toBe(true);
});
