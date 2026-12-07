import { describe, expect, test } from "bun:test";
import { isTerminalReply } from "./replies.ts";

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ST = `${ESC}\\`;

describe("isTerminalReply", () => {
  test("what xterm answers on its own is a reply", () => {
    const replies = {
      "primary device attributes": `${ESC}[?1;2c`,
      "secondary device attributes": `${ESC}[>0;276;0c`,
      "device status": `${ESC}[0n`,
      "cursor position": `${ESC}[12;40R`,
      "extended cursor position": `${ESC}[?12;40R`,
      "ansi mode report": `${ESC}[4;2$y`,
      "private mode report": `${ESC}[?2026;2$y`,
      "window size in cells": `${ESC}[8;30;120t`,
      "window size in pixels": `${ESC}[4;600;960t`,
      "cell size in pixels": `${ESC}[6;20;8t`,
      "setting report": `${ESC}P1$r0m${ST}`,
      "foreground colour": `${ESC}]10;rgb:d4d4/d4d4/d4d4${ST}`,
      "background colour, bell ended": `${ESC}]11;rgb:1e1e/1e1e/1e1e${BEL}`,
      "palette colour": `${ESC}]4;1;rgb:ffff/0000/0000${ST}`,
      "keyboard flags": `${ESC}[?0u`,
      "graphics size": `${ESC}[?2;0;960;600S`,
      "graphics colours": `${ESC}[?1;0;256S`,
      "graphics refused": `${ESC}[?3;3S`,
      "focus in": `${ESC}[I`,
      "focus out": `${ESC}[O`,
    };
    for (const [what, data] of Object.entries(replies)) expect([what, isTerminalReply(data)]).toEqual([what, true]);
  });

  test("several replies in one chunk are still only replies", () => {
    expect(isTerminalReply(`${ESC}[?1;2c${ESC}[1;1R${ESC}]11;rgb:0000/0000/0000${ST}`)).toBe(true);
    expect(isTerminalReply("")).toBe(true);
  });

  test("the pointer moving is not a hand; a press, a release and the wheel are", () => {
    expect(isTerminalReply(`${ESC}[<35;10;5M`)).toBe(true);
    expect(isTerminalReply(`${ESC}[<0;10;5M`)).toBe(false);
    expect(isTerminalReply(`${ESC}[<0;10;5m`)).toBe(false);
    expect(isTerminalReply(`${ESC}[<64;10;5M`)).toBe(false);
  });

  test("a key, a paste and a signal are a hand", () => {
    const hands = [
      "q",
      "\r",
      ESC,
      `${ESC}[A`,
      `${ESC}OA`,
      String.fromCharCode(3),
      `${ESC}[200~ls${ESC}[201~`,
      `${ESC}[15~`,
    ];
    for (const data of hands) expect([data, isTerminalReply(data)]).toEqual([data, false]);
  });

  test("a reply with a key beside it is a hand", () => {
    expect(isTerminalReply(`${ESC}[?1;2cq`)).toBe(false);
    expect(isTerminalReply(`q${ESC}[I`)).toBe(false);
  });

  test("a string that never ends is not a reply", () => {
    expect(isTerminalReply(`${ESC}]11;rgb:`)).toBe(false);
  });

  test("Shift+F3 is spelled like a cursor report and reads as one", () => {
    expect(isTerminalReply(`${ESC}[1;2R`)).toBe(true);
  });
});
