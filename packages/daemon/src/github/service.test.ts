import { describe, expect, test } from "bun:test";
import type { GithubAccount, GithubState } from "@toyon/shared";
import { UserError } from "../core/errors.ts";
import { Hub } from "../core/hub.ts";
import type { GitResult } from "../git/exec.ts";
import type { GhHosts, GhUser } from "../git/ghAuth.ts";
import { type GithubDeps, GithubService } from "./service.ts";

const BIN = "/home/.toyon/bin";
const OWNED = `${BIN}/gh`;
const THEIRS = "/opt/homebrew/bin/gh";
const GH = "github.com";
const WORK = "github.acme.com";
const ok: GitResult = { ok: true, out: "", err: "", exit: 0 };
const failed = (err: string): GitResult => ({ ok: false, out: "", err, exit: 1 });
type In = Extract<GhUser, { kind: "in" }>;
const octocat: In = { kind: "in", login: "octocat", id: 583231, name: "The Octocat", email: null };
const ada: In = { kind: "in", login: "ada", id: 7, name: "Ada Lovelace", email: null };
/** a github.com account that shows no address commits under its private one */
const OCTOCAT: GithubAccount = {
  host: GH,
  login: "octocat",
  name: "The Octocat",
  email: "583231+octocat@users.noreply.github.com",
};
/** a company's account has no such address: the public one, and this account shows none */
const ADA: GithubAccount = { host: WORK, login: "ada", name: "Ada Lovelace", email: null };
const code = (host: string) =>
  ({ kind: "code", host, code: "WDJB-MJHT", url: `https://${host}/login/device` }) as const;

/** a gate a fake waits at, opened by the test */
function gate<T>() {
  let open!: (v: T) => void;
  const waiting = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { waiting, open };
}

/** A machine as the service sees it: which gh there is, who gh is signed in as on each host, and
 * a sign-in that prints its code and then waits on the test, as the real one waits on a browser. */
function machine(over: Partial<GithubDeps> = {}) {
  const hub = new Hub();
  const seen: GithubState[] = [];
  const m = {
    /** where `gh` is on PATH; null on a machine with none */
    gh: THEIRS as string | null,
    /** who gh holds for each host: absent is nobody */
    who: new Map<string, GhUser>(),
    /** what gh says when asked which hosts it holds; null is the list worked out from `who` */
    listing: null as GhHosts | null,
    /** the hosts whose git setting names gh */
    helpers: new Set<string>(),
    now: 1_000_000,
    calls: [] as string[],
    /** how the sign-in under way ends, when the test says so */
    browser: gate<GitResult>(),
    /** who the host answers as once that sign-in is approved */
    approves: octocat as In,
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
    hosts: async () => {
      m.calls.push("hosts");
      if (m.listing) return m.listing;
      const hosts = [...m.who].flatMap(([host, who]) => (who.kind === "in" ? [{ host, login: who.login }] : []));
      return { kind: "list", hosts };
    },
    login: async ({ host, onCode, signal }) => {
      m.calls.push(`login ${host}`);
      onCode("WDJB-MJHT", `https://${host}/login/device`);
      const stopped = new Promise<GitResult>((resolve) => {
        signal.addEventListener("abort", () => resolve({ ok: false, out: "", err: "", exit: "SIGTERM" }), {
          once: true,
        });
      });
      const r = await Promise.race([m.browser.waiting, stopped]);
      // gh has stored the token by the time it exits 0
      if (r.ok) m.who.set(host, m.approves);
      return r;
    },
    setupGit: async (host) => {
      m.calls.push(`setup-git ${host}`);
      m.helpers.add(host);
      return ok;
    },
    helperSet: async (host) => m.helpers.has(host),
    user: async (host) => {
      m.calls.push(`user ${host}`);
      return m.who.get(host) ?? { kind: "out" };
    },
    logout: async (host, login) => {
      m.calls.push(`logout ${host} ${login}`);
      m.who.delete(host);
      return ok;
    },
    now: () => m.now,
    ...over,
  });
  hub.on("githubChanged", () => {
    const s = github.state();
    if (s) seen.push(s);
  });
  /** the next sign-in waits on a gate of its own */
  const again = () => {
    m.browser = gate<GitResult>();
  };
  return { github, m, hub, again };
}

