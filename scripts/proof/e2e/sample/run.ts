// The sample scenario: the shape every web check of the Proof takes, run against the sample daemon.
//   bun scripts/proof/e2e/sample/run.ts [--fault dom|state|undo|console] [--out <folder>]
// It starts the daemon through the Proof runner's helper, opens the page in headless Chromium, drags a clip and
// checks three layers each time: what is on the screen, what the daemon holds, and the document hash. Then it
// undoes the drag and checks the hash is the starting one (AC-4's first half), and does an edit over the Unix
// socket the way the CLI does, reloads, and undoes it from the page (AC-4's second half).
// Exit 0 only when every step passes; 1 when a step failed; 2 when the harness could not start.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { drag, until } from "../browser.ts";
import { startDaemon } from "../daemon.ts";
import {
	assertHashChanged,
	assertHashEqual,
	readHash,
} from "../document-hash.ts";
import { reportLines, runScenario, type ScenarioStep } from "../scenario.ts";
import { probeChromium } from "../tools.ts";
import { SAMPLE_DAEMON_CMD } from "./daemon-cmd.ts";

const PX_US = 10_000;
const START_US = 1_000_000;
const DRAG_PX = 200;

interface Snapshot {
	document: { tracks: { segments: { id: string; startUs: number }[] }[] };
	undoDepth: number;
}

export function sampleSteps(): ScenarioStep[] {
	let startHash = "";
	let startX = 0;
	const clip = (page: import("playwright").Page) => page.getByTestId("clip");

	return [
		{
			id: "page-loads",
			async run({ page, daemon }) {
				const el = clip(page);
				await el.waitFor({ state: "visible" });
				assert.equal(await el.getAttribute("data-start-us"), String(START_US));
				const snap = (await daemon.json("/api/document")) as Snapshot;
				assert.equal(snap.document.tracks[0]?.segments[0]?.startUs, START_US);
				startHash = await readHash(
					async () =>
						((await daemon.json("/api/document")) as Snapshot).document,
				);
				startX = (await el.boundingBox())?.x ?? Number.NaN;
				return `clip at ${START_US} us (x ${startX}), daemon holds the same, start hash ${startHash.slice(0, 12)}`;
			},
		},
		{
			id: "drag-moves-clip",
			async run({ page, daemon }) {
				const { from, to } = await drag(page, clip(page), { dx: DRAG_PX });
				// screen
				assert.ok(
					Math.abs(to.x - from.x - DRAG_PX) <= 1,
					`clip moved ${to.x - from.x}px on the screen, expected ${DRAG_PX}`,
				);
				const expectedUs = START_US + DRAG_PX * PX_US;
				// the page records the new start after its request, so wait for it rather than read once
				await until(
					async () =>
						(await clip(page).getAttribute("data-start-us")) ===
						String(expectedUs),
					`the clip to carry data-start-us ${expectedUs}`,
					3000,
				);
				// daemon
				const snap = await until(
					async () => {
						const s = (await daemon.json("/api/document")) as Snapshot;
						return s.document.tracks[0]?.segments[0]?.startUs === expectedUs
							? s
							: null;
					},
					`the daemon to hold startUs ${expectedUs}`,
					3000,
				);
				assert.equal(snap.undoDepth, 1, "one drag must be one undo entry");
				// hash
				const hash = await readHash(
					async () =>
						((await daemon.json("/api/document")) as Snapshot).document,
				);
				assertHashChanged(startHash, hash, "after the drag");
				return `dragged ${DRAG_PX}px: screen x ${from.x} -> ${to.x}, daemon startUs ${expectedUs}, one undo entry, hash changed`;
			},
		},
		{
			id: "undo-restores-hash",
			async run({ page, daemon }) {
				await page.getByTestId("undo").click();
				await until(
					async () =>
						Math.abs(((await clip(page).boundingBox())?.x ?? 1e9) - startX) <=
						1,
					"the clip to return to its start on the screen",
					3000,
				);
				const snap = (await daemon.json("/api/document")) as Snapshot;
				assert.equal(snap.document.tracks[0]?.segments[0]?.startUs, START_US);
				assert.equal(snap.undoDepth, 0);
				const hash = await readHash(
					async () =>
						((await daemon.json("/api/document")) as Snapshot).document,
				);
				assertHashEqual(startHash, hash, "after undo");
				return `undo: clip back at x ${startX}, daemon startUs ${START_US}, hash equals the start hash`;
			},
		},
		{
			id: "socket-edit-undone-in-ui",
			async run({ page, daemon }) {
				// an edit that does not come from the page, over the Unix socket like the CLI
				const edited = (await daemon.socketJson("/api/move", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ id: "clip-1", startUs: 500_000 }),
				})) as Snapshot;
				assert.equal(edited.undoDepth, 1, "the socket edit must be one entry");
				await page.reload();
				await until(
					async () =>
						(await clip(page).getAttribute("data-start-us")) === "500000",
					"the reloaded page to show the socket edit",
					3000,
				);
				await page.getByTestId("undo").click();
				await until(
					async () =>
						(await clip(page).getAttribute("data-start-us")) ===
						String(START_US),
					"the page's undo to revert the socket edit",
					3000,
				);
				const hash = await readHash(
					async () =>
						((await daemon.json("/api/document")) as Snapshot).document,
				);
				assertHashEqual(
					startHash,
					hash,
					"after undoing the socket edit in the page",
				);
				return "edit over the socket shows on reload, one undo in the page reverts it, hash equals the start hash";
			},
		},
	];
}

async function main(): Promise<number> {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: { fault: { type: "string" }, out: { type: "string" } },
	});
	const chromium = await probeChromium();
	if (!chromium.ok) {
		console.error(
			`chromium is not usable: ${chromium.reason}\nfix: ${chromium.fix}`,
		);
		return 2;
	}
	const outDir =
		values.out ??
		join(
			process.env.FISHCUT_PROOF_WORK ??
				mkdtempSync(join(tmpdir(), "current-e2e-out.")),
			"e2e-sample",
		);
	const daemon = await startDaemon({
		cmd: SAMPLE_DAEMON_CMD,
		attach: false,
		env: values.fault ? { SAMPLE_FAULT: values.fault } : {},
	}).catch((error: Error) => {
		console.error(error.message);
		return null;
	});
	if (!daemon) return 2;
	try {
		const report = await runScenario({
			name: values.fault ? `sample[fault=${values.fault}]` : "sample",
			url: daemon.url,
			steps: sampleSteps(),
			daemon,
			outDir,
		});
		for (const line of reportLines(report, outDir)) console.log(line);
		return report.status === "pass" ? 0 : 1;
	} finally {
		await daemon.stop();
	}
}

if (import.meta.main) process.exit(await main());
