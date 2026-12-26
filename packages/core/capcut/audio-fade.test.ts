import { expect, test } from "bun:test";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import type { Segment, VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { mixBlock, Planner, segmentGain } from "../planner/index.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import {
	type DraftFolder,
	jsonOf,
	readDraftFolder,
	replaceTimeline,
} from "./draft/draft-folder.ts";
import { derivedId } from "./ids.ts";
import { parseJson, serializeJson } from "./json-lossless.ts";

const media = (r: { path: string }) => ({
	rel: `media/${r.path.split("/").pop()}`,
	sha256: "a".repeat(64),
});

// #1439 (0b737a2e1): type-0 fades follow an equal-power sine at any point in a fade.
test("decoded native fades give the sine gain across generated timeline samples", () => {
	const draft = readDraftFolder(
		join(import.meta.dir, "fixtures/synthetic-basic"),
	);
	const { doc } = draftToDocument(draft, { media });
	const segment = wantedSegments(doc).music;
	const fade = Number(segment.props.fade_in_us);
	const volume = Number(segment.props.volume);
	expect(fade).toBeGreaterThan(0);
	for (let i = 0; i <= 97; i++) {
		const time = Math.round((fade * i) / 97);
		expect(segmentGain(segment, segment.at_us + time)).toBeCloseTo(
			volume * Math.sin((Math.PI * time) / (2 * fade)),
			7,
		);
	}
});

test("a saved type-0 audio fade reaches the curve between the ends of a large block", () => {
	const draft = readDraftFolder(
		join(import.meta.dir, "fixtures/synthetic-basic"),
	);
	const { doc } = draftToDocument(draft, { media });
	const segment = doc.tracks.find((t) => t.type === "audio")
		?.segments[0] as Segment;
	const volume = Number(segment.props.volume);
	expect(segment.props.fade_in_us).toBe(1_000_000);
	expect(segmentGain(segment, 500_000) / volume).toBeCloseTo(Math.SQRT1_2, 6);
	const planner = new Planner(doc);
	const rate = 48_000;
	const pcm = {
		sample_rate: rate,
		channels: [new Float32Array(8 * rate).fill(0.25)],
	};
	const plan = planner.audioBlock(0, rate, rate);
	const mixed = mixBlock(
		plan,
		(source) => (source === segment.asset_id ? pcm : undefined),
		1,
	);
	for (const progress of [0.19, 0.37, 0.5, 0.65, 0.91]) {
		const amplitude =
			(mixed[0]?.[Math.round(progress * rate)] ?? 0) / (volume * 0.25);
		expect(
			Math.abs(amplitude - Math.sin((Math.PI / 2) * progress)),
		).toBeLessThan(0.00031);
	}
	const written = documentToDraft(doc, draft);
	const before = jsonOf(draft, draft.timelinePath);
	const after = jsonOf(written, written.timelinePath);
	expect(before && after && serializeJson(after)).toBe(
		before && serializeJson(before),
	);
});

function timelineText(draft: DraftFolder): string {
	const json = jsonOf(draft, draft.timelinePath);
	if (!json) throw new Error("missing timeline");
	return serializeJson(json);
}

const kinds = createDefaultKinds();

function wantedSegments(doc: VideoDocument) {
	return {
		music: doc.tracks.find((t) => t.type === "audio")?.segments[0] as Segment,
		video: doc.tracks[0]?.segments[0] as Segment,
	};
}

test.each([0, 7])(
	"shared type %i keeps its bytes and only the edited segment gets a new fade record",
	(type) => {
		const draft = readDraftFolder(
			join(import.meta.dir, "fixtures/synthetic-basic"),
		);
		const timeline = jsonOf(draft, draft.timelinePath);
		if (!timeline) throw new Error("missing timeline");
		const info = JSON.parse(serializeJson(timeline));
		const fade = info.materials.audio_fades[0];
		fade.fade_type = type;
		const child = "DEAD0000-0000-4000-8000-000000000001";
		fade.metadata = { id: child, child_ref: child, parent_ref: fade.id };
		info.tracks[0].segments[0].extra_material_refs.push(fade.id);
		const original = JSON.stringify(info);
		replaceTimeline(draft, parseJson(original));

		const { doc } = draftToDocument(draft, { media });
		const { music, video } = wantedSegments(doc);
		for (const s of [music, video]) {
			expect(s.props.fade_curve).toBe(type === 0 ? "sine" : undefined);
			expect(segmentGain(s, 500_000) / Number(s.props.volume)).toBeCloseTo(
				type === 0 ? Math.SQRT1_2 : 0.5,
				6,
			);
		}
		const back = documentToDraft(doc, draft);
		expect(timelineText(back)).toBe(original);

		const runner = new CommandRunner(kinds, createDefaultCommands());
		const r = runner.apply(
			doc,
			{
				type: "segment.set_audio",
				params: { segment_id: music.id, props: { fade_in_us: 200_001 } },
			},
			{ actor: "human" },
		);
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		const written = documentToDraft(r.doc, draft);
		const roundtrip = wantedSegments(draftToDocument(written, { media }).doc);
		expect(roundtrip.music.props.fade_in_us).toBe(200_001);
		expect(roundtrip.music.props.fade_curve).toBe(music.props.fade_curve);
		expect(roundtrip.video.props.fade_in_us).toBe(video.props.fade_in_us);
		const out = JSON.parse(timelineText(written));
		expect(
			out.materials.audio_fades.map((f: { fade_type: number }) => f.fade_type),
		).toEqual([type, type]);
		const [originalFade, copiedFade] = out.materials.audio_fades;
		expect(originalFade).toEqual(fade);
		expect(copiedFade.metadata.id).not.toBe(child);
		expect(copiedFade.metadata.child_ref).toBe(copiedFade.metadata.id);
		expect(copiedFade.metadata.parent_ref).toBe(copiedFade.id);
	},
);

