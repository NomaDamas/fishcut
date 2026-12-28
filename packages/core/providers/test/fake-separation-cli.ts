// Program side of the fake 소리 분리 provider (fake-separation.ts): reads the request file, writes two wav files with
// ffmpeg and an empty result. Deterministic; the video file must exist (as the real program needs).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { FFMPEG } from "../../ffmpeg/index.ts";

const [requestPath, resultPath] = process.argv.slice(2);
if (!requestPath || !resultPath)
	throw new Error("usage: fake-separation-cli <request> <result>");
const req = JSON.parse(readFileSync(requestPath, "utf8")) as {
	video: string;
	duration_s: number;
	vocals: string;
	background: string;
};
if (!existsSync(req.video)) {
	console.error(`no video at ${req.video}`);
	process.exit(3);
}
const delay = Number(process.env.FISHCUT_FAKE_SEPARATION_DELAY_MS ?? 0);
if (delay > 0) await Bun.sleep(delay);

async function ffmpeg(args: string[]): Promise<void> {
	const proc = Bun.spawn([FFMPEG, "-nostdin", "-v", "error", "-y", ...args], {
		stderr: "pipe",
	});
	if ((await proc.exited) !== 0) {
		console.error(await new Response(proc.stderr).text());
		process.exit(4);
	}
}

console.log(JSON.stringify({ progress: 0.3, message: "말소리" }));
await ffmpeg(["-i", req.video, "-vn", "-ac", "2", "-ar", "44100", req.vocals]);
console.log(JSON.stringify({ progress: 0.7, message: "배경음" }));
const bed = "0.02*sin(2*PI*220*t)";
const bursts = "0.5*sin(2*PI*1500*t)*(between(t,1.2,1.3)+between(t,2.4,2.5))";
await ffmpeg([
	"-f",
	"lavfi",
	"-i",
	`aevalsrc='${bed}+${bursts}|${bed}+${bursts}':s=44100:d=${req.duration_s}`,
	req.background,
]);
writeFileSync(resultPath, JSON.stringify({ ok: true }));
