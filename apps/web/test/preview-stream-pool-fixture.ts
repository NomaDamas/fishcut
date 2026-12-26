import { mock } from "bun:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";

let opened = 0,
	closed = 0,
	peak = 0;
let opening: Promise<void> | undefined;
let rejectNext = false;
let missingNext = false;
let pictureGate: Promise<void> | undefined;
const unhandled: unknown[] = [];
process.on("unhandledRejection", (error) => unhandled.push(error));
class Missing extends Error {}
mock.module(
	resolve(import.meta.dir, "../src/shared/lib/compositor/sources.ts"),
	() => ({
		ImageSource: class {},
		MediaMissingError: Missing,
		openVideoSource: async () => {
			const stream = ++opened;
			if (missingNext) {
				missingNext = false;
				closed++;
				throw new Missing("missing");
			}
			if (rejectNext) {
				rejectNext = false;
				closed++;
				throw new Error("failed-open");
			}
			peak = Math.max(peak, opened - closed);
			if (opening) await opening;
			let done = false;
			return {
				async picture(time: number) {
					assert.equal(done, false);
					if (pictureGate) await pictureGate;
					return { stream, time };
				},
				release() {},
				close() {
					if (!done) {
						done = true;
						closed++;
					}
				},
			};
		},
	}),
);
const { FrameRenderer } = await import(
	"../src/shared/lib/compositor/frame-renderer.ts"
);
const { recordingCanvas } = await import("./preview-renderer-fixture.ts");
const { createAsset, createDocument, createSegment, createTrack } =
	await import("@fishcut/core/document");
const { createDefaultKinds } = await import("@fishcut/core/kinds");
const kinds = createDefaultKinds();
const count = 500;
const asset = createAsset(kinds, {
	id: "clip",
	kind: "video",
	source: { root: "project", path: "same.mp4", sha256: "0".repeat(64) },
	props: { width: 320, height: 180, duration_us: 1000000, has_audio: false },
});
const doc = {
	...createDocument({
		id: "00000000-0000-4000-8000-000000000001",
		name: "cuts",
		canvas: { width: 320, height: 180, fps: { num: 30, den: 1 } },
	}),
	assets: [asset],
	tracks: [
		createTrack({
			id: "t",
			type: "visual",
			layer: 0,
			segments: Array.from({ length: count }, (_, i) =>
				createSegment(kinds, {
					id: `s${i}`,
					kind: "video",
					asset_id: "clip",
					at_us: i * 1000000,
					duration_us: 1000000,
					source: { in_us: 0, out_us: 1000000 },
				}),
			),
		}),
	],
};
const { canvas, pictures } = recordingCanvas();
const renderer = new FrameRenderer({ canvas, mediaUrl: (id) => id });
renderer.setDocument(doc, {});
for (let i = 0; i < count; i++) await renderer.draw(i * 30);
assert.equal(opened, 1);
assert.equal(closed, 0);
assert.equal(peak, 1);
console.log(
	JSON.stringify({
		segments: count,
		opened,
		closedBeforeDispose: closed,
		retained: opened - closed,
		peak,
	}),
);
const first = doc.tracks[0]?.segments[0];
assert(first);
const overlap = {
	...doc,
	tracks: [0, 1].map((i) =>
		createTrack({
			id: `overlay${i}`,
			type: "visual",
			layer: i,
			segments: [
				{
					...first,
					id: `overlap${i}`,
					source: { in_us: i * 20000, out_us: 1000000 + i * 20000 },
				},
			],
		}),
	),
};
renderer.setDocument(overlap, {});
await renderer.draw(0);
await Promise.resolve();
assert.equal(opened - closed, 2);
assert.equal(
	new Set(pictures.slice(-2).map((p) => (p as { stream: number }).stream)).size,
	2,
);
assert.deepEqual(
	pictures.slice(-2).map((p) => (p as { time: number }).time),
	[0, 20000],
);
console.log(
	JSON.stringify({
		phase: "two-overlays",
		opened,
		closed,
		live: opened - closed,
	}),
);
renderer.setDocument(doc, {});
await renderer.draw(0);
await Promise.resolve();
assert.equal(opened, 2);
assert.equal(opened - closed, 1);
console.log(
	JSON.stringify({
		phase: "sequential-again",
		opened,
		closed,
		live: opened - closed,
	}),
);
assert(asset.source);
const relink = {
	...doc,
	assets: [{ ...asset, source: { ...asset.source, path: "changed.mp4" } }],
};
renderer.setDocument(relink, {});
await renderer.draw(0);
await Promise.resolve();
assert.equal(opened, 3);
assert.equal(opened - closed, 1);
renderer.setDocument({ ...doc, assets: [], tracks: [] }, {});
await renderer.draw(0);
await Promise.resolve();
assert.equal(opened - closed, 0);
renderer.dispose();
await Promise.resolve();
console.log(
	JSON.stringify({ closedAfterDispose: closed, live: opened - closed }),
);