/** let what is already resolved run */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const steps = (seen: GithubState[]) => seen.map((s) => s.signIn?.kind ?? (s.accounts.length ? "in" : "out"));

describe("connect", () => {
  test("a machine with no gh: fetched, a code asked for and shown, then signed in and git told", async () => {
    const { github, m } = machine();
    m.gh = null;
    const done = github.connect();
    await settle();
    expect(m.seen.map((s) => s.signIn)).toEqual([
      { kind: "fetching", host: GH, mb: 14 },
      { kind: "starting", host: GH },
      code(GH),
    ]);
    m.browser.open(ok);
    await done;
    expect(github.state()).toEqual({ accounts: [OCTOCAT], signIn: null });
    expect(m.calls).toEqual(["fetch", `user ${GH}`, `login ${GH}`, `setup-git ${GH}`, `user ${GH}`]);
  });

  test("a machine with a gh of its own fetches nothing", async () => {
    const { github, m } = machine();
    const done = github.connect();
    await settle();
    expect(steps(m.seen)).toEqual(["starting", "code"]);
    m.browser.open(ok);
    await done;
    expect(m.calls).toEqual([`user ${GH}`, `login ${GH}`, `setup-git ${GH}`, `user ${GH}`]);
  });

  test("a press while one runs joins it, whichever host it is for", async () => {
    const { github, m } = machine();
    const first = github.connect();
    expect(github.connect()).toBe(first);
    expect(github.connect(WORK)).toBe(first);
    await settle();
    m.browser.open(ok);
    await first;
    expect(m.calls.filter((c) => c.startsWith("login"))).toEqual([`login ${GH}`]);
  });

  test("a gh that was signed in all along: no sign-in, and git's config is left as its owner set it", async () => {
    const { github, m } = machine();
    m.who.set(GH, octocat);
    await github.connect();
    expect(github.state()).toEqual({ accounts: [OCTOCAT], signIn: null });
    expect(m.calls).toEqual([`user ${GH}`]);
  });

  test("the gh Toyon fetched, signed in with git never told: git is told", async () => {
    const { github, m } = machine();
    m.gh = OWNED;
    m.who.set(GH, octocat);
    await github.connect();
    expect(m.calls).toEqual([`user ${GH}`, `setup-git ${GH}`]);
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
    expect(github.state()?.signIn).toEqual({ kind: "failed", host: GH, why: "the download failed (503)" });
    fail = false;
    const again = github.connect();
    await settle();
    expect(github.state()?.signIn?.kind).toBe("code");
    m.browser.open(ok);
    await again;
    expect(github.state()).toEqual({ accounts: [OCTOCAT], signIn: null });
  });

  test("a sign-in turned down is said in words, and git is not told", async () => {
    const { github, m } = machine();
    const done = github.connect();
    await settle();
    m.browser.open(
      failed("failed to authenticate via web browser: The authorization request was denied. (access_denied)"),
    );
    await done;
    expect(github.state()?.signIn).toEqual({ kind: "failed", host: GH, why: "the sign-in was cancelled on GitHub" });
    expect(m.calls).not.toContain(`setup-git ${GH}`);
  });

  test("a gh that never gives up is stopped at the bound, as a code that ran out", async () => {
    const { github } = machine({ loginMs: 5 });
    await github.connect();
    expect(github.state()?.signIn).toEqual({ kind: "failed", host: GH, why: "the code ran out" });
  });

  test("git refusing to be told does not undo a sign-in", async () => {
    const { github, m } = machine({ setupGit: async () => failed("could not lock config file") });
    const done = github.connect();
    await settle();
    m.browser.open(ok);
    await done;
    expect(github.state()).toEqual({ accounts: [OCTOCAT], signIn: null });
  });

  test("the host going quiet right after the sign-in is said, and the next press finds the account", async () => {
    let quiet = false;
    const { github, m } = machine({
      user: async (host) => (quiet ? { kind: "unknown" } : (m.who.get(host) ?? { kind: "out" })),
    });
    const done = github.connect();
    await settle();
    // the token is stored, and the read that follows gets no answer
    quiet = true;
    m.browser.open(ok);
    await done;
    expect(github.state()?.signIn).toEqual({
      kind: "failed",
      host: GH,
      why: "it signed in, and then GitHub stopped answering",
    });
    quiet = false;
    await github.connect();
    expect(github.state()).toEqual({ accounts: [OCTOCAT], signIn: null });
  });
});

