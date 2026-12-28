// 소리 분리 and 효과음 후보 (#904): the candidate rule on made-up samples, the note texts and which job owns which
// notes, the Demucs provider's checks before it runs anything (pinned params, missing weights and the download hint),
// and the fake separator through the file contract with the candidates read from the 배경음 it wrote.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpegMissing } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { ModelCatalog } from "../catalog.ts";
import { ProviderError } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import {
	FAKE_SEPARATION_MODEL,
	FAKE_SFX_US,
	FakeSeparationProvider,
} from "../test/fake-separation.ts";
import { makeReferenceFixture } from "../test/reference-fixture.ts";
import {
	DEMUCS_HF_HUB_VERSION,
	DemucsProvider,
	demucsDownloadHint,
	demucsParams,
} from "./demucs.ts";
import {
	analysisNotes,
	isAnalysisNote,
	isSfxNote,
	SFX_NOTE_PREFIX,
	sfxNotes,
} from "./notes.ts";
import { SFX_RULES, sfxCandidates, sfxCandidatesInFile } from "./sfx.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
function temp(): string {
	const dir = mkdtempSync(join(tmpdir(), "fishcutsep."));
	temps.push(dir);
	return dir;
}

const RATE = SFX_RULES.rate;

/** `seconds` of a quiet sine bed (amplitude `bed`), with 0.1 s loud bursts starting at `bursts` (s). */
function samples(seconds: number, bed: number, bursts: number[]): Float32Array {
	const out = new Float32Array(Math.round(seconds * RATE));
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		let v = bed * Math.sin(2 * Math.PI * 220 * t);
		if (bursts.some((b) => t >= b && t < b + 0.1))
			v += 0.5 * Math.sin(2 * Math.PI * 1500 * t);
		out[i] = v;
	}
	return out;
}

const near = (got: readonly number[], want: readonly number[], tol = 15_000) =>
	got.length === want.length &&
	got.every((g, i) => Math.abs(g - (want[i] ?? 0)) <= tol);

describe("효과음 후보", () => {
	test("a short loud sound over a quiet bed is a candidate at its start, once", () => {
		const found = sfxCandidates(samples(4, 0.02, [0.8, 1.9, 3.2]));
		expect(
			near(
				found.map((c) => c.at_us),
				[800_000, 1_900_000, 3_200_000],
			),
			JSON.stringify(found),
		).toBe(true);
		for (const c of found) expect(c.rise_db).toBeGreaterThanOrEqual(20);
	});

	test("silence, a steady bed, a sound at the very start and a quiet blip are not candidates", () => {
		expect(sfxCandidates(new Float32Array(RATE * 2))).toEqual([]);
		expect(sfxCandidates(samples(3, 0.3, []))).toEqual([]);
		// loud from the first sample: no bed before it to rise from
		expect(sfxCandidates(samples(1, 0.3, [0]))).toEqual([]);
		// a burst that stays under the floor
		const quiet = samples(2, 0.0005, []);
		for (let i = RATE; i < RATE * 1.1; i++)
			quiet[i] =
				(quiet[i] ?? 0) + 0.004 * Math.sin((2 * Math.PI * 1500 * i) / RATE);
		expect(sfxCandidates(quiet)).toEqual([]);
	});

	test("bursts closer than the minimum gap count once, and the list is capped by strength", () => {
		const close = sfxCandidates(samples(2, 0.02, [0.5, 0.65]));
		expect(close.length).toBe(1);
		const many = sfxCandidates(
			samples(
				80,
				0.02,
				Array.from({ length: 250 }, (_, k) => 0.5 + k * 0.31),
			),
		);
		expect(many.length).toBe(SFX_RULES.max_candidates);
		expect(many.map((c) => c.at_us)).toEqual(
			many.map((c) => c.at_us).sort((a, b) => a - b),
		);
	});

	test("notes: one 효과음 후보 per candidate in time order; each job owns only its own system notes", () => {
		expect(
			sfxNotes([
				{ at_us: 2_400_000, rise_db: 31 },
				{ at_us: 1_200_000, rise_db: 28 },
			]),
		).toEqual([
			{ at_us: 1_200_000, text: `${SFX_NOTE_PREFIX}: 배경음 +28 dB` },
			{ at_us: 2_400_000, text: `${SFX_NOTE_PREFIX}: 배경음 +31 dB` },
		]);
		const analysis = analysisNotes({
			cuts_us: [1_000_000],
			lines: [{ start_us: 0, end_us: 500_000, text: "안녕" }],
			transcript_source: null,
		});
		for (const n of analysis) {
			expect(isAnalysisNote({ ...n, author: "system" })).toBe(true);
			expect(isSfxNote({ ...n, author: "system" })).toBe(false);
		}
		const sfx = { text: `${SFX_NOTE_PREFIX}: 배경음 +28 dB`, author: "system" };
		expect(isSfxNote(sfx)).toBe(true);
		expect(isAnalysisNote(sfx)).toBe(false);
		// a person's note never belongs to a job, whatever it says
		expect(isSfxNote({ ...sfx, author: "human" })).toBe(false);
		expect(isAnalysisNote({ text: "편집점: 여기", author: "ai" })).toBe(false);
	});
});

