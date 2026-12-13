import { describe, expect, test } from "bun:test";
import { ghHelperKeys } from "./uninstall.ts";

const HOME = "/Users/ada/.toyon";
const key = (host: string) => `credential.https://${host}.helper`;

/** git's `-z --get-regexp` output for these settings: a key, a newline and its value, each ended by a NUL */
const listing = (...records: Array<[key: string, value: string]>) => records.map(([k, v]) => `${k}\n${v}\0`).join("");

/** the two records `gh auth setup-git` writes for a host: a blank value, then its own */
const setUp = (host: string, gh: string): Array<[string, string]> => [
  [key(host), ""],
  [key(host), `!${gh} auth git-credential`],
];

describe("ghHelperKeys", () => {
  test("the settings a sign-in from Toyon wrote, for every host, each key once", () => {
    const out = listing(
      ...setUp("github.com", `${HOME}/bin/gh`),
      ...setUp("gist.github.com", `${HOME}/bin/gh`),
      ...setUp("github.acme.com", `${HOME}/bin/gh`),
    );
    expect(ghHelperKeys(out, HOME)).toEqual([key("github.com"), key("gist.github.com"), key("github.acme.com")]);
  });

  test("a home with a space in it, which gh quotes", () => {
    const home = "/Users/ada lovelace/.toyon";
    expect(ghHelperKeys(listing(...setUp("github.com", `'${home}/bin/gh'`)), home)).toEqual([key("github.com")]);
  });

  test("a setting that names any other gh is the person's own and is left", () => {
    const out = listing(...setUp("github.com", "/opt/homebrew/bin/gh"), ...setUp("github.acme.com", `${HOME}/bin/gh`));
    expect(ghHelperKeys(out, HOME)).toEqual([key("github.acme.com")]);
  });

  test("another helper, a blank one alone, or none, is nothing of Toyon's", () => {
    expect(ghHelperKeys(listing([key("example.com"), "osxkeychain"]), HOME)).toEqual([]);
    expect(ghHelperKeys(listing([key("github.com"), ""]), HOME)).toEqual([]);
    expect(ghHelperKeys("", HOME)).toEqual([]);
    expect(ghHelperKeys(null, HOME)).toEqual([]);
  });

  test("a second Toyon home's gh is not this one's", () => {
    const out = listing(...setUp("github.com", "/Users/ada/.toyon-dev/wt-1/bin/gh"));
    expect(ghHelperKeys(out, HOME)).toEqual([]);
  });
});
