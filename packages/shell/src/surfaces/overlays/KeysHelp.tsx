import {
  type AgentInfo,
  CHORD_LABELS,
  CHORD_SECTIONS,
  chordsInSection,
  describeManaged,
  resolveTheme,
} from "@toyon/shared";
import { useEffect } from "react";
import { CHECK_SETTLE_MS, versionRow } from "../../app/versionRow.ts";
import { agentItems, notReady } from "../../state/actions/agent.ts";
import { projectItems } from "../../state/actions/project.ts";
import { appearanceLabel, keepAwakeLabel } from "../../state/actions/settings.ts";
import { versionItems } from "../../state/actions/version.ts";
import { useDarkNow, useDispatch, useSock, useStore } from "../../state/context.tsx";
import { githubLabel } from "../../state/github.ts";
import { useActiveWorktreeRepo } from "../../state/selectors.ts";
import type { Action } from "../../state/store.ts";
import { Button } from "../../ui/Button.tsx";
import { useOnChange } from "../../ui/hooks.ts";
import { Kbd } from "../../ui/Kbd.tsx";
import { useContextMenu } from "../../ui/menu.ts";
import { Overlay } from "../../ui/Overlay.tsx";
import { tip } from "../../ui/Tooltip.tsx";
import { chord } from "../util.ts";

const KEY_SECTIONS = CHORD_SECTIONS.map((title) => ({
  title,
  rows: chordsInSection(title).map((id): [string, string] => [chord(id), CHORD_LABELS[id].label]),
}));

/** gear / ⌘,: settings card stacked over the shortcut card — the one non-worktree surface, so global
 * settings live here as well as in the palette; esc from a picker opened here comes back. The
 * settings card is the shortcut card's grid: sections in two columns, so the two read as one
 * shape, and a row means what its section says (a row under Agents is an agent, not a
 * preference). The project and its agents are the left column, appearance the right. */
