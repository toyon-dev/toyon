import { expect, test } from "bun:test";
import { macAppInstalled } from "./macApp.ts";

const plist = (id: string) => `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`;
const files = (at: Record<string, string>) => (file: string) => at[file] ?? null;

test("the app in everyone's Applications folder, or this account's, is installed", () => {
  const app = plist("dev.toyon.app");
  expect(macAppInstalled("/Users/me", files({ "/Applications/Toyon.app/Contents/Info.plist": app }))).toBe(true);
  expect(macAppInstalled("/Users/me", files({ "/Users/me/Applications/Toyon.app/Contents/Info.plist": app }))).toBe(
    true,
  );
});

test("no app there is no app", () => {
  expect(macAppInstalled("/Users/me", files({}))).toBe(false);
});

test("a build from a checkout, or another app called Toyon, does not count", () => {
  for (const id of ["dev.toyon.app.dev", "com.example.toyon"]) {
    expect(macAppInstalled("/Users/me", files({ "/Applications/Toyon.app/Contents/Info.plist": plist(id) }))).toBe(
      false,
    );
  }
});
