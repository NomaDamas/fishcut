// Pixel difference of two window captures, measured by Craft Anything's `web-pixels-compare` (always `--clean-room`;
// a pure computation on the two PNG files). The binary is $CRAFT_ANYTHING_CLI or ~/.local/bin/craft-anything-cli.
//
//   bun scripts/proof/capcut-flow/pixel-compare.ts <before.png> <after.png> [--tolerance 0]
//
// Prints the tool's result as one JSON line (difference_fraction, differing_pixels, max_channel_delta,
// changed_bounding_box, ...). Exit 0, or 2 when the tool is missing or fails.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

export const CRAFT_ENV = "CRAFT_ANYTHING_CLI";

export function craftBinary(env: NodeJS.ProcessEnv = process.env): string {
	return env[CRAFT_ENV] || join(homedir(), ".local/bin/craft-anything-cli");
}

export interface PixelDiff {
	comparable: boolean;
	identical: boolean;
	width: number;
	height: number;
	total_pixels: number;
	differing_pixels: number;
	difference_fraction: number;
	max_channel_delta: number;
	changed_bounding_box: {
		x: number;
		y: number;
		width: number;
		height: number;
	} | null;
	tolerance: number;
}

export async function comparePngs(
	before: string,
	after: string,
	tolerance = 0,
): Promise<PixelDiff> {
	const bin = craftBinary();
	if (!existsSync(bin))
		throw new Error(
			`craft-anything-cli not found at ${bin} (set ${CRAFT_ENV})`,
		);
	const params = JSON.stringify({
		before: { path: resolve(before) },
		after: { path: resolve(after) },
		tolerance,
	});
	const proc = Bun.spawn(
		[bin, "--clean-room", "web-pixels-compare", "--json", params],
		{ stdout: "pipe", stderr: "pipe", stdin: "ignore" },
	);
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0)
		throw new Error(
			`web-pixels-compare failed (exit ${code}): ${err.trim() || out.trim()}`,
		);
	const answer = JSON.parse(out) as { result?: PixelDiff; summary?: string };
	if (!answer.result)
		throw new Error(
			`web-pixels-compare gave no result: ${answer.summary ?? out}`,
		);
	return answer.result;
}

if (import.meta.main) {
	const { values, positionals } = parseArgs({
		args: Bun.argv.slice(2),
		allowPositionals: true,
		options: { tolerance: { type: "string" } },
	});
	const [before, after] = positionals;
	if (!before || !after) {
		console.error(
			"usage: pixel-compare.ts <before.png> <after.png> [--tolerance 0]",
		);
		process.exit(2);
	}
	try {
		console.log(
			JSON.stringify(
				await comparePngs(before, after, Number(values.tolerance ?? 0)),
			),
		);
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exit(2);
	}
}
