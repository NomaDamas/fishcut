// Program behind the fake speech providers (fake-speech.ts). Same contract as the real Python shims:
//   bun fake-speech-cli.ts tts|align <request.json> <result.json>
// A line whose text contains "FAIL" makes the tts run exit 3 (error path tests).
import { readFileSync, writeFileSync } from "node:fs";
import { FFMPEG, FFPROBE } from "../../ffmpeg/index.ts";
import { estimateSyllables } from "../speech/estimate.ts";

const [mode, requestPath, resultPath] = Bun.argv.slice(2);
if (!mode || !requestPath || !resultPath) {
	console.error("usage: fake-speech-cli.ts tts|align <request> <result>");
	process.exit(2);
}
const req = JSON.parse(readFileSync(requestPath, "utf8"));

/** Fake clip layout, seconds: silence, weak first sound (-48 dBFS), loud tone, silence. */
const FAKE = { lead: 0.3, weak: 0.06, tail: 0.25, sylPerSec: 6 };
/** Tone amplitude; FAKE_TTS_AMPLITUDE=0.15 reads about -21 LUFS, like a provider whose output is quiet (#1391). */
const amplitude = Number(process.env.FAKE_TTS_AMPLITUDE ?? 0.3);

async function ffmpeg(args: string[]): Promise<void> {
	const p = Bun.spawn([FFMPEG, "-nostdin", "-y", "-v", "error", ...args], {
		stdout: "ignore",
		stderr: "pipe",
	});
	if ((await p.exited) !== 0)
		throw new Error(await new Response(p.stderr).text());
}

if (mode === "tts") {
	const lines = req.lines as { key: string; text: string; out: string }[];
	const done = [];
	for (const [i, line] of lines.entries()) {
		console.log(
			JSON.stringify({ progress: i / lines.length, message: `line ${i + 1}` }),
		);
		if (line.text.includes("FAIL")) {
			console.error(`fake tts refuses: ${line.text}`);
			process.exit(3);
		}
		const d = Math.max(
			0.3,
			estimateSyllables(line.text, req.language) / FAKE.sylPerSec,
		);
		const a = FAKE.lead;
		const b = a + FAKE.weak;
		const c = b + d;
		const total = c + FAKE.tail;
		await ffmpeg([
			"-f",
			"lavfi",
			"-i",
			`aevalsrc='if(between(t,${a},${b}),0.004*sin(2*PI*300*t),if(between(t,${b},${c}),${amplitude}*sin(2*PI*440*t),0))':s=24000:d=${total}`,
			"-c:a",
			"pcm_s16le",
			line.out,
		]);
		done.push({ key: line.key, path: line.out });
	}
	console.log(JSON.stringify({ progress: 1 }));
	writeFileSync(resultPath, JSON.stringify({ lines: done }));
} else if (mode === "align") {
	const probe = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-show_entries",
		"format=duration",
		"-of",
		"csv=p=0",
		req.audio,
	]);
	const dur = Number.parseFloat(probe.stdout.toString()) * 1e6;
	const words = String(req.text).split(/\s+/).filter(Boolean);
	const total = words.reduce((n, w) => n + w.length, 0);
	let at = 0;
	const out = words.map((w) => {
		const len = (dur * w.length) / total;
		const word = {
			text: w,
			start_us: Math.round(at),
			end_us: Math.round(at + len),
		};
		at += len;
		return word;
	});
	writeFileSync(
		resultPath,
		JSON.stringify({ words: out, info: { fake: true } }),
	);
} else {
	console.error(`unknown mode ${mode}`);
	process.exit(2);
}
