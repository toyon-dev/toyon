import { describe, expect, test } from "bun:test";
import { ghHelperKeys } from "./uninstall.ts";

const HOME = "/Users/ada/.toyon";
const GITHUB = "credential.https://github.com.helper";
const GIST = "credential.https://gist.github.com.helper";

/** git's global config as a map from a key to everything `--get-all` prints for it */
const holding = (config: Record<string, string>) => async (key: string) => config[key] ?? null;

describe("ghHelperKeys", () => {
  test("the two settings a sign-in from Toyon wrote, which name the gh in its home", async () => {
    const read = holding({
      [GITHUB]: `\n!${HOME}/bin/gh auth git-credential\n`,
      [GIST]: `\n!${HOME}/bin/gh auth git-credential\n`,
    });
    expect(await ghHelperKeys(read, HOME)).toEqual([GITHUB, GIST]);
  });

  test("a home with a space in it, which gh quotes", async () => {
    const home = "/Users/ada lovelace/.toyon";
    const read = holding({ [GITHUB]: `\n!'${home}/bin/gh' auth git-credential\n` });
    expect(await ghHelperKeys(read, home)).toEqual([GITHUB]);
  });

  test("a setting that names any other gh is the person's own and is left", async () => {
    const read = holding({
      [GITHUB]: "\n!/opt/homebrew/bin/gh auth git-credential\n",
      [GIST]: `\n!${HOME}/bin/gh auth git-credential\n`,
    });
    expect(await ghHelperKeys(read, HOME)).toEqual([GIST]);
  });

  test("another helper, or none, is nothing of Toyon's", async () => {
    expect(await ghHelperKeys(holding({ [GITHUB]: "osxkeychain\n" }), HOME)).toEqual([]);
    expect(await ghHelperKeys(holding({}), HOME)).toEqual([]);
  });

  test("a second Toyon home's gh is not this one's", async () => {
    const read = holding({ [GITHUB]: "\n!/Users/ada/.toyon-dev/wt-1/bin/gh auth git-credential\n" });
    expect(await ghHelperKeys(read, HOME)).toEqual([]);
  });
});