test("an imported video with no fade applies the native curve on first set and after clearing both lengths", () => {
	const draft = readDraftFolder(
		join(import.meta.dir, "fixtures/synthetic-basic"),
	);
	const { doc } = draftToDocument(draft, { media });
	const initial = wantedSegments(doc).video;
	expect(initial.props.fade_curve).toBe("sine");
	expect(segmentGain(initial, 0)).toBe(Number(initial.props.volume));
	const runner = new CommandRunner(kinds, createDefaultCommands());
	let current = doc;
	for (const length of [1_000_000, 0, 1_000_000]) {
		const r = runner.apply(
			current,
			{
				type: "segment.set_audio",
				params: {
					segment_id: initial.id,
					props: { fade_in_us: length, fade_out_us: 0 },
				},
			},
			{ actor: "human" },
		);
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		current = r.doc;
		const expected = length > 0 ? Math.SQRT1_2 : 1;
		const written = documentToDraft(current, draft);
		const decoded = draftToDocument(written, { media }).doc;
		for (const source of [current, decoded]) {
			const video = wantedSegments(source).video;
			expect(video.props.fade_curve).toBe("sine");
			expect(
				segmentGain(video, 500_000) / Number(video.props.volume),
			).toBeCloseTo(expected, 6);
		}
	}
});

test("CapCut fade stays on the timeline clock when source speed and keyframed volume change", () => {
	const draft = readDraftFolder(
		join(import.meta.dir, "fixtures/synthetic-basic"),
	);
	const { doc } = draftToDocument(draft, { media });
	const original = wantedSegments(doc).music;
	const at = original.at_us;
	const segment: Segment = {
		...original,
		duration_us: 2_000_000,
		source: { in_us: 0, out_us: 4_000_000 },
		props: { ...original.props, keep_pitch: false },
		keyframes: {
			volume: [
				{ at_us: 0, interp: "linear", value: 0.2 },
				{ at_us: 1_000_000, interp: "hold", value: 0.6 },
				{ at_us: 1_500_000, interp: "linear", value: 0.3 },
			],
		},
	};
	const changed: VideoDocument = {
		...doc,
		tracks: doc.tracks.map((track) =>
			track.type === "audio" ? { ...track, segments: [segment] } : track,
		),
	};
	const planner = new Planner(changed);
	const rate = 48_000;
	const sample = (us: number) => Math.round(((at + us) / 1_000_000) * rate);
	const { voices } = planner.audioBlock(sample(500_000), 512, rate);
	const voice = voices.find((v) => v.segment_id === segment.id);
	expect(voice).toMatchObject({ speed: 2, source_us: 1_000_000 });
	expect(voice?.gain_from).toBeCloseTo(0.4 * Math.SQRT1_2, 6);
	expect(segmentGain(segment, 1_499_999)).toBe(0.6);
	expect(segmentGain(segment, 1_500_000)).toBe(0.3);
});

test.each(["root", "nested"])(
	"editing a shared fade leaves an unreferenced %s id intact",
	(scope) => {
		const draft = readDraftFolder(
			join(import.meta.dir, "fixtures/synthetic-basic"),
		);
		const timeline = JSON.parse(timelineText(draft));
		const fade = timeline.materials.audio_fades[0];
		const music = timeline.tracks.find(
			(track: { type: string }) => track.type === "audio",
		).segments[0];
		const child = "DEAD0000-0000-4000-8000-000000000001";
		fade.metadata = { id: child };
		const candidate = derivedId("entry", music.id, fade.id);
		const occupied = {
			...fade,
			id: scope === "root" ? candidate : "DEAD0000-0000-4000-8000-000000000002",
			metadata:
				scope === "nested"
					? { id: derivedId("nested", candidate, child) }
					: undefined,
			fade_in_duration: 400_000,
			label: "unreferenced",
		};
		timeline.materials.audio_fades.push(occupied);
		timeline.tracks[0].segments[0].extra_material_refs.push(fade.id);
		replaceTimeline(draft, parseJson(JSON.stringify(timeline)));
		const { doc } = draftToDocument(draft, { media });
		const runner = new CommandRunner(kinds, createDefaultCommands());
		const edited = runner.apply(
			doc,
			{
				type: "segment.set_audio",
				params: {
					segment_id: music.id,
					props: { fade_in_us: 200_000 },
				},
			},
			{ actor: "human" },
		);
		if (!edited.ok) throw new Error(JSON.stringify(edited.errors));
		const out = documentToDraft(edited.doc, draft);
		const read = draftToDocument(out, { media }).doc;
		expect(wantedSegments(read).music.props.fade_in_us).toBe(200_000);
		const output = JSON.parse(timelineText(out));
		expect(
			output.materials.audio_fades.find(
				(item: { id: string }) => item.id === occupied.id,
			),
		).toEqual(JSON.parse(JSON.stringify(occupied)));
	},
);
