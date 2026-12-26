// The conditions and the asset of CapCut's own 거꾸로 재생 (#1554), shared by the CLI and the daemon. All values
// plainly fake.
import { describe, expect, test } from "bun:test";
import { REVERSE_PROVIDER } from "../commands/segment-tools.ts";
import {
	type Asset,
	createDocument,
	originRecordOf,
	type Segment,
	type VideoDocument,
} from "../document/index.ts";
import { derivedId } from "./ids.ts";
import {
	autoReversible,
	nativeReverseAsset,
	nativeReverseTarget,
	REVERSE_CONDITIONS,
	type ReverseTarget,
	reverseCopyRel,
	reverseSourceRefusal,
} from "./native-reverse.ts";
import { draftPath, MEDIA_DIR } from "./readable-media.ts";

const clip: Segment = {
	id: "seg_fake_clip",
	kind: "video",
	asset_id: "asset_fake_clip",
	at_us: 0,
	duration_us: 2_000_000,
	source: { in_us: 1_000_000, out_us: 3_000_000 },
	props: {},
} as unknown as Segment;

const silent: Asset = {
	id: "asset_fake_clip",
	kind: "video",
	name: "fake-clip",
	props: {
		duration_us: 4_000_000,
		width: 1080,
		height: 1920,
		has_audio: false,
	} as Asset["props"],
	capcut: { list: "videos", path: "/fake/clip.mp4" },
};

const docWith = (asset: Asset): VideoDocument => ({
	...createDocument({ name: "fake" }),
	assets: [asset],
});

describe("nativeReverseTarget (#1554)", () => {
	test("a silent opaque video at 1x is a target, with its entry's file", () => {
		const target = nativeReverseTarget(docWith(silent), clip) as ReverseTarget;
		expect(target.path).toBe("/fake/clip.mp4");
		expect(target.duration).toBe(4_000_000);
		expect(target.source).toEqual({ in_us: 1_000_000, out_us: 3_000_000 });
	});

	test("silent means the file has no sound stream: a sound file is outside, whatever the 조각's volume", () => {
		const loud = {
			...silent,
			props: { ...silent.props, has_audio: true },
		} as Asset;
		const muted = { ...clip, props: { volume: 0 } } as unknown as Segment;
		expect(nativeReverseTarget(docWith(loud), muted)).toEqual({
			refused: "conditions",
			message: `${REVERSE_CONDITIONS}: its file has sound (a muted 조각 still has it)`,
		});
	});

	test("not 1x, alpha or past the file's end: outside the conditions, the message names which", () => {
		const slow = { ...clip, duration_us: 4_000_000 } as Segment;
		const alpha = {
			...silent,
			props: { ...silent.props, has_alpha: true },
		} as Asset;
		const past = {
			...clip,
			source: { in_us: 3_000_000, out_us: 5_000_000 },
		} as Segment;
		for (const [doc, segment, failed] of [
			[docWith(silent), slow, "it does not play at 1x"],
			[docWith(alpha), clip, "its file has alpha"],
			[docWith(silent), past, "it plays past the end of its file"],
		] as const)
			expect(nativeReverseTarget(doc, segment)).toEqual({
				refused: "conditions",
				message: `${REVERSE_CONDITIONS}: ${failed}`,
			});
	});

	test("no file entry, or already reversed: refused before the conditions", () => {
		const { capcut: _, ...bare } = silent;
		expect(nativeReverseTarget(docWith(bare as Asset), clip)).toEqual({
			refused: "not_native_video",
			message: "거꾸로 재생 needs a video 조각 with a local source",
		});
		const reversed = {
			...silent,
			provenance: { provider: REVERSE_PROVIDER, recipe_hash: "x" },
		} as Asset;
		expect(nativeReverseTarget(docWith(reversed), clip)).toEqual({
			refused: "already_reversed",
			message: "this 조각 is already reversed",
		});
	});
});

describe("the source file and the copy (#1554)", () => {
	const facts = {
		hasAudio: false,
		hasAlpha: false,
		frames: 120,
		frameRate: "30/1",
		durationUs: 4_000_000,
	};

	test("a silent file of the asset's length with a known frame count passes", () => {
		expect(reverseSourceRefusal(facts, 4_000_000, 33_334)).toBeUndefined();
		expect(
			reverseSourceRefusal(
				{ ...facts, durationUs: 4_033_334 },
				4_000_000,
				33_334,
			),
		).toBeUndefined();
	});

	test("sound, an unknown frame count or another length is refused", () => {
		for (const [bad, failed] of [
			[{ ...facts, hasAudio: true }, "the file has a sound stream"],
			[
				{ ...facts, frames: Number.NaN },
				"the file does not say its frame count",
			],
			[{ ...facts, frameRate: undefined }, "the file has no frame rate"],
			[
				{ ...facts, durationUs: 5_000_000 },
				"the file is not as long as the asset",
			],
		] as const)
			expect(reverseSourceRefusal(bad, 4_000_000, 33_334)).toBe(
				`the input needs a silent opaque video with a known full-source frame count and matching length: ${failed}`,
			);
	});

	test("Fishcut makes the copy itself from 8-bit SDR yuv420p only", () => {
		expect(autoReversible({ pix_fmt: "yuv420p" })).toBe(true);
		expect(autoReversible({ pix_fmt: "yuv420p10le" })).toBe(false);
		expect(
			autoReversible({ pix_fmt: "yuv420p", color_transfer: "arib-std-b67" }),
		).toBe(false);
	});

	test("the asset: the original entry with reverse_path, the original's props, an id from the 조각 and the copy", () => {
		const target = nativeReverseTarget(docWith(silent), clip) as ReverseTarget;
		const sha = "cd".repeat(32);
		const rel = reverseCopyRel(sha);
		expect(rel).toBe(`${MEDIA_DIR}/${"cd".repeat(8)}-reverse.mp4`);
		const source = {
			root: "project" as const,
			path: "media/fake-reverse.mp4",
			sha256: sha,
		};
		expect(nativeReverseAsset(target, { sha256: sha, rel, source })).toEqual({
			id: derivedId("reverse", "seg_fake_clip", sha),
			kind: "video",
			name: "fake-clip",
			source,
			props: silent.props,
			capcut: {
				list: "videos",
				path: "/fake/clip.mp4",
				reverse_path: draftPath(rel),
			},
			provenance: {
				provider: REVERSE_PROVIDER,
				recipe_hash: sha,
				params: { asset_id: "asset_fake_clip", in_us: 0, out_us: 4_000_000 },
			},
		});
	});

	test("the copy of a fetched video carries the original's 출처 기록 (#2734)", () => {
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
		const fetched = {
			...silent,
			provenance: {
				provider: "openverse",
				recipe_hash: "0".repeat(64),
				params: record,
			},
		} as Asset;
		const target = nativeReverseTarget(docWith(fetched), clip) as ReverseTarget;
		const sha = "cd".repeat(32);
		const copy = nativeReverseAsset(target, {
			sha256: sha,
			rel: reverseCopyRel(sha),
			source: { root: "project", path: "media/fake-reverse.mp4", sha256: sha },
		}) as unknown as Asset;
		expect(originRecordOf(copy)).toMatchObject(record);
	});
});
