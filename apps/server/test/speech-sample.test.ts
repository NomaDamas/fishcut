// 시험 듣기와 나레이션 목소리 기록 (#1623) through the real daemon with the fake speech providers:
//   speech.sample     one line read with a voice; the document, its history and the pool stay as they are; the audio is
//                     served by GET /api/projects/:id/speech-samples/<name>; the line lands in the speech cache the
//                     narration reads; an API model needs confirm_paid
//   voice_history     making the narration again in place keeps the voices behind it on the new asset's provenance
//                     (the old asset leaves the pool), and `group` makes the synthesis and the alignment one undo
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hashDocument } from "../../../scripts/proof/e2e/document-hash.ts";
import { Daemon } from "../src/daemon.ts";
import {
	pruneSamples,
	SAMPLE_KEEP_MS,
} from "../src/speech/speech-sample-job.ts";

let root: string;
let daemon: Daemon;
let projectId: string;
const previous = process.env.FISHCUT_PROVIDER_MODULES;
// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in integration assertions.
type Answer = { status: number; body: any };
async function call(path: string, body?: unknown): Promise<Answer> {
	const res = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	const type = res.headers.get("content-type") ?? "";
	return {
		status: res.status,
		body: type.includes("json") ? await res.json() : await res.arrayBuffer(),
	};
}
const p = (tail = "") => `/api/projects/${projectId}${tail}`;
const state = async () => (await call(p())).body;
async function run(type: string, params: object) {
	const started = await call(p("/jobs"), { type, params });
	expect(started.status).toBe(200);
	for (let n = 0; n < 40; n++) {
		const job = (await call(`/api/jobs/${started.body.job.id}?wait=2`)).body
			.job;
		if (!["queued", "running"].includes(job.status)) return job;
	}
	throw new Error(`${type} timeout`);
}
const LINES = ["첫 번째 줄입니다", "두 번째 줄은 조금 더 깁니다", "세 번째 줄"];
/** The part of the document these tests read. */
interface Doc {
	assets: {
		id: string;
		provenance?: { params?: { [key: string]: unknown } };
	}[];
	tracks: { segments: { id: string; asset_id: string }[] }[];
	script: { lines: { words: { start_us?: number }[] }[] };
}
const spoken = (doc: Doc) =>
	doc.assets.filter((a) => a.provenance?.params?.line_ids);
const narration = (doc: Doc) => {
	const asset = spoken(doc)[0];
	const seg = doc.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.asset_id === asset?.id);
	return { seg, asset, params: asset?.provenance?.params ?? {} };
};
const wordTimes = (doc: Doc) =>
	doc.script.lines.flatMap((l) => l.words.map((w) => w.start_us));

beforeAll(async () => {
	root = mkdtempSync("/tmp/fc-sample-");
	process.env.FISHCUT_PROVIDER_MODULES = join(
		import.meta.dir,
		"fixtures/generation-provider.ts",
	);
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectId = (
		await call("/api/projects/open", {
			path: join(root, "project"),
			create: true,
			name: "sample",
		})
	).body.project.id;
	const set = await call(p("/apply"), {
		commands: [
			{
				type: "script.set",
				params: { lines: LINES.map((text, i) => ({ id: `l${i + 1}`, text })) },
			},
		],
		label: "script",
	});
	expect(set.status).toBe(200);
});
afterAll(async () => {
	await daemon.stop();
	if (previous === undefined) delete process.env.FISHCUT_PROVIDER_MODULES;
	else process.env.FISHCUT_PROVIDER_MODULES = previous;
	rmSync(root, { recursive: true, force: true });
});

test("a sample reads one line with the voice, serves the audio, and leaves the document alone", async () => {
	const before = await state();
	const job = await run("speech.sample", {
		model: "fake-tts-model",
		voice: "y",
		language: "ko",
		rate: 8,
	});
	expect(job.status).toBe("done");
	const name = job.result.sample as string;
	expect(name).toMatch(/^[0-9a-f]{16}\.wav$/);
	expect(job.result.line_id).toBe("l1");
	expect(job.result.synthesized).toBe(1);
	expect(job.result.duration_us).toBeGreaterThan(0);
	expect(existsSync(join(root, "data/cache/speech-samples", name))).toBe(true);
	const got = await call(p(`/speech-samples/${name}`));
	expect(got.status).toBe(200);
	expect((got.body as ArrayBuffer).byteLength).toBe(job.result.bytes);
	// nothing of the document moved: same content, same history, no new asset, nothing in the project folder
	const after = await state();
	expect(hashDocument(after.doc)).toBe(hashDocument(before.doc));
	expect(after.project.undo.length).toBe(before.project.undo.length);
	expect(after.project.revision).toBe(before.project.revision);
	expect(after.doc.assets).toEqual(before.doc.assets);
	expect(existsSync(join(root, "project/media/speech"))).toBe(false);
	// the same sample again is the same file
	const again = await run("speech.sample", {
		model: "fake-tts-model",
		voice: "y",
		language: "ko",
		rate: 8,
	});
	expect(again.result.sample).toBe(name);
	expect(again.result.synthesized).toBe(0);
	// another voice is another sample
	const other = await run("speech.sample", {
		model: "fake-tts-model",
		voice: "x",
		language: "ko",
		rate: 8,
	});
	expect(other.result.sample).not.toBe(name);
}, 60000);