// A retired pending open must close without drawing, and cannot poison the new asset's slot.
let resume: (() => void) | undefined;
opening = new Promise<void>((resolve) => {
	resume = resolve;
});
const pendingCanvas = recordingCanvas();
const pendingRenderer = new FrameRenderer({
	canvas: pendingCanvas.canvas,
	mediaUrl: (id) => id,
});
pendingRenderer.setDocument(doc, {});
const oldDraw = pendingRenderer.draw(0);
pendingRenderer.setDocument(relink, {});
opening = undefined;
const freshDraw = pendingRenderer.draw(0);
resume?.();
assert.equal(await oldDraw, undefined);
assert.equal((await freshDraw)?.frame, 0);
assert.equal(pendingCanvas.pictures.length, 1);
assert.equal(opened - closed, 1);
pendingRenderer.dispose();
await Promise.resolve();
assert.equal(opened - closed, 0);
opening = new Promise<void>((resolve) => {
	resume = resolve;
});
const disposing = new FrameRenderer({
	canvas: recordingCanvas().canvas,
	mediaUrl: (id) => id,
});
disposing.setDocument(doc, {});
const abandoned = disposing.draw(0);
disposing.dispose();
resume?.();
assert.equal(await abandoned, undefined);
await Promise.resolve();
assert.equal(opened - closed, 0);

// An obsolete never-settling open cannot hold either direct draws or the request pump.
async function bounded<T>(work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error("obsolete source blocked current document")),
					1000,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
const solid = createAsset(kinds, {
	id: "solid",
	kind: "solid",
	props: { width: 320, height: 180, color: "#000" },
});
const fresh = {
	...doc,
	assets: [solid],
	tracks: [
		createTrack({
			id: "solid-track",
			type: "visual",
			layer: 0,
			segments: [
				createSegment(kinds, {
					id: "solid-segment",
					kind: "solid",
					asset_id: "solid",
					at_us: 0,
					duration_us: 1000000,
				}),
			],
		}),
	],
};
opening = new Promise<void>(() => {});
rejectNext = true;
const unresponsive = new FrameRenderer({
	canvas: recordingCanvas().canvas,
	mediaUrl: (id) => id,
});
unresponsive.setDocument(overlap, {});
const stuck = unresponsive.draw(0);
await Promise.resolve();
await Promise.resolve();
unresponsive.setDocument(fresh, {});
assert.equal((await bounded(unresponsive.draw(0)))?.frame, 0);
assert.equal(await bounded(stuck), undefined);
unresponsive.dispose();
let drawn: (() => void) | undefined;
const shown = new Promise<void>((resolve) => {
	drawn = resolve;
});
const pump = new FrameRenderer({
	canvas: recordingCanvas().canvas,
	mediaUrl: (id) => id,
	onDrawn: () => drawn?.(),
});
pump.setDocument(doc, {});
pump.request(0);
await Promise.resolve();
pump.setDocument(fresh, {});
pump.request(0);
await bounded(shown);
pump.dispose();
const stopped = new FrameRenderer({
	canvas: recordingCanvas().canvas,
	mediaUrl: (id) => id,
});
stopped.setDocument(doc, {});
const abandonedForever = stopped.draw(0);
stopped.dispose();
assert.equal(await bounded(abandonedForever), undefined);
console.log(
	JSON.stringify({
		phase: "never-resolving-obsolete-open",
		direct: "rendered",
		pump: "rendered",
		disposed: "settled",
	}),
);

const sameDocument = {
	...overlap,
	assets: [...overlap.assets, solid],
	tracks: [
		...overlap.tracks,
		...fresh.tracks.map((track) => ({
			...track,
			layer: 3,
			segments: track.segments.map((s) => ({ ...s, at_us: 2000000 })),
		})),
	],
};
rejectNext = true;
const seek = new FrameRenderer({
	canvas: recordingCanvas().canvas,
	mediaUrl: (id) => id,
});
seek.setDocument(sameDocument, {});
const failed = seek.draw(0).then(
	() => "unexpected success",
	(error) => (error as Error).message,
);
const later = seek.draw(60);
assert.equal(await bounded(failed), "failed-open");
assert.equal((await bounded(later))?.frame, 60);
seek.dispose();
opening = undefined;
let releasePicture: (() => void) | undefined;
pictureGate = new Promise<void>((resolve) => {
	releasePicture = resolve;
});
const raceCanvas = recordingCanvas();
const race = new FrameRenderer({
	canvas: raceCanvas.canvas,
	mediaUrl: (id) => id,
});
race.setDocument(doc, {});
const stalePicture = race.draw(0);
await Promise.resolve();
await Promise.resolve();
const queuedOld = race.draw(30);
race.setDocument(fresh, {});
assert.equal(await bounded(stalePicture), undefined);
assert.equal(await bounded(queuedOld), undefined);
assert.equal((await bounded(race.draw(0)))?.frame, 0);
releasePicture?.();
await Bun.sleep(0);
assert.equal(raceCanvas.pictures.length, 0);
race.dispose();
assert.deepEqual(unhandled, []);
console.log(
	JSON.stringify({
		phase: "failed-draw-lease",
		sameDocumentSeek: "rendered",
		latePicture: "discarded",
		oldQueued: "discarded",
		unhandled: unhandled.length,
	}),
);

// Missing-media failures retain the existing negative cache, without leasing a live decoder.
pictureGate = undefined;
missingNext = true;
const absent = new FrameRenderer({
	canvas: recordingCanvas().canvas,
	mediaUrl: (id) => id,
});
absent.setDocument(doc, {});
const beforeMissing = opened;
for (let frame = 0; frame < 3; frame++)
	assert.equal(
		await absent.draw(frame).then(
			() => "unexpected",
			(error) => (error as Error).message,
		),
		"missing",
	);
assert.equal(opened - beforeMissing, 1);
absent.dispose();
