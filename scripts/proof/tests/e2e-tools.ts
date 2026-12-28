// Shared by the e2e harness tests: which of the two programs they drive are installed, and the `test` function
// that skips (with a warning) when one is not. `FISHCUT_E2E_REQUIRE=1` makes a missing tool a failure instead: the
// tests then run and fail on the missing program, and the Proof sets it.
import { test } from "bun:test";
import {
	describeStatus,
	findElectron,
	probeChromium,
	toolsRequired,
} from "../e2e/tools.ts";

export const chromium = await probeChromium();
export const electron = findElectron();

export const browserTest = chromium.ok || toolsRequired() ? test : test.skip;
export const electronTest = electron.ok || toolsRequired() ? test : test.skip;

if (!chromium.ok && !toolsRequired())
	console.warn(
		`SKIPPING the browser tests\n${describeStatus("chromium", chromium)}`,
	);
if (!electron.ok && !toolsRequired())
	console.warn(
		`SKIPPING the Electron tests\n${describeStatus("electron", electron)}`,
	);
