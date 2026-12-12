/** A name for a downloaded file that takes no other file's place: the name as given, or the name
 * with a number before its extension, as Finder numbers a copy. */
export function freeName(name: string, taken: (name: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf(".");
  // a leading dot is a hidden file's name and not an extension
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 2; ; n++) {
    const next = `${stem} ${n}${ext}`;
    if (!taken(next)) return next;
  }
}