describe("a company's GitHub", () => {
  test("is signed in to by its name, beside github.com's account, which stays first", async () => {
    const { github, m } = machine();
    m.who.set(GH, octocat);
    await github.read();
    m.approves = ada;
    const done = github.connect(WORK);
    await settle();
    // the account already there is shown throughout
    expect(github.state()).toEqual({ accounts: [OCTOCAT], signIn: code(WORK) });
    m.browser.open(ok);
    await done;
    expect(github.state()).toEqual({ accounts: [OCTOCAT, ADA], signIn: null });
    expect(m.calls.slice(2)).toEqual([`user ${WORK}`, `login ${WORK}`, `setup-git ${WORK}`, `user ${WORK}`]);
  });

  test("an account that shows an address on its profile gives that one, and a github.com one that shows none gives its private commit address", async () => {
    const { github, m } = machine();
    m.who.set(GH, { ...octocat, email: "octocat@github.com" });
    await github.read();
    expect(github.state()?.accounts).toEqual([{ ...OCTOCAT, email: "octocat@github.com" }]);
    m.who.set(GH, octocat);
    await github.read(true);
    expect(github.state()?.accounts).toEqual([OCTOCAT]);
  });

  test("on a company's GitHub an account that shows no address has none, since only github.com gives one", async () => {
    const { github, m } = machine();
    m.who.set(WORK, ada);
    m.who.set(GH, octocat);
    await github.read();
    expect(github.state()?.accounts).toEqual([OCTOCAT, ADA]);
    // one that shows an address gives it, as on github.com
    m.who.set(WORK, { ...ada, email: "ada@acme.com" });
    await github.read(true);
    expect(github.state()?.accounts).toEqual([OCTOCAT, { ...ADA, email: "ada@acme.com" }]);
  });

  test("a server with no code sign-in is said at once, and gh is stopped", async () => {
    let stopped = false;
    const { github, m } = machine({
      login: ({ onWeb, signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            stopped = true;
            resolve({ ok: false, out: "", err: "", exit: "SIGTERM" });
          });
          onWeb();
        }),
    });
    await github.connect(WORK);
    expect(stopped).toBe(true);
    expect(github.state()?.signIn).toEqual({
      kind: "failed",
      host: WORK,
      why: `its server is too old for this sign-in. Run gh auth login --hostname ${WORK} in a terminal.`,
    });
    expect(m.calls).not.toContain(`setup-git ${WORK}`);
  });

  test("a sign-in turned down there names it", async () => {
    const { github, m } = machine();
    const done = github.connect(WORK);
    await settle();
    m.browser.open(failed("failed to authenticate via web browser: denied (access_denied)"));
    await done;
    expect(github.state()?.signIn).toMatchObject({ host: WORK, why: `the sign-in was cancelled on ${WORK}` });
  });
});

describe("a failure's line", () => {
  test("stays through a read that finds another host's account, and goes when its own host connects", async () => {
    const { github, m, again } = machine({ loginMs: 5 });
    await github.connect(WORK);
    expect(github.state()?.signIn).toMatchObject({ kind: "failed", host: WORK });
    m.who.set(GH, octocat);
    await github.read(true);
    expect(github.state()).toMatchObject({ accounts: [OCTOCAT], signIn: { kind: "failed", host: WORK } });
    // gh is signed in to it after all, in a terminal: the reason is answered
    again();
    m.who.set(WORK, ada);
    await github.read(true);
    expect(github.state()).toEqual({ accounts: [OCTOCAT, ADA], signIn: null });
  });

  test("stays when gh says nobody is signed in, and when gh says nothing", async () => {
    const { github, m } = machine({ loginMs: 5 });
    await github.connect();
    await github.read(true);
    expect(github.state()?.signIn?.kind).toBe("failed");
    m.listing = { kind: "unknown" };
    await github.read(true);
    expect(github.state()?.signIn?.kind).toBe("failed");
  });

  test("is put away by cancel, with nothing running", async () => {
    const { github } = machine({ loginMs: 5 });
    await github.connect();
    github.cancel();
    expect(github.state()).toEqual({ accounts: [], signIn: null });
  });
});

