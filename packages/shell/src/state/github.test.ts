import { describe, expect, test } from "bun:test";
import { filled, fillTip, gitRow } from "./github.ts";

const email = "583231+octocat@users.noreply.github.com";

describe("filled", () => {
  test("an account with a name gives both, over whatever the fields held", () => {
    expect(filled({ name: "Ada", email: "ada@example.com" }, { login: "octocat", name: "The Octocat", email })).toEqual(
      { name: "The Octocat", email },
    );
  });

  test("an account with no name leaves the name the field holds", () => {
    expect(filled({ name: "Ada Lovelace", email: "" }, { login: "octocat", name: null, email })).toEqual({
      name: "Ada Lovelace",
      email,
    });
  });

  test("an account with no name over an empty field gives the login, so there is a name to save", () => {
    expect(filled({ name: "  ", email: "" }, { login: "octocat", name: null, email })).toEqual({
      name: "octocat",
      email,
    });
  });
});

describe("filled, by the address the daemon holds for the account", () => {
  const typed = { name: "Ada", email: "code@example.com" };

  test("an account that shows an address on its profile fills that one", () => {
    expect(filled(typed, { login: "octocat", name: "The Octocat", email: "octocat@github.com" })).toEqual({
      name: "The Octocat",
      email: "octocat@github.com",
    });
  });

  test("an account that shows none fills its private commit address, over the one typed", () => {
    expect(filled(typed, { login: "octocat", name: "The Octocat", email })).toEqual({ name: "The Octocat", email });
  });
});

describe("fillTip", () => {
  test("names the two values the press puts in the fields", () => {
    expect(fillTip({ name: "The Octocat", email: "octocat@github.com" })).toEqual({
      text: "Fills in The Octocat and octocat@github.com",
    });
  });

  test("a private commit address gets a line saying what it is", () => {
    const tip = fillTip({ name: "The Octocat", email });
    expect(tip.text).toBe(`Fills in The Octocat and ${email}`);
    expect(tip.detail).toContain("private commit address");
  });

  test("is worded from the fill itself: a kept name and the account's address", () => {
    const fill = filled({ name: "Ada Lovelace", email: "code@example.com" }, { login: "octocat", name: null, email });
    expect(fillTip(fill).text).toBe(`Fills in Ada Lovelace and ${email}`);
  });
});

describe("gitRow", () => {
  const held = { name: "Ada Lovelace", email: "ada@example.com" };
  const account = { kind: "in", login: "octocat", name: null, email } as const;

  test("signed in to GitHub: the row is the account, and the tip is what saves are labelled with", () => {
    expect(gitRow(account, held, true)).toEqual({
      label: "GitHub",
      value: "octocat",
      tip: "saves are labelled Ada Lovelace <ada@example.com>",
    });
    expect(gitRow(account, null, true).tip).toBe("the account this machine pushes with");
  });

  test("not signed in: the row is the name git holds", () => {
    expect(gitRow({ kind: "out" }, held, true)).toEqual({
      label: "name and email",
      value: "Ada Lovelace",
      tip: "saves are labelled Ada Lovelace <ada@example.com>",
    });
    // a sign-in under way is not an account yet
    expect(gitRow({ kind: "code", code: "WDJB-MJHT", url: "https://github.com/login/device" }, held, true).label).toBe(
      "name and email",
    );
    // where the daemon offers no sign-in
    expect(gitRow(null, held, true).value).toBe("Ada Lovelace");
  });

  test("before the daemon has said what git holds, or where it holds no name: set or not set", () => {
    expect(gitRow({ kind: "out" }, null, true).value).toBe("set");
    expect(gitRow({ kind: "out" }, null, false).value).toBe("not set");
    expect(gitRow({ kind: "out" }, { name: "", email: "" }, false)).toEqual({
      label: "name and email",
      value: "not set",
      tip: "what your saves are labelled with",
    });
  });

  test("a name with no email is labelled by the name alone", () => {
    expect(gitRow({ kind: "out" }, { name: "Ada", email: "" }, false).tip).toBe("saves are labelled Ada");
  });
});