export function KeysHelp() {
  const dispatch = useDispatch();
  const sock = useSock();
  const cm = useContextMenu("keys");
  const prefs = useStore((s) => s.themePrefs);
  const themes = useStore((s) => s.themes);
  const chatSide = useStore((s) => s.chatSide);
  const keepAwake = useStore((s) => s.keepAwake);
  const dark = useDarkNow();
  const agents = useStore((s) => s.agents);
  const gitIdentity = useStore((s) => s.gitIdentity);
  const github = useStore((s) => s.github);
  // who is signed in to GitHub is gh's to say and may have changed in a terminal: asked again
  // when the card that names the account opens
  useOnChange([], () => {
    sock?.send({ t: "github-read" });
  });
  // the worktree's project, not the rail's: a guest row's settings are its own project's
  const repo = useActiveWorktreeRepo();
  const rows = useStore((s) => s.rows);
  const phone = useStore((s) => s.frame === "phone");
  const open = (a: Action) => {
    dispatch({ a: "palette-return", v: { mode: "keys", q: "" } });
    dispatch(a);
  };
  return (
    <Overlay bare boxClass="keys-stack" id="keys-help" onClose={() => dispatch({ a: "close" })}>
      <div className="keys-card">
        <div>
          {/* the current project first, as its own section: how it installs and starts
              (its settings file); the pane replaces the preview. Other projects are a switch away
              (⌘O), not rows here. A long process list drops under its label, and truncates rather
              than widening the column. */}
          {repo && (
            <>
              <div className="section-title keys-h">{repo.name}</div>
              <div className="keys-setting">
                <span className="keys-d">processes</span>
                <Button
                  variant="field"
                  mono
                  className="keys-chip"
                  data-tip={`edit the install + start commands in ${repo.configFile}`}
                  onClick={() => dispatch({ a: "open", overlay: { kind: "setup", repoId: repo.id } })}
                  {...cm.contextMenu(() => projectItems(repo, repo.id, { sock, dispatch }, rows, phone))}
                >
                  <span className="keys-v">{Object.keys(repo.config.run).join(" + ") || "not set up"}</span>
                </Button>
              </div>
            </>
          )}
          {/* the agents under the project, in its column: one row each, who it is logged in as, so
              a refused or stale credential is fixable here rather than only in the terminal that
              wrote it. Spanning the card put the chips a column away from their names. No default
              row: which agent, mode and model a new worktree gets is chosen in the box that starts
              it, and the box remembers. */}
          <div className="section-title keys-h">Agents</div>
          {agents.map((a) => (
            <AgentRow key={a.id} agent={a} />
          ))}
          {/* Git under the agents, for the same reason they are here: what this machine signs its
              work as, and the account it pushes with. Both rows open the one panel that holds
              both. The shell is never told the name and email git holds, only whether it holds
              a pair, so that is what the first chip can say. The GitHub row is the daemon's to
              offer: a deploy that was given its GitHub access has none. */}
          <div className="section-title keys-h">Git</div>
          <div className="keys-setting">
            <span className="keys-d">name and email</span>
            <Button
              variant="field"
              mono
              data-tip="what your saves are labelled with"
              onClick={() => open({ a: "open", overlay: { kind: "git-identity" } })}
            >
              {gitIdentity ? "set" : "not set"}
            </Button>
          </div>
          {github && (
            <div className="keys-setting">
              <span className="keys-d">GitHub</span>
              <Button
                variant="field"
                mono
                data-tip={
                  github.kind === "in"
                    ? "the account this machine pushes with; sign out, or use its name and email"
                    : "sign this machine in to GitHub"
                }
                onClick={() => open({ a: "open", overlay: { kind: "git-identity" } })}
              >
                {githubLabel(github)}
              </Button>
            </div>
          )}
        </div>
        <div>
          <div className="section-title keys-h">Appearance</div>
          {/* mode first: the theme row shows the theme resolved for the current mode, so mode is
              the decision and theme follows it */}
          <div className="keys-setting">
            <span className="keys-d">mode</span>
            <Button variant="field" mono onClick={() => open({ a: "open", overlay: { kind: "appearance" } })}>
              {appearanceLabel[prefs.mode]}
            </Button>
          </div>
          <div className="keys-setting">
            <span className="keys-d">theme</span>
            <Button variant="field" mono onClick={() => open({ a: "open", overlay: { kind: "theme", slot: "theme" } })}>
              {resolveTheme(prefs, themes, dark).name}
            </Button>
          </div>
          {/* two values, so the row is the switch: a press flips it and nothing opens */}
          <div className="keys-setting">
            <span className="keys-d">chat side</span>
            <Button variant="field" mono onClick={() => dispatch({ a: "toggle-chat-side" })}>
              {chatSide}
            </Button>
          </div>
          {/* the version under the preferences, since it is the one row here nobody sets: which
              Toyon this is, and what is happening to it. The bar's chips show only what needs a person; this
              row is always there, so someone asking "am I current" has one place to look. */}
          <div className="section-title keys-h">Toyon</div>
          {/* the daemon's own, so only where the daemon has it to offer: a Mac it can hold awake */}
          {keepAwake !== null && (
            <div className="keys-setting">
              <span className="keys-d">keep awake</span>
              <Button variant="field" mono onClick={() => open({ a: "open", overlay: { kind: "keep-awake" } })}>
                {keepAwakeLabel[keepAwake]}
              </Button>
            </div>
          )}
          <VersionRow />
          <ManagedHint />
        </div>
      </div>
      <div className="keys-card">
        {KEY_SECTIONS.map((sec) => (
          <div key={sec.title}>
            <div className="section-title keys-h">{sec.title}</div>
            {sec.rows.map(([k, d]) => (
              <div className="keys-row" key={k}>
                <Kbd k={k} />
                <span className="keys-d">{d}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Overlay>
  );
}

/** The running version as a chip, one word after it when something is under way. A press does
 * the one thing the state is waiting on: restart onto an install, rebuild a checkout, reload this
 * page onto a build it watched finish, install what is out, or ask the registry. A check is
 * answered on the chip itself, whatever it found, since the chip would otherwise not move, and
 * an answer with nothing to do goes back to the version once it has been read. A right-click on
 * the row has the pages about this version, which a press cannot reach. */
function VersionRow() {
  const sock = useSock();
  const dispatch = useDispatch();
  const cm = useContextMenu("keys");
  const version = useStore((s) => s.version);
  const install = useStore((s) => s.install);
  const registry = useStore((s) => s.registry);
  const update = useStore((s) => s.update);
  const self = useStore((s) => s.self);
  const rebuilt = useStore((s) => s.rebuilt);
  const repos = useStore((s) => s.repos);
  const updates = useStore((s) => s.managed.updates);
  const check = useStore((s) => s.updateCheck);
  // the phone mounts no view of toyon's own, and the new-project view stands for every pane, so
  // there the notes row is a link out
  const frame = useStore((s) => s.frame);
  const newProject = useStore((s) => s.newProject !== null);
  const row = versionRow(version, install, update, self, repos, rebuilt, registry, check);
  // a restart onto what is already installed, or a checkout's rebuild, is not an update: only the
  // presses that would ask the registry or install are the policy's to take away
  const managed = !updates && (row.act === "update" || row.act === "check");
  const settling = row.settles && check && check !== "asking" ? check : null;
  useEffect(() => {
    if (!settling) return;
    const settle = () => dispatch({ a: "update-check-settle", check: settling });
    const timer = setTimeout(settle, CHECK_SETTLE_MS);
    // closing the card settles it too, so an old answer is not what the chip opens on
    return () => {
      clearTimeout(timer);
      settle();
    };
  }, [settling, dispatch]);
  const act = () => {
    if (row.act === "restart") sock?.send({ t: "restart-daemon" });
    else if (row.act === "reload") window.location.reload();
    else if (row.act === "rebuild" && self) sock?.send({ t: "run-after-land", repoId: self.repoId });
    else if (row.act === "update") sock?.send({ t: "update-now" });
    else if (row.act === "check" && sock) {
      dispatch({ a: "update-check" });
      sock.send({ t: "check-update" });
    }
  };
  const menu = () =>
    versionItems(
      version,
      row.act === "check" && !row.busy
        ? { run: act, ...(managed ? { off: "managed by your organization" } : {}) }
        : null,
      // the reducer closes this card with the press
      frame === "phone" || newProject ? undefined : () => dispatch({ a: "open-release-notes" }),
    );
  return (
    // on the row, not the chip: a disabled button answers no pointer event, a right-click included
    <div className="keys-setting" {...cm.contextMenu(menu)}>
      <span className="keys-d">version</span>
      <Button
        variant="field"
        mono
        busy={row.busy}
        disabled={managed}
        onClick={act}
        {...tip(managed ? "updates are managed by your organization" : row.text, undefined, { detail: row.detail })}
      >
        {row.value}
      </Button>
    </div>
  );
}

/** One line when a managed policy is in effect, naming what it turns off, so a person who finds
 * a control missing reads why here before filing a bug. A broken file says so instead, and
 * points at doctor rather than at IT. */
function ManagedHint() {
  const managed = useStore((s) => s.managed);
  if (managed.source === null) return null;
  const text = managed.problem
    ? `the policy file on this machine is invalid, so everything it governs is off; toyon doctor says why`
    : `managed by your organization: ${describeManaged(managed).join(", ") || "nothing turned off"}`;
  return <div className="hint">{text}</div>;
}

/** what the agent last reported about its own credentials; the row says nothing it was not told */
export function authLabel(a: AgentInfo): string {
  if (!a.available) return a.installing ? "installing" : "not installed";
  // an agent that reported no identity is "ready" on the registry's word alone, unless the daemon's
  // last look at it failed, which the tooltip then explains
  if (!a.auth) return a.checkFailed ? "not ready" : "ready";
  return a.auth.kind === "none" ? "not logged in" : a.auth.label;
}

export function authTip(a: AgentInfo): string {
  if (!a.available) return notReady(a);
  // what the daemon's last look found it short of, in the agent's own words
  if (a.checkFailed) return a.checkFailed;
  if (!a.auth) return "installed; it names the account it runs on the first time it runs";
  const who = [a.auth.detail, a.auth.account?.email, a.auth.account?.organization].filter(Boolean).join(" · ");
  return who || a.auth.label;
}

/** One agent: its login state, and the actions that change it. Logging *in* stays in the chat,
 * where the auth card can also run a method that needs the worktree's terminal. */
function AgentRow({ agent }: { agent: AgentInfo }) {
  const dispatch = useDispatch();
  const sock = useSock();
  const cm = useContextMenu("keys");
  // the chip opens the agent's own page, the way every other chip here opens what it names: who
  // it is, its actions, the files it reads and the MCP servers it will load. One level in, on a
  // right-click, are the page's own verbs: log out, install again.
  return (
    <div className="keys-setting">
      <span className="keys-d">{agent.name}</span>
      <Button
        variant="field"
        mono
        data-tip={authTip(agent)}
        {...cm.contextMenu(() => agentItems(agent, { sock, dispatch }))}
        onClick={() => {
          // like the other chips: mark the card as where Escape comes back to, then open
          dispatch({ a: "palette-return", v: { mode: "keys", q: "" } });
          dispatch({ a: "open", overlay: { kind: "agent-page", agent: agent.id } });
        }}
      >
        {authLabel(agent)}
      </Button>
    </div>
  );
}
