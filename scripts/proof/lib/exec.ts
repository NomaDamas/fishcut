// Small process helper shared by the probes. Everything the probes need from the outside world goes through
// ffmpeg/ffprobe on PATH, so a missing binary is reported once, in words.
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";

export interface RunResult {
	code: number;
	stdout: Uint8Array;
	stderr: string;
}

export class ToolError extends Error {}

export async function run(cmd: string[]): Promise<RunResult> {
	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
	} catch {
		throw new ToolError(`${cmd[0]} not found on PATH`);
	}
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout as ReadableStream).bytes(),
		new Response(proc.stderr as ReadableStream).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}

export function lastLines(text: string, n = 5): string {
	return text.trim().split("\n").slice(-n).join(" | ");
}

export async function ffmpegVersion(): Promise<string> {
	const r = await run([FFMPEG, "-version"]);
	return (
		new TextDecoder().decode(r.stdout).split("\n")[0] ??
		"ffmpeg (unknown version)"
	);
}

export function round(value: number, digits: number): number {
	if (!Number.isFinite(value)) return value;
	const f = 10 ** digits;
	return Math.round(value * f) / f;
}

/** parseArgs refuses `--max -1`; this turns a negative number after a flag into `--max=-1`. */
export function joinNegativeValues(argv: string[]): string[] {
	const out: string[] = [];
	for (const arg of argv) {
		const prev = out[out.length - 1];
		if (
			prev !== undefined &&
			/^--[\w-]+$/.test(prev) &&
			/^-\d+(\.\d+)?$/.test(arg)
		) {
			out[out.length - 1] = `${prev}=${arg}`;
		} else {
			out.push(arg);
		}
	}
	return out;
}
