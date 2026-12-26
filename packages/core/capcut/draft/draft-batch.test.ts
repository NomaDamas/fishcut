// New 조각 for a draft project (#1482): the batch rewrite gives a text or an imported file the seed the CLI would give
// it, so the screen's own request bodies reach the draft. The bodies below are what apps/web sends (features/edit/lib
// commands.ts `addText`, `insertFiles` after the import answer). All values plainly fake.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../../commands/index.ts";
import type { Asset, VideoDocument } from "../../document/index.ts";
import {
	captionCommands,
	SUBTITLE_PRESET_ID,
	SUBTITLE_TRACK_NAME,
	SUBTITLE_Y,
	TEXT_TRACK_NAME,
} from "../../templates/captions.ts";
import { findPreset } from "../../templates/index.ts";
import { kinds } from "../../test/fixtures/sample-document.ts";
import {
	DraftWriteUnsupported,
	documentToDraft,
	draftToDocument,
} from "../document.ts";
import { toJs } from "../json-lossless.ts";
import { NAMESPACE_FILE } from "../namespace.ts";
import { seedOf } from "../new-entries.ts";
import { draftPath, MEDIA_DIR } from "../readable-media.ts";
import { draftSubtitleLook } from "../seed-for.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "../synthetic-drafts.ts";
import { draftBatch } from "./draft-batch.ts";
import { type DraftFolder, readDraftFolder } from "./draft-folder.ts";
import { judgeDraftWrite } from "./draft-judgement.ts";
import { changedDraftFiles, mediaByStat, thisMacCache } from "./draft-sync.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

/** The inline asset a command carries. */
const assetOf = (c: Command | undefined): Asset =>
	c?.params?.asset as unknown as Asset;
const SHA = "ab12cd34".padEnd(64, "0");

const temp = mkdtempSync(join(tmpdir(), "capcut-batch-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const media = join(temp, "media");
mkdirSync(media);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text.replaceAll(SYNTHETIC_MEDIA, media), "utf8");
}
const draft = readDraftFolder(join(temp, "src", "synthetic-basic"));
const doc = JSON.parse(
	JSON.stringify(
		draftToDocument(draft, { media: mediaByStat, cache: thisMacCache([]) }).doc,
	),
) as VideoDocument;

const io = (donor: DraftFolder) => ({
	apply: (d: VideoDocument, commands: readonly Command[]) => {
		const r = runner.apply(d, [...commands], { actor: "human" });
		return r.ok ? r.doc : undefined;
	},
	write: (d: VideoDocument) => documentToDraft(d, donor),
	read: (out: DraftFolder) =>
		draftToDocument(out, {
			media: (ref) => ({ rel: ref.path, sha256: "f".repeat(64) }),
		}).doc as VideoDocument,
});

/**
 * The batch rewritten, applied, written over `from`'s draft and judged; the written draft and the document. Every
 * write the screen's bodies make here is one the judgement lets through with no warning.
 */
