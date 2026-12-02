import { join } from "node:path";
import { makePaths } from "../../src/core/paths.ts";

/** Where the opt-in integration files install the real adapters, kept across runs. Beside the
 * machine's own directory and never in it: the daemon running on this machine may pin another
 * version, and an install into its directory swaps the adapter under its chats. Two pins sharing
 * one directory also each read the other's package as missing and reinstall over it, every minute,
 * for as long as the file runs. */
export const TEST_AGENTS_DIR = join(makePaths().agentsDir, "..", "agents-test");
