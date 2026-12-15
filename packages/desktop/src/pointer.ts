// The Mac app's real pointer, put on a point of one preview for the agent's `press`. A press is
// script in every client, and script cannot move the browser's pointer, so CSS `:hover` never
// holds under one. The app can move it: Chromium's debugger, attached to the app's own window
// from inside the app, sends input to the page of one frame.
//
// A move is all this sends, and all it can. A pointer that moves gives a page no user activation
// and takes no keyboard, so a press gains no authority by it; a real button or key would give
// both, and there is no code here for either. It goes to a preview's own session and never to the
// window's, so nothing is ever moved over Toyon's own page.

import { AGENT_FRAME, PRESS_POINT_MAX, type Pt } from "@toyon/shared";

/** which preview, and where in its viewport, in the page's CSS pixels */
export interface PointAsk {
  /** the frame, as the shell names it in `data-frame`: a worktree's own, or an agent's page */
  frame: string;
  at: Pt;
}

/** A frame's name as the shell writes it: a worktree's id for the frame the person has, or the
 * agent's-page prefix and the count of its mount for an agent's own page. Nothing else is ever
 * put into the expression below. */
const FRAME = new RegExp(`^(?:[0-9a-z]{4,40}|${AGENT_FRAME}[0-9]{1,9})$`);

const within = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= PRESS_POINT_MAX;

/** What the page at the top of the window asked for, or null when it is not a point. The page is
 * the shell, and is read as strictly as if it were not. */
export function readPoint(raw: unknown): PointAsk | null {
  if (!raw || typeof raw !== "object") return null;
  const { frame, at } = raw as Record<string, unknown>;
  if (typeof frame !== "string" || !FRAME.test(frame)) return null;
  if (!Array.isArray(at) || at.length !== 2 || !within(at[0]) || !within(at[1])) return null;
  return { frame, at: [at[0], at[1]] };
}

/** the part of a window's debugger this uses (Electron's `webContents.debugger`) */
export interface DebuggerPort {
  /** throws when the window cannot be attached to */
  attach(): void;
  detach(): void;
  /** a command to the window's own page, or with `session` to the page of one frame in it */
  send(method: string, params?: Record<string, unknown>, session?: string): Promise<unknown>;
  onMessage(hear: (method: string, params: Record<string, unknown>) => void): void;
  /** the debugger let go without being asked: the window closed, or another took its place */
  onDetach(hear: () => void): void;
}

/** how long the debugger stays attached after a move: a run of presses pays for one attach, and
 * nothing is attached to the window while no agent is pressing */
const QUIET_MS = 3000;
/** how long a frame's session is waited for once attached: the debugger names the frames it
 * found a moment after it says it attached */
const SESSION_WAIT_MS = 300;

export class Pointer {
  private attached = false;
  /** the session of each frame that is a page of its own, by the frame's id */
  private sessions = new Map<string, string>();
  private quiet: ReturnType<typeof setTimeout> | null = null;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    private port: DebuggerPort,
    private quietMs = QUIET_MS,
    private sessionWaitMs = SESSION_WAIT_MS,
  ) {
    port.onMessage((method, params) => {
      if (method === "Target.attachedToTarget") {
        const target = (params.targetInfo as { targetId?: unknown } | undefined)?.targetId;
        if (typeof target === "string" && typeof params.sessionId === "string")
          this.sessions.set(target, params.sessionId);
      } else if (method === "Target.detachedFromTarget") {
        for (const [target, session] of this.sessions) if (session === params.sessionId) this.sessions.delete(target);
      }
    });
    port.onDetach(() => this.forget());
  }

  /** Put the pointer on the point. True when the move went to that preview's page; false when
   * there was nowhere to send it, with nothing sent anywhere. One at a time. */
  move(ask: PointAsk): Promise<boolean> {
    const run = this.turn.then(() => this.send(ask));
    this.turn = run;
    return run;
  }

  private async send(ask: PointAsk): Promise<boolean> {
    try {
      if (!this.attached) {
        this.port.attach();
        this.attached = true;
        await this.port.send("Target.setAutoAttach", {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true,
        });
      }
      this.rest();
      const session = await this.sessionOf(ask.frame);
      // A frame the browser kept in the shell's own process has no page of its own to send to.
      // The window's session is never the fallback: a move there would land on Toyon.
      if (!session) return false;
      await this.port.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x: ask.at[0], y: ask.at[1], button: "none", buttons: 0, pointerType: "mouse" },
        session,
      );
      return true;
    } catch {
      // the window would not be attached to (its own debugger is taken), or went away under the
      // move: the press goes on as script, which is what it was before there was a pointer
      return false;
    }
  }

  /** the session of the frame the shell marked for a worktree, or null when it has none */
  private async sessionOf(frame: string): Promise<string | null> {
    const found = (await this.port.send("Runtime.evaluate", {
      expression: `document.querySelector('iframe[data-frame="${frame}"]')`,
    })) as { result?: { objectId?: string } };
    const objectId = found.result?.objectId;
    if (!objectId) return null;
    const described = (await this.port.send("DOM.describeNode", { objectId })) as { node?: { frameId?: string } };
    const id = described.node?.frameId;
    if (!id) return null;
    const until = Date.now() + this.sessionWaitMs;
    for (;;) {
      const session = this.sessions.get(id);
      if (session || Date.now() >= until) return session ?? null;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  private rest(): void {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.release(), this.quietMs);
    // a pending detach is no reason for the app to stay up
    this.quiet.unref?.();
  }

  private release(): void {
    if (!this.attached) return;
    try {
      this.port.detach();
    } catch {
      // already gone with its window
    }
    this.forget();
  }

  private forget(): void {
    this.attached = false;
    this.sessions.clear();
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = null;
  }
}
