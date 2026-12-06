import { describe, expect, test } from "bun:test";
import { machineLine, mismatchNotice } from "./machineLine.ts";

const quiet = { rows: [], connected: true, connectFailure: null, incompatible: false };

describe("machineLine", () => {
  test("what the machine needs of you, in the rail's words, waiting before unread", () => {
    expect(machineLine("work", quiet)).toBe("all quiet");
    expect(
      machineLine("work", {
        ...quiet,
        rows: [
          { id: "a", unseen: true },
          { id: "b", agent: "working" },
        ],
      }),
    ).toBe("1 unread");
    expect(
      machineLine("work", {
        ...quiet,
        rows: [
          { id: "a", unseen: true },
          { id: "b", agent: "waiting" },
        ],
      }),
    ).toBe("2 waiting");
  });
  test("why it cannot say: a protocol it does not speak first, then a held socket, then the connection", () => {
    expect(machineLine("work", { ...quiet, incompatible: true, connected: false })).toBe("update Toyon on work");
    expect(machineLine("work", { ...quiet, incompatible: true, ahead: true, connected: false })).toBe(
      "newer than this app",
    );
    expect(machineLine("work", { ...quiet, connected: false, suspended: true })).toBe("sleeping");
    expect(machineLine("work", { ...quiet, connected: false })).toBe("connecting");
    expect(machineLine("work", { ...quiet, connected: false, connectFailure: "down" })).toBe("not answering");
  });
  test("the card names the side to update, and the page that needs no update", () => {
    const base = { name: "vault", here: "mac", installed: false };
    expect(mismatchNotice({ ...base, ahead: false })).toEqual({
      title: "Toyon on vault is older than this app",
      body: "Update Toyon on vault to use it from here. Until then, open vault in a new tab.",
    });
    expect(mismatchNotice({ ...base, ahead: true })).toEqual({
      title: "Toyon on vault is newer than this app",
      body: "Update Toyon on mac to use vault from here. Until then, open vault in a new tab.",
    });
    expect(mismatchNotice({ ...base, ahead: false, installed: true }).body).toEndWith("open vault in the browser.");
  });
});