describe("cancel", () => {
  test("stops the gh that is waiting, and the next press starts a new sign-in", async () => {
    const { github, m } = machine();
    const first = github.connect();
    await settle();
    expect(github.state()?.signIn?.kind).toBe("code");
    github.cancel();
    expect(github.state()).toEqual({ accounts: [], signIn: null });
    await first;
    expect(github.state()).toEqual({ accounts: [], signIn: null });
    const second = github.connect();
    expect(second).not.toBe(first);
    await settle();
    expect(m.calls.filter((c) => c.startsWith("login"))).toHaveLength(2);
    m.browser.open(ok);
    await second;
    expect(github.state()).toEqual({ accounts: [OCTOCAT], signIn: null });
  });

  test("leaves the accounts already there", async () => {
    const { github, m } = machine();
    m.who.set(GH, octocat);
    await github.read();
    const done = github.connect(WORK);
    await settle();
    github.cancel();
    await done;
    expect(github.state()).toEqual({ accounts: [OCTOCAT], signIn: null });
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
    expect(github.state()?.signIn?.kind).toBe("fetching");
    github.cancel();
    await stuck.waiting;
    await done;
    expect(github.state()).toEqual({ accounts: [], signIn: null });
  });
});

describe("read", () => {
  test("no gh on the machine: nobody is signed in, and nothing is run", async () => {
    const { github, m } = machine();
    m.gh = null;
    await github.read();
    expect(github.state()).toEqual({ accounts: [], signIn: null });
    expect(m.calls).toEqual([]);
  });

  test("every host gh holds an account for is shown, and git's config is not touched", async () => {
    const { github, m } = machine();
    m.who.set(WORK, ada);
    m.who.set(GH, octocat);
    await github.read();
    expect(github.state()).toEqual({ accounts: [OCTOCAT, ADA], signIn: null });
    expect(m.calls).toEqual(["hosts", `user ${WORK}`, `user ${GH}`]);
  });

  test("asked at most once a minute, unless forced", async () => {
    const { github, m } = machine();
    await github.read();
    await github.read();
    expect(m.calls).toEqual(["hosts"]);
    m.now += 61_000;
    await github.read();
    expect(m.calls).toEqual(["hosts", "hosts"]);
    await github.read(true);
    expect(m.calls).toEqual(["hosts", "hosts", "hosts"]);
  });

  test("a host that cannot be reached keeps its line: behind a VPN, or offline", async () => {
    const { github, m } = machine();
    m.who.set(GH, octocat);
    m.who.set(WORK, ada);
    await github.read();
    // gh still lists it, and the host itself gives no answer
    m.listing = {
      kind: "list",
      hosts: [
        { host: GH, login: "octocat" },
        { host: WORK, login: "ada" },
      ],
    };
    m.who.set(WORK, { kind: "unknown" });
    await github.read(true);
    expect(github.state()?.accounts).toEqual([OCTOCAT, ADA]);
  });

  test("a host never reached since the daemon started is shown by the login gh has for it", async () => {
    const { github, m } = machine();
    m.listing = { kind: "list", hosts: [{ host: WORK, login: "ada" }] };
    m.who.set(WORK, { kind: "unknown" });
    await github.read();
    expect(github.state()?.accounts).toEqual([{ host: WORK, login: "ada", name: null, email: null }]);
  });

  test("gh saying nobody is signed in to a host, or no longer listing it, turns that account away", async () => {
    const { github, m } = machine();
    m.who.set(GH, octocat);
    m.who.set(WORK, ada);
    await github.read();
    m.who.set(WORK, { kind: "out" });
    m.listing = {
      kind: "list",
      hosts: [
        { host: GH, login: "octocat" },
        { host: WORK, login: "ada" },
      ],
    };
    await github.read(true);
    expect(github.state()?.accounts).toEqual([OCTOCAT]);
    m.listing = { kind: "list", hosts: [] };
    await github.read(true);
    expect(github.state()?.accounts).toEqual([]);
  });

  test("gh giving no list at all drops nothing: the hosts shown, and github.com, are asked", async () => {
    for (const kind of ["unknown", "unsupported"] as const) {
      const { github, m } = machine();
      m.who.set(WORK, ada);
      await github.read();
      m.listing = { kind };
      m.who.set(GH, octocat);
      m.calls.length = 0;
      await github.read(true);
      expect(m.calls).toEqual(["hosts", `user ${GH}`, `user ${WORK}`]);
      expect(github.state()?.accounts).toEqual([OCTOCAT, ADA]);
    }
  });

  test("while a sign-in runs it asks nothing and changes nothing", async () => {
    const { github, m } = machine();
    const done = github.connect();
    await settle();
    const before = m.calls.length;
    await github.read(true);
    expect(m.calls).toHaveLength(before);
    expect(github.state()?.signIn?.kind).toBe("code");
    github.cancel();
    await done;
  });

  test("the gh Toyon fetched, signed in by a daemon that stopped before git was told: git is told, a host at a time", async () => {
    const { github, m } = machine();
    m.gh = OWNED;
    m.who.set(GH, octocat);
    m.who.set(WORK, ada);
    m.helpers.add(GH);
    await github.read();
    expect(m.calls.filter((c) => c.startsWith("setup-git"))).toEqual([`setup-git ${WORK}`]);
    m.now += 61_000;
    await github.read();
    expect(m.calls.filter((c) => c.startsWith("setup-git"))).toHaveLength(1);
  });
});

