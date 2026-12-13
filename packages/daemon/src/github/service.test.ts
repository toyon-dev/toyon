import { describe, expect, test } from "bun:test";
import type { GithubState } from "@toyon/shared";
import { UserError } from "../core/errors.ts";
import { Hub } from "../core/hub.ts";
import type { GitResult } from "../git/exec.ts";
import type { GhUser } from "../git/ghAuth.ts";
import { type GithubDeps, GithubService } from "./service.ts";

const BIN = "/home/.toyon/bin";
const OWNED = `${BIN}/gh`;
const THEIRS = "/opt/homebrew/bin/gh";
const ok: GitResult = { ok: true, out: "", err: "", exit: 0 };
const failed = (err: string): GitResult => ({ ok: false, out: "", err, exit: 1 });
const octocat: GhUser = { kind: "in", login: "octocat", id: 583231, name: "The Octocat", email: null };
const IN: GithubState = {
  kind: "in",
  login: "octocat",
  name: "The Octocat",
  email: "583231+octocat@users.noreply.github.com",
};

/** a gate a fake waits at, opened by the test */
function gate<T>() {
  let open!: (v: T) => void;
  const waiting = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { waiting, open };
}

/** A machine as the service sees it: which gh there is, who gh says is signed in, and a sign-in
 * that prints its code and then waits on the test, as the real one waits on a browser. */
function machine(over: Partial<GithubDeps> = {}) {
  const hub = new Hub();
  const seen: GithubState[] = [];
  const m = {
    /** where `gh` is on PATH; null on a machine with none */
    gh: THEIRS as string | null,
    who: { kind: "out" } as GhUser,
    helper: false,
    now: 1_000_000,
    calls: [] as string[],
    /** how the sign-in under way ends, when the test says so */
    browser: gate<GitResult>(),
    seen,
  };
  const github = new GithubService({
    hub,
    binDir: BIN,
    offered: true,
    which: () => m.gh,
    asset: () => ({ name: "gh.zip", sha256: "", bytes: 14_294_049 }),
    fetchGh: async () => {
      m.calls.push("fetch");
      m.gh = OWNED;
      return OWNED;
    },
    ownedVersion: async () => null,
    pinned: "2.0.0",
    login: async ({ onCode, signal }) => {
      m.calls.push("login");
      onCode("WDJB-MJHT", "https://github.com/login/device");
      const stopped = new Promise<GitResult>((resolve) => {
        signal.addEventListener("abort", () => resolve({ ok: false, out: "", err: "", exit: "SIGTERM" }), {
          once: true,
        });
      });
      const r = await Promise.race([m.browser.waiting, stopped]);
      // gh has stored the token by the time it exits 0
      if (r.ok) m.who = octocat;
      return r;
    },
    setupGit: async () => {
      m.calls.push("setup-git");
      m.helper = true;
      return ok;
    },
    helperSet: async () => m.helper,
    user: async () => {
      m.calls.push("user");
      return m.who;
    },
    logout: async (login) => {
      m.calls.push(`logout ${login}`);
      m.who = { kind: "out" };
      return ok;
    },
    now: () => m.now,
    ...over,
  });
  hub.on("githubChanged", () => {
    const s = github.state();
    if (s) seen.push(s);
  });
  return { github, m, hub };
}

const kinds = (seen: GithubState[]) => seen.map((s) => s.kind);

