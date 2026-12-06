// The agent asked a question and its turn is stopped until it is answered, so the question takes
// the message box as a card (Card): one of up to four on screen at a time, a tab strip of their
// headers across the top, and one send for the lot.
//
// A question the turn was stopped under comes back into the same box (`onAnswer`): nothing waits
// on it, so its answer is the composer's to send as a message, and there is nothing to skip.

import { type AskAnswer, type AskQuestion, type AttachmentKind, cardBox, numbered } from "@toyon/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { toInput } from "../../state/attach.ts";
import { useDispatch, useSock, useStore, useStoreInstance } from "../../state/context.tsx";
import type { HeldFrame } from "../../state/outbox.ts";
import { isUploading } from "../../state/pending.ts";
import { useLocalField, useSendsRefused } from "../../state/selectors.ts";
import type { CardDraft } from "../../state/store.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { type Choice, type ChoiceField, Choices } from "../../ui/Choices.tsx";
import { handleChoiceKey } from "../../ui/choiceKeys.ts";
import { cx } from "../../ui/cx.ts";
import { Kbd } from "../../ui/Kbd.tsx";
import { Tabs } from "../../ui/Tabs.tsx";
import { AttachmentSet } from "./AttachmentSet.tsx";
import {
  type AskItem,
  advance,
  answered,
  answerLines,
  answerParts,
  canSubmit,
  choose,
  cursorFor,
  dropBlankNote,
  emptyDraft,
  enterMovesOn,
  enterSends,
  isOwnRow,
  type NoteOn,
  notedOption,
  noteOnAt,
  noteTarget,
  openNote,
  ownChosen,
  pageCount,
  recommended,
  rowsOf,
  sendPage,
  setNote,
  stripRecommended,
  walk,
} from "./ask.ts";
import { Card, CardFoot, CardHead, type Root, takeKeyboard } from "./Card.tsx";
import { DraftChip } from "./DraftChip.tsx";
import { pickAttachments, useComposerPaste } from "./useIntake.ts";

