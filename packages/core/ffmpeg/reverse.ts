// Reverse bounded chunks with the pinned ffmpeg caller supplied by the job or CLI. The reverse
// filter buffers each chunk in memory. Joining the chunks from the source's end reverses the range.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const PIECE_US = 1_000_000;
const seconds = (us: number) => (us / 1_000_000).toFixed(6);

interface ReverseVideoArgs {
	readonly file: string;
	readonly out: string;
	readonly inUs: number;
	readonly outUs: number;
	readonly hasAudio: boolean;
	readonly scratch: string;
	readonly progress?: (fraction: number, detail: string) => void;
}

export async function reverseVideoFile(
	args: ReverseVideoArgs,
	run: (argv: string[]) => Promise<unknown>,
): Promise<void> {
	mkdirSync(dirname(args.out), { recursive: true });
	mkdirSync(args.scratch, { recursive: true, mode: 0o700 });
	const work = mkdtempSync(join(args.scratch, "reverse-"));
	try {
		const pieces: string[] = [];
		const count = Math.ceil((args.outUs - args.inUs) / PIECE_US);
		for (let i = 0; i < count; i++) {
			const end = args.outUs - i * PIECE_US;
			const start = Math.max(args.inUs, end - PIECE_US);
			const name = `piece-${String(i).padStart(4, "0")}.mp4`;
			await run([
				"-v",
				"error",
				"-ss",
				seconds(start),
				"-t",
				seconds(end - start),
				"-i",
				args.file,
				"-map",
				"0:v:0",
				...(args.hasAudio
					? ["-map", "0:a:0?", "-af", "areverse", "-c:a", "aac"]
					: ["-an"]),
				"-vf",
				"reverse",
				"-c:v",
				"libx264",
				"-preset",
				"veryfast",
				"-crf",
				"18",
				"-pix_fmt",
				"yuv420p",
				join(work, name),
			]);
			pieces.push(name);
			args.progress?.(((i + 1) / count) * 0.85, `piece ${i + 1}/${count}`);
		}
		const list = join(work, "pieces.txt");
		writeFileSync(list, pieces.map((p) => `file ${p}\n`).join(""));
		await run([
			"-v",
			"error",
			"-f",
			"concat",
			"-i",
			list,
			"-c",
			"copy",
			"-movflags",
			"+faststart",
			args.out,
		]);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
