// An agent's own page of a preview. Its `screenshot` and `press` tools act on a second frame on
// the worktree's preview, which the tab keeps where nobody sees it, and never on the frame the
// person has: an agent goes to pages, types and clicks while the person is using theirs, and a
// preview that moved or took a key under a hand is one nobody can use beside an agent.
//
// Only a picture puts the page up. A press is made on the page the agent was last shown, so one
// asked for with no page up is refused: a page put up for it would be one the agent has not seen.
//
// The page stays up while the worktree's turn runs, since what an agent typed into it is state the
// next press depends on, and for a while after its last ask and the turn's end. It comes down
// when the worktree sleeps or its command starts over: a page that polls would keep the first
// awake, and the second leaves it showing what the old process served.

import { AGENT_FRAME, PRESS_NO_PAGE } from "@toyon/shared";
import { NOT_LOADED } from "./hold.ts";

/** whether a frame's key names an agent's own page (a worktree's own frame goes by the worktree) */
export const isAgentPage = (key: string): boolean => key.startsWith(AGENT_FRAME);

/** how long a page has to say it loaded, put up or sent somewhere: a server already running
 * answers in a moment, and a route that compiles first takes a few seconds */
const LOAD_WAIT_MS = 8000;
/** how long a page nobody asks anything of stays up once its turn is over: the clock a frame of
 * a row nobody looks at comes down on */
const IDLE_MS = 2 * 60_000;
/** how many are up in one tab: each is a page the browser keeps laid out and running */
const MAX_PAGES = 4;

/** an agent's page as the centre mounts it: the worktree it is of, the key its frame is mounted
 * and heard under, and the page it opens at, as a path on the preview */
export interface AgentFrame {
  id: string;
  key: string;
  path: string;
}

/** A page that was sent somewhere and never said it arrived. Where it is now is not known, so
 * the ask it was for cannot be handed to another tab, which would put a second page up. */
export class PageLost extends Error {}

/** no page of the agent's own is up for that worktree in this tab */
export class NoPage extends Error {
  constructor() {
    super(PRESS_NO_PAGE);
  }
}

export interface AgentPageDeps {
  /** why this tab can put up no page of that worktree, or null when it can */
  refuse: (id: string) => string | null;
  /** the frames to keep mounted, whole, each time the set changes */
  put: (frames: readonly AgentFrame[]) => void;
  /** send a page that is up to a path, or load the page it is on again when there is none */
  go: (key: string, path: string | null) => void;
  waitMs?: number;
  idleMs?: number;
  max?: number;
}

export interface AgentPages {
  /** the worktree's page and the page it is on (path, query and hash), or null when none is up */
  at(id: string): { key: string; path: string } | null;
  /** The worktree's page, kept for as long as `run` takes. Put up when there is none, at `path`
   * or else where `fallback` says; one that is up is sent to `path` when one is given, and loads
   * again when it is already there. `opened` says it was put up for this. Rejects with the reason
   * when this tab can hold no page of the worktree or the page never loads. */
  open<T>(
    id: string,
    path: string | null,
    fallback: () => string,
    run: (key: string, opened: boolean) => Promise<T>,
  ): Promise<T>;
  /** The same for a page that must already be up: rejects with `NoPage` when none is. */
  on<T>(id: string, run: (key: string) => Promise<T>): Promise<T>;
  /** a frame's page said it loaded, or went to another page of its own: where it is now */
  arrived(key: string, path: string): void;
  /** a frame loaded something with no Toyon script in it: nothing there will answer */
  dead(key: string): void;
  /** whether the worktree's turn is running: a page is kept for as long as it is */
  turn(id: string, running: boolean): void;
  /** take the worktree's page down: it sleeps, its command started over, it is gone */
  drop(id: string): void;
}

interface Page extends AgentFrame {
  /** where its page is now */
  page: string;
  /** a page has loaded in it */
  ready: boolean;
  dead: boolean;
  /** asks under way on it */
  busy: number;
  /** a count that orders the pages by when each was last asked */
  asked: number;
  idle: ReturnType<typeof setTimeout> | null;
}

