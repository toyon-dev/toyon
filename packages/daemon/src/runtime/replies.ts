// Which bytes sent to a pty are the terminal's own answers and not a person's. A program that
// asks the terminal about itself (its device attributes, where the cursor is, a colour, whether it
// has focus) is answered by the terminal over the same channel a keystroke takes, and the pane
// forwards both alike. Whether a proc was typed into decides who owns its exit and whether a
// rerun may pull it away, so the answers must not count.

/** an SGR mouse report; group 1 is the button code, whose bit 32 marks motion */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ESC
const SGR_MOUSE = /\u001b\[<(\d+);\d+;\d+[Mm]/y;

/** device attributes (primary and secondary), a status or cursor position report, a mode report,
 * a window size report, a keyboard flags report, a graphics attribute report (what a program
 * that draws pictures asks before it does), and focus in or out */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ESC
const CSI_REPLY = /\u001b\[(?:[?>][\d;]*c|\d*n|\??\d+;\d+R|\??\d+;\d+\$y|[468];\d+;\d+t|\?\d+u|\?\d+(?:;\d+)+S|[IO])/y;

/** a whole DCS, OSC, PM or APC string: a setting or colour report. No key sends one. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ESC and BEL
const STRING_REPLY = /\u001b[P\]^_][^\u0007\u001b]*(?:\u0007|\u001b\\)/y;

/** how many characters of `data` at `at` are one whole reply; 0 when what stands there is not one */
function replyAt(data: string, at: number): number {
  SGR_MOUSE.lastIndex = at;
  const mouse = SGR_MOUSE.exec(data);
  // the pointer crossing the terminal under any-motion tracking is nobody deciding anything; a
  // press, a release and the wheel are
  if (mouse) return Number(mouse[1]) & 32 ? mouse[0].length : 0;
  for (const re of [CSI_REPLY, STRING_REPLY]) {
    re.lastIndex = at;
    const m = re.exec(data);
    if (m) return m[0].length;
  }
  return 0;
}

/** Whether a chunk of terminal input is made of the terminal's own replies and nothing else. An
 * answer this does not know reads as a person's, which is the safe side: the proc is then left
 * alone where it might have been rerun. One sequence is both: a cursor report for row 1 with a
 * second number is also what Shift+F3 sends, and it reads as a reply. */
export function isTerminalReply(data: string): boolean {
  for (let at = 0; at < data.length; ) {
    const n = replyAt(data, at);
    if (n === 0) return false;
    at += n;
  }
  return true;
}
