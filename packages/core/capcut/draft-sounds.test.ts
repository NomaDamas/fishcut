// The sounds of a CapCut draft and where each came from (glossary 소리 기록, #1533). All names, paths and hashes are
// made up.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createAsset } from "../document/build.ts";
import type { VideoDocument } from "../document/types.ts";
import { kinds, sampleDocument } from "../test/fixtures/sample-document.ts";
import {
	draftAudiosOf,
	kitManifestPath,
	parseKitManifest,
	soundRecordOf,
	soundRecordsOf,
} from "./draft-sounds.ts";

const ROOT = "/fake/draft";
const NOW = "2026-11-19T12:00:00.000Z";
const sha = (c: string) => c.repeat(64);

const timeline = {
	id: "FAKE-DRAFT-ID",
	materials: {
		audios: [
			{
				id: "AUD-1",
				name: "guide",
				type: "extract_music",
				path: "/fake/ref.mp4",
			},
			{
				id: "AUD-2",
				name: "whoosh",
				type: "sound",
				path: "##_draftpath_placeholder_FAKE_##/Resources/fishcut-media/whoosh.wav",
			},
			{
				id: "AUD-LEFT",
				name: "leftover",
				type: "sound",
				path: "/fake/left.wav",
			},
			{ id: "AUD-NOPATH", name: "pathless", type: "sound", path: "" },
		],
	},
	tracks: [
		{ segments: [{ material_id: "AUD-2" }, { material_id: "VID-1" }] },
		{ segments: [{ material_id: "AUD-1" }, { material_id: "AUD-2" }] },
	],
};

describe("draftAudiosOf", () => {
	test("the audio entries a segment plays, once each, in track order, with paths made absolute", () => {
		expect(draftAudiosOf(timeline, ROOT)).toEqual([
			{
				key: "AUD-2",
				name: "whoosh",
				type: "sound",
				path: "/fake/draft/Resources/fishcut-media/whoosh.wav",
			},
			{
				key: "AUD-1",
				name: "guide",
				type: "extract_music",
				path: "/fake/ref.mp4",
			},
		]);
	});

	test("a timeline that is not an object, or has no audios, gives none", () => {
		expect(draftAudiosOf(null, ROOT)).toEqual([]);
		expect(draftAudiosOf({ tracks: [] }, ROOT)).toEqual([]);
		expect(draftAudiosOf({ materials: { audios: "x" } }, ROOT)).toEqual([]);
	});
});

function projectWith(): VideoDocument {
	const base = sampleDocument();
	const reference = createAsset(kinds, {
		id: "asset_ref",
		kind: "reference",
		name: "ref.mp4",
		source: {
			root: "project",
			path: "media/imported/ref.mp4",
			sha256: sha("1"),
		},
		props: {
			duration_us: 9_000_000,
			has_audio: true,
			width: 1080,
			height: 1920,
		},
	});
	const fetched = createAsset(kinds, {
		id: "asset_fetched",
		kind: "audio",
		name: "ding.wav",
		source: { root: "project", path: "media/ding.wav", sha256: sha("2") },
		props: { duration_us: 1_000_000 },
		provenance: {
			provider: "audio.search",
			recipe_hash: sha("e"),
			params: {
				source: "openverse",
				source_id: "ov-1",
				source_url: "https://example.invalid/ding",
				title: "Ding",
				author: "Fake Author",
				license_id: "CC-BY-4.0",
				license_url: "https://creativecommons.org/licenses/by/4.0/",
				attribution_text: "Ding by Fake Author",
				fetched_at: "2026-11-01T00:00:00.000Z",
			},
		},
	});
	return { ...base, assets: [...base.assets, reference, fetched] };
}

const hashes: { [path: string]: string } = {
	"/fake/ref.mp4": sha("1"),
	"/fake/ding-copy.wav": sha("2"),
	"/fake/kit.wav": sha("3"),
	"/fake/mine.wav": sha("4"),
};
const kit = parseKitManifest(
	[
		JSON.stringify({
			id: "mix_1",
			name: "Fake whoosh",
			source: "https://example.invalid/whoosh.wav",
			license: "Fake Free License",
			license_url: "https://example.invalid/license",
			sha256: sha("3"),
			source_sha256: sha("5"),
		}),
		"not json",
		JSON.stringify({ name: "no id", sha256: sha("6") }),
	].join("\n"),
);
const lookups = {
	hash: (p: string) => hashes[p],
	kit: (h: string) => kit.get(h),
};
const audio = (path: string, key = "K") => ({
	key,
	name: "n",
	type: "sound",
	path,
});