export function createAgentPages(d: AgentPageDeps): AgentPages {
  const pages = new Map<string, Page>();
  const turns = new Map<string, Promise<unknown>>();
  const running = new Set<string>();
  /** the load each frame is waited on for */
  const waits = new Map<string, { go: () => void; fail: (e: Error) => void }>();
  let mounts = 0;
  let asks = 0;

  const publish = () => d.put([...pages.values()].map(({ id, key, path }) => ({ id, key, path })));
  const byKey = (key: string) => [...pages.values()].find((p) => p.key === key);

  const remove = (id: string) => {
    const page = pages.get(id);
    if (!page) return;
    if (page.idle) clearTimeout(page.idle);
    pages.delete(id);
    waits.get(page.key)?.fail(new Error(NOT_LOADED));
    publish();
  };

  /** start the clock a page comes down on, or stop it: it runs only with the turn over and
   * nothing asked of the page */
  const rest = (page: Page) => {
    if (page.idle) clearTimeout(page.idle);
    page.idle = running.has(page.id) || page.busy > 0 ? null : setTimeout(() => remove(page.id), d.idleMs ?? IDLE_MS);
  };

  const loaded = (key: string, lost: boolean) =>
    new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => {
        waits.delete(key);
        reject(lost ? new PageLost(NOT_LOADED) : new Error(NOT_LOADED));
      }, d.waitMs ?? LOAD_WAIT_MS);
      waits.set(key, {
        go: () => {
          clearTimeout(late);
          waits.delete(key);
          resolve();
        },
        fail: (e) => {
          clearTimeout(late);
          waits.delete(key);
          reject(e);
        },
      });
    });

  /** room for one more: the page asked of longest ago comes down, never one with an ask under
   * way. With every page busy the new one goes up past the count, for as long as that lasts. */
  const makeRoom = () => {
    if (pages.size < (d.max ?? MAX_PAGES)) return;
    const idle = [...pages.values()].filter((p) => p.busy === 0).sort((a, b) => a.asked - b.asked)[0];
    if (idle) remove(idle.id);
  };

  /** one ask of a worktree's page at a time, each behind the one before it */
  const inTurn = <T>(id: string, ask: () => Promise<T>): Promise<T> => {
    const mine = (turns.get(id) ?? Promise.resolve()).then(ask);
    const tail = mine.catch(() => {});
    turns.set(id, tail);
    void tail.then(() => {
      if (turns.get(id) === tail) turns.delete(id);
    });
    return mine;
  };

  const during = async <T>(page: Page, run: () => Promise<T>): Promise<T> => {
    page.busy += 1;
    page.asked = ++asks;
    rest(page);
    try {
      return await run();
    } finally {
      page.busy -= 1;
      // one taken down under its ask has no clock to start
      if (pages.get(page.id) === page) rest(page);
    }
  };

  return {
    at(id) {
      const page = pages.get(id);
      return page?.ready && !page.dead ? { key: page.key, path: page.page } : null;
    },
    open: (id, path, fallback, run) =>
      inTurn(id, async () => {
        // read at its turn: the row may have gone to sleep behind the ask before it
        const why = d.refuse(id);
        if (why) throw new Error(why);
        let page = pages.get(id);
        // a page with nothing on it that answers is put up again, as a page nobody has seen
        if (page && (page.dead || !page.ready)) {
          remove(id);
          page = undefined;
        }
        if (!page) {
          makeRoom();
          const at = path ?? fallback();
          // a key of its own each time: the frame before it may still be answering, and a frame
          // mounted under a key it had keeps the document it had
          const made: Page = {
            id,
            key: `${AGENT_FRAME}${++mounts}`,
            path: at,
            page: at,
            ready: false,
            dead: false,
            busy: 0,
            asked: ++asks,
            idle: null,
          };
          pages.set(id, made);
          const arrival = loaded(made.key, false);
          publish();
          try {
            await arrival;
          } catch (e) {
            // nothing came: the frame is not kept for a page that never loaded
            if (pages.get(id) === made) remove(id);
            throw e;
          }
          return during(made, () => run(made.key, true));
        }
        const up = page;
        if (path === null) return during(up, () => run(up.key, false));
        // A path that is asked for is loaded, the one the page is on too: the agent asks for a
        // page after changing what serves it, and a page left as it stood would show the old one.
        return during(up, async () => {
          const arrival = loaded(up.key, true);
          d.go(up.key, path === up.page ? null : path);
          try {
            await arrival;
          } catch (e) {
            // where it is now is anyone's guess: the next picture puts a new one up
            up.dead = true;
            throw e;
          }
          return run(up.key, false);
        });
      }),
    on: (id, run) =>
      inTurn(id, async () => {
        const page = pages.get(id);
        if (!page?.ready || page.dead) throw new NoPage();
        return during(page, () => run(page.key));
      }),
    arrived(key, path) {
      const page = byKey(key);
      if (!page) return;
      page.page = path;
      page.ready = true;
      page.dead = false;
      waits.get(key)?.go();
    },
    dead(key) {
      const page = byKey(key);
      if (!page) return;
      page.dead = true;
      waits.get(key)?.fail(new Error(NOT_LOADED));
    },
    turn(id, on) {
      if (on === running.has(id)) return;
      if (on) running.add(id);
      else running.delete(id);
      const page = pages.get(id);
      if (page) rest(page);
    },
    drop: remove,
  };
}
