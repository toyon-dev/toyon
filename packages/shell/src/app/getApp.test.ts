import { expect, test } from "bun:test";
import { getAppDue } from "./getApp.ts";

const tab = { inMacApp: false, macApp: false, onDaemonMachine: true } as const;

test("a tab on the Mac Toyon runs on, with no app installed there, is offered the app", () => {
  expect(getAppDue(tab)).toBe(true);
});

test("not in the app's own window, and not once the app is installed", () => {
  expect(getAppDue({ ...tab, inMacApp: true })).toBe(false);
  expect(getAppDue({ ...tab, macApp: true })).toBe(false);
});

test("not on a machine that is not a Mac, and not from a phone or another computer", () => {
  expect(getAppDue({ ...tab, macApp: null })).toBe(false);
  expect(getAppDue({ ...tab, onDaemonMachine: false })).toBe(false);
});
