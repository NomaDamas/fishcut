// `capcut adjust hsl` on a synthetic draft with a real small clip (made by the pinned ffmpeg) and a made-up `hsl` entry
// (CapCut keeps one colour band per 조각: its type 1..8 and three sliders of -100..100). The draft is re-imported (the
// sliders must come back as core props), planned (the plan must carry the band) and round-tripped.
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
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { hslEntryOf, withHslEntry } from "@fishcut/core/capcut/draft-sample";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { layoutBlock, Planner, type TextLayouter } from "@fishcut/core/planner";
import { roundTripAll } from "../src/capcut-roundtrip.ts";
import { run } from "../src/cli.ts";

const have = ffmpegMissing() === undefined;
const maybe = have ? test : test.skip;
const temp = mkdtempSync(join(tmpdir(), "capcut-hsl-cli-test-"));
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
	spawnSync(FFMPEG, [
		"-y",
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"color=c=red:s=160x90:r=30:d=3",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		clip,
	]);

const mono: TextLayouter = (r) =>
	layoutBlock(r, (t) => r.size * Array.from(t).length, {
		ascent: r.size * 0.95,
		descent: r.size * 0.24,
	});
const media = () => ({ rel: "media/x", sha256: "0".repeat(64) });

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

/** A draft with a real clip and an `hsl` entry owned by its 조각. */
async function withHsl(entry: {
	type: number;
	hue: number;
	saturation: number;
	lightness: number;
}) {
	const added = fresh("hsl-src");
	await cli([
		"asset",
		"add",
		basic,
		"--video",
		clip,
		"--at",
		"0s",
		"--out",
		added,
	]);
	const shown = JSON.parse((await cli(["show", added, "--json"])).out) as {
		tracks: { segments: { id: string; name?: string }[] }[];
	};
	const id = shown.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.name === "clip.mp4")?.id as string;
	for (const rel of [
		"draft_info.json",
		"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
	])
		writeFileSync(
			join(added, rel),
			JSON.stringify(
				withHslEntry(
					JSON.parse(readFileSync(join(added, rel), "utf8")),
					id,
					entry,
				),
			),
		);
	return { draft: added, id };
}
const segmentOf = (draft: string, id: string) =>
	draftToDocument(readDraftFolder(draft), { media })
		.doc.tracks.flatMap((t) => t.segments)
		.find((s) => s.id === id);
const entryOf = (draft: string) =>
	hslEntryOf(JSON.parse(readFileSync(join(draft, "draft_info.json"), "utf8")));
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

describe("adjust hsl", () => {
	maybe(
		"the entry's sliders come in as core props and the plan carries the band; a zero entry is no look [feature: hsl]",
		async () => {
			const { draft, id } = await withHsl({
				type: 1,
				hue: 20,
				saturation: -30,
				lightness: 10,
			});
			const seg = segmentOf(draft, id);
			expect(seg?.kind).toBe("video");
			expect(seg?.props).toMatchObject({
				hsl_color: "red",
				hsl_hue: 0.2,
				hsl_saturation: -0.3,
				hsl_lightness: 0.1,
			});
			const { doc } = draftToDocument(readDraftFolder(draft), { media });
			const op = new Planner(doc, { text: mono })
				.frame(15)
				.ops.find((o) => o.segment_id === id);
			expect(op?.kind === "video" ? op.adjust?.hsl : undefined).toEqual({
				color: 1,
				hue: 0.2,
				saturation: -0.3,
				lightness: 0.1,
			});
			roundTrips(draft);
			const zero = await withHsl({
				type: 1,
				hue: 0,
				saturation: 0,
				lightness: 0,
			});
			expect(segmentOf(zero.draft, zero.id)?.props.hsl_color).toBeUndefined();
			roundTrips(zero.draft);
		},
	);

	maybe(
		"patches the entry's band and sliders; --off sets them back to zero [feature: hsl]",
		async () => {
			const { draft, id } = await withHsl({
				type: 1,
				hue: 0,
				saturation: 0,
				lightness: 0,
			});
			const out = fresh("set");
			const r = await cli([
				"adjust",
				"hsl",
				draft,
				"--segment",
				id,
				"--color",
				"green",
				"--hue",
				"40%",
				"--saturation=-0.5",
				"--out",
				out,
				"--json",
			]);
			expect(r.err).toBe("");
			expect(JSON.parse(r.out)).toMatchObject({
				changed: true,
				verified: true,
			});
			expect(entryOf(out)).toMatchObject({
				hsl_color_type: 4,
				hue: 40,
				saturation: -50,
				lightness: 0,
				type: "hsl",
				custom_color: "#FFE64444",
			});
			expect(segmentOf(out, id)?.props).toMatchObject({
				hsl_color: "green",
				hsl_hue: 0.4,
				hsl_saturation: -0.5,
			});
			roundTrips(out);
			const off = fresh("off");
			await cli(["adjust", "hsl", out, "--segment", id, "--off", "--out", off]);
			expect(entryOf(off)).toMatchObject({
				hue: 0,
				saturation: 0,
				lightness: 0,
			});
			expect(segmentOf(off, id)?.props.hsl_hue).toBeUndefined();
			// asking for what is already there changes nothing
			const same = await cli([
				"adjust",
				"hsl",
				out,
				"--segment",
				id,
				"--color",
				"green",
				"--hue",
				"0.4",
				"--saturation=-0.5",
				"--out",
				fresh("s"),
				"--json",
			]);
			expect(JSON.parse(same.out)).toMatchObject({ changed: false });
		},
	);

	maybe(
		"a 조각 with no hsl entry, a bad band and a value out of range are refused",
		async () => {
			const added = fresh("none");
			await cli([
				"asset",
				"add",
				basic,
				"--video",
				clip,
				"--at",
				"0s",
				"--out",
				added,
			]);
			const shown = JSON.parse((await cli(["show", added, "--json"])).out) as {
				tracks: { segments: { id: string; name?: string }[] }[];
			};
			const id = shown.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.name === "clip.mp4")?.id as string;
			const none = await cli([
				"adjust",
				"hsl",
				added,
				"--segment",
				id,
				"--hue",
				"0.2",
				"--out",
				fresh("x"),
			]);
			expect(none.code).not.toBe(0);
			expect(none.err).toContain("HSL");
			const real = await withHsl({
				type: 1,
				hue: 0,
				saturation: 0,
				lightness: 0,
			});
			expect(
				(
					await cli([
						"adjust",
						"hsl",
						real.draft,
						"--segment",
						real.id,
						"--color",
						"pink",
						"--hue",
						"0.1",
						"--out",
						fresh("x"),
					])
				).err,
			).toContain("--color is one of");
			expect(
				(
					await cli([
						"adjust",
						"hsl",
						real.draft,
						"--segment",
						real.id,
						"--hue",
						"2",
						"--out",
						fresh("x"),
					])
				).code,
			).not.toBe(0);
			expect(
				(
					await cli([
						"adjust",
						"hsl",
						real.draft,
						"--segment",
						real.id,
						"--out",
						fresh("x"),
					])
				).err,
			).toContain("at least one");
		},
	);
});
