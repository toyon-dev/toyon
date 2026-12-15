// A preview's frame held for a picture. An agent asks for one whenever it likes, and the person
// who sent it its message has usually gone on to another row by then, so the frame it would be
// drawn in is mounted and not displayed, or has come down. A frame that is not displayed has no
// size, and a page with no size has nothing to draw: for as long as the picture takes, the frame
// is put up if it is down and laid out at the centre's size behind what the centre shows, where
// nobody sees it. One at a time, since each one is a frame the centre keeps laid out.
//
// A page that streams its picture (an emulator's screen, a game's) stopped asking for frames when
// it was told it left the screen, so it would be drawn as it stood then, or with nothing on it. A
// worktree's own page counts as on screen for as long as it is held to be drawn: the centre tells
// it so once the page says it is laid out, and the half second a picture waits for the page to
// stop changing is its time to draw a frame.

/** how long a frame put up for a picture has to say its page loaded: a server already running
 * answers in a moment, and a route that compiles first takes a few seconds */
const LOAD_WAIT_MS = 8000;

/** why a tab holds no page, in words that end the sentence "There is no picture: " */
export const NO_FRAMES = "this tab cannot draw that preview";
export const OTHER_MACHINE = "this tab has another machine open";
export const NO_PAGE = "this worktree has no page to draw";
export const NOT_RUNNING = "this worktree's preview is not running";
/** the tab is on another device, and the front forwards this preview no port it could open */
export const NO_PORT =
  "this tab is on another device, and other worktrees hold every preview port Toyon forwards to it";
export const NO_ROOM = "a pane has the whole centre of the tab, so the page has no room to be drawn in";
export const NOT_LOADED = "the page did not load in the tab";
/** the frame's last page came without Toyon's script in it, which is what draws a picture */
export const LEFT_APP =
  "the preview is on a page Toyon cannot draw, such as another site's, a file that is not a web page, or one that did not load";

export interface HoldDeps {
  /** why this tab has no page of that worktree to hold, or null when it has one */
  refuse: (id: string) => string | null;
  /** the worktree whose frame is to be kept laid out, or none: the centre puts it up when it is
   * down */
  put: (held: string | null) => void;
  /** a worktree's own page is about to be drawn (`on`), or has been: for as long, its page is
   * to be told it is on screen. Nobody is told when absent. */
  drawn?: (id: string, on: boolean) => void;
  waitMs?: number;
}

export interface Holds {
  /** Keep a worktree's page drawable for as long as `run` takes, and give back what it gives.
   * Rejects with the reason when there is no page to hold or it never loads. `drawn` is false for
   * a frame put up only so its page has loaded: nothing is drawn of it, and its page is not told
   * it is on screen. */
  hold<T>(id: string, run: () => Promise<T>, drawn?: boolean): Promise<T>;
  /** the centre saying a worktree's frame is up, laid out, and has a page on it */
  ready(id: string): void;
}

export function createHolds(d: HoldDeps): Holds {
  let turn: Promise<unknown> = Promise.resolve();
  let waiting: { id: string; go: () => void } | null = null;
  return {
    hold(id, run, drawn = true) {
      const mine = turn.then(async () => {
        // read at its turn: the row may have gone to sleep behind the picture before it
        const why = d.refuse(id);
        if (why) throw new Error(why);
        try {
          // before the frame goes up: a page that loads for this asks whether it is on screen as
          // its script starts, and is answered by what was said here
          if (drawn) d.drawn?.(id, true);
          await new Promise<void>((resolve, reject) => {
            const late = setTimeout(() => {
              waiting = null;
              reject(new Error(NOT_LOADED));
            }, d.waitMs ?? LOAD_WAIT_MS);
            waiting = {
              id,
              go: () => {
                clearTimeout(late);
                waiting = null;
                resolve();
              },
            };
            d.put(id);
          });
          return await run();
        } finally {
          if (drawn) d.drawn?.(id, false);
          d.put(null);
        }
      });
      turn = mine.catch(() => {});
      return mine;
    },
    ready(id) {
      if (waiting?.id === id) waiting.go();
    },
  };
}
