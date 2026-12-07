// Clean log lines out of a pty's raw bytes. The pane renders the bytes; everything that is not a
// pane (the preview placeholder, the reconnect backfill) reads lines. Piped stdio handed us lines
// for free, so this is what a pty costs: a screen has to be turned back into a transcript.

/** flushed as a line even without a newline, so a proc that never emits one (a spinner redrawing
 * itself forever) cannot grow the pending buffer without bound */
const MAX_PENDING = 64 * 1024;

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI means matching ESC
const ANSI = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|[@-Z\\-_])/g;

const ESC = "\u001b";
/** what opens a string sequence: OSC, DCS, SOS, PM or APC */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ESC
const STRING_OPEN = /\u001b[\]PX^_]/g;
/** what may close one: BEL, or an escape, which is ST when a backslash follows */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ESC and BEL
const STRING_END = /[\u0007\u001b]/g;

/** cursor up n, or to the start of the nth line up: the other way a progress bar redraws. A bar
 * that spans lines (yarn's, pnpm's) climbs over the frame it drew and prints the next one on top,
 * every line newline-terminated, so a transcript that only stripped the escapes would keep each
 * frame as its own rows. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ESC
const UP = /\u001b\[(\d*)[AF]/g;

/** One step of a transcript: drop the last `retract` lines this stream wrote, then add `line`
 * when it is not empty. A bar wiped as its process moves on is a retract alone. */
export interface LogEvent {
  line: string;
  retract: number;
}

/** what a terminal would leave on the line once the process moved on: escape sequences gone, and
 * a `\r` rewrite (a progress bar redrawing in place) collapsed to the last thing written */
function clean(raw: string): string {
  const parts = raw.replace(ANSI, "").split("\r");
  while (parts.length > 1 && !parts[parts.length - 1]?.trim()) parts.pop();
  return (parts[parts.length - 1] ?? "").trimEnd();
}

/** how many lines the cursor-up sequences in `raw` climb, and `raw` without them */
function takeUps(raw: string): [string, number] {
  let n = 0;
  const rest = raw.replace(UP, (_, count: string) => {
    n += count === "" ? 1 : Number(count);
    return "";
  });
  return [rest, n];
}

/** One per stream. Buffers across chunks, since a pty read can end mid-line or mid-escape. */
export class LineSplitter {
  private pending = "";
  /** inside a string sequence whose end has not arrived */
  private inString = false;
  /** an escape the last chunk ended on: the next character says whether it opens or closes a string */
  private held = "";

  /** `chunk` without its string sequences. A string's payload is data for the terminal (a title,
   * a colour, a picture of several megabytes) and never text, and it has no newline to end a
   * line on, so it is dropped as it arrives and not once it is whole. As in a terminal, any
   * escape ends a string, so one that is never closed cannot swallow the output after it. */
  private text(chunk: string): string {
    let data = this.held + chunk;
    this.held = "";
    if (data.endsWith(ESC)) {
      this.held = ESC;
      data = data.slice(0, -1);
    }
    let out = "";
    for (let at = 0; at < data.length; ) {
      const re = this.inString ? STRING_END : STRING_OPEN;
      re.lastIndex = at;
      const m = re.exec(data);
      if (this.inString) {
        if (!m) break;
        this.inString = false;
        // an escape that is not ST is left to open whatever it opens
        at = m.index + (m[0] !== ESC ? 1 : data[m.index + 1] === "\\" ? 2 : 0);
      } else {
        out += data.slice(at, m?.index);
        if (!m) break;
        this.inString = true;
        at = m.index + 2;
      }
    }
    return out;
  }

  /** the lines this chunk completed, blank ones dropped, with the lines they climbed over */
  feed(chunk: string): LogEvent[] {
    this.pending += this.text(chunk);
    const out: LogEvent[] = [];
    const emit = (raw: string) => {
      const [rest, retract] = takeUps(raw);
      const line = clean(rest);
      if (line || retract) out.push({ line, retract });
    };
    for (let nl = this.pending.indexOf("\n"); nl !== -1; nl = this.pending.indexOf("\n")) {
      const raw = this.pending.slice(0, nl);
      this.pending = this.pending.slice(nl + 1);
      emit(raw);
    }
    if (this.pending.length > MAX_PENDING) {
      const raw = this.pending;
      this.pending = "";
      emit(raw);
      return out;
    }
    // a climb acts as soon as it is whole, not when its line ends: a bar wiped at exit is climbed
    // over and erased, and no newline follows
    const [rest, retract] = takeUps(this.pending);
    if (retract) {
      this.pending = rest;
      out.push({ line: "", retract });
    }
    return out;
  }

  /** The stream is over: what it wrote last without a newline, as a line. A program that dies
   * mid-sentence (a panic, a prompt left open) says its last word this way. */
  end(): LogEvent[] {
    const raw = this.pending;
    this.pending = "";
    this.inString = false;
    this.held = "";
    const [rest, retract] = takeUps(raw);
    const line = clean(rest);
    return line || retract ? [{ line, retract }] : [];
  }
}
