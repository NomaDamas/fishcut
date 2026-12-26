import { FFMPEG } from "@fishcut/core/ffmpeg";
import { runCapture } from "@fishcut/core/ffmpeg/audio";

/** Runs ffmpeg and gives what it wrote to its standard output; `what` names the step in the error. */
export async function ffmpeg(
	args: readonly string[],
	what: string,
): Promise<Uint8Array> {
	const { code, stdout, stderr } = await runCapture([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		...args,
	]);
	if (code !== 0) throw new Error(`${what}: ${stderr.trim().slice(-300)}`);
	return stdout;
}