/** let what is already resolved run */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("connect", () => {
  test("a machine with no gh: fetched, a code asked for and shown, then signed in and git told", async () => {
    const { github, m } = machine();
    m.gh = null;
    const done = github.connect();
    await settle();
    expect(m.seen).toEqual([
      { kind: "fetching", mb: 14 },
      { kind: "starting" },
      { kind: "code", code: "WDJB-MJHT", url: "https://github.com/login/device" },
    ]);
    m.browser.open(ok);
    await done;
    expect(github.state()).toEqual(IN);
    expect(m.calls).toEqual(["fetch", "user", "login", "setup-git", "user"]);
  });

  test("a machine with a gh of its own fetches nothing", async () => {
    const { github, m } = machine();
    const done = github.connect();
    await settle();
    expect(kinds(m.seen)).toEqual(["starting", "code"]);
    m.browser.open(ok);
    await done;
    expect(m.calls).toEqual(["user", "login", "setup-git", "user"]);
  });

  test("a second press while one runs joins it", async () => {
    const { github, m } = machine();
    const first = github.connect();
    const second = github.connect();
    expect(second).toBe(first);
    await settle();
    m.browser.open(ok);
    await first;
    expect(m.calls.filter((c) => c === "login")).toHaveLength(1);
  });

  test("a gh that was signed in all along: no sign-in, and git's config is left as its owner set it", async () => {
    const { github, m } = machine();
    m.who = octocat;
    await github.connect();
    expect(github.state()).toEqual(IN);
    expect(m.calls).toEqual(["user"]);
  });

  test("the gh Toyon fetched, signed in with git never told: git is told", async () => {
    const { github, m } = machine();
    m.gh = OWNED;
    m.who = octocat;
    await github.connect();
    expect(github.state()).toEqual(IN);
    expect(m.calls).toEqual(["user", "setup-git"]);
  });

  test("a failed download is said, and the next press starts again", async () => {
    let fail = true;
    const { github, m } = machine({
      fetchGh: async () => {
        if (fail) throw new UserError("the download failed (503)");
        m.gh = OWNED;
        return OWNED;
      },
    });
    m.gh = null;
    await github.connect();
    expect(github.state()).toEqual({ kind: "failed", why: "the download failed (503)" });
    fail = false;
    const again = github.connect();
    await settle();
    expect(github.state()?.kind).toBe("code");
    m.browser.open(ok);
    await again;
    expect(github.state()).toEqual(IN);
  });

  test("a sign-in turned down is said in words, and git is not told", async () => {
    const { github, m } = machine();
    const done = github.connect();
    await settle();
    m.browser.open(
      failed("failed to authenticate via web browser: The authorization request was denied. (access_denied)"),
    );
    await done;
    expect(github.state()).toEqual({ kind: "failed", why: "the sign-in was cancelled on GitHub" });
    expect(m.calls).not.toContain("setup-git");
  });

  test("a gh that never gives up is stopped at the bound, as a code that ran out", async () => {
    const { github } = machine({ loginMs: 5 });
    await github.connect();
    expect(github.state()).toEqual({ kind: "failed", why: "the code ran out" });
  });

  test("git refusing to be told does not undo a sign-in", async () => {
    const { github, m } = machine({ setupGit: async () => failed("could not lock config file") });
    const done = github.connect();
    await settle();
    m.browser.open(ok);
    await done;
    expect(github.state()).toEqual(IN);
  });

  test("GitHub going quiet right after the sign-in is said, and the next press finds the account", async () => {
    let quiet = false;
    const { github, m } = machine({ user: async () => (quiet ? { kind: "unknown" } : m.who) });
    const done = github.connect();
    await settle();
    // the token is stored, and the read that follows gets no answer
    quiet = true;
    m.browser.open(ok);
    await done;
    expect(github.state()).toEqual({ kind: "failed", why: "it signed in, and then GitHub stopped answering" });
    quiet = false;
    await github.connect();
    expect(github.state()).toEqual(IN);
  });
});

describe("cancel", () => {
  test("stops the gh that is waiting, and the next press starts a new sign-in", async () => {
    const { github, m } = machine();
    const first = github.connect();
    await settle();
    expect(github.state()?.kind).toBe("code");
    github.cancel();
    expect(github.state()).toEqual({ kind: "out" });
    await first;
    expect(github.state()).toEqual({ kind: "out" });
    const second = github.connect();
    expect(second).not.toBe(first);
    await settle();
    expect(m.calls.filter((c) => c === "login")).toHaveLength(2);
    m.browser.open(ok);
    await second;
    expect(github.state()).toEqual(IN);
  });

  test("with nothing running it changes nothing", () => {
    const { github, m } = machine();
    github.cancel();
    expect(m.seen).toEqual([]);
  });

  test("during the download, the fetch's own failure is not said afterwards", async () => {
    const stuck = gate<void>();
    const { github, m } = machine({
      fetchGh: async ({ signal }) => {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        stuck.open();
        throw new UserError("the download failed (aborted)");
      },
    });
    m.gh = null;
    const done = github.connect();
    await settle();
    expect(github.state()?.kind).toBe("fetching");
    github.cancel();
    await stuck.waiting;
    await done;
    expect(github.state()).toEqual({ kind: "out" });
  });
});