describe("signOut", () => {
  test("gh is signed out of that host's account, and the other host's stays", async () => {
    const { github, m } = machine();
    m.who.set(GH, octocat);
    m.who.set(WORK, ada);
    await github.read();
    await github.signOut(WORK);
    expect(github.state()).toEqual({ accounts: [OCTOCAT], signIn: null });
    expect(m.calls).toContain(`logout ${WORK} ada`);
  });

  test("a gh holding a second account on the host turns to it", async () => {
    const { github, m } = machine({
      logout: async (host) => {
        m.who.set(host, { kind: "in", login: "work", id: 9, name: null, email: null });
        return ok;
      },
    });
    m.who.set(GH, octocat);
    await github.read();
    await github.signOut(GH);
    expect(github.state()?.accounts).toEqual([
      { host: GH, login: "work", name: null, email: "9+work@users.noreply.github.com" },
    ]);
  });

  test("a read that asked before the sign-out does not put the account back", async () => {
    const asked = gate<void>();
    const answer = gate<GhUser>();
    let slow = false;
    const { github, m } = machine({
      user: async (host) => {
        if (!slow) return m.who.get(host) ?? { kind: "out" };
        slow = false;
        asked.open();
        return answer.waiting;
      },
    });
    m.who.set(GH, octocat);
    await github.read();
    slow = true;
    const reading = github.read(true);
    await asked.waiting;
    const out = github.signOut(GH);
    // the answer from before the sign-out arrives after it
    answer.open(octocat);
    await Promise.all([reading, out]);
    expect(github.state()?.accounts).toEqual([]);
  });

  test("a sign-in to another host goes on", async () => {
    const { github, m } = machine();
    m.who.set(GH, octocat);
    await github.read();
    m.approves = ada;
    const done = github.connect(WORK);
    await settle();
    await github.signOut(GH);
    expect(github.state()).toEqual({ accounts: [], signIn: code(WORK) });
    m.browser.open(ok);
    await done;
    expect(github.state()).toEqual({ accounts: [ADA], signIn: null });
  });

  test("a refusal is the person's to read, and the account stays shown", async () => {
    const { github, m } = machine({ logout: async () => failed("not logged in to github.com account octocat") });
    m.who.set(GH, octocat);
    await github.read();
    await expect(github.signOut(GH)).rejects.toThrow(
      new UserError("GitHub did not sign out: not logged in to github.com account octocat"),
    );
    expect(github.state()?.accounts).toEqual([OCTOCAT]);
  });

  test("of a host nobody is signed in to, it does nothing", async () => {
    const { github, m } = machine();
    await github.signOut(WORK);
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
    await expect(github.signOut(GH)).rejects.toThrow("set by the deploy");
  });
});
