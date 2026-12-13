import {
  GITHUB_HOST,
  type GithubAccount,
  type GithubSignIn,
  type GithubState,
  githubHost,
  githubName,
} from "@toyon/shared";
import { useState } from "react";
import { Button, IconButton } from "./Button.tsx";
import { Field } from "./Field.tsx";
import { COPIED_MS, useOnChange } from "./hooks.ts";
import { Icon } from "./Icon.tsx";
import { openOut } from "./links.ts";
import { tip } from "./Tooltip.tsx";
import "./github-connect.css";

export interface GithubConnectProps {
  state: GithubState;
  /** the fields above are not taking input: the fill waits with them */
  disabled?: boolean;
  /** sign in to a host: github.com when none is named, else a company's GitHub by its address */
  onConnect: (host?: string) => void;
  onCancel: () => void;
  onSignOut: (host: string) => void;
  /** put the account's name and address into the fields above */
  onFill: (account: GithubAccount) => void;
  /** what that press will put there for an account, in words */
  fillTip: (account: GithubAccount) => { text: string; detail?: string };
}

/** the page a code is typed into, as a person would say it: no scheme, no query */
function pageName(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    // not an address: named as it came
    return url;
  }
}

/** Where this machine stands with GitHub, under git's name and email: the accounts it is signed
 * in to, one a host, then either the code to type while a sign-in is under way or the controls
 * that start one. The sign-in is the daemon's, so this draws whatever state it is handed and
 * holds none of it: closed and opened again, or opened on another device, it shows the same
 * step. Only whether the field for a company's address is open is its own. */
export function GithubConnect({
  state,
  disabled,
  onConnect,
  onCancel,
  onSignOut,
  onFill,
  fillTip,
}: GithubConnectProps) {
  const { accounts, signIn } = state;
  return (
    <div className="github-connect">
      {accounts.map((account) => (
        <div className="github-row" key={account.host}>
          <span>
            {githubName(account.host)}: {account.login}
          </span>
          <span className="github-row github-quiet">
            {/* the tip rides the data attributes alone, so the button keeps its own words as its name */}
            <Button
              variant="inline"
              disabled={disabled}
              onClick={() => onFill(account)}
              data-tip={fillTip(account).text}
              data-tip-detail={fillTip(account).detail}
            >
              use for name and email
            </Button>
            <Button variant="inline" onClick={() => onSignOut(account.host)}>
              sign out
            </Button>
          </span>
        </div>
      ))}
      {signIn?.kind === "code" ? (
        <Code host={signIn.host} code={signIn.code} url={signIn.url} onCancel={onCancel} />
      ) : (
        <Controls signIn={signIn} github={accounts.some((a) => a.host === GITHUB_HOST)} onConnect={onConnect} />
      )}
    </div>
  );
}

/** What starts a sign-in: the button for github.com while nobody is signed in to it, and a quiet
 * word that opens a field for a company's GitHub. One sign-in runs at a time, so once one is
 * asked for, the control that asked spins and the others wait. A failure stays above them until
 * the next press. */
function Controls({
  signIn,
  github,
  onConnect,
}: {
  signIn: Exclude<GithubSignIn, { kind: "code" }> | null;
  /** an account on github.com is among those shown: its button has nothing left to offer */
  github: boolean;
  onConnect: (host?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const under = signIn && signIn.kind !== "failed" ? signIn : null;
  const failed = signIn?.kind === "failed" ? signIn : null;
  // A sign-in to a company's GitHub that is still asking for its code is drawn in the field it
  // was typed into, from the daemon's own word for the host: the panel may have been closed and
  // opened since, and this component's own state with it.
  const theirs = under && under.host !== GITHUB_HOST ? under : null;
  const host = githubHost(typed);
  const connect = () => {
    if (host && !under) onConnect(host === GITHUB_HOST ? undefined : host);
  };
  const downloading = under?.kind === "fetching" && (
    <span className="github-quiet">Downloading the GitHub CLI, about {under.mb} MB</span>
  );
  return (
    <>
      {failed && (
        <p className="github-line">
          {githubName(failed.host)} did not connect: {failed.why}
        </p>
      )}
      <div className="github-row">
        {!github && (
          <Button
            variant="outline"
            size="md"
            busy={under?.host === GITHUB_HOST}
            disabled={!!under}
            onClick={() => onConnect()}
            {...tip("Fills these from your GitHub account and signs this machine in to it")}
          >
            <Icon name="github" className="icon-inline" /> connect GitHub
          </Button>
        )}
        <span className="github-quiet">
          <Button
            variant="inline"
            disabled={!!under}
            onClick={() => setOpen(!open)}
            {...tip("Sign in to your company's GitHub by its address")}
          >
            GitHub Enterprise
          </Button>
        </span>
        {!theirs && downloading}
      </div>
      {(open || theirs) && (
        <div className="github-row">
          <div className="github-host">
            <Field
              size="md"
              font="ui"
              rule
              autoFocus={!theirs}
              value={theirs ? theirs.host : typed}
              placeholder="github.example.com"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={!!under}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                connect();
              }}
            />
            <Button variant="outline" size="md" busy={!!theirs} disabled={!host || !!under} onClick={connect}>
              connect
            </Button>
          </div>
          {theirs && downloading}
        </div>
      )}
    </>
  );
}

/** The code, and the way to the page it is typed into. Opening the page is a press of its own:
 * the code arrives a round trip after the press that asked for it, and a browser opens a window
 * only for the press it is answering. */
function Code({ host, code, url, onCancel }: { host: string; code: string; url: string; onCancel: () => void }) {
  const [copied, setCopied] = useState(false);
  // a page served over plain http from another machine has no clipboard to write to: the code is
  // text to select there, and no control claims a copy it cannot make
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  const copy = () =>
    void clipboard?.writeText(code).then(
      () => setCopied(true),
      () => {},
    );
  useOnChange([copied], () => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(t);
  });
  const page = pageName(url);
  const name = githubName(host);
  return (
    <>
      <div className="github-row">
        <span>Enter this code on {name}:</span>
        <code className="github-code">{code}</code>
        {clipboard && (
          <IconButton icon={copied ? "check" : "copy"} label={copied ? "Copied" : "Copy the code"} onClick={copy} />
        )}
      </div>
      <div className="github-row">
        <Button
          variant="outline"
          size="md"
          tone="primary"
          onClick={() => {
            copy();
            openOut(url);
          }}
          {...tip(clipboard ? `Copies the code and opens ${page}` : `Opens ${page}`)}
        >
          {/* a company's address can be longer than a phone is wide, and a button's word does
              not break: the sentence above names the host, and this names what the press does */}
          open {host === GITHUB_HOST ? name : "the page"}
        </Button>
        <span className="github-quiet">
          <Button variant="inline" onClick={onCancel}>
            cancel
          </Button>
        </span>
      </div>
      {/* a company's GitHub is one a person was given an account on: nothing to make first */}
      {host === GITHUB_HOST && (
        <p className="github-quiet">No account yet? Make one on that page first, and confirm its email.</p>
      )}
    </>
  );
}
