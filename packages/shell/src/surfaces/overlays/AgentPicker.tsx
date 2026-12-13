import { agentItems, choosable, pickLine } from "../../state/actions/agent.ts";
import { useDispatch, useSock, useStore } from "../../state/context.tsx";
import { ListPicker } from "../../ui/ListPicker.tsx";
import { byName } from "./commands.ts";
import { PaletteRow } from "./PaletteRow.tsx";

/** which agent a new worktree gets when the prompt does not say. One that is not installed is
 * pickable too, and the pick downloads it: only the default is fetched without being asked. */
export function AgentPicker() {
  const dispatch = useDispatch();
  const sock = useSock();
  const agents = useStore((s) => s.agents);
  const current = useStore((s) => s.defaultAgent);
  return (
    <ListPicker
      items={agents}
      filter={(as, q) => as.filter((a) => byName(q, a.name, a.id))}
      rowClass={(a) => (choosable(a) ? "picker-row" : "picker-row dim")}
      keyOf={(a) => a.id}
      initialIndex={(as) =>
        Math.max(
          0,
          as.findIndex((a) => a.id === current),
        )
      }
      onPick={(a) => {
        if (!choosable(a)) return;
        sock?.send({ t: "set-default-agent", agent: a.id });
        dispatch({ a: "close" });
      }}
      onBack={() => dispatch({ a: "close", back: true })}
      // the verb for an agent whose download failed or was held back: fetch it again
      rowMenu={(a) => agentItems(a, { sock, dispatch })}
      placeholder="default agent for new worktrees"
      row={(a) => (
        <PaletteRow
          label={a.name}
          current={a.id === current}
          hint={!a.available ? pickLine(a) : (a.checkFailed ?? (a.sandboxed ? undefined : "unsandboxed"))}
        />
      )}
    />
  );
}
