import type { GithubState } from "@toyon/shared";
import { useState } from "react";
import { Button, IconButton } from "./Button.tsx";
import { COPIED_MS, useOnChange } from "./hooks.ts";
import { Icon } from "./Icon.tsx";
import { openOut } from "./links.ts";
import { tip } from "./Tooltip.tsx";
import "./github-connect.css";

export interface GithubConnectProps {
  state: GithubState;
  /** the fields above are not taking input: the fill waits with them */
  disabled?: boolean;
  onConnect: () => void;
  onCancel: () => void;
  onSignOut: () => void;
  /** put the account's name and address into the fields above */
  onFill: () => void;
  /** what that press will put there, in words; there is one whenever an account is signed in */
  fillTip?: { text: string; detail?: string };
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

/** Where this machine stands with GitHub, under git's name and email: a button that signs it in,
 * the code to type on GitHub's page while that is under way, and the account once it is in. The
 * sign-in is the daemon's, so this draws whatever state it is handed and holds none of it: closed
 * and opened again, or opened on another device, it shows the same step. */
export function GithubConnect({
  state,
  disabled,
  onConnect,
  onCancel,
  onSignOut,
  onFill,
  fillTip,
}: GithubConnectProps) {
  if (state.kind === "code") return <Code code={state.code} url={state.url} onCancel={onCancel} />;
  if (state.kind === "in") {
    return (
      <div className="github-connect">
        <div className="github-row">
          <span>GitHub: {state.login}</span>
          <span className="github-row github-quiet">
            {/* the tip rides the data attributes alone, so the button keeps its own words as its name */}
            <Button
              variant="inline"
              disabled={disabled}
              onClick={onFill}
              data-tip={fillTip?.text}
              data-tip-detail={fillTip?.detail}
            >
              use for name and email
            </Button>
            <Button variant="inline" onClick={onSignOut}>
              sign out
            </Button>
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="github-connect">
      {state.kind === "failed" && <p className="github-line">GitHub did not connect: {state.why}</p>}
      <div className="github-row">
        <Button
          variant="outline"
          size="md"
          busy={state.kind === "fetching" || state.kind === "starting"}
          onClick={onConnect}
          {...tip("Fills these from your GitHub account and signs this machine in to it")}
        >
          <Icon name="github" className="icon-inline" /> connect GitHub
        </Button>
        {state.kind === "fetching" && (
          <span className="github-quiet">Downloading the GitHub CLI, about {state.mb} MB</span>
        )}
      </div>
    </div>
  );
}

/** The code, and the way to the page it is typed into. Opening the page is a press of its own:
 * the code arrives a round trip after the press that asked for it, and a browser opens a window
 * only for the press it is answering. */
function Code({ code, url, onCancel }: { code: string; url: string; onCancel: () => void }) {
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
  return (
    <div className="github-connect">
      <div className="github-row">
        <span>Enter this code on GitHub:</span>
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
          open GitHub
        </Button>
        <span className="github-quiet">
          <Button variant="inline" onClick={onCancel}>
            cancel
          </Button>
        </span>
      </div>
      <p className="github-quiet">No account yet? Make one on that page first, and confirm its email.</p>
    </div>
  );
}
