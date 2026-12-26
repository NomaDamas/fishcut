// `capcut segment freeze` on a synthetic draft with a small clip made by the pinned ffmpeg (all values fake).
// Tests that prove a feature-table row carry `[feature: <id>]` (AC-4 reads the names).
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	FREEZE_ENTRY_LISTS,
	freezeObjects,
	freezeSegmentShape,
} from "@fishcut/core/capcut/draft-sample";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { originRecordOf, sourceRecordOf } from "@fishcut/core/document";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import {
	emptyNamespace,
	NAMESPACE_FILE,
	serializeNamespace,
} from "../../../packages/core/capcut/namespace.ts";
import { openDraft } from "../src/capcut-edit/engine.ts";
import { roundTripAll } from "../src/capcut-roundtrip.ts";
import { run } from "../src/cli.ts";

const have = ffmpegMissing() === undefined;
const maybe = have ? test : test.skip;
const temp = mkdtempSync(join(tmpdir(), "capcut-freeze-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
// the test folder stands for ~/Movies: CapCut reads a file here in place (readable-media.ts)
process.env.FISHCUT_CAPCUT_READABLE_ROOTS = temp;

const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(src, "synthetic-basic");
// the left half of the picture turns white at 2s: a frame at 1s is black, one at 2.5s has white in it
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
			"color=c=black:s=320x180:r=30:d=4,drawbox=x=0:y=0:w=160:h=180:color=white:t=fill:enable='gte(t,2)'",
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
	tracks: {
		id: string;
		segments: {
			id: string;
			kind: string;
			at_us: number;
			duration_us: number;
			name?: string;
		}[];
	}[];
}
const show = async (d: string) =>
	JSON.parse((await cli(["show", d, "--json"])).out) as Shown;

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

/** Mean brightness (0-255) of the left half of a PNG, by the pinned ffmpeg. */
function leftBrightness(png: string): number {
	const r = spawnSync(
		FFMPEG,
		[
			"-v",
			"error",
			"-i",
			png,
			"-vf",
			"crop=iw/2:ih:0:0,scale=1:1,format=gray",
			"-f",
			"rawvideo",
			"-",
		],
		{ encoding: "buffer" },
	);
	return (r.stdout as Buffer)[0] as number;
}

describe("segment freeze", () => {
	maybe(
		"cuts the 조각, puts the still into the gap and pushes what follows, with CapCut's nine entries [feature: freeze]",
		async () => {
			const withClip = fresh("clip");
			await cli([
				"asset",
				"add",
				basic,
				"--video",
				clip,
				"--at",
				"0s",
				"--out",
				withClip,
			]);
			// a second 조각 behind it on the same track, to be pushed
			const track = (await show(withClip)).tracks.find((t) =>
				t.segments.some((s) => s.name === "clip.mp4"),
			) as Shown["tracks"][number];
			const both = fresh("both");
			await cli([
				"asset",
				"add",
				withClip,
				"--video",
				clip,
				"--at",
				"5s",
				"--track",
				track.id,
				"--range",
				"0s-1s",
				"--out",
				both,
			]);
			const seg = (await show(both)).tracks
				.flatMap((t) => t.segments)
				.find((s) => s.name === "clip.mp4" && s.at_us === 0) as { id: string };
			const out = fresh("freeze");
			const r = await cli([
				"segment",
				"freeze",
				both,
				"--segment",
				seg.id,
				"--at",
				"2500ms",
				"--duration",
				"1s",
				"--out",
				out,
				"--json",
			]);
			expect(r.err).toBe("");
			expect(JSON.parse(r.out)).toMatchObject({ verified: true, mode: "new" });
			const shown = await show(out);
			const lane = shown.tracks.find((t) => t.id === track.id)?.segments ?? [];
			// left half 0-2.5s, the still 2.5-3.5s, right half 3.5-5.5s (was 2.5-4.5s), the later 조각 6-7s (was 5-6s)
			expect(lane.map((s) => [s.kind, s.at_us, s.duration_us])).toEqual([
				["video", 0, 2_500_000],
				["image", 2_500_000, 1_000_000],
				["video", 3_500_000, 1_500_000],
				["video", 6_000_000, 1_000_000],
			]);
			expect(lane[1]?.name).toBe("Freeze");
			const info = readFileSync(join(out, "draft_info.json"), "utf8");
			expect(freezeSegmentShape(info, "Freeze")?.refLists).toEqual(
				FREEZE_ENTRY_LISTS,
			);
			const [f] = freezeObjects(info);
			expect(f?.type).toBe("photo");
			expect(f?.freeze).toMatchObject({
				sourceFile: clip,
				reverseFile: "",
				timestamp: 2_500_000,
			});
			const file = String(f?.path).replace(
				/^##_draftpath_placeholder_[^#]+_##\//,
				"",
			);
			expect(file).toMatch(/^[0-9a-f]{32}_2500000-sdr709\.png$/);
			expect(existsSync(join(out, file))).toBe(true);
			// the frame is the one at 2.5s (white on the left), not the first one
			expect(leftBrightness(join(out, file))).toBeGreaterThan(200);
			// the draft's length follows the push
			expect(
				(JSON.parse(info) as { duration: number }).duration,
			).toBeGreaterThanOrEqual(7_000_000);
			roundTrips(out);
			const early = fresh("early");
			await cli([
				"segment",
				"freeze",
				both,
				"--segment",
				seg.id,
				"--at",
				"1s",
				"--duration",
				"1s",
				"--out",
				early,
			]);
			const g = freezeObjects(
				readFileSync(join(early, "draft_info.json"), "utf8"),
			)[0];
			const early1 = String(g?.path).replace(
				/^##_draftpath_placeholder_[^#]+_##\//,
				"",
			);
			expect(leftBrightness(join(early, early1))).toBeLessThan(50);
		},
	);

	maybe(
		"at the very start of the 조각 nothing is cut, the 조각 and what follows only move [feature: freeze]",
		async () => {
			const withClip = fresh("start");
			await cli([
				"asset",
				"add",
				basic,
				"--video",
				clip,
				"--at",
				"0s",
				"--out",
				withClip,
			]);
			const seg = (await show(withClip)).tracks
				.flatMap((t) => t.segments)
				.find((s) => s.name === "clip.mp4") as { id: string };
			const out = fresh("start-freeze");
			const r = await cli([
				"segment",
				"freeze",
				withClip,
				"--segment",
				seg.id,
				"--duration",
				"500ms",
				"--out",
				out,
			]);
			expect(r.err).toBe("");
			const lane =
				(await show(out)).tracks.find((t) =>
					t.segments.some((s) => s.name === "Freeze"),
				)?.segments ?? [];
			expect(lane.map((s) => [s.kind, s.at_us, s.duration_us])).toEqual([
				["image", 0, 500_000],
				["video", 500_000, 4_000_000],
			]);
			roundTrips(out);
		},
	);

	maybe(
		"a 조각 that is not video, a time outside it and a missing --duration are refused",
		async () => {
			const withClip = fresh("clip2");
			await cli([
				"asset",
				"add",
				basic,
				"--video",
				clip,
				"--at",
				"0s",
				"--out",
				withClip,
			]);
			const seg = (await show(withClip)).tracks
				.flatMap((t) => t.segments)
				.find((s) => s.name === "clip.mp4") as { id: string };
			const t = (flags: string[]) =>
				cli(["segment", "freeze", withClip, ...flags, "--out", fresh("bad")]);
			expect(
				(await t(["--segment", seg.id, "--at", "9s", "--duration", "1s"])).err,
			).toContain("outside");
			expect((await t(["--segment", seg.id])).err).toContain("--duration");
			const text = (await show(withClip)).tracks
				.flatMap((x) => x.segments)
				.find((s) => s.kind === "text") as { id: string };
			expect(
				(await t(["--segment", text.id, "--duration", "1s"])).err,
			).toContain("only a video");
		},
	);

	maybe(
		"the still of a fetched video keeps the video's 출처 기록; one of any other video writes nothing of Fishcut's (#2734)",
		async () => {
			const plain = fresh("credit");
			await cli(
				["asset", "add", basic, "--video", clip, "--at", "0s"].concat(
					"--out",
					plain,
				),
			);
			const clipOf = (draft: string) => {
				const { doc } = openDraft(draft);
				const found = doc.tracks
					.flatMap((t) => t.segments)
					.map((s) => ({
						segment: s,
						asset: doc.assets.find((a) => a.id === s.asset_id),
					}))
					.find((x) => x.asset?.name === "clip.mp4");
				if (!found?.asset) throw new Error(`no clip in ${draft}`);
				return { segment: found.segment, asset: found.asset };
			};
			const still = async (draft: string) => {
				const out = fresh("credit-still");
				const r = await cli(
					["segment", "freeze", draft, "--segment"].concat(
						clipOf(draft).segment.id,
						["--at", "1s", "--duration", "1s", "--out", out],
					),
				);
				expect(r.err).toBe("");
				const made = openDraft(out).doc.assets.find((a) => a.name === "Freeze");
				if (!made) throw new Error("no still");
				return { out, made };
			};
			const before = await still(plain);
			expect(before.made.provenance).toBeUndefined();
			expect(existsSync(join(before.out, NAMESPACE_FILE))).toBe(
				existsSync(join(plain, NAMESPACE_FILE)),
			);

			// the same clip as a 사진과 영상 검색 fetch records it; the author and the page are invented
			const record = {
				source: "openverse",
				source_id: "id-1",
				source_url: "https://video.example.org/1",
				title: "Fake Clip",
				author: "Jane Example",
				license_id: "CC-BY-4.0",
				license_url: "https://creativecommons.org/licenses/by/4.0/",
				attribution_text: "x",
				fetched_at: "2026-12-23T00:00:00.000Z",
			};
			writeFileSync(
				join(plain, NAMESPACE_FILE),
				serializeNamespace({
					...emptyNamespace(),
					assets: {
						[clipOf(plain).asset.id]: {
							provenance: {
								provider: "openverse",
								recipe_hash: "0".repeat(64),
								params: record,
							},
						},
					},
				}),
			);
			expect(sourceRecordOf(clipOf(plain).asset)).toMatchObject(record);
			const after = await still(plain);
			expect(originRecordOf(after.made)).toMatchObject(record);
			roundTrips(after.out);
		},
	);
});
