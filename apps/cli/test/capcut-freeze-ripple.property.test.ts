import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { freezeObjects } from "@fishcut/core/capcut/draft-sample";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { makeRealMedia } from "./capcut-media-fixtures.ts";
import { cleanup, cli, startDaemon, tempDir } from "./helpers.ts";

interface Shown {
	tracks: {
		id: string;
		segments: {
			id: string;
			name?: string;
			kind: string;
			at_us: number;
			duration_us: number;
		}[];
	}[];
}

// 7601edc82 (#1308): a freeze on a trimmed video opened a new track instead of inserting the still and moving the remainder on its original track.
test("freeze inserts exactly its requested gap on the chosen track at every tested edit point", async () => {
	const root = tempDir("fc-freeze-ripple.");
	const env = { FISHCUT_CAPCUT_READABLE_ROOTS: root };
	const daemon = await startDaemon(root, env);
	try {
		for (const [name, data] of Object.entries(syntheticDrafts())) {
			const file = join(root, name);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, data);
		}
		const { mp4 } = makeRealMedia(join(root, "media"));
		const run = async (args: string[]) => {
			const result = await cli(daemon.dataDir, ["capcut", ...args, "--json"], {
				env,
			});
			if (result.code !== 0) throw new Error(result.stderr + result.stdout);
			return result;
		};
		const show = async (draft: string): Promise<Shown> =>
			(await run(["show", draft])).json;
		const placed = join(root, "placed");
		await run([
			"asset",
			"add",
			join(root, "synthetic-basic"),
			"--video",
			mp4,
			"--range",
			"100ms-500ms",
			"--at",
			"1s",
			"--out",
			placed,
		]);
		const lane = (await show(placed)).tracks.find((t) =>
			t.segments.some((s) => s.name === "real.mp4"),
		);
		const clip = lane?.segments.find((s) => s.name === "real.mp4");
		if (!lane || !clip) throw new Error("fixture lost its placed clip");
		const withNeighbor = join(root, "neighbors");
		await run([
			"asset",
			"add",
			placed,
			"--video",
			mp4,
			"--range",
			"0ms-200ms",
			"--at",
			"2s",
			"--track",
			lane.id,
			"--out",
			withNeighbor,
		]);
		const original = await show(withNeighbor);
		const others = (d: Shown) => d.tracks.filter((t) => t.id !== lane.id);
		for (const offset of [0, 100, 300]) {
			for (const hold of [100, 300]) {
				const output = join(root, `freeze-${offset}-${hold}`);
				await run([
					"segment",
					"freeze",
					withNeighbor,
					"--segment",
					clip.id,
					"--at",
					`${1000 + offset}ms`,
					"--duration",
					`${hold}ms`,
					"--out",
					output,
				]);
				const written = await show(output);
				expect(others(written)).toEqual(others(original));
				const segments = written.tracks.find((t) => t.id === lane.id)?.segments;
				const expected: (string | number)[][] = [];
				if (offset) expected.push(["video", 1000, offset]);
				expected.push(
					["image", 1000 + offset, hold],
					["video", 1000 + offset + hold, 400 - offset],
					["video", 2000 + hold, 200],
				);
				expect(
					segments?.map((s) => [s.kind, s.at_us / 1000, s.duration_us / 1000]),
				).toEqual(expected);
				const info = readFileSync(join(output, "draft_info.json"), "utf8");
				expect(freezeObjects(info)[0]?.freeze).toMatchObject({
					timestamp: (100 + offset) * 1000,
				});
			}
		}
	} finally {
		await daemon.stop();
		cleanup(root);
	}
}, 30_000);
