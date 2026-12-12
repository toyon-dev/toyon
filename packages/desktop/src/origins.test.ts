import { describe, expect, test } from "bun:test";
import { shellOrigins } from "@toyon/shared";
import { classify } from "./origins.ts";

const shells = shellOrigins(4141);

describe("classify", () => {
  test("the daemon's two origins are the shell", () => {
    expect(classify("http://toyon.localhost/#token=abc", shells)).toBe("shell");
    expect(classify("http://toyon.localhost:4141/x?y=1", shells)).toBe("shell");
  });

  test("anything else on this machine is a preview", () => {
    expect(classify("http://w3.toyon.localhost:10001/", shells)).toBe("preview");
    expect(classify("http://127.0.0.1:5173/", shells)).toBe("preview");
    expect(classify("http://toyon.localhost:9999/", shells)).toBe("preview");
  });

  test("a name that only looks like the shell's is not the shell", () => {
    expect(classify("http://toyon.localhost.example.com/", shells)).toBe("external");
    expect(classify("https://toyon.localhost/", shells)).toBe("preview");
    expect(classify("http://toyon.localhost@example.com/", shells)).toBe("external");
  });

  test("the rest of the web is external, and other schemes are neither", () => {
    expect(classify("https://github.com/toyon-dev/toyon", shells)).toBe("external");
    expect(classify("file:///etc/passwd", shells)).toBe("other");
    expect(classify("javascript:alert(1)", shells)).toBe("other");
    expect(classify("not a url", shells)).toBe("other");
  });
});