test("the sample's line is in the speech cache: the narration with that voice does not make it again", async () => {
	const made = await run("speech.synthesize", {
		model: "fake-tts-model",
		voice: "y",
		language: "ko",
		rate: 8,
	});
	expect(made.status).toBe("done");
	// l1 came from the sample's clip, l2 and l3 are new
	expect(made.result.lines.map((l: { cached: boolean }) => l.cached)).toEqual([
		true,
		false,
		false,
	]);
	expect(made.result.synthesized).toBe(2);
	// undo the start of the narration so the next tests begin without one
	await call(p("/undo"), {});
	expect(narration((await state()).doc).seg).toBeUndefined();
}, 60000);

test("a sample refuses what a narration would refuse, and an API model needs the paid confirmation", async () => {
	const bad = async (params: object) =>
		(await call(p("/jobs"), { type: "speech.sample", params })).body.error
			?.code;
	expect(
		await bad({ model: "paid-text_to_speech", voice: "x", language: "ko" }),
	).toBe("paid_confirmation_required");
	expect(
		await bad({
			model: "paid-text_to_speech",
			voice: "x",
			language: "ko",
			confirm_paid: "yes",
		}),
	).toBe("bad_params");
	expect(
		await bad({
			model: "fake-tts-model",
			voice: "x",
			language: "ko",
			line_ids: ["l1", "l2"],
		}),
	).toBe("bad_params");
	expect(
		await bad({
			model: "fake-tts-model",
			voice: "x",
			language: "ko",
			line_ids: ["nope"],
		}),
	).toBe("not_found");
	expect(
		await bad({ model: "fake-tts-model", voice: "zzz", language: "ko" }),
	).toBe("bad_params");
	expect(
		await bad({
			model: "fake-tts-model",
			voice: "x",
			language: "ko",
			segment_id: "s",
		}),
	).toBe("bad_params");
	// a named line is read, not the first one
	const second = await run("speech.sample", {
		model: "fake-tts-model",
		voice: "x",
		language: "ko",
		rate: 8,
		line_ids: ["l2"],
	});
	expect(second.result.line_id).toBe("l2");
}, 60000);

test("the sample route serves only names the job makes", async () => {
	for (const name of ["nope.wav", "..%2Fdocument.json", "0123456789abcdef.wav"])
		expect((await call(p(`/speech-samples/${name}`))).status).toBe(404);
});

test("old samples are pruned when the next is made, the new one stays", () => {
	const dir = join(root, "prune");
	const keep = "aaaaaaaaaaaaaaaa.wav";
	const old = "bbbbbbbbbbbbbbbb.wav";
	const fresh = "cccccccccccccccc.wav";
	Bun.spawnSync(["mkdir", "-p", dir]);
	for (const n of [keep, old, fresh, "notes.txt"]) Bun.write(join(dir, n), "x");
	const later = Date.now() + SAMPLE_KEEP_MS + 60_000;
	pruneSamples(dir, keep, later);
	// every wav older than a day at `later` goes, except the one just made; other files are not touched
	expect(readdirSync(dir).sort()).toEqual([keep, "notes.txt"]);
	rmSync(dir, { recursive: true, force: true });
	// a missing folder is not an error
	pruneSamples(dir, keep);
});

