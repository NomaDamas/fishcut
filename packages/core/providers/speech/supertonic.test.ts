// Supertonic provider (#866) without the model: a fake snapshot folder for the file checks and a fake program
// behind the same request file, so the request the real supertonic_job.py would get is visible. The real model
// runs in speech-smoke.test.ts (FISHCUT_SPEECH_SMOKE=1).
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import { ModelCatalog } from "../catalog.ts";
import type { ExchangeFiles } from "../local.ts";
import { ProviderError } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import {
	SUPERTONIC_HELPER,
	SupertonicProvider,
	snapshotDir,
} from "./local-speech.ts";
import { synthesizeNarration } from "./pipeline.ts";
import { mergeReadings } from "./readings.ts";
import type { SynthesisRequest } from "./types.ts";

const root = mkdtempSync(join(tmpdir(), "fc-supertonic."));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const model = ModelCatalog.shipped().get("supertonic-3");
if (!model) throw new Error("supertonic-3 is not in models.json");
const env = { HF_HUB_CACHE: join(root, "hub") };
const snapshot = snapshotDir(
	String(model.params.repo),
	String(model.params.revision),
	env,
);

function fakeSnapshot(): void {
	mkdirSync(join(snapshot, "onnx"), { recursive: true });
	mkdirSync(join(snapshot, "voice_styles"), { recursive: true });
	for (const f of [
		"tts.json",
		"unicode_indexer.json",
		"duration_predictor.onnx",
		"text_encoder.onnx",
		"vector_estimator.onnx",
		"vocoder.onnx",
	])
		writeFileSync(join(snapshot, "onnx", f), "x");
	writeFileSync(join(snapshot, "voice_styles", "M1.json"), "{}");
}

/** The provider with its program replaced: keeps the request and writes a short tone per line. */
const FAKE_JOB = join(root, "fake-job.ts");
writeFileSync(
	FAKE_JOB,
	`import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
const [req, res, keep] = process.argv.slice(2);
copyFileSync(req, keep);
const r = JSON.parse(readFileSync(req, "utf8"));
const lines = [];
for (const l of r.lines) {
	Bun.spawnSync([process.env.FISHCUT_FFMPEG, "-nostdin", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=f=330:d=0.6", "-ar", "44100", l.out]);
	lines.push({ key: l.key, path: l.out });
}
writeFileSync(res, JSON.stringify({ lines }));
`,
);

class RecordingSupertonic extends SupertonicProvider {
	protected override command(files: ExchangeFiles): string[] {
		return [
			"bun",
			FAKE_JOB,
			files.request,
			files.result,
			join(root, "last-request.json"),
		];
	}
}

function request(over: Partial<SynthesisRequest> = {}): SynthesisRequest {
	return {
		model: model as NonNullable<typeof model>,
		voice: { mode: "preset", name: "M1" },
		language: "ko",
		lines: [{ key: "k1", text: "안녕하세요", out: join(root, "a.wav") }],
		...over,
	};
}

describe("supertonic provider (#866)", () => {
	test("is a shipped provider serving the Korean default model", () => {
		const { registry, catalog } = createDefaultProviders();
		expect(catalog.defaultFor(CAPABILITIES.textToSpeech, "ko")?.served_by).toBe(
			"supertonic",
		);
		expect(registry.require("supertonic", CAPABILITIES.textToSpeech).id).toBe(
			"supertonic",
		);
		// the vendored helper the job loads must exist (beside supertonic_job.py)
		expect(existsSync(SUPERTONIC_HELPER)).toBe(true);
	});

	test("says exactly which local files are missing; never downloads", async () => {
		const p = new SupertonicProvider(env);
		const missing = p.missingFiles(request());
		expect(missing).toContain(join(snapshot, "onnx", "vocoder.onnx"));
		expect(missing).toContain(join(snapshot, "voice_styles", "M1.json"));
		const e = await p
			.synthesize(request(), { workDir: root })
			.catch((x: unknown) => x);
		expect(e).toBeInstanceOf(ProviderError);
		expect((e as ProviderError).code).toBe("model_missing");
		expect((e as ProviderError).message).toContain("voice_styles/M1.json");
	});

	test("refuses what Supertonic does not take", async () => {
		fakeSnapshot();
		const p = new SupertonicProvider(env);
		const ctx = { workDir: root };
		const code = (r: SynthesisRequest) =>
			p.synthesize(r, ctx).catch((x: ProviderError) => x.code);
		expect(
			await code(request({ voice: { mode: "clone", name: "aiden" } })),
		).toBe("bad_voice");
		expect(
			await code(
				request({ voice: { mode: "preset", name: "M1", instruct: "slow" } }),
			),
		).toBe("bad_voice");
		expect(await code(request({ sampling: { temperature: 0.7 } }))).toBe(
			"bad_sampling",
		);
		expect(await code(request({ voice: { mode: "preset", name: "M9" } }))).toBe(
			"model_missing",
		);
	});

	test("sends the pinned snapshot, helper, inference fields and seed; the pipeline caches by them", async () => {
		fakeSnapshot();
		const tts = new RecordingSupertonic(env);
		const work = join(root, "work");
		mkdirSync(work, { recursive: true });
		const base = {
			providerId: "supertonic",
			tts,
			model: model as NonNullable<typeof model>,
			voice: { mode: "preset" as const, name: "M1" },
			language: "ko",
			rate: 8.5,
			lines: [{ id: "l1", text: "Claude Code와 Codex API 3만원" }],
			// the names are this video's readings (#2193); the number rule is the dictionary's
			readings: mergeReadings("ko", {
				project: [
					{ written: "Claude Code", spoken: "클로드 코드" },
					{ written: "Codex", spoken: "코덱스" },
					{ written: "API", spoken: "에이피아이" },
				],
			}),
			cacheDir: join(root, "cache"),
		};
		const a = await synthesizeNarration(
			{ ...base, out: join(root, "n1.wav") },
			{ workDir: work },
		);
		expect(a.synthesized).toBe(1);
		const req = JSON.parse(
			readFileSync(join(root, "last-request.json"), "utf8"),
		);
		expect(req).toMatchObject({
			helper: SUPERTONIC_HELPER,
			snapshot,
			voice: { mode: "preset", name: "M1" },
			language: "ko",
			steps: 8,
			speed: 1,
			// the model speed follows the rate (#1075): the job gets the target and each line's syllables
			rate: 8.5,
			threads: 2,
			seed: 0,
		});
		expect(req.lines[0].syllables).toBeGreaterThan(0);
		// the provider gets the spoken form from the readings: the video's names and the dictionary's number rule
		expect(req.lines[0].text).toBe("클로드 코드와 코덱스 에이피아이 삼만원");
		// same text again: cached, no call
		const b = await synthesizeNarration(
			{ ...base, out: join(root, "n2.wav") },
			{ workDir: work },
		);
		expect(b.synthesized).toBe(0);
		// the model speed depends on the rate, so another rate is another clip (and from "fit" needs that rate's)
		const d = await synthesizeNarration(
			{ ...base, rate: 7, out: join(root, "n4.wav") },
			{ workDir: work },
		);
		expect(d.synthesized).toBe(1);
		// another take: a different seed is another clip
		const c = await synthesizeNarration(
			{ ...base, sampling: { seed: 7 }, out: join(root, "n3.wav") },
			{ workDir: work },
		);
		expect(c.synthesized).toBe(1);
		expect(
			JSON.parse(readFileSync(join(root, "last-request.json"), "utf8")).seed,
		).toBe(7);
	});
});
