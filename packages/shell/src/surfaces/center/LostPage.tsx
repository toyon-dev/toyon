import { openInWindow } from "../../app/macApp.ts";
import { Button } from "../../ui/Button.tsx";
import { View } from "../../ui/View.tsx";
import { type Lost, lostText } from "./lost.ts";

/** What the centre shows in place of a frame whose page did not load (lost.ts). The window shows
 * that page whole, in the session the preview is in, so what is done there (a sign-in) holds for
 * the preview once it loads again. The way back to the app without the window is the preview's
 * own reload, which opens a frame like this one again at the page it left. */
export function LostPage({ lost }: { lost: Lost }) {
  return (
    <View wide>
      <p className="status-line">{lostText(lost)}</p>
      <div className="status-actions">
        <Button variant="outline" size="lg" onClick={() => openInWindow(lost.url)}>
          open in a window
        </Button>
      </div>
    </View>
  );
}
