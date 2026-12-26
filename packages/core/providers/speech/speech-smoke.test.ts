// Real smoke runs: Supertonic 3 (the Korean default, #866) and Qwen3-TTS (mlx-audio) each speak a two-line Korean
// fixture, whispermlx aligns it, the adapter maps the words. Heavy (model loads, about a minute each): they run only
// with FISHCUT_SPEECH_SMOKE=1 and when the weights are in the local Hugging Face cache. Run them through the heavy lock:
//   bash scripts/proof/heavy/speech-smoke.sh
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpegMissing } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import { missingWeights, onPath } from "../local.ts";
import { createDefaultProviders } from "../setup.ts";
import { SupertonicProvider } from "./local-speech.ts";
import { alignNarration, synthesizeNarration } from "./pipeline.ts";
import { mergeReadings, type ReadingDictionary } from "./readings.ts";
import type { Alignment, TextToSpeech, Voice } from "./types.ts";

const { registry, catalog } = createDefaultProviders();
const supertonic = catalog.defaultFor(CAPABILITIES.textToSpeech, "ko");
const qwen = catalog.get("qwen3-tts-customvoice-1.7b");
const alignModel = catalog.defaultFor(CAPABILITIES.alignment, "ko");
const tools = [
	...["uv", "uvx"].filter((t) => !onPath(t)),
	...(ffmpegMissing() ? ["the pinned ffmpeg"] : []),
];
const enabled = process.env.FISHCUT_SPEECH_SMOKE === "1";

/** Why a smoke run cannot run here, or undefined when it can. */
function blocked(missing: string[]): string | undefined {
	if (!enabled)
		return "set FISHCUT_SPEECH_SMOKE=1 (scripts/proof/heavy/speech-smoke.sh) to run the real TTS + alignment smoke";
	const all = [...missing, ...missingWeights(alignModel?.weights), ...tools];
	return all.length > 0 ? `missing locally: ${all.join(", ")}` : undefined;
}

const supertonicProvider = new SupertonicProvider();
const supertonicWhy = blocked(
	supertonic
		? supertonicProvider.missingFiles({
				model: supertonic,
				voice: { mode: "preset", name: "M1" },
				language: "ko",
				lines: [],
			})
		: ["the supertonic-3 model entry"],
);
const qwenWhy = blocked(missingWeights(qwen?.weights));
if (supertonicWhy) console.log(`supertonic smoke skipped: ${supertonicWhy}`);
if (qwenWhy) console.log(`qwen smoke skipped: ${qwenWhy}`);

const LINES = [
	{ id: "s1", text: "터미널 한 줄로 영상을 만듭니다." },
	{ id: "s2", text: "오늘은 세 가지를 봅니다." },
];

async function smoke(
	ttsModel: ModelEntry,
	voice: Voice,
	rate: number,
	lines: readonly { id: string; text: string }[],
	readings?: ReadingDictionary,
): Promise<void> {
	if (!alignModel) throw new Error("no default alignment model");
	const dir = mkdtempSync(join(tmpdir(), "fc-smoke."));
	try {
		const out = join(dir, "narration.wav");
		const t0 = performance.now();
		const n = await synthesizeNarration(
			{
				providerId: ttsModel.served_by,
				tts: registry.require<TextToSpeech>(
					ttsModel.served_by,
					CAPABILITIES.textToSpeech,
				),
				model: ttsModel,
				voice,
				language: "ko",
				rate,
				lines,
				...(readings ? { readings } : {}),
				cacheDir: join(dir, "cache"),
				out,
			},
			{
				workDir: dir,
				progress: (f, m) =>
					console.log(`tts ${Math.round(f * 100)}% ${m ?? ""}`),
			},
		);
		const t1 = performance.now();
		expect(existsSync(out)).toBe(true);
		expect(n.synthesized).toBe(lines.length);
		expect(n.duration_us).toBeGreaterThan(1_500_000);
		const withWords = lines.map((l) => ({
			...l,
			words: l.text
				.split(" ")
				.map((w, k) => ({ id: `${l.id}.w${k + 1}`, text: w })),
		}));
		const a = await alignNarration(
			{
				aligner: registry.require<Alignment>(
					alignModel.served_by,
					CAPABILITIES.alignment,
				),
				model: alignModel,
				audio: out,
				language: "ko",
				lines: withWords,
				...(readings ? { readings } : {}),
				lineOnsets: Object.fromEntries(
					n.lines.map((l) => [l.line_id, l.onset_us]),
				),
			},
			{ workDir: dir },
		);
		const t2 = performance.now();
		console.log(
			`speech smoke ${ttsModel.id}/${voice.name}: tts ${Math.round(t1 - t0)} ms (${(n.duration_us / 1e6).toFixed(2)} s audio, tempo x${n.tempo}, ${n.rate} syl/s), align ${Math.round(t2 - t1)} ms, matched ${Math.round(a.matched_ratio * 100)}%, heard: ${a.heard.map((h) => h.text).join(" ")}`,
		);
		console.log(`speech smoke flags: ${JSON.stringify(a.flags)}`);
		expect(a.words).toHaveLength(withWords.flatMap((l) => l.words).length);
		expect(a.matched_ratio).toBeGreaterThan(0.6);
		const second = a.words.find((w) => w.word_id === `${lines[1]?.id}.w1`);
		expect(second?.start_us).toBeGreaterThanOrEqual(
			n.lines[1]?.onset_us as number,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("real speech providers (smoke)", () => {
	test.skipIf(supertonicWhy !== undefined)(
		"Supertonic 3 M1 (the Korean default) speaks two Korean lines with readings and whispermlx aligns every word",
		async () => {
			await smoke(
				supertonic as ModelEntry,
				{ mode: "preset", name: "M1" },
				8.5,
				[
					{ id: "t1", text: "Claude Code와 Codex API 3만원" },
					{ id: "t2", text: "오늘은 세 가지를 봅니다." },
				],
				// the names are this video's readings (#2193); the number rule (3만원) is the dictionary's
				mergeReadings("ko", {
					project: [
						{ written: "Claude Code", spoken: "클로드 코드" },
						{ written: "Codex", spoken: "코덱스" },
						{ written: "API", spoken: "에이피아이" },
					],
				}),
			);
		},
		600_000,
	);

	test.skipIf(qwenWhy !== undefined)(
		"Qwen3-TTS speaks two Korean lines and whispermlx aligns every word",
		async () => {
			await smoke(
				qwen as ModelEntry,
				{ mode: "preset", name: "sohee" },
				7.6,
				LINES,
			);
		},
		600_000,
	);
});
