// Where this machine stands with GitHub, and the sign-in that changes it. The sign-in is the
// GitHub CLI's own (git/ghAuth.ts), run by the daemon so that it belongs to no one shell: the
// person presses the button, leaves for a browser, and whichever shell they come back to shows
// where it got to. A machine with no `gh` is given one first (git/ghInstall.ts).
//
// The state is kept in memory and read again from gh, never stored: gh holds the account, and a
// record of Toyon's own would only be a second answer that could disagree with it.

import { resolve } from "node:path";
import { type GithubState, noreplyEmail } from "@toyon/shared";
import { UserError } from "../core/errors.ts";
import type { Hub } from "../core/hub.ts";
import { log } from "../core/log.ts";
import type { GitResult } from "../git/exec.ts";
import type { GhUser } from "../git/ghAuth.ts";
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
  login?: (o: { onCode: (code: string, url: string) => void; signal: AbortSignal }) => Promise<GitResult>;
  setupGit?: () => Promise<GitResult>;
  helperSet?: () => Promise<boolean>;
  user?: () => Promise<GhUser>;
  logout?: (login: string) => Promise<GitResult>;
  loginMs?: number;
  now?: () => number;
}

const REFUSED = "GitHub is set by the deploy on this machine";

const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "") ?? "";

export class GithubService {
  private d: Required<GithubDeps>;
  private current: GithubState = { kind: "out" };
  /** the sign-in under way; null between them. `cancel` empties it before the run has unwound,
   * so the run tells it is no longer the one by its own signal. */
  private run: { promise: Promise<void>; stop: AbortController } | null = null;
  private reading: Promise<void> | null = null;
  private readAt = Number.NEGATIVE_INFINITY;

  constructor(deps: GithubDeps) {
    this.d = {
      which: (name) => Bun.which(name, { PATH: process.env.PATH ?? "" }),
      asset: ghAsset,
      fetchGh,
      ownedVersion: ownedGhVersion,
      pinned: GH_PIN.version,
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

  /** The address is the one the account shows on its profile. An account that shows none gets
   * GitHub's private commit address: the one address GitHub takes a push under when the account
   * refuses pushes that would expose an email. */
  private signedIn(who: Extract<GhUser, { kind: "in" }>): GithubState {
    return { kind: "in", login: who.login, name: who.name, email: who.email ?? noreplyEmail(who.id, who.login) };
  }

  /** whether the gh that runs here is the one Toyon fetched */
  private owned(): boolean {
    const file = this.d.which("gh");
    return file !== null && resolve(file) === resolve(this.d.binDir, "gh");
  }

  /** A gh Toyon fetched, with someone signed in and git not told about it: tell git. That is the
   * state a daemon stopped between the token and `setup-git` leaves, and it reads as connected
   * on a machine whose pushes fail. A gh of the person's own is left as they set it up. */
  private async mend(): Promise<void> {
    if (!this.owned() || (await this.d.helperSet())) return;
    const r = await this.d.setupGit();
    if (!r.ok) log.warn("github", `gh auth setup-git failed: ${firstLine(r.err)}`);
  }

  /** Ask gh who is signed in, unless that was asked within the minute or a sign-in is running.
   * No answer (no network, a slow GitHub) changes nothing: only gh saying nobody is signed in
   * turns an account away. A failed sign-in's reason stays until an account replaces it. */
  read(force = false): Promise<void> {
    if (!this.d.offered || this.run) return Promise.resolve();
    if (this.reading) return this.reading;
    if (!force && this.d.now() - this.readAt < READ_EVERY_MS) return Promise.resolve();
    this.readAt = this.d.now();
    this.reading = (async () => {
      const out = () => {
        if (this.current.kind !== "failed") this.set({ kind: "out" });
      };
      if (this.d.which("gh") === null) return out();
      const who = await this.d.user();
      // a sign-in started while gh was answering: the state is its to set now
      if (this.run) return;
      if (who.kind === "out") return out();
      if (who.kind !== "in") return;
      this.set(this.signedIn(who));
      await this.mend();
    })().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  /** Sign in. One run at a time: a second press while one is under way joins it. The promise
   * settles when the run has ended, however it ended, and never rejects: what went wrong is the
   * `failed` state, said where the person pressed. */
  connect(): Promise<void> {
    if (!this.d.offered) throw new UserError(REFUSED);
    if (this.run) return this.run.promise;
    const stop = new AbortController();
    const run = { stop, promise: Promise.resolve() };
    run.promise = this.signIn(stop.signal)
      .catch((e: unknown) => {
        if (stop.signal.aborted) return;
        if (!(e instanceof UserError)) log.warn("github", "sign-in failed", e);
        this.set({ kind: "failed", why: e instanceof Error ? e.message : String(e) });
      })
      .finally(() => {
        if (this.run === run) this.run = null;
      });
    this.run = run;
    return run.promise;
  }

  private async signIn(taken: AbortSignal): Promise<void> {
    if (this.d.which("gh") === null) {
      const asset = this.d.asset();
      if (asset) this.set({ kind: "fetching", mb: assetMb(asset) });
      await this.d.fetchGh({ binDir: this.d.binDir, signal: taken });
      if (taken.aborted) return;
    }
    this.set({ kind: "starting" });
    const already = await this.d.user();
    if (taken.aborted) return;
    if (already.kind === "in") {
      this.set(this.signedIn(already));
      await this.mend();
      return;
    }
    const bound = AbortSignal.timeout(this.d.loginMs);
    const r = await this.d.login({
      signal: AbortSignal.any([taken, bound]),
      onCode: (code, url) => {
        if (!taken.aborted) this.set({ kind: "code", code, url });
      },
    });
    if (taken.aborted) return;
    if (bound.aborted) return this.set({ kind: "failed", why: "the code ran out" });
    if (!r.ok) return this.set({ kind: "failed", why: auth.whyFailed(r.err) });
    // the token is stored from here on, and gh works without git being told: a refusal is
    // logged, and `mend` tries again at the next read
    const told = await this.d.setupGit();
    if (!told.ok) log.warn("github", `gh auth setup-git failed: ${firstLine(told.err)}`);
    const who = await this.d.user();
    if (taken.aborted) return;
    this.readAt = this.d.now();
    this.set(
      who.kind === "in"
        ? this.signedIn(who)
        : { kind: "failed", why: "it signed in, and then GitHub stopped answering" },
    );
  }

  /** Take back the sign-in under way: its gh is stopped, and the next press starts another. */
  cancel(): void {
    const run = this.run;
    if (!run) return;
    this.run = null;
    run.stop.abort();
    this.set({ kind: "out" });
  }

  /** Sign gh out of the account it holds here. gh may hold a second account and turn to it, so
   * who is signed in is read again after. */
  async signOut(): Promise<void> {
    if (!this.d.offered) throw new UserError(REFUSED);
    this.cancel();
    if (this.current.kind !== "in") return;
    const r = await this.d.logout(this.current.login);
    if (!r.ok) throw new UserError(`GitHub did not sign out: ${firstLine(r.err) || "gh did not say why"}`);
    this.set({ kind: "out" });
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
