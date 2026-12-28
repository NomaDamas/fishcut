// Imported first by every test that runs `./fishcut capcut` edits in-process: an edit goes into the history of a
// daemon (src/capcut-edit/history.ts), and the CLI finds the daemon by FISHCUT_DATA_DIR. This gives the test file
// its own throwaway data folder (under /tmp: a Unix socket path holds at most 104 bytes on macOS), so no test ever
// reaches ~/.fishcut. The folder and its daemon go when the run is done with them (scripts/test-cleanup.ts).
import "../../../scripts/test-preload.ts";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { removeAfterTests } from "../../../scripts/test-cleanup.ts";

export const EDIT_DATA_DIR = mkdtempSync(join("/tmp", "fc-capcut-edit."));
process.env.FISHCUT_DATA_DIR = EDIT_DATA_DIR;
removeAfterTests(EDIT_DATA_DIR);
