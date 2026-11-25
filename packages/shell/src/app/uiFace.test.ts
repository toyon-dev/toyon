import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { SHIPPED_UI_FAMILIES, UI_FACE_IDS, uiFaceLabel, uiFaceStack } from "./uiFace.ts";

const SRC = new URL("..", import.meta.url).pathname;

/** every @font-face in tokens.css, as the family it declares and the file it points at */
async function declared(): Promise<Map<string, string>> {
  const css = await Bun.file(`${SRC}styles/tokens.css`).text();
  const out = new Map<string, string>();
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const family = /font-family:\s*"([^"]+)"/.exec(m[1]!)?.[1];
    const file = /url\("\.\.\/([^"]+)"\)/.exec(m[1]!)?.[1];
    if (family && file) out.set(family, file);
  }
  return out;
}

describe("the prose face", () => {
  test("every face the list ships is an @font-face whose file is in the tree", async () => {
    const faces = await declared();
    expect(SHIPPED_UI_FAMILIES.length).toBeGreaterThan(0);
    for (const family of SHIPPED_UI_FAMILIES) {
      const file = faces.get(family);
      expect(`${family}: ${file ? "declared" : "no @font-face"}`).toBe(`${family}: declared`);
      expect(`${file}: ${existsSync(`${SRC}${file}`)}`).toBe(`${file}: true`);
    }
  });

  test("the default leaves the token alone, and every other pick ends in the device's own face", () => {
    expect(uiFaceStack("inter")).toBeNull();
    expect(uiFaceStack("no-such-face")).toBeNull();
    for (const id of UI_FACE_IDS.filter((i) => i !== "inter")) {
      const stack = uiFaceStack(id);
      expect(stack).toEndWith('system-ui, -apple-system, "Segoe UI", sans-serif');
      // Inter is the default's file: a pick that named it would fetch it for nothing
      expect(stack).not.toContain("Inter");
    }
  });

  test("a shipped pick leads with its own family", () => {
    for (const family of SHIPPED_UI_FAMILIES) {
      const id = UI_FACE_IDS.find((i) => uiFaceLabel(i) === family);
      expect(id).toBeDefined();
      expect(uiFaceStack(id!)).toStartWith(`"${family}", `);
    }
  });
});