export function QuestionCard({
  item,
  ask,
  worktreeId,
  rootRef: root,
  numbers,
  onAnswer,
}: {
  item: AskItem;
  ask: Extract<AskItem["ask"], { kind: "question" }>;
  worktreeId: string;
  rootRef: Root;
  /** the number each kind's next chip takes, counted on from what this session has sent and queued */
  numbers: Readonly<Record<AttachmentKind, number>>;
  onAnswer?: (answers: AskAnswer[]) => void;
}) {
  const sock = useSock();
  const dispatch = useDispatch();
  const store = useStoreInstance();
  const clientId = useStore((s) => s.clientId);
  const { message, questions } = ask;
  // what is dropped, pasted or picked onto the card waits in the card's own box, apart from the
  // message written behind it, and goes with the answer
  const box = cardBox(item.id);
  const items = useLocalField(box, "attachments");
  const paste = useComposerPaste(box, worktreeId);
  // the answers so far and the question on screen live in the store, so switching worktrees and
  // parking keep them; the cursor is this mount's own and lands on the question's pick
  const stored = useLocalField(worktreeId, "card");
  const held = useMemo(
    (): CardDraft => (stored?.id === item.id ? stored : { id: item.id, draft: emptyDraft(questions), current: 0 }),
    [stored, item.id, questions],
  );
  const { draft, current, noteOn } = held;
  // the page after the questions, where they read back before they go; no question is open there
  const review = current === sendPage(questions);
  const q = questions[current];
  const answer = draft[current];
  const multi = !!q?.multi;
  const [cursor, setCursor] = useState(() => cursorFor(q, answer, noteOn?.[current]));
  const own = useRef<HTMLTextAreaElement>(null);
  // the caret goes into the field before the on-screen keyboard is up; the keyboard then takes
  // half the window, the pages shrink to what is left, and the field is below their new foot
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const show = () => {
      if (own.current && own.current === document.activeElement) own.current.scrollIntoView({ block: "nearest" });
    };
    view.addEventListener("resize", show);
    return () => view.removeEventListener("resize", show);
  }, []);
  const write = (next: AskAnswer[], at: number, on: NoteOn | undefined = noteOn) =>
    dispatch({
      a: "card-draft",
      id: worktreeId,
      card: { id: item.id, draft: next, current: at, ...(on ? { noteOn: on } : {}) },
    });

  // the daemon found down or unreachable: an answer sent now would wait in the socket's queue for a
  // card the agent may have moved past, so every way of answering waits for the daemon
  // (selectors.ts). Here and not at each press, since a tap on a lone option is a send too.
  const refused = useSendsRefused();
  const send = (answers?: AskAnswer[]) => {
    if (refused) return;
    if (onAnswer) {
      if (answers) onAnswer(answers);
      return;
    }
    // the chips go behind the answer as a message of the person's own; a pass takes none. This
    // tab empties the card's box itself, since the daemon's word that it is empty carries this
    // tab's name. The notice goes under the box the card has, where the hands are.
    const carried = answers ? items : [];
    const frame: HeldFrame = { t: "agent-answer", worktreeId, askId: item.id, ...(answers ? { answers } : {}) };
    // a chip whose bytes are still on their way holds the answer in an outgoing box until the
    // daemon has them (outbox.ts); the row under the card shows it waiting, in the answer's words
    if (carried.some(isUploading)) {
      dispatch({ a: "hold-send", id: box, log: worktreeId, text: answerLines(questions, answers).join("\n"), frame });
    } else {
      sock?.send({ ...frame, ...(carried.length ? { attachments: carried.map(toInput), boxId: box, clientId } : {}) });
      if (carried.length) dispatch({ a: "clear-attachments", id: box });
    }
    // the answer is the reader's message to the agent, and the turn going on is what they wait for
    // now: the log goes to its end from wherever they had scrolled to read, as it does on a send
    dispatch({ a: "answered", id: worktreeId });
  };
  /** escape gives the plain box back and leaves the question a line at its top */
  const park = () =>
    dispatch(onAnswer ? { a: "ask-revive", id: worktreeId } : { a: "card-park", id: worktreeId, cardId: item.id });
  const submit = () => {
    if (canSubmit(questions, draft)) send(draft);
  };
  /** a question by index: the cursor on its pick, or its first option */
  const go = (at: number) => {
    setCursor(cursorFor(questions[at], draft[at], noteOn?.[at]));
    write(draft, at);
  };
  /** the caret goes into the typed answer's field once it is painted, which is the commit after
   * the one that opens it */
  const toField = () => requestAnimationFrame(() => own.current?.focus());
  /** the "other" row's field: what is typed there is the answer itself, on no option */
  const typeOwn = () => {
    if (!q?.note) return;
    write(openNote(draft, current, true, multi), current, noteOnAt(noteOn, current, undefined));
    toField();
  };
  /** a note on a row: `n` on the row the cursor is on, or a slide on a row on touch. The row
   * becomes a pick without moving on, since the note is still to be written; with nothing
   * picked the field read as the "other" row's answer, which is not what the key says. A
   * multi-select's row is ticked by it and holds the field under itself the same way: opened on
   * the "other" row instead, the note ticked a row the hand was not on and read as one more
   * answer. On the "other" row the field is the answer itself. */
  const noteAt = (oi: number) => {
    if (!q?.note) return;
    const option = q.options[oi];
    setCursor(oi);
    if (!option) return typeOwn();
    const ticked = multi && answer?.selected.includes(option.value);
    const picked = ticked ? draft : choose(draft, current, option.value, multi);
    write(openNote(picked, current, false, multi), current, noteOnAt(noteOn, current, option.value));
    toField();
  };
  const note = () => noteAt(cursor);
  /** the foot's note, on what is already picked */
  const notePick = () => {
    const at = q ? noteTarget(q, answer, cursor) : -1;
    if (at !== -1) noteAt(at);
  };
  /** the question is answered: on to what is still open, or the send when nothing is */
  const moveOn = (next: AskAnswer[]) => {
    const to = advance(questions, next, current, noteOn);
    setCursor(to.cursor);
    write(next, to.current);
    if (to.send && canSubmit(questions, next)) send(next);
  };
  const pick = (oi: number) => {
    if (isOwnRow(q, oi)) {
      setCursor(oi);
      return typeOwn();
    }
    const option = q?.options[oi];
    if (!q || !option) return;
    // a note opened on another row and left blank goes with that row's pick, not with this one
    const next = choose(dropBlankNote(draft, current), current, option.value, multi);
    if (multi) {
      setCursor(oi);
      write(next, current);
      return;
    }
    moveOn(next);
  };
  /** enter on a row: the pick, except on a multi-select with something ticked, where the ticks
   * are the answer and enter is what it is in the composer, the send. With enter only ticking,
   * the first row ticked and the next enter unticked it, and the send was ⌘⏎ alone. With nothing
   * ticked enter ticks the cursor's row, so enter twice on one row is "this one, go"; the skip
   * has its own key. The "other" row is walked to for its field, so enter there opens it
   * whatever is ticked. */
  const enter = (oi: number) => {
    if (!multi || isOwnRow(q, oi) || !enterMovesOn(q, draft[current])) return pick(oi);
    moveOn(dropBlankNote(draft, current));
  };
  /** back to the rows from the typed answer's field, a field left blank going with it */
  const leaveField = () => {
    const next = dropBlankNote(draft, current);
    if (next !== draft) {
      write(next, current);
      setCursor(cursorFor(q, next[current], noteOn?.[current]));
    }
    root.current?.focus();
  };
  /** enter in the field is the answer, the way it is on a row: on to what is still open, or the
   * send when nothing is, since what is typed here is one line nearly every time. On an on-screen
   * keyboard return answers too, unlike the composer's, where it breaks the line: a message is
   * prose and a note on a pick is not, and the key itself says what it does (`enterKeyHint`). */
  const fieldEnter = () => {
    const next = dropBlankNote(draft, current);
    root.current?.focus();
    if (!answered(next[current])) {
      if (next !== draft) {
        write(next, current);
        setCursor(cursorFor(q, next[current], noteOn?.[current]));
      }
      return;
    }
    moveOn(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    paste.onPasteKey(e);
    if (
      handleChoiceKey(e, {
        // the send page's rows are the questions, numbered the way the options are: the digit
        // opens that question the way it picks an option, and with no cursor there enter is the
        // send, the keystroke the page was walked to for
        count: review ? questions.length : rowsOf(q),
        cursor: review ? undefined : cursor,
        spacePicks: multi,
        onCursor: setCursor,
        onPick: (at, by) => (review ? go(at) : by === "enter" ? enter(at) : pick(at)),
        onSubmit: submit,
        onEscape: park,
        onFieldEnter: fieldEnter,
        onFieldLeave: leaveField,
      })
    )
      return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Tab") {
      e.preventDefault();
      const back = e.key === "ArrowLeft" || (e.key === "Tab" && e.shiftKey);
      return go(walk(current, back ? -1 : 1, pageCount(questions)));
    }
    if (e.key === "n" && q?.note) {
      e.preventDefault();
      return note();
    }
    if (e.key === "s" && !onAnswer) {
      e.preventDefault();
      return send();
    }
  };

  /** on a lone single-select question the pick is the send (advance): there is no page after it
   * to walk to, so enter on a row answers the ask outright */
  const pickSends = (qq: AskQuestion) => questions.length === 1 && !qq.multi;

  /** the actions under a page: the send where a pick alone is not one (several questions, or a
   * multi-select), the note on the pick where the agent takes one and a pick is made, and the
   * skip. A field open on a lone question has no send here: enter in it is the send, as enter on
   * a row is, on every keyboard, and a button arriving under the list moved the box; on touch
   * the field carries its own send, since this foot is what the keyboard covers. Nothing lists
   * the keys: the arrows, enter and escape are what they are everywhere, and the one key that
   * is not says so on its row. The exception is a lone multi-select, where enter ticks until
   * something is ticked and sends after: the send wears the key from then (`enterSends`), the
   * way the skip and the note wear theirs. Each page carries its own foot; it sits at the page's floor so
   * the send is in one place whichever page is open. The agent's stop is not here: it keeps the
   * box's corner, as it does over the plain field. */
  const foot = (qq?: AskQuestion, a?: AskAnswer) => (
    <CardFoot>
      {(!qq || !pickSends(qq)) && (
        <Button variant="outline" size="md" disabled={refused || !canSubmit(questions, draft)} onClick={submit}>
          {enterSends(questions, qq, a) && <Kbd k="enter" chip />}
          send
        </Button>
      )}
      {qq?.note && a && a.selected.length > 0 && a.note === undefined && (
        <Button tone="quiet" size="md" onClick={notePick}>
          <Kbd k="n" chip />
          add a note
        </Button>
      )}
      {!onAnswer && (
        <Button tone="quiet" size="md" onClick={() => send()}>
          <Kbd k="s" chip />
          skip
        </Button>
      )}
      {/* the way in for a picture or a file where there is no paste or drop to bring it: a phone,
          above all. At the far end, apart from the answer's own actions. */}
      <IconButton
        className="card-attach"
        icon="attach"
        tone="chrome"
        label="Attach a picture or a file"
        onClick={() => pickAttachments(store, box)}
      />
    </CardFoot>
  );

  /** what is attached to the card, as rows between the question and its options: it goes with the
   * answer, so it stands where the answer is made. Only on the page that is open, since the pages
   * off screen are in the DOM for their height alone. */
  const chips = items.length > 0 && (
    <AttachmentSet>
      <div className="card-chips">
        {numbered(items, numbers).map(([a, n]) => {
          const detach = () => dispatch({ a: "detach", id: box, key: a.key });
          // an element pick is the composer's: nothing brings one to a card
          if (a.kind === "pick") return null;
          return <DraftChip key={a.key} item={a} n={n} boxId={box} onRemove={detach} />;
        })}
      </div>
    </AttachmentSet>
  );

  /** one question's page: its text, its options, the "other" row, the typed answer's field once
   * opened, and its own foot. Every page is in the DOM so the box stands at the tallest one's
   * height; only the open page has the cursor and the field's ref. */
  const page = (qq: AskQuestion, i: number) => {
    const open = i === current;
    const a = draft[i];
    const noted = notedOption(qq, a, noteOn?.[i]);
    const owning = ownChosen(qq, a, noteOn?.[i]);
    /* the field a row holds once something is typed against it. The on-screen keyboard's return
       key is named for what enter does from here: on a lone question the answer is the send, with
       several it walks on (to a question still open, or the send page). Decided by the shape of
       the ask and not by the draft, so the label does not flip under the thumb as the first
       character lands. */
    const field = (placeholder: string): ChoiceField => ({
      ref: open ? own : undefined,
      value: a?.note ?? "",
      placeholder,
      enterKeyHint: sendPage(questions) === -1 ? "send" : "next",
      onChange: (value) => write(setNote(draft, i, value), i),
      ...(sendPage(questions) === -1 ? { onSend: fieldEnter } : {}),
    });
    const rows: Choice[] = qq.options.map((o) => {
      const on = !!a?.selected.includes(o.value);
      return {
        // the agent's own convention for the option it would pick, read off the label and worn
        // as a badge, so the label itself is the choice and nothing more
        label: (
          <>
            {stripRecommended(o.label)}
            {recommended(o.label) && <span className="badge-recommended">recommended</span>}
          </>
        ),
        description: o.description,
        sample: o.preview,
        hint: qq.note ? { k: "n", label: "add a note", icon: "edit", on: a?.note === undefined } : undefined,
        checked: on,
        // the pick with a note open on it holds the note's field
        field:
          o.value === noted ? field(`a note for the agent, sent with your ${qq.multi ? "picks" : "pick"}`) : undefined,
      };
    });
    // the typed answer as one more row, numbered after the options so it lines up with them and
    // is reached the same way; it opens the field rather than moving on. Once the answer is its
    // own, the field is the row's description: it takes that line, its placeholder the same
    // words, so opening it moves nothing.
    if (qq.note)
      rows.push({
        label: qq.note.label,
        description: owning ? undefined : "your own answer",
        checked: owning,
        field: owning ? field("your own answer") : undefined,
      });
    return (
      <div key={qq.id} className={cx("card-page", !open && "card-page-off")}>
        <CardHead>{qq.text || message}</CardHead>
        {open && chips}
        <Choices
          rows={rows}
          multi={!!qq.multi}
          cursor={open ? cursor : undefined}
          onCursor={(oi) => {
            setCursor(oi);
            takeKeyboard(root);
          }}
          onPick={(oi) => {
            pick(oi);
            // the row took focus on the press; the keys belong to the root
            root.current?.focus();
          }}
          onHint={noteAt}
        />
        {foot(qq, a)}
      </div>
    );
  };

  return (
    <Card root={root} id={item.id} onKeyDown={onKeyDown} onKeyUp={paste.onPasteKeyUp} onPaste={paste.onPaste}>
      {/* the questions as tabs across the top: the headers are the agent's short names for them,
          and the one open joins the page under it. A dot on each says which are answered. The
          send stands apart at the far end: it is the step after the questions, not one of them. */}
      {questions.length > 1 && (
        <div className="card-tabs">
          <Tabs
            label="questions"
            owner="ask"
            items={[
              ...questions.map((qq, i) => ({
                id: String(i),
                label: qq.header || `question ${i + 1}`,
                lead: <span className={cx("dot card-step", answered(draft[i]) && "answered")} />,
              })),
              { id: String(questions.length), label: "send", far: true },
            ]}
            current={String(current)}
            onPick={(id) => {
              go(Number(id));
              // the tab took focus on the press; the keys belong to the root
              root.current?.focus();
            }}
          />
        </div>
      )}
      <div className="card-pages">
        {questions.map(page)}
        {/* the send page: each question's pick read back after its header, a note under it on the
            description line as it was typed, and a press on the row opens that question. Nothing
            is checked here, since the row is a way back, not a pick. */}
        {sendPage(questions) !== -1 && (
          <div className={cx("card-page", !review && "card-page-off")}>
            <CardHead>Send these answers?</CardHead>
            {review && chips}
            <Choices
              hover
              rows={questions.map((qq, i) => {
                const parts = answered(draft[i]) ? answerParts(qq, draft[i]) : undefined;
                return {
                  label: (
                    <>
                      <span className="row-dim">{qq.header || `question ${i + 1}`}</span>{" "}
                      <span className={cx(!parts && "row-dim")}>{parts ? parts.pick : "no answer yet"}</span>
                    </>
                  ),
                  description: parts?.note,
                };
              })}
              onPick={(i) => {
                go(i);
                root.current?.focus();
              }}
            />
            {foot()}
          </div>
        )}
      </div>
    </Card>
  );
}
