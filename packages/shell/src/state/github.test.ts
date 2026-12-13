import { describe, expect, test } from "bun:test";
import { filled } from "./github.ts";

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
