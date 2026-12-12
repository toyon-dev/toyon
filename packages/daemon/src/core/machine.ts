// What this machine has to build with: the tools an agent reaches for first, found on the
// daemon's PATH. Read for the sentence each message carries when one is missing (agent/prompt.ts)
// and for the runner a new project's settings are guessed with (repos/config.ts).
//
// On a Mac without developer tools /usr/bin/python3 and /usr/bin/git are Apple's placeholders,
// and running one opens an install dialog on the person's screen. A placeholder is told by a file
// test and counted as absent; nothing here ever runs one.

import { isAbsolute } from "node:path";
import { isStub, stubbed } from "@toyon/shared/tool-path";
import { GIT } from "../git/exec.ts";

export const MACHINE_TOOLS = ["bun", "git", "node", "npm", "python3"] as const;
export type MachineTool = (typeof MACHINE_TOOLS)[number];
/** each tool's version as it prints it, the empty string for one that is here and would not say,
 * null for one the machine does not have */
export type MachineTools = Record<MachineTool, string | null>;

/** how long an answer stands: long enough that a run of messages asks once, short enough that a
 * tool installed mid-chat is heard of by the next few */
const FRESH_MS = 60_000;
/** a version command that has not answered by now is not going to say anything worth waiting on */
const VERSION_TIMEOUT_MS = 5_000;

export interface MachineDeps {
  /** where a name resolves on the daemon's PATH */
  which: (name: string) => string | null;
  /** what `<file> --version` prints, or null when it fails */
  version: (file: string) => Promise<string | null>;
  stubbed: () => boolean;
  /** the git the daemon itself runs, which is the bundled one where the machine has none */
  git: string;
  now: () => number;
}

async function versionOf(file: string): Promise<string | null> {
  try {
    const p = Bun.spawn([file, "--version"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
      timeout: VERSION_TIMEOUT_MS,
    });
    // both pipes: python 2 printed its version to stderr, and some wrappers still do
    const [out, err, exit] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return exit === 0 ? `${out}\n${err}` : null;
  } catch {
    // gone between the file test and the spawn: no version to name
    return null;
  }
}

const DEFAULTS: MachineDeps = {
  // PATH is read at each call: the daemon places the bundle on it after this module loads
  which: (name) => Bun.which(name, { PATH: process.env.PATH ?? "" }),
  version: versionOf,
  stubbed: () => stubbed(),
  git: GIT,
  now: Date.now,
};

export class Machine {
  private d: MachineDeps;
  private kept: { at: number; tools: Promise<MachineTools> } | null = null;

  constructor(deps: Partial<MachineDeps> = {}) {
    this.d = { ...DEFAULTS, ...deps };
  }

  /** whether /usr/bin's developer commands are Apple's placeholders here */
  stubbed(): boolean {
    return this.d.stubbed();
  }

  /** where the tool is, or null for one that is missing or a placeholder */
  private find(name: MachineTool): string | null {
    const file = name === "git" && isAbsolute(this.d.git) ? this.d.git : this.d.which(name);
    return file && !isStub(file, this.d.stubbed()) ? file : null;
  }

  /** whether the tool is here to run: a file test, read now */
  has(name: MachineTool): boolean {
    return this.find(name) !== null;
  }

  /** every tool with its version, asked at most once a minute */
  tools(): Promise<MachineTools> {
    const now = this.d.now();
    if (this.kept && now - this.kept.at < FRESH_MS) return this.kept.tools;
    const tools = this.read();
    this.kept = { at: now, tools };
    return tools;
  }

  private async read(): Promise<MachineTools> {
    const versions = await Promise.all(
      MACHINE_TOOLS.map(async (name) => {
        const file = this.find(name);
        if (!file) return null;
        // the number alone: "git version 2.39.5 (Apple Git-154)", "v22.1.0" and "Python 3.12.1"
        // all read as a name and a version once the name is put in front
        return (await this.d.version(file))?.match(/\d+(?:\.\d+)+/)?.[0] ?? "";
      }),
    );
    return Object.fromEntries(MACHINE_TOOLS.map((name, i) => [name, versions[i] ?? null])) as MachineTools;
  }
}
