import { expect, test } from "bun:test";
import { freeName } from "./downloads.ts";

const among =
  (...names: string[]) =>
  (name: string) =>
    names.includes(name);

test("a name nobody has is kept", () => {
  expect(freeName("report.pdf", among())).toBe("report.pdf");
});

test("a taken name is numbered before its extension, past the numbers already taken", () => {
  expect(freeName("report.pdf", among("report.pdf"))).toBe("report 2.pdf");
  expect(freeName("report.pdf", among("report.pdf", "report 2.pdf"))).toBe("report 3.pdf");
});

test("a name with no extension, or a hidden file's, is numbered at its end", () => {
  expect(freeName("LICENSE", among("LICENSE"))).toBe("LICENSE 2");
  expect(freeName(".env", among(".env"))).toBe(".env 2");
});