describe("read", () => {
  test("no gh on the machine: nobody is signed in, and nothing is run", async () => {
    const { github, m } = machine();
    m.gh = null;
    await github.read();
    expect(github.state()).toEqual({ kind: "out" });
    expect(m.calls).toEqual([]);
  });

  test("a gh that was signed in already shows its account, and git's config is not touched", async () => {
    const { github, m } = machine();
    m.who = octocat;
    await github.read();
    expect(github.state()).toEqual(IN);
    expect(m.calls).toEqual(["user"]);
  });

  test("an account that shows an address on its profile gives that one, and one that shows none gives its private commit address", async () => {
    const { github, m } = machine();
    m.who = { ...octocat, email: "octocat@github.com" };
    await github.read();
    expect(github.state()).toEqual({ ...IN, email: "octocat@github.com" });
    m.who = octocat;
    await github.read(true);
    expect(github.state()).toEqual({ ...IN, email: "583231+octocat@users.noreply.github.com" });
  });

  test("asked at most once a minute, unless forced", async () => {
    const { github, m } = machine();
    await github.read();
    await github.read();
    expect(m.calls).toEqual(["user"]);
    m.now += 61_000;
    await github.read();
    expect(m.calls).toEqual(["user", "user"]);
    await github.read(true);
    expect(m.calls).toEqual(["user", "user", "user"]);
  });

  test("no answer changes nothing: an account stays, and so does a failure's reason", async () => {
    const { github, m } = machine();
    m.who = octocat;
    await github.read();
    m.who = { kind: "unknown" };
    await github.read(true);
    expect(github.state()).toEqual(IN);

    const other = machine({ loginMs: 5 });
    await other.github.connect();
    other.m.who = { kind: "unknown" };
    await other.github.read(true);
    expect(other.github.state()?.kind).toBe("failed");
    other.m.who = { kind: "out" };
    await other.github.read(true);
    expect(other.github.state()?.kind).toBe("failed");
    other.m.who = octocat;
    await other.github.read(true);
    expect(other.github.state()).toEqual(IN);
  });

  test("gh saying nobody is signed in turns the account away", async () => {
    const { github, m } = machine();
    m.who = octocat;
    await github.read();
    m.who = { kind: "out" };
    await github.read(true);
    expect(github.state()).toEqual({ kind: "out" });
  });

  test("while a sign-in runs it asks nothing and changes nothing", async () => {
    const { github, m } = machine();
    const done = github.connect();
    await settle();
    const before = m.calls.length;
    await github.read(true);
    expect(m.calls).toHaveLength(before);
    expect(github.state()?.kind).toBe("code");
    github.cancel();
    await done;
  });

  test("the gh Toyon fetched, signed in by a daemon that stopped before git was told: git is told", async () => {
    const { github, m } = machine();
    m.gh = OWNED;
    m.who = octocat;
    await github.read();
    expect(m.calls).toEqual(["user", "setup-git"]);
    m.now += 61_000;
    await github.read();
    expect(m.calls).toEqual(["user", "setup-git", "user"]);
  });
});

describe("signOut", () => {
  test("gh is signed out of the account shown", async () => {
    const { github, m } = machine();
    m.who = octocat;
    await github.read();
    await github.signOut();
    expect(github.state()).toEqual({ kind: "out" });
    expect(m.calls).toContain("logout octocat");
  });

  test("a gh holding a second account turns to it", async () => {
    const { github, m } = machine({
      logout: async () => {
        m.who = { kind: "in", login: "work", id: 9, name: null, email: null };
        return ok;
      },
    });
    m.who = octocat;
    await github.read();
    await github.signOut();
    expect(github.state()).toEqual({ kind: "in", login: "work", name: null, email: "9+work@users.noreply.github.com" });
  });

  test("a refusal is the person's to read, and the account stays shown", async () => {
    const { github, m } = machine({ logout: async () => failed("not logged in to github.com account octocat") });
    m.who = octocat;
    await github.read();
    await expect(github.signOut()).rejects.toThrow(
      new UserError("GitHub did not sign out: not logged in to github.com account octocat"),
    );
    expect(github.state()).toEqual(IN);
  });

  test("with nobody signed in it does nothing", async () => {
    const { github, m } = machine();
    await github.signOut();
    expect(m.calls).toEqual([]);
  });
});

describe("upgrade", () => {
  const fetching = (owned: string | null) => {
    const fetched: string[] = [];
    const { github } = machine({
      ownedVersion: async () => owned,
      fetchGh: async () => {
        fetched.push("fetch");
        return OWNED;
      },
    });
    return { github, fetched };
  };

  test("a fetched gh behind the pin is replaced", async () => {
    const { github, fetched } = fetching("1.0.0");
    await github.upgrade();
    expect(fetched).toEqual(["fetch"]);
  });

  test("one at the pin is left, and so is a machine Toyon fetched none for", async () => {
    const at = fetching("2.0.0");
    await at.github.upgrade();
    expect(at.fetched).toEqual([]);
    const none = fetching(null);
    await none.github.upgrade();
    expect(none.fetched).toEqual([]);
  });

  test("a fetch that fails leaves the old one and throws nothing", async () => {
    const { github } = machine({
      ownedVersion: async () => "1.0.0",
      fetchGh: async () => {
        throw new UserError("the download failed (503)");
      },
    });
    await github.upgrade();
  });
});

describe("a machine whose deploy gave it its GitHub access", () => {
  test("shows no state, asks gh nothing, and refuses a sign-in", async () => {
    const { github, m } = machine({ offered: false });
    expect(github.state()).toBeNull();
    await github.read(true);
    await github.upgrade();
    expect(m.calls).toEqual([]);
    expect(() => github.connect()).toThrow(new UserError("GitHub is set by the deploy on this machine"));
    await expect(github.signOut()).rejects.toThrow("set by the deploy");
  });
});
