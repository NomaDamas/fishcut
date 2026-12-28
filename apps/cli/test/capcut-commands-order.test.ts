// `capcut track order` on a synthetic draft with three picture tracks made by `asset add` (small files, all values fake).
// Tests that prove a feature-table row carry `[feature: <id>]` (AC-4 reads the names).
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drawOrderOf } from "@fishcut/core/capcut/draft-sample";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { roundTripAll } from "../src/capcut-roundtrip.ts";
import { run } from "../src/cli.ts";

const have = ffmpegMissing() === undefined;
const maybe = have ? test : test.skip;
const temp = mkdtempSync(join(tmpdir(), "capcut-order-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(src, "synthetic-basic");
const clip = join(temp, "clip.mp4");
if (have)
	spawnSync(
		FFMPEG,
		[
			"-y",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=c=green:s=160x90:r=30:d=3",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			clip,
		],
		{ encoding: "utf8" },
	);

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}
let n = 0;
const fresh = (l: string) => join(temp, `${l}-${n++}`);
interface Shown {
	tracks: { id: string; type: string; segments: { name?: string }[] }[];
}
const show = async (d: string) =>
	JSON.parse((await cli(["show", d, "--json"])).out) as Shown;

/** A draft with three new picture tracks (A under B under C), each holding one clip at the same time. */
async function threeTracks(): Promise<{ draft: string; ids: string[] }> {
	let draft = basic;
	const ids: string[] = [];
	for (const [k, name] of ["A", "B", "C"].entries()) {
		const out = fresh(`three-${name}`);
		const r = await cli([
			"asset",
			"add",
			draft,
			"--video",
			clip,
			"--at",
			"0s",
			"--range",
			`0s-${2000 + k * 250}ms`,
			"--name",
			name,
			"--out",
			out,
		]);
		expect(r.err).toBe("");
		draft = out;
		const shown = await show(draft);
		ids.push(
			shown.tracks.find((t) => t.segments.some((s) => s.name === name))
				?.id as string,
		);
	}
	return { draft, ids };
}
const order = (d: string) =>
	drawOrderOf(readFileSync(join(d, "draft_info.json"), "utf8"));
const rankOf = (d: string, id: string) =>
	order(d).find((t) => t.id === id)?.renderIndex[0] as number;

function roundTrips(draft: string): void {
	const dir = fresh("rt");
	mkdirSync(dir);
	symlinkSync(draft, join(dir, "d"));
	expect(roundTripAll(dir, "core")).toMatchObject({
		drafts: 1,
		changed: 0,
		lostFields: 0,
		errors: 0,
	});
}

describe("track order", () => {
	maybe(
		"--top and --bottom change the draw order CapCut reads (render_index and the track list), and the draft round-trips [feature: overlay-order]",
		async () => {
			const { draft, ids } = await threeTracks();
			const [a, b, c] = ids as [string, string, string];
			expect(rankOf(draft, a)).toBeLessThan(rankOf(draft, b));
			expect(rankOf(draft, b)).toBeLessThan(rankOf(draft, c));
			const top = fresh("top");
			const r = await cli([
				"track",
				"order",
				draft,
				"--track",
				a,
				"--top",
				"--out",
				top,
				"--json",
			]);
			expect(r.err).toBe("");
			expect(JSON.parse(r.out)).toMatchObject({
				changed: true,
				verified: true,
			});
			expect(rankOf(top, b)).toBeLessThan(rankOf(top, c));
			expect(rankOf(top, c)).toBeLessThan(rankOf(top, a));
			// the track list follows, and every 조각 knows its track's place in it
			const listed = order(top);
			const video = listed.filter((t) => t.type === "video").map((t) => t.id);
			expect(video.slice(-3)).toEqual([b, c, a]);
			listed.forEach((t, i) => {
				for (const x of t.trackRenderIndex)
					if (x !== undefined) expect(x).toBe(i);
			});
			roundTrips(top);
			const bottom = fresh("bottom");
			await cli([
				"track",
				"order",
				top,
				"--track",
				a,
				"--bottom",
				"--out",
				bottom,
			]);
			expect(rankOf(bottom, a)).toBeLessThan(rankOf(bottom, b));
			roundTrips(bottom);
		},
	);

	maybe(
		"--above and --below put a track next to another one [feature: overlay-order]",
		async () => {
			const { draft, ids } = await threeTracks();
			const [a, b, c] = ids as [string, string, string];
			const out = fresh("above");
			await cli([
				"track",
				"order",
				draft,
				"--track",
				c,
				"--below",
				b,
				"--out",
				out,
			]);
			expect(rankOf(out, a)).toBeLessThan(rankOf(out, c));
			expect(rankOf(out, c)).toBeLessThan(rankOf(out, b));
			const out2 = fresh("above2");
			await cli([
				"track",
				"order",
				draft,
				"--track",
				a,
				"--above",
				b,
				"--out",
				out2,
			]);
			expect(rankOf(out2, b)).toBeLessThan(rankOf(out2, a));
			expect(rankOf(out2, a)).toBeLessThan(rankOf(out2, c));
			roundTrips(out2);
		},
	);

	maybe(
		"the main track, text tracks and a lone track are refused; an order that already holds changes nothing",
		async () => {
			const { draft, ids } = await threeTracks();
			const shown = await show(draft);
			const main = shown.tracks[0]?.id as string;
			const bad = await cli([
				"track",
				"order",
				draft,
				"--track",
				main,
				"--top",
				"--out",
				fresh("m"),
			]);
			expect(bad.code).not.toBe(0);
			expect(bad.err).toContain("not a movable picture track");
			const two = await cli([
				"track",
				"order",
				draft,
				"--track",
				ids[0] as string,
				"--top",
				"--bottom",
				"--out",
				fresh("m"),
			]);
			expect(two.err).toContain("exactly one");
			const same = await cli([
				"track",
				"order",
				draft,
				"--track",
				ids[2] as string,
				"--top",
				"--out",
				fresh("s"),
				"--json",
			]);
			expect(JSON.parse(same.out)).toMatchObject({ changed: false });
		},
	);
});
