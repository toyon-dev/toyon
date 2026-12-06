import { type CSSProperties, type PointerEvent, useRef, useState } from "react";
import { STORAGE } from "../../state/keys.ts";
import { IconButton } from "../../ui/Button.tsx";
import { usePersisted } from "../../ui/hooks.ts";
import { DEFAULT_PLACE, DISC, DRAG_MIN, GAP, held, parsePlace, placeOf, placeText } from "./shotDisc.ts";

/** The disc's face: a shutter button, a ring around a filled centre, drawn at the disc's own size.
 * Not one of the 16px glyphs: it is the whole control, and a glyph scaled to fill it would carry a
 * stroke three times the family's. */
function Shutter() {
  return (
    <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
      <circle cx="18" cy="18" r="16" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="18" cy="18" r="12" fill="currentColor" />
    </svg>
  );
}

/**
 * The picture's disc over the phone's preview: a tap takes a picture of the app as it stands and
 * hands it to the chat. A phone has no key to hold and its bar no room, so the control lies over
 * the app, and because it does it can be dragged off whatever it covers: it rests against the
 * nearer side edge, at the height it was left, and is there again next time.
 *
 * At rest its place is the stylesheet's to work out from two numbers, so nothing here measures the
 * preview until a finger moves it.
 */
export function PhoneShot({ busy, onShoot }: { busy: boolean; onShoot: () => void }) {
  // kept as one word: the store holds a string
  const [kept, keep] = usePersisted(STORAGE.phoneShot, placeText(DEFAULT_PLACE), (raw) =>
    parsePlace(raw) ? (raw ?? undefined) : undefined,
  );
  const place = parsePlace(kept) ?? DEFAULT_PLACE;
  /** the disc's corner in the preview while a finger has it */
  const [at, setAt] = useState<[number, number] | null>(null);
  const press = useRef<{ x: number; y: number; left: number; top: number; w: number; h: number } | null>(null);
  // the press that ends a drag is not a tap on the button under it
  const dragged = useRef(false);

  const move = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!at && Math.hypot(dx, dy) < DRAG_MIN) return;
    // held from here on, wherever the finger goes: off the disc, or off the preview
    if (!at) e.currentTarget.setPointerCapture(e.pointerId);
    setAt(held(p.left + dx, p.top + dy, p.w, p.h));
  };
  const drop = () => {
    const p = press.current;
    press.current = null;
    if (!p || !at) return;
    dragged.current = true;
    keep(placeText(placeOf(at[0], at[1], p.w, p.h)));
    setAt(null);
  };

  const style: CSSProperties = at
    ? { left: at[0], top: at[1] }
    : { [place.side]: GAP, top: `calc(${GAP}px + ${place.at} * (100% - ${DISC + 2 * GAP}px))` };

  return (
    <div
      className="phone-shot"
      style={style}
      onPointerDown={(e) => {
        const box = e.currentTarget.offsetParent?.getBoundingClientRect();
        const disc = e.currentTarget.getBoundingClientRect();
        if (!box) return;
        dragged.current = false;
        press.current = {
          x: e.clientX,
          y: e.clientY,
          left: disc.left - box.left,
          top: disc.top - box.top,
          w: box.width,
          h: box.height,
        };
      }}
      onPointerMove={move}
      onPointerUp={drop}
      onPointerCancel={drop}
      onClickCapture={(e) => {
        if (!dragged.current) return;
        dragged.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <IconButton icon={<Shutter />} label="Attach a picture of the page" disabled={busy} onClick={onShoot} />
    </div>
  );
}
