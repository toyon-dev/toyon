// Where this machine stands with GitHub, and the sign-in that changes it. The sign-in is the
// GitHub CLI's own (git/ghAuth.ts), run by the daemon so that it belongs to no one shell: the
// person presses the button, leaves for a browser, and whichever shell they come back to shows
// where it got to. A machine with no `gh` is given one first (git/ghInstall.ts).
//
// An account is one a host: github.com's, and one on each company GitHub the machine is signed in
// to. gh holds them all, so the list is read from gh and never stored: a record of Toyon's own
// would only be a second answer that could disagree with it. One sign-in runs at a time,
// whichever host it is for.

import { resolve } from "node:path";
import {
  GITHUB_HOST,
  type GithubAccount,
  type GithubSignIn,
  type GithubState,
  githubName,
  noreplyEmail,
} from "@toyon/shared";
import { UserError } from "../core/errors.ts";
import type { Hub } from "../core/hub.ts";
import { log } from "../core/log.ts";
import type { GitResult } from "../git/exec.ts";
import type { GhHosts, GhUser } from "../git/ghAuth.ts";
import * as auth from "../git/ghAuth.ts";
import { assetMb, fetchGh, GH_PIN, type GhAsset, ghAsset, ownedGhVersion } from "../git/ghInstall.ts";

/** how long an answer about who is signed in stands before gh is asked again: every shell that
 * connects asks, and a phone waking up is a shell connecting */
const READ_EVERY_MS = 60_000;

/** GitHub's code lasts fifteen minutes; gh gives up on its own then, and this is for a gh that
 * does not */
const LOGIN_MS = 16 * 60_000;

export interface GithubDeps {
  hub: Hub;
  /** the daemon's own bin folder, last on its PATH: where a fetched gh lives */
  binDir: string;
  /** false on a machine whose deploy gave it its GitHub access: a sign-in there would put a
   * second token where agents can read it and shadow the deploy's in git's config */
  offered: boolean;
  /** where a name resolves on the daemon's PATH, as it stands at the call */
  which?: (name: string) => string | null;
  asset?: () => GhAsset | null;
  fetchGh?: (o: { binDir: string; signal: AbortSignal }) => Promise<string>;
  ownedVersion?: (binDir: string) => Promise<string | null>;
  /** the version a fetched gh should be */
  pinned?: string;
  /** the hosts gh holds an account for */
  hosts?: () => Promise<GhHosts>;
  login?: (o: {
    host: string;
    onCode: (code: string, url: string) => void;
    onWeb: () => void;
    signal: AbortSignal;
  }) => Promise<GitResult>;
  setupGit?: (host: string) => Promise<GitResult>;
  helperSet?: (host: string) => Promise<boolean>;
  user?: (host: string) => Promise<GhUser>;
  logout?: (host: string, login: string) => Promise<GitResult>;
  loginMs?: number;
  now?: () => number;
}

const REFUSED = "GitHub is set by the deploy on this machine";

const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "") ?? "";

/** github.com's first, then by host, one a host */
function ordered(accounts: GithubAccount[]): GithubAccount[] {
  return [...accounts].sort(
    (a, b) => Number(b.host === GITHUB_HOST) - Number(a.host === GITHUB_HOST) || a.host.localeCompare(b.host),
  );
}

export class GithubService {
  private d: Required<GithubDeps>;
  private current: GithubState = { accounts: [], signIn: null };
  /** the sign-in under way; null between them. `cancel` empties it before the run has unwound,
   * so the run tells it is no longer the one by its own signal. */
  private run: { promise: Promise<void>; stop: AbortController; host: string } | null = null;
  private reading: Promise<void> | null = null;
  private readAt = Number.NEGATIVE_INFINITY;

  constructor(deps: GithubDeps) {
    this.d = {
      which: (name) => Bun.which(name, { PATH: process.env.PATH ?? "" }),
      asset: ghAsset,
      fetchGh,
      ownedVersion: ownedGhVersion,
      pinned: GH_PIN.version,
      hosts: auth.hosts,
      login: auth.login,
      setupGit: auth.setupGit,
      helperSet: auth.helperSet,
      user: auth.user,
      logout: auth.logout,
      loginMs: LOGIN_MS,
      now: Date.now,
      ...deps,
    };
  }

  /** what a shell shows; null where the sign-in is not offered */
  state(): GithubState | null {
    return this.d.offered ? this.current : null;
  }

