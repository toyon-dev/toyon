#!/usr/bin/env bun
// The whole gate, its steps side by side: `bun scripts/check.ts`. The steps share no output and
// none reads what another writes (no test opens the built bridge), so the wait is the slowest
// step, the tests, and not the sum.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { heldEnv, holdMachineSlot } from "./slot.ts";

const root = resolve(import.meta.dir, "..");
const STEPS: Record<string, string[]> = {
  typecheck: ["run", "typecheck"],
  lint: ["run", "lint"],
  test: ["run", "test"],
  bridge: ["run", "--cwd", "packages/bridge", "build"],
};
// The Mac app's Electron half sits outside the workspace, so that an install never downloads
// Electron, and outside the typecheck above, which has no Electron types to read it with. A
// machine that has installed it there builds the app, and checks that half too.
if (existsSync(join(root, "packages", "desktop", "electron", "node_modules", "electron"))) {
  STEPS.desktop = ["run", "typecheck:desktop"];
}

// queued behind the machine's other runs before any step starts
await holdMachineSlot("check");

const runs = Object.entries(STEPS).map(async ([name, args]) => {
  // the slot goes down to each step (`test` gates itself when run alone), so none queues for one of its own
  const proc = Bun.spawn([process.execPath, ...args], { cwd: root, env: heldEnv(), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  // a step's output whole, when it ends, so two steps never interleave
  await drain(process.stdout, out);
  await drain(process.stderr, err);
  return code === 0 ? null : name;
});

const failed = (await Promise.all(runs)).filter((name) => name !== null);
if (failed.length) console.error(`check failed: ${failed.join(", ")}`);
// an exit code, not process.exit: a write to a pipe is still draining when the step's output is
// large, and exit would cut it off right where a failure is printed
process.exitCode = failed.length ? 1 : 0;

function drain(stream: NodeJS.WriteStream, text: string): Promise<void> {
  return new Promise((done) => {
    if (text.length === 0) return done();
    stream.write(text, () => done());
  });
}