describe("soundRecordOf", () => {
	const doc = projectWith();

	test("the sound of a reference video is found by the video's sha256", () => {
		expect(soundRecordOf(audio("/fake/ref.mp4"), doc, lookups, NOW)).toEqual({
			key: "K",
			name: "n",
			path: "/fake/ref.mp4",
			sha256: sha("1"),
			origin: "reference",
			reference_id: "asset_ref",
			recorded_at: NOW,
		});
	});

	test("a copy of a file of 소리 검색 keeps its 출처 기록", () => {
		const r = soundRecordOf(audio("/fake/ding-copy.wav"), doc, lookups, NOW);
		expect(r.origin).toBe("fetched");
		expect(r.source).toEqual({
			id: "ov-1",
			title: "Ding",
			url: "https://example.invalid/ding",
			author: "Fake Author",
			license: "CC BY 4.0",
			license_url: "https://creativecommons.org/licenses/by/4.0/",
			license_id: "CC-BY-4.0",
		});
	});

	test("an entry of the local sound kit is found by sha256, and by its untouched original's", () => {
		const r = soundRecordOf(audio("/fake/kit.wav"), doc, lookups, NOW);
		expect(r).toMatchObject({
			origin: "library",
			source: {
				id: "mix_1",
				title: "Fake whoosh",
				url: "https://example.invalid/whoosh.wav",
				license: "Fake Free License",
				license_url: "https://example.invalid/license",
			},
		});
		expect(kit.get(sha("5"))?.id).toBe("mix_1");
	});

	test("a file nothing knows is a file of the person's; one that cannot be read has no sha256", () => {
		expect(soundRecordOf(audio("/fake/mine.wav"), doc, lookups, NOW)).toEqual({
			key: "K",
			name: "n",
			path: "/fake/mine.wav",
			sha256: sha("4"),
			origin: "file",
			recorded_at: NOW,
		});
		const gone = soundRecordOf(audio("/fake/gone.wav"), doc, lookups, NOW);
		expect(gone.origin).toBe("file");
		expect("sha256" in gone).toBe(false);
	});

	test("a reference wins over a fetched file of the same bytes, and a record per audio comes back in order", () => {
		const both: VideoDocument = {
			...doc,
			assets: doc.assets.map((a) =>
				a.id === "asset_fetched" && a.source
					? { ...a, source: { ...a.source, sha256: sha("1") } }
					: a,
			),
		};
		expect(
			soundRecordOf(audio("/fake/ref.mp4"), both, lookups, NOW).origin,
		).toBe("reference");
		expect(
			soundRecordsOf(
				[audio("/fake/kit.wav", "A"), audio("/fake/mine.wav", "B")],
				doc,
				lookups,
				NOW,
			).map((r) => [r.key, r.origin]),
		).toEqual([
			["A", "library"],
			["B", "file"],
		]);
	});
});

describe("the local sound kit's manifest location", () => {
	const home = "/home/fake";
	test("the default, FISHCUT_HOME, an explicit file, and off", () => {
		expect(kitManifestPath({}, home)).toBe(
			"/home/fake/.fishcut/library/sfx-local/manifest.jsonl",
		);
		expect(kitManifestPath({ FISHCUT_HOME: "~/work" }, home)).toBe(
			"/home/fake/work/library/sfx-local/manifest.jsonl",
		);
		expect(kitManifestPath({ FISHCUT_LOCAL_SOUNDS: "/x/m.jsonl" }, home)).toBe(
			"/x/m.jsonl",
		);
		expect(kitManifestPath({ FISHCUT_LOCAL_SOUNDS: "" }, home)).toBeUndefined();
	});

	test("the names and the default are the ones scripts/tools/local-sounds.json holds (the Python reader's)", () => {
		const data = JSON.parse(
			readFileSync(
				join(import.meta.dir, "../../../scripts/tools/local-sounds.json"),
				"utf8",
			),
		) as { env: string; homeEnv: string; home: string; default: string };
		expect(data.env).toBe("FISHCUT_LOCAL_SOUNDS");
		expect(data.homeEnv).toBe("FISHCUT_HOME");
		expect(
			kitManifestPath({}, "/h")?.endsWith(`/${data.home}/${data.default}`),
		).toBe(true);
	});
});
