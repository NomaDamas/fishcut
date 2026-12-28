// End to end through the real daemon and CLI with the fake speech providers (FISHCUT_PROVIDER_MODULES):
// script -> speech synthesize (placeholder, worker, writeBack) -> speech align (one system entry, bound
// captions measured) -> undo/redo keeps the written-back narration -> redo from fit into the same segment.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-speech.ts");
let root: string;
let daemon: RunningDaemon;
let project: string;

beforeAll(async () => {
	root = tempDir("fc-speech.");
	// Bun.spawn does not see later process.env writes, so the module list goes in explicitly
	daemon = await startDaemon(root, { FISHCUT_PROVIDER_MODULES: FAKE });
	project = join(root, "short");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
const readDoc = (): any =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
const segOf = (doc: any, id: string) =>
	// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
	doc.tracks.flatMap((t: any) => t.segments).find((s: any) => s.id === id);
// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
const words = (doc: any) => doc.script.lines.flatMap((l: any) => l.words);
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);

describe("speech jobs through the daemon", () => {
	// 31087dafd: provenance keeps the user's written script, in order, independently of speech normalization.
	test("completed narration records the original text of each generated script line", async () => {
		// lines with numbers the rules read differently; a Latin-letter word would need a reading first (#2193)
		const examples = ["30일, 2~3배", "별빛 아래 작은 강", "세 번째 줄 24시간"];
		for (const count of [1, 2, 3]) {
			const dir = join(root, `provenance-${count}`);
			const result = await cli(daemon.dataDir, ["create", dir, "--json"]);
			expect(result.code, result.stderr).toBe(0);
			const lines = examples
				.slice(0, count)
				.map((text, i) => ({ id: `line-${i}`, text }));
			const call = (...args: string[]) =>
				cli(daemon.dataDir, ["--project", dir, ...args, "--json"]);
			const loaded = await call(
				"apply",
				JSON.stringify({ type: "script.set", params: { lines } }),
			);
			expect(loaded.code, loaded.stderr).toBe(0);
			const made = await call(
				"speech",
				"synthesize",
				"--skip-stage-check",
				"--params",
				JSON.stringify({ model: "fake-tts-model", voice: "x" }),
				"--wait",
			);
			expect(made.json.job.status).toBe("done");
			const doc = JSON.parse(readFileSync(join(dir, "document.json"), "utf8"));
			const source = doc.assets.find(
				(a: { id: string }) =>
					a.id === segOf(doc, made.json.job.result.segment_id).asset_id,
			);
			expect(source.provenance.params.line_ids).toEqual(lines.map((l) => l.id));
			expect(source.provenance.params.line_texts).toEqual(
				lines.map((l) => l.text),
			);
		}
	}, 30_000);

	test("synthesize, align, undo/redo, redo from fit", async () => {
		expect(
			(await cli(daemon.dataDir, ["create", project, "--json"])).code,
		).toBe(0);
		const empty = await run([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			'{"model":"fake-tts-model","voice":"x"}',
			"--json",
		]);
		expect(empty.json.error.code).toBe("no_script");

		const setup = await run([
			"apply",
			JSON.stringify([
				{
					type: "script.set",
					params: {
						lines: [
							{ id: "l1", text: "터미널 한 줄로 쓰는" },
							{ id: "l2", text: "오픈소스 세 개" },
						],
					},
				},
				{
					type: "track.add",
					params: { id: "trk_cap", type: "visual", layer: 1 },
				},
				...["l1", "l2"].map((l, i) => ({
					type: "segment.add",
					params: {
						track_id: "trk_cap",
						id: `cap_${l}`,
						asset: { id: `txt_${l}`, kind: "text", props: { text: l } },
						at_us: i * 2_000_000,
						duration_us: 2_000_000,
					},
				})),
				{
					type: "segment.set_anchors",
					params: {
						segment_id: "cap_l1",
						start: { word_id: "l1.w1", edge: "start" },
						end: { word_id: "l1.w4", edge: "end" },
					},
				},
				{
					type: "segment.set_anchors",
					params: {
						segment_id: "cap_l2",
						start: { word_id: "l2.w1", edge: "start" },
						end: { word_id: "l2.w3", edge: "end" },
					},
				},
			]),
			"--json",
		]);
		expect(setup.code).toBe(0);

		const t0 = performance.now();
		const synth = await run([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({ model: "fake-tts-model", voice: "x", rate: 8 }),
			"--wait",
			"--json",
		]);
		expect(synth.code).toBe(0);
		const job = synth.json.job;
		expect(job.status).toBe("done");
		expect(job.result.synthesized).toBe(2);
		const segId = job.result.segment_id as string;
		let doc = readDoc();
		const narr = segOf(doc, segId);
		expect(narr).toMatchObject({
			kind: "audio",
			timing: "measured",
			duration_us: job.result.duration_us,
		});
		expect(narr.source).toEqual({ in_us: 0, out_us: job.result.duration_us });
		const mat = doc.assets.find((m: { id: string }) => m.id === narr.asset_id);
		expect(mat.kind).toBe("audio");
		expect(mat.provenance).toMatchObject({
			provider: "fake-tts",
			job_id: job.id,
		});
		expect(mat.provenance.params.line_spans).toHaveLength(2);
		const file = join(project, mat.source.path);
		expect(existsSync(file)).toBe(true);
		expect(mat.source.sha256).toBe(
			createHash("sha256").update(readFileSync(file)).digest("hex"),
		);
		expect(
			doc.assets.some((m: { kind: string }) => m.kind === "placeholder"),
		).toBe(false);
		expect(segOf(doc, "cap_l1").timing).toBe("estimated");

		// a person turns the narration down; then the AI aligns
		expect(
			(
				await run([
					"apply",
					JSON.stringify({
						type: "segment.set_audio",
						params: { segment_id: segId, props: { volume: 0.5 } },
					}),
					"--actor",
					"human",
					"--label",
					"volume",
				])
			).code,
		).toBe(0);
		const align = await run([
			"speech",
			"align",
			"--params",
			JSON.stringify({ segment_id: segId, model: "fake-align-model" }),
			"--wait",
			"--json",
		]);
		expect(align.code).toBe(0);
		expect(align.json.job.result.words).toBe(7);
		const ms = Math.round(performance.now() - t0);
		console.log(`speech e2e (fake providers): synthesize + align ${ms} ms`);
		doc = readDoc();
		const ws = words(doc);
		expect(
			ws.every((w: { start_us?: number }) => typeof w.start_us === "number"),
		).toBe(true);
		const spans = mat.provenance.params.line_spans;
		expect(ws[0].start_us).toBeGreaterThanOrEqual(spans[0].onset_us); // #748
		expect(segOf(doc, "cap_l1")).toMatchObject({
			timing: "measured",
			at_us: ws[0].start_us,
		});
		expect(segOf(doc, "cap_l2")).toMatchObject({
			timing: "measured",
			at_us: ws[4].start_us,
		});
		const aligned = readFileSync(join(project, "document.json"), "utf8");
		const show = await run(["show", "--json"]);
		const top = show.json.project.undo.at(-1);
		expect(top).toMatchObject({
			actor: "system",
			label: "단어 시각 맞추기",
			commands: ["script.set_word_times"],
		});

		// undo the alignment, then the human edit: the narration stays written back
		await run(["undo"]);
		doc = readDoc();
		expect(
			words(doc).some((w: { start_us?: number }) => w.start_us !== undefined),
		).toBe(false);
		expect(segOf(doc, "cap_l1").timing).toBe("estimated");
		await run(["undo"]);
		doc = readDoc();
		expect(segOf(doc, segId).kind).toBe("audio");
		expect(
			doc.assets.some((m: { kind: string }) => m.kind === "placeholder"),
		).toBe(false);
		// undo the placement too: the narration is gone; redo brings back the finished audio, not the placeholder
		await run(["undo"]);
		expect(segOf(readDoc(), segId)).toBeUndefined();
		await run(["redo"]);
		doc = readDoc();
		expect(segOf(doc, segId)).toMatchObject({
			kind: "audio",
			asset_id: mat.id,
		});
		await run(["redo"]);
		await run(["redo"]);
		expect(readFileSync(join(project, "document.json"), "utf8")).toBe(aligned);

		// #827: a new rate from the cached clips, no synthesis, same segment, the person's volume kept
		const fit = await run([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({
				model: "fake-tts-model",
				voice: "x",
				rate: 10,
				from: "fit",
				segment_id: segId,
			}),
			"--wait",
			"--json",
		]);
		expect(fit.json.job?.error ?? fit.json.error ?? null).toBe(null);
		expect(fit.json.job.result.synthesized).toBe(0);
		doc = readDoc();
		const again = segOf(doc, segId);
		expect(again.props.volume).toBe(0.5);
		expect(again.duration_us).toBe(fit.json.job.result.duration_us);
		expect(again.duration_us).toBeLessThan(narr.duration_us);

		// #1623: 시험 듣기 reads one line to a file and leaves the document and its history alone
		const beforeSample = readFileSync(join(project, "document.json"), "utf8");
		const undoBefore = (await run(["show", "--json"])).json.project.undo.length;
		const sample = await run([
			"speech",
			"sample",
			"--params",
			JSON.stringify({ model: "fake-tts-model", voice: "y", rate: 8 }),
			"--wait",
			"--json",
		]);
		expect(sample.json.job?.error ?? sample.json.error ?? null).toBe(null);
		expect(sample.json.job.status).toBe("done");
		expect(sample.json.job.result.sample).toMatch(/^[0-9a-f]{16}\.wav$/);
		expect(sample.json.job.result.line_id).toBe("l1");
		expect(readFileSync(join(project, "document.json"), "utf8")).toBe(
			beforeSample,
		);
		expect((await run(["show", "--json"])).json.project.undo.length).toBe(
			undoBefore,
		);
		expect(
			existsSync(
				join(
					daemon.dataDir,
					"cache/speech-samples",
					sample.json.job.result.sample,
				),
			),
		).toBe(true);
	}, 60_000);

	test("style defaults, per-speaker voices, voice effects and sampling (#866)", async () => {
		const p2 = join(root, "dialogue");
		const run2 = (args: string[]) =>
			cli(daemon.dataDir, ["--project", p2, ...args]);
		expect((await cli(daemon.dataDir, ["create", p2, "--json"])).code).toBe(0);
		expect(
			(
				await run2([
					"apply",
					JSON.stringify({
						type: "script.set",
						params: {
							lines: [
								{ id: "l1", text: "이거 왜 안 돼", speaker: "aiden" },
								{ id: "l2", text: "그건 안 됩니다", speaker: "clawd" },
								{ id: "l3", text: "내레이션 한 줄" },
							],
						},
					}),
				])
			).code,
		).toBe(0);
		const synth = (params: object) =>
			run2([
				"speech",
				"synthesize",
				"--skip-stage-check",
				"--params",
				JSON.stringify(params),
				"--wait",
				"--json",
			]);
		// the style names its Korean voice: Supertonic 3 M1 (refused here only because Z9 is not one of its voices)
		const wrong = await synth({ style: "dev-demo", voice: "Z9" });
		expect(wrong.json.error.code).toBe("bad_params");
		expect(wrong.json.error.message).toContain("supertonic-3");
		expect((await synth({ style: "nope" })).json.error.message).toContain(
			"unknown style",
		);
		expect(
			(
				await synth({
					model: "fake-tts-model",
					voice: "x",
					fx: { preset: "radioo" },
				})
			).json.error.message,
		).toContain("is not a voice effect");
		expect(
			(
				await synth({
					model: "fake-tts-model",
					voice: "x",
					sampling: { temperature: 9 },
				})
			).json.error.message,
		).toContain("temperature");

		const done = await synth({
			style: "dev-demo",
			model: "fake-tts-model",
			voice: "x",
			speakers: { clawd: { model: "fake-tts-model", voice: "y" } },
			fx: { lines: { l2: "radio" } },
		});
		expect(done.json.job?.error ?? done.json.error ?? null).toBe(null);
		const r = done.json.job.result;
		expect(r.synthesized).toBe(3);
		// a named speaker with a voice speaks with it; aiden has none here, so the narration voice
		expect(
			r.lines.map((l: { line_id: string; voice: { name: string } }) => [
				l.line_id,
				l.voice.name,
			]),
		).toEqual([
			["l1", "x"],
			["l2", "y"],
			["l3", "x"],
		]);
		const doc = JSON.parse(readFileSync(join(p2, "document.json"), "utf8"));
		const seg = doc.tracks
			// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
			.flatMap((t: any) => t.segments)
			// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
			.find((s: any) => s.id === r.segment_id);
		// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
		const asset = doc.assets.find((a: any) => a.id === seg.asset_id);
		expect(asset.provenance.params).toMatchObject({
			style: "dev-demo",
			rate: 8.5, // the style's rate
			speakers: { clawd: { model: "fake-tts-model", voice: { name: "y" } } },
			fx: { lines: { l2: "radio" } },
		});
		expect(asset.provenance.params.fx_report.regions[0].lines).toEqual(["l2"]);
	}, 60_000);

	test("the narration is brought to the script style's loudness, and only then (#1391)", async () => {
		const styled = join(root, "styled");
		const plain = join(root, "plain");
		const at = (dir: string, args: string[]) =>
			cli(daemon.dataDir, ["--project", dir, ...args]);
		const script = JSON.stringify({
			type: "script.set",
			params: {
				lines: [{ id: "l1", text: "터미널 한 줄로 쓰는 오픈소스 세 개" }],
			},
		});
		const synth = (dir: string, extra: object = {}) =>
			at(dir, [
				"speech",
				"synthesize",
				"--skip-stage-check",
				"--params",
				JSON.stringify({ model: "fake-tts-model", voice: "x", ...extra }),
				"--wait",
				"--json",
			]);
		const segment = (dir: string, id: string) =>
			segOf(JSON.parse(readFileSync(join(dir, "document.json"), "utf8")), id);

		expect(
			(
				await cli(daemon.dataDir, [
					"create",
					styled,
					"--frame",
					"letterbox",
					"--style",
					"dev-demo",
					"--json",
				])
			).code,
		).toBe(0);
		expect((await cli(daemon.dataDir, ["create", plain, "--json"])).code).toBe(
			0,
		);
		for (const dir of [styled, plain])
			expect((await at(dir, ["apply", script])).code).toBe(0);

		// dev-demo asks -16 LUFS; the file's own level is stored with it, so a cut piece keeps the file's gain
		const first = await synth(styled, { track_id: "trk_narration" });
		expect(first.json.job?.error ?? null).toBe(null);
		const seg = segment(styled, first.json.job.result.segment_id);
		expect(seg.props.loudness_target_lufs).toBe(-16);
		expect(seg.props.loudness_source_lufs).toBeLessThan(-5);
		expect(seg.props.loudness_source_lufs).toBeGreaterThan(-40);
		const check = await at(styled, ["style", "check", "--json"]);
		expect(
			check.json.report.checks.find(
				(c: { id: string }) => c.id === "narration_loudness",
			).ok,
		).toBe(true);

		// a document without a script style gets nothing new
		const other = await synth(plain);
		expect(other.json.job?.error ?? null).toBe(null);
		const bare = segment(plain, other.json.job.result.segment_id);
		expect(bare.props.loudness_target_lufs).toBeUndefined();
		expect(bare.props.loudness_source_lufs).toBeUndefined();

		// a voice change in place measures the new file again and keeps the target
		const stale = await at(styled, [
			"apply",
			JSON.stringify({
				type: "segment.set_audio",
				params: { segment_id: seg.id, props: { loudness_source_lufs: -50 } },
			}),
		]);
		expect(stale.code).toBe(0);
		const changed = await synth(styled, { segment_id: seg.id, voice: "y" });
		expect(changed.json.job?.error ?? null).toBe(null);
		const again = segment(styled, seg.id);
		expect(again.props.loudness_target_lufs).toBe(-16);
		expect(again.props.loudness_source_lufs).toBeGreaterThan(-40);
	}, 90_000);
});