test("making the narration again keeps the voices behind it, one undo undoes the switch", async () => {
	const group = "narration_test";
	const pick = (voice: string) => ({
		model: "fake-tts-model",
		voice,
		language: "ko",
		rate: 8,
	});
	const first = await run("speech.synthesize", pick("x"));
	expect(first.status).toBe("done");
	const segment = first.result.segment_id as string;
	await run("speech.align", { segment_id: segment, model: "fake-align-model" });
	const x = await state();
	expect(narration(x.doc).params.voice_history).toBeUndefined();
	const xTimes = wordTimes(x.doc);
	expect(xTimes.every((t: unknown) => typeof t === "number")).toBe(true);

	// x -> y in place: the old asset leaves the pool, its voice rides on the new one
	const toY = await run("speech.synthesize", {
		...pick("y"),
		segment_id: segment,
		group,
	});
	expect(toY.status).toBe("done");
	await run("speech.align", {
		segment_id: segment,
		model: "fake-align-model",
		group,
	});
	const y = await state();
	expect(narration(y.doc).params.voice).toEqual({ mode: "preset", name: "y" });
	expect(narration(y.doc).params.voice_history).toEqual([
		{ model: "fake-tts-model", voice: { mode: "preset", name: "x" } },
	]);
	expect(spoken(y.doc)).toHaveLength(1);
	expect(y.project.undo.length).toBe(x.project.undo.length + 2);

	// y -> x again: the history now holds y, and x is not listed twice
	const backToX = await run("speech.synthesize", {
		...pick("x"),
		segment_id: segment,
	});
	await run("speech.align", { segment_id: segment, model: "fake-align-model" });
	// x's clips were made by the first run: nothing is synthesized again
	expect(backToX.result.synthesized).toBe(0);
	expect(backToX.result.lines.every((l: { cached: boolean }) => l.cached)).toBe(
		true,
	);
	const x2 = await state();
	expect(narration(x2.doc).params.voice).toEqual({ mode: "preset", name: "x" });
	expect(narration(x2.doc).params.voice_history).toEqual([
		{ model: "fake-tts-model", voice: { mode: "preset", name: "y" } },
	]);
	expect(spoken(x2.doc)).toHaveLength(1);

	// the grouped switch is one undo: the two entries of x -> y ... but y -> x was ungrouped, so undo it twice first
	await call(p("/undo"), {});
	await call(p("/undo"), {});
	const atY = await state();
	expect(narration(atY.doc).params.voice).toEqual({
		mode: "preset",
		name: "y",
	});
	expect(hashDocument(atY.doc)).toBe(hashDocument(y.doc));
	const undone = await call(p("/undo"), {});
	// one request took both entries of the group
	expect(undone.body.undone).toHaveLength(2);
	const atX = await state();
	expect(narration(atX.doc).params.voice).toEqual({
		mode: "preset",
		name: "x",
	});
	expect(narration(atX.doc).params.voice_history).toBeUndefined();
	expect(wordTimes(atX.doc)).toEqual(xTimes);
	expect(hashDocument(atX.doc)).toBe(hashDocument(x.doc));
	// redo brings the whole switch back
	await call(p("/redo"), {});
	expect(narration((await state()).doc).params.voice).toEqual({
		mode: "preset",
		name: "y",
	});
}, 120000);

test("a re-make that fails leaves the voices behind it listed, and the retry keeps them", async () => {
	const x = { model: "fake-tts-model", voice: { mode: "preset", name: "x" } };
	const y = { model: "fake-tts-model", voice: { mode: "preset", name: "y" } };
	const start = await state();
	const segment = narration(start.doc).seg?.id as string;
	// the narration now is y with x behind it (the end of the test above)
	expect(narration(start.doc).params.voice).toEqual(y.voice);
	expect(narration(start.doc).params.voice_history).toEqual([x]);
	// a re-make from the speech cache only fails once the cache is gone: the placeholder stays behind
	rmSync(join(root, "data/cache/speech"), { recursive: true, force: true });
	const failed = await run("speech.synthesize", {
		model: "fake-tts-model",
		voice: "x",
		language: "ko",
		rate: 8,
		segment_id: segment,
		from: "fit",
	});
	expect(failed.status).toBe("failed");
	const mid = await state();
	const placeholder = mid.doc.assets.find(
		(a: { kind?: string }) => a.kind === "placeholder",
	);
	expect(placeholder).toBeDefined();
	// the whole chain rides on the placeholder, the voice it was started for (x) included
	expect(placeholder?.provenance?.params?.voice_history).toEqual([y, x]);
	// the retry with y finishes: x is still behind it
	const retry = await run("speech.synthesize", {
		model: "fake-tts-model",
		voice: "y",
		language: "ko",
		rate: 8,
		segment_id: segment,
	});
	expect(retry.status).toBe("done");
	const end = await state();
	expect(narration(end.doc).params.voice).toEqual(y.voice);
	expect(narration(end.doc).params.voice_history).toEqual([x]);
	expect(
		end.doc.assets.some((a: { kind?: string }) => a.kind === "placeholder"),
	).toBe(false);
}, 120000);
