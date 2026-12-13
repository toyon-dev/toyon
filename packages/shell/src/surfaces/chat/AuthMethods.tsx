import { LOGIN_STREAM } from "@toyon/shared";
import { useRef, useState } from "react";
import { useDispatch, useSock, useStore, useStoreInstance } from "../../state/context.tsx";
import { type ChatItem, localOf } from "../../state/store.ts";
import { Button } from "../../ui/Button.tsx";
import { Field } from "../../ui/Field.tsx";
import { useOnChange } from "../../ui/hooks.ts";

/**
 * The ways to give an agent the credentials it asked for: one button per login method it
 * offered. A terminal method runs as the worktree's login tab, which is opened tall enough to
 * read a link in; an agent method runs inside the adapter (browser, or the key pasted here).
 * Either way the daemon sends the refused message again once the login succeeds, and a login
 * started here closes the pane it opened. "send again" is for a login done somewhere else.
 *
 * The same buttons wherever the ask is read: on the chat's card, and on the page a first
 * project's first message waits on. Nothing is drawn once the login is done; it stays mounted
 * on the card for the effect that closes the pane.
 */
export function AuthMethods({ item, worktreeId }: { item: Extract<ChatItem, { kind: "auth" }>; worktreeId: string }) {
  const sock = useSock();
  const dispatch = useDispatch();
  const store = useStoreInstance();
  const termOpen = useStore((s) => s.layout.term);
  const loginRunning = useStore((s) => s.rows.find((r) => r.id === worktreeId)?.login ?? false);
  const policyProblem = useStore((s) => s.managed.problem);
  const [key, setKey] = useState("");
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const started = useRef(false);
  // the tab is shown once the daemon says the login runs: switched to before that, the pane finds
  // no such stream and falls back to the shell
  useOnChange([loginRunning], () => {
    if (loginRunning && started.current) {
      dispatch({ a: "term-stream", id: worktreeId, stream: LOGIN_STREAM, tall: true });
    }
  });
  useOnChange([item.done], () => {
    if (item.done && started.current && termOpen) dispatch({ a: "toggle-terminal" });
    started.current = false;
  });
  // The page a first message waits on goes the moment its login is through, before this could
  // see `done`: the pane it opened is closed on the way out, if the login is why it is going.
  useOnChange([], () => () => {
    if (!started.current) return;
    const s = store.getState();
    const owed = localOf(s, worktreeId).chat.some((i) => i.kind === "auth" && !i.done);
    if (!owed && s.layout.term) store.dispatch({ a: "toggle-terminal" });
  });
  // a card of the daemon's own methods has a lead; the agent's advertised logins are equals
  const lead = item.provider === "aws";
  const go = (methodId: string, apiKey?: string) => {
    sock?.send({ t: "agent-auth", worktreeId, methodId, ...(apiKey ? { apiKey } : {}) });
  };
  const keyMethod = item.methods.find((m) => m.id === keyFor);
  return (
    <>
      {!item.done && (
        <div className="auth-methods">
          {item.methods.map((m, i) =>
            m.needsKey ? (
              <Button
                key={m.id}
                variant="outline"
                on={keyFor === m.id}
                data-tip={m.description}
                onClick={() => setKeyFor(keyFor === m.id ? null : m.id)}
              >
                {m.name}
              </Button>
            ) : (
              <Button
                key={m.id}
                variant="outline"
                // the daemon's own methods lead with the one it is offering: the first is the press
                tone={lead && i === 0 ? "primary" : undefined}
                data-tip={m.kind === "terminal" && !m.description ? "opens in the terminal pane" : m.description}
                onClick={() => {
                  go(m.id);
                  if (m.kind === "terminal") started.current = true;
                }}
              >
                {m.name}
              </Button>
            ),
          )}
          <Button
            variant={lead ? "ghost" : "outline"}
            tone={lead ? "quiet" : undefined}
            data-tip="after logging in elsewhere (the terminal, another window)"
            onClick={() => sock?.send({ t: "agent-retry", worktreeId })}
          >
            send again
          </Button>
        </div>
      )}
      {!item.done && loginRunning && (
        <div className="hint auth-hint">
          {item.provider === "aws"
            ? "The login tab below opens the browser to sign in. Your message sends once you are in."
            : "Paste the code into the login tab below and press Enter; it stays hidden as you paste. Your message sends once you are in."}
        </div>
      )}
      {!item.done && item.refresh && (
        <div className="hint auth-hint">
          your Claude settings refresh it with <code>{item.refresh}</code>, which got no session this time
        </div>
      )}
      {!item.done && item.withheld && (
        <div className="hint auth-hint">
          {policyProblem
            ? "the policy file on this machine is invalid, so signing in with a Claude plan is off until it is fixed; toyon doctor says why"
            : "signing in with a Claude plan is managed by your organization"}
        </div>
      )}
      {!item.done && keyMethod && (
        <form
          className="auth-key"
          onSubmit={(e) => {
            e.preventDefault();
            if (!key.trim()) return;
            go(keyMethod.id, key.trim());
            setKey("");
            setKeyFor(null);
          }}
        >
          <Field
            type="password"
            autoFocus
            placeholder={`${keyMethod.name} for ${item.agentName}`}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <Button type="submit">use key</Button>
        </form>
      )}
    </>
  );
}
