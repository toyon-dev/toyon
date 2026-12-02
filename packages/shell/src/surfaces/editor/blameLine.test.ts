import { describe, expect, test } from "bun:test";
import { blameAge, blameCommit, blameLine } from "./blameLine.ts";

const DAY = 86_400_000;
const blame = {
  commits: [
    {
      sha: "a".repeat(40),
      author: "Kyle Shay",
      email: "k@x",
      at: Date.now() - 3 * DAY,
      subject: "chat: keep attachments",
    },
    { sha: "b".repeat(40), author: "", email: "", at: Date.now() - 2 * DAY, subject: "" },
  ],
  lines: [0, -1, 1],
};

describe("blameLine", () => {
  test("who and when; the subject is the card's", () => {
    expect(blameLine(blame, 1)).toBe("Kyle Shay, 3d");
  });

  test("a line only the working tree has says so", () => {
    expect(blameLine(blame, 2)).toBe("not committed yet");
  });

  test("a commit with no author is its sha", () => {
    expect(blameLine(blame, 3)).toBe("bbbbbbb, 2d");
  });

  test("a line the blame does not reach, or a file with none, is nothing", () => {
    expect(blameLine(blame, 4)).toBeNull();
    expect(blameLine({ commits: [], lines: [] }, 1)).toBeNull();
  });
});

describe("blameAge", () => {
  // the reader's own locale orders the date, so the test asks the same formatter for the parts
  const date = (at: number, parts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, parts).format(at);

  test("a count for the first four weeks", () => {
    expect(blameAge(Date.now() - 3 * DAY)).toBe("3d");
    expect(blameAge(Date.now() - 27 * DAY)).toBe("3w");
  });

  test("then the day, while the year goes without saying", () => {
    for (const days of [28, 83, 364]) {
      const at = Date.now() - days * DAY;
      expect(blameAge(at)).toBe(date(at, { month: "short", day: "numeric" }));
    }
  });

  test("and the month and year once a year has passed", () => {
    const at = Date.now() - 600 * DAY;
    expect(blameAge(at)).toBe(date(at, { month: "short", year: "numeric" }));
  });

  test("no age past four weeks is a count of weeks", () => {
    expect(blameAge(Date.now() - 83 * DAY)).not.toMatch(/^\d+w$/);
  });
});

describe("blameCommit", () => {
  test("the commit a committed line names, and none for a typed or unreached line", () => {
    expect(blameCommit(blame, 1)?.subject).toBe("chat: keep attachments");
    expect(blameCommit(blame, 2)).toBeNull();
    expect(blameCommit(blame, 4)).toBeNull();
  });
});
