// A picture a run command gives of its own screen. A preview adapter stands a page in front of a
// program that can draw itself with no browser (an emulator, a game rendering off screen), and
// names a path that answers with that picture. It is what the `screenshot` tool hands the agent
// when no tab can draw the preview. The command is the person's own code, already run by Toyon;
// what is guarded here is what the answer may be: an image, of a size an agent can be sent, from
// that command and nowhere it points to. A picture cannot say what it is of (the screen as the
// person left it, or one drawn from a cold start; now, or a minute old), so the command may say
// it in a header beside the picture, and the agent is given that sentence with it.

import { IMAGE_MAX_BYTES, IMAGE_MAX_EDGE } from "@toyon/shared";

/** where a command's still is read from */
export interface StillSource {
  /** the run command, as the settings name it */
  name: string;
  /** the path it declares */
  path: string;
  /** that path on the port the command answers on */
  url: string;
  port: number;
}

/** where a worktree's preview command has its still: null for one with none, `down` for one that
 * has one and is not answering */
export type StillAt = StillSource | "down" | null;

export interface Still {
  bytes: Buffer;
  mimeType: "image/png" | "image/jpeg";
  width: number;
  height: number;
  /** what the command said of the picture, in its `STILL_NOTE` header; absent when it said nothing */
  said?: string;
}

/** how long a command has to answer: it is asked for a frame it already has */
const WAIT_MS = 5_000;
/** the header a command writes a sentence about its still in, for the agent to be given */
export const STILL_NOTE = "x-toyon-note";
/** the most of a command's own words an agent is told, with a still or after an input */
const SAID_MAX = 300;

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is taken out
const UNPRINTED = /[\u0000-\u001f\u007f\ufffd]+/g;

/** A command's own words as one line an agent can be told: nothing in it that is not print, and
 * cut to a sentence's length. */
export function oneLine(text: string): string {
  return [...text.replace(UNPRINTED, " ").replace(/\s+/g, " ").trim()].slice(0, SAID_MAX).join("");
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** What kind of image these bytes are and how large, read off its header: a PNG's first chunk, a
 * JPEG's first frame marker. Null for anything else, whatever its name or content type said. */
export function imageSize(b: Uint8Array): Pick<Still, "mimeType" | "width" | "height"> | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 24 && PNG.every((byte, i) => b[i] === byte)) {
    return { mimeType: "image/png", width: v.getUint32(16), height: v.getUint32(20) };
  }
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let at = 2; at + 9 <= b.length; ) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    // a fill byte before a marker, and the markers that stand alone with no length after them
    if (marker === 0xff) at += 1;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) at += 2;
    // a start of frame: every 0xCn but the three that are tables
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { mimeType: "image/jpeg", width: v.getUint16(at + 7), height: v.getUint16(at + 5) };
    } else {
      const length = v.getUint16(at + 2);
      if (length < 2) return null;
      at += 2 + length;
    }
  }
  return null;
}

/** A header's value as its sender wrote it. It arrives a byte a character, so one written as
 * UTF-8 reads as two or three wrong characters for each of its own; bytes that are not UTF-8 are
 * Latin-1, which is what they were read as. */
function headerText(raw: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(raw, (c) => c.charCodeAt(0)));
  } catch {
    return raw;
  }
}

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** The command's still, or the sentence that says why there is none. A redirect is refused and
 * not followed: the picture is the command's own, and a path that answers "look elsewhere" would
 * have the daemon fetch whatever address a page chose. */
export async function readStill(src: StillSource, waitMs = WAIT_MS): Promise<Still | { failed: string }> {
  const where = `${src.path} on \`${src.name}\``;
  const tooBig = `${where} is over ${mb(IMAGE_MAX_BYTES)}, the most a picture can be.`;
  const signal = AbortSignal.timeout(waitMs);
  try {
    const res = await fetch(src.url, {
      redirect: "manual",
      signal,
      // a dev server that checks its host is answered as the proxy answers it
      headers: { host: `localhost:${src.port}`, accept: "image/png, image/jpeg" },
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      return { failed: `${where} answered with a redirect (${res.status}). A still is read from the command itself.` };
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      return { failed: `${where} answered ${res.status}.` };
    }
    if (Number(res.headers.get("content-length")) > IMAGE_MAX_BYTES) {
      await res.body.cancel();
      return { failed: tooBig };
    }
    // counted as it arrives: a body with no length, or a wrong one, is still held to the limit
    const chunks: Uint8Array[] = [];
    const reader = res.body.getReader();
    for (let size = 0; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > IMAGE_MAX_BYTES) {
        await reader.cancel();
        return { failed: tooBig };
      }
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    const image = imageSize(bytes);
    if (!image) return { failed: `${where} did not answer with a PNG or a JPEG.` };
    const { width, height } = image;
    if (width < 1 || height < 1 || width > IMAGE_MAX_EDGE || height > IMAGE_MAX_EDGE) {
      return {
        failed: `${where} is ${width} by ${height} pixels. A picture can be ${IMAGE_MAX_EDGE} on a side at most.`,
      };
    }
    const said = oneLine(headerText(res.headers.get(STILL_NOTE) ?? ""));
    return { bytes, ...image, ...(said ? { said } : {}) };
  } catch {
    // a refused connection, a reset, or the wait running out: there is no picture either way
    return {
      failed: signal.aborted
        ? `${where} did not answer within ${waitMs / 1000} seconds.`
        : `${where} could not be reached.`,
    };
  }
}
