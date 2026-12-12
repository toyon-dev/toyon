import type { ConnectFailure } from "@toyon/shared";

/**
 * What the centre says when it has nothing of theirs to show and no view of its own is standing in.
 *
 * These sentences were a five-deep ternary inside the markup, which is why none of them had ever
 * been tested: they are the only user interface the shell has while the daemon is down, so a normal
 * dev loop never shows them to anyone. A pure function is what the rail walk and the recap already
 * do with a choice like this.
 *
 * Order matters and is the whole logic. The socket being down wins over everything, because nothing
 * further is known. Then having no project at all. Then the two things a project that is still
 * arriving can be: building, or empty and waiting to be told what to build.
 */

/** a sentence, and whether it stands for something under way. A wait wears the live mark where it
 * is drawn, so the words carry it and nothing stands beside them; a sentence about what is wrong
 * does not move, since nothing is going to change it on its own. */
export type Said = { text: string; live: boolean };

const said = (text: string, live = false): Said => ({ text, live });

/** what to say while the socket is down, by what ws.ts worked out about why */
const CONNECT: Record<ConnectFailure | "probing", string> = {
  probing: "connecting to daemon",
  down: "the daemon is not running.\nrun `toyon` in your repo to start it; `toyon doctor` says what it can see",
  blocked:
    "the daemon is up, but this page's websocket never connected.\na proxy, VPN or browser extension is the usual cause; `toyon doctor` checks from the terminal",
  unauthorized: "this page's token is not the running daemon's.\nrun `toyon` again and open the link it prints",
};

/** the same, for a machine other than the one that served the page: what to do is to be done there */
const FOREIGN: Record<ConnectFailure | "probing", (machine: string) => string> = {
  probing: (m) => `connecting to ${m}`,
  down: (m) => `Toyon on ${m} is not answering.\nis Tailscale on here, and is Toyon running there?`,
  blocked: (m) =>
    `Toyon on ${m} is up, but this page's websocket to it never connected.\na proxy, VPN or browser extension is the usual cause`,
  unauthorized: (m) => `this page's token for ${m} is not the one running there.\nforget ${m} here and pair it again`,
};

const NO_TOKEN = "no access token for this address.\nrun `toyon` or `toyon open` in your repo to get a signed-in page";

/** The same, in the Mac app's own window. There is no terminal in this picture: the app started
 * Toyon and starts it again after a crash, so what is left to say is what the person can press. */
const IN_APP: Record<ConnectFailure | "probing", string> = {
  probing: CONNECT.probing,
  down: "Toyon is not running.\nchoose Start Toyon in the Toyon menu",
  blocked: "Toyon is running, but this window did not connect to it.\na proxy or VPN is the usual cause",
  unauthorized: "this window is not signed in to the Toyon that is running.\nquit Toyon and open it again",
};

/** a browser tab on a Toyon the Mac app installed: the person has the app, and no `toyon` command */
const APP_DOWN = "Toyon is not running.\nopen Toyon to start it";

export type Waiting = {
  connected: boolean;
  /** the bootstrap fetch answered, so the daemon is up and the socket is a moment away */
  heard: boolean;
  /** Rows and chats stand on the screen and outrank the sentence while the socket is down: the
   * last-known machine (state.recalledAt), or on a phone whatever it heard before the drop, with
   * the bar saying how old that is. A desk keeps the sentence for a live tab, since on loopback
   * the words say what to run. */
  standing: boolean;
  connectFailure: ConnectFailure | null;
  hasToken: boolean;
  /** the chord that opens a project, spelled for this platform */
  projectChord: string;
  /** the active worktree's title, or null when nothing is open */
  title: string | null;
  /** the machine on screen when it is not the one that served the page: its down line names it,
   * since `toyon` is to be run there and not here */
  machine?: string | null;
  needsSetup: boolean;
  busy: boolean;
  treeEmpty: boolean;
  /** on an empty main, the worktree the project was started in: main has none of it until it lands */
  landsFrom: string | null;
  /** this page is the Mac app's own window */
  macApp?: boolean;
  /** the Toyon this page was served by is the Mac app's, whatever window the page is in */
  appDaemon?: boolean;
};

/** the part of the wait that is about the connection and not the project: what either frame says,
 * since a phone in a pocket loses its socket far more often than a laptop does */
export type Connection = Pick<
  Waiting,
  | "connected"
  | "heard"
  | "standing"
  | "connectFailure"
  | "hasToken"
  | "projectChord"
  | "title"
  | "machine"
  | "macApp"
  | "appDaemon"
>;

/** the sentence while the socket is down or nothing is open, or null once there is a project to
 * talk about. The socket wins over everything, because nothing further is known. */
export function connectionText(w: Connection): Said | null {
  // what was last known stands, with the bar saying how old it is; a token the daemon refuses is
  // the one failure that takes the screen, since what is standing may no longer be this page's
  if (w.standing && !w.connected && w.connectFailure !== "unauthorized") return null;
  if (!w.connected && (!w.heard || w.connectFailure)) {
    // still trying, with no failure named yet: the one connection line that is a wait
    const probing = w.connectFailure === null;
    if (w.machine) return said(FOREIGN[w.connectFailure ?? "probing"](w.machine), probing);
    if (w.macApp) return said(w.hasToken ? IN_APP[w.connectFailure ?? "probing"] : IN_APP.unauthorized, probing);
    if (w.appDaemon && w.hasToken && w.connectFailure === "down") return said(APP_DOWN);
    return w.hasToken ? said(CONNECT[w.connectFailure ?? "probing"], probing) : said(NO_TOKEN);
  }
  // before hello there is nothing to say: the rows are about to arrive and a sentence would flash
  if (w.title === null) {
    return said(
      w.heard
        ? `nothing open yet.\npress ${w.projectChord} to open a project, or type a name there to start a new one`
        : "",
    );
  }
  return null;
}

/** the sentence, or null when a view of its own (boot, no preview) should stand here instead */
export function waitingText(w: Waiting): Said | null {
  const connection = connectionText(w);
  if (connection !== null) return connection;
  if (w.needsSetup && w.busy) return said(`building in ${w.title}; the preview appears once it starts`, true);
  if (w.needsSetup && w.treeEmpty) return said(`${w.title} is empty so far; say what to build`);
  // boot would say its dev servers are starting, and none will until the worktree brings the code
  if (w.treeEmpty && w.landsFrom) return said(`nothing runs on main until ${w.landsFrom} lands`);
  return null;
}
