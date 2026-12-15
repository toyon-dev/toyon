import { describe, expect, test } from "bun:test";
import { keyboardBack } from "./seat.ts";

// Where the keyboard goes when an agent's press on its own page took it.

describe("the keyboard out of an agent's page", () => {
  const up = (id: string) => id === "w1";

  test("back to the shell's own element that held it, whatever page a hand was in before", () => {
    expect(keyboardBack({ seat: true, hand: null, up })).toEqual({ to: "seat" });
    expect(keyboardBack({ seat: true, hand: "w1", up })).toEqual({ to: "seat" });
  });

  test("back to the page a person was typing in, which holds no seat in the shell", () => {
    expect(keyboardBack({ seat: false, hand: "w1", up })).toEqual({ to: "page", id: "w1" });
  });

  test("to nobody when nothing held it, or the page that did has come down", () => {
    expect(keyboardBack({ seat: false, hand: null, up })).toEqual({ to: "nobody" });
    expect(keyboardBack({ seat: false, hand: "w2", up })).toEqual({ to: "nobody" });
  });
});
