import type { AgentConfigFile, McpServerInfo } from "@toyon/shared";
import { useEffect } from "react";
import { adapterRow, agentItems, installMsg } from "../../state/actions/agent.ts";
import { useDispatch, useSock, useStore } from "../../state/context.tsx";
import { useActiveWorktreeRepo } from "../../state/selectors.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { useContextMenu } from "../../ui/menu.ts";
import { Overlay } from "../../ui/Overlay.tsx";
import { useAgentCheck } from "../chat/useAgentCheck.ts";
import { authLabel, authTip } from "./KeysHelp.tsx";

/** One agent, as settings sees it: the card the agent's chip opens, in the settings card's own
 * shape, so a row with a chip does something and a row without one is a fact. Escape comes back
 * to the settings card. Everything here is read off disk by the daemon on open; nothing writes,
 * because the files are the agent's own CLI's. */
export function AgentPage({ agentId }: { agentId: string }) {
  const dispatch = useDispatch();
  const sock = useSock();
  // the agent's files are read for the project of the worktree on screen, a guest's own included
  const repo = useActiveWorktreeRepo();
  const home = useStore((s) => s.home);
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId) ?? null);
  const config = useStore((s) => s.agentConfigs[agentId] ?? null);
  const cm = useContextMenu("keys");
  useEffect(() => {
    sock?.send({ t: "agent-config", agent: agentId, ...(repo ? { repoId: repo.id } : {}) });
  }, [sock, agentId, repo]);
  // the row that says who it is signed in as: looked at again while this page is up, if that answer was not positive
  useAgentCheck(sock, agentId, agent ?? undefined);
  if (!agent) return null;

  // the adapter has a row of its own below, which is where its fetch is pressed
  const actions = agentItems(agent, { sock, dispatch }).filter((i) => i.id !== "install");
  const adapter = adapterRow(agent);
  const back = () => dispatch({ a: "close", back: true });
  const short = (path: string) => (home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);
  const reveal = (f: AgentConfigFile) =>
    sock?.send({ t: "reveal-agent-file", agent: agentId, file: f.id, ...(repo ? { repoId: repo.id } : {}) });

  return (
    <Overlay bare fit boxClass="keys-stack" onClose={back}>
      <div className="keys-card keys-settings">
        <div className="agent-page-back">
          {/* the way back, for the hand on the mouse; Escape does the same. An icon on the gutter
              rather than a word: a ghost button pulled into the margin painted its hover box past
              the card's own edge */}
          <IconButton icon="back" label="back to settings" hint="esc" onClick={back} />
        </div>
        <div className="section-title keys-h">{agent.name}</div>
        <div className="keys-setting">
          <span className="keys-d">signed in</span>
          {/* the chip carries the actions on the identity when there are any; a bare value otherwise */}
          <Button
            variant="field"
            mono
            data-tip={authTip(agent)}
            disabled={actions.length === 0}
            {...cm.dropdown(() => actions, "right")}
          >
            {authLabel(agent)}
          </Button>
        </div>
        {adapter && (
          <div className="keys-setting">
            <span className="keys-d">{adapter.text}</span>
            {adapter.busy ? (
              <span className="keys-d live-text">installing</span>
            ) : (
              <Button variant="field" mono data-tip={adapter.why} onClick={() => sock?.send(installMsg(agent))}>
                {adapter.verb}
              </Button>
            )}
          </div>
        )}
        {/* said once here rather than under every turn's box: an agent with no quick model gives
            no verdict, no recap and no commit message. Toyon picks the quick model off the list the
            agent offers; nothing here or in a file names one for a builtin */}
        <div className="keys-setting">
          <span className="keys-d">commit messages</span>
          <span className="keys-d">
            {agent.quick
              ? "its quick model writes one after each turn"
              : "none: it offers no small model, so you write them in the changes panel"}
          </span>
        </div>

        <div className="section-title keys-h">MCP servers it will load</div>
        {config === null ? (
          <div className="keys-setting">
            <span className="keys-d live-text">reading</span>
          </div>
        ) : config.servers.length === 0 ? (
          <div className="keys-setting">
            <span className="keys-d">none configured</span>
            <span className="keys-d">add one with the agent's own CLI, or a .mcp.json in the repo</span>
          </div>
        ) : (
          config.servers.map((s) => <ServerRow key={`${s.scope}:${s.name}`} s={s} />)
        )}

        {config && config.files.length > 0 && (
          <>
            <div className="section-title keys-h">the files it reads</div>
            {config.files.map((f) => (
              <div className="keys-setting" key={f.id}>
                <span className="keys-d">{f.label}</span>
                {f.exists ? (
                  <Button variant="field" mono data-tip={`reveal ${short(f.path)} in Finder`} onClick={() => reveal(f)}>
                    {short(f.path)}
                  </Button>
                ) : (
                  <span className="keys-d">not present: {short(f.path)}</span>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </Overlay>
  );
}

/** a server as a fact: its name, where it is declared, and the command or URL behind it */
function ServerRow({ s }: { s: McpServerInfo }) {
  return (
    <div className="keys-setting">
      <span>{s.name}</span>
      <span className="keys-d">{s.detail ? `${s.scope} · ${s.detail}` : s.scope}</span>
    </div>
  );
}