function written(
	commands: readonly Command[],
	from: { doc: VideoDocument; draft: DraftFolder } = { doc, draft },
) {
	const batch = draftBatch(from.doc, commands, io(from.draft));
	expect(batch.refused).toEqual([]);
	const r = runner.apply(from.doc, [...batch.commands], { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	const out = documentToDraft(r.doc, from.draft);
	const judgement = judgeDraftWrite({
		donor: from.draft,
		out,
		changed: changedDraftFiles(from.draft, out),
		reason: "change",
	});
	expect(judgement).toEqual({ gained: [], warnings: [] });
	return { batch, doc: r.doc, out };
}

function timeline(out: DraftFolder): {
	materials: { [list: string]: { [k: string]: unknown }[] };
} {
	const f = out.files.find((x) => x.path === out.timelinePath);
	if (f?.kind !== "json") throw new Error("no timeline");
	return toJs(f.doc.root) as never;
}

/** The screen's 글자 or 자막 button on an empty spot (`addText`): a new overlay track with a text 조각, then its name. */
const screenText = (subtitle: boolean, text?: string): Command[] => {
	const preset = subtitle ? findPreset(SUBTITLE_PRESET_ID) : undefined;
	const name = subtitle ? SUBTITLE_TRACK_NAME : TEXT_TRACK_NAME;
	return [
		{
			type: "segment.insert",
			params: {
				to: "new_overlay",
				new_track_id: "trk_screen_text",
				id: "seg_screen_text",
				asset: {
					id: "asset_screen_text",
					kind: "text",
					name,
					props: {
						text: text ?? (subtitle ? "자막" : "기본 글자"),
						...(preset ? { ...preset.props, style_preset: preset.id } : {}),
					},
				},
				at_us: 0,
				duration_us: subtitle ? 2_000_000 : 3_000_000,
				props: subtitle ? { y: SUBTITLE_Y } : {},
			},
		},
		{ type: "track.set", params: { track_id: "trk_screen_text", name } },
	];
};

/** The screen's import answer for a video, placed on the main track. */
const screenVideo: Command[] = [
	{
		type: "segment.insert",
		params: {
			id: "seg_screen_clip",
			asset: {
				id: "asset_screen_clip",
				kind: "video",
				name: "fake-clip.mp4",
				source: {
					root: "project",
					path: "media/imported/fake-clip.mp4",
					sha256: SHA,
					bytes: 100,
				},
				props: {
					duration_us: 2_000_000,
					width: 1080,
					height: 1920,
					has_audio: true,
					has_alpha: false,
				},
			},
			to: "main",
			at_us: 0,
			duration_us: 2_000_000,
		},
	},
];

describe("the screen's new 조각 reach a draft (#1482)", () => {
	test("without the rewrite the writer refuses them (today's draft_unsupported)", () => {
		for (const commands of [screenText(false), screenVideo]) {
			const r = runner.apply(doc, commands, { actor: "human" });
			if (!r.ok) throw new Error(JSON.stringify(r.errors));
			expect(() => documentToDraft(r.doc, draft)).toThrow(
				DraftWriteUnsupported,
			);
		}
	});

	test("a text: written as a CapCut text, and read back with its words", () => {
		const { out } = written(screenText(false));
		const texts = timeline(out).materials.texts ?? [];
		const mine = texts.filter((t) => String(t.content).includes("기본 글자"));
		expect(mine.length).toBe(1);
		expect(mine[0]?.type).toBe("text");
		const back = io(draft).read(out);
		const words = back.assets.filter((a) => a.props.text === "기본 글자");
		expect(words.length).toBe(1);
	});

	// the caption preset's look (a Pretendard face, a box width) has no CapCut field yet: still refused, now by name
	test("a caption with the caption preset: seeded as CapCut's subtitle, refused for the preset's look", () => {
		const batch = draftBatch(doc, screenText(true, "새 가짜 자막"), io(draft));
		expect(batch.refused).toEqual([]);
		const asset = assetOf(batch.commands[0]);
		expect(seedOf(asset)?.entry).toBe("subtitle");
		const r = runner.apply(doc, [...batch.commands], { actor: "human" });
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		expect(() => documentToDraft(r.doc, draft)).toThrow(
			/font_family\/font_weight .*max_width cannot be written/,
		);
	});

	test("a job's subtitles with the draft look (#1715): sent as the batch keeps them, written as CapCut subtitles with their words and times", () => {
		const cues = [
			{ text: "첫 가짜 자막", start_us: 6_000_000, end_us: 7_000_000 },
			{ text: "둘째 가짜 자막", start_us: 7_000_000, end_us: 8_500_000 },
		];
		let n = 0;
		const plan = captionCommands(doc, cues, {
			replace: false,
			newId: (prefix) => `${prefix}_fake_${++n}`,
			look: draftSubtitleLook(doc.canvas),
		});
		const { batch, out } = written(plan.commands as unknown as Command[]);
		const sent = plan.commands.filter((c) => c.type === "segment.insert");
		const kept = batch.commands.filter((c) => c.type === "segment.insert");
		// the look sends nothing the CapCut entry does not hold: the batch adds no value and overrides none
		expect(kept.map((c) => assetOf(c).props)).toEqual(
			sent.map((c) => assetOf(c as unknown as Command).props),
		);
		const texts = timeline(out).materials.texts ?? [];
		for (const cue of cues) {
			const entry = texts.filter((t) => String(t.content).includes(cue.text));
			expect(entry.map((t) => t.type)).toEqual(["subtitle"]);
		}
		const back = io(draft).read(out);
		const read = back.tracks
			.filter((t) => t.name === SUBTITLE_TRACK_NAME)
			.flatMap((t) => t.segments)
			.map((s) => ({
				text: back.assets.find((a) => a.id === s.asset_id)?.props.text,
				start_us: s.at_us,
				end_us: s.at_us + s.duration_us,
			}));
		for (const cue of cues) expect(read).toContainEqual(cue);
	});

	test("an imported video: written as a CapCut video whose file is its copy in the draft", () => {
		const { out, batch } = written(screenVideo);
		const path = draftPath(`${MEDIA_DIR}/fake-clip-ab12cd34.mp4`);
		const videos = (timeline(out).materials.videos ?? []).filter(
			(v) => v.path === path,
		);
		expect(videos.length).toBe(1);
		expect(videos[0]).toMatchObject({
			width: 1080,
			height: 1920,
			duration: 2_000_000,
		});
		const insert = batch.commands[0]?.params as { timing: string };
		expect(insert.timing).toBe("measured");
		const back = io(draft).read(out);
		expect(
			back.assets.some((a) => a.kind === "video" && a.name === "fake-clip.mp4"),
		).toBe(true);
	});

	// #1482 (d9eb1eb73): across generated media sizes, delayed placement preserves the one pool asset.
	test("pool videos acquire their original dimensions and duration on first placement", () => {
		for (let i = 1; i <= 9; i++) {
			const original = assetOf(screenVideo[0]);
			const props = {
				...original.props,
				width: i * 100,
				height: i * 78,
				duration_us: i * 224_000,
			};
			const asset = { ...original, props };
			const added = written([{ type: "asset.add", params: asset as never }]);
			expect(
				io(draft)
					.read(added.out)
					.assets.filter((a) => a.id === asset.id),
			).toHaveLength(1);
			const placed = written(
				[
					{
						type: "segment.insert",
						params: {
							id: "seg_from_pool",
							asset_id: asset.id,
							to: "main",
							at_us: 0,
							duration_us: props.duration_us,
						},
					},
				],
				{ doc: added.doc, draft: added.out },
			);
			const matching = (timeline(placed.out).materials.videos ?? []).filter(
				(v) => v.path === draftPath(`${MEDIA_DIR}/fake-clip-ab12cd34.mp4`),
			);
			expect(matching).toHaveLength(1);
			expect(matching[0]).toMatchObject({
				width: props.width,
				height: props.height,
				duration: props.duration_us,
			});
			expect(placed.doc.assets.filter((a) => a.id === asset.id)).toHaveLength(
				1,
			);
		}
	});

	test("the media bin: a file only added stays Fishcut's own record, then is seeded when placed", () => {
		const asset = assetOf(screenVideo[0]);
		// one request: the import button puts the file in the bin
		const added = written([{ type: "asset.add", params: asset as never }]);
		expect(added.batch.commands).toEqual([
			{ type: "asset.add", params: asset as never },
		]);
		// the pool asset lives in fishcut.json, so a 초안 다시 불러오기 keeps it
		const back = io(draft).read(added.out);
		expect(back.assets.some((a) => a.id === "asset_screen_clip")).toBe(true);
		// a later request: placed from the bin by id
		const placed = written(
			[
				{
					type: "segment.insert",
					params: {
						id: "seg_from_pool",
						asset_id: "asset_screen_clip",
						to: "main",
						at_us: 0,
						duration_us: 2_000_000,
					},
				},
			],
			{ doc: added.doc, draft: added.out },
		);
		expect(placed.batch.commands[0]).toEqual({
			type: "asset.delete",
			params: { asset_id: "asset_screen_clip" },
		});
		// the asset keeps its id, its file and its name; it only gains its seed and the entry's core values
		const pooled = added.doc.assets.find((a) => a.id === "asset_screen_clip");
		const swapped = placed.doc.assets.filter(
			(a) => a.id === "asset_screen_clip",
		);
		expect(swapped.length).toBe(1);
		expect(swapped[0]).toMatchObject({
			kind: pooled?.kind,
			name: pooled?.name,
			source: pooled?.source,
			props: pooled?.props,
		});
		expect(seedOf(swapped[0] as Asset)?.entry).toBe("video");
		const path = draftPath(`${MEDIA_DIR}/fake-clip-ab12cd34.mp4`);
		expect(
			(timeline(placed.out).materials.videos ?? []).some(
				(v) => v.path === path,
			),
		).toBe(true);
	});

	test("a pool asset the document cannot seed is refused by name when placed", () => {
		const added = written([
			{
				type: "asset.add",
				params: {
					id: "asset_shape",
					kind: "solid",
					props: { color: "#FFFFFF" },
				},
			},
		]);
		const batch = draftBatch(
			added.doc,
			[
				{
					type: "segment.insert",
					params: {
						asset_id: "asset_shape",
						to: "new_overlay",
						at_us: 0,
						duration_us: 1_000_000,
					},
				},
			],
			io(added.out),
		);
		expect(batch.refused).toEqual([
			"asset asset_shape: kind solid has no CapCut entry Fishcut can make (new video, image, audio and text are made)",
		]);
	});

	test("the rewrite keeps a seed the command brought and leaves its props alone (the CLI's commands)", () => {
		const once = draftBatch(doc, screenText(false), io(draft));
		const insert = once.commands[0] as Command;
		const twice = draftBatch(
			doc,
			[insert, ...screenText(false).slice(1)],
			io(draft),
		);
		expect(twice.commands[0]).toEqual(insert);
		const asset = (insert.params as { asset: never }).asset;
		expect(seedOf(asset)?.entry).toBe("text");
	});

	test("two new texts in one batch get two track_render_index values", () => {
		const second = screenText(false).map((c) =>
			JSON.parse(
				JSON.stringify(c)
					.replaceAll("trk_screen_text", "trk_screen_text_2")
					.replaceAll("seg_screen_text", "seg_screen_text_2")
					.replaceAll("asset_screen_text", "asset_screen_text_2"),
			),
		) as Command[];
		const batch = draftBatch(doc, [...screenText(false), ...second], io(draft));
		const indexes = batch.commands
			.filter((c) => c.type === "segment.insert")
			.map((c) => seedOf((c.params as { asset: never }).asset));
		const [a, b] = indexes.map((s) =>
			s && "track_render_index" in s ? s.track_render_index : undefined,
		);
		expect(a).toBeNumber();
		expect(b).toBe((a as number) + 1);
	});

	test("what the document cannot seed is refused with its reason, before anything applies", () => {
		const batch = draftBatch(
			doc,
			[
				{
					type: "segment.insert",
					params: {
						to: "new_overlay",
						asset: {
							id: "asset_shape",
							kind: "solid",
							props: { color: "#FFFFFF" },
						},
						at_us: 0,
						duration_us: 1_000_000,
					},
				},
			],
			io(draft),
		);
		expect(batch.refused).toEqual([
			"asset asset_shape: kind solid has no CapCut entry Fishcut can make (new video, image, audio and text are made)",
		]);
	});

	test("a video on a new overlay track takes the layer CapCut's own fields give it (#1370)", () => {
		const insert = screenVideo[0] as { params: object };
		const commands: Command[] = [
			{
				type: "segment.insert",
				params: {
					...insert.params,
					to: "new_overlay",
					new_track_id: "trk_screen_clip",
				} as never,
			},
		];
		const { batch, doc: after, out } = written(commands);
		const fixes = batch.commands.filter((c) => c.type === "track.set_layer");
		// the new video track goes under the texts and stickers, which move up
		expect(fixes.map((c) => c.params?.track_id)).toContain("trk_screen_clip");
		expect(fixes.length).toBeGreaterThan(1);
		const ns = out.files.find((f) => f.path === "fishcut.json");
		const tracks =
			ns?.kind === "json"
				? (toJs(ns.doc.root) as { tracks?: { [id: string]: object } }).tracks
				: undefined;
		// the history and the draft draw in the same order: no layer lands in fishcut.json
		expect(Object.values(tracks ?? {}).filter((t) => "layer" in t)).toEqual([]);
		const back = io(draft).read({
			...out,
			files: out.files.filter((f) => f.path !== "fishcut.json"),
		});
		const layers = (d: VideoDocument) =>
			d.tracks
				.filter((t) => t.type === "visual")
				.map((t) => t.layer)
				.sort();
		expect(layers(back)).toEqual(layers(after));
	});

	test("조각 교체 with an imported file (`replaceCommands`): the new asset is seeded and written", () => {
		const video = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "video");
		if (!video) throw new Error("fixture changed");
		const asset = assetOf(screenVideo[0]);
		const commands: Command[] = [
			{
				type: "asset.replace",
				params: { segment_id: video.id, asset: asset as never },
			},
			{
				type: "segment.set_source",
				params: { segment_id: video.id, in_us: 0, out_us: 2_000_000 },
			},
		];
		const { batch, out } = written(commands);
		expect(seedOf(assetOf(batch.commands[0]))?.entry).toBe("video");
		const path = draftPath(`${MEDIA_DIR}/fake-clip-ab12cd34.mp4`);
		expect(
			(timeline(out).materials.videos ?? []).filter((v) => v.path === path)
				.length,
		).toBe(1);
	});

	test("layer moves end by outcome: one CapCut can show is written with no layer in fishcut.json, one it cannot is refused", () => {
		const overlay = (n: string): Command => ({
			type: "segment.insert",
			params: {
				id: `seg_overlay_${n}`,
				to: "new_overlay",
				new_track_id: `trk_overlay_${n}`,
				at_us: 0,
				duration_us: 1_000_000,
				asset: {
					id: `asset_overlay_${n}`,
					kind: "video",
					name: `fake-${n}.mp4`,
					source: {
						root: "project",
						path: `media/imported/fake-${n}.mp4`,
						sha256: n.repeat(64),
					},
					props: {
						duration_us: 1_000_000,
						width: 100,
						height: 100,
						has_audio: false,
					},
				},
			},
		});
		const one = written([overlay("1")]);
		const two = written([overlay("2")], { doc: one.doc, draft: one.out });
		const layerOf = (d: VideoDocument, id: string) =>
			d.tracks.find((t) => t.id === id)?.layer as number;
		const swap = (d: VideoDocument, a: string, b: string): Command[] => [
			{
				type: "track.set_layer",
				params: { track_id: a, layer: layerOf(d, b) },
			},
			{
				type: "track.set_layer",
				params: { track_id: b, layer: layerOf(d, a) },
			},
		];
		// two video overlay tracks: CapCut's track order says it (`written` asserts no warning)
		const shown = written(swap(two.doc, "trk_overlay_1", "trk_overlay_2"), {
			doc: two.doc,
			draft: two.out,
		});
		expect(changedDraftFiles(two.out, shown.out)).not.toContain(NAMESPACE_FILE);
		// a text track and a sticker track: no CapCut field orders them, so the move would land in fishcut.json only
		const [text, sticker] = doc.tracks.filter(
			(t) =>
				t.type === "visual" &&
				t.layer !== 0 &&
				t.segments[0]?.kind !== "adjustment",
		);
		if (!text || !sticker) throw new Error("fixture changed");
		const moved = swap(doc, text.id, sticker.id);
		const batch = draftBatch(doc, moved, io(draft));
		expect(batch.commands).toEqual(moved);
		const r = runner.apply(doc, [...batch.commands], { actor: "human" });
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		const out = documentToDraft(r.doc, draft);
		const j = judgeDraftWrite({
			donor: draft,
			out,
			changed: changedDraftFiles(draft, out),
			reason: "change",
		});
		expect(j.gained).toEqual([
			`track ${text.id} layer`,
			`track ${sticker.id} layer`,
		]);
		expect(j.refused).toBeDefined();
	});

	test("commands that place nothing pass through unchanged, with no layer fix", () => {
		const commands: Command[] = [
			{ type: "note.add", params: { at_us: 0, text: "fake" } },
			{ type: "document.set_name", params: { name: "fishcut-test-x" } },
		];
		expect(draftBatch(doc, commands, io(draft))).toEqual({
			commands,
			refused: [],
		});
	});
});
