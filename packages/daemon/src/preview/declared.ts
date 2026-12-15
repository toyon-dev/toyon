// What a preview command says it serves for the agent. Where an adapter gives its still and takes
// its input are facts about the adapter, the same in every project that runs it, so the adapter
// says them itself: one small JSON document at a fixed path, read from the command directly. A
// project's settings name neither path.
//
// A still takes the agent's own page away (shot.ts), so nothing may be read as a declaration that
// was not written as one. A dev server that answers every path with its index page, or with JSON
// of its own, declares nothing: the answer has to be a 200, JSON by its content type, and an
// object that carries the mark only an adapter would write. Guarded as the still is: the
// command's own port, no redirect, a bounded wait, a bounded answer.

import { PREVIEW_PATH, PREVIEW_PATH_MAX } from "@toyon/shared";
import { log } from "../core/log.ts";

/** where a command is asked what it serves */
export const DECLARED_PATH = "/.well-known/toyon-adapter.json";
/** the field of the document that says an adapter wrote it, and the value it holds */
export const DECLARED_MARK = ["toyon", "adapter"] as const;

/** the paths a command declares, each on its own port; `{}` for one that declares nothing */
export interface Declared {
  still?: string;
  input?: string;
}

/** where a command's declaration is read from */
export interface DeclaredSource {
  /** the run command, as the settings name it */
  name: string;
  /** `DECLARED_PATH` on the port the command answers on */
  url: string;
  port: number;
}

/** how long a command has to answer: the document is a few fixed words */
const WAIT_MS = 3_000;
/** the most of an answer that is read; a document past it is not one */
const ANSWER_MAX_BYTES = 4096;

const KEYS = ["still", "input"] as const;

/** A document's text as what it declares: `{}` for anything that is not an adapter's document,
 * and why for one that carries the mark and names a path that cannot be one. A field it does not
 * know is passed over, so a later path needs no new document. */
export function parseDeclared(text: string): Declared | { wrong: string } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    // not JSON, whatever its content type said: nothing was declared
    return {};
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return {};
  const fields = doc as Record<string, unknown>;
  if (fields[DECLARED_MARK[0]] !== DECLARED_MARK[1]) return {};
  const declared: Declared = {};
  for (const key of KEYS) {
    const path = fields[key];
    if (path === undefined) continue;
    if (typeof path !== "string" || path.length > PREVIEW_PATH_MAX || !PREVIEW_PATH.test(path)) {
      return { wrong: `"${key}" is not a path on the command's own port, starting with one slash` };
    }
    declared[key] = path;
  }
  return declared;
}

/** The body as text, or null for one longer than a declaration can be. */
async function bounded(body: ReadableStream<Uint8Array>): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  const reader = body.getReader();
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > ANSWER_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** What the command declares. `{}` once it has answered with anything that is not a declaration:
 * that is an answer, and stands for as long as the command runs. Null when it did not answer (a
 * refused connection, a reset, the wait running out), which says nothing about what it serves. A
 * redirect is an answer and declares nothing: the document is the command's own. */
export async function readDeclared(src: DeclaredSource, waitMs = WAIT_MS): Promise<Declared | null> {
  try {
    const res = await fetch(src.url, {
      redirect: "manual",
      signal: AbortSignal.timeout(waitMs),
      // a dev server that checks its host is answered as the proxy answers it
      headers: { host: `localhost:${src.port}`, accept: "application/json" },
    });
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (res.status !== 200 || type !== "application/json" || !res.body) {
      await res.body?.cancel();
      return {};
    }
    const text = await bounded(res.body);
    if (text === null) return {};
    const declared = parseDeclared(text);
    if ("wrong" in declared) {
      log.warn("adapter", `${DECLARED_PATH} on \`${src.name}\` is ignored: ${declared.wrong}`);
      return {};
    }
    return declared;
  } catch {
    return null;
  }
}