  private set(next: GithubState): void {
    if (JSON.stringify(next) === JSON.stringify(this.current)) return;
    this.current = next;
    this.d.hub.emit("githubChanged");
  }

  private step(signIn: GithubSignIn | null): void {
    this.set({ ...this.current, signIn });
  }

  /** The accounts as gh now has them. A failure is left where it is, except one for a host that
   * has an account after all: its reason is answered. A sign-in under way is not this's to touch. */
  private hold(accounts: GithubAccount[]): void {
    const { signIn } = this.current;
    const answered = signIn?.kind === "failed" && accounts.some((a) => a.host === signIn.host);
    this.set({ accounts: ordered(accounts), signIn: answered ? null : signIn });
  }

  /** The account a host answered with. The address is the one the account shows on its profile.
   * A github.com account that shows none gets GitHub's private commit address: the one address
   * GitHub takes a push under when the account refuses pushes that would expose an email. No
   * other host gives every account such an address, so there an account that shows none has
   * none. */
  private account(host: string, who: Extract<GhUser, { kind: "in" }>): GithubAccount {
    const email = who.email ?? (host === GITHUB_HOST ? noreplyEmail(who.id, who.login) : null);
    return { host, login: who.login, name: who.name, email };
  }

  /** whether the gh that runs here is the one Toyon fetched */
  private owned(): boolean {
    const file = this.d.which("gh");
    return file !== null && resolve(file) === resolve(this.d.binDir, "gh");
  }

  /** A gh Toyon fetched, with someone signed in to `host` and git not told about it: tell git.
   * That is the state a daemon stopped between the token and `setup-git` leaves, and it reads as
   * connected on a machine whose pushes fail. A gh of the person's own is left as they set it up. */
  private async mend(host: string): Promise<void> {
    if (!this.owned() || (await this.d.helperSet(host))) return;
    const r = await this.d.setupGit(host);
    if (!r.ok) log.warn("github", `gh auth setup-git for ${host} failed: ${firstLine(r.err)}`);
  }

