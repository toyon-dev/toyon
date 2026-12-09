import { type OwnedWorktree, parseBridgeMsg, type ShellToBridgeMsg } from "@toyon/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { frameWalks } from "../../app/phoneHistory.ts";
import { previewBus } from "../../app/previewBus.ts";
import { attachMark, noticeIn } from "../../state/attach.ts";
import { useDispatch, useMachine, useStoreInstance } from "../../state/context.tsx";
import { useGrantedUrl } from "../../state/previewGrant.ts";
import { previewUp } from "../../state/store.ts";
import type { FrameTouch } from "../../ui/swipe.ts";
import { View } from "../../ui/View.tsx";
import { createAsks } from "../center/asks.ts";
import { FRAME_ALLOW } from "../center/frames.ts";
import { Mark } from "../center/Mark.tsx";
import { leftOut } from "../center/picture.ts";
import { useMark } from "../center/useMark.ts";
import { attachShot } from "../chat/useIntake.ts";
import { stateLabel } from "../util.ts";
import { PhoneShot } from "./PhoneShot.tsx";

/**
 * The worktree's running app, in place, on a phone.
 *
 * One frame at the same proxied URL the desk's frames use. The app runs on the daemon's machine,
 * and Vite's HMR runs inside the page, so the agent's edits arrive live with nothing from this side:
 * no frame stack, no visits. Of what the bridge the daemon injects posts to its parent, two things
 * are heard: a history traversal that moved the frame, which the phone's way back has to know
 * about, since the frame's entries are the tab's and a swipe can be spent on them while this frame
 * is hidden; and the finger, which the frame is asked to report once loaded (`touches`), since a
 * drag that starts on the app is never seen by the shell and the swipe between the phone's faces
 * would otherwise stop at this one. The rest, the route bar's tracking, is what the phone gives up,
 * for a bar it does not have.
 *
 * The mark is made here as it is on the desk: the menu's verb puts its sheet over the frame, a tap
 * or a box on it asks the page what is under it and for its picture, and the answer goes to the
 * chat, which on a phone is another face. This frame's page is the one asked while it is mounted.
 * A disc over the frame is the short way to a picture with no mark on it (PhoneShot).
 *
 * Kept mounted across the faces of one worktree, in a slot the frame hides rather than unmounts
 * (PhoneFrame), so switching to the chat and back does not load the app again; unmounted with the
 * worktree, so leaving it does not keep its app running in the phone's tab.
 *
 * Until the app is up there is nothing to frame: the line names the state instead, and looking at
 * the worktree is what wakes it (App's `view` effect runs on the phone too), so the line resolves
 * into the frame on its own.
 */
export function PhonePreview({
  gated,
  active,
  url,
  seen,
  onTouch,
}: {
  /** the frame's first request carries a one-time code (previewGrant.ts) */
  gated: boolean;
  active: OwnedWorktree;
  url: string;
  /** this face is on screen, or sliding in beside the one that is. The frame stays mounted under
   * the worktree's other faces, where the browser still tells its page it is visible, so the page
   * is told here. */
  seen: boolean;
  /** the finger on the frame, as its bridge reports it (useSwipe takes it as the drag) */
  onTouch: (touch: FrameTouch) => void;
}) {
  // On another machine the frame's first request carries a one-time code; until it is minted
  // there is no address to open, and the line below stands a moment longer. The code is asked for
  // only once the app is up, since it is good for a minute and spent by the request that carries
  // it: minted while the dev server was still installing, it would be dead by the time the frame
  // first loaded, and the refusal page would reload that dead code forever.
  const up = previewUp(active);
  const src = useGrantedUrl(useMachine(), up ? url : null, gated);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const touch = useRef(onTouch);
  touch.current = onTouch;
  const id = active.worktree.id;
  const dispatch = useDispatch();
  // what the page is asked, and to which address: its proxy origin, never a wildcard
  const origin = src ? new URL(src, location.href).origin : null;
  const post = useRef((_msg: ShellToBridgeMsg) => {});
  post.current = (msg) => {
    if (origin) frameRef.current?.contentWindow?.postMessage({ __toyon: true, ...msg }, origin);
  };
  const asks = useRef(
    createAsks(
      (_id, msg) => post.current(msg),
      () => frameRef.current ?? undefined,
    ),
  );
  // the one frame, under the name the mark knows it by
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const setFrame = useCallback(
    (el: HTMLIFrameElement | null) => {
      frameRef.current = el;
      if (el) frames.current.set(id, el);
      else frames.current.delete(id);
    },
    [id],
  );
  // the chat is another face: the mark's picture is in its box, and that is where to go next
  const toChat = useCallback(() => dispatch({ a: "screen", to: "chat" }), [dispatch]);
  const mark = useMark(up && src ? id : null, frames, toChat);
  // the disc's tap: the page as it stands, with nothing marked on it
  const store = useStoreInstance();
  const [taking, setTaking] = useState(false);
  const shoot = useCallback(() => {
    setTaking(true);
    void asks.current
      .shot(id)
      .catch((e: Error) => e)
      .then(async (made) => {
        setTaking(false);
        // it goes where a mark's picture does, as a mark that took nothing in
        const boxId = attachMark(store, id, [])?.boxId;
        if (!boxId) return;
        toChat();
        if (made instanceof Error) return noticeIn(store, boxId, made.message);
        // said once the chip is in: attaching clears what the box said
        await attachShot(store, boxId, made.blob);
        const said = leftOut(made.warnings);
        if (said) noticeIn(store, boxId, said);
      });
  }, [id, store, toChat]);
  useEffect(() => {
    const { marked, shot } = previewBus;
    previewBus.marked = asks.current.marked;
    previewBus.shot = asks.current.shot;
    return () => {
      previewBus.marked = marked;
      previewBus.shot = shot;
    };
  }, []);
  // told on every change; a page that loads under another face asks, and is answered below
  const seenRef = useRef(seen);
  useEffect(() => {
    seenRef.current = seen;
    post.current({ type: "visible", on: seen });
  }, [seen]);
  useEffect(() => {
    if (!origin) return;
    // only this frame, at the proxy origin it was given: the shell's own window hears every
    // frame's postMessage, and a page is not trusted to say which it is
    const onMsg = (e: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      if (!frame || e.source !== frame || e.origin !== origin) return;
      if (!(e.data as { __toyon?: boolean } | null)?.__toyon) return;
      const d = parseBridgeMsg(e.data);
      if (d && asks.current.hear(d)) return;
      if (d?.type === "traversed") frameWalks.tell({ dir: d.dir ?? null });
      else if (d?.type === "touch") touch.current(d);
      else if (d?.type === "visible") post.current({ type: "visible", on: seenRef.current });
      // asked of every load, since a reload brings a bridge that has not been asked
      else if (d?.type === "loaded") frame.postMessage({ __toyon: true, type: "touches", on: true }, origin);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [origin]);
  return (
    <div className="phone-preview">
      {up && src ? (
        <>
          <iframe
            ref={setFrame}
            className="phone-preview-frame"
            src={src}
            title={active.worktree.title}
            allow={FRAME_ALLOW}
          />
          {mark ? (
            <Mark mode={mark.mode} onPress={mark.press} onLapse={mark.lapse} onMark={mark.finish} />
          ) : (
            <PhoneShot busy={taking} onShoot={shoot} />
          )}
        </>
      ) : (
        <View wide>
          <p className="status-line">{stateLabel(active)}</p>
        </View>
      )}
    </div>
  );
}