describe("Demucs provider", () => {
	const shipped = ModelCatalog.shipped();

	test("is the default 소리 분리 provider and model, with pinned weights and an MIT license", () => {
		const set = createDefaultProviders();
		const model = set.catalog.pick(CAPABILITIES.referenceSeparation, "auto");
		expect(model?.id).toBe("htdemucs");
		expect(model?.served_by).toBe("demucs");
		expect(model?.license).toContain("MIT");
		expect(
			set.registry.require(
				model?.served_by ?? "",
				CAPABILITIES.referenceSeparation,
			),
		).toBeInstanceOf(DemucsProvider);
		const p = demucsParams(model ?? FAKE_SEPARATION_MODEL);
		expect(p).toMatchObject({
			repo: "adefossez/HTDemucs",
			name: "htdemucs",
			rate: 44100,
			channels: 2,
		});
		expect(p.revision).toMatch(/^[0-9a-f]{40}$/);
	});

	// 0929fe798 (#947): a model-specific download hint always keeps both the CLI and the selected model pinned.
	test("the download command preserves the pinned tool across model revisions and repositories", () => {
		const model = shipped.get("htdemucs");
		if (!model) throw new Error("Demucs model missing");
		for (const repo of ["example/test-a", "example/test-b"]) {
			for (const char of ["0", "a", "f"]) {
				const revision = char.repeat(40);
				const hint = demucsDownloadHint({
					...demucsParams(model),
					repo,
					revision,
				});
				expect(hint.split(" ")).toEqual([
					"uvx",
					"--from",
					`huggingface_hub==${DEMUCS_HF_HUB_VERSION}`,
					"hf",
					"download",
					repo,
					"--revision",
					revision,
				]);
			}
		}
	});
	test("missing weights stop it before anything runs, naming the one-time download", async () => {
		const model = shipped.get("htdemucs");
		if (!model) throw new Error("htdemucs is not in the catalog");
		const hub = temp();
		const provider = new DemucsProvider({ HF_HUB_CACHE: hub });
		const err = await provider
			.separate(
				{ model, video: join(hub, "none.mp4"), duration_us: 1_000_000 },
				{ workDir: temp() },
			)
			.catch((e) => e);
		expect(err).toBeInstanceOf(ProviderError);
		expect((err as ProviderError).code).toBe("model_missing");
		expect((err as Error).message).toContain(
			demucsDownloadHint(demucsParams(model)),
		);
		expect(demucsDownloadHint(demucsParams(model))).toContain(
			`--revision ${String(model.params.revision)}`,
		);
		expect(demucsDownloadHint(demucsParams(model))).toStartWith(
			`uvx --from huggingface_hub==${DEMUCS_HF_HUB_VERSION} hf download `,
		);
		// the snapshot with its bag file and weights is ready
		const snap = join(
			hub,
			"models--adefossez--HTDemucs",
			"snapshots",
			String(model.params.revision),
		);
		mkdirSync(snap, { recursive: true });
		writeFileSync(join(snap, "htdemucs.yaml"), "models: ['x']\n");
		expect(provider.missingFiles(model).length).toBe(1);
		writeFileSync(join(snap, "x.safetensors"), "");
		expect(provider.missingFiles(model)).toEqual([]);
	});

	test("bad model params are refused", () => {
		const bad = (params: Record<string, string | number>) => () =>
			demucsParams({ ...FAKE_SEPARATION_MODEL, params });
		expect(bad({ repo: "a/b", revision: "r" })).toThrow(ProviderError);
		expect(
			bad({ repo: "a/b", revision: "r", name: "n", device: "gpu" }),
		).toThrow(ProviderError);
	});
});

describe.skipIf(Boolean(ffmpegMissing()))(
	"fake separator through the file contract",
	() => {
		test("writes 말소리 and 배경음 into the work folder; the 배경음 gives the two bursts as 효과음 후보", async () => {
			const dir = temp();
			const video = join(dir, "ref.mp4");
			await makeReferenceFixture(video);
			const provider = new FakeSeparationProvider();
			const steps: number[] = [];
			const r = await provider.separate(
				{ model: FAKE_SEPARATION_MODEL, video, duration_us: 3_000_000 },
				{ workDir: dir, progress: (f) => steps.push(f) },
			);
			expect(r).toEqual({
				vocals: join(dir, "vocals.wav"),
				background: join(dir, "background.wav"),
				separated_with: "fake-separation 1",
			});
			expect(steps.length).toBeGreaterThan(0);
			const found = await sfxCandidatesInFile(r.background, 3_000_000);
			expect(
				near(
					found.map((c) => c.at_us),
					FAKE_SFX_US,
				),
				JSON.stringify(found),
			).toBe(true);
			// the 말소리 is the video's own tone: a steady sound, no candidates
			expect(await sfxCandidatesInFile(r.vocals)).toEqual([]);
		});

		test("a missing video fails like the real program", async () => {
			const dir = temp();
			const err = await new FakeSeparationProvider()
				.separate(
					{
						model: FAKE_SEPARATION_MODEL,
						video: join(dir, "none.mp4"),
						duration_us: 1_000_000,
					},
					{ workDir: dir },
				)
				.catch((e) => e);
			expect((err as ProviderError).code).toBe("provider_failed");
		});
	},
);