  /** Ask gh which hosts it is signed in to and who as, unless that was asked within the minute or
   * a sign-in is running.
   *
   * No answer changes nothing. A host is dropped only when gh says nobody is signed in to it, or
   * no longer lists it: one that cannot be reached (a server behind a VPN, a laptop offline) keeps
   * its line. When gh cannot say which hosts it holds at all, github.com and the hosts already
   * shown are asked, and none is dropped for not being listed. */
  read(force = false): Promise<void> {
    if (!this.d.offered || this.run) return Promise.resolve();
    if (this.reading) return this.reading;
    if (!force && this.d.now() - this.readAt < READ_EVERY_MS) return Promise.resolve();
    this.readAt = this.d.now();
    this.reading = (async () => {
      if (this.d.which("gh") === null) return this.hold([]);
      const listed = await this.d.hosts();
      // a sign-in started while gh was answering: the state is its to set now
      if (this.run) return;
      const held = this.current.accounts;
      const logins = new Map(listed.kind === "list" ? listed.hosts.map((h) => [h.host, h.login]) : []);
      const ask = listed.kind === "list" ? [...logins.keys()] : [...new Set([GITHUB_HOST, ...held.map((a) => a.host)])];
      const answers = await Promise.all(ask.map(async (host) => ({ host, who: await this.d.user(host) })));
      if (this.run) return;
      const next: GithubAccount[] = [];
      for (const { host, who } of answers) {
        if (who.kind === "in") next.push(this.account(host, who));
        if (who.kind !== "unknown") continue;
        // the host did not answer: what was held for it stands, and a host gh lists that was
        // never reached is shown by the login gh has for it
        const was = this.current.accounts.find((a) => a.host === host);
        const login = logins.get(host);
        if (was) next.push(was);
        else if (login) next.push({ host, login, name: null, email: null });
      }
      this.hold(next);
      for (const { host, who } of answers) if (who.kind === "in") await this.mend(host);
    })().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  /** Sign in to `host`. One run at a time: a press while one is under way joins it, whichever
   * host it is for, and the shell disables its controls meanwhile. The promise settles when the
   * run has ended, however it ended, and never rejects: what went wrong is the `failed` step,
   * said where the person pressed. */
  connect(host: string = GITHUB_HOST): Promise<void> {
    if (!this.d.offered) throw new UserError(REFUSED);
    if (this.run) return this.run.promise;
    const stop = new AbortController();
    const run = { stop, host, promise: Promise.resolve() };
    run.promise = this.signIn(host, stop.signal)
      .catch((e: unknown) => {
        if (stop.signal.aborted) return;
        if (!(e instanceof UserError)) log.warn("github", `sign-in to ${host} failed`, e);
        this.step({ kind: "failed", host, why: e instanceof Error ? e.message : String(e) });
      })
      .finally(() => {
        if (this.run === run) this.run = null;
      });
    this.run = run;
    return run.promise;
  }

  /** the host answered for an account: it joins the others, and the sign-in is over */
  private admit(host: string, who: Extract<GhUser, { kind: "in" }>): void {
    const others = this.current.accounts.filter((a) => a.host !== host);
    this.set({ accounts: ordered([...others, this.account(host, who)]), signIn: null });
  }

  private async signIn(host: string, taken: AbortSignal): Promise<void> {
    const failed = (why: string) => this.step({ kind: "failed", host, why });
    if (this.d.which("gh") === null) {
      const asset = this.d.asset();
      if (asset) this.step({ kind: "fetching", host, mb: assetMb(asset) });
      await this.d.fetchGh({ binDir: this.d.binDir, signal: taken });
      if (taken.aborted) return;
    }
    this.step({ kind: "starting", host });
    const already = await this.d.user(host);
    if (taken.aborted) return;
    if (already.kind === "in") {
      this.admit(host, already);
      await this.mend(host);
      return;
    }
    const bound = AbortSignal.timeout(this.d.loginMs);
    // gh fell back to the sign-in that needs a browser on this machine: stopped, and said
    const noCode = new AbortController();
    const r = await this.d.login({
      host,
      signal: AbortSignal.any([taken, bound, noCode.signal]),
      onCode: (code, url) => {
        if (!taken.aborted) this.step({ kind: "code", host, code, url });
      },
      onWeb: () => noCode.abort(),
    });
    if (taken.aborted) return;
    if (noCode.signal.aborted) {
      return failed(`its server is too old for this sign-in. Run gh auth login --hostname ${host} in a terminal.`);
    }
    if (bound.aborted) return failed("the code ran out");
    if (!r.ok) return failed(auth.whyFailed(r.err, host));
    // the token is stored from here on, and gh works without git being told: a refusal is
    // logged, and `mend` tries again at the next read
    const told = await this.d.setupGit(host);
    if (!told.ok) log.warn("github", `gh auth setup-git for ${host} failed: ${firstLine(told.err)}`);
    const who = await this.d.user(host);
    if (taken.aborted) return;
    this.readAt = this.d.now();
    if (who.kind === "in") this.admit(host, who);
    else failed(`it signed in, and then ${githubName(host)} stopped answering`);
  }

  /** Take back the sign-in under way: its gh is stopped, and the next press starts another. With
   * none under way, a failure's line is put away. */
  cancel(): void {
    const run = this.run;
    if (run) {
      this.run = null;
      run.stop.abort();
    }
    this.step(null);
  }

  /** Sign gh out of the account it holds on `host`. A sign-in to another host goes on. gh may
   * hold a second account there and turn to it, so the hosts are read again after: once a read
   * already out has come back, since it may have asked before the sign-out and would put the
   * account back. */
  async signOut(host: string): Promise<void> {
    if (!this.d.offered) throw new UserError(REFUSED);
    if (this.run?.host === host) this.cancel();
    const account = this.current.accounts.find((a) => a.host === host);
    if (!account) return;
    const r = await this.d.logout(host, account.login);
    if (!r.ok) {
      throw new UserError(`${githubName(host)} did not sign out: ${firstLine(r.err) || "gh did not say why"}`);
    }
    this.set({ ...this.current, accounts: this.current.accounts.filter((a) => a.host !== host) });
    if (this.reading) await this.reading;
    await this.read(true);
  }

  /** A gh Toyon fetched is replaced when the pin has moved: it holds a token, and would
   * otherwise stay on the version of the day someone pressed the button. A gh of the person's
   * own is theirs to update. */
  async upgrade(): Promise<void> {
    if (!this.d.offered) return;
    const has = await this.d.ownedVersion(this.d.binDir);
    if (has === null || has === this.d.pinned) return;
    try {
      await this.d.fetchGh({ binDir: this.d.binDir, signal: new AbortController().signal });
      log.info("github", `gh ${has} replaced by ${this.d.pinned}`);
    } catch (e) {
      log.warn("github", `gh stays at ${has}; ${this.d.pinned} could not be fetched`, e);
    }
  }
}
