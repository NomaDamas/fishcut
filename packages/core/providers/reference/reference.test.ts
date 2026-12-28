// Reference analysis (#904): the result reader, the note texts, the fake provider through the file contract, and
// the real local shim (analyze_ref.cuts through uv) on a generated 3-second video with two hard 편집점.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpegMissing } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { onPath } from "../local.ts";
import { ProviderError } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import {
	FAKE_REFERENCE_MODEL,
	FakeReferenceProvider,
} from "../test/fake-reference.ts";
import { makeReferenceFixture } from "../test/reference-fixture.ts";
import { LocalReferenceProvider, readRaw } from "./local-reference.ts";
import { analysisNotes } from "./notes.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
function temp(): string {
	const dir = mkdtempSync(join(tmpdir(), "fishcutref."));
	temps.push(dir);
	return dir;
}

describe("reference analysis result", () => {
	test("readRaw keeps the 편집점 strictly inside the video and the lines in µs", () => {
		expect(
			readRaw(
				{
					cuts: [0, 1, 2.5, 3],
					lines: [
						[0.1, 0.8, " 안녕 "],
						[1, 3.2, "끝"],
					],
					transcript_source: "x",
				},
				3_000_000,
			),
		).toEqual({
			cuts_us: [1_000_000, 2_500_000],
			lines: [
				{ start_us: 100_000, end_us: 800_000, text: "안녕" },
				{ start_us: 1_000_000, end_us: 3_000_000, text: "끝" },
			],
			transcript_source: "x",
		});
	});

	test("readRaw rejects malformed answers", () => {
		const bad = (raw: unknown) => () =>
			readRaw(raw as Parameters<typeof readRaw>[0], 3_000_000);
		expect(
			bad({ cuts: [0, 2, 1, 3], lines: [], transcript_source: null }),
		).toThrow(ProviderError);
		expect(
			bad({ cuts: [0], lines: [[1, 0.5, "x"]], transcript_source: null }),
		).toThrow(/line 1/);
		expect(bad({ lines: [] })).toThrow(/no cuts/);
	});

	test("analysisNotes: one 편집점 note per cut and one 전사 note per line, in time order", () => {
		expect(
			analysisNotes({
				cuts_us: [1_000_000, 2_500_000],
				lines: [
					{ start_us: 1_000_000, end_us: 1_800_000, text: "둘" },
					{ start_us: 100_000, end_us: 800_000, text: "하나" },
				],
				transcript_source: null,
			}),
		).toEqual([
			{ at_us: 100_000, text: "전사: 하나" },
			{ at_us: 1_000_000, text: "편집점: 컷 2 시작, 앞 컷 1.00초" },
			{ at_us: 1_000_000, text: "전사: 둘" },
			{ at_us: 2_500_000, text: "편집점: 컷 3 시작, 앞 컷 1.50초" },
		]);
	});
});

describe("reference providers", () => {
	test("the local provider and its model ship as the default for every language", () => {
		const set = createDefaultProviders();
		expect(
			set.registry.require("local-reference", CAPABILITIES.referenceAnalysis),
		).toBeInstanceOf(LocalReferenceProvider);
		for (const lang of ["auto", "ko", "en"])
			expect(set.catalog.pick(CAPABILITIES.referenceAnalysis, lang)?.id).toBe(
				"scene-cuts-whisper",
			);
	});

	test("the fake provider answers through the file contract", async () => {
		const dir = temp();
		const video = join(dir, "ref.mp4");
		await Bun.write(video, "not really a video");
		const result = await new FakeReferenceProvider().analyze(
			{
				model: FAKE_REFERENCE_MODEL,
				video,
				duration_us: 3_000_000,
				language: "auto",
				transcript: true,
			},
			{ workDir: dir, progress: () => {} },
		);
		expect(result.cuts_us).toEqual([1_000_000, 2_000_000]);
		expect(result.lines.map((l) => l.text)).toEqual(["줄 1", "줄 2", "줄 3"]);
	});

	const tools = onPath("uv") && !ffmpegMissing();
	test.skipIf(!tools)(
		"the local shim finds the two hard 편집점 of a generated video (analyze_ref.cuts, no transcript)",
		async () => {
			const dir = temp();
			const video = join(dir, "ref.mp4");
			await makeReferenceFixture(video);
			const set = createDefaultProviders();
			const model = set.catalog.get("scene-cuts-whisper");
			if (!model) throw new Error("model missing");
			const seen: number[] = [];
			const result = await new LocalReferenceProvider().analyze(
				{
					model,
					video,
					duration_us: 3_000_000,
					language: "auto",
					transcript: false,
				},
				{ workDir: dir, progress: (f) => seen.push(f) },
			);
			expect(result.cuts_us).toHaveLength(2);
			expect(Math.abs((result.cuts_us[0] ?? 0) - 1_000_000)).toBeLessThan(
				50_000,
			);
			expect(Math.abs((result.cuts_us[1] ?? 0) - 2_000_000)).toBeLessThan(
				50_000,
			);
			expect(result.lines).toEqual([]);
			expect(result.transcript_source).toBeNull();
			expect(seen.at(-1)).toBe(1);
		},
		120_000,
	);
});
