import { installMsg } from "../../state/actions/agent.ts";
import { useDispatch, useSock, useStore } from "../../state/context.tsx";
import {
  type FirstWaitStage,
  firstWaitAgent,
  firstWaitAuth,
  firstWaitMessage,
  firstWaitSent,
} from "../../state/firstWait.ts";
import { repoById } from "../../state/store.ts";
import { Button } from "../../ui/Button.tsx";
import { Spinner } from "../../ui/Spinner.tsx";
import { View } from "../../ui/View.tsx";
import { AuthMethods } from "../chat/AuthMethods.tsx";
import { agentReadiness } from "../chat/agentReady.ts";

/**
 * What stands in the centre between a first project's first message and the chat that answers it
 * (state/firstWait.ts): the project by its name, the message as it was written, and the one thing
 * it is waiting on. On a machine new to Toyon that is the agent's download, and then its login;
 * said here, in one place, where a login card landing in a chat that has only just opened read as
 * something going wrong.
 *
 * The title is on the line the greeting was on and the project's title will be on, so the page
 * arrives and leaves without the line moving. A download says its size and nothing of how far it
 * has come: the daemon cannot read that, and a number made up from the two would be wrong.
 */
export function FirstWait({ stage }: { stage: FirstWaitStage }) {
  const dispatch = useDispatch();
  const sock = useSock();
  const name = useStore((s) => repoById(s, s.activeRepoId)?.name ?? "");
  const message = useStore(firstWaitMessage);
  const agent = useStore(firstWaitAgent);
  const auth = useStore(firstWaitAuth);
  const sent = useStore(firstWaitSent);
  const worktreeId = useStore((s) => s.activeId);
  if (!agent) return null;
  // the words the composer uses for an agent that cannot take a message, and the way out it offers
  const why = stage === "failed" ? agentReadiness(agent, [agent], false) : null;
  // before the send the message is still in the project's own box, and can go back to being written
  const back = !sent && (
    <Button
      tone="quiet"
      // leading its row, the quiet word starts where the lines above it do
      className={why?.retry ? undefined : "first-wait-back"}
      onClick={() => dispatch({ a: "auto-send-clear" })}
    >
      back
    </Button>
  );
  return (
    <View anchor="line">
      <p className="form-title">{name}</p>
      {message && <p className="first-wait-message">{message}</p>}
      {stage === "download" && (
        <p className="status-line">
          <Spinner /> Downloading {agent.name}
          {agent.approxMb ? `, about ${agent.approxMb} MB` : ""}
        </p>
      )}
      {stage === "starting" && (
        <p className="status-line">
          <Spinner /> Starting {agent.name}
        </p>
      )}
      {stage === "failed" && <p className="status-line">{why?.text ?? `${agent.name} is not ready`}</p>}
      {stage === "signin" && auth && worktreeId && (
        // one part of the column: the buttons, and under them whatever a pressed one brings (a
        // key to paste, a word on the login tab), spaced as they are on the chat's card
        <div>
          <AuthMethods item={auth} worktreeId={worktreeId} />
        </div>
      )}
      {(stage === "download" || stage === "failed") && (
        <div className="status-actions">
          {why?.retry && (
            <Button variant="outline" onClick={() => sock?.send(installMsg(agent))}>
              {why.retry}
            </Button>
          )}
          {back}
        </div>
      )}
    </View>
  );
}
