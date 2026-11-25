import { setUiFace, UI_FACE_IDS, uiFaceHint, uiFaceLabel, useUiFace } from "../../app/uiFace.ts";
import { useDispatch } from "../../state/context.tsx";
import { ListPicker } from "../../ui/ListPicker.tsx";
import { byName } from "./commands.ts";
import { PaletteRow } from "./PaletteRow.tsx";

/** which face the shell's prose is set in: the rows, the chat, the menus.
 * No preview on the active row: a face is a download, and the pick shows the moment it is in. */
export function FontPicker() {
  const dispatch = useDispatch();
  const current = useUiFace();
  return (
    <ListPicker
      items={[...UI_FACE_IDS]}
      filter={(ids, q) => ids.filter((id) => byName(q, uiFaceLabel(id)))}
      rowClass={() => "picker-row"}
      keyOf={(id) => id}
      initialIndex={(ids) => Math.max(0, ids.indexOf(current))}
      onPick={(id) => {
        setUiFace(id);
        dispatch({ a: "close" });
      }}
      onBack={() => dispatch({ a: "close", back: true })}
      placeholder="font"
      row={(id) => <PaletteRow label={uiFaceLabel(id)} current={id === current} hint={uiFaceHint(id)} />}
    />
  );
}
