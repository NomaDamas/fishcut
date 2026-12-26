// Where the e2e harness finds the two programs it drives, and what to run when one is missing.
//   Chromium  Playwright 1.64.1 (pinned in the root package.json), headless shell, launched for real.
//   Electron  the 45.0.0 binary installed at apps/desktop/electron (apps/desktop/electron/locations.ts owns the search
//             list and the install command; the export worker uses the same).
// `bun scripts/proof/e2e/tools.ts` prints both and exits 1 when one is missing.
import { resolve } from "node:path";
import {
	ELECTRON_INSTALL_HINT,
	locateElectron,
} from "../../../apps/desktop/electron/locations.ts";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");
export const E2E_DIR = import.meta.dir;

export type ToolStatus =
	| { ok: true; path: string; detail: string }
	| { ok: false; reason: string; fix: string };

export const FIX_CHROMIUM =
	"bun install --frozen-lockfile && bunx playwright install chromium-headless-shell";
export const FIX_ELECTRON = ELECTRON_INSTALL_HINT;

/** `FISHCUT_E2E_REQUIRE=1`: a missing tool fails the test run instead of skipping it (the Proof sets this). */
export function toolsRequired(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.FISHCUT_E2E_REQUIRE === "1";
}

function firstLine(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	// Playwright colours its messages and appends a long call log.
	const plain = text.replace(
		new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"),
		"",
	);
	return (
		plain
			.split("\n")
			.find((line) => line.trim() !== "")
			?.trim() ?? "unknown error"
	);
}

/** Launches headless Chromium once and closes it, so "present" means "starts", not "a file exists". */
export async function probeChromium(): Promise<ToolStatus> {
	try {
		const { chromium } = await import("playwright");
		const browser = await chromium.launch({ headless: true });
		const version = browser.version();
		await browser.close();
		return { ok: true, path: chromium.executablePath(), detail: version };
	} catch (error) {
		return { ok: false, reason: firstLine(error), fix: FIX_CHROMIUM };
	}
}

export function findElectron(
	root = REPO_ROOT,
	env: NodeJS.ProcessEnv = process.env,
): ToolStatus {
	return locateElectron(root, env);
}

export function describeStatus(name: string, status: ToolStatus): string {
	return status.ok
		? `ok   ${name}: ${status.detail} (${status.path})`
		: `MISS ${name}: ${status.reason}\n     fix: ${status.fix}`;
}

if (import.meta.main) {
	const chromium = await probeChromium();
	const electron = findElectron();
	console.log(describeStatus("chromium", chromium));
	console.log(describeStatus("electron", electron));
	process.exit(chromium.ok && electron.ok ? 0 : 1);
}
