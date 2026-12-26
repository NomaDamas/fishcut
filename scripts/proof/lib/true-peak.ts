// True peak of the audio in a file, in dBTP (dBFS scale), measured with ffmpeg's ebur128 filter (peak=true).
// Library: truePeakDbtp(path). CLI: bun true-peak.ts <file> [--max -1]. Prints {"truePeakDbtp": N} and exits 1
// when --max is given and the peak is above it, 2 on a tool error. Silence is -Infinity (printed as null).
import { parseArgs } from "node:util";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import { joinNegativeValues, lastLines, run, ToolError } from "./exec.ts";

export async function truePeakDbtp(path: string): Promise<number> {
	const r = await run([
		FFMPEG,
		"-hide_banner",
		"-nostats",
		"-v",
		"info",
		"-i",
		path,
		"-vn",
		"-af",
		"ebur128=peak=true:framelog=quiet",
		"-f",
		"null",
		"-",
	]);
	if (r.code !== 0)
		throw new ToolError(`ffmpeg failed for ${path}: ${lastLines(r.stderr)}`);
	const m = /True peak:\s*\n\s*Peak:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dBFS/.exec(
		r.stderr,
	);
	if (!m || m[1] === undefined)
		throw new ToolError(
			`no true-peak summary for ${path} (does it have an audio stream?)`,
		);
	return m[1] === "-inf" ? Number.NEGATIVE_INFINITY : Number(m[1]);
}

if (import.meta.main) {
	try {
		const { values, positionals } = parseArgs({
			args: joinNegativeValues(Bun.argv.slice(2)),
			allowPositionals: true,
			options: { max: { type: "string" } },
		});
		const file = positionals[0];
		if (!file) throw new ToolError("usage: true-peak.ts <file> [--max -1]");
		const peak = await truePeakDbtp(file);
		console.log(
			JSON.stringify({ truePeakDbtp: Number.isFinite(peak) ? peak : null }),
		);
		if (values.max !== undefined && peak > Number(values.max)) {
			console.error(
				`true peak ${peak} dBTP is above the limit ${values.max} dBTP`,
			);
			process.exit(1);
		}
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exit(2);
	}
}
