// The reference fixture for tests (#904): generated at test time with ffmpeg, never committed. Reference media stays
// out of git; this is the one tiny generated video the provider, CLI and screen tests share.
import { FFMPEG } from "../../ffmpeg/index.ts";
/**
 * A 3 s, 30 fps video: black, white, grey for one second each (편집점 at 1 s and 2 s), with a tone. `.webm` is VP9 +
 * Opus (every Chromium plays it), anything else H.264 + AAC.
 */
export async function makeReferenceFixture(file: string): Promise<void> {
	const codecs = file.endsWith(".webm")
		? ["-c:v", "libvpx-vp9", "-b:v", "200k", "-c:a", "libopus"]
		: ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"];
	const color = (c: string) => `color=c=${c}:s=180x320:r=30:d=1`;
	const proc = Bun.spawn(
		[
			FFMPEG,
			"-nostdin",
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			color("black"),
			"-f",
			"lavfi",
			"-i",
			color("white"),
			"-f",
			"lavfi",
			"-i",
			color("0x808080"),
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:sample_rate=48000:duration=3",
			"-filter_complex",
			"[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
			"-map",
			"[v]",
			"-map",
			"3:a",
			...codecs,
			"-shortest",
			file,
		],
		{ stderr: "pipe" },
	);
	if ((await proc.exited) !== 0)
		throw new Error(await new Response(proc.stderr).text());
}
