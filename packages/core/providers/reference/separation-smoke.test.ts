// Real 소리 분리 smoke (#904): the shipped `demucs` provider with the pinned htdemucs weights on a 10-second video
// made at test time: speech (macOS `say`) from 1 s, a soft chord under everything, a white-noise whoosh at 4.0 s
// (40 ms rise, full scale) and a decaying 1760 Hz ding at 7.5 s. Softer whooshes (pink noise at 0.8, white noise at
// 0.5) rose only 8-10 dB over the chord in the 배경음 and are, by SFX_RULES.rise_db, not candidates. The 말소리 must carry the speech, the 효과음 후보 of the 배경음 must include the
// whoosh and the ding. Runs only with FISHCUT_SEPARATION_SMOKE=1 and the weights in the local cache; heavy (torch),
// so run it under the heavy-run lock. Nothing it makes is committed.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG, ffmpegMissing } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { onPath } from "../local.ts";
import { createDefaultProviders } from "../setup.ts";
import type { DemucsProvider } from "./demucs.ts";
import { decodeMono, loudness, SFX_RULES, sfxCandidatesInFile } from "./sfx.ts";

const enabled =
	process.env.FISHCUT_SEPARATION_SMOKE === "1" &&
	onPath("uv") !== undefined &&
	!ffmpegMissing() &&
	onPath("say") !== undefined;

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

async function run(argv: string[]): Promise<void> {
	const p = Bun.spawn(argv, { stdout: "ignore", stderr: "pipe" });
	if ((await p.exited) !== 0)
		throw new Error(`${argv[0]}: ${await new Response(p.stderr).text()}`);
}

/** The test video: black frames, speech from 1 s, a chord bed, a whoosh at 4.0 s and a ding at 7.5 s. */
async function makeMix(dir: string): Promise<string> {
	const speech = join(dir, "speech.aiff");
	await run([
		"say",
		"-o",
		speech,
		"Hello. This sentence tests sound separation. The speech sits on a music bed, and two sound effects come in the middle.",
	]);
	const out = join(dir, "mix.mp4");
	await run([
		FFMPEG,
		"-nostdin",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=black:s=180x320:r=30:d=10",
		"-i",
		speech,
		"-f",
		"lavfi",
		"-i",
		"aevalsrc='0.06*sin(2*PI*220*t)+0.05*sin(2*PI*277*t)+0.05*sin(2*PI*330*t)':s=44100:d=10",
		"-f",
		"lavfi",
		"-i",
		"anoisesrc=d=0.35:c=white:a=1:r=44100",
		"-f",
		"lavfi",
		"-i",
		"aevalsrc='0.7*sin(2*PI*1760*t)*exp(-6*t)':s=44100:d=0.6",
		"-filter_complex",
		"[1:a]aresample=44100,adelay=1000|1000,apad=whole_dur=10[sp];[3:a]afade=t=in:d=0.04,afade=t=out:st=0.15:d=0.2,adelay=4000|4000,apad=whole_dur=10[wh];[4:a]adelay=7500|7500,apad=whole_dur=10[dg];[2:a][sp][wh][dg]amix=inputs=4:normalize=0,atrim=0:10[a]",
		"-map",
		"0:v",
		"-map",
		"[a]",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		"-b:a",
		"192k",
		"-shortest",
		out,
	]);
	return out;
}

/** Median loudness (dBFS) of a stretch of a file, from `from` to `to` seconds. */
async function level(file: string, from: number, to: number): Promise<number> {
	const steps = loudness(await decodeMono(file), SFX_RULES.rate);
	const a = Math.round((from * 1000) / SFX_RULES.hop_ms);
	const b = Math.round((to * 1000) / SFX_RULES.hop_ms);
	const part = steps.slice(a, b).sort((x, y) => x - y);
	return part[part.length >> 1] ?? -100;
}

describe.skipIf(!enabled)("real 소리 분리 (Demucs htdemucs)", () => {
	test("말소리 carries the speech and the 배경음 gives the whoosh and the ding as 효과음 후보", async () => {
		const set = createDefaultProviders();
		const model = set.catalog.pick(CAPABILITIES.referenceSeparation, "auto");
		if (!model) throw new Error("no default separation model");
		const provider = set.registry.require<DemucsProvider>(
			model.served_by,
			CAPABILITIES.referenceSeparation,
		);
		const missing = provider.missingFiles(model);
		if (missing.length > 0) {
			console.warn(`SKIP: Demucs weights missing: ${missing.join(", ")}`);
			return;
		}
		const dir = mkdtempSync(join(tmpdir(), "fishcutsep-smoke."));
		temps.push(dir);
		const video = await makeMix(dir);
		const work = join(dir, "work");
		await run(["mkdir", "-p", work]);
		const started = performance.now();
		const r = await provider.separate(
			{ model, video, duration_us: 10_000_000 },
			{ workDir: work, progress: () => {} },
		);
		const seconds = (performance.now() - started) / 1000;
		const candidates = await sfxCandidatesInFile(r.background, 10_000_000);
		const speechInVocals = await level(r.vocals, 1.5, 3.5);
		const bedInVocals = await level(r.vocals, 0.1, 0.9);
		const speechInBackground = await level(r.background, 1.5, 3.5);
		console.log(
			JSON.stringify({
				model: model.id,
				revision: model.params.revision,
				separated_with: r.separated_with,
				seconds: Number(seconds.toFixed(1)),
				candidates_s: candidates.map((c) => [c.at_us / 1e6, c.rise_db]),
				vocals_db: { speech: speechInVocals, bed: bedInVocals },
				background_db_during_speech: speechInBackground,
			}),
		);
		expect(r.separated_with).toStartWith("htdemucs, demucs 4.1.0, torch ");
		// the speech went to 말소리: much louder there than the chord-only start
		expect(speechInVocals - bedInVocals).toBeGreaterThan(15);
		for (const at of [4_000_000, 7_500_000])
			expect(
				candidates.some((c) => Math.abs(c.at_us - at) <= 150_000),
				`a 효과음 후보 near ${at / 1e6}s in ${JSON.stringify(candidates)}`,
			).toBe(true);
	}, 600_000);
});
