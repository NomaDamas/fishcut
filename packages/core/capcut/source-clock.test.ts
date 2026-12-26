import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import type { Segment, VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { sourceTimeExact } from "../planner/speed.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import {
	type DraftFolder,
	jsonOf,
	readDraftFolder,
	replaceTimeline,
	writeDraftFolder,
} from "./draft/draft-folder.ts";
import { judgeDraftWrite } from "./draft/draft-judgement.ts";
import {
	changedDraftFiles,
	mediaByStat,
	thisMacCache,
	verifyWrittenDraft,
} from "./draft/draft-sync.ts";
import { parseJson, serializeJson } from "./json-lossless.ts";
import { NAMESPACE_FILE } from "./namespace.ts";
import {
	COMPOUND_IDS,
	SYNTHETIC_MEDIA,
	syntheticDrafts,
} from "./synthetic-drafts.ts";

const root = mkdtempSync(join(tmpdir(), "fc-clock-draft-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const media = join(root, "media");
mkdirSync(media);
for (const [path, text] of Object.entries(syntheticDrafts())) {
	const file = join(root, path);
	mkdirSync(dirname(file), { recursive: true });
	for (const match of text.matchAll(/\/synthetic-media\/([\w.-]+)"/g))
		writeFileSync(join(media, match[1] as string), "synthetic");
	writeFileSync(file, text.replaceAll(SYNTHETIC_MEDIA, media));
}
const open = (draft: DraftFolder): VideoDocument =>
	draftToDocument(draft, { media: mediaByStat, cache: thisMacCache([]) }).doc;
const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const input = () => readDraftFolder(join(root, "synthetic-basic"));
interface RawSegment {
	id: string;
	material_id: string;
	source_timerange: { start: number; duration: number };
	target_timerange: { start: number; duration: number };
	speed: number;
	extra_material_refs: string[];
}
interface Raw {
	tracks: { segments: RawSegment[] }[];
	materials: {
		videos: { id: string; duration: number; path: string }[];
		speeds: { id: string; speed: number; mode: number; curve_speed: unknown }[];
	};
}
function nativeEdit(
	draft: DraftFolder,
	edit: (info: Raw) => void,
): DraftFolder {
	const out = { ...draft, files: [...draft.files] };
	const tl = jsonOf(out, out.timelinePath);
	if (!tl) throw Error("fixture missing timeline");
	const info = JSON.parse(serializeJson(tl)) as Raw;
	edit(info);
	replaceTimeline(out, parseJson(JSON.stringify(info)));
	return out;
}
function split(draft: DraftFolder) {
	const doc = open(draft),
		segment = doc.tracks[0]?.segments[0];
	if (!segment) throw Error("fixture missing clip");
	const result = runner.apply(
		doc,
		{
			type: "segment.split",
			params: { segment_id: segment.id, at_us: 700001 },
		},
		{ actor: "human" },
	);
	if (!result.ok) throw Error(JSON.stringify(result.errors));
	return result.doc;
}
function firstTwo(doc: VideoDocument): readonly Segment[] {
	return doc.tracks[0]?.segments.slice(0, 2) ?? [];
}

test("native 1x split stays native on a CapCut copy", () => {
	const draft = input(),
		doc = split(draft);
	const copy = documentToDraft(doc, draft);
	const reopened = open(copy);
	expect(firstTwo(reopened).map((s) => s.duration_us)).toEqual(
		firstTwo(doc).map((s) => s.duration_us),
	);
	expect(firstTwo(reopened).every((s) => !s.source_clock)).toBe(true);
	const side = jsonOf(copy, NAMESPACE_FILE);
	if (side) expect(serializeJson(side)).not.toContain("source_clock");
	expect(
		judgeDraftWrite({
			donor: draft,
			out: copy,
			changed: changedDraftFiles(draft, copy),
			reason: "change",
		}).gained.filter((s) => s.includes("source_clock")),
	).toEqual([]);
});

test("copy retains a non-unit split's exact source clock; only matching native timings restore it", () => {
	const draft = nativeEdit(input(), (info) => {
		const s = info.tracks[0]?.segments[0];
		if (!s) throw Error("fixture missing clip");
		s.source_timerange.duration = 4000001;
		s.speed = s.source_timerange.duration / s.target_timerange.duration;
		const entry = info.materials.speeds.find((e) =>
			s.extra_material_refs.includes(e.id),
		);
		if (!entry) throw Error("fixture missing native speed");
		entry.speed = s.speed;
	});
	const doc = split(draft);
	const before = firstTwo(doc);
	expect(before.every((s) => s.source_clock)).toBe(true);
	const out = documentToDraft(doc, draft);
	const dir = join(root, "copy");
	writeDraftFolder(out, dir);
	const saved = readDraftFolder(dir);
	const after = firstTwo(open(saved));
	const offline = draftToDocument(saved, { media: () => undefined }).doc;
	const offlineCopy = documentToDraft(offline, saved);
	expect(firstTwo(open(offlineCopy)).map((s) => s.source_clock)).toEqual(
		before.map((s) => s.source_clock),
	);
	expect(after.map((s) => s.source_clock)).toEqual(
		before.map((s) => s.source_clock),
	);
	for (const [i, s] of after.entries())
		for (const t of [0, 1, 200000, s.duration_us - 1]) {
			expect(sourceTimeExact(s, t)).toBe(
				sourceTimeExact(before[i] as Segment, t),
			);
		}
	const clockless: VideoDocument = {
		...doc,
		tracks: doc.tracks.map((t) => ({
			...t,
			segments: t.segments.map(({ source_clock: _clock, ...s }) => s),
		})),
	};
	const nativeOnly = documentToDraft(clockless, draft);
	expect(
		firstTwo(open(nativeOnly)).some(
			(s, i) =>
				sourceTimeExact(s, 200000) !==
				sourceTimeExact(before[i] as Segment, 200000),
		),
	).toBe(true);
	const moved = nativeEdit(saved, (info) => {
		for (const s of info.tracks[0]?.segments ?? [])
			s.target_timerange.start += 42;
	});
	expect(firstTwo(open(moved)).map((s) => s.source_clock)).toEqual(
		after.map((s) => s.source_clock),
	);

	expect(verifyWrittenDraft(dir, doc, []).ok).toBe(true);
	const missingClock = join(root, "without-clock");
	writeDraftFolder(nativeOnly, missingClock);
	expect(verifyWrittenDraft(missingClock, doc, [])).toMatchObject({
		ok: false,
		why: expect.stringContaining("split source clock differs"),
	});
	const changes = changedDraftFiles(nativeOnly, out);
	expect(changes).toEqual([NAMESPACE_FILE]);
	const verdict = judgeDraftWrite({
		donor: nativeOnly,
		out,
		changed: changes,
		reason: "change",
	});
	expect(verdict.refused).toBeDefined();
	expect(verdict.gained).toEqual(
		expect.arrayContaining(after.map((s) => `조각 ${s.id} source_clock`)),
	);
	const fromNative = judgeDraftWrite({
		donor: draft,
		out,
		changed: changedDraftFiles(draft, out),
		reason: "change",
	});
	expect(fromNative.refused).toBeUndefined();
	expect(fromNative.warnings.join(" ")).toContain("source_clock");
	for (const change of [
		"start",
		"duration",
		"speed",
		"material_speed",
		"shorter_media",
		"replaced_media",
	]) {
		const changed = nativeEdit(saved, (info) => {
			const s = info.tracks[0]?.segments[0];
			if (!s) throw Error("fixture missing split half");
			if (change === "shorter_media" || change === "replaced_media") {
				const media = info.materials.videos.find((m) => m.id === s.material_id);
				if (!media) throw Error("fixture missing clip material");
				if (change === "shorter_media")
					media.duration =
						s.source_timerange.start + s.source_timerange.duration;
				else media.path = join(dirname(media.path), "fake-clip-2.mp4");
			}
			if (change === "start") s.source_timerange.start += 11;
			if (change === "duration") s.target_timerange.duration -= 11;
			if (change === "speed") s.speed = 2;
			if (change === "material_speed") {
				const entry = info.materials.speeds.find((e) =>
					s.extra_material_refs.includes(e.id),
				);
				if (!entry) throw Error("fixture missing split speed");
				entry.speed = 2;
			}
		});
		const [edited, unchanged] = firstTwo(open(changed));
		expect(edited?.kind, change).toBe("video");
		expect(edited?.source_clock, change).toBeUndefined();
		expect(unchanged?.source_clock, change).toEqual(after[1]?.source_clock);
	}
});

test("a curved mapping in an embedded native clip survives copying its compound", () => {
	const draft = readDraftFolder(join(root, "synthetic-compound"));
	const doc = open(draft);
	const assets = doc.assets.map((a) => {
		if (!a.timeline) return a;
		return {
			...a,
			timeline: {
				...a.timeline,
				tracks: a.timeline.tracks.map((t) => ({
					...t,
					segments: t.segments.map((s) => {
						if (s.id !== COMPOUND_IDS.innerA || !s.source) return s;
						return {
							...s,
							source_clock: {
								source: s.source,
								duration_us: s.duration_us,
								offset_us: 0,
								speed: [
									{ at_us: 0, value: 0.5, interp: "linear" as const },
									{
										at_us: s.duration_us,
										value: 1.5,
										interp: "linear" as const,
									},
								],
							},
						};
					}),
				})),
			},
		};
	});
	const clockOf = (d: VideoDocument) =>
		d.assets
			.flatMap((a) => a.timeline?.tracks ?? [])
			.flatMap((t) => t.segments)
			.find((s) => s.id === COMPOUND_IDS.innerA)?.source_clock;
	const edited = { ...doc, assets };
	expect(clockOf(edited)?.speed).toHaveLength(2);
	const copy = documentToDraft(edited, draft);
	expect(changedDraftFiles(draft, copy)).toEqual([NAMESPACE_FILE]);
	expect(clockOf(open(copy))).toEqual(clockOf(edited));
});
