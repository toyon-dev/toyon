import { describe, expect, test } from "bun:test";
import { defaultGitIdentity, personReader } from "./person.ts";

describe("defaultGitIdentity", () => {
  test("the account's name, and the login at the machine's own name", () => {
    expect(defaultGitIdentity({ name: "Alex Kim", login: "alex", host: "Alexs-MacBook" })).toEqual({
      name: "Alex Kim",
      email: "alex@Alexs-MacBook.local",
    });
  });

  test("an account with no name is labelled by its login", () => {
    expect(defaultGitIdentity({ name: null, login: "alex", host: "box" }).name).toBe("alex");
    expect(defaultGitIdentity({ name: "  ", login: "alex", host: "box" }).name).toBe("alex");
  });

  test("the address holds nothing a mail parser or a git host reads two ways", () => {
    expect(defaultGitIdentity({ name: "A", login: "alex kim", host: "Alex's Mac" }).email).toBe(
      "alex-kim@Alex-s-Mac.local",
    );
    expect(defaultGitIdentity({ name: "A", login: "", host: "" }).email).toBe("user@localhost.local");
  });
});

describe("personReader", () => {
  test("a read that found a name is kept", async () => {
    let reads = 0;
    const person = personReader(async () => ({ name: `n${++reads}`, login: "l", host: "h" }));
    expect((await person()).name).toBe("n1");
    expect((await person()).name).toBe("n1");
  });

  test("a read that found none is asked again, so a bad start does not last", async () => {
    const answers: (string | null)[] = [null, "Alex Kim"];
    const person = personReader(async () => ({ name: answers.shift() ?? null, login: "l", host: "h" }));
    expect((await person()).name).toBeNull();
    expect((await person()).name).toBe("Alex Kim");
  });
});
