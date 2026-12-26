// Order-of-magnitude check of snapshot history at a large project: 20 tracks x 200 segments = 4,000
// segments, 10,000 edits. Bounds are generous (about 100x the measured numbers) so the test catches a lost
// structural sharing or an accidental full copy, not machine noise. Numbers are printed for the record.
import { expect, test } from "bun:test";
import {
	type ApplyOptions,
	type CommandInput,
	CommandRunner,
	createDefaultCommands,
	diffDocuments,
} from "../commands/index.ts";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { kinds, SHA } from "../test/fixtures/sample-document.ts";
import { History } from "./index.ts";

const TRACKS = 20;
const SEGMENTS = 200;
const EDITS = 10_000;
const SEG_US = 1_000_000;

function bigDocument(): VideoDocument {
	const asset = createAsset(kinds, {
		id: "asset_long",
		kind: "video",
		source: { root: "project", path: "media/long.mp4", sha256: SHA },
		props: { duration_us: SEGMENTS * SEG_US, width: 1080, height: 1920 },
	});
	const tracks = Array.from({ length: TRACKS }, (_, t) =>
		createTrack({
			id: `trk_${t}`,
			type: "visual",
			layer: t,
			segments: Array.from({ length: SEGMENTS }, (_, s) =>
				createSegment(kinds, {
					id: `seg_${t}_${s}`,
					kind: "video",
					asset_id: "asset_long",
					at_us: s * SEG_US,
					duration_us: SEG_US,
					source: { in_us: s * SEG_US, out_us: (s + 1) * SEG_US },
				}),
			),
		}),
	);
	return { ...createDocument({ name: "big" }), assets: [asset], tracks };
}

/** Skips the whole-document check so the numbers show the history cost alone (the check is timed apart). */
class TrustedRunner extends CommandRunner {
	override apply(
		doc: VideoDocument,
		input: CommandInput,
		options: ApplyOptions = {},
	) {
		return super.apply(doc, input, { ...options, skipValidation: true });
	}
}

const edit = (k: number) => ({
	type: "segment.set_transform",
	params: {
		segment_id: `seg_${k % TRACKS}_${(k * 7) % SEGMENTS}`,
		props: { y: ((k % 100) - 50) / 100 },
	},
});

const us = (ms: number) => (ms * 1000).toFixed(2);

test("history at 4,000 segments and 10,000 edits stays in the measured order of magnitude", () => {
	const doc = bigDocument();
	expect(validateDocument(doc, kinds)).toEqual([]);
	const registry = createDefaultCommands();

	// full apply path (command + validateDocument + diff), fewer runs because the check reads every node
	const checked = new History(new CommandRunner(kinds, registry), doc);
	let t0 = performance.now();
	const CHECKED = 50;
	for (let k = 0; k < CHECKED; k++)
		expect(checked.apply(edit(k), { actor: "human", label: "y" }).ok).toBe(
			true,
		);
	const checkedMs = (performance.now() - t0) / CHECKED;

	const history = new History(new TrustedRunner(kinds, registry), doc);
	Bun.gc(true);
	const heap0 = process.memoryUsage().heapUsed;
	t0 = performance.now();
	for (let k = 0; k < EDITS; k++)
		history.apply(edit(k), { actor: "human", label: "y" });
	const editMs = (performance.now() - t0) / EDITS;
	Bun.gc(true);
	const entryKB = (process.memoryUsage().heapUsed - heap0) / EDITS / 1024;
	expect(history.entries).toHaveLength(EDITS);

	const last = history.entries.at(-1);
	if (!last) throw new Error("no entry");
	t0 = performance.now();
	const changes = diffDocuments(last.before, last.after);
	const diffMs = performance.now() - t0;
	expect(Object.keys(changes)).toHaveLength(1);

	t0 = performance.now();
	for (let k = 0; k < EDITS; k++) history.undo();
	const undoMs = (performance.now() - t0) / EDITS;
	expect(history.doc).toBe(doc);
	t0 = performance.now();
	for (let k = 0; k < EDITS; k++) history.redo();
	const redoMs = (performance.now() - t0) / EDITS;

	console.log(
		`[history perf] ${TRACKS * SEGMENTS} segments, ${EDITS} edits: ` +
			`edit+record ${us(editMs)}µs, entry ${entryKB.toFixed(2)}KB, changed-node diff ${us(diffMs)}µs, ` +
			`undo ${us(undoMs)}µs, redo ${us(redoMs)}µs; with validateDocument ${us(checkedMs)}µs per apply`,
	);
	expect(editMs).toBeLessThan(0.5); // < 500µs (measured tens of µs)
	expect(entryKB).toBeLessThan(50);
	expect(diffMs).toBeLessThan(5);
	expect(undoMs).toBeLessThan(0.05); // < 50µs
	expect(redoMs).toBeLessThan(0.05);
	expect(checkedMs).toBeLessThan(200);
}, 60_000);
