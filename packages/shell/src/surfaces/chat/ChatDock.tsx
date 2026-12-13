import { useStore } from "../../state/context.tsx";
import { useBare, useFirstWaitSent } from "../../state/selectors.ts";
import { ChatPanel } from "./ChatPanel.tsx";

/** the chat in its dock beside the preview */
export function ChatDock({ width }: { width: number }) {
  const chatOpen = useStore((s) => s.layout.chat);
  // hidden, not closed, on a first-run screen: the layout remembers nothing of it
  const bare = useBare();
  // and while a first message waits on its agent's login, which the centre's page holds
  const waiting = useFirstWaitSent();
  return (
    <ChatPanel placement="dock" className={!chatOpen || bare || waiting ? "collapsed" : undefined} width={width} />
  );
}
