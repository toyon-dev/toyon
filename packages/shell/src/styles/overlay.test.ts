import { describe, expect, test } from "bun:test";
import { cssRules, declsOf, shellCss } from "./cssRules.ts";

/**
 * A centred box sits in the browser's top layer, on a scrim fixed to the window. Nothing behind
 * it scrolls for it, so a box taller than the room under the palette's margin has its last rows
 * under the window's edge with no way to reach them: the settings card over the shortcut card
 * is 732px, and a 800px window gave it 656. A box that can stand that tall asks for `fit`: the
 * margin above it is a track that gives way first, and the scrim scrolls when the window is
 * shorter than the box.
 */

const SURFACES = new URL("../surfaces/overlays/", import.meta.url).pathname;

describe("a centred box taller than the window", () => {
  test("the margin above it gives way, and then the scrim scrolls", async () => {
    const rules = cssRules(await shellCss());
    const palette = declsOf(rules, ".overlay");
    const fit = declsOf(rules, ".overlay-fit");
    expect(fit.get("overflow-y")).toBe("auto");
    // the track stands in for the padding: both at once would hold the box down
    expect(fit.get("padding-top")).toBe("0");
    const margin = palette.get("padding-top") ?? "";
    expect(margin).toStartWith("clamp(");
    // the palette's own margin is the most the track takes, so a window with the room shows the
    // box where every palette opens
    expect(fit.get("grid-template-rows")).toBe(`minmax(12px, ${margin}) auto 12px`);
    expect(declsOf(rules, ".overlay-fit > *").get("grid-row")).toBe("2");
  });

  test("the settings stack and the agent's page ask for it", async () => {
    for (const file of ["KeysHelp.tsx", "AgentPage.tsx"]) {
      const source = await Bun.file(`${SURFACES}${file}`).text();
      expect(source).toContain('<Overlay bare fit boxClass="keys-stack"');
    }
  });
});
