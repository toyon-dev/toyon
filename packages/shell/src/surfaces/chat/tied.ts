// Which attachments of a message are drawn as one chip: a picked element and the picture of the
// preview taken with it. The picture names its elements by selector (`shows`), so the pairing
// holds wherever the list is read from: a box still being written, a message queued or sent.

type Attached = { readonly kind: string };
type Picked = { readonly kind: "pick"; readonly selector: string };
type Pictured = { readonly kind: "image"; readonly shows?: readonly string[] };

/** one chip's worth of a message's attachments: an element with its picture, or a thing alone */
export type Unit<T extends Attached> =
  | { kind: "shot"; pick: Extract<T, { kind: "pick" }>; image: Extract<T, { kind: "image" }> }
  | { kind: "one"; item: T };

const isPick = (a: Attached): a is Picked => a.kind === "pick";
const isImage = (a: Attached): a is Pictured => a.kind === "image";

/**
 * A message's attachments as the chips they are drawn as, in the list's order.
 *
 * A picture taken with exactly one element is one chip with that element, standing where the
 * element stands; the picture's own place in the list is not drawn. A picture taken with several
 * (a box dragged round them) stays a chip of its own beside theirs: it is not the picture of any
 * one of them. Each element has one picture and each picture one element, the first of each that
 * fits: a second picture of an element, or a second element under a selector a box was given
 * back twice, is drawn alone.
 */
export function units<T extends Attached>(list: readonly T[]): Unit<T>[] {
  const pictureOf = new Map<T, T>();
  const paired = new Set<T>();
  for (const image of list) {
    if (!isImage(image) || image.shows?.length !== 1) continue;
    const selector = image.shows[0];
    const pick = list.find((a) => isPick(a) && a.selector === selector && !pictureOf.has(a));
    if (!pick) continue;
    pictureOf.set(pick, image);
    paired.add(image);
  }
  return list.flatMap((item): Unit<T>[] => {
    if (paired.has(item)) return [];
    const image = pictureOf.get(item);
    if (!image) return [{ kind: "one", item }];
    return [
      {
        kind: "shot",
        pick: item as Extract<T, { kind: "pick" }>,
        image: image as Extract<T, { kind: "image" }>,
      },
    ];
  });
}
